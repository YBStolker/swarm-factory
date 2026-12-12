import type {
  FromWorker,
  ResourceState,
  ScriptRobotState,
  Speed,
  StructureState,
  WorldStateMessage,
} from "./sim/protocol";
import type {
  BuildSpec,
  RobotView,
  SceneTool,
  WorldTarget,
} from "./render/scene";
import { createScene, type Scene } from "./render/scene";
import { Minimap } from "./render/minimap";
import type { ItemKind, RecipeId, StructureKind } from "./content";
import type { SaveGame } from "./save/schema";

export interface TargetView {
  x: number;
  y: number;
  structure: StructureState | null;
  resource: ResourceState | null;
}

export interface Stats {
  tick: number;
  time: number;
  speed: Speed;
  fps: number;
  entities: number;
  hash: number;
  selection: RobotView[];
  /** The robot used by target-panel actions when no robot is visibly selected. */
  executor: RobotView | null;
  world: WorldStateMessage | null;
  /** The primary target, kept for single-target callers. */
  target: TargetView | null;
  /** Every selected structure or ore vein; all share one type. */
  targets: TargetView[];
  scripts: Readonly<Record<number, ScriptRobotState>>;
}

export interface Client {
  setSpeed(speed: Speed): void;
  setWork(ids: readonly number[], working: boolean): void;
  setWander(ids: readonly number[], enabled: boolean): void;
  setTool(tool: SceneTool, build?: BuildSpec | null): void;
  rotateBuild(): number;
  setColorblind(enabled: boolean): void;
  collect(x: number, y: number, item?: ItemKind): void;
  deconstruct(x: number, y: number): void;
  construct(x: number, y: number): void;
  deposit(x: number, y: number, item: ItemKind, count: number): void;
  cancelOrders(ids: readonly number[]): void;
  runScript(id: number, source: string): void;
  stopScript(id: number): void;
  writeScript(id: number, source: string): void;
  watch(ids: readonly number[]): void;
  rename(id: number, name: string): void;
  saveGame(): Promise<SaveGame>;
  loadGame(data: SaveGame): Promise<{ ok: boolean; error: string | null }>;
  destroy(): void;
}

const STATS_INTERVAL_MS = 200;
const FPS_INTERVAL_MS = 500;
const MINIMAP_INTERVAL_MS = 100;

/** Creates the Pixi scene, sim worker, minimap, and render loop. */
export async function createClient(
  canvas: HTMLCanvasElement,
  minimapCanvas: HTMLCanvasElement,
  host: HTMLElement,
  onStats: (stats: Stats) => void,
  onToolChange: (tool: SceneTool) => void = () => {}
): Promise<Client> {
  let selected = new Set<number>();
  let lastRobotId: number | null = null;
  let latestSnapshot: WorldStateMessage | null = null;
  let targetTiles: WorldTarget[] = [];
  let scripts: Record<number, ScriptRobotState> = {};
  let nextRequestId = 1;
  const saveWaiters = new Map<number, (data: SaveGame) => void>();
  const loadWaiters = new Map<
    number,
    (result: { ok: boolean; error: string | null }) => void
  >();

  const scene: Scene = await createScene(canvas, host, {
    /** Tracks selected ids and asks the worker for their script state. */
    onSelection(ids): void {
      selected = new Set(ids);
      if (ids.length > 0) {
        lastRobotId = ids[0];
        targetTiles = [];
      }
      worker.postMessage({ type: "watch", ids });
    },
    /** Resolves a right-click as mine, transfer, or move for the selection. */
    onContextOrder(x, y): void {
      const ids = scene.selection.slice();
      if (ids.length > 0) {
        worker.postMessage({ type: "context", ids, x, y });
      }
    },
    /** Stores the world tiles selected in the scene. */
    onTargets(targets): void {
      targetTiles = targets.slice();
      if (targets.length > 0) {
        selected = new Set();
      }
    },
    /** Sends a player placement funded by the current selection. */
    onPlace(kind, x, y, rotation, recipe): void {
      worker.postMessage({
        type: "place",
        ids: actionIds(),
        kind,
        x,
        y,
        rotation,
        recipe: recipe ?? undefined,
      });
    },
    /** Returns to select mode after cancelling a build. */
    onCancelBuild(): void {
      scene.setTool("select");
      onToolChange("select");
    },
  });

  /** Current robot selection, or the last selected robot for target actions. */
  function actionIds(): number[] {
    const current = scene.selection.slice();
    if (current.length > 0) {
      return current;
    }
    return lastRobotId === null ? [] : [lastRobotId];
  }

  const minimap = new Minimap(minimapCanvas);
  const worker = new Worker(new URL("./sim/worker.ts", import.meta.url), {
    type: "module",
  });

  let speed: Speed = 1;
  let frameHandle = 0;
  let destroyed = false;
  let framesSinceFpsSample = 0;
  let fpsSampleStartedAt = performance.now();
  let measuredFps = 60;
  let lastStatsAt = 0;
  let lastMinimapAt = 0;

  /**
   * Routes worker messages to the scene, minimap, or save waiters. Snapshots
   * are the only high-frequency message, so they go through the interpolation
   * buffer rather than React state.
   */
  const handleWorkerMessage = (event: MessageEvent<FromWorker>): void => {
    const message = event.data;
    if (message.type === "terrain") {
      scene.setTerrain(message);
      minimap.setTerrain(message);
      return;
    }
    if (message.type === "state") {
      latestSnapshot = message;
      scene.setWorldState(message);
      return;
    }
    if (message.type === "scripts") {
      // Merge instead of replacing so unwatched robots keep their last state.
      const nextScripts: Record<number, ScriptRobotState> = { ...scripts };
      for (const robot of message.robots) {
        nextScripts[robot.id] = robot;
      }
      scripts = nextScripts;
      return;
    }
    if (message.type === "saved") {
      saveWaiters.get(message.id)?.(message.data);
      saveWaiters.delete(message.id);
      return;
    }
    if (message.type === "loaded") {
      if (message.ok) {
        lastRobotId = scene.selection[0] ?? null;
        targetTiles = [];
      }
      loadWaiters.get(message.id)?.({ ok: message.ok, error: message.error });
      loadWaiters.delete(message.id);
      return;
    }
    scene.pushSnapshot(message);
  };

  worker.onmessage = handleWorkerMessage;
  worker.postMessage({ type: "hello" });

  /**
   * Runs one browser animation frame: render, then publish throttled FPS,
   * minimap, and inspector stats. Rendering stays in the animation loop so the
   * worker can keep producing fixed 20 UPS updates independently.
   */
  const renderFrame = (timestamp: number): void => {
    if (destroyed) {
      return;
    }

    scene.render(timestamp);

    framesSinceFpsSample += 1;
    const fpsElapsed = timestamp - fpsSampleStartedAt;
    if (fpsElapsed >= FPS_INTERVAL_MS) {
      measuredFps = (framesSinceFpsSample * 1000) / fpsElapsed;
      framesSinceFpsSample = 0;
      fpsSampleStartedAt = timestamp;
    }

    if (timestamp - lastMinimapAt >= MINIMAP_INTERVAL_MS) {
      lastMinimapAt = timestamp;
      minimap.draw(
        scene.getAllRobotViews(),
        selected,
        scene.getViewport(),
        latestSnapshot?.structures ?? []
      );
    }

    if (timestamp - lastStatsAt >= STATS_INTERVAL_MS) {
      lastStatsAt = timestamp;
      const selection = scene.getRobotViews(scene.selection);
      const executor =
        selection[0] ??
        (lastRobotId === null
          ? null
          : scene.getRobotViews([lastRobotId])[0] ?? null);
      const targets = resolveTargets(latestSnapshot, targetTiles);
      onStats({
        tick: scene.tick,
        time: scene.time,
        speed,
        fps: Math.round(measuredFps),
        entities: scene.count,
        hash: scene.hash,
        selection,
        executor,
        world: latestSnapshot,
        target: targets[0] ?? null,
        targets,
        scripts,
      });
    }

    frameHandle = requestAnimationFrame(renderFrame);
  };

  frameHandle = requestAnimationFrame(renderFrame);

  return {
    /** Changes simulation speed and notifies the worker. */
    setSpeed(next: Speed): void {
      speed = next;
      worker.postMessage({ type: "speed", speed: next });
    },
    /** Pins or resumes the selected robots. */
    setWork(ids: readonly number[], working: boolean): void {
      if (ids.length > 0) {
        worker.postMessage({ type: "work", ids, working });
      }
    },
    /** Enables or disables wandering for the selection. */
    setWander(ids: readonly number[], enabled: boolean): void {
      if (ids.length > 0) {
        worker.postMessage({ type: "wander", ids, enabled });
      }
    },
    /** Changes the scene input tool. */
    setTool(tool: SceneTool, build: BuildSpec | null = null): void {
      scene.setTool(tool, build);
    },
    /** Rotates the build ghost and returns its new rotation. */
    rotateBuild(): number {
      return scene.rotateBuild();
    },
    /** Switches the renderer to the colorblind-safe robot palette. */
    setColorblind(enabled: boolean): void {
      scene.setColorblind(enabled);
    },
    /** Collects structure output or one storage item into the executor. */
    collect(x: number, y: number, item?: ItemKind): void {
      worker.postMessage({
        type: "collect",
        ids: actionIds(),
        x,
        y,
        item,
      });
    },
    /** Deconstructs into the executor's cargo. */
    deconstruct(x: number, y: number): void {
      worker.postMessage({ type: "deconstruct", ids: actionIds(), x, y });
    },
    /** Sends the executor to finish a construction plan. */
    construct(x: number, y: number): void {
      worker.postMessage({ type: "construct", ids: actionIds(), x, y });
    },
    /** Deposits the executor's items into a structure. */
    deposit(x: number, y: number, item: ItemKind, count: number): void {
      worker.postMessage({
        type: "deposit",
        ids: actionIds(),
        x,
        y,
        item,
        count,
      });
    },
    /** Cancels executor actions for the selection. */
    cancelOrders(ids: readonly number[]): void {
      if (ids.length > 0) {
        worker.postMessage({ type: "cancel", ids });
      }
    },
    /** Compiles and starts one robot's script. */
    runScript(id: number, source: string): void {
      worker.postMessage({ type: "run", id, source });
    },
    /** Stops polling one robot's script. */
    stopScript(id: number): void {
      worker.postMessage({ type: "stop", id });
    },
    /** Stores an edited script draft without running it. */
    writeScript(id: number, source: string): void {
      worker.postMessage({ type: "write", id, source });
    },
    /** Subscribes the inspector to script updates for robot ids. */
    watch(ids: readonly number[]): void {
      worker.postMessage({ type: "watch", ids });
    },
    /** Names one robot. */
    rename(id: number, name: string): void {
      worker.postMessage({ type: "rename", id, name });
    },
    /** Requests a complete world snapshot for saving or exporting. */
    saveGame(): Promise<SaveGame> {
      const id = nextRequestId;
      nextRequestId += 1;
      return new Promise((resolve) => {
        saveWaiters.set(id, resolve);
        worker.postMessage({ type: "save", id });
      });
    },
    /** Validates and installs a save snapshot. */
    loadGame(data: SaveGame): Promise<{ ok: boolean; error: string | null }> {
      const id = nextRequestId;
      nextRequestId += 1;
      return new Promise((resolve) => {
        loadWaiters.set(id, resolve);
        worker.postMessage({ type: "load", id, data });
      });
    },
    /** Stops the render loop and terminates both workers. */
    destroy(): void {
      destroyed = true;
      cancelAnimationFrame(frameHandle);
      worker.terminate();
      scene.destroy();
    },
  };
}

function resolveTargets(
  world: WorldStateMessage | null,
  tiles: readonly WorldTarget[]
): TargetView[] {
  const targets: TargetView[] = [];
  for (const tile of tiles) {
    const target = resolveTarget(world, tile);
    if (target !== null) {
      targets.push(target);
    }
  }
  return targets;
}

/** Joins a tile with its current structure or resource. */
function resolveTarget(
  world: WorldStateMessage | null,
  tile: WorldTarget | null
): TargetView | null {
  if (world === null || tile === null) {
    return null;
  }
  const structure =
    world.structures.find(
      (entry) => entry.x === tile.x && entry.y === tile.y
    ) ?? null;
  const resource =
    world.resources.find(
      (entry) =>
        (entry.x === tile.x && entry.y === tile.y) ||
        entry.tiles.some((hex) => hex.x === tile.x && hex.y === tile.y)
    ) ?? null;
  if (structure === null && resource === null) {
    return null;
  }
  return { x: tile.x, y: tile.y, structure, resource };
}

export type { ItemKind, RecipeId, StructureKind };
