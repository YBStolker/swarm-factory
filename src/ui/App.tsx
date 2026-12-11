import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { createClient, type Client, type Stats } from "../client";
import { createLangClient, type LangClient } from "../lang/client";
import { parseSave, stringifySave } from "../save/schema";
import { readAutosave, writeAutosave } from "../save/storage";
import { MissionPanel } from "./MissionPanel";
import { ScriptPanel, type SplitOrientation } from "./ScriptPanel";
import { SettingsPanel } from "./SettingsPanel";
import {
  BUILD_KINDS,
  ITEM_INDEX,
  ITEM_KINDS,
  RECIPES,
  RECIPES_BY_ID,
  STRUCTURE_DEFS_BY_KIND,
  buildCost,
  itemCount,
  type BuildKind,
  type ItemKind,
  type RecipeId,
} from "../content";
import type { ScriptRobotState, StructureState } from "../sim/protocol";
import {
  PHASE_APPROACH,
  PHASE_FAILED,
  PHASE_WORK,
  STATE_IDLE,
  STATE_MOVING,
  STATE_WORKING,
  actionLabel,
  reasonLabel,
  scriptStatusLabel,
  type Speed,
} from "../sim/protocol";
import type { RobotView, SceneTool } from "../render/scene";

const SPEEDS: readonly Speed[] = [0, 1, 2, 4];
const SPLIT_KEY = "swarm-factory-split";
const SPLIT_MIN = 28;
const SPLIT_MAX = 72;
const ASSEMBLER_RECIPES = RECIPES.filter(
  (recipe) => recipe.station === "assembler"
);

interface SplitLayout {
  orientation: SplitOrientation;
  /** World view height percentage when the views are stacked. */
  horizontal: number;
  /** World view width percentage when the views sit side by side. */
  vertical: number;
}
const EMPTY_STATS: Stats = {
  tick: 0,
  time: 0,
  speed: 1,
  fps: 0,
  entities: 0,
  hash: 0,
  selection: [],
  world: null,
  target: null,
  scripts: {},
};

/** Composes the world view, its HUD and inspector, and the info view. */
export function App() {
  const hostRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const minimapRef = useRef<HTMLCanvasElement>(null);
  const clientRef = useRef<Client | null>(null);
  const workspaceRef = useRef<HTMLDivElement>(null);
  const draggingSplit = useRef(false);

  const [speed, setSpeed] = useState<Speed>(1);
  const [stats, setStats] = useState<Stats>(EMPTY_STATS);
  const [client, setClient] = useState<Client | null>(null);
  const [lang, setLang] = useState<LangClient | null>(null);
  const [split, setSplit] = useState<SplitLayout>(readSplitLayout);
  const [resizing, setResizing] = useState(false);
  const [saveStatus, setSaveStatus] = useState("");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settings, setSettings] = useState(readSettings);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const bootLoaded = useRef(false);
  const [tool, setTool] = useState<SceneTool>("select");
  const [buildKind, setBuildKind] = useState<BuildKind>("drill");
  const [buildRecipe, setBuildRecipe] = useState<RecipeId>("iron_gear");
  const [rotation, setRotation] = useState(0);

  // Boot the canvas, workers, and minimap once. The cleanup guard prevents an
  // async scene boot from attaching after React has already unmounted.
  useEffect(() => {
    const canvas = canvasRef.current;
    const minimap = minimapRef.current;
    const host = hostRef.current;
    if (canvas === null || minimap === null || host === null) {
      return;
    }

    let alive = true;
    let client: Client | null = null;
    const langClient = createLangClient();

    void createClient(
      canvas,
      minimap,
      host,
      setStats,
      (nextTool): void => setTool(nextTool)
    ).then((created) => {
      if (!alive) {
        created.destroy();
        return;
      }
      client = created;
      clientRef.current = created;
      setClient(created);
      setLang(langClient);
      created.setSpeed(1);
    });

    return () => {
      alive = false;
      client?.destroy();
      clientRef.current = null;
      langClient.destroy();
    };
  }, []);

  // Restore an autosave once per page load. `bootLoaded` keeps a later client
  // refresh from replacing a world the player already started changing.
  useEffect(() => {
    if (client === null || bootLoaded.current) {
      return;
    }
    bootLoaded.current = true;
    void readAutosave()
      .then(async (save) => {
        if (save === null) {
          return;
        }
        const result = await client.loadGame(save);
        setSaveStatus(result.ok ? "autosave restored" : "autosave rejected");
      })
      .catch(() => setSaveStatus("autosave unavailable"));
  }, [client]);

  // Keep the local autosave fresh without generating a snapshot every frame.
  useEffect(() => {
    if (client === null || !settings.autosave) {
      return;
    }
    const timer = window.setInterval(() => {
      void client
        .saveGame()
        .then((save) => writeAutosave(save))
        .catch(() => setSaveStatus("autosave failed"));
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [client, settings.autosave]);

  // Presentation settings are applied outside React so the canvas and editor
  // pick them up without being remounted.
  useEffect(() => {
    client?.setColorblind(settings.colorblind);
    document.body.style.zoom = String(settings.scale);
    localStorage.setItem("swarm-factory-settings", JSON.stringify(settings));
  }, [client, settings]);

  // Persist the pane split separately from gameplay settings so a layout choice
  // survives a new game.
  useEffect(() => {
    localStorage.setItem(SPLIT_KEY, JSON.stringify(split));
  }, [split]);

  /**
   * Converts a pointer position into the active world-view percentage. Keeping
   * one ratio per orientation means switching layouts does not throw away a
   * width or height the player already tuned.
   */
  const resizeSplitToPointer = (clientX: number, clientY: number): void => {
    const workspaceRect = workspaceRef.current?.getBoundingClientRect();
    if (
      workspaceRect === undefined ||
      workspaceRect.width <= 0 ||
      workspaceRect.height <= 0
    ) {
      return;
    }
    const pointerPercent =
      split.orientation === "vertical"
        ? ((clientX - workspaceRect.left) / workspaceRect.width) * 100
        : ((clientY - workspaceRect.top) / workspaceRect.height) * 100;
    const nextRatio = clampSplitRatio(pointerPercent);
    setSplit((current) =>
      current.orientation === "vertical"
        ? { ...current, vertical: nextRatio }
        : { ...current, horizontal: nextRatio }
    );
  };

  /** Claims the split separator for a left-button drag. */
  const beginSplitDrag = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) {
      return;
    }
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    draggingSplit.current = true;
    setResizing(true);
  };

  /** Tracks the split separator while the pointer capture is active. */
  const updateSplitDrag = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (draggingSplit.current) {
      resizeSplitToPointer(event.clientX, event.clientY);
    }
  };

  /** Releases the separator capture and returns the canvas to normal input. */
  const finishSplitDrag = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (!draggingSplit.current) {
      return;
    }
    draggingSplit.current = false;
    setResizing(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  /** Moves the separator from the keyboard for accessible resizing. */
  const adjustSplitWithKeyboard = (
    event: ReactKeyboardEvent<HTMLDivElement>
  ): void => {
    const step = event.shiftKey ? 5 : 1;
    let direction = 0;
    if (split.orientation === "vertical") {
      if (event.key === "ArrowLeft") {
        direction = -step;
      } else if (event.key === "ArrowRight") {
        direction = step;
      }
    } else if (event.key === "ArrowUp") {
      direction = -step;
    } else if (event.key === "ArrowDown") {
      direction = step;
    }
    if (direction === 0) {
      return;
    }
    event.preventDefault();
    setSplit((current) => {
      const nextRatio = clampSplitRatio(
        (current.orientation === "vertical"
          ? current.vertical
          : current.horizontal) + direction
      );
      return current.orientation === "vertical"
        ? { ...current, vertical: nextRatio }
        : { ...current, horizontal: nextRatio };
    });
  };

  /** Switches between stacked and side-by-side panes. */
  const setSplitOrientation = (orientation: SplitOrientation): void => {
    setSplit((current) => ({ ...current, orientation }));
  };

  /** Captures the world, writes the autosave slot, and reports the outcome. */
  const saveCurrentWorld = async (): Promise<void> => {
    if (client === null) {
      return;
    }
    try {
      const save = await client.saveGame();
      await writeAutosave(save);
      setSaveStatus(`saved at tick ${save.tick}`);
    } catch {
      setSaveStatus("save failed");
    }
  };

  /** Loads the autosave slot, if it exists. */
  const loadAutosave = async (): Promise<void> => {
    if (client === null) {
      return;
    }
    try {
      const save = await readAutosave();
      if (save === null) {
        setSaveStatus("no save found");
        return;
      }
      const result = await client.loadGame(save);
      setSaveStatus(result.ok ? `loaded tick ${save.tick}` : result.error ?? "load failed");
    } catch {
      setSaveStatus("load failed");
    }
  };

  /** Downloads the current world as a JSON save file. */
  const exportWorld = async (): Promise<void> => {
    if (client === null) {
      return;
    }
    try {
      const save = await client.saveGame();
      const blob = new Blob([stringifySave(save)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `swarm-factory-${save.tick}.json`;
      link.click();
      URL.revokeObjectURL(url);
      setSaveStatus("exported");
    } catch {
      setSaveStatus("export failed");
    }
  };

  /** Imports a JSON save file after schema validation. */
  const importWorldFile = async (file: File): Promise<void> => {
    if (client === null) {
      return;
    }
    const parsed = parseSave(await file.text());
    if (parsed.save === null) {
      setSaveStatus(parsed.error ?? "invalid save");
      return;
    }
    const result = await client.loadGame(parsed.save);
    setSaveStatus(result.ok ? `imported tick ${parsed.save.tick}` : result.error ?? "import failed");
  };

  /** Changes both React state and the worker's simulation speed. */
  const selectSimulationSpeed = (nextSpeed: Speed): void => {
    setSpeed(nextSpeed);
    clientRef.current?.setSpeed(nextSpeed);
  };

  /** Changes the active map tool and clears stale React state. */
  const selectSceneTool = (nextTool: SceneTool): void => {
    setTool(nextTool);
    clientRef.current?.setTool(nextTool);
  };

  /** Pushes a complete build specification into the scene's placement ghost. */
  const armBuildTool = (
    kind: BuildKind,
    recipe: RecipeId,
    nextRotation: number
  ): void => {
    clientRef.current?.setTool("build", {
      kind,
      recipe: kind === "assembler" ? recipe : null,
      rotation: nextRotation,
    });
  };

  /** Selects a structure or robot type and enters placement mode. */
  const selectBuildKind = (kind: BuildKind): void => {
    setBuildKind(kind);
    setTool("build");
    armBuildTool(kind, buildRecipe, rotation);
  };

  /** Rotates the scene's build ghost and mirrors its rotation in React. */
  const rotateBuildGhost = (): void => {
    if (tool !== "build") {
      return;
    }
    const nextRotation = clientRef.current?.rotateBuild() ?? rotation;
    setRotation(nextRotation);
  };

  /** Updates the assembler recipe while a build ghost is active. */
  const selectBuildRecipe = (recipe: RecipeId): void => {
    setBuildRecipe(recipe);
    if (tool === "build" && buildKind === "assembler") {
      armBuildTool(buildKind, recipe, rotation);
    }
  };

  const selection = stats.selection;
  const selectedIds = selection.map((robot) => robot.id);
  const allWorking =
    selection.length > 0 && selection.every((robot) => robot.working);
  const allWandering =
    selection.length > 0 && selection.every((robot) => robot.wandering);
  const world = stats.world;
  const selectedInventory = emptySelectedInventory(selection);
  const notice =
    world !== null &&
    world.notice !== "" &&
    stats.tick - world.noticeTick < 80
      ? world.notice
      : null;
  const worldViewRatio =
    split.orientation === "vertical" ? split.vertical : split.horizontal;
  const infoMode =
    selection.length === 0
      ? "empty"
      : selection.length === 1
        ? "single"
        : "multi";

  return (
    <div className="app">
      <div
        className={`workspace ${split.orientation}${resizing ? " resizing" : ""}`}
        data-testid="workspace"
        ref={workspaceRef}
      >
        <section
          className="world-view"
          data-testid="world-view"
          aria-label="world view"
          style={{ flexBasis: `${worldViewRatio}%` }}
        >
          <div className="stage" ref={hostRef}>
            <canvas ref={canvasRef} />
          </div>

          <div className="left-stack">
            <header className="hud">
              <h1>
                swarm factory <span>world view · v1.0 hex colony</span>
              </h1>

              <div className="speeds" role="group" aria-label="simulation speed">
                {SPEEDS.map((value) => (
                  <button
                    key={value}
                    type="button"
                    className={value === speed ? "on" : ""}
                    onClick={() => selectSimulationSpeed(value)}
                  >
                    {value === 0 ? "pause" : `${value}×`}
                  </button>
                ))}
              </div>

              <div className="file-actions" role="group" aria-label="save game">
                <button type="button" data-testid="save-game" onClick={() => void saveCurrentWorld()}>
                  save
                </button>
                <button type="button" data-testid="load-game" onClick={() => void loadAutosave()}>
                  load
                </button>
                <button type="button" onClick={() => void exportWorld()}>
                  export
                </button>
                <button type="button" onClick={() => fileInputRef.current?.click()}>
                  import
                </button>
                <button type="button" onClick={() => setSettingsOpen(true)}>
                  settings
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="application/json,.json"
                  hidden
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    if (file !== undefined) {
                      void importWorldFile(file);
                    }
                    event.target.value = "";
                  }}
                />
              </div>
              {saveStatus !== "" && (
                <p className="save-status" data-testid="save-status">
                  {saveStatus}
                </p>
              )}

              <dl>
                <dt>tick</dt>
                <dd data-testid="tick">{stats.tick}</dd>
                <dt>time</dt>
                <dd data-testid="time">{(stats.time / 1000).toFixed(1)}s</dd>
                <dt>fps</dt>
                <dd data-testid="fps">{stats.fps}</dd>
                <dt>robots</dt>
                <dd data-testid="entities">{stats.entities}</dd>
                <dt>selected</dt>
                <dd data-testid="selection-count">{selection.length}</dd>
                <dt>hash</dt>
                <dd data-testid="hash">
                  {stats.hash.toString(16).padStart(8, "0")}
                </dd>
              </dl>

              <div className="tools" role="group" aria-label="tools">
                <button
                  type="button"
                  className={tool === "select" ? "on" : ""}
                  onClick={() => selectSceneTool("select")}
                >
                  select
                </button>
                <button
                  type="button"
                  className={tool === "mine" ? "on" : ""}
                  onClick={() => selectSceneTool("mine")}
                >
                  mine
                </button>
                <button
                  type="button"
                  className={tool === "take" ? "on" : ""}
                  onClick={() => selectSceneTool("take")}
                >
                  take
                </button>
                <button
                  type="button"
                  className={tool === "put" ? "on" : ""}
                  onClick={() => selectSceneTool("put")}
                >
                  put
                </button>
                <button
                  type="button"
                  className={tool === "deconstruct" ? "on" : ""}
                  onClick={() => selectSceneTool("deconstruct")}
                >
                  deconstruct
                </button>
              </div>

              <div className="builds" role="group" aria-label="build">
                {BUILD_KINDS.map((kind) => (
                  <button
                    key={kind}
                    type="button"
                    data-testid={`build-${kind}`}
                    className={tool === "build" && buildKind === kind ? "on" : ""}
                    onClick={() => selectBuildKind(kind)}
                  >
                    {kind} <small>{formatCost(buildCost(kind))}</small>
                  </button>
                ))}
              </div>

              {tool === "build" && (
                <div className="build-options">
                  {buildKind === "assembler" && (
                    <label>
                      recipe{" "}
                      <select
                        value={buildRecipe}
                        onChange={(event) =>
                          selectBuildRecipe(event.target.value as RecipeId)
                        }
                      >
                        {ASSEMBLER_RECIPES.map((recipe) => (
                          <option key={recipe.id} value={recipe.id}>
                            {recipe.id}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  <button type="button" onClick={rotateBuildGhost}>
                    rotate ({rotation})
                  </button>
                  <button type="button" onClick={() => selectSceneTool("select")}>
                    cancel
                  </button>
                </div>
              )}

              <p className="hint">
                select with left click · middle-drag pan · right-click move · select
                robots to fund building · script robots to craft · R rotate ghost
              </p>
            </header>
          </div>

          <div className="minimap">
            <canvas ref={minimapRef} aria-label="minimap" />
          </div>

          {notice !== null && (
            <div className="notice" data-testid="notice">
              {notice}
            </div>
          )}
        </section>

        <div
          className={`split-bar ${split.orientation}`}
          data-testid="split-bar"
          role="separator"
          aria-label="resize views"
          aria-orientation={
            split.orientation === "vertical" ? "vertical" : "horizontal"
          }
          aria-valuemin={SPLIT_MIN}
          aria-valuemax={SPLIT_MAX}
          aria-valuenow={Math.round(worldViewRatio)}
          tabIndex={0}
          onPointerDown={beginSplitDrag}
          onPointerMove={updateSplitDrag}
          onPointerUp={finishSplitDrag}
          onPointerCancel={finishSplitDrag}
          onKeyDown={adjustSplitWithKeyboard}
        >
          <span className="split-grip" aria-hidden="true" />
        </div>

        <section
          className={`info-view ${split.orientation} ${infoMode}`}
          data-testid="info-view"
          aria-label="info view"
        >
          <div className="info-selection" data-testid="inspector">
            {infoMode === "empty" && (
              <div className="info-default">
                <h2 className="info-heading">world information</h2>
                <MissionPanel
                  client={client}
                  world={world}
                  entities={stats.entities}
                  scripted={world?.scripted ?? 0}
                />
              </div>
            )}

            {infoMode === "single" && (
              <div className="info-single">
                <h2 className="info-heading">selection</h2>
                <RobotDetails
                  robot={selection[0]}
                  script={stats.scripts[selection[0].id]}
                  onRename={(name) =>
                    clientRef.current?.rename(selection[0].id, name)
                  }
                />
                <Diagnostics
                  robot={selection[0]}
                  script={stats.scripts[selection[0].id]}
                />
                <SelectionActions
                  client={client}
                  ids={selectedIds}
                  allWorking={allWorking}
                  allWandering={allWandering}
                />
              </div>
            )}

            {infoMode === "multi" && (
              <div className="info-multi">
                <MultiSelection
                  selection={selection}
                  scripts={stats.scripts}
                />
                <SelectionActions
                  client={client}
                  ids={selectedIds}
                  allWorking={allWorking}
                  allWandering={allWandering}
                />
              </div>
            )}

            {stats.target !== null && (
              <div className="info-target">
                <TargetDetails
                  target={stats.target}
                  inventory={selectedInventory}
                  hasSelection={selection.length > 0}
                  onCollect={(item) =>
                    clientRef.current?.collect(
                      stats.target?.x ?? 0,
                      stats.target?.y ?? 0,
                      item
                    )
                  }
                  onDeconstruct={() =>
                    clientRef.current?.deconstruct(
                      stats.target?.x ?? 0,
                      stats.target?.y ?? 0
                    )
                  }
                  onConstruct={() =>
                    clientRef.current?.construct(
                      stats.target?.x ?? 0,
                      stats.target?.y ?? 0
                    )
                  }
                  onOrder={(order) =>
                    clientRef.current?.order(
                      order,
                      stats.target?.x ?? 0,
                      stats.target?.y ?? 0
                    )
                  }
                  onDeposit={(item) =>
                    clientRef.current?.deposit(
                      stats.target?.x ?? 0,
                      stats.target?.y ?? 0,
                      item,
                      10
                    )
                  }
                />
              </div>
            )}
          </div>

          <div className="info-editor" hidden={infoMode !== "single"}>
            <ScriptPanel
              client={client}
              lang={lang}
              selectedIds={selectedIds}
              scripts={stats.scripts}
              orientation={split.orientation}
              onOrientationChange={setSplitOrientation}
            />
          </div>
        </section>
      </div>

      <SettingsPanel
        open={settingsOpen}
        colorblind={settings.colorblind}
        scale={settings.scale}
        autosave={settings.autosave}
        onColorblind={(colorblind) => setSettings((value) => ({ ...value, colorblind }))}
        onScale={(scale) => setSettings((value) => ({ ...value, scale }))}
        onAutosave={(autosave) => setSettings((value) => ({ ...value, autosave }))}
        onClose={() => setSettingsOpen(false)}
      />
    </div>
  );
}

/** Renders one robot's executor, cargo, and script status. */
function RobotDetails({
  robot,
  script,
  onRename,
}: {
  robot: RobotView;
  script?: ScriptRobotState;
  onRename(name: string): void;
}) {
  const cargo = ITEM_KINDS.map((item) => ({
    item,
    count: robot.cargo[ITEM_INDEX[item]] ?? 0,
  })).filter((entry) => entry.count > 0);
  const inventoryCount = cargo.reduce((sum, entry) => sum + entry.count, 0);
  const inventoryCapacity = Math.max(0, robot.capacity - 1);

  return (
    <>
      <dl className="details">
        <dt>id</dt>
        <dd>{robot.id}</dd>
        <dt>name</dt>
        <dd>
          <input
            key={robot.id}
            className="name-input"
            defaultValue={script?.name ?? `robot ${robot.id}`}
            aria-label="robot name"
            onBlur={(event) => onRename(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.currentTarget.blur();
              }
            }}
          />
        </dd>
        <dt>state</dt>
        <dd>{stateName(robot)}</dd>
        <dt>pos</dt>
        <dd>
          {robot.x.toFixed(1)}, {robot.y.toFixed(1)}
        </dd>
        <dt>speed</dt>
        <dd>{robot.speed.toFixed(1)} tiles/s</dd>
        <dt>goal</dt>
        <dd>
          {robot.goalX}, {robot.goalY}
        </dd>
        <dt>path</dt>
        <dd>
          {robot.pathIndex}/{robot.pathLength}
        </dd>
        <dt>loop</dt>
        <dd>{robot.wandering ? "wandering" : "manual"}</dd>
        <dt>pinned</dt>
        <dd>{robot.pinned ? "yes" : "no"}</dd>
        <dt>action</dt>
        <dd>
          {actionName(robot)}
          {robot.actionPhase === PHASE_WORK
            ? ` ${Math.round(robot.actionProgress * 100)}%`
            : ""}
        </dd>
        <dt>holding</dt>
        <dd data-testid="robot-holding">{robot.holding ?? "empty"}</dd>
        <dt>inventory</dt>
        <dd data-testid="robot-inventory">
          {cargo.length === 0
            ? `empty (0/${inventoryCapacity})`
            : `${cargo
                .map((entry) => `${entry.item} ×${entry.count}`)
                .join(", ")} (${inventoryCount}/${inventoryCapacity})`}
        </dd>
        {script !== undefined && (
          <>
            <dt>file</dt>
            <dd data-testid="robot-program">{script.file}</dd>
            <dt>script</dt>
            <dd data-testid="robot-script-status">
              {scriptStatusLabel(script.status)}
            </dd>
          </>
        )}
      </dl>
      {robot.actionPhase === PHASE_FAILED && (
        <p className="error">{reasonLabel(robot.actionReason)}</p>
      )}
      {script?.error !== undefined && script.error !== null && (
        <p className="error">
          {script.error.line}:{script.error.column} {script.error.message}
        </p>
      )}
      {script !== undefined && script.logs.length > 0 && (
        <div className="robot-log" data-testid="robot-log">
          {script.logs.slice(-4).map((line, index) => (
            <div key={`${line}-${index}`}>{line}</div>
          ))}
        </div>
      )}
      {script !== undefined && (
        <pre className="memory" data-testid="robot-memory">
          {JSON.stringify(script.memory, null, 2)}
        </pre>
      )}
    </>
  );
}

/** Explains why one robot is idle, failed, or halted. */
function Diagnostics({
  robot,
  script,
}: {
  robot: RobotView;
  script?: ScriptRobotState;
}) {
  let message = "No problem detected.";
  let tone = "muted";
  if (script?.error !== undefined && script.error !== null) {
    message = `Script halted at ${script.error.line}:${script.error.column}. ${script.error.message}`;
    tone = "error";
  } else if (robot.actionPhase === PHASE_FAILED) {
    message = actionFailureHelp(robot.actionReason);
    tone = "error";
  } else if (script === undefined) {
    message = "This robot has no program. Deploy one from the info view.";
  } else if (robot.working || robot.state === STATE_WORKING) {
    message = "Working as instructed.";
  } else if (robot.state === STATE_IDLE) {
    message = "The script returned null or has no current target.";
  } else if (
    robot.cargo.reduce((sum, count) => sum + count, 0) +
      (robot.holding === null ? 0 : 1) >=
    robot.capacity
  ) {
    message = "Holding slot and inventory are full. Deliver something first.";
  } else {
    message = "Moving toward the current intent.";
  }
  return (
    <section className="diagnostics-panel" data-testid="diagnostics">
      <h2>diagnostics</h2>
      <p className={tone}>{message}</p>
      {script !== undefined && script.logs.length > 0 && (
        <p className="muted">last log: {script.logs[script.logs.length - 1]}</p>
      )}
    </section>
  );
}

/** Turns one executor failure into a concrete next step. */
function actionFailureHelp(reason: number): string {
  switch (reason) {
    case 1:
      return "Out of range. Move closer before acting; ctx.mine does not walk.";
    case 2:
      return "No target there. The resource may be empty or the structure removed.";
    case 3:
      return "Full. Empty the holding slot, inventory, or structure before retrying.";
    case 4:
      return "Empty. There was nothing to take.";
    case 5:
      return "Missing materials. Carry the full build cost or craft the parts.";
    case 6:
      return "Invalid tile. Rocks, structures, and robots block placement.";
    case 7:
      return "Unreachable. Pick a target with a walkable approach tile.";
    case 8:
      return "Hands busy. Free or stow the held item; it must be a recipe input to craft.";
    case 9:
      return "Plan incomplete. Deliver every required material before building.";
    default:
      return "The last action failed. Check the target and try again.";
  }
}

/** Renders aggregate state and a data card for each selected robot. */
function MultiSelection({
  selection,
  scripts,
}: {
  selection: RobotView[];
  scripts: Readonly<Record<number, ScriptRobotState>>;
}) {
  let moving = 0;
  let working = 0;
  for (const robot of selection) {
    if (robot.state === STATE_WORKING || robot.working) {
      working += 1;
    } else if (robot.state === STATE_MOVING) {
      moving += 1;
    }
  }

  const ids = selection.map((robot) => robot.id);
  const shown =
    ids.length > 12 ? `${ids.slice(0, 12).join(", ")}, …` : ids.join(", ");
  const cargo = emptySelectedInventory(selection);

  return (
    <div className="multi">
      <h2 className="info-heading">{selection.length} robots selected</h2>
      <dl className="details">
        <dt>moving</dt>
        <dd>{moving}</dd>
        <dt>working</dt>
        <dd>{working}</dd>
        <dt>idle</dt>
        <dd>{selection.length - moving - working}</dd>
        <dt>ids</dt>
        <dd>{shown}</dd>
        <dt>cargo</dt>
        <dd data-testid="selection-cargo">{formatItems(cargo)}</dd>
      </dl>
      <ul className="robot-list" data-testid="robot-list">
        {selection.map((robot) => {
          const script = scripts[robot.id];
          return (
            <li className="robot-card" key={robot.id}>
              <header>
                <b>{script?.name ?? `robot ${robot.id}`}</b>
                <span>#{robot.id}</span>
              </header>
              <dl className="details">
                <dt>state</dt>
                <dd>{stateName(robot)}</dd>
                <dt>action</dt>
                <dd>{actionName(robot)}</dd>
                <dt>holding</dt>
                <dd>{robot.holding ?? "empty"}</dd>
                <dt>script</dt>
                <dd>{script?.file ?? "—"}</dd>
                <dt>status</dt>
                <dd>{scriptStatusLabel(script?.status ?? "stopped")}</dd>
              </dl>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** Renders the working, wandering, and cancel controls for a selection. */
function SelectionActions({
  client,
  ids,
  allWorking,
  allWandering,
}: {
  client: Client | null;
  ids: readonly number[];
  allWorking: boolean;
  allWandering: boolean;
}) {
  return (
    <div className="actions">
      <button type="button" onClick={() => client?.setWork(ids, !allWorking)}>
        {allWorking ? "Resume work" : "Pin as working"}
      </button>
      <button type="button" onClick={() => client?.setWander(ids, !allWandering)}>
        {allWandering ? "Stop wandering" : "Resume wandering"}
      </button>
      <button type="button" onClick={() => client?.cancelOrders(ids)}>
        Cancel order
      </button>
    </div>
  );
}

interface TargetDetailsProps {
  target: NonNullable<Stats["target"]>;
  inventory: readonly number[];
  hasSelection: boolean;
  onCollect(item?: ItemKind): void;
  onDeconstruct(): void;
  onConstruct(): void;
  onOrder(order: "mine" | "take" | "put"): void;
  onDeposit(item: ItemKind): void;
}

/** Renders the selected tile's structure or resource. */
function TargetDetails({
  target,
  inventory,
  hasSelection,
  onCollect,
  onDeconstruct,
  onConstruct,
  onOrder,
  onDeposit,
}: TargetDetailsProps) {
  const { structure, resource } = target;

  return (
    <section className="target" data-testid="target">
      <h2>target</h2>
      <p className="muted">
        tile {target.x}, {target.y}
      </p>

      {resource !== null && (
        <>
          <dl className="details">
            <dt>resource</dt>
            <dd>{resource.kind}</dd>
            <dt>amount</dt>
            <dd>{resource.amount}</dd>
          </dl>
          <div className="actions">
            <button
              type="button"
              disabled={!hasSelection}
              onClick={() => onOrder("mine")}
            >
              Mine with selected
            </button>
          </div>
        </>
      )}

      {structure !== null && (
        <StructureDetails
          structure={structure}
          inventory={inventory}
          hasSelection={hasSelection}
          onCollect={onCollect}
          onDeconstruct={onDeconstruct}
          onConstruct={onConstruct}
          onOrder={onOrder}
          onDeposit={onDeposit}
        />
      )}
    </section>
  );
}

interface StructureDetailsProps {
  structure: StructureState;
  inventory: readonly number[];
  hasSelection: boolean;
  onCollect(item?: ItemKind): void;
  onDeconstruct(): void;
  onConstruct(): void;
  onOrder(order: "take" | "put"): void;
  onDeposit(item: ItemKind): void;
}

/** Renders structure buffers, fuel, recipe, and player actions. */
function StructureDetails({
  structure,
  inventory,
  hasSelection,
  onCollect,
  onDeconstruct,
  onConstruct,
  onOrder,
  onDeposit,
}: StructureDetailsProps) {
  const definition = STRUCTURE_DEFS_BY_KIND[structure.kind];
  const plan = structure.plan;
  const storage =
    !plan && (structure.kind === "hub" || structure.kind === "chest");
  const required = structureRequirements(structure.kind);
  const complete = ITEM_KINDS.every(
    (item) =>
      structure.input[ITEM_INDEX[item]] >= (required[ITEM_INDEX[item]] ?? 0)
  );
  const relevant = depositItems(structure);
  const stored = ITEM_KINDS.filter(
    (item) => (structure.input[ITEM_INDEX[item]] ?? 0) > 0
  );
  const input = formatItems(structure.input);
  const output = formatItems(structure.output);

  return (
    <>
      <dl className="details">
        <dt>structure</dt>
        <dd>
          {plan ? `${structure.kind} plan` : structure.kind} #{structure.id}
        </dd>
        {plan ? (
          <>
            <dt>required</dt>
            <dd>{formatItems(required)}</dd>
            <dt>delivered</dt>
            <dd>{input}</dd>
            <dt>status</dt>
            <dd>
              {complete
                ? "ready to build"
                : `${ITEM_KINDS.reduce(
                    (sum, item) =>
                      sum + (structure.input[ITEM_INDEX[item]] ?? 0),
                    0
                  )} / ${required.reduce((sum, count) => sum + count, 0)}`}
            </dd>
            {structure.recipe !== null && (
              <>
                <dt>recipe</dt>
                <dd>{structure.recipe}</dd>
              </>
            )}
          </>
        ) : storage ? (
          <>
            <dt>contents</dt>
            <dd>{input}</dd>
            <dt>capacity</dt>
            <dd>{definition.capacity}</dd>
          </>
        ) : (
          <>
            <dt>fuel</dt>
            <dd>{structure.fuel}</dd>
            <dt>progress</dt>
            <dd>{Math.round(structure.progress * 100)}%</dd>
            <dt>recipe</dt>
            <dd>{structure.recipe ?? "—"}</dd>
            <dt>input</dt>
            <dd>{input}</dd>
            <dt>output</dt>
            <dd>{output}</dd>
            <dt>capacity</dt>
            <dd>
              {definition.inputCap > 0 ? `${definition.inputCap} in` : ""}
              {definition.outputCap > 0 ? ` / ${definition.outputCap} out` : ""}
            </dd>
          </>
        )}
      </dl>

      <div className="actions">
        {!plan && (
          <button
            type="button"
            disabled={!hasSelection}
            onClick={() => onCollect()}
          >
            {storage ? "Collect storage" : "Collect output"}
          </button>
        )}
        {hasSelection && !plan && (
          <button type="button" onClick={() => onOrder("take")}>
            Take with selected
          </button>
        )}
        {hasSelection && (
          <button type="button" onClick={() => onOrder("put")}>
            Put with selected
          </button>
        )}
        {plan && (
          <button
            type="button"
            data-testid="construct-plan"
            disabled={!hasSelection || !complete}
            onClick={onConstruct}
          >
            Build with selected
          </button>
        )}
        {structure.kind !== "hub" && (
          <button
            type="button"
            disabled={!hasSelection && !plan}
            title={
              plan
                ? "Cancels the plan; delivered materials are lost"
                : "Refunds the build cost; stored contents are lost"
            }
            onClick={onDeconstruct}
          >
            {plan ? "Cancel plan" : "Deconstruct"}
          </button>
        )}
      </div>

      {storage && stored.length > 0 && (
        <div className="deposit">
          <h3>withdraw to selected</h3>
          {stored.map((item) => (
            <button
              key={item}
              type="button"
              data-testid={`withdraw-${item}`}
              disabled={!hasSelection}
              onClick={() => onCollect(item)}
            >
              {item} ×{Math.min(10, structure.input[ITEM_INDEX[item]] ?? 0)}
            </button>
          ))}
        </div>
      )}

      {relevant.length > 0 && (
        <div className="deposit">
          <h3>deposit from selected cargo</h3>
          {relevant.map((item) => {
            const count = itemCount(inventory, item);
            return (
              <button
                key={item}
                type="button"
                data-testid={`deposit-${item}`}
                disabled={count <= 0}
                onClick={() => onDeposit(item)}
              >
                {item} ×{Math.min(10, count)}
              </button>
            );
          })}
        </div>
      )}
    </>
  );
}

/** Lists the items a structure accepts from selected robot cargo. */
function depositItems(structure: StructureState): ItemKind[] {
  if (structure.plan) {
    const required = structureRequirements(structure.kind);
    return ITEM_KINDS.filter(
      (item) =>
        (required[ITEM_INDEX[item]] ?? 0) >
        (structure.input[ITEM_INDEX[item]] ?? 0)
    );
  }
  if (structure.kind === "hub" || structure.kind === "chest") {
    return [...ITEM_KINDS];
  }
  if (structure.kind === "drill") {
    return ["coal"];
  }
  if (structure.kind === "furnace") {
    return ["iron_ore", "copper_ore", "coal"];
  }
  if (structure.kind === "assembler") {
    const recipe =
      structure.recipe === null ? null : RECIPES_BY_ID[structure.recipe];
    if (recipe === null) {
      return [];
    }
    return ITEM_KINDS.filter((item) => (recipe.inputs[item] ?? 0) > 0);
  }
  return [...ITEM_KINDS];
}

/** Exact build-cost inventory for a structure kind. */
function structureRequirements(kind: StructureState["kind"]): number[] {
  const required = new Array<number>(ITEM_KINDS.length).fill(0);
  const cost = STRUCTURE_DEFS_BY_KIND[kind].cost;
  for (const item of ITEM_KINDS) {
    required[ITEM_INDEX[item]] = cost[item] ?? 0;
  }
  return required;
}

/** Sums the cargo of every selected robot for crafting and deposits. */
function emptySelectedInventory(selection: readonly RobotView[]): number[] {
  const total = new Array<number>(ITEM_KINDS.length).fill(0);
  for (const robot of selection) {
    for (const item of ITEM_KINDS) {
      total[ITEM_INDEX[item]] += robot.cargo[ITEM_INDEX[item]] ?? 0;
    }
    if (robot.holding !== null) {
      total[ITEM_INDEX[robot.holding]] += 1;
    }
  }
  return total;
}

/** Formats a cargo array as readable item counts. */
function formatItems(items: readonly number[]): string {
  const parts: string[] = [];
  for (const item of ITEM_KINDS) {
    const count = items[ITEM_INDEX[item]] ?? 0;
    if (count > 0) {
      parts.push(`${item} ×${count}`);
    }
  }
  return parts.length === 0 ? "empty" : parts.join(", ");
}

/** Formats a cost record as a readable list. */
function formatCost(cost: Readonly<Partial<Record<ItemKind, number>>>): string {
  return ITEM_KINDS.filter((item) => (cost[item] ?? 0) > 0)
    .map((item) => `${cost[item]} ${item}`)
    .join(" + ");
}

/** Names a robot's current action, including failure. */
function actionName(robot: RobotView): string {
  if (robot.actionPhase === PHASE_FAILED) {
    return "failed";
  }
  if (robot.actionPhase === PHASE_APPROACH) {
    return "approaching";
  }
  return actionLabel(robot.action);
}

/** Keeps the world view from collapsing or hiding the info view. */
function clampSplitRatio(ratio: number): number {
  return Math.min(SPLIT_MAX, Math.max(SPLIT_MIN, Math.round(ratio * 10) / 10));
}

/** Reads the persisted split orientation and per-orientation ratios. */
function readSplitLayout(): SplitLayout {
  try {
    const raw = localStorage.getItem(SPLIT_KEY);
    if (raw !== null) {
      const parsed = JSON.parse(raw) as Partial<SplitLayout>;
      return {
        orientation: parsed.orientation === "vertical" ? "vertical" : "horizontal",
        horizontal:
          typeof parsed.horizontal === "number"
            ? clampSplitRatio(parsed.horizontal)
            : 55,
        vertical:
          typeof parsed.vertical === "number"
            ? clampSplitRatio(parsed.vertical)
            : 65,
      };
    }
  } catch {
    // Fall through to the default when storage is blocked or malformed.
  }
  return { orientation: "horizontal", horizontal: 55, vertical: 65 };
}

interface AppSettings {
  colorblind: boolean;
  scale: number;
  autosave: boolean;
}

/** Reads persisted presentation settings, falling back to safe defaults. */
function readSettings(): AppSettings {
  try {
    const raw = localStorage.getItem("swarm-factory-settings");
    if (raw !== null) {
      const parsed = JSON.parse(raw) as Partial<AppSettings>;
      return {
        colorblind: parsed.colorblind === true,
        scale:
          typeof parsed.scale === "number"
            ? Math.min(1.2, Math.max(0.8, parsed.scale))
            : 1,
        autosave: parsed.autosave !== false,
      };
    }
  } catch {
    // Fall through to defaults when storage is blocked or malformed.
  }
  return { colorblind: false, scale: 1, autosave: true };
}

/** Names a robot's movement or script state. */
function stateName(robot: RobotView): string {
  if (robot.actionPhase === PHASE_FAILED) {
    return "failed";
  }
  if (robot.actionPhase === PHASE_APPROACH) {
    return "approaching";
  }
  if (robot.working || robot.state === STATE_WORKING) {
    return "working";
  }
  if (robot.state === STATE_MOVING) {
    return "moving";
  }
  return "idle";
}
