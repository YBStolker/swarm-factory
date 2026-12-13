import { ITEM_COUNT } from "../content";
import type {
  FromWorker,
  LoadedMessage,
  ResourceState,
  SavedMessage,
  ScriptsMessage,
  Speed,
  ToWorker,
} from "./protocol";
import {
  R_ACTION,
  R_ACTION_ITEM,
  R_ACTION_PHASE,
  R_ACTION_PROGRESS,
  R_ACTION_REASON,
  R_ACTION_X,
  R_ACTION_Y,
  R_CAPACITY,
  R_CARGO,
  R_GOAL_X,
  R_HOLDING,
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
  STATE_IDLE,
} from "./protocol";
import { hashWorld } from "./hash";
import { advance } from "./loop";
import { restoreWorld, saveWorld } from "./persistence";
import { validateSave } from "../save/schema";
import {
  applyOrders,
  createWorld,
  evaluateScriptsNow,
  queueOrder,
  setWorkbenchPattern,
  step,
  type Order,
  type World,
} from "./world";

const scope = self as unknown as DedicatedWorkerGlobalScope;

const SEED = 0x5eed;

let world: World = createWorld(SEED);
let speed: Speed = 1;
let accumulator = 0;
let lastNow = 0;
let lastPostedTick = -1;
let lastPostedTerrainVersion = -1;
let running = false;
let watched: number[] = [];

/**
 * Handles worker control messages and queues simulation orders. The `hello`
 * branch starts the interval only once so reconnects or HMR cannot run two
 * simulations against the same world.
 */
function handleMessage(event: MessageEvent<ToWorker>): void {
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
    postScripts();
    return;
  }

  if (message.type === "run") {
    runScript(message.id, message.source);
    return;
  }

  if (message.type === "stop") {
    stopScript(message.id);
    return;
  }

  if (message.type === "write") {
    if (world.script.write(message.id, message.source)) {
      clearRobotControl(message.id);
      postSnapshot();
      postState();
      postScripts();
    }
    return;
  }

  if (message.type === "watch") {
    watched = message.ids.filter((id) => Number.isInteger(id) && id >= 0);
    postScripts();
    return;
  }

  if (message.type === "rename") {
    world.script.setName(message.id, message.name);
    postScripts();
    return;
  }

  if (message.type === "save") {
    const reply: SavedMessage = {
      type: "saved",
      id: message.id,
      data: saveWorld(world),
    };
    scope.postMessage(reply);
    return;
  }

  if (message.type === "load") {
    loadWorld(message.data, message.activeScripts ?? true, message.id);
    return;
  }

  if (message.type === "pattern") {
    if (setWorkbenchPattern(world, message.id, message.recipe)) {
      postSnapshot();
      postState();
    }
    return;
  }

  const order = toOrder(message);
  if (order !== null) {
    queueOrder(world, order);
    applyWhilePaused();
  }
}

scope.onmessage = handleMessage;

/** Converts one UI message into a world order. */
function toOrder(message: ToWorker): Order | null {
  switch (message.type) {
    case "move":
      return { kind: "move", ids: message.ids, x: message.x, y: message.y };
    case "context":
      return {
        kind: "context",
        ids: message.ids,
        x: message.x,
        y: message.y,
      };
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
        ids: message.ids,
        structure: message.kind,
        x: message.x,
        y: message.y,
        rotation: message.rotation,
        recipe: message.recipe,
      };
    case "deconstruct":
      return { kind: "deconstruct", ids: message.ids, x: message.x, y: message.y };
    case "construct":
      return { kind: "construct", ids: message.ids, x: message.x, y: message.y };
    case "pattern":
      return null;
    case "collect":
      return {
        kind: "collect",
        ids: message.ids,
        x: message.x,
        y: message.y,
        item: message.item,
      };
    case "deposit":
      return {
        kind: "deposit",
        ids: message.ids,
        x: message.x,
        y: message.y,
        item: message.item,
        count: message.count,
      };
    case "hello":
    case "speed":
    case "run":
    case "stop":
    case "write":
    case "watch":
    case "rename":
    case "save":
    case "load":
      return null;
  }
}

/** Validates and installs a save, then republishes terrain and state. */
function loadWorld(data: unknown, activeScripts: boolean, requestId: number): void {
  let reply: LoadedMessage = { type: "loaded", id: requestId, ok: false, error: null };
  if (!validateSave(data)) {
    reply = { ...reply, error: "Save is not valid" };
    scope.postMessage(reply);
    return;
  }
  try {
    world = restoreWorld(data, activeScripts);
    accumulator = 0;
    lastNow = performance.now();
    lastPostedTick = -1;
    postTerrain();
    postSnapshot();
    postState();
    postScripts();
    reply = { ...reply, ok: true };
  } catch (error) {
    reply = {
      ...reply,
      error: error instanceof Error ? error.message : "Could not load save",
    };
  }
  scope.postMessage(reply);
}

/** Clears movement and actions so a script state change starts clean. */
function clearRobotControl(id: number): void {
  world.robots.clearPath(id);
  world.robots.clearAction(id);
  world.robots.pinned[id] = 0;
  world.robots.working[id] = 0;
  world.robots.wander[id] = 0;
  world.robots.waitTicks[id] = 0;
  world.robots.state[id] = STATE_IDLE;
  world.scriptAction.delete(id);
}

/** Compiles a robot's script and starts polling it. */
function runScript(id: number, source: string): void {
  if (!Number.isInteger(id) || id < 0 || id >= world.robots.count) {
    return;
  }
  world.script.run(id, source, world.seed);
  clearRobotControl(id);
  if (speed === 0) {
    evaluateScriptsNow(world);
  }
  postSnapshot();
  postState();
  postScripts();
}

/** Stops a robot's script and releases its current action. */
function stopScript(id: number): void {
  if (!Number.isInteger(id) || id < 0 || id >= world.robots.count) {
    return;
  }
  world.script.stop(id);
  clearRobotControl(id);
  postSnapshot();
  postState();
  postScripts();
}

/** Posts the status of every watched robot's script. */
function postScripts(): void {
  if (watched.length === 0) {
    return;
  }
  const message: ScriptsMessage = {
    type: "scripts",
    robots: world.script.states(watched),
  };
  scope.postMessage(message);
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
    postScripts();
  }
}

/** Advances the fixed-step accumulator and posts fresh state. */
function tickLoop(): void {
  const now = performance.now();
  const elapsed = lastNow === 0 ? 0 : Math.min(250, now - lastNow);
  lastNow = now;

  const result = advance(accumulator, elapsed, speed);
  accumulator = result.acc;

  for (let i = 0; i < result.steps; i += 1) {
    step(world);
  }

  if (world.terrainVersion !== lastPostedTerrainVersion) {
    postTerrain();
  }

  if (world.tick !== lastPostedTick) {
    lastPostedTick = world.tick;
    postSnapshot();
    postState();
    postScripts();
  }
}

/** Transfers terrain chunk buffers to the renderer after terrain changes. */
function postTerrain(): void {
  lastPostedTerrainVersion = world.terrainVersion;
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

/** Packs every robot into a transferable columnar snapshot. */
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
    entities[offset + R_HOLDING] = robots.holding[id];
    entities[offset + R_CAPACITY] = robots.capacity(id);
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

/** Posts the economy and script-status slice of the world. */
function postState(): void {
  const resources: ResourceState[] = [];
  for (const ore of world.ores) {
    const anchor = ore.tiles[0] ?? { x: 0, y: 0 };
    resources.push({
      id: ore.id,
      x: anchor.x,
      y: anchor.y,
      kind: ore.kind,
      amount: ore.amount,
      max: ore.max,
      tiles: ore.tiles.map((tile) => ({ x: tile.x, y: tile.y })),
    });
  }

  const message: FromWorker = {
    type: "state",
    tick: world.tick,
    structures: world.structures.map((structure) => ({
      id: structure.id,
      kind: structure.kind,
      x: structure.x,
      y: structure.y,
      rotation: structure.rotation,
      input: structure.input.map((entry) => ({ ...entry })),
      output: structure.output.map((entry) => ({ ...entry })),
      fuel: structure.fuel,
      progress: structure.progress,
      recipe: structure.recipe,
      plan: structure.plan,
      tiles: structure.tiles.map((tile) => ({ x: tile.x, y: tile.y })),
    })),
    resources,
    errors: world.script.errorStates(world),
    notice: world.notice,
    noticeTick: world.noticeTick,
    scripted: world.script.runningCount(),
  };
  scope.postMessage(message);
}
