import ts from "typescript";

/** One user-facing compile diagnostic with a source location. */
export interface ScriptDiagnostic {
  message: string;
  line: number;
  column: number;
}

/** A top-level `let`/`const` declaration that persists between evaluations. */
export interface TopLevelBinding {
  name: string;
  constant: boolean;
  initializer: ts.Expression | null;
  node: ts.VariableDeclaration;
}

/** A validated player module ready for instantiation. */
export interface CompiledProgram {
  source: string;
  sourceFile: ts.SourceFile;
  main: ts.FunctionDeclaration;
  functions: readonly ts.FunctionDeclaration[];
  topLevel: readonly TopLevelBinding[];
  name: string;
}

/** The result of compiling one source string. */
export interface CompileResult {
  program: CompiledProgram | null;
  diagnostics: ScriptDiagnostic[];
}

const MAX_SOURCE_LENGTH = 256 * 1024;

/**
 * Parses and validates one player module. The validator is a whitelist: every
 * runtime construct must be understood by the interpreter, so unsupported
 * syntax is rejected here with a specific message instead of failing later.
 */
export function compileProgram(source: string, name = "program"): CompileResult {
  const diagnostics: ScriptDiagnostic[] = [];
  if (source.length > MAX_SOURCE_LENGTH) {
    return {
      program: null,
      diagnostics: [
        {
          message: "Script is too large (256 KB limit)",
          line: 1,
          column: 1,
        },
      ],
    };
  }

  const sourceFile = ts.createSourceFile(
    "script.ts",
    source,
    ts.ScriptTarget.ES2022,
    true,
    ts.ScriptKind.TS
  );
  const parseDiagnostics =
    (
      sourceFile as unknown as {
        parseDiagnostics?: readonly ts.Diagnostic[];
      }
    ).parseDiagnostics ?? [];
  for (const diagnostic of parseDiagnostics) {
    diagnostics.push(formatDiagnostic(diagnostic, sourceFile));
  }
  if (diagnostics.length > 0) {
    return { program: null, diagnostics };
  }

  const state: ValidationState = {
    sourceFile,
    diagnostics,
    functions: [],
    topLevel: [],
    main: null,
    exportedMain: false,
    unexportedMain: false,
  };

  for (const statement of sourceFile.statements) {
    validateTopLevel(statement, state);
  }

  if (state.exportedMain && state.main === null) {
    diagnostics.push({
      message: "`main` must be a function declaration",
      line: 1,
      column: 1,
    });
  }
  if (!state.exportedMain) {
    diagnostics.push({
      message: state.unexportedMain
        ? "Export `main` so the engine can find it: `export function main(ctx: RobotContext) { ... }`"
        : "No exported `main` function found. Add `export function main(ctx: RobotContext) { ... }`.",
      line: 1,
      column: 1,
    });
  }
  if (state.exportedMain && state.main !== null) {
    if (state.main.parameters.length !== 1) {
      diagnostics.push(
        diagnosticAt(
          state.main,
          sourceFile,
          "`main` must take exactly one parameter: `main(ctx: RobotContext)`"
        )
      );
    }
    if (state.main.asteriskToken !== undefined) {
      diagnostics.push(
        diagnosticAt(state.main, sourceFile, "`main` cannot be a generator")
      );
    }
  }

  if (diagnostics.length > 0) {
    return { program: null, diagnostics };
  }

  return {
    program: {
      source,
      sourceFile,
      main: state.main as ts.FunctionDeclaration,
      functions: state.functions,
      topLevel: state.topLevel,
      name,
    },
    diagnostics: [],
  };
}

/** Mutable state threaded through the single-pass validator. */
interface ValidationState {
  sourceFile: ts.SourceFile;
  diagnostics: ScriptDiagnostic[];
  functions: ts.FunctionDeclaration[];
  topLevel: TopLevelBinding[];
  main: ts.FunctionDeclaration | null;
  exportedMain: boolean;
  unexportedMain: boolean;
}

/** Validates one top-level statement and records declarations for instantiation. */
function validateTopLevel(node: ts.Statement, state: ValidationState): void {
  if (ts.isFunctionDeclaration(node)) {
    validateFunction(node, state, true);
    return;
  }
  if (ts.isVariableStatement(node)) {
    validateVariableStatement(node, state, true);
    return;
  }
  if (ts.isTypeAliasDeclaration(node) || ts.isInterfaceDeclaration(node)) {
    return;
  }
  if (ts.isExportDeclaration(node) || ts.isExportAssignment(node)) {
    report(state, node, "Named exports are not supported; export `main` directly.");
    return;
  }
  report(
    state,
    node,
    "Top-level code is not supported. Initialize state with `let`/`const` and put behaviour inside functions."
  );
}

/** Validates a function declaration, including the entry-point rules for main. */
function validateFunction(
  node: ts.FunctionDeclaration,
  state: ValidationState,
  topLevel: boolean
): void {
  const exported = hasModifier(node, ts.SyntaxKind.ExportKeyword);
  if (hasModifier(node, ts.SyntaxKind.DefaultKeyword)) {
    report(state, node, "Default exports are not supported; export `main` directly.");
  }
  if (hasModifier(node, ts.SyntaxKind.AsyncKeyword)) {
    report(state, node, "`async` is not supported; main runs once per simulation step.");
  }
  if (hasModifier(node, ts.SyntaxKind.DeclareKeyword)) {
    report(state, node, "`declare` functions cannot contain behaviour.");
  }
  if (node.typeParameters !== undefined && node.typeParameters.length > 0) {
    report(state, node, "Generics are not supported in scripts.");
  }
  if (node.asteriskToken !== undefined) {
    report(state, node, "Generators and `yield` are not supported.");
  }
  const name = node.name?.text;
  if (name === "main") {
    if (!topLevel) {
      report(state, node, "`main` must be declared at the top level.");
    } else if (!exported) {
      state.unexportedMain = true;
    } else if (state.exportedMain) {
      report(state, node, "Duplicate `main`: a script must export exactly one entry point.");
    } else {
      state.exportedMain = true;
      state.main = node;
      state.functions.push(node);
    }
  } else if (topLevel) {
    state.functions.push(node);
  }
  validateParameters(node, state);
  if (node.body !== undefined) {
    validateBlock(node.body, state);
  }
}

/** Validates a variable statement and records top-level bindings for state. */
function validateVariableStatement(
  node: ts.VariableStatement,
  state: ValidationState,
  topLevel: boolean
): void {
  if (!topLevel) {
    for (const declaration of node.declarationList.declarations) {
      validateVariableDeclaration(declaration, state);
    }
    return;
  }
  if (hasModifier(node, ts.SyntaxKind.DefaultKeyword)) {
    report(state, node, "Default exports are not supported.");
  }
  const constant = (node.declarationList.flags & ts.NodeFlags.Const) !== 0;
  for (const declaration of node.declarationList.declarations) {
    validateVariableDeclaration(declaration, state);
    if (!ts.isIdentifier(declaration.name)) {
      continue;
    }
    state.topLevel.push({
      name: declaration.name.text,
      constant,
      initializer: declaration.initializer ?? null,
      node: declaration,
    });
  }
}

/** Validates that one variable binds a simple identifier and is not `var`. */
function validateVariableDeclaration(
  node: ts.VariableDeclaration,
  state: ValidationState
): void {
  if (ts.isObjectBindingPattern(node.name) || ts.isArrayBindingPattern(node.name)) {
    report(state, node, "Destructuring is not supported; bind one name at a time.");
  } else if (!ts.isIdentifier(node.name)) {
    report(state, node, "This binding form is not supported.");
  }
  if (node.initializer !== undefined) {
    validateExpression(node.initializer, state);
  }
  if (node.exclamationToken !== undefined) {
    report(state, node, "Definite assignment markers are not supported.");
  }
}

/** Validates parameter shape, rejecting destructuring, defaults, and rest params. */
function validateParameters(
  node: ts.FunctionLikeDeclaration,
  state: ValidationState
): void {
  if (node.typeParameters !== undefined && node.typeParameters.length > 0) {
    report(state, node, "Generics are not supported in scripts.");
  }
  for (const parameter of node.parameters) {
    if (!ts.isIdentifier(parameter.name)) {
      report(state, parameter, "Destructuring parameters are not supported.");
    }
    if (parameter.dotDotDotToken !== undefined) {
      report(state, parameter, "Rest parameters are not supported.");
    }
    if (parameter.questionToken !== undefined) {
      report(state, parameter, "Optional parameters are not supported.");
    }
    if (parameter.initializer !== undefined) {
      report(state, parameter, "Default parameters are not supported.");
    }
    if (parameter.modifiers !== undefined && parameter.modifiers.length > 0) {
      report(state, parameter, "Parameter modifiers are not supported.");
    }
  }
}

/** Validates every statement in a block. */
function validateBlock(node: ts.Block, state: ValidationState): void {
  for (const statement of node.statements) {
    validateStatement(statement, state);
  }
}

/** Validates one runtime statement, rejecting anything the interpreter cannot run. */
function validateStatement(node: ts.Statement, state: ValidationState): void {
  if (ts.isBlock(node)) {
    validateBlock(node, state);
    return;
  }
  if (ts.isVariableStatement(node)) {
    if (isVarDeclaration(node.declarationList)) {
      report(state, node, "`var` is not supported; use `let` or `const`.");
    }
    validateVariableStatement(node, state, false);
    return;
  }
  if (ts.isExpressionStatement(node)) {
    validateExpression(node.expression, state);
    return;
  }
  if (ts.isIfStatement(node)) {
    validateExpression(node.expression, state);
    validateStatement(node.thenStatement, state);
    if (node.elseStatement !== undefined) {
      validateStatement(node.elseStatement, state);
    }
    return;
  }
  if (ts.isWhileStatement(node)) {
    validateExpression(node.expression, state);
    validateStatement(node.statement, state);
    return;
  }
  if (ts.isDoStatement(node)) {
    validateStatement(node.statement, state);
    validateExpression(node.expression, state);
    return;
  }
  if (ts.isForStatement(node)) {
    if (node.initializer !== undefined) {
      if (ts.isVariableDeclarationList(node.initializer)) {
        if (isVarDeclaration(node.initializer)) {
          report(state, node.initializer, "`var` is not supported; use `let` or `const`.");
        }
        for (const declaration of node.initializer.declarations) {
          validateVariableDeclaration(declaration, state);
        }
      } else {
        validateExpression(node.initializer, state);
      }
    }
    if (node.condition !== undefined) {
      validateExpression(node.condition, state);
    }
    if (node.incrementor !== undefined) {
      validateExpression(node.incrementor, state);
    }
    validateStatement(node.statement, state);
    return;
  }
  if (ts.isForOfStatement(node)) {
    if (node.awaitModifier !== undefined) {
      report(state, node, "`for await` is not supported.");
    }
    if (ts.isVariableDeclarationList(node.initializer)) {
      for (const declaration of node.initializer.declarations) {
        validateVariableDeclaration(declaration, state);
      }
    } else {
      validateExpression(node.initializer, state);
    }
    validateExpression(node.expression, state);
    validateStatement(node.statement, state);
    return;
  }
  if (ts.isSwitchStatement(node)) {
    validateExpression(node.expression, state);
    for (const clause of node.caseBlock.clauses) {
      if (ts.isCaseClause(clause)) {
        validateExpression(clause.expression, state);
      }
      for (const statement of clause.statements) {
        validateStatement(statement, state);
      }
    }
    return;
  }
  if (ts.isBreakStatement(node) || ts.isContinueStatement(node)) {
    if (node.label !== undefined) {
      report(state, node, "Labels are not supported.");
    }
    return;
  }
  if (ts.isReturnStatement(node)) {
    if (node.expression !== undefined) {
      validateExpression(node.expression, state);
    }
    return;
  }
  if (ts.isEmptyStatement(node)) {
    return;
  }
  if (ts.isFunctionDeclaration(node)) {
    validateFunction(node, state, false);
    return;
  }
  if (ts.isClassDeclaration(node)) {
    report(state, node, "`class` is not supported yet. Scripts are plain functions — try `ctx.memory`.");
    return;
  }
  if (ts.isForInStatement(node)) {
    report(state, node, "`for...in` is not supported; use `for...of` over an array.");
    return;
  }
  if (ts.isTryStatement(node)) {
    report(
      state,
      node,
      "`try`/`catch` is not supported; failed actions are reported through ctx.action."
    );
    return;
  }
  if (ts.isThrowStatement(node)) {
    report(state, node, "`throw` is not supported; script errors halt the robot.");
    return;
  }
  if (ts.isLabeledStatement(node)) {
    report(state, node, "Labels are not supported.");
    return;
  }
  if (ts.isWithStatement(node)) {
    report(state, node, "`with` is not supported.");
    return;
  }
  if (ts.isDebuggerStatement(node)) {
    report(state, node, "`debugger` is not supported.");
    return;
  }
  report(state, node, "This statement is not supported in scripts.");
}

/** Validates one runtime expression, rejecting host-access and untracked syntax. */
function validateExpression(node: ts.Expression, state: ValidationState): void {
  if (
    ts.isNumericLiteral(node) ||
    ts.isStringLiteral(node) ||
    ts.isNoSubstitutionTemplateLiteral(node) ||
    ts.isIdentifier(node)
  ) {
    return;
  }
  if (
    node.kind === ts.SyntaxKind.TrueKeyword ||
    node.kind === ts.SyntaxKind.FalseKeyword ||
    node.kind === ts.SyntaxKind.NullKeyword
  ) {
    return;
  }
  if (ts.isParenthesizedExpression(node)) {
    validateExpression(node.expression, state);
    return;
  }
  if (ts.isTemplateExpression(node)) {
    for (const span of node.templateSpans) {
      validateExpression(span.expression, state);
    }
    return;
  }
  if (ts.isTypeOfExpression(node)) {
    validateExpression(node.expression, state);
    return;
  }
  if (ts.isDeleteExpression(node)) {
    report(state, node, "`delete` is not supported.");
    return;
  }
  if (ts.isPrefixUnaryExpression(node)) {
    validateExpression(node.operand, state);
    return;
  }
  if (ts.isPostfixUnaryExpression(node)) {
    validateExpression(node.operand, state);
    return;
  }
  if (ts.isBinaryExpression(node)) {
    if (
      node.operatorToken.kind === ts.SyntaxKind.InKeyword ||
      node.operatorToken.kind === ts.SyntaxKind.InstanceOfKeyword
    ) {
      report(state, node, "`in` and `instanceof` are not supported.");
      return;
    }
    if (node.operatorToken.kind === ts.SyntaxKind.CommaToken) {
      report(state, node, "The comma operator is not supported.");
      return;
    }
    validateExpression(node.left, state);
    validateExpression(node.right, state);
    return;
  }
  if (ts.isConditionalExpression(node)) {
    validateExpression(node.condition, state);
    validateExpression(node.whenTrue, state);
    validateExpression(node.whenFalse, state);
    return;
  }
  if (ts.isPropertyAccessExpression(node)) {
    validateExpression(node.expression, state);
    return;
  }
  if (ts.isElementAccessExpression(node)) {
    validateExpression(node.expression, state);
    validateExpression(node.argumentExpression, state);
    return;
  }
  if (ts.isCallExpression(node)) {
    if (node.typeArguments !== undefined && node.typeArguments.length > 0) {
      report(state, node, "Generics are not supported in scripts.");
    }
    if (ts.isPropertyAccessExpression(node.expression)) {
      const name = node.expression.name.text;
      if (name === "call" || name === "apply" || name === "bind") {
        report(state, node, `\`.${name}()\` is not supported; call the function directly.`);
        return;
      }
    }
    validateExpression(node.expression, state);
    for (const argument of node.arguments) {
      if (ts.isSpreadElement(argument)) {
        report(state, argument, "Spread is not supported; pass arguments explicitly.");
        continue;
      }
      validateExpression(argument, state);
    }
    return;
  }
  if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) {
    if (hasModifier(node, ts.SyntaxKind.AsyncKeyword)) {
      report(state, node, "`async` is not supported; scripts run one call at a time.");
    }
    if (node.asteriskToken !== undefined) {
      report(state, node, "Generators are not supported.");
    }
    if (node.typeParameters !== undefined && node.typeParameters.length > 0) {
      report(state, node, "Generics are not supported in scripts.");
    }
    validateParameters(node, state);
    if (ts.isBlock(node.body)) {
      validateBlock(node.body, state);
    } else {
      validateExpression(node.body, state);
    }
    return;
  }
  if (ts.isObjectLiteralExpression(node)) {
    for (const property of node.properties) {
      if (ts.isPropertyAssignment(property)) {
        if (ts.isComputedPropertyName(property.name)) {
          report(state, property, "Computed property names are not supported.");
        } else {
          validateExpression(property.initializer, state);
        }
      } else if (ts.isShorthandPropertyAssignment(property)) {
        continue;
      } else if (ts.isMethodDeclaration(property)) {
        report(state, property, "Object methods are not supported; use a function declaration.");
      } else if (ts.isGetAccessor(property) || ts.isSetAccessor(property)) {
        report(state, property, "Accessors are not supported.");
      } else if (ts.isSpreadAssignment(property)) {
        report(state, property, "Spread is not supported; build the object explicitly.");
      } else {
        report(state, property, "This object member is not supported.");
      }
    }
    return;
  }
  if (ts.isArrayLiteralExpression(node)) {
    for (const element of node.elements) {
      if (ts.isSpreadElement(element)) {
        report(state, element, "Spread is not supported; list the elements explicitly.");
        continue;
      }
      if (ts.isOmittedExpression(element)) {
        continue;
      }
      validateExpression(element, state);
    }
    return;
  }
  if (ts.isAsExpression(node) || ts.isSatisfiesExpression(node)) {
    validateExpression(node.expression, state);
    return;
  }
  if (ts.isTypeAssertionExpression(node)) {
    validateExpression(node.expression, state);
    return;
  }
  if (ts.isNonNullExpression(node)) {
    validateExpression(node.expression, state);
    return;
  }
  if (ts.isNewExpression(node)) {
    if (ts.isIdentifier(node.expression) && (node.expression.text === "Map" || node.expression.text === "Set")) {
      for (const argument of node.arguments ?? []) {
        if (ts.isSpreadElement(argument)) {
          report(state, argument, "Spread is not supported.");
        } else {
          validateExpression(argument, state);
        }
      }
      return;
    }
    report(state, node, "`new` is not supported; construct values with object and array literals.");
    return;
  }
  if (node.kind === ts.SyntaxKind.ThisKeyword) {
    report(state, node, "`this` is not available in scripts.");
    return;
  }
  if (
    node.kind === ts.SyntaxKind.SuperKeyword ||
    node.kind === ts.SyntaxKind.ImportKeyword ||
    ts.isMetaProperty(node)
  ) {
    report(state, node, "This expression is not available in scripts.");
    return;
  }
  if (ts.isAwaitExpression(node)) {
    report(state, node, "`await` is not supported; main runs once per simulation step.");
    return;
  }
  if (ts.isYieldExpression(node)) {
    report(state, node, "`yield` is not supported; generators are unavailable.");
    return;
  }
  if (ts.isVoidExpression(node)) {
    report(state, node, "`void` is not supported.");
    return;
  }
  if (ts.isClassExpression(node)) {
    report(state, node, "`class` is not supported yet. Scripts are plain functions — try `ctx.memory`.");
    return;
  }
  if (ts.isTaggedTemplateExpression(node)) {
    report(state, node, "Tagged templates are not supported.");
    return;
  }
  report(state, node, "This expression is not supported in scripts.");
}

/** Reports a friendly diagnostic at the start of a node. */
function report(
  state: ValidationState,
  node: ts.Node,
  message: string
): void {
  const position = state.sourceFile.getLineAndCharacterOfPosition(node.getStart(state.sourceFile));
  state.diagnostics.push({
    message,
    line: position.line + 1,
    column: position.character + 1,
  });
}

/** Builds a diagnostic anchored at a node. */
function diagnosticAt(
  node: ts.Node,
  sourceFile: ts.SourceFile,
  message: string
): ScriptDiagnostic {
  const position = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
  return { message, line: position.line + 1, column: position.character + 1 };
}

/** Formats a TypeScript parse diagnostic without exposing internal objects. */
function formatDiagnostic(
  diagnostic: ts.Diagnostic,
  sourceFile: ts.SourceFile
): ScriptDiagnostic {
  const start = diagnostic.start ?? 0;
  const position = sourceFile.getLineAndCharacterOfPosition(start);
  return {
    message: ts.flattenDiagnosticMessageText(diagnostic.messageText, " "),
    line: position.line + 1,
    column: position.character + 1,
  };
}

/** True when a declaration list uses `var` rather than a block-scoped keyword. */
function isVarDeclaration(list: ts.VariableDeclarationList): boolean {
  return (list.flags & (ts.NodeFlags.Let | ts.NodeFlags.Const)) === 0;
}

/** Tests whether a node carries a modifier such as export or async. */
function hasModifier(node: ts.Node, kind: ts.SyntaxKind): boolean {
  const modifiers = ts.canHaveModifiers(node) ? ts.getModifiers(node) : undefined;
  return modifiers?.some((modifier) => modifier.kind === kind) ?? false;
}
