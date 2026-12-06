import type {
  FromWorker,
  GroundState,
  ResourceState,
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

export interface TargetView {
  x: number;
  y: number;
  structure: StructureState | null;
  resource: ResourceState | null;
  ground: GroundState | null;
}

export interface Stats {
  tick: number;
  time: number;
  speed: Speed;
  fps: number;
  entities: number;
  hash: number;
  selection: RobotView[];
  world: WorldStateMessage | null;
  target: TargetView | null;
}

export interface Client {
  setSpeed(speed: Speed): void;
  setWork(ids: readonly number[], working: boolean): void;
  setWander(ids: readonly number[], enabled: boolean): void;
  setTool(tool: SceneTool, build?: BuildSpec | null): void;
  rotateBuild(): number;
  order(tool: "mine" | "take" | "put", x: number, y: number): void;
  craft(recipe: RecipeId): void;
  collect(x: number, y: number): void;
  deconstruct(x: number, y: number): void;
  deposit(x: number, y: number, item: ItemKind, count: number): void;
  cancelOrders(ids: readonly number[]): void;
  destroy(): void;
}

const STATS_INTERVAL_MS = 200;
const FPS_INTERVAL_MS = 500;
const MINIMAP_INTERVAL_MS = 100;

export async function createClient(
  canvas: HTMLCanvasElement,
  minimapCanvas: HTMLCanvasElement,
  host: HTMLElement,
  onStats: (stats: Stats) => void,
  onToolChange: (tool: SceneTool) => void = () => {}
): Promise<Client> {
  let selected = new Set<number>();
  let latestSnapshot: WorldStateMessage | null = null;
  let targetTile: WorldTarget | null = null;

  const scene: Scene = await createScene(canvas, host, {
    onSelection(ids): void {
      selected = new Set(ids);
    },
    onMoveOrder(x, y): void {
      const ids = scene.selection.slice();
      if (ids.length > 0) {
        worker.postMessage({ type: "move", ids, x, y });
      }
    },
    onTarget(target): void {
      targetTile = target;
    },
    onOrder(tool, x, y): void {
      const ids = scene.selection.slice();
      if (ids.length === 0) {
        return;
      }
      worker.postMessage(
        tool === "mine"
          ? { type: "harvest", ids, x, y }
          : { type: tool, ids, x, y }
      );
    },
    onDeconstruct(x, y): void {
      worker.postMessage({ type: "deconstruct", x, y });
    },
    onPlace(kind, x, y, rotation, recipe): void {
      worker.postMessage({
        type: "place",
        kind,
        x,
        y,
        rotation,
        recipe: recipe ?? undefined,
      });
    },
    onCancelBuild(): void {
      scene.setTool("select");
      onToolChange("select");
    },
  });

  const minimap = new Minimap(minimapCanvas);
  const worker = new Worker(new URL("./sim/worker.ts", import.meta.url), {
    type: "module",
  });

  let speed: Speed = 1;
  let frameHandle = 0;
  let destroyed = false;
  let frames = 0;
  let fpsSince = performance.now();
  let fps = 60;
  let statsAt = 0;
  let minimapAt = 0;

  worker.onmessage = (event: MessageEvent<FromWorker>): void => {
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
    scene.pushSnapshot(message);
  };

  worker.postMessage({ type: "hello" });

  const loop = (now: number): void => {
    if (destroyed) {
      return;
    }

    scene.render(now);

    frames += 1;
    if (now - fpsSince >= FPS_INTERVAL_MS) {
      fps = (frames * 1000) / (now - fpsSince);
      frames = 0;
      fpsSince = now;
    }

    if (now - minimapAt >= MINIMAP_INTERVAL_MS) {
      minimapAt = now;
      minimap.draw(
        scene.getAllRobotViews(),
        selected,
        scene.getViewport(),
        latestSnapshot?.structures ?? []
      );
    }

    if (now - statsAt >= STATS_INTERVAL_MS) {
      statsAt = now;
      onStats({
        tick: scene.tick,
        time: scene.time,
        speed,
        fps: Math.round(fps),
        entities: scene.count,
        hash: scene.hash,
        selection: scene.getRobotViews(scene.selection),
        world: latestSnapshot,
        target: resolveTarget(latestSnapshot, targetTile),
      });
    }

    frameHandle = requestAnimationFrame(loop);
  };

  frameHandle = requestAnimationFrame(loop);

  return {
    setSpeed(next: Speed): void {
      speed = next;
      worker.postMessage({ type: "speed", speed: next });
    },
    setWork(ids: readonly number[], working: boolean): void {
      if (ids.length > 0) {
        worker.postMessage({ type: "work", ids, working });
      }
    },
    setWander(ids: readonly number[], enabled: boolean): void {
      if (ids.length > 0) {
        worker.postMessage({ type: "wander", ids, enabled });
      }
    },
    setTool(tool: SceneTool, build: BuildSpec | null = null): void {
      scene.setTool(tool, build);
    },
    rotateBuild(): number {
      return scene.rotateBuild();
    },
    order(tool: "mine" | "take" | "put", x: number, y: number): void {
      const ids = scene.selection.slice();
      if (ids.length > 0) {
        worker.postMessage(
          tool === "mine"
            ? { type: "harvest", ids, x, y }
            : { type: tool, ids, x, y }
        );
      }
    },
    craft(recipe: RecipeId): void {
      worker.postMessage({ type: "craft", recipe });
    },
    collect(x: number, y: number): void {
      worker.postMessage({ type: "collect", x, y });
    },
    deconstruct(x: number, y: number): void {
      worker.postMessage({ type: "deconstruct", x, y });
    },
    deposit(x: number, y: number, item: ItemKind, count: number): void {
      worker.postMessage({ type: "deposit", x, y, item, count });
    },
    cancelOrders(ids: readonly number[]): void {
      if (ids.length > 0) {
        worker.postMessage({ type: "cancel", ids });
      }
    },
    destroy(): void {
      destroyed = true;
      cancelAnimationFrame(frameHandle);
      worker.terminate();
      scene.destroy();
    },
  };
}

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
      (entry) => entry.x === tile.x && entry.y === tile.y
    ) ?? null;
  const ground =
    world.ground.find((entry) => entry.x === tile.x && entry.y === tile.y) ??
    null;
  if (structure === null && resource === null && ground === null) {
    return null;
  }
  return { x: tile.x, y: tile.y, structure, resource, ground };
}

export type { ItemKind, RecipeId, StructureKind };
