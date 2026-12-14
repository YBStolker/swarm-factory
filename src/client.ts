import type {
  FromWorker,
  ResourceState,
  ScriptRobotState,
  Speed,
  StructureState,
  WorldStateMessage,
} from "./sim/protocol";
import { STATE_IDLE } from "./sim/protocol";
import type { RobotView, WorldTarget } from "./render/scene";
import { createScene, type Scene } from "./render/scene";
import { Minimap } from "./render/minimap";
import type {
  BuildKind,
  ItemKind,
  RecipeId,
  StructureKind,
} from "./content";
import { inventoryCount, type Inventory } from "./content";
import type { SaveGame } from "./save/schema";
import { hexNeighbors, hexTileAt } from "./sim/hex";

export interface TargetView {
  x: number;
  y: number;
  structure: StructureState | null;
  resource: ResourceState | null;
}

/** The item menu opened after an empty robot reaches a structure. */
export interface TakeInteraction {
  robotId: number;
  structure: StructureState;
  items: Inventory;
}

export interface Stats {
  tick: number;
  time: number;
  speed: Speed;
  fps: number;
  entities: number;
  hash: number;
  selection: RobotView[];
  /** The take menu for the current single empty robot, when it is open. */
  takeInteraction: TakeInteraction | null;
  world: WorldStateMessage | null;
  /** The primary target, kept for single-target callers. */
  target: TargetView | null;
  /** Every selected structure or ore vein; all share one type. */
  targets: TargetView[];
  scripts: Readonly<Record<number, ScriptRobotState>>;
}

export interface Client {
  setSpeed(speed: Speed): void;
  /** Arms plan placement for one building kind. */
  startPlan(kind: BuildKind, recipe: RecipeId | null): void;
  /** Leaves plan placement and returns to selection. */
  cancelPlan(): void;
  setColorblind(enabled: boolean): void;
  /** Centres the camera on one square tile. */
  centerOnTile(x: number, y: number): void;
  /** Selects one robot and centres the camera on it. */
  focusRobot(id: number): void;
  /** Selects one structure or ore vein and centres the camera on it. */
  focusTarget(kind: "structure" | "resource", x: number, y: number): void;
  /** Removes one robot from the current selection. */
  deselectRobot(id: number): void;
  /** Removes one structure or ore vein from the current selection. */
  deselectTarget(kind: "structure" | "resource", x: number, y: number): void;
  /** Sets or clears the pattern of a workbench. */
  setPattern(id: number, recipe: RecipeId | null): void;
  /** Takes one item from the open take interaction view. */
  takeItem(item: ItemKind): void;
  runScript(id: number, source: string): void;
  stopScript(id: number): void;
  writeScript(id: number, source: string): void;
  /** Updates how one robot retains logs and records returned intents. */
  setLogOptions(
    id: number,
    keepOnlyRecent: boolean,
    logIntent: boolean
  ): void;
  /** Clears one robot's retained log history. */
  clearLog(id: number): void;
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
  onStats: (stats: Stats) => void
): Promise<Client> {
  let selected = new Set<number>();
  let latestSnapshot: WorldStateMessage | null = null;
  let targetTiles: WorldTarget[] = [];
  let pendingTake: {
    robotId: number;
    structureId: number;
    tileX: number;
    tileY: number;
    opened: boolean;
  } | null = null;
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
      pendingTake = null;
      if (ids.length > 0) {
        targetTiles = [];
      }
      worker.postMessage({ type: "watch", ids });
    },
    /** Resolves a right-click as mine, transfer, move, or take interaction. */
    onContextOrder(x, y, tileX, tileY): void {
      pendingTake = null;
      const ids = scene.selection.slice();
      if (ids.length === 1) {
        const robot = scene.getRobotViews(ids)[0];
        const structure = structureAtTile(tileX, tileY);
        if (
          robot !== undefined &&
          structure !== null &&
          robot.holding === null &&
          robot.cargo.length === 0 &&
          withdrawableItems(structure).length > 0
        ) {
          pendingTake = {
            robotId: ids[0],
            structureId: structure.id,
            tileX,
            tileY,
            opened: false,
          };
          worker.postMessage({ type: "move", ids, x, y });
          return;
        }
      }
      if (ids.length > 0) {
        worker.postMessage({ type: "context", ids, x, y });
      }
    },
    /** Stores the world tiles selected in the scene. */
    onTargets(targets): void {
      pendingTake = null;
      targetTiles = targets.slice();
      if (targets.length > 0) {
        selected = new Set();
      }
    },
    /** Sends a player placement funded by the current selection. */
    onPlace(kind, x, y, rotation, recipe): void {
      worker.postMessage({
        type: "place",
        ids: scene.selection.slice(),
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
    },
  });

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

  /** Finds one structure by one of its covered tiles. */
  function structureAtTile(x: number, y: number): StructureState | null {
    return (
      latestSnapshot?.structures.find((structure) =>
        structure.tiles.some((tile) => tile.x === x && tile.y === y)
      ) ?? null
    );
  }

  /** Items a robot can take out of one structure right now. */
  function withdrawableItems(structure: StructureState): Inventory {
    const source =
      structure.plan ||
      structure.kind === "workbench" ||
      structure.kind === "hub" ||
      structure.kind === "chest"
        ? structure.input
        : structure.output;
    return source.map((entry) => ({ ...entry }));
  }

  /** True when a robot has room for at least one more item. */
  function canCarryMore(robot: RobotView): boolean {
    return (
      inventoryCount(robot.cargo) + (robot.holding === null ? 0 : 1) <
      robot.capacity
    );
  }

  /** True when the robot stands in a free neighbour within interaction range. */
  function inTakeRange(robot: RobotView, structure: StructureState): boolean {
    const robotTile = hexTileAt(robot.x, robot.y);
    const neighbours = hexNeighbors(robotTile.x, robotTile.y);
    return structure.tiles.some((tile) => {
      if (
        !neighbours.some(
          (neighbour) => neighbour.x === tile.x && neighbour.y === tile.y
        )
      ) {
        return false;
      }
      const dx = robot.x - tile.x;
      const dy = robot.y - tile.y;
      return dx * dx + dy * dy <= 1.000001;
    });
  }

  /** Resolves the open take menu, closing it when it no longer applies. */
  function updateTakeInteraction(): TakeInteraction | null {
    if (pendingTake === null) {
      return null;
    }
    if (
      scene.selection.length !== 1 ||
      scene.selection[0] !== pendingTake.robotId
    ) {
      pendingTake = null;
      return null;
    }
    const robot = scene.getRobotViews([pendingTake.robotId])[0];
    if (robot === undefined || !canCarryMore(robot)) {
      pendingTake = null;
      return null;
    }
    const structure = latestSnapshot?.structures.find(
      (entry) => entry.id === pendingTake?.structureId
    );
    if (structure === undefined) {
      pendingTake = null;
      return null;
    }
    const items = withdrawableItems(structure);
    if (items.length === 0) {
      pendingTake = null;
      return null;
    }
    if (!inTakeRange(robot, structure)) {
      if (pendingTake.opened) {
        pendingTake = null;
      }
      return null;
    }
    if (!pendingTake.opened) {
      if (robot.state !== STATE_IDLE) {
        return null;
      }
      pendingTake.opened = true;
    }
    return {
      robotId: pendingTake.robotId,
      structure,
      items,
    };
  }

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
      const takeInteraction = updateTakeInteraction();
      const targets = resolveTargets(latestSnapshot, targetTiles);
      onStats({
        tick: scene.tick,
        time: scene.time,
        speed,
        fps: Math.round(measuredFps),
        entities: scene.count,
        hash: scene.hash,
        selection,
        takeInteraction,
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
    /** Arms plan placement for one building kind. */
    startPlan(kind: BuildKind, recipe: RecipeId | null): void {
      scene.setTool("build", { kind, recipe, rotation: 0 });
    },
    /** Leaves plan placement and returns to selection. */
    cancelPlan(): void {
      scene.setTool("select");
    },
    /** Switches the renderer to the colorblind-safe robot palette. */
    setColorblind(enabled: boolean): void {
      scene.setColorblind(enabled);
    },
    /** Centres the camera on one square tile. */
    centerOnTile(x: number, y: number): void {
      scene.centerOnTile(x, y);
    },
    /** Selects one robot and centres the camera on it. */
    focusRobot(id: number): void {
      scene.focusRobot(id);
    },
    /** Selects one structure or ore vein and centres the camera on it. */
    focusTarget(kind: "structure" | "resource", x: number, y: number): void {
      scene.focusTarget(kind, x, y);
    },
    /** Removes one robot from the current selection. */
    deselectRobot(id: number): void {
      scene.deselectRobot(id);
    },
    /** Removes one structure or ore vein from the current selection. */
    deselectTarget(
      kind: "structure" | "resource",
      x: number,
      y: number
    ): void {
      scene.deselectTarget(kind, x, y);
    },
    /** Sets or clears the pattern of a workbench. */
    setPattern(id: number, recipe: RecipeId | null): void {
      worker.postMessage({ type: "pattern", id, recipe });
    },
    /** Takes one item from the open take interaction view. */
    takeItem(item: ItemKind): void {
      if (pendingTake === null) {
        return;
      }
      const structure = latestSnapshot?.structures.find(
        (entry) => entry.id === pendingTake?.structureId
      );
      if (structure === undefined) {
        return;
      }
      worker.postMessage({
        type: "take",
        ids: [pendingTake.robotId],
        x: pendingTake.tileX,
        y: pendingTake.tileY,
        item,
      });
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
    /** Updates how one robot retains logs and records returned intents. */
    setLogOptions(
      id: number,
      keepOnlyRecent: boolean,
      logIntent: boolean
    ): void {
      worker.postMessage({ type: "logOptions", id, keepOnlyRecent, logIntent });
    },
    /** Clears one robot's retained log history. */
    clearLog(id: number): void {
      worker.postMessage({ type: "clearLog", id });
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
        entry.tiles.some((square) => square.x === tile.x && square.y === tile.y)
    ) ?? null;
  if (structure === null && resource === null) {
    return null;
  }
  return { x: tile.x, y: tile.y, structure, resource };
}

export type { ItemKind, RecipeId, StructureKind };
