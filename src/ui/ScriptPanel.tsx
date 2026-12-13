import { useEffect, useMemo, useRef, useState } from "react";
import { basicSetup } from "codemirror";
import { javascript } from "@codemirror/lang-javascript";
import { acceptCompletion, autocompletion, type CompletionContext } from "@codemirror/autocomplete";
import { linter, lintGutter, type Diagnostic } from "@codemirror/lint";
import { EditorState } from "@codemirror/state";
import { EditorView, hoverTooltip, keymap } from "@codemirror/view";
import { oneDark } from "@codemirror/theme-one-dark";
import type { Client } from "../client";
import { EMPTY_SCRIPT } from "../sim/scripting";
import {
  scriptStatusLabel,
  type ScriptRobotState,
} from "../sim/protocol";
import type { LangClient } from "../lang/client";
import type { LangDiagnostic, LangOutlineEntry } from "../lang/protocol";
import { EXAMPLES } from "./examples";
import "./script-panel.css";

const LIBRARY_KEY = "swarm-factory-programs";

/** Which way the world view and information view are arranged. */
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
  orientation: SplitOrientation;
  onOrientationChange(orientation: SplitOrientation): void;
}

/**
 * Code editor inside the robot selection view. Each robot owns one file named after the
 * robot, and Run starts polling its source through the simulation worker.
 */
export function ScriptPanel({
  client,
  lang,
  selectedIds,
  scripts,
  orientation,
  onOrientationChange,
}: ScriptPanelProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const selectedId = selectedIds.length === 1 ? selectedIds[0] : null;
  const script = selectedId === null ? undefined : scripts[selectedId];
  const file = script?.file ?? "script.ts";
  const status = script?.status ?? "stopped";
  const [source, setSource] = useState(script?.source ?? EMPTY_SCRIPT);
  const [diagnostics, setDiagnostics] = useState<LangDiagnostic[]>([]);
  const [outline, setOutline] = useState<LangOutlineEntry[]>([]);
  const [library, setLibrary] = useState<SavedProgram[]>(() => readLibrary());
  const [checking, setChecking] = useState(false);
  const checkVersion = useRef(0);
  const langRef = useRef<LangClient | null>(lang);
  langRef.current = lang;
  const clientRef = useRef<Client | null>(client);
  clientRef.current = client;
  const selectedIdRef = useRef<number | null>(selectedId);
  selectedIdRef.current = selectedId;
  const loadedIdRef = useRef<number | null>(null);
  const loadingRef = useRef(false);
  const checkRef = useRef<(view: EditorView) => void>(() => {});
  const toggleRef = useRef<() => void>(() => {});

  const selected = useMemo(
    () => selectedIds.map((id) => scripts[id]).filter((entry): entry is ScriptRobotState => entry !== undefined),
    [selectedIds, scripts]
  );

  /** Replaces the editor buffer with a saved program. */
  const loadProgramIntoEditor = (program: SavedProgram): void => {
    setSource(program.source);
    const view = viewRef.current;
    if (view !== null) {
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: program.source },
      });
    }
  };

  /** Loads a library program and starts it on the selected robot. */
  const runSavedProgram = (program: SavedProgram): void => {
    const id = selectedIdRef.current;
    if (id === null) {
      return;
    }
    loadProgramIntoEditor(program);
    clientRef.current?.runScript(id, program.source);
  };

  /** Formats the whole buffer through the language service. */
  const formatProgram = async (): Promise<void> => {
    const view = viewRef.current;
    const langClient = langRef.current;
    const id = selectedIdRef.current;
    if (view === null || langClient === null || id === null) {
      return;
    }
    const source = view.state.doc.toString();
    const formatted = await langClient.format(source);
    if (selectedIdRef.current !== id || view.state.doc.toString() !== source) {
      return;
    }
    if (formatted !== source) {
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: formatted },
      });
    }
  };

  /** Persists the current buffer under the robot's file name. */
  const saveProgramToLibrary = (): void => {
    const programName = file.endsWith(".ts") ? file.slice(0, -3) : file;
    const next = [
      ...library.filter((entry) => entry.name !== programName),
      { name: programName, source },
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

  /** Starts or stops polling the selected robot's script. */
  const toggleScript = (): void => {
    const id = selectedIdRef.current;
    if (id === null) {
      return;
    }
    if (status === "running") {
      clientRef.current?.stopScript(id);
      return;
    }
    const text = viewRef.current?.state.doc.toString() ?? source;
    clientRef.current?.runScript(id, text);
  };
  toggleRef.current = toggleScript;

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
    checkRef.current = scheduleLintCheck;

    const view = new EditorView({
      parent: host,
      state: EditorState.create({
        doc: source,
        extensions: [
          basicSetup,
          oneDark,
          javascript(),
          EditorState.tabSize.of(2),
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
          hoverTooltip(
            async (view, position) => {
              const langClient = langRef.current;
              if (langClient === null) {
                return null;
              }
              const documentation = await langClient.hover(
                view.state.doc.toString(),
                position
              );
              if (documentation === null) {
                return null;
              }
              return {
                pos: position,
                create: () => {
                  const dom = document.createElement("div");
                  dom.className = "cm-script-hover";
                  dom.textContent = documentation;
                  return { dom };
                },
              };
            },
            { hideOnChange: true }
          ),
          autocompletion({
            override: [
              async (context: CompletionContext) => {
                const clientRef = langRef.current;
                if (clientRef === null) {
                  return null;
                }
                const word = context.matchBefore(/[\w$]*/);
                const afterDot =
                  context.pos > 0 &&
                  context.state.doc.sliceString(context.pos - 1, context.pos) === ".";
                if (
                  word === null ||
                  (word.from === word.to && !context.explicit && !afterDot)
                ) {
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
              key: "Alt-Shift-f",
              run: () => {
                void formatProgram();
                return true;
              },
            },
            {
              key: "Tab",
              run: (view) => {
                if (acceptCompletion(view)) {
                  return true;
                }
                view.dispatch(view.state.replaceSelection("\t"));
                return true;
              },
            },
            {
              key: "Mod-Enter",
              run: () => {
                toggleRef.current();
                return true;
              },
            },
          ]),
          EditorView.updateListener.of((update) => {
            if (!update.docChanged) {
              return;
            }
            const text = update.state.doc.toString();
            setSource(text);
            if (!loadingRef.current) {
              const id = selectedIdRef.current;
              if (id !== null) {
                clientRef.current?.writeScript(id, text);
              }
              scheduleLintCheck(update.view);
            }
          }),
        ],
      }),
    });
    viewRef.current = view;
    scheduleLintCheck(view);

    // The robot selection view hides the editor when no single robot is selected. Ask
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

  // Load one robot's own file whenever the single selection changes.
  useEffect(() => {
    if (selectedId === null) {
      loadedIdRef.current = null;
      return;
    }
    if (script === undefined || loadedIdRef.current === selectedId) {
      return;
    }
    const view = viewRef.current;
    if (view === null) {
      return;
    }
    loadedIdRef.current = selectedId;
    loadingRef.current = true;
    view.dispatch({
      changes: {
        from: 0,
        to: view.state.doc.length,
        insert: script.source,
      },
      selection: { anchor: 0 },
    });
    loadingRef.current = false;
    setSource(script.source);
    checkRef.current(view);
  }, [selectedId, script]);

  return (
    <section
      className="script-panel"
      aria-label="robot program"
      data-testid="script-panel"
    >
      <header className="script-head">
        <h2>
          robot selection view <span data-testid="script-file">{file}</span>
        </h2>
        <span
          className={`script-state ${status}`}
          data-testid="script-state"
          data-status={status}
        >
          <i aria-hidden="true" /> {scriptStatusLabel(status)}
        </span>
        <button
          type="button"
          data-testid="script-run"
          disabled={client === null || selectedId === null}
          onClick={toggleScript}
        >
          {status === "running" ? "Stop" : "Run"}
        </button>
        <button
          type="button"
          data-testid="script-format"
          disabled={selectedId === null}
          onClick={() => void formatProgram()}
        >
          format
        </button>
        <button
          type="button"
          disabled={selectedId === null}
          onClick={saveProgramToLibrary}
        >
          save
        </button>
        <div className="script-split" role="group" aria-label="editor split">
          <button
            type="button"
            data-testid="split-horizontal"
            aria-pressed={orientation === "horizontal"}
            title="Horizontal split: information view below the world view"
            onClick={() => onOrientationChange("horizontal")}
          >
            horizontal
          </button>
          <button
            type="button"
            data-testid="split-vertical"
            aria-pressed={orientation === "vertical"}
            title="Vertical split: information view beside the world view"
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
                    aria-label={`run ${entry.name}`}
                    onClick={() => runSavedProgram(entry)}
                  >
                    run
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
                    aria-label={`run ${entry.name}`}
                    onClick={() => runSavedProgram(entry)}
                  >
                    run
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
            Select a single robot in the world view to edit its script.
          </p>
        ) : selected.length === 0 ? (
          <p className="muted">Waiting for this robot's script state.</p>
        ) : (
          selected.map((robot) => (
            <article key={robot.id}>
              <header>
                <b>{robot.name}</b> #{robot.id}
                <span>{robot.file}</span>
                <span
                  className={`script-state ${robot.status}`}
                  data-status={robot.status}
                >
                  <i aria-hidden="true" /> {scriptStatusLabel(robot.status)}
                </span>
                <span className={robot.error === null ? "muted" : "error"}>
                  {robot.error === null
                    ? `${robot.steps} nodes`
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
