import ts from "typescript";
import apiSource from "../../docs/swarm-factory-api.d.ts?raw";
import type {
  LangCompletion,
  LangDiagnostic,
  LangOutlineEntry,
  LangReply,
  LangRequest,
} from "./protocol";

const scope = self as unknown as DedicatedWorkerGlobalScope;

/**
 * The language worker keeps the real TypeScript language service off the main
 * thread. The API contract and the standard library are virtual files; only the
 * player's module changes.
 */
const libSources = import.meta.glob(
  "../../node_modules/typescript/lib/lib.es*.d.ts",
  { query: "?raw", import: "default", eager: true }
) as Record<string, string>;

const API_FILE = "/swarm-factory-api.d.ts";
const SCRIPT_FILE = "/script.ts";
const LIB_FILE = "/lib.es2022.d.ts";
const options: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  strict: true,
  noEmit: true,
  skipLibCheck: true,
  noLib: true,
  allowJs: false,
  types: [],
};

const files = new Map<string, string>();
for (const [path, text] of Object.entries(libSources)) {
  const name = path.split("/").pop();
  if (name !== undefined) {
    files.set(`/${name}`, text);
  }
}
files.set(API_FILE, apiSource);
files.set(SCRIPT_FILE, "export function main(ctx: RobotContext): Intent | null { return null; }");
const versions = new Map<string, number>();
for (const name of files.keys()) {
  versions.set(name, 1);
}

/** Resolves a virtual path the way the language service expects. */
function normalize(path: string): string {
  const clean = path.replace(/\\/g, "/");
  return clean.startsWith("/") ? clean : `/${clean}`;
}

/** Reads one virtual file by path. */
function readVirtual(path: string): string | undefined {
  return files.get(normalize(path));
}

/** Language service host backed entirely by in-memory strings. */
const host: ts.LanguageServiceHost = {
  getScriptFileNames: () => [...files.keys()],
  getScriptVersion: (path) => String(versions.get(normalize(path)) ?? 0),
  getScriptSnapshot: (path) => {
    const text = readVirtual(path);
    return text === undefined ? undefined : ts.ScriptSnapshot.fromString(text);
  },
  getCurrentDirectory: () => "/",
  getCompilationSettings: () => options,
  getDefaultLibFileName: () => LIB_FILE,
  fileExists: (path) => files.has(normalize(path)),
  readFile: (path) => readVirtual(path),
  readDirectory: () => [],
  directoryExists: () => true,
  getDirectories: () => [],
  useCaseSensitiveFileNames: () => true,
  getNewLine: () => "\n",
};

const service = ts.createLanguageService(host);
let sourceVersion = 1;

/** Replaces the virtual player module and bumps its version. */
function setSource(source: string): void {
  sourceVersion += 1;
  files.set(SCRIPT_FILE, source);
  versions.set(SCRIPT_FILE, sourceVersion);
}

/** Converts a TypeScript diagnostic to the worker's serializable shape. */
function toDiagnostic(
  diagnostic: ts.Diagnostic,
  sourceFile: ts.SourceFile
): LangDiagnostic {
  const start = diagnostic.start ?? 0;
  const length = diagnostic.length ?? 0;
  const from = sourceFile.getLineAndCharacterOfPosition(start);
  const to = sourceFile.getLineAndCharacterOfPosition(start + length);
  return {
    message: ts.flattenDiagnosticMessageText(diagnostic.messageText, " "),
    line: from.line + 1,
    column: from.character + 1,
    endLine: to.line + 1,
    endColumn: to.character + 1,
    severity:
      diagnostic.category === ts.DiagnosticCategory.Error
        ? "error"
        : diagnostic.category === ts.DiagnosticCategory.Warning
          ? "warning"
          : "info",
  };
}

/** Collects declared and arrow-function names for the editor outline. */
function outline(sourceFile: ts.SourceFile): LangOutlineEntry[] {
  const entries: LangOutlineEntry[] = [];
  for (const statement of sourceFile.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name !== undefined) {
      entries.push({
        name: statement.name.text,
        line:
          sourceFile.getLineAndCharacterOfPosition(statement.getStart(sourceFile))
            .line + 1,
        kind: statement.name.text === "main" ? "main" : "function",
      });
      continue;
    }
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (!ts.isIdentifier(declaration.name) || declaration.initializer === undefined) {
          continue;
        }
        if (
          ts.isArrowFunction(declaration.initializer) ||
          ts.isFunctionExpression(declaration.initializer)
        ) {
          entries.push({
            name: declaration.name.text,
            line:
              sourceFile.getLineAndCharacterOfPosition(
                declaration.getStart(sourceFile)
              ).line + 1,
            kind: declaration.name.text === "main" ? "main" : "function",
          });
        }
      }
    }
  }
  return entries;
}

/** Runs syntactic and semantic checks and returns outline metadata. */
function check(source: string): { diagnostics: LangDiagnostic[]; outline: LangOutlineEntry[] } {
  setSource(source);
  const syntactic = service.getSyntacticDiagnostics(SCRIPT_FILE);
  const semantic = service.getSemanticDiagnostics(SCRIPT_FILE);
  const sourceFile = service.getProgram()?.getSourceFile(SCRIPT_FILE);
  if (sourceFile === undefined) {
    return {
      diagnostics: [
        {
          message: "The language service could not parse this script",
          line: 1,
          column: 1,
          endLine: 1,
          endColumn: 1,
          severity: "error",
        },
      ],
      outline: [],
    };
  }
  const diagnostics = [...syntactic, ...semantic]
    .filter((diagnostic) => diagnostic.file === undefined || diagnostic.file.fileName === SCRIPT_FILE)
    .map((diagnostic) => toDiagnostic(diagnostic, sourceFile));
  return { diagnostics, outline: outline(sourceFile) };
}

/** Returns TypeScript completions at a byte offset in the current source. */
function complete(source: string, position: number): LangCompletion[] {
  setSource(source);
  const info = service.getCompletionsAtPosition(SCRIPT_FILE, position, {
    includeCompletionsForModuleExports: false,
  });
  if (info === undefined) {
    return [];
  }
  return info.entries.slice(0, 100).map((entry) => {
    const modifiers = entry.kindModifiers ?? "";
    return {
      label: entry.name,
      kind: entry.kind,
      detail: modifiers === "declare" ? "" : modifiers,
    };
  });
}

/** Applies formatter text changes from the end so earlier spans stay valid. */
function applyTextChanges(
  source: string,
  changes: readonly ts.TextChange[]
): string {
  let result = source;
  for (const change of [...changes].sort(
    (a, b) => b.span.start - a.span.start
  )) {
    result =
      result.slice(0, change.span.start) +
      change.newText +
      result.slice(change.span.start + change.span.length);
  }
  return result;
}

/** Formats the current player module with two-space indentation. */
function format(source: string): string {
  setSource(source);
  const settings = ts.getDefaultFormatCodeSettings("\n");
  settings.indentSize = 2;
  settings.tabSize = 2;
  settings.convertTabsToSpaces = true;
  const edits = service.getFormattingEditsForDocument(SCRIPT_FILE, settings);
  return applyTextChanges(source, edits);
}

/** Returns signature and documentation for the symbol at one offset. */
function hover(source: string, position: number): string | null {
  setSource(source);
  const info = service.getQuickInfoAtPosition(SCRIPT_FILE, position);
  if (info === undefined) {
    return null;
  }
  const parts: string[] = [];
  const signature = ts.displayPartsToString(info.displayParts ?? []);
  if (signature !== "") {
    parts.push(signature);
  }
  const documentation = ts.displayPartsToString(info.documentation ?? []);
  if (documentation !== "") {
    parts.push(documentation);
  }
  for (const tag of info.tags ?? []) {
    const text =
      typeof tag.text === "string"
        ? tag.text
        : ts.displayPartsToString(tag.text ?? []);
    const line = `${tag.name}${text === "" ? "" : ` ${text}`}`.trim();
    if (line !== "") {
      parts.push(line);
    }
  }
  return parts.length === 0 ? null : parts.join("\n\n");
}

/** Dispatches one language-worker request and posts the matching reply id. */
function handleLanguageRequest(event: MessageEvent<LangRequest>): void {
  const request = event.data;
  let reply: LangReply;
  if (request.type === "check") {
    const result = check(request.source);
    reply = {
      id: request.id,
      type: "checked",
      diagnostics: result.diagnostics,
      outline: result.outline,
    };
  } else if (request.type === "complete") {
    reply = {
      id: request.id,
      type: "completed",
      entries: complete(request.source, request.position),
    };
  } else if (request.type === "format") {
    reply = {
      id: request.id,
      type: "formatted",
      source: format(request.source),
    };
  } else {
    reply = {
      id: request.id,
      type: "hovered",
      documentation: hover(request.source, request.position),
    };
  }
  scope.postMessage(reply);
}

scope.onmessage = handleLanguageRequest;
