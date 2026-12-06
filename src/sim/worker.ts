import { ITEM_COUNT } from "../content";
import type { FromWorker, ResourceState, Speed, ToWorker } from "./protocol";
import {
  R_ACTION,
  R_ACTION_ITEM,
  R_ACTION_PHASE,
  R_ACTION_PROGRESS,
  R_ACTION_REASON,
  R_ACTION_X,
  R_ACTION_Y,
  R_CARGO,
  R_GOAL_X,
  R_GOAL_Y,
  R_ID,
  R_KIND,
  R_PATH_INDEX,
  R_PATH_LENGTH,
  R_PINNED,
  R_SPEED,
  R_STATE,
  R_WANDER,
  R_WORKING,
  R_X,
  R_Y,
  ROBOT_STRIDE,
} from "./protocol";
import { hashWorld } from "./hash";
import { advance } from "./loop";
import {
  applyOrders,
  createWorld,
  queueOrder,
  step,
  type Order,
  resourceAmount,
  resourceKindAt,
  type World,
} from "./world";

const scope = self as unknown as DedicatedWorkerGlobalScope;

const SEED = 0x5eed;

const world: World = createWorld(SEED);
let speed: Speed = 1;
let accumulator = 0;
let lastNow = 0;
let lastPostedTick = -1;
let running = false;

scope.onmessage = (event: MessageEvent<ToWorker>): void => {
  const message = event.data;

  if (message.type === "hello") {
    postTerrain();
    if (!running) {
      running = true;
      lastNow = performance.now();
      setInterval(tickLoop, 4);
    }
    postSnapshot();
    postState();
    return;
  }

  if (message.type === "speed") {
    speed = message.speed;
    postSnapshot();
    postState();
    return;
  }

  const order = toOrder(message);
  if (order !== null) {
    queueOrder(world, order);
    applyWhilePaused();
  }
};

function toOrder(message: ToWorker): Order | null {
  switch (message.type) {
    case "move":
      return { kind: "move", ids: message.ids, x: message.x, y: message.y };
    case "work":
      return {
        kind: "work",
        ids: message.ids,
        working: message.working,
      };
    case "wander":
      return {
        kind: "wander",
        ids: message.ids,
        enabled: message.enabled,
      };
    case "mine":
      return { kind: "mine", ids: message.ids, x: message.x, y: message.y };
    case "harvest":
      return {
        kind: "harvest",
        ids: message.ids,
        x: message.x,
        y: message.y,
      };
    case "take":
      return {
        kind: "take",
        ids: message.ids,
        x: message.x,
        y: message.y,
        item: message.item,
      };
    case "put":
      return {
        kind: "put",
        ids: message.ids,
        x: message.x,
        y: message.y,
        item: message.item,
      };
    case "build":
      return {
        kind: "build",
        ids: message.ids,
        structure: message.kind,
        x: message.x,
        y: message.y,
        rotation: message.rotation,
        recipe: message.recipe,
      };
    case "cancel":
      return { kind: "cancel", ids: message.ids };
    case "place":
      return {
        kind: "place",
        structure: message.kind,
        x: message.x,
        y: message.y,
        rotation: message.rotation,
        recipe: message.recipe,
      };
    case "deconstruct":
      return { kind: "deconstruct", x: message.x, y: message.y };
    case "craft":
      return { kind: "craft", recipe: message.recipe };
    case "collect":
      return { kind: "collect", x: message.x, y: message.y };
    case "deposit":
      return {
        kind: "deposit",
        x: message.x,
        y: message.y,
        item: message.item,
        count: message.count,
      };
    case "hello":
    case "speed":
      return null;
  }
}

/**
 * Pausing stops time, not editor commands. Applying orders immediately gives
 * the inspector feedback without advancing the simulation tick.
 */
function applyWhilePaused(): void {
  if (speed === 0) {
    applyOrders(world);
    postSnapshot();
    postState();
  }
}

function tickLoop(): void {
  const now = performance.now();
  const elapsed = lastNow === 0 ? 0 : Math.min(250, now - lastNow);
  lastNow = now;

  const result = advance(accumulator, elapsed, speed);
  accumulator = result.acc;

  for (let i = 0; i < result.steps; i += 1) {
    step(world);
  }

  if (world.tick !== lastPostedTick) {
    lastPostedTick = world.tick;
    postSnapshot();
    postState();
  }
}

function postTerrain(): void {
  const chunks = world.terrain.chunkData().map((chunk) => ({
    cx: chunk.cx,
    cy: chunk.cy,
    size: chunk.size,
    tiles: chunk.tiles.buffer as ArrayBuffer,
  }));

  scope.postMessage(
    {
      type: "terrain",
      width: world.terrain.width,
      height: world.terrain.height,
      chunkSize: world.terrain.chunkSize,
      chunks,
    },
    chunks.map((chunk) => chunk.tiles)
  );
}

function postSnapshot(): void {
  const robots = world.robots;
  const count = robots.count;
  const entities = new Float32Array(count * ROBOT_STRIDE);
  const buffer = entities.buffer as ArrayBuffer;
  const cargoOffset = R_CARGO;
  const itemOffset = R_ACTION;

  let offset = 0;
  for (let id = 0; id < count; id += 1) {
    entities[offset + R_X] = robots.x[id];
    entities[offset + R_Y] = robots.y[id];
    entities[offset + R_KIND] = 0;
    entities[offset + R_ID] = id;
    entities[offset + R_STATE] = robots.state[id];
    entities[offset + R_SPEED] = robots.speed[id];
    entities[offset + R_PATH_INDEX] = robots.pathIndex[id];
    entities[offset + R_PATH_LENGTH] = robots.pathLength[id];
    entities[offset + R_GOAL_X] = robots.goalX[id];
    entities[offset + R_GOAL_Y] = robots.goalY[id];
    entities[offset + R_WORKING] = robots.working[id];
    entities[offset + R_WANDER] = robots.wander[id];
    for (let i = 0; i < ITEM_COUNT; i += 1) {
      entities[offset + cargoOffset + i] = robots.cargo[id * ITEM_COUNT + i];
    }
    entities[offset + itemOffset] = robots.action[id];
    entities[offset + R_ACTION_PHASE] = robots.actionPhase[id];
    entities[offset + R_ACTION_PROGRESS] = robots.actionProgress[id];
    entities[offset + R_PINNED] = robots.pinned[id];
    entities[offset + R_ACTION_X] = robots.actionTargetX[id];
    entities[offset + R_ACTION_Y] = robots.actionTargetY[id];
    entities[offset + R_ACTION_REASON] = robots.actionReason[id];
    entities[offset + R_ACTION_ITEM] = robots.actionItem[id];
    offset += ROBOT_STRIDE;
  }

  scope.postMessage(
    {
      type: "snapshot",
      tick: world.tick,
      time: world.time,
      speed,
      hash: hashWorld(world),
      count,
      entities: buffer,
    },
    [buffer]
  );
}

function postState(): void {
  const resources: ResourceState[] = [];

  for (let y = 0; y < world.terrain.height; y += 1) {
    for (let x = 0; x < world.terrain.width; x += 1) {
      const kind = resourceKindAt(world.terrain, x, y);
      if (kind === null) {
        continue;
      }
      const amount = resourceAmount(world, x, y);
      if (amount > 0) {
        resources.push({ x, y, kind, amount });
      }
    }
  }

  const message: FromWorker = {
    type: "state",
    tick: world.tick,
    inventory: [...world.inventory],
    structures: world.structures.map((structure) => ({
      id: structure.id,
      kind: structure.kind,
      x: structure.x,
      y: structure.y,
      rotation: structure.rotation,
      input: [...structure.input],
      output: [...structure.output],
      fuel: structure.fuel,
      progress: structure.progress,
      recipe: structure.recipe,
    })),
    ground: Array.from(world.ground.values()).map((stack) => ({
      x: stack.x,
      y: stack.y,
      items: [...stack.items],
    })),
    resources,
    notice: world.notice,
    noticeTick: world.noticeTick,
  };
  scope.postMessage(message);
}
