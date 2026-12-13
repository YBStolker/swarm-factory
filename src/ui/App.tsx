import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { createClient, type Client, type Stats, type TargetView } from "../client";
import type { TakeInteraction } from "../client";
import { createLangClient, type LangClient } from "../lang/client";
import { parseSave, stringifySave } from "../save/schema";
import {
  readAutosave,
  readAutosaveInfo,
  writeAutosave,
  type AutosaveInfo,
} from "../save/storage";
import { MissionPanel } from "./MissionPanel";
import { ScriptPanel, type SplitOrientation } from "./ScriptPanel";
import { SettingsPanel } from "./SettingsPanel";
import {
  BUILDABLE_STRUCTURE_KINDS,
  ITEM_KINDS,
  RECIPES,
  STRUCTURE_DEFS_BY_KIND,
  addItem,
  buildCost,
  inventoryCount,
  itemCount,
  workbenchRequirements,
  type Inventory,
  type ItemKind,
  type RecipeId,
  type StructureKind,
} from "../content";
import type {
  ScriptErrorState,
  ScriptRobotState,
  StructureState,
} from "../sim/protocol";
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
import type { RobotView } from "../render/scene";

const SPEEDS: readonly Speed[] = [0, 1, 2, 4];
const ASSEMBLER_RECIPES = RECIPES.filter(
  (recipe) => recipe.station === "assembler"
);
const SPLIT_KEY = "swarm-factory-split";
const SPLIT_MIN = 28;
const SPLIT_MAX = 72;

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
  takeInteraction: null,
  world: null,
  target: null,
  targets: [],
  scripts: {},
};

/** Formats elapsed world time as a compact duration. */
function formatWorldTime(milliseconds: number): string {
  const totalSeconds = Math.max(0, Math.floor(milliseconds / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) {
    return `${hours}h ${minutes}m ${seconds}s`;
  }
  if (minutes > 0) {
    return `${minutes}m ${seconds}s`;
  }
  return `${seconds}s`;
}

/** Formats a build cost as a readable list. */
function formatCost(
  cost: Readonly<Partial<Record<ItemKind, number>>>
): string {
  return ITEM_KINDS.filter((item) => (cost[item] ?? 0) > 0)
    .map((item) => `${cost[item]} ${item}`)
    .join(" + ");
}

/** Formats a wall-clock timestamp, or unknown for legacy saves. */
function formatSavedAt(savedAt: number | null): string {
  if (savedAt === null) {
    return "unknown";
  }
  const date = new Date(savedAt);
  return Number.isNaN(date.getTime()) ? "unknown" : date.toLocaleString();
}

/** Names the selection view currently shown inside the information view. */
function selectionViewName(
  mode: "empty" | "single" | "multi" | "target",
  targets: readonly TargetView[]
): string {
  if (mode === "empty") {
    return "no selection view";
  }
  if (mode === "single") {
    return "robot selection view";
  }
  if (mode === "multi") {
    return "multiple robots selection view";
  }
  if (targets.length > 1) {
    if (targets.every((target) => target.structure !== null)) {
      return "multiple structures selection view";
    }
    if (targets.every((target) => target.resource !== null)) {
      return "multiple ore veins selection view";
    }
    return "multiple targets selection view";
  }
  const target = targets[0];
  if (target?.structure !== undefined && target.structure !== null) {
    return `${target.structure.kind} selection view`;
  }
  if (target?.resource !== undefined && target.resource !== null) {
    return `${target.resource.kind.replace("_vein", "")} vein selection view`;
  }
  return "selection view";
}

/** Composes the world view, its HUD and inspector, and the information view. */
export function App() {
  const hostRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const minimapRef = useRef<HTMLCanvasElement>(null);
  const clientRef = useRef<Client | null>(null);
  const workspaceRef = useRef<HTMLDivElement>(null);
  const draggingSplit = useRef(false);

  const [speed, setSpeed] = useState<Speed>(0);
  const [stats, setStats] = useState<Stats>(EMPTY_STATS);
  const [client, setClient] = useState<Client | null>(null);
  const [lang, setLang] = useState<LangClient | null>(null);
  const [split, setSplit] = useState<SplitLayout>(readSplitLayout);
  const [resizing, setResizing] = useState(false);
  const [saveStatus, setSaveStatus] = useState("");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settings, setSettings] = useState(readSettings);
  const [menuOpen, setMenuOpen] = useState(true);
  const [menuSave, setMenuSave] = useState<AutosaveInfo | null | undefined>(
    undefined
  );
  const [menuStatus, setMenuStatus] = useState("");
  const [menuBusy, setMenuBusy] = useState(false);
  const [planKind, setPlanKind] = useState<Exclude<
    StructureKind,
    "hub"
  > | null>(null);
  const [planRecipe, setPlanRecipe] = useState<RecipeId>("iron_gear");
  const fileInputRef = useRef<HTMLInputElement>(null);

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
      setStats
    ).then((created) => {
      if (!alive) {
        created.destroy();
        return;
      }
      client = created;
      clientRef.current = created;
      setClient(created);
      setLang(langClient);
      created.setSpeed(0);
    });

    return () => {
      alive = false;
      client?.destroy();
      clientRef.current = null;
      langClient.destroy();
    };
  }, []);

  // Read the local save summary once so the opening menu can describe it.
  useEffect(() => {
    let alive = true;
    void readAutosaveInfo()
      .then((info) => {
        if (alive) {
          setMenuSave(info);
        }
      })
      .catch(() => {
        if (alive) {
          setMenuSave(null);
        }
      });
    return () => {
      alive = false;
    };
  }, []);

  // Keep the local autosave fresh without generating a snapshot every frame.
  // The world stays paused behind the opening menu and must not overwrite the
  // save the player is about to load.
  useEffect(() => {
    if (client === null || !settings.autosave || menuOpen) {
      return;
    }
    const timer = window.setInterval(() => {
      void client
        .saveGame()
        .then((save) => writeAutosave(save))
        .catch(() => setSaveStatus("autosave failed"));
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [client, settings.autosave, menuOpen]);

  // Escape is handled by the scene; mirror it in React so the plan buttons
  // stop looking armed after the scene leaves build mode.
  useEffect(() => {
    if (planKind === null) {
      return;
    }
    const cancel = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        setPlanKind(null);
        clientRef.current?.cancelPlan();
      }
    };
    window.addEventListener("keydown", cancel);
    return () => window.removeEventListener("keydown", cancel);
  }, [planKind]);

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

  /** Leaves plan placement and returns to selection. */
  const cancelPlanPlacement = (): void => {
    setPlanKind(null);
    clientRef.current?.cancelPlan();
  };

  /** Arms plan placement for one building kind. */
  const startPlanPlacement = (
    kind: Exclude<StructureKind, "hub">
  ): void => {
    if (planKind === kind) {
      cancelPlanPlacement();
      return;
    }
    setPlanKind(kind);
    clientRef.current?.startPlan(
      kind,
      kind === "assembler" ? planRecipe : null
    );
  };

  /** Changes the assembler recipe before or during plan placement. */
  const selectPlanRecipe = (recipe: RecipeId): void => {
    setPlanRecipe(recipe);
    if (planKind === "assembler") {
      clientRef.current?.startPlan("assembler", recipe);
    }
  };

  /** Starts the fresh, paused world that is already behind the menu. */
  const startNewGame = (): void => {
    if (client === null) {
      return;
    }
    setSaveStatus("");
    setMenuStatus("");
    setMenuOpen(false);
    selectSimulationSpeed(1);
  };

  /** Loads the local autosave from the opening menu. */
  const loadGameFromMenu = async (): Promise<void> => {
    if (client === null || menuSave === undefined || menuSave === null) {
      return;
    }
    setMenuBusy(true);
    setMenuStatus("");
    try {
      const result = await client.loadGame(menuSave.save);
      if (!result.ok) {
        setMenuStatus(result.error ?? "load failed");
        return;
      }
      setSaveStatus(`loaded tick ${menuSave.save.tick}`);
      setMenuOpen(false);
      selectSimulationSpeed(1);
    } catch {
      setMenuStatus("load failed");
    } finally {
      setMenuBusy(false);
    }
  };

  const selection = stats.selection;
  const targets = stats.targets;
  const selectedIds = selection.map((robot) => robot.id);
  const allWorking =
    selection.length > 0 && selection.every((robot) => robot.working);
  const allWandering =
    selection.length > 0 && selection.every((robot) => robot.wandering);
  const world = stats.world;
  const notice =
    world !== null &&
    world.notice !== "" &&
    stats.tick - world.noticeTick < 80
      ? world.notice
      : null;
  const worldViewRatio =
    split.orientation === "vertical" ? split.vertical : split.horizontal;
  const infoMode: "empty" | "single" | "multi" | "target" =
    selection.length > 0
      ? selection.length === 1
        ? "single"
        : "multi"
      : targets.length > 0
        ? "target"
        : "empty";
  const selectionViewLabel =
    stats.takeInteraction === null
      ? selectionViewName(infoMode, targets)
      : "take interaction view";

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
          aria-label="information view"
        >
          <div
            className="info-selection"
            data-testid="inspector"
            data-view={selectionViewLabel}
            aria-label={selectionViewLabel}
          >
            <h2
              className="info-heading"
              data-testid="selection-view-label"
            >
              {selectionViewLabel}
            </h2>
            {infoMode === "empty" && (
              <div className="info-default">
                <header className="hud" data-testid="world-panel">
                  <h1>
                    swarm factory <span>world view · v1.0 square colony</span>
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

                  <div
                    className="builds"
                    role="group"
                    aria-label="place building plans"
                  >
                    {BUILDABLE_STRUCTURE_KINDS.map((kind) => (
                      <button
                        key={kind}
                        type="button"
                        data-testid={`plan-${kind}`}
                        className={planKind === kind ? "on" : ""}
                        onClick={() => startPlanPlacement(kind)}
                      >
                        {kind} <small>{formatCost(buildCost(kind))}</small>
                      </button>
                    ))}
                  </div>

                  {planKind !== null && (
                    <div className="build-options" data-testid="plan-options">
                      {planKind === "assembler" && (
                        <label>
                          recipe{" "}
                          <select
                            data-testid="plan-recipe"
                            value={planRecipe}
                            onChange={(event) =>
                              selectPlanRecipe(event.target.value as RecipeId)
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
                      <button
                        type="button"
                        data-testid="cancel-plan"
                        onClick={cancelPlanPlacement}
                      >
                        cancel
                      </button>
                    </div>
                  )}

                  {planKind !== null && (
                    <p className="hint" data-testid="plan-hint">
                      Click a free square to place the {planKind} plan. Then have
                      a script deliver materials with ctx.doPut and finish it with
                      ctx.doConstruct.
                    </p>
                  )}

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
                    <dd data-testid="selection-count">
                      {selection.length + stats.targets.length}
                    </dd>
                    <dt>hash</dt>
                    <dd data-testid="hash">
                      {stats.hash.toString(16).padStart(8, "0")}
                    </dd>
                  </dl>

                  <p className="hint">
                    left-click select · middle-drag pan · right-click ore to mine,
                    a structure to send the crew and put cargo, or ground to move.
                    Build through scripts with ctx.doBuild, or place a plan with
                    the buttons above.
                  </p>
                </header>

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
                {stats.takeInteraction === null ? (
                  <>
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
                  </>
                ) : (
                  <TakeInteractionView
                    interaction={stats.takeInteraction}
                    robotName={
                      stats.scripts[stats.takeInteraction.robotId]?.name ??
                      `robot ${stats.takeInteraction.robotId}`
                    }
                    onTake={(item) => clientRef.current?.takeItem(item)}
                  />
                )}
              </div>
            )}

            {infoMode === "multi" && (
              <div className="info-multi">
                <MultiSelection
                  selection={selection}
                  scripts={stats.scripts}
                  onSelect={(id) => clientRef.current?.focusRobot(id)}
                  onDeselect={(id) => clientRef.current?.deselectRobot(id)}
                />
                <SelectionActions
                  client={client}
                  ids={selectedIds}
                  allWorking={allWorking}
                  allWandering={allWandering}
                />
              </div>
            )}

            {infoMode === "target" && (
              <div className="info-target">
                {targets.length === 1 ? (
                  <TargetDetails
                    target={targets[0]}
                    errors={world?.errors ?? []}
                    onCenter={(x, y) => clientRef.current?.centerOnTile(x, y)}
                    onPattern={(recipe) => {
                      if (targets[0].structure !== null) {
                        clientRef.current?.setPattern(
                          targets[0].structure.id,
                          recipe
                        );
                      }
                    }}
                  />
                ) : (
                  <TargetList
                    targets={targets}
                    onSelect={(target) => {
                      const kind =
                        target.structure !== null
                          ? "structure"
                          : target.resource !== null
                            ? "resource"
                            : null;
                      if (kind !== null) {
                        clientRef.current?.focusTarget(
                          kind,
                          target.x,
                          target.y
                        );
                      }
                    }}
                    onDeselect={(target) => {
                      const kind =
                        target.structure !== null
                          ? "structure"
                          : target.resource !== null
                            ? "resource"
                            : null;
                      if (kind !== null) {
                        clientRef.current?.deselectTarget(
                          kind,
                          target.x,
                          target.y
                        );
                      }
                    }}
                  />
                )}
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

      {menuOpen && (
        <div
          className="opening-menu"
          data-testid="opening-menu"
          role="dialog"
          aria-modal="true"
          aria-labelledby="opening-title"
        >
          <div className="menu-card">
            <p className="menu-kicker">v1.0 · square colony</p>
            <h1 id="opening-title">swarm factory</h1>
            <p className="menu-intro">
              Program a robot swarm to mine, smelt, and build across a finite
              square map.
            </p>

            <div className="menu-actions">
              <button
                type="button"
                data-testid="new-game"
                autoFocus
                disabled={client === null || menuBusy}
                onClick={startNewGame}
              >
                new game
              </button>
              <button
                type="button"
                data-testid="load-game-menu"
                disabled={
                  client === null ||
                  menuSave === undefined ||
                  menuSave === null ||
                  menuBusy
                }
                onClick={() => void loadGameFromMenu()}
              >
                load game
              </button>
            </div>

            <section
              className="menu-save"
              data-testid="menu-save"
              aria-label="local save"
            >
              <h2>local save</h2>
              {menuSave === undefined ? (
                <p className="muted">checking…</p>
              ) : menuSave === null ? (
                <p className="muted">no local save</p>
              ) : (
                <dl>
                  <dt>world time</dt>
                  <dd data-testid="menu-world-time">
                    {formatWorldTime(menuSave.save.time)}
                  </dd>
                  <dt>last saved</dt>
                  <dd data-testid="menu-saved-at">
                    {formatSavedAt(menuSave.savedAt)}
                  </dd>
                  <dt>tick</dt>
                  <dd data-testid="menu-tick">{menuSave.save.tick}</dd>
                </dl>
              )}
            </section>

            {menuStatus !== "" && (
              <p
                className="menu-status"
                role="status"
                data-testid="menu-status"
              >
                {menuStatus}
              </p>
            )}
          </div>
        </div>
      )}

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
  const cargo = robot.cargo;
  const cargoTotal = cargo.reduce((sum, entry) => sum + entry.count, 0);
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
                .join(", ")} (${cargoTotal}/${inventoryCapacity})`}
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
    message = "This robot has no program. Deploy one from the robot selection view.";
  } else if (robot.working || robot.state === STATE_WORKING) {
    message = "Working as instructed.";
  } else if (robot.state === STATE_IDLE) {
    message = "The script returned null or has no current target.";
  } else if (
    inventoryCount(robot.cargo) +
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
      return "Out of range. Stand in a free square next to it; ctx.doMine does not walk.";
    case 2:
      return "No target there. The resource may be empty or the structure removed.";
    case 3:
      return "Full. Empty the holding slot, inventory, or structure before retrying.";
    case 4:
      return "Empty. There was nothing to take.";
    case 5:
      return "Missing materials. Carry the full build cost or craft the parts.";
    case 6:
      return "Invalid tile. Ore, structures, and robots block placement.";
    case 7:
      return "Unreachable. Pick a target with a walkable approach tile.";
    case 8:
      return "Hands busy. Free or stow the held item; it must be a recipe input to craft.";
    case 9:
      return "Plan incomplete. Deliver every required material before building.";
    case 10:
      return "Busy. Another robot is interacting with that tile.";
    case 11:
      return "No pattern. Set an item on the workbench first.";
    default:
      return "The last action failed. Check the target and try again.";
  }
}

/** Renders aggregate state and a data card for each selected robot. */
function MultiSelection({
  selection,
  scripts,
  onSelect,
  onDeselect,
}: {
  selection: RobotView[];
  scripts: Readonly<Record<number, ScriptRobotState>>;
  onSelect(id: number): void;
  onDeselect(id: number): void;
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
      <p className="muted">
        Click a card to focus it; right-click to remove it from the selection.
      </p>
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
          const name = script?.name ?? `robot ${robot.id}`;
          return (
            <li
              className="robot-card"
              key={robot.id}
              data-testid={`robot-chip-${robot.id}`}
              role="button"
              tabIndex={0}
              aria-label={`Select ${name}`}
              onClick={() => onSelect(robot.id)}
              onContextMenu={(event) => {
                event.preventDefault();
                onDeselect(robot.id);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  onSelect(robot.id);
                }
              }}
            >
              <header>
                <b>{name}</b>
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

/** Renders a homogeneous list of selected structures or ore veins. */
function TargetList({
  targets,
  onSelect,
  onDeselect,
}: {
  targets: readonly TargetView[];
  onSelect(target: TargetView): void;
  onDeselect(target: TargetView): void;
}) {
  return (
    <section className="target" data-testid="target">
      <h2 className="info-heading">{targets.length} targets</h2>
      <p className="muted">
        {targets.length} selected · click a row to focus it; right-click to
        remove it.
      </p>
      <ul className="target-list" data-testid="target-list">
        {targets.map((target) => {
          const structure = target.structure;
          const resource = target.resource;
          return (
            <li key={`${target.x},${target.y}`}>
              <button
                type="button"
                data-testid={`target-chip-${target.x}-${target.y}`}
                onClick={() => onSelect(target)}
                onContextMenu={(event) => {
                  event.preventDefault();
                  onDeselect(target);
                }}
              >
                tile {target.x}, {target.y}:{" "}
                {structure !== null
                  ? `${structure.plan ? "plan " : ""}${structure.kind} #${structure.id}`
                  : resource !== null
                    ? `${resource.kind} ${resource.amount} / ${resource.max}`
                    : "unknown"}
              </button>
            </li>
          );
        })}
      </ul>
      <p className="muted">
        Target views are informational. Select robots and right-click the map,
        or use a script, to act.
      </p>
    </section>
  );
}

interface TargetDetailsProps {
  target: NonNullable<Stats["target"]>;
  errors: readonly ScriptErrorState[];
  onCenter(x: number, y: number): void;
  onPattern(recipe: RecipeId | null): void;
}

/** Renders the selected tile's structure or resource. */
function TargetDetails({
  target,
  errors,
  onCenter,
  onPattern,
}: TargetDetailsProps) {
  const { structure, resource } = target;

  return (
    <section className="target" data-testid="target">
      <p className="muted">
        tile {target.x}, {target.y}
      </p>

      {resource !== null && (
        <>
          <dl className="details">
            <dt>resource</dt>
            <dd>{resource.kind}</dd>
            <dt>ore</dt>
            <dd>
              {resource.amount} / {resource.max}
            </dd>
          </dl>
        </>
      )}

      {structure !== null && (
        <StructureDetails structure={structure} onPattern={onPattern} />
      )}

      {structure !== null && structure.kind === "hub" && (
        <StoppedRobotsPanel errors={errors} onCenter={onCenter} />
      )}
    </section>
  );
}

/** Lists the items the selected robot can take from a reached structure. */
function TakeInteractionView({
  interaction,
  robotName,
  onTake,
}: {
  interaction: TakeInteraction;
  robotName: string;
  onTake(item: ItemKind): void;
}) {
  return (
    <div className="take-interaction" data-testid="take-interaction">
      <p className="muted">
        {robotName} at {interaction.structure.kind} #
        {interaction.structure.id}
      </p>
      <div className="deposit">
        <h3>take an item</h3>
        <table className="take-table">
          <thead>
            <tr>
              <th scope="col">count</th>
              <th scope="col">item</th>
              <th scope="col">action</th>
            </tr>
          </thead>
          <tbody>
            {interaction.items.map((entry) => (
              <tr key={entry.item}>
                <td>{entry.count}</td>
                <td>{entry.item}</td>
                <td>
                  <button
                    type="button"
                    data-testid={`take-${entry.item}`}
                    onClick={() => onTake(entry.item)}
                  >
                    Take
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** Lists robots stopped by script errors; clicking one centres the camera. */
function StoppedRobotsPanel({
  errors,
  onCenter,
}: {
  errors: readonly ScriptErrorState[];
  onCenter(x: number, y: number): void;
}) {
  return (
    <div className="deposit error-robots" data-testid="error-robots">
      <h3>stopped with errors</h3>
      {errors.length === 0 ? (
        <p className="muted">none</p>
      ) : (
        errors.map((entry) => (
          <button
            key={entry.id}
            type="button"
            aria-label={`Center camera on ${entry.name}`}
            title={entry.message}
            onClick={() => onCenter(entry.x, entry.y)}
          >
            <b>{entry.name}</b> <span>{entry.message}</span>
          </button>
        ))
      )}
    </div>
  );
}

interface StructureDetailsProps {
  structure: StructureState;
  onPattern(recipe: RecipeId | null): void;
}

/** Renders structure buffers, fuel, recipe, and plan progress. */
function StructureDetails({ structure, onPattern }: StructureDetailsProps) {
  const definition = STRUCTURE_DEFS_BY_KIND[structure.kind];
  const plan = structure.plan;
  const storage =
    !plan && (structure.kind === "hub" || structure.kind === "chest");
  const workbench = !plan && structure.kind === "workbench";
  const required = structureRequirements(structure.kind);
  const patternRequired = workbench
    ? workbenchRequirements(structure.recipe)
    : required;
  const complete = ITEM_KINDS.every(
    (item) =>
      itemCount(structure.input, item) >= itemCount(patternRequired, item)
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
                : `${inventoryCount(structure.input)} / ${inventoryCount(
                    required
                  )}`}
            </dd>
            {structure.recipe !== null && (
              <>
                <dt>recipe</dt>
                <dd>{structure.recipe}</dd>
              </>
            )}
          </>
        ) : workbench ? (
          <>
            <dt>pattern</dt>
            <dd>
              <select
                data-testid="workbench-pattern"
                value={structure.recipe ?? ""}
                onChange={(event) =>
                  onPattern(
                    event.target.value === ""
                      ? null
                      : (event.target.value as RecipeId)
                  )
                }
              >
                <option value="">none</option>
                {RECIPES.map((recipe) => (
                  <option key={recipe.id} value={recipe.id}>
                    {recipe.id}
                  </option>
                ))}
              </select>
            </dd>
            <dt>required</dt>
            <dd data-testid="workbench-required">
              {formatItems(patternRequired)}
            </dd>
            <dt>current</dt>
            <dd data-testid="workbench-current">{input}</dd>
            <dt>status</dt>
            <dd>
              {structure.recipe === null
                ? "no pattern"
                : complete
                  ? "ready to craft"
                  : `${inventoryCount(structure.input)} / ${inventoryCount(
                      patternRequired
                    )}`}
            </dd>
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
    </>
  );
}

/** Exact build-cost inventory for a structure kind. */
function structureRequirements(kind: StructureState["kind"]): Inventory {
  const required: Inventory = [];
  const cost = STRUCTURE_DEFS_BY_KIND[kind].cost;
  for (const item of ITEM_KINDS) {
    addItem(required, item, cost[item] ?? 0);
  }
  return required;
}

/** Sums the cargo of every selected robot for crafting and deposits. */
function emptySelectedInventory(selection: readonly RobotView[]): Inventory {
  const total: Inventory = [];
  for (const robot of selection) {
    for (const entry of robot.cargo) {
      addItem(total, entry.item, entry.count);
    }
    if (robot.holding !== null) {
      addItem(total, robot.holding, 1);
    }
  }
  return total;
}

/** Formats a sparse inventory as readable item counts. */
function formatItems(items: Inventory): string {
  const parts: string[] = [];
  for (const item of ITEM_KINDS) {
    const count = itemCount(items, item);
    if (count > 0) {
      parts.push(`${item} ×${count}`);
    }
  }
  return parts.length === 0 ? "empty" : parts.join(", ");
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

/** Keeps the world view from collapsing or hiding the information view. */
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
