import { useEffect, useMemo, useRef, useState } from "react";
import { basicSetup } from "codemirror";
import { javascript } from "@codemirror/lang-javascript";
import { autocompletion, type CompletionContext } from "@codemirror/autocomplete";
import { linter, lintGutter, type Diagnostic } from "@codemirror/lint";
import { EditorState } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { oneDark } from "@codemirror/theme-one-dark";
import type { Client } from "../client";
import type { DeployMessage, ScriptRobotState } from "../sim/protocol";
import type { LangClient } from "../lang/client";
import type { LangDiagnostic, LangOutlineEntry } from "../lang/protocol";
import { DEFAULT_SCRIPT, EXAMPLES } from "./examples";
import "./script-panel.css";

const LIBRARY_KEY = "swarm-factory-programs";

/** Which way the world view and info view are arranged. */
export type SplitOrientation = "horizontal" | "vertical";

interface SavedProgram {
  name: string;
  source: string;
}

interface ScriptPanelProps {
  client: Client | null;
  lang: LangClient | null;
  selectedIds: readonly number[];
  scripts: Readonly<Record<number, ScriptRobotState>>;
  deploy: DeployMessage | null;
  orientation: SplitOrientation;
  onOrientationChange(orientation: SplitOrientation): void;
}

/**
 * Code editor inside the info view. CodeMirror owns the text buffer, the
 * language worker supplies diagnostics/completions, and Deploy sends the
 * source to selected robots through the simulation worker.
 */
export function ScriptPanel({
  client,
  lang,
  selectedIds,
  scripts,
  deploy,
  orientation,
  onOrientationChange,
}: ScriptPanelProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const [source, setSource] = useState(DEFAULT_SCRIPT);
  const [name, setName] = useState("miner");
  const [diagnostics, setDiagnostics] = useState<LangDiagnostic[]>([]);
  const [outline, setOutline] = useState<LangOutlineEntry[]>([]);
  const [library, setLibrary] = useState<SavedProgram[]>(() => readLibrary());
  const [checking, setChecking] = useState(false);
  const checkVersion = useRef(0);
  const langRef = useRef<LangClient | null>(lang);
  langRef.current = lang;
  const deployRef = useRef<() => void>(() => {});

  const selected = useMemo(
    () => selectedIds.map((id) => scripts[id]).filter((entry): entry is ScriptRobotState => entry !== undefined),
    [selectedIds, scripts]
  );

  /** Opens a library program in the editor and updates the buffer. */
  const loadProgramIntoEditor = (program: SavedProgram): void => {
    setSource(program.source);
    setName(program.name);
    const view = viewRef.current;
    if (view !== null) {
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: program.source },
      });
    }
  };

  /** Deploys a saved program directly to the current selection. */
  const deploySavedProgram = (program: SavedProgram): void => {
    client?.deploy(selectedIds, program.source, program.name);
  };

  /** Persists the current buffer under its name in localStorage. */
  const saveProgramToLibrary = (): void => {
    const next = [
      ...library.filter((entry) => entry.name !== name),
      { name, source },
    ].slice(-12);
    setLibrary(next);
    localStorage.setItem(LIBRARY_KEY, JSON.stringify(next));
  };

  /** Removes a program from the local library. */
  const deleteProgramFromLibrary = (programName: string): void => {
    const next = library.filter((entry) => entry.name !== programName);
    setLibrary(next);
    localStorage.setItem(LIBRARY_KEY, JSON.stringify(next));
  };

  /** Sends the current buffer to every selected robot. */
  const deployProgram = (): void => {
    const text = viewRef.current?.state.doc.toString() ?? source;
    client?.deploy(selectedIds, text, name.trim() === "" ? "program" : name.trim());
  };
  deployRef.current = deployProgram;

  /** Moves the editor cursor to an outline entry's line. */
  const jumpToOutlineLine = (line: number): void => {
    const view = viewRef.current;
    if (view === null) {
      return;
    }
    const target = view.state.doc.line(Math.max(1, Math.min(line, view.state.doc.lines)));
    view.dispatch({ selection: { anchor: target.from }, scrollIntoView: true });
    view.focus();
  };

  // CodeMirror owns its document, so this effect creates exactly one editor for
  // the lifetime of the panel. Re-creating it on source changes would move the
  // cursor and defeat the editor's own undo history.
  useEffect(() => {
    const host = hostRef.current;
    if (host === null) {
      return;
    }

    /** Debounces a type check and applies lint markers to the buffer. */
    const scheduleLintCheck = (view: EditorView): void => {
      const version = checkVersion.current + 1;
      checkVersion.current = version;
      setChecking(true);
      window.setTimeout(async () => {
        const clientRef = langRef.current;
        if (clientRef === null || version !== checkVersion.current) {
          setChecking(false);
          return;
        }
        const result = await clientRef.check(view.state.doc.toString());
        if (version !== checkVersion.current) {
          return;
        }
        setDiagnostics(result.diagnostics);
        setOutline(result.outline);
        setChecking(false);
      }, 350);
    };

    const view = new EditorView({
      parent: host,
      state: EditorState.create({
        doc: source,
        extensions: [
          basicSetup,
          oneDark,
          javascript(),
          lintGutter(),
          linter(
            async (editor) => {
              const clientRef = langRef.current;
              if (clientRef === null) {
                return [];
              }
              const text = editor.state.doc.toString();
              const result = await clientRef.check(text);
              return result.diagnostics.map((entry) => toMarker(editor, entry));
            },
            { delay: 500 }
          ),
          autocompletion({
            override: [
              async (context: CompletionContext) => {
                const clientRef = langRef.current;
                if (clientRef === null) {
                  return null;
                }
                const word = context.matchBefore(/[\w.$]*/);
                if (word === null || (word.from === word.to && !context.explicit)) {
                  return null;
                }
                const entries = await clientRef.complete(
                  context.state.doc.toString(),
                  context.pos
                );
                return {
                  from: word.from,
                  options: entries.map((entry) => ({
                    label: entry.label,
                    type: entry.kind,
                    detail: entry.detail,
                  })),
                };
              },
            ],
          }),
          keymap.of([
            {
              key: "Mod-Enter",
              run: () => {
                deployRef.current();
                return true;
              },
            },
          ]),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) {
              setSource(update.state.doc.toString());
              scheduleLintCheck(update.view);
            }
          }),
        ],
      }),
    });
    viewRef.current = view;
    scheduleLintCheck(view);

    // The info view hides the editor when no single robot is selected. Ask
    // CodeMirror to measure after the host becomes visible again.
    const hostResize = new ResizeObserver(() => view.requestMeasure());
    hostResize.observe(host);

    return () => {
      hostResize.disconnect();
      view.destroy();
      viewRef.current = null;
    };
    // The editor is created once; source changes flow through CodeMirror.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <section
      className="script-panel"
      aria-label="robot program"
      data-testid="script-panel"
    >
      <header className="script-head">
        <h2>
          info view <span>robot program</span>
        </h2>
        <label>
          name{" "}
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
            aria-label="program name"
          />
        </label>
        <button
          type="button"
          data-testid="script-deploy"
          disabled={client === null || selectedIds.length === 0 || diagnostics.some((entry) => entry.severity === "error")}
          onClick={deployProgram}
        >
          deploy to {selectedIds.length}
        </button>
        <button type="button" onClick={saveProgramToLibrary}>
          save
        </button>
        <div className="script-split" role="group" aria-label="editor split">
          <button
            type="button"
            data-testid="split-horizontal"
            aria-pressed={orientation === "horizontal"}
            title="Horizontal split: info view below the world view"
            onClick={() => onOrientationChange("horizontal")}
          >
            horizontal
          </button>
          <button
            type="button"
            data-testid="split-vertical"
            aria-pressed={orientation === "vertical"}
            title="Vertical split: info view beside the world view"
            onClick={() => onOrientationChange("vertical")}
          >
            vertical
          </button>
        </div>
      </header>

      <div className="script-body">
        <div className="script-editor" ref={hostRef} />

        <aside className="script-side">
          <section>
            <h3>outline</h3>
            {outline.length === 0 ? (
              <p className="muted">no functions</p>
            ) : (
              <ul className="outline">
                {outline.map((entry) => (
                  <li key={`${entry.name}-${entry.line}`}>
                    <button type="button" onClick={() => jumpToOutlineLine(entry.line)}>
                      {entry.kind === "main" ? "▸ " : ""}
                      {entry.name}
                      <small>:{entry.line}</small>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section>
            <h3>diagnostics {checking ? "…" : ""}</h3>
            {diagnostics.length === 0 ? (
              <p className="muted">clean</p>
            ) : (
              <ul className="diagnostics">
                {diagnostics.slice(0, 8).map((entry, index) => (
                  <li key={`${entry.line}-${entry.column}-${index}`}>
                    <button type="button" onClick={() => jumpToOutlineLine(entry.line)}>
                      <b>
                        {entry.line}:{entry.column}
                      </b>{" "}
                      {entry.message}
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {deploy !== null && (
              <p className={deploy.ok ? "muted" : "error"} data-testid="deploy-result">
                {deploy.ok
                  ? `deployed ${deploy.name} to ${deploy.applied.length} robot(s)`
                  : deploy.errors.map((entry) => `${entry.line}:${entry.column} ${entry.message}`).join(" · ")}
              </p>
            )}
          </section>

          <section>
            <h3>library</h3>
            <ul className="library">
              {EXAMPLES.map((entry) => (
                <li key={entry.name}>
                  <button type="button" onClick={() => loadProgramIntoEditor(entry)}>
                    example: {entry.name}
                  </button>
                  <button
                    type="button"
                    aria-label={`apply ${entry.name}`}
                    onClick={() => deploySavedProgram(entry)}
                  >
                    apply
                  </button>
                </li>
              ))}
              {library.map((entry) => (
                <li key={entry.name}>
                  <button type="button" onClick={() => loadProgramIntoEditor(entry)}>
                    {entry.name}
                  </button>
                  <button
                    type="button"
                    aria-label={`apply ${entry.name}`}
                    onClick={() => deploySavedProgram(entry)}
                  >
                    apply
                  </button>
                  <button
                    type="button"
                    aria-label={`delete ${entry.name}`}
                    onClick={() => deleteProgramFromLibrary(entry.name)}
                  >
                    ×
                  </button>
                </li>
              ))}
            </ul>
          </section>
        </aside>
      </div>

      <section className="script-status" data-testid="script-status">
        <h3>selected robot</h3>
        {selectedIds.length === 0 ? (
          <p className="muted">
            Select a single robot in the world view, then deploy.
          </p>
        ) : selected.length === 0 ? (
          <p className="muted">This robot has no program yet. Deploy one to start.</p>
        ) : (
          selected.map((robot) => (
            <article key={robot.id}>
              <header>
                <b>{robot.name}</b> #{robot.id}
                <span>{robot.program ?? "no program"}</span>
                <span className={robot.error === null ? "muted" : "error"}>
                  {robot.error === null
                    ? `${robot.status} · ${robot.steps} nodes`
                    : `${robot.error.line}:${robot.error.column} ${robot.error.message}`}
                </span>
              </header>
              <div className="script-log">
                {robot.logs.length === 0 ? (
                  <span className="muted">no logs yet</span>
                ) : (
                  robot.logs.map((line, index) => <div key={`${robot.id}-${index}`}>{line}</div>)
                )}
              </div>
              <pre className="memory">{JSON.stringify(robot.memory, null, 2)}</pre>
            </article>
          ))
        )}
      </section>
    </section>
  );
}

/** Converts a worker diagnostic into an absolute CodeMirror marker. */
function toMarker(view: EditorView, entry: LangDiagnostic): Diagnostic {
  const clampLine = (line: number): number =>
    Math.max(1, Math.min(line, view.state.doc.lines));
  const fromLine = view.state.doc.line(clampLine(entry.line));
  const toLine = view.state.doc.line(clampLine(entry.endLine));
  const from = Math.min(fromLine.to, fromLine.from + Math.max(0, entry.column - 1));
  const to = Math.min(toLine.to, toLine.from + Math.max(0, entry.endColumn - 1));
  return {
    from,
    to: Math.max(from, to),
    message: entry.message,
    severity: entry.severity,
  };
}

/** Reads the local program library, tolerating malformed storage. */
function readLibrary(): SavedProgram[] {
  try {
    const raw = localStorage.getItem(LIBRARY_KEY);
    if (raw === null) {
      return [];
    }
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed
      .filter(
        (entry): entry is SavedProgram =>
          typeof entry === "object" &&
          entry !== null &&
          typeof (entry as SavedProgram).name === "string" &&
          typeof (entry as SavedProgram).source === "string"
      )
      .slice(-12);
  } catch {
    return [];
  }
}
