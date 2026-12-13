import {
  BUILD_TICKS,
  COAL_FUEL,
  CONSTRUCT_TICKS,
  ITEM_COUNT,
  ITEM_INDEX,
  ITEM_KINDS,
  MINE_TICKS,
  PUT_TICKS,
  RECIPES_BY_ID,
  RESOURCE_ITEM,
  ROBOT_CAPACITY,
  STARTING_KIT,
  STRUCTURE_DEFS,
  STRUCTURE_DEFS_BY_KIND,
  TAKE_TICKS,
  addItem,
  buildCost,
  canAfford,
  emptyInventory,
  inventoryCount,
  inventoryCovers,
  isStorageKind,
  itemCount,
  payCost,
  removeItem,
  workbenchRequirements,
  type BuildKind,
  type Inventory,
  type ItemKind,
  type RecipeId,
  type ResourceKind,
  type StructureKind,
} from "../content";
import {
  MAX_PATH,
  MAX_ROBOTS,
  Robots,
  SEPARATION_RADIUS,
  SpatialHash,
  moveToward,
} from "./entities";
import { PathCache, type Path } from "./path";
import {
  ACTION_BUILD,
  ACTION_CONSTRUCT,
  ACTION_CRAFT,
  ACTION_MINE,
  ACTION_NONE,
  ACTION_PUT,
  ACTION_TAKE,
  ACTION_WAIT,
  ACTION_WORKBENCH,
  PHASE_APPROACH,
  PHASE_DONE,
  PHASE_FAILED,
  PHASE_WORK,
  REASON_EMPTY,
  REASON_FULL,
  REASON_HANDS_BUSY,
  REASON_INVALID_TILE,
  REASON_MISSING_ITEMS,
  REASON_NONE,
  REASON_NO_PATTERN,
  REASON_NO_TARGET,
  REASON_PLAN_INCOMPLETE,
  REASON_OUT_OF_RANGE,
  REASON_UNREACHABLE,
  STATE_IDLE,
  STATE_MOVING,
  STATE_WORKING,
  TICK_MS,
} from "./protocol";
import type { CheckResult } from "../vm/context";
import type { IntentOp } from "../vm/value";
import { nextMulberry32 } from "./rng";
import { ScriptRuntime } from "./scripting";
import {
  GRASS,
  MAP_SPAN_H,
  MAP_SPAN_W,
  MAP_W,
  ROCK,
  generateTerrain,
  isOreKind,
  resourceKindAt,
  type Terrain,
} from "./terrain";
import {
  HEX_STEP,
  hexCenter,
  hexNeighbors,
  hexTileAt,
} from "./hex";

export { resourceKindAt } from "./terrain";

/** A new save starts with a small crew, not the old 200-robot benchmark. */
export const STARTING_ROBOTS = 3;
export const PATH_BUDGET = 8;
const SUB_STEPS = 4;
const SEPARATION_CAP = 0.4;
const CROWD_SLOW = 1.1;
const SQUISH_SMOOTHING = 0.55;
const WANDER_RETRY_TICKS = 30;
const ARRIVE_EPSILON = 0.0001;
/** One square step, with a tiny tolerance for floating-point centre distances. */
const INTERACT_RANGE_SQ = HEX_STEP * HEX_STEP + 1e-6;
const ORE_PER_TILE = 200;
const MAX_ORE_TILES = 7;
/** Workbench time is one second per recursive base-resource item. */
const WORKBENCH_TICKS_PER_RESOURCE = 20;

/**
 * Player commands. `move` and `context` carry exact world points; the
 * tile-targeted orders carry logical square coordinates.
 */
export type Order =
  | { kind: "move"; ids: readonly number[]; x: number; y: number }
  | { kind: "context"; ids: readonly number[]; x: number; y: number }
  | { kind: "work"; ids: readonly number[]; working: boolean }
  | { kind: "wander"; ids: readonly number[]; enabled: boolean }
  | { kind: "mine"; ids: readonly number[]; x: number; y: number }
  | { kind: "harvest"; ids: readonly number[]; x: number; y: number }
  | {
      kind: "take";
      ids: readonly number[];
      x: number;
      y: number;
      item?: ItemKind;
    }
  | {
      kind: "put";
      ids: readonly number[];
      x: number;
      y: number;
      item?: ItemKind;
    }
  | {
      kind: "build";
      ids: readonly number[];
      structure: BuildKind;
      x: number;
      y: number;
      rotation: number;
      recipe?: RecipeId;
    }
  | { kind: "cancel"; ids: readonly number[] }
  | {
      kind: "place";
      ids: readonly number[];
      structure: BuildKind;
      x: number;
      y: number;
      rotation: number;
      recipe?: RecipeId;
    }
  | { kind: "deconstruct"; ids: readonly number[]; x: number; y: number }
  | { kind: "construct"; ids: readonly number[]; x: number; y: number }
  | {
      kind: "collect";
      ids: readonly number[];
      x: number;
      y: number;
      item?: ItemKind;
    }
  | {
      kind: "deposit";
      ids: readonly number[];
      x: number;
      y: number;
      item: ItemKind;
      count: number;
    };

interface PathRequest {
  id: number;
  goalX: number;
  goalY: number;
  version: number;
}

interface ActionExtra {
  structure?: BuildKind;
  rotation?: number;
  recipe?: RecipeId;
}

export interface Structure {
  id: number;
  kind: StructureKind;
  x: number;
  y: number;
  rotation: number;
  input: Inventory;
  output: Inventory;
  fuel: number;
  progress: number;
  recipe: RecipeId | null;
  /** True until a robot completes the construction plan. */
  plan: boolean;
  /** Every logical tile covered by the structure; the hub covers nine. */
  tiles: Array<{ x: number; y: number }>;
}

/** A finite ore structure covering one to seven square tiles. */
export interface OreVein {
  id: number;
  kind: ResourceKind;
  amount: number;
  max: number;
  tiles: Array<{ x: number; y: number }>;
}

export interface World {
  seed: number;
  tick: number;
  time: number;
  terrain: Terrain;
  robots: Robots;
  spatial: SpatialHash;
  paths: PathCache;
  rngState: number;
  orders: Order[];
  requests: PathRequest[];
  ores: OreVein[];
  oreAt: Map<number, OreVein>;
  nextOreId: number;
  structures: Structure[];
  structureAt: Map<number, Structure>;
  nextStructureId: number;
  /** Increments whenever terrain tiles change so the renderer can refresh. */
  terrainVersion: number;
  pathVersion: number;
  actionExtra: Map<number, ActionExtra>;
  script: ScriptRuntime;
  scriptAction: Set<number>;
  notice: string;
  noticeTick: number;
}

/** Creates the seeded world, terrain, robots, and starting economy. */
export function createWorld(seed: number, robotCount = STARTING_ROBOTS): World {
  const terrain = generateTerrain(seed);
  const robots = new Robots();
  const oreData = buildOreVeins(terrain);

  const world: World = {
    seed,
    tick: 0,
    time: 0,
    terrain,
    robots,
    spatial: new SpatialHash(MAP_SPAN_W, MAP_SPAN_H),
    paths: new PathCache(),
    rngState: (seed ^ 0x51ed270b) >>> 0,
    orders: [],
    requests: [],
    ores: oreData.ores,
    oreAt: oreData.oreAt,
    nextOreId: oreData.nextOreId,
    structures: [],
    structureAt: new Map(),
    nextStructureId: 1,
    terrainVersion: 0,
    pathVersion: 0,
    actionExtra: new Map(),
    script: new ScriptRuntime(),
    scriptAction: new Set(),
    notice: "",
    noticeTick: -1,
  };

  const hubX = Math.floor(terrain.width / 2);
  const hubY = Math.floor(terrain.height / 2);
  const hubTiles = [{ x: hubX, y: hubY }, ...hexNeighbors(hubX, hubY)];
  const spawnTiles = perimeterTiles(hubTiles);
  for (const tile of [...hubTiles, ...spawnTiles]) {
    terrain.set(tile.x, tile.y, GRASS);
  }
  const hub = addStructure(world, "hub", hubX, hubY, 0);
  hub.input = STARTING_KIT.map((entry) => ({ ...entry }));

  const spawnCandidates = spawnTiles.slice();
  const spawnKeys = new Set(spawnTiles.map((tile) => tile.y * MAP_W + tile.x));
  if (spawnCandidates.length < robotCount) {
    const fallback = terrain.spawnPositions(
      robotCount + hubTiles.length + spawnTiles.length + 8,
      hubX,
      hubY
    );
    for (const entry of fallback) {
      const tile = hexTileAt(entry.x, entry.y);
      const key = tile.y * MAP_W + tile.x;
      if (spawnKeys.has(key) || world.structureAt.has(key)) {
        continue;
      }
      spawnKeys.add(key);
      spawnCandidates.push(tile);
      if (spawnCandidates.length >= robotCount) {
        break;
      }
    }
  }
  if (spawnCandidates.length < robotCount) {
    throw new Error(`not enough free tiles for ${robotCount} robots`);
  }
  // Spread the starting crew evenly around the hub's perimeter.
  const stride =
    robotCount <= spawnTiles.length
      ? Math.max(1, Math.floor(spawnTiles.length / robotCount))
      : 1;
  for (let id = 0; id < robotCount; id += 1) {
    const tile = spawnCandidates[id * stride];
    const center = hexCenter(tile.x, tile.y);
    robots.add(center.x, center.y);
    // The starting crew waits for orders; scripts or wander orders can move it.
    robots.wander[id] = 0;
    robots.waitTicks[id] = (id * 7) % 60;
  }
  world.script.initRobots(robots.count);

  return world;
}

/** Groups connected ore tiles into deterministic 1-7 tile veins. */
function buildOreVeins(terrain: Terrain): {
  ores: OreVein[];
  oreAt: Map<number, OreVein>;
  nextOreId: number;
} {
  const assigned = new Uint8Array(terrain.width * terrain.height);
  const ores: OreVein[] = [];
  const oreAt = new Map<number, OreVein>();
  let nextOreId = 1;

  for (let y = 0; y < terrain.height; y += 1) {
    for (let x = 0; x < terrain.width; x += 1) {
      const kindCode = terrain.get(x, y);
      const key = y * terrain.width + x;
      if (assigned[key] === 1 || !isOreKind(kindCode)) {
        continue;
      }
      const kind = resourceKindAt(terrain, x, y);
      if (kind === null) {
        continue;
      }
      const tiles: Array<{ x: number; y: number }> = [];
      const pending: Array<{ x: number; y: number }> = [{ x, y }];
      assigned[key] = 1;
      let claimed = 1;
      while (pending.length > 0 && tiles.length < MAX_ORE_TILES) {
        const tile = pending.shift() as { x: number; y: number };
        tiles.push(tile);
        for (const neighbor of hexNeighbors(tile.x, tile.y)) {
          if (claimed >= MAX_ORE_TILES) {
            break;
          }
          const nx = neighbor.x;
          const ny = neighbor.y;
          if (
            nx < 0 ||
            ny < 0 ||
            nx >= terrain.width ||
            ny >= terrain.height
          ) {
            continue;
          }
          const neighborKey = ny * terrain.width + nx;
          if (
            assigned[neighborKey] === 1 ||
            terrain.get(nx, ny) !== kindCode
          ) {
            continue;
          }
          assigned[neighborKey] = 1;
          pending.push({ x: nx, y: ny });
          claimed += 1;
        }
      }
      const vein: OreVein = {
        id: nextOreId,
        kind,
        amount: tiles.length * ORE_PER_TILE,
        max: tiles.length * ORE_PER_TILE,
        tiles,
      };
      nextOreId += 1;
      ores.push(vein);
      for (const tile of tiles) {
        oreAt.set(tile.y * terrain.width + tile.x, vein);
      }
    }
  }

  return { ores, oreAt, nextOreId };
}

/** Every free tile just outside a connected group of tiles. */
function perimeterTiles(
  tiles: readonly { x: number; y: number }[]
): Array<{ x: number; y: number }> {
  const inside = new Set(tiles.map((tile) => tile.y * MAP_W + tile.x));
  const seen = new Set<number>();
  const perimeter: Array<{ x: number; y: number }> = [];
  for (const tile of tiles) {
    for (const neighbor of hexNeighbors(tile.x, tile.y)) {
      const key = neighbor.y * MAP_W + neighbor.x;
      if (inside.has(key) || seen.has(key)) {
        continue;
      }
      seen.add(key);
      perimeter.push(neighbor);
    }
  }
  return perimeter;
}

/** Queues one player or robot order for the next tick. */
export function queueOrder(world: World, order: Order): void {
  world.orders.push(order);
}

/**
 * One fixed step. Deterministic: no wall clock, no Math.random, no trig. The
 * only floating-point operations in the world are `+ - * / sqrt`.
 */
export function step(world: World): void {
  world.tick += 1;
  world.time = world.tick * TICK_MS;

  applyOrders(world);
  runScripts(world);
  updateActions(world);
  processPathRequests(world);

  // Snapshot every robot before any robot moves. Separation reads this
  // snapshot, so the result does not depend on visitation order.
  world.spatial.rebuild(world.robots);
  moveRobots(world);
  updateIdleRobots(world);
  updateControlledRobots(world);
  updateStructures(world);
}

/** Applies queued orders and player economy commands. */
export function applyOrders(world: World): void {
  if (world.orders.length === 0) {
    return;
  }

  const robots = world.robots;
  const orders = world.orders;
  world.orders = [];

  for (const order of orders) {
    if (
      order.kind === "place" ||
      order.kind === "deconstruct" ||
      order.kind === "collect" ||
      order.kind === "deposit"
    ) {
      applyPlayerOrder(world, order);
      continue;
    }

    const claimed = new Set<number>();
    for (const id of order.ids) {
      if (!isRobot(robots, id)) {
        continue;
      }
      world.scriptAction.delete(id);
      if (order.kind === "cancel") {
        world.script.stop(id);
      } else {
        world.script.controlled(id);
      }

      if (order.kind === "move") {
        moveRobotTo(world, id, order.x, order.y, claimed);
      } else if (order.kind === "context") {
        applyContextOrder(world, id, order.x, order.y, claimed);
      } else if (order.kind === "work") {
        robots.clearAction(id);
        robots.pinned[id] = order.working ? 1 : 0;
        robots.working[id] = order.working ? 1 : 0;
        if (order.working) {
          robots.clearPath(id);
          robots.state[id] = STATE_WORKING;
        } else {
          robots.state[id] =
            robots.pathIndex[id] < robots.pathLength[id]
              ? STATE_MOVING
              : STATE_IDLE;
          if (robots.wander[id] === 1 && robots.pathLength[id] === 0) {
            robots.waitTicks[id] = 0;
          }
        }
      } else if (order.kind === "wander") {
        robots.wander[id] = order.enabled ? 1 : 0;
        if (order.enabled && robots.pathLength[id] === 0) {
          robots.waitTicks[id] = 0;
        }
      } else if (order.kind === "mine" || order.kind === "harvest") {
        setAction(
          world,
          id,
          ACTION_MINE,
          order.x,
          order.y,
          255,
          { structure: undefined }
        );
      } else if (order.kind === "take" || order.kind === "put") {
        const structure = structureAt(world, order.x, order.y);
        if (structure === null) {
          setActionFailure(world, id, REASON_NO_TARGET);
          continue;
        }
        const itemIndex =
          order.item === undefined ? 255 : ITEM_INDEX[order.item];
        setAction(
          world,
          id,
          order.kind === "take" ? ACTION_TAKE : ACTION_PUT,
          structure.x,
          structure.y,
          itemIndex,
          { structure: undefined }
        );
      } else if (order.kind === "build") {
        const recipe = order.recipe;
        setAction(world, id, ACTION_BUILD, order.x, order.y, 255, {
          structure: order.structure,
          rotation: order.rotation,
          recipe,
        });
      } else if (order.kind === "construct") {
        setAction(
          world,
          id,
          ACTION_CONSTRUCT,
          order.x,
          order.y,
          255,
          { structure: undefined },
          0,
          true,
          claimed
        );
      } else {
        robots.clearPath(id);
        robots.clearAction(id);
        robots.pinned[id] = 0;
        robots.working[id] = 0;
        robots.wander[id] = 0;
        robots.state[id] = STATE_IDLE;
      }
    }
  }
}

/** Moves one robot to an exact point, routing around blocked tiles. */
function moveRobotTo(
  world: World,
  id: number,
  x: number,
  y: number,
  claimed: Set<number>
): void {
  const robots = world.robots;
  robots.version[id] += 1;
  robots.clearPath(id);
  robots.clearAction(id);
  robots.pinned[id] = 0;
  robots.working[id] = 0;
  robots.wander[id] = 0;
  robots.waitTicks[id] = 0;
  const destination = resolveMoveDestination(world, id, x, y, claimed);
  setDestinationPoint(world, id, destination.x, destination.y, claimed);
}

/**
 * Resolves one right-click for one robot: put cargo into a structure, approach
 * a structure when empty, mine ore, or move to the clicked point.
 */
function applyContextOrder(
  world: World,
  id: number,
  x: number,
  y: number,
  claimed: Set<number>
): void {
  const tile = hexTileAt(x, y);
  const structure = structureAt(world, tile.x, tile.y);
  if (structure !== null) {
    if (world.robots.cargoCount(id) > 0) {
      setAction(
        world,
        id,
        ACTION_PUT,
        structure.x,
        structure.y,
        255,
        { structure: undefined },
        0,
        true,
        claimed
      );
    } else {
      moveRobotTo(world, id, x, y, claimed);
    }
    return;
  }
  if (resourceAmount(world, tile.x, tile.y) > 0) {
    setAction(
      world,
      id,
      ACTION_MINE,
      tile.x,
      tile.y,
      255,
      { structure: undefined },
      0,
      true,
      claimed
    );
    return;
  }
  moveRobotTo(world, id, x, y, claimed);
}

/** Applies one non-robot player command. */
function applyPlayerOrder(
  world: World,
  order:
    | {
        kind: "place";
        ids: readonly number[];
        structure: BuildKind;
        x: number;
        y: number;
        rotation: number;
        recipe?: RecipeId;
      }
    | { kind: "deconstruct"; ids: readonly number[]; x: number; y: number }
    | {
        kind: "collect";
        ids: readonly number[];
        x: number;
        y: number;
        item?: ItemKind;
      }
    | {
        kind: "deposit";
        ids: readonly number[];
        x: number;
        y: number;
        item: ItemKind;
        count: number;
      }
): void {
  if (order.kind === "place") {
    placePlayerBuild(
      world,
      order.ids,
      order.structure,
      order.x,
      order.y,
      order.rotation,
      order.recipe
    );
  } else if (order.kind === "deconstruct") {
    deconstructStructure(world, order.ids, order.x, order.y);
  } else if (order.kind === "collect") {
    collectAt(world, order.ids, order.x, order.y, order.item);
  } else {
    depositPlayerItem(
      world,
      order.ids,
      order.x,
      order.y,
      order.item,
      order.count
    );
  }
}

/** Checks whether one script intent can run now, without moving the robot. */
export function checkIntent(
  world: World,
  id: number,
  intent: IntentOp
): CheckResult {
  const possibleResult: CheckResult = {
    ok: true,
    possible: true,
    reason: "Ok",
  };
  /** Builds a failed check with a script-facing reason. */
  const failedCheck = (reason: string): CheckResult => ({
    ok: false,
    possible: false,
    reason,
  });

  if (intent.kind === "wait") {
    return possibleResult;
  }
  if (intent.kind === "move") {
    return Number.isFinite(intent.x) && Number.isFinite(intent.y)
      ? possibleResult
      : failedCheck("invalid point");
  }
  if (intent.kind === "mine") {
    if (
      resourceKindAt(world.terrain, intent.x, intent.y) === null ||
      resourceAmount(world, intent.x, intent.y) <= 0
    ) {
      return failedCheck("no target");
    }
    if (!inRangeAt(world, id, intent.x, intent.y)) {
      return failedCheck("out of range");
    }
    if (
      interactionTile(world, id, ACTION_MINE, intent.x, intent.y) === null
    ) {
      return failedCheck("target busy");
    }
    return world.robots.cargoSpace(id) > 0
      ? possibleResult
      : failedCheck("robot full");
  }
  if (intent.kind === "craft") {
    const recipe = RECIPES_BY_ID[intent.recipe as RecipeId];
    if (recipe === undefined) {
      return failedCheck("invalid recipe");
    }
    const problem = robotCraftProblem(world, id, recipe);
    if (problem === REASON_HANDS_BUSY) {
      return failedCheck("hands busy");
    }
    if (problem === REASON_MISSING_ITEMS) {
      return failedCheck("missing items");
    }
    if (problem === REASON_FULL) {
      return failedCheck("robot full");
    }
    return problem === REASON_NONE
      ? possibleResult
      : failedCheck("cannot craft");
  }
  if (intent.kind === "pattern") {
    const structure = structureAt(world, intent.x, intent.y);
    if (
      structure === null ||
      structure.kind !== "workbench" ||
      structure.plan
    ) {
      return failedCheck("no target");
    }
    const recipe = RECIPES_BY_ID[intent.item as RecipeId];
    if (recipe === undefined || recipe.output !== intent.item) {
      return failedCheck("invalid recipe");
    }
    if (!inRangeAt(world, id, intent.x, intent.y)) {
      return failedCheck("out of range");
    }
    return possibleResult;
  }
  if (intent.kind === "craftAt") {
    const structure = structureAt(world, intent.x, intent.y);
    if (
      structure === null ||
      structure.kind !== "workbench" ||
      structure.plan
    ) {
      return failedCheck("no target");
    }
    if (!inRangeAt(world, id, intent.x, intent.y)) {
      return failedCheck("out of range");
    }
    if (
      interactionTile(
        world,
        id,
        ACTION_WORKBENCH,
        intent.x,
        intent.y
      ) === null
    ) {
      return failedCheck("target busy");
    }
    const problem = workbenchCraftProblem(
      world,
      id,
      structure,
      structure.recipe
    );
    if (problem === REASON_NO_PATTERN) {
      return failedCheck("no pattern");
    }
    if (problem === REASON_MISSING_ITEMS) {
      return failedCheck("missing items");
    }
    if (problem === REASON_FULL) {
      return failedCheck("robot full");
    }
    return problem === REASON_NONE
      ? possibleResult
      : failedCheck("cannot craft");
  }
  if (intent.kind === "build") {
    if (!inRangeAt(world, id, intent.x, intent.y)) {
      return failedCheck("out of range");
    }
    if (
      intent.structure !== "robot" &&
      STRUCTURE_DEFS_BY_KIND[intent.structure as StructureKind] === undefined
    ) {
      return failedCheck("invalid structure");
    }
    const problem = buildPlacementProblem(
      world,
      intent.structure as BuildKind,
      intent.x,
      intent.y,
      intent.recipe === null ? undefined : (intent.recipe as RecipeId)
    );
    if (problem !== null) {
      return failedCheck("invalid tile");
    }
    if (
      intent.structure === "robot" &&
      !canAffordRobotCargo(world.robots, id, buildCost("robot"))
    ) {
      return failedCheck("missing items");
    }
    return possibleResult;
  }
  if (intent.kind === "construct") {
    const plan = structureAt(world, intent.x, intent.y);
    if (plan === null || !plan.plan) {
      return failedCheck("no target");
    }
    if (!planComplete(plan)) {
      return failedCheck("plan incomplete");
    }
    if (!inRangeAt(world, id, intent.x, intent.y)) {
      return failedCheck("out of range");
    }
    if (
      interactionTile(
        world,
        id,
        ACTION_CONSTRUCT,
        intent.x,
        intent.y
      ) === null
    ) {
      return failedCheck("target busy");
    }
    return possibleResult;
  }
  if (intent.kind === "stop") {
    if (!isRobot(world.robots, intent.target) || intent.target === id) {
      return failedCheck("no target");
    }
    const targetTile = hexTileAt(
      world.robots.x[intent.target],
      world.robots.y[intent.target]
    );
    if (!inRangeAt(world, id, targetTile.x, targetTile.y)) {
      return failedCheck("out of range");
    }
    return possibleResult;
  }

  const structure = structureAt(world, intent.x, intent.y);
  if (structure === null) {
    return failedCheck("no target");
  }
  if (!inRangeAt(world, id, intent.x, intent.y)) {
    return failedCheck("out of range");
  }
  if (
    interactionTile(
      world,
      id,
      intent.kind === "put" ? ACTION_PUT : ACTION_TAKE,
      intent.x,
      intent.y
    ) === null
  ) {
    return failedCheck("target busy");
  }
  const requestedItem =
    intent.item === null ? null : (intent.item as ItemKind);
  if (intent.kind === "put") {
    let carrying = false;
    for (const item of ITEM_KINDS) {
      if (requestedItem !== null && item !== requestedItem) {
        continue;
      }
      if (world.robots.carried(id, item) <= 0) {
        continue;
      }
      carrying = true;
      if (depositRoom(structure, item) > 0) {
        return possibleResult;
      }
    }
    return failedCheck(carrying ? "target storage full" : "robot empty");
  }

  if (world.robots.cargoSpace(id) <= 0) {
    return failedCheck("robot full");
  }
  const requestedIndex =
    requestedItem === null ? -1 : ITEM_INDEX[requestedItem];
  for (let itemIndex = 0; itemIndex < ITEM_KINDS.length; itemIndex += 1) {
    if (requestedIndex >= 0 && itemIndex !== requestedIndex) {
      continue;
    }
    if (withdrawableCount(structure, ITEM_KINDS[itemIndex]) > 0) {
      return possibleResult;
    }
  }
  return failedCheck("target empty");
}

/** Starts or preserves one robot executor action. */
function setAction(
  world: World,
  id: number,
  action: number,
  targetX: number,
  targetY: number,
  itemIndex: number,
  extra: ActionExtra,
  count = 0,
  approach = false,
  claimed?: Set<number>
): void {
  const robots = world.robots;
  const currentExtra = world.actionExtra.get(id);
  const sameTarget =
    robots.action[id] === action &&
    robots.actionTargetX[id] === targetX &&
    robots.actionTargetY[id] === targetY &&
    (action !== ACTION_PUT && action !== ACTION_TAKE
      ? true
      : robots.actionItem[id] === itemIndex) &&
    (action !== ACTION_WAIT ? true : robots.actionCount[id] === count) &&
    (action !== ACTION_BUILD
      ? true
      : currentExtra?.structure === extra.structure &&
        currentExtra?.recipe === extra.recipe &&
        currentExtra?.rotation === extra.rotation) &&
    (action !== ACTION_CRAFT && action !== ACTION_WORKBENCH
      ? true
      : currentExtra?.recipe === extra.recipe);
  const phase = robots.actionPhase[id];
  if (
    sameTarget &&
    (phase === PHASE_APPROACH || phase === PHASE_WORK)
  ) {
    return;
  }

  robots.version[id] += 1;
  robots.clearPath(id);
  robots.clearAction(id);
  robots.action[id] = action;
  robots.actionPhase[id] = PHASE_APPROACH;
  robots.actionProgress[id] = 0;
  robots.actionTargetX[id] = targetX;
  robots.actionTargetY[id] = targetY;
  robots.actionReason[id] = REASON_NONE;
  robots.actionItem[id] = itemIndex;
  robots.actionStartTick[id] = world.tick;
  robots.actionCount[id] = count;
  robots.pinned[id] = 0;
  robots.working[id] = 0;
  robots.wander[id] = 0;
  robots.waitTicks[id] = 0;
  world.actionExtra.set(id, extra);

  if (action === ACTION_WAIT) {
    startWork(world, id);
    return;
  }
  if (action === ACTION_CRAFT) {
    const recipe =
      extra.recipe === undefined ? undefined : RECIPES_BY_ID[extra.recipe];
    if (recipe === undefined) {
      failAction(world, id, REASON_INVALID_TILE);
      return;
    }
    const problem = robotCraftProblem(world, id, recipe);
    if (problem !== REASON_NONE) {
      failAction(world, id, problem);
      return;
    }
    startWork(world, id);
    return;
  }
  if (action === ACTION_WORKBENCH) {
    const structure = structureAt(world, targetX, targetY);
    if (
      structure === null ||
      structure.kind !== "workbench" ||
      structure.plan
    ) {
      failAction(world, id, REASON_NO_TARGET);
      return;
    }
    if (structure.recipe !== (extra.recipe ?? null)) {
      failAction(world, id, REASON_NO_PATTERN);
      return;
    }
    const problem = workbenchCraftProblem(world, id, structure, extra.recipe ?? null);
    if (problem !== REASON_NONE) {
      failAction(world, id, problem);
      return;
    }
    startWork(world, id);
    return;
  }
  if (action === ACTION_MINE) {
    if (resourceAmount(world, targetX, targetY) <= 0) {
      failAction(world, id, REASON_NO_TARGET);
      return;
    }
  } else if (action === ACTION_BUILD) {
    if (extra.structure === undefined) {
      failAction(world, id, REASON_INVALID_TILE);
      return;
    }
  } else if (action === ACTION_CONSTRUCT) {
    const plan = structureAt(world, targetX, targetY);
    if (plan === null || !plan.plan) {
      failAction(world, id, REASON_NO_TARGET);
      return;
    }
    if (!planComplete(plan)) {
      failAction(world, id, REASON_PLAN_INCOMPLETE);
      return;
    }
  } else {
    if (structureAt(world, targetX, targetY) === null) {
      failAction(world, id, REASON_NO_TARGET);
      return;
    }
  }

  if (!inRangeAt(world, id, targetX, targetY)) {
    if (!approach) {
      failAction(world, id, REASON_OUT_OF_RANGE);
      return;
    }
    const slot = approachSlot(world, id, targetX, targetY, claimed);
    if (slot === null) {
      failAction(world, id, REASON_OUT_OF_RANGE);
      return;
    }
    setDestinationTile(world, id, slot.x, slot.y, claimed);
    return;
  }
  if (!startWork(world, id)) {
    return;
  }
}

/** Switches an action into its in-range work phase. */
function startWork(world: World, id: number): boolean {
  const robots = world.robots;
  const action = robots.action[id];
  const tile = interactionTile(
    world,
    id,
    action,
    robots.actionTargetX[id],
    robots.actionTargetY[id]
  );
  if (actionNeedsTile(action) && tile === null) {
    // Wait in place for the busy tile to free up. Pinning the robot keeps its
    // approach slot from being pushed away by the crowd.
    robots.working[id] = 1;
    robots.state[id] = STATE_WORKING;
    return false;
  }
  robots.busy[id] = 1;
  robots.busyTile[id] =
    tile === null ? -1 : tileKey(world, tile.x, tile.y);
  robots.actionPhase[id] = PHASE_WORK;
  robots.actionProgress[id] = 0;
  robots.working[id] = 1;
  robots.state[id] = STATE_WORKING;
  robots.clearPath(id);
  return true;
}

/** Marks an action done or failed and releases the robot. */
function finishAction(world: World, id: number, failed: boolean, reason: number): void {
  const robots = world.robots;
  robots.actionPhase[id] = failed ? PHASE_FAILED : PHASE_DONE;
  robots.actionReason[id] = reason;
  robots.actionProgress[id] = failed ? 0 : 1;
  robots.working[id] = 0;
  robots.busy[id] = 0;
  robots.busyTile[id] = -1;
  robots.state[id] = STATE_IDLE;
}

/** Finishes an action with a failure reason. */
function failAction(world: World, id: number, reason: number): void {
  finishAction(world, id, true, reason);
}

/** Fails an action without creating a target. */
function setActionFailure(world: World, id: number, reason: number): void {
  const robots = world.robots;
  robots.clearPath(id);
  robots.clearAction(id);
  robots.actionReason[id] = reason;
  robots.actionPhase[id] = PHASE_FAILED;
  robots.working[id] = 0;
  robots.state[id] = STATE_IDLE;
}

/** Evaluates scripts immediately, used for editor feedback while paused. */
export function evaluateScriptsNow(world: World): void {
  runScripts(world);
}

/** Rebuilds path requests for robots that were moving when a save was taken. */
export function restoreRobotPaths(world: World): void {
  for (let id = 0; id < world.robots.count; id += 1) {
    const robots = world.robots;
    if (robots.pathIndex[id] < robots.pathLength[id]) {
      continue;
    }
    const phase = robots.actionPhase[id];
    if (phase === PHASE_APPROACH) {
      if (robots.destActive[id] === 1) {
        const tile = hexTileAt(robots.destX[id], robots.destY[id]);
        requestPath(world, id, tile.x, tile.y);
      }
      continue;
    }
    if (robots.state[id] === STATE_MOVING) {
      if (robots.destActive[id] === 1) {
        const tile = hexTileAt(robots.destX[id], robots.destY[id]);
        requestPath(world, id, tile.x, tile.y);
      } else {
        requestPath(world, id, robots.goalX[id], robots.goalY[id]);
      }
    }
  }
}

/** Evaluates running player scripts and applies their intents in id order. */
function runScripts(world: World): void {
  const intents = world.script.evaluate(
    world,
    (id, intent) => checkIntent(world, id, intent),
    inRangeAt,
    isTileBusy
  );
  const acted = new Set<number>();
  for (const entry of intents) {
    if (!isRobot(world.robots, entry.id)) {
      continue;
    }
    // A lower-id robot may have stopped this one earlier in the same tick.
    if (world.script.statusOf(entry.id) !== "running") {
      continue;
    }
    acted.add(entry.id);
    world.scriptAction.add(entry.id);
    applyScriptIntent(world, entry.id, entry.intent.op);
  }

  for (let id = 0; id < world.robots.count; id += 1) {
    if (acted.has(id) || !world.scriptAction.has(id)) {
      continue;
    }
    clearScriptAction(world, id);
  }
}

/**
 * A manually controlled robot becomes Stopped once its move, action, or mode
 * finishes. It never resumes the script on its own.
 */
function updateControlledRobots(world: World): void {
  const robots = world.robots;
  for (let id = 0; id < robots.count; id += 1) {
    if (world.script.statusOf(id) !== "controlled") {
      continue;
    }
    if (
      robots.state[id] !== STATE_IDLE ||
      robots.pending[id] !== 0 ||
      robots.pathIndex[id] < robots.pathLength[id] ||
      robots.destActive[id] === 1 ||
      robots.pinned[id] === 1 ||
      robots.wander[id] === 1
    ) {
      continue;
    }
    const phase = robots.actionPhase[id];
    if (
      robots.action[id] !== ACTION_NONE &&
      phase !== PHASE_DONE &&
      phase !== PHASE_FAILED
    ) {
      continue;
    }
    world.script.stop(id);
  }
}

/** Converts one validated script intent into the executor's action state. */
function applyScriptIntent(
  world: World,
  id: number,
  intent: IntentOp
): void {
  if (intent.kind === "wait") {
    setAction(
      world,
      id,
      ACTION_WAIT,
      -1,
      -1,
      255,
      {},
      Math.max(1, Math.ceil(intent.ms / TICK_MS))
    );
    return;
  }
  if (intent.kind === "move") {
    setScriptMove(world, id, intent.x, intent.y);
    return;
  }
  if (intent.kind === "mine") {
    setAction(
      world,
      id,
      ACTION_MINE,
      intent.x,
      intent.y,
      255,
      { structure: undefined }
    );
    return;
  }
  if (intent.kind === "stop") {
    haltRobot(world, id);
    const problem = stopRobot(world, id, intent.target, intent.message);
    if (problem !== REASON_NONE) {
      setActionFailure(world, id, problem);
    }
    return;
  }
  if (intent.kind === "put" || intent.kind === "take") {
    const itemIndex =
      intent.item === null
        ? 255
        : ITEM_INDEX[intent.item as ItemKind] ?? 255;
    setAction(
      world,
      id,
      intent.kind === "put" ? ACTION_PUT : ACTION_TAKE,
      intent.x,
      intent.y,
      itemIndex,
      { structure: undefined },
      intent.count ?? 0
    );
    return;
  }
  if (intent.kind === "build") {
    if (
      intent.structure !== "robot" &&
      STRUCTURE_DEFS_BY_KIND[intent.structure as StructureKind] === undefined
    ) {
      setActionFailure(world, id, REASON_INVALID_TILE);
      return;
    }
    setAction(
      world,
      id,
      ACTION_BUILD,
      intent.x,
      intent.y,
      255,
      {
        structure: intent.structure as BuildKind,
        rotation: 0,
        recipe: intent.recipe === null ? undefined : (intent.recipe as RecipeId),
      }
    );
    return;
  }
  if (intent.kind === "craft") {
    setAction(world, id, ACTION_CRAFT, -1, -1, 255, {
      structure: undefined,
      recipe: intent.recipe as RecipeId,
    });
    return;
  }
  if (intent.kind === "pattern") {
    const structure = structureAt(world, intent.x, intent.y);
    if (
      structure === null ||
      structure.kind !== "workbench" ||
      structure.plan
    ) {
      setActionFailure(world, id, REASON_NO_TARGET);
      return;
    }
    if (!inRangeAt(world, id, intent.x, intent.y)) {
      setActionFailure(world, id, REASON_OUT_OF_RANGE);
      return;
    }
    if (!setWorkbenchPattern(world, structure.id, intent.item as RecipeId)) {
      setActionFailure(world, id, REASON_INVALID_TILE);
    }
    return;
  }
  if (intent.kind === "craftAt") {
    const structure = structureAt(world, intent.x, intent.y);
    if (
      structure === null ||
      structure.kind !== "workbench" ||
      structure.plan
    ) {
      setActionFailure(world, id, REASON_NO_TARGET);
      return;
    }
    setAction(world, id, ACTION_WORKBENCH, intent.x, intent.y, 255, {
      structure: undefined,
      recipe: structure.recipe ?? undefined,
    });
    return;
  }
  if (intent.kind === "construct") {
    setAction(world, id, ACTION_CONSTRUCT, intent.x, intent.y, 255, {
      structure: undefined,
    });
  }
}

/** Moves a scripted robot toward a point without restarting an active path. */
function setScriptMove(world: World, id: number, x: number, y: number): void {
  const robots = world.robots;
  const destination = resolveMoveDestination(world, id, x, y);
  const actionActive =
    robots.action[id] !== ACTION_NONE &&
    robots.actionPhase[id] !== PHASE_DONE &&
    robots.actionPhase[id] !== PHASE_FAILED;
  if (actionActive) {
    robots.clearAction(id);
  }
  const dx = robots.x[id] - destination.x;
  const dy = robots.y[id] - destination.y;
  const atGoal =
    robots.destActive[id] === 0 && dx * dx + dy * dy <= ARRIVE_EPSILON;
  if (atGoal && robots.action[id] === ACTION_NONE) {
    robots.state[id] = STATE_IDLE;
    return;
  }
  const sameGoal =
    robots.destActive[id] === 1 &&
    Math.abs(robots.destX[id] - destination.x) <= ARRIVE_EPSILON &&
    Math.abs(robots.destY[id] - destination.y) <= ARRIVE_EPSILON;
  if (sameGoal) {
    robots.state[id] = STATE_MOVING;
    return;
  }

  robots.version[id] += 1;
  robots.clearPath(id);
  robots.clearAction(id);
  robots.pinned[id] = 0;
  robots.working[id] = 0;
  robots.wander[id] = 0;
  robots.waitTicks[id] = 0;
  setDestinationPoint(world, id, destination.x, destination.y);
}

/** Stops a scripted robot after its script returns null. */
function clearScriptAction(world: World, id: number): void {
  world.scriptAction.delete(id);
  haltRobot(world, id);
}

/**
 * Clears a robot's path, current action, and manual work modes. Shared by
 * stopping another robot and by the stopping robot's own intent.
 */
function haltRobot(world: World, id: number): void {
  const robots = world.robots;
  robots.clearPath(id);
  robots.clearAction(id);
  robots.pinned[id] = 0;
  robots.working[id] = 0;
  robots.wander[id] = 0;
  robots.waitTicks[id] = 0;
  robots.state[id] = STATE_IDLE;
  world.actionExtra.delete(id);
}

/**
 * Stops another robot in interaction range and records who did it. Returns a
 * failure reason without changing the target when it is invalid or too far.
 */
function stopRobot(
  world: World,
  actorId: number,
  targetId: number,
  message: string | null
): number {
  const robots = world.robots;
  if (!isRobot(robots, targetId) || targetId === actorId) {
    return REASON_NO_TARGET;
  }
  const tile = hexTileAt(robots.x[targetId], robots.y[targetId]);
  if (!inRangeAt(world, actorId, tile.x, tile.y)) {
    return REASON_OUT_OF_RANGE;
  }
  if (world.script.statusOf(targetId) === "stopped") {
    return REASON_NONE;
  }

  world.script.stop(targetId);
  world.scriptAction.delete(targetId);
  haltRobot(world, targetId);

  const actor = world.script.nameOf(actorId);
  const text = message === null ? "" : message.trim().slice(0, 200);
  const suffix = text === "" ? "" : `: ${text}`;
  world.script.notice(
    targetId,
    `[${(world.time / 1000).toFixed(1)}s] ${actor} stopped you${suffix}`
  );
  return REASON_NONE;
}

/** Advances approach and work phases for every robot. */
function updateActions(world: World): void {
  const robots = world.robots;

  for (let id = 0; id < robots.count; id += 1) {
    if (robots.action[id] === ACTION_NONE) {
      continue;
    }

    const phase = robots.actionPhase[id];
    if (phase === PHASE_DONE || phase === PHASE_FAILED) {
      continue;
    }

    if (robots.pinned[id] === 1) {
      continue;
    }

    if (phase === PHASE_APPROACH) {
      if (robots.pending[id] === 1) {
        continue;
      }
      if (
        robots.pathIndex[id] < robots.pathLength[id] ||
        robots.destActive[id] === 1
      ) {
        robots.state[id] = STATE_MOVING;
        continue;
      }
      if (
        inRangeAt(
          world,
          id,
          robots.actionTargetX[id],
          robots.actionTargetY[id]
        )
      ) {
        if (!startWork(world, id)) {
          continue;
        }
      } else {
        robots.working[id] = 0;
        const slot = approachSlot(
          world,
          id,
          robots.actionTargetX[id],
          robots.actionTargetY[id]
        );
        if (slot === null) {
          failAction(world, id, REASON_OUT_OF_RANGE);
        } else {
          setDestinationTile(world, id, slot.x, slot.y);
        }
      }
      continue;
    }

    if (phase === PHASE_WORK) {
      robots.working[id] = 1;
      robots.state[id] = STATE_WORKING;
      runActionWork(world, id);
    }
  }
}

/** Runs one tick of mining, transfer, building, or waiting. */
function runActionWork(world: World, id: number): void {
  const robots = world.robots;
  const action = robots.action[id];
  const targetX = robots.actionTargetX[id];
  const targetY = robots.actionTargetY[id];

  if (action === ACTION_WAIT) {
    const ticks = Math.max(1, robots.actionCount[id]);
    robots.actionProgress[id] += 1 / ticks;
    if (robots.actionProgress[id] >= 1) {
      finishAction(world, id, false, REASON_NONE);
    }
    return;
  }

  if (action === ACTION_CRAFT) {
    const extra = world.actionExtra.get(id);
    const recipe =
      extra?.recipe === undefined ? undefined : RECIPES_BY_ID[extra.recipe];
    if (recipe === undefined) {
      failAction(world, id, REASON_INVALID_TILE);
      return;
    }
    robots.actionProgress[id] += 1 / recipe.ticks;
    if (robots.actionProgress[id] < 1) {
      return;
    }
    const problem = robotCraftProblem(world, id, recipe);
    if (problem !== REASON_NONE) {
      failAction(world, id, problem);
      return;
    }
    if (!commitRobotCraft(world, id, recipe)) {
      failAction(world, id, REASON_MISSING_ITEMS);
      return;
    }
    finishAction(world, id, false, REASON_NONE);
    return;
  }

  if (action === ACTION_WORKBENCH) {
    const structure = structureAt(world, targetX, targetY);
    const extra = world.actionExtra.get(id);
    const recipeId =
      extra?.recipe === undefined ? null : extra.recipe;
    if (
      structure === null ||
      structure.kind !== "workbench" ||
      structure.plan ||
      structure.recipe !== recipeId ||
      recipeId === null
    ) {
      failAction(world, id, REASON_NO_PATTERN);
      return;
    }
    robots.actionProgress[id] += 1 / workbenchCraftTicks(recipeId);
    if (robots.actionProgress[id] < 1) {
      return;
    }
    const problem = workbenchCraftProblem(world, id, structure, recipeId);
    if (problem !== REASON_NONE) {
      failAction(world, id, problem);
      return;
    }
    if (!commitWorkbenchCraft(world, id, structure, recipeId)) {
      failAction(world, id, REASON_MISSING_ITEMS);
      return;
    }
    finishAction(world, id, false, REASON_NONE);
    return;
  }

  if (action === ACTION_MINE) {
    const amount = resourceAmount(world, targetX, targetY);
    const kind = resourceKindAt(world.terrain, targetX, targetY);
    if (amount <= 0 || kind === null) {
      failAction(world, id, REASON_NO_TARGET);
      return;
    }
    const item = RESOURCE_ITEM[kind];
    if (robots.cargoSpace(id) <= 0) {
      finishAction(world, id, false, REASON_FULL);
      return;
    }
    robots.actionProgress[id] += 1 / MINE_TICKS;
    if (robots.actionProgress[id] < 1) {
      return;
    }
    robots.actionProgress[id] = 0;
    robots.addCargo(id, item, 1);
    setResourceAmount(world, targetX, targetY, amount - 1);
    if (resourceAmount(world, targetX, targetY) <= 0 || robots.cargoSpace(id) <= 0) {
      finishAction(world, id, false, REASON_NONE);
    }
    return;
  }

  if (action === ACTION_BUILD) {
    robots.actionProgress[id] += 1 / BUILD_TICKS;
    if (robots.actionProgress[id] < 1) {
      return;
    }
    const extra = world.actionExtra.get(id);
    if (extra === undefined || extra.structure === undefined) {
      failAction(world, id, REASON_INVALID_TILE);
      return;
    }
    const problem = buildPlacementProblem(
      world,
      extra.structure,
      targetX,
      targetY,
      extra.recipe
    );
    if (problem !== null) {
      failAction(world, id, problem);
      return;
    }
    if (extra.structure === "robot") {
      const cost = buildCost(extra.structure);
      if (!canAffordRobotCargo(robots, id, cost)) {
        failAction(world, id, REASON_MISSING_ITEMS);
        return;
      }
      payRobotCargo(robots, id, cost);
      spawnRobot(world, targetX, targetY);
    } else {
      addStructure(
        world,
        extra.structure,
        targetX,
        targetY,
        extra.rotation ?? 0,
        extra.recipe,
        true
      );
    }
    finishAction(world, id, false, REASON_NONE);
    return;
  }

  if (action === ACTION_CONSTRUCT) {
    robots.actionProgress[id] += 1 / CONSTRUCT_TICKS;
    if (robots.actionProgress[id] < 1) {
      return;
    }
    const plan = structureAt(world, targetX, targetY);
    if (plan === null || !plan.plan) {
      failAction(world, id, REASON_NO_TARGET);
      return;
    }
    if (!planComplete(plan)) {
      failAction(world, id, REASON_PLAN_INCOMPLETE);
      return;
    }
    plan.plan = false;
    plan.input = emptyInventory();
    plan.progress = 0;
    plan.fuel = 0;
    plan.output = emptyInventory();
    finishAction(world, id, false, REASON_NONE);
    return;
  }

  const structure = structureAt(world, targetX, targetY);
  if (structure === null) {
    failAction(world, id, REASON_NO_TARGET);
    return;
  }

  if (action === ACTION_PUT) {
    robots.actionProgress[id] += 1 / PUT_TICKS;
    if (robots.actionProgress[id] < 1) {
      return;
    }
    const itemFilter = robots.actionItem[id];
    let accepted = 0;
    let offered = 0;
    let remaining =
      robots.actionCount[id] > 0
        ? robots.actionCount[id]
        : Number.MAX_SAFE_INTEGER;
    for (let index = 0; index < ITEM_COUNT; index += 1) {
      if (itemFilter !== 255 && index !== itemFilter) {
        continue;
      }
      const item = ITEM_KINDS[index];
      const count = Math.min(robots.carried(id, item), remaining);
      if (count <= 0) {
        continue;
      }
      offered += count;
      const moved = depositToStructure(structure, item, count);
      robots.removeCargo(id, item, moved);
      accepted += moved;
      remaining -= moved;
      if (remaining <= 0) {
        break;
      }
    }
    if (offered === 0) {
      failAction(world, id, REASON_EMPTY);
    } else if (accepted === 0) {
      failAction(world, id, REASON_FULL);
    } else {
      finishAction(world, id, false, REASON_NONE);
    }
    return;
  }

  if (action === ACTION_TAKE) {
    robots.actionProgress[id] += 1 / TAKE_TICKS;
    if (robots.actionProgress[id] < 1) {
      return;
    }
    const itemFilter = robots.actionItem[id];
    let moved = 0;
    let remaining =
      robots.actionCount[id] > 0
        ? robots.actionCount[id]
        : Number.MAX_SAFE_INTEGER;
    for (let index = 0; index < ITEM_COUNT; index += 1) {
      if (itemFilter !== 255 && index !== itemFilter) {
        continue;
      }
      if (robots.cargoSpace(id) <= 0 || remaining <= 0) {
        break;
      }
      const item = ITEM_KINDS[index];
      const available = withdrawableCount(structure, item);
      if (available <= 0) {
        continue;
      }
      const amount = Math.min(available, robots.cargoSpace(id), remaining);
      const taken = withdrawFromStructure(structure, item, amount);
      robots.addCargo(id, item, taken);
      moved += taken;
      remaining -= taken;
    }
    if (moved === 0) {
      failAction(
        world,
        id,
        robots.cargoSpace(id) <= 0 ? REASON_FULL : REASON_EMPTY
      );
    } else {
      finishAction(world, id, false, REASON_NONE);
    }
  }
}

/** Marks a robot pending and queues one A* request. */
function requestPath(world: World, id: number, goalX: number, goalY: number): void {
  world.robots.pending[id] = 1;
  world.requests.push({
    id,
    goalX,
    goalY,
    version: world.robots.version[id],
  });
}

/** Resolves queued path requests within the per-tick budget. */
function processPathRequests(world: World): void {
  let budget = PATH_BUDGET;
  const requests = world.requests;
  const robots = world.robots;
  // A* works in logical tile coordinates, not world units.
  const blocked = (x: number, y: number): boolean =>
    world.terrain.isBlocked(x, y) ||
    world.structureAt.has(tileKey(world, x, y));

  while (budget > 0 && requests.length > 0) {
    const request = requests.shift() as PathRequest;
    if (request.version !== robots.version[request.id]) {
      continue;
    }

    robots.pending[request.id] = 0;
    const start = hexTileAt(robots.x[request.id], robots.y[request.id]);
    const path: Path | null = world.paths.get(
      world.terrain,
      start.x,
      start.y,
      request.goalX,
      request.goalY,
      world.pathVersion,
      blocked
    );

    if (path === null) {
      robots.destActive[request.id] = 0;
      robots.state[request.id] = STATE_IDLE;
      robots.waitTicks[request.id] = WANDER_RETRY_TICKS;
      if (robots.actionPhase[request.id] === PHASE_APPROACH) {
        failAction(world, request.id, REASON_UNREACHABLE);
      }
    } else {
      if (
        path.goalX !== request.goalX ||
        path.goalY !== request.goalY
      ) {
        const center = hexCenter(path.goalX, path.goalY);
        robots.destX[request.id] = center.x;
        robots.destY[request.id] = center.y;
      }
      robots.setPath(request.id, path);
    }
    budget -= 1;
  }
}

/** Integrates waypoint movement and separation for every robot. */
function moveRobots(world: World): void {
  const robots = world.robots;

  for (let id = 0; id < robots.count; id += 1) {
    if (robots.working[id] === 1) {
      robots.state[id] = STATE_WORKING;
      continue;
    }

    const speed = robots.speed[id];
    const stepLength = (speed * TICK_MS) / 1000;
    let desiredX = 0;
    let desiredY = 0;
    let arrived = false;

    const hasPath = robots.pathIndex[id] < robots.pathLength[id];
    const destActive = robots.destActive[id] === 1;
    const waitingForPath = robots.pending[id] === 1 && !hasPath;
    if (!waitingForPath && (destActive || hasPath)) {
      const destX = robots.destX[id];
      const destY = robots.destY[id];
      let targetX = destX;
      let targetY = destY;
      let hasTarget = false;
      let finalTarget = false;

      if (
        destActive &&
        hasLineOfSight(world, robots.x[id], robots.y[id], destX, destY)
      ) {
        hasTarget = true;
        finalTarget = true;
      } else {
        // Skip waypoints already within one step instead of snapping onto
        // them. Robots then flow past square centres instead of piling up there.
        while (robots.pathIndex[id] < robots.pathLength[id]) {
          const wx = robots.waypointX(id);
          const wy = robots.waypointY(id);
          const dx = wx - robots.x[id];
          const dy = wy - robots.y[id];
          if (dx * dx + dy * dy > stepLength * stepLength) {
            targetX = wx;
            targetY = wy;
            hasTarget = true;
            break;
          }
          robots.pathIndex[id] += 1;
        }
        if (!hasTarget) {
          if (destActive) {
            targetX = destX;
            targetY = destY;
            hasTarget = true;
            finalTarget = true;
          } else {
            const goal = hexCenter(robots.goalX[id], robots.goalY[id]);
            if (!blockedAt(world, goal.x, goal.y)) {
              robots.x[id] = goal.x;
              robots.y[id] = goal.y;
            }
          }
        }
      }

      if (hasTarget) {
        const dx = targetX - robots.x[id];
        const dy = targetY - robots.y[id];
        const distance = Math.sqrt(dx * dx + dy * dy);
        if (distance <= stepLength && finalTarget) {
          robots.x[id] = targetX;
          robots.y[id] = targetY;
          robots.pathIndex[id] = robots.pathLength[id];
          robots.destActive[id] = 0;
          arrived = true;
        } else if (distance > 0) {
          desiredX = (dx / distance) * stepLength;
          desiredY = (dy / distance) * stepLength;
        }
      }
    }

    // Stop cleanly on the arrival tick. Otherwise a crowd push can move the
    // robot out of interaction range before the executor starts its action.
    if (arrived) {
      robots.state[id] = STATE_IDLE;
      continue;
    }

    const separationState = separation(
      world,
      id,
      stepLength * SEPARATION_CAP
    );
    const slow = Math.max(
      0.25,
      Math.min(1, 1 - CROWD_SLOW * separationState.proximity)
    );
    desiredX *= slow;
    desiredY *= slow;

    // Smooth the repulsion so a crowded robot does not flip direction each tick.
    robots.softX[id] =
      robots.softX[id] * SQUISH_SMOOTHING +
      separationState.x * (1 - SQUISH_SMOOTHING);
    robots.softY[id] =
      robots.softY[id] * SQUISH_SMOOTHING +
      separationState.y * (1 - SQUISH_SMOOTHING);

    let moveX = desiredX + robots.softX[id];
    let moveY = desiredY + robots.softY[id];
    // Never let crowding cancel forward progress. Keep the lateral part of the
    // repulsion but drop the component that pushes against the chosen route.
    const desiredLength = Math.sqrt(desiredX * desiredX + desiredY * desiredY);
    if (desiredLength > 0) {
      const dirX = desiredX / desiredLength;
      const dirY = desiredY / desiredLength;
      const along = robots.softX[id] * dirX + robots.softY[id] * dirY;
      if (along < 0) {
        moveX -= dirX * along;
        moveY -= dirY * along;
      }
    }
    const moveLength = Math.sqrt(moveX * moveX + moveY * moveY);
    if (moveLength > stepLength) {
      const scale = stepLength / moveLength;
      moveX *= scale;
      moveY *= scale;
    }
    if (moveX !== 0 || moveY !== 0) {
      moveToward(
        robots,
        id,
        moveX,
        moveY,
        world.terrain,
        SUB_STEPS,
        (x, y) => blockedAt(world, x, y)
      );
    }

    if (
      robots.pathIndex[id] < robots.pathLength[id] ||
      robots.destActive[id] === 1
    ) {
      robots.state[id] = STATE_MOVING;
    } else {
      robots.state[id] = STATE_IDLE;
    }
  }
}

/**
 * True when a straight segment between two world positions crosses no blocked
 * tile. Used to steer directly at a goal instead of following every waypoint.
 */
function hasLineOfSight(
  world: World,
  fromX: number,
  fromY: number,
  toX: number,
  toY: number
): boolean {
  const deltaX = toX - fromX;
  const deltaY = toY - fromY;
  const distance = Math.sqrt(deltaX * deltaX + deltaY * deltaY);
  // A 0.2-tile sample spacing catches thin blocked tiles without doing work
  // proportional to the render frame rate.
  const sampleCount = Math.max(1, Math.ceil(distance / 0.2));
  for (let sample = 1; sample <= sampleCount; sample += 1) {
    const fraction = sample / sampleCount;
    if (
      blockedAt(
        world,
        fromX + deltaX * fraction,
        fromY + deltaY * fraction
      )
    ) {
      return false;
    }
  }
  return true;
}

/** Computes soft repulsion and the nearest-neighbour proximity from a snapshot. */
function separation(
  world: World,
  id: number,
  cap: number
): { x: number; y: number; proximity: number } {
  const spatial = world.spatial;
  const sx = spatial.x(id);
  const sy = spatial.y(id);
  const neighbours = spatial.query(sx, sy, SEPARATION_RADIUS);

  let pushX = 0;
  let pushY = 0;
  let proximity = 0;

  for (const other of neighbours) {
    if (other === id) {
      continue;
    }
    const dx = sx - spatial.x(other);
    const dy = sy - spatial.y(other);
    const distance2 = dx * dx + dy * dy;

    if (distance2 <= 0) {
      // Coincident robots cannot produce a direction; choose one by id.
      if (id < other) {
        pushX -= 1;
      } else {
        pushX += 1;
      }
      proximity = 1;
      continue;
    }

    const distance = Math.sqrt(distance2);
    if (distance >= SEPARATION_RADIUS) {
      continue;
    }
    const strength = (SEPARATION_RADIUS - distance) / SEPARATION_RADIUS;
    proximity = Math.max(proximity, strength);
    pushX += (dx / distance) * strength;
    pushY += (dy / distance) * strength;
  }

  const pushLength = Math.sqrt(pushX * pushX + pushY * pushY);
  if (pushLength <= 0) {
    return { x: 0, y: 0, proximity };
  }

  return {
    x: (pushX / pushLength) * cap,
    y: (pushY / pushLength) * cap,
    proximity,
  };
}

/** Assigns wander goals to idle wanderers. */
function updateIdleRobots(world: World): void {
  const robots = world.robots;

  for (let id = 0; id < robots.count; id += 1) {
    if (robots.working[id] === 1 || robots.pinned[id] === 1) {
      robots.state[id] = STATE_WORKING;
      continue;
    }
    if (
      robots.action[id] !== ACTION_NONE &&
      robots.actionPhase[id] !== PHASE_DONE &&
      robots.actionPhase[id] !== PHASE_FAILED
    ) {
      continue;
    }
    if (
      robots.pathIndex[id] < robots.pathLength[id] ||
      robots.destActive[id] === 1
    ) {
      robots.state[id] = STATE_MOVING;
      continue;
    }

    if (robots.wander[id] === 0) {
      continue;
    }

    if (robots.waitTicks[id] > 0) {
      robots.waitTicks[id] -= 1;
      continue;
    }

    if (robots.pending[id] === 1) {
      continue;
    }

    const goal = wanderGoal(world, id);
    setDestinationTile(world, id, goal.x, goal.y);
    robots.waitTicks[id] = WANDER_RETRY_TICKS;
  }
}

/** Chooses a distant free tile for one wandering robot. */
function wanderGoal(world: World, id: number): { x: number; y: number } {
  const robots = world.robots;
  let best = nearestFreeTile(
    world,
    Math.floor(world.terrain.width / 2),
    Math.floor(world.terrain.height / 2)
  );

  for (let attempt = 0; attempt < 8; attempt += 1) {
    const rollX = nextMulberry32(world.rngState);
    world.rngState = rollX.state;
    const rollY = nextMulberry32(world.rngState);
    world.rngState = rollY.state;
    const x = Math.floor(rollX.value * world.terrain.width);
    const y = Math.floor(rollY.value * world.terrain.height);
    const center = hexCenter(x, y);
    if (blockedAt(world, center.x, center.y)) {
      continue;
    }
    const dx = center.x - robots.x[id];
    const dy = center.y - robots.y[id];
    if (dx * dx + dy * dy > 100) {
      return { x, y };
    }
    best = { x, y };
  }

  return best;
}

/** Advances furnaces and assemblers. */
function updateStructures(world: World): void {
  for (const structure of world.structures) {
    if (structure.plan) {
      continue;
    }
    const definition = STRUCTURE_DEFS_BY_KIND[structure.kind];
    if (isStorageKind(structure.kind) || definition.ticks <= 0) {
      continue;
    }

    if (structure.kind === "furnace") {
      const recipe =
        itemCount(structure.input, "iron_ore") > 0
          ? RECIPES_BY_ID.iron_plate
          : itemCount(structure.input, "copper_ore") > 0
            ? RECIPES_BY_ID.copper_plate
            : null;
      if (
        recipe === null ||
        structure.fuel < recipe.fuel ||
        inventoryCount(structure.output) >= definition.outputCap
      ) {
        structure.progress = 0;
        continue;
      }
      structure.progress += 1 / recipe.ticks;
      if (structure.progress < 1) {
        continue;
      }
      const inputTotal = inventoryCount(structure.input);
      if (inputTotal < 1) {
        structure.progress = 0;
        continue;
      }
      const input = recipe.inputs;
      if (!canAfford(structure.input, input)) {
        structure.progress = 0;
        continue;
      }
      payCost(structure.input, input);
      structure.fuel -= recipe.fuel;
      addItem(structure.output, recipe.output, recipe.outputCount);
      structure.progress = 0;
      continue;
    }

    if (structure.kind === "assembler" && structure.recipe !== null) {
      const recipe = RECIPES_BY_ID[structure.recipe];
      if (
        recipe === undefined ||
        inventoryCount(structure.output) + recipe.outputCount >
          definition.outputCap ||
        !canAfford(structure.input, recipe.inputs)
      ) {
        structure.progress = 0;
        continue;
      }
      structure.progress += 1 / recipe.ticks;
      if (structure.progress < 1) {
        continue;
      }
      payCost(structure.input, recipe.inputs);
      addItem(structure.output, recipe.output, recipe.outputCount);
      structure.progress = 0;
    }
  }
}

/** Places a structure plan, or builds a robot directly from selected cargo. */
function placePlayerBuild(
  world: World,
  ids: readonly number[],
  kind: BuildKind,
  x: number,
  y: number,
  rotation: number,
  recipe?: RecipeId
): void {
  const problem = buildPlacementProblem(world, kind, x, y, recipe);
  if (problem !== null) {
    setNotice(world, placementProblemText(problem));
    return;
  }
  if (kind !== "robot") {
    addStructure(world, kind, x, y, rotation, recipe, true);
    setNotice(world, `${kind} plan placed`);
    return;
  }

  const selected = selectionRobots(world, ids);
  if (selected.length === 0) {
    setNotice(world, "Select robots carrying the build cost");
    return;
  }
  const cost = buildCost(kind);
  if (!canAffordSelection(world, selected, cost)) {
    setNotice(world, `Selected robots are missing materials for ${kind}`);
    return;
  }
  paySelection(world, selected, cost);
  spawnRobot(world, x, y);
  setNotice(world, "robot built");
}

/** Returns unique, valid robot ids from a selection. */
function selectionRobots(world: World, ids: readonly number[]): number[] {
  const seen = new Set<number>();
  const result: number[] = [];
  for (const id of ids) {
    if (!isRobot(world.robots, id) || seen.has(id)) {
      continue;
    }
    seen.add(id);
    result.push(id);
  }
  return result;
}

/** Sums the cargo of the selected robots into one sparse inventory. */
function selectionInventory(world: World, ids: readonly number[]): Inventory {
  const total = emptyInventory();
  for (const id of ids) {
    for (const item of ITEM_KINDS) {
      addItem(total, item, world.robots.carried(id, item));
    }
  }
  return total;
}

/** Checks a cost against the selected robots' combined cargo. */
function canAffordSelection(
  world: World,
  ids: readonly number[],
  cost: Readonly<Partial<Record<ItemKind, number>>>
): boolean {
  return canAfford(selectionInventory(world, ids), cost);
}

/** Deducts a cost from the selected robots in id order. */
function paySelection(
  world: World,
  ids: readonly number[],
  cost: Readonly<Partial<Record<ItemKind, number>>>
): void {
  for (const item of ITEM_KINDS) {
    let remaining = cost[item] ?? 0;
    for (const id of ids) {
      if (remaining <= 0) {
        break;
      }
      const removed = world.robots.removeCargo(id, item, remaining);
      remaining -= removed;
    }
  }
}

/** Adds items to the selected robots in id order and returns the amount stored. */
function addToSelection(
  world: World,
  ids: readonly number[],
  item: ItemKind,
  count: number
): number {
  let remaining = Math.max(0, count);
  let moved = 0;
  for (const id of ids) {
    if (remaining <= 0) {
      break;
    }
    const added = world.robots.addCargo(id, item, remaining);
    remaining -= added;
    moved += added;
  }
  return moved;
}

/** Removes items from the selected robots in id order. */
function removeFromSelection(
  world: World,
  ids: readonly number[],
  item: ItemKind,
  count: number
): number {
  let remaining = Math.max(0, count);
  let moved = 0;
  for (const id of ids) {
    if (remaining <= 0) {
      break;
    }
    const removed = world.robots.removeCargo(id, item, remaining);
    remaining -= removed;
    moved += removed;
  }
  return moved;
}

/** Creates a structure, registers it, and invalidates paths. */
function addStructure(
  world: World,
  kind: StructureKind,
  x: number,
  y: number,
  rotation: number,
  recipe?: RecipeId,
  plan = false
): Structure {
  const tiles = structureFootprint(kind, x, y);
  const structure: Structure = {
    id: world.nextStructureId,
    kind,
    x,
    y,
    rotation: rotation & 3,
    input: emptyInventory(),
    output: emptyInventory(),
    fuel: 0,
    progress: 0,
    recipe: kind === "assembler" ? recipe ?? "iron_gear" : null,
    plan,
    tiles,
  };
  world.nextStructureId += 1;
  world.structures.push(structure);
  for (const tile of tiles) {
    world.structureAt.set(tileKey(world, tile.x, tile.y), structure);
  }
  blockPathCache(world);
  return structure;
}

/** Build-cost item counts for a planned structure. */
function planRequirements(kind: StructureKind): Inventory {
  const required = emptyInventory();
  const cost = STRUCTURE_DEFS_BY_KIND[kind].cost;
  for (const item of ITEM_KINDS) {
    addItem(required, item, cost[item] ?? 0);
  }
  return required;
}

/** True when a plan has its exact build cost in storage. */
function planComplete(structure: Structure): boolean {
  if (!structure.plan) {
    return true;
  }
  return canAfford(
    structure.input,
    STRUCTURE_DEFS_BY_KIND[structure.kind].cost
  );
}

/** Returns the logical tiles occupied by one structure. */
function structureFootprint(
  kind: StructureKind,
  x: number,
  y: number
): Array<{ x: number; y: number }> {
  if (kind !== "hub") {
    return [{ x, y }];
  }
  return [{ x, y }, ...hexNeighbors(x, y)];
}

/** Spawns an idle, scriptless robot on a free tile. */
function spawnRobot(world: World, x: number, y: number): void {
  if (world.robots.count >= MAX_ROBOTS) {
    return;
  }
  const center = hexCenter(x, y);
  const id = world.robots.add(center.x, center.y);
  world.robots.wander[id] = 0;
  world.robots.waitTicks[id] = 0;
  world.robots.state[id] = STATE_IDLE;
  world.script.initRobot(id);
}

/**
 * Removes a structure, returning its build cost to selected robots. Stored
 * inputs, outputs, and fuel are destroyed with it.
 */
function deconstructStructure(
  world: World,
  ids: readonly number[],
  x: number,
  y: number
): void {
  const structure = structureAt(world, x, y);
  if (structure === null) {
    setNotice(world, "No structure there");
    return;
  }
  if (structure.kind === "hub") {
    setNotice(world, "The hub cannot be deconstructed");
    return;
  }
  if (structure.plan) {
    removeStructure(world, structure);
    setNotice(world, "Plan cancelled; stored materials lost");
    return;
  }
  const selected = selectionRobots(world, ids);
  if (selected.length === 0) {
    setNotice(world, "Select robots to carry the deconstructed parts");
    return;
  }

  const returned = emptyInventory();
  const cost = STRUCTURE_DEFS_BY_KIND[structure.kind].cost;
  for (const item of ITEM_KINDS) {
    addItem(returned, item, cost[item] ?? 0);
  }
  const total = inventoryCount(returned);
  const space = selected.reduce(
    (sum, id) => sum + world.robots.cargoSpace(id),
    0
  );
  if (total > space) {
    setNotice(world, "Selected robots need more cargo space");
    return;
  }

  removeStructure(world, structure);
  for (const item of ITEM_KINDS) {
    addToSelection(world, selected, item, itemCount(returned, item));
  }
  setNotice(world, `${structure.kind} deconstructed; stored contents lost`);
}

/** Removes a structure, its tile registrations, and cached paths. */
function removeStructure(world: World, structure: Structure): void {
  world.structures = world.structures.filter((entry) => entry !== structure);
  for (const tile of structure.tiles) {
    world.structureAt.delete(tileKey(world, tile.x, tile.y));
  }
  blockPathCache(world);
}

/** Storage containers adjacent to the robot's free square. */
function craftContainers(world: World, id: number): Structure[] {
  const robots = world.robots;
  const tile = hexTileAt(robots.x[id], robots.y[id]);
  if (blockedAt(world, robots.x[id], robots.y[id])) {
    return [];
  }
  if (occupiedByOther(world, id, tile)) {
    return [];
  }
  return world.structures
    .filter(
      (structure) =>
        !structure.plan &&
        isStorageKind(structure.kind) &&
        isAdjacentToTiles(tile, structure.tiles) &&
        withinInteractionRange(world, id, structure.tiles)
    )
    .sort((a, b) => a.id - b.id);
}

/** Returns the inputs a robot can reach: hands, inventory, and containers. */
function craftAvailable(
  world: World,
  id: number,
  containers: readonly Structure[],
  item: ItemKind
): number {
  let total = world.robots.carried(id, item);
  for (const container of containers) {
    total += itemCount(container.input, item);
  }
  return total;
}

/** Returns REASON_NONE when a robot can craft the recipe right now. */
function robotCraftProblem(
  world: World,
  id: number,
  recipe: (typeof RECIPES_BY_ID)[RecipeId]
): number {
  const robots = world.robots;
  const held = robots.heldItem(id);
  if (held !== null && (recipe.inputs[held] ?? 0) <= 0) {
    return REASON_HANDS_BUSY;
  }

  const containers = craftContainers(world, id);
  for (const item of ITEM_KINDS) {
    const needed = recipe.inputs[item] ?? 0;
    if (needed > 0 && craftAvailable(world, id, containers, item) < needed) {
      return REASON_MISSING_ITEMS;
    }
  }

  let consumedFromRobot = 0;
  for (const item of ITEM_KINDS) {
    const needed = recipe.inputs[item] ?? 0;
    if (needed > 0) {
      consumedFromRobot += Math.min(robots.carried(id, item), needed);
    }
  }
  const freeAfter =
    robots.capacity(id) - (robots.cargoCount(id) - consumedFromRobot);
  return recipe.outputCount > freeAfter ? REASON_FULL : REASON_NONE;
}

/** Consumes reachable inputs and places the product in the holding slot. */
function commitRobotCraft(
  world: World,
  id: number,
  recipe: (typeof RECIPES_BY_ID)[RecipeId]
): boolean {
  const robots = world.robots;
  const containers = craftContainers(world, id);
  for (const item of ITEM_KINDS) {
    let needed = recipe.inputs[item] ?? 0;
    if (needed <= 0) {
      continue;
    }
    const index = ITEM_INDEX[item];
    if (robots.holding[id] === index + 1) {
      robots.holding[id] = 0;
      needed -= 1;
    }
    if (needed > 0) {
      needed -= robots.removeCargo(id, item, needed);
    }
    for (const container of containers) {
      if (needed <= 0) {
        break;
      }
      const taken = Math.min(itemCount(container.input, item), needed);
      removeItem(container.input, item, taken);
      needed -= taken;
    }
    if (needed > 0) {
      return false;
    }
  }
  return robots.addCargo(id, recipe.output, recipe.outputCount) === recipe.outputCount;
}

/** Returns REASON_NONE when a robot can craft the workbench pattern now. */
function workbenchCraftProblem(
  world: World,
  id: number,
  structure: Structure,
  recipeId: RecipeId | null
): number {
  if (structure.kind !== "workbench" || structure.plan) {
    return REASON_NO_TARGET;
  }
  if (recipeId === null) {
    return REASON_NO_PATTERN;
  }
  const recipe = RECIPES_BY_ID[recipeId];
  if (recipe === undefined) {
    return REASON_NO_PATTERN;
  }
  if (!inventoryCovers(structure.input, workbenchRequirements(recipeId))) {
    return REASON_MISSING_ITEMS;
  }
  return world.robots.cargoSpace(id) >= recipe.outputCount
    ? REASON_NONE
    : REASON_FULL;
}

/** Sets or clears a workbench pattern. */
export function setWorkbenchPattern(
  world: World,
  id: number,
  recipe: RecipeId | null
): boolean {
  const structure = world.structures.find((entry) => entry.id === id);
  if (structure === undefined || structure.kind !== "workbench" || structure.plan) {
    return false;
  }
  if (recipe !== null && RECIPES_BY_ID[recipe] === undefined) {
    return false;
  }
  structure.recipe = recipe;
  structure.progress = 0;
  return true;
}

/** Consumes the recursive resources and puts the product in the robot. */
function commitWorkbenchCraft(
  world: World,
  id: number,
  structure: Structure,
  recipeId: RecipeId
): boolean {
  const required = workbenchRequirements(recipeId);
  if (!inventoryCovers(structure.input, required)) {
    return false;
  }
  for (const entry of required) {
    removeItem(structure.input, entry.item, entry.count);
  }
  const recipe = RECIPES_BY_ID[recipeId];
  return (
    world.robots.addCargo(id, recipe.output, recipe.outputCount) ===
    recipe.outputCount
  );
}

/** Returns the workbench action length in ticks. */
function workbenchCraftTicks(recipeId: RecipeId): number {
  return (
    Math.max(1, inventoryCount(workbenchRequirements(recipeId))) *
    WORKBENCH_TICKS_PER_RESOURCE
  );
}

/** Collects structure output or chest contents into selected robots. */
function collectAt(
  world: World,
  ids: readonly number[],
  x: number,
  y: number,
  requestedItem?: ItemKind
): void {
  const structure = structureAt(world, x, y);
  if (structure === null) {
    setNotice(world, "Nothing to collect");
    return;
  }
  if (structure.plan) {
    setNotice(world, "Plans cannot be collected");
    return;
  }
  const selected = selectionRobots(world, ids);
  if (selected.length === 0) {
    setNotice(world, "Select robots to collect the output");
    return;
  }

  let moved = 0;
  for (const item of ITEM_KINDS) {
    if (requestedItem !== undefined && item !== requestedItem) {
      continue;
    }
    const source = isStorageKind(structure.kind)
      ? structure.input
      : structure.output;
    const stored = addToSelection(
      world,
      selected,
      item,
      itemCount(source, item)
    );
    removeItem(source, item, stored);
    moved += stored;
  }
  setNotice(
    world,
    moved > 0
      ? isStorageKind(structure.kind)
        ? "Collected storage"
        : "Collected output"
      : "Nothing to collect"
  );
}

/** Deposits items from selected robots into a structure. */
function depositPlayerItem(
  world: World,
  ids: readonly number[],
  x: number,
  y: number,
  item: ItemKind,
  count: number
): void {
  const structure = structureAt(world, x, y);
  if (structure === null) {
    setNotice(world, "No structure there");
    return;
  }
  const selected = selectionRobots(world, ids);
  if (selected.length === 0) {
    setNotice(world, "Select robots carrying the item");
    return;
  }
  const available = itemCount(selectionInventory(world, selected), item);
  const amount = Math.min(available, Math.max(0, count));
  const moved = depositToStructure(structure, item, amount);
  if (moved <= 0) {
    setNotice(world, "Structure is full");
    return;
  }
  removeFromSelection(world, selected, item, moved);
  setNotice(world, `Deposited ${moved} ${item}`);
}

/** Returns how many units of one item a structure can accept right now. */
function depositRoom(structure: Structure, item: ItemKind): number {
  const definition = STRUCTURE_DEFS_BY_KIND[structure.kind];
  if (structure.plan) {
    return Math.max(
      0,
      itemCount(planRequirements(structure.kind), item) -
        itemCount(structure.input, item)
    );
  }
  if (structure.kind === "workbench") {
    return Math.max(
      0,
      itemCount(workbenchRequirements(structure.recipe), item) -
        itemCount(structure.input, item)
    );
  }
  if (isStorageKind(structure.kind)) {
    return Math.max(0, definition.capacity - inventoryCount(structure.input));
  }
  if (
    structure.kind === "furnace" &&
    item !== "iron_ore" &&
    item !== "copper_ore" &&
    item !== "coal"
  ) {
    return 0;
  }
  if (structure.kind === "assembler") {
    const recipe =
      structure.recipe === null ? null : RECIPES_BY_ID[structure.recipe];
    if (recipe === null || (recipe.inputs[item] ?? 0) <= 0) {
      return 0;
    }
  }
  if (item === "coal" && definition.fuelCap > 0) {
    return Math.floor(Math.max(0, definition.fuelCap - structure.fuel) / COAL_FUEL);
  }
  return Math.max(0, definition.inputCap - inventoryCount(structure.input));
}

/** Moves items into the correct buffer or fuel slot. */
function depositToStructure(
  structure: Structure,
  item: ItemKind,
  count: number
): number {
  const definition = STRUCTURE_DEFS_BY_KIND[structure.kind];
  if (count <= 0) {
    return 0;
  }

  if (structure.plan) {
    const required = itemCount(planRequirements(structure.kind), item);
    const room = Math.max(0, required - itemCount(structure.input, item));
    const moved = Math.min(count, room);
    addItem(structure.input, item, moved);
    return moved;
  }

  if (structure.kind === "workbench") {
    const required = itemCount(
      workbenchRequirements(structure.recipe),
      item
    );
    const room = Math.max(0, required - itemCount(structure.input, item));
    const moved = Math.min(count, room);
    addItem(structure.input, item, moved);
    return moved;
  }

  if (isStorageKind(structure.kind)) {
    const room = Math.max(0, definition.capacity - inventoryCount(structure.input));
    const moved = Math.min(count, room);
    addItem(structure.input, item, moved);
    return moved;
  }

  if (
    structure.kind === "furnace" &&
    item !== "iron_ore" &&
    item !== "copper_ore" &&
    item !== "coal"
  ) {
    return 0;
  }
  if (structure.kind === "assembler") {
    const recipe =
      structure.recipe === null ? null : RECIPES_BY_ID[structure.recipe];
    if (recipe === null || (recipe.inputs[item] ?? 0) <= 0) {
      return 0;
    }
  }

  if (item === "coal" && definition.fuelCap > 0) {
    const fuelRoom = Math.max(0, definition.fuelCap - structure.fuel);
    const moved = Math.min(count, Math.floor(fuelRoom / COAL_FUEL));
    structure.fuel += moved * COAL_FUEL;
    return moved;
  }

  const room = Math.max(0, definition.inputCap - inventoryCount(structure.input));
  const moved = Math.min(count, room);
  addItem(structure.input, item, moved);
  return moved;
}

/** Returns the count a robot can withdraw from a structure. */
function withdrawableCount(structure: Structure, item: ItemKind): number {
  if (structure.plan || structure.kind === "workbench") {
    return itemCount(structure.input, item);
  }
  const source = isStorageKind(structure.kind)
    ? structure.input
    : structure.output;
  return itemCount(source, item);
}

/** Removes up to a count from the correct buffer. */
function withdrawFromStructure(
  structure: Structure,
  item: ItemKind,
  count: number
): number {
  const source =
    structure.plan ||
    structure.kind === "workbench" ||
    isStorageKind(structure.kind)
      ? structure.input
      : structure.output;
  const available = itemCount(source, item);
  const moved = Math.min(available, Math.max(0, count));
  removeItem(source, item, moved);
  return moved;
}

/** Invalidates cached paths after the blocking map changes. */
function blockPathCache(world: World): void {
  world.pathVersion += 1;
  world.paths.clear();
}

/** Looks up the structure on one tile. */
function structureAt(
  world: World,
  x: number,
  y: number
): Structure | null {
  return world.structureAt.get(tileKey(world, x, y)) ?? null;
}

/** Tests terrain and structure blocking at a world position. */
function blockedAt(world: World, x: number, y: number): boolean {
  const tile = hexTileAt(x, y);
  if (world.terrain.isBlocked(tile.x, tile.y)) {
    return true;
  }
  return world.structureAt.has(tileKey(world, tile.x, tile.y));
}

/** Finds the nearest free tile around a target. */
function nearestFreeTile(
  world: World,
  x: number,
  y: number,
  maxRadius = 8,
  claimed?: ReadonlySet<number>
): { x: number; y: number } {
  return world.terrain.nearestFree(x, y, maxRadius, (tx, ty) => {
    if (claimed?.has(tileKey(world, tx, ty))) {
      return true;
    }
    const center = hexCenter(tx, ty);
    return blockedAt(world, center.x, center.y);
  });
}

/** The tiles that make up a target: a whole vein or structure, or one tile. */
function targetTiles(
  world: World,
  x: number,
  y: number
): ReadonlyArray<{ x: number; y: number }> {
  const ore = world.oreAt.get(tileKey(world, x, y));
  if (ore !== undefined) {
    return ore.tiles;
  }
  const structure = structureAt(world, x, y);
  if (structure !== null) {
    return structure.tiles;
  }
  return [{ x, y }];
}

/** True when two tiles share an edge. */
function isAdjacentToTiles(
  tile: { x: number; y: number },
  tiles: ReadonlyArray<{ x: number; y: number }>
): boolean {
  for (const entry of tiles) {
    for (const neighbor of hexNeighbors(entry.x, entry.y)) {
      if (neighbor.x === tile.x && neighbor.y === tile.y) {
        return true;
      }
    }
  }
  return false;
}

/** True when two tiles share an edge. */
function isAdjacentTile(
  a: { x: number; y: number },
  b: { x: number; y: number }
): boolean {
  return hexNeighbors(a.x, a.y).some(
    (neighbor) => neighbor.x === b.x && neighbor.y === b.y
  );
}

/** True for actions that lock one target structure or ore tile. */
function actionNeedsTile(action: number): boolean {
  return (
    action === ACTION_MINE ||
    action === ACTION_PUT ||
    action === ACTION_TAKE ||
    action === ACTION_CONSTRUCT ||
    action === ACTION_WORKBENCH
  );
}

/**
 * True when the robot centre is within exactly one square step of the nearest
 * covered tile centre. This is the interaction range; adjacency alone would
 * also allow the far edge of a neighbouring square.
 */
function withinInteractionRange(
  world: World,
  id: number,
  tiles: ReadonlyArray<{ x: number; y: number }>
): boolean {
  const robots = world.robots;
  let best = Number.POSITIVE_INFINITY;
  for (const tile of tiles) {
    const center = hexCenter(tile.x, tile.y);
    const dx = robots.x[id] - center.x;
    const dy = robots.y[id] - center.y;
    const distance = dx * dx + dy * dy;
    if (distance < best) {
      best = distance;
    }
  }
  return best <= INTERACT_RANGE_SQ;
}

/**
 * Picks the free structure or ore tile a robot will interact with. Mining uses
 * the exact target ore tile; storage and construct actions use the nearest
 * covered tile adjacent to the robot that is not already busy.
 */
function interactionTile(
  world: World,
  id: number,
  action: number,
  targetX: number,
  targetY: number
): { x: number; y: number } | null {
  if (action === ACTION_MINE) {
    const owner = tileBusyRobot(world, targetX, targetY);
    return owner !== null && owner !== id
      ? null
      : { x: targetX, y: targetY };
  }
  if (
    action !== ACTION_PUT &&
    action !== ACTION_TAKE &&
    action !== ACTION_CONSTRUCT &&
    action !== ACTION_WORKBENCH
  ) {
    return null;
  }

  const robots = world.robots;
  const robotTile = hexTileAt(robots.x[id], robots.y[id]);
  let best: { x: number; y: number } | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const tile of targetTiles(world, targetX, targetY)) {
    if (!isAdjacentTile(robotTile, tile)) {
      continue;
    }
    if (!withinInteractionRange(world, id, [tile])) {
      continue;
    }
    const owner = tileBusyRobot(world, tile.x, tile.y);
    if (owner !== null && owner !== id) {
      continue;
    }
    const center = hexCenter(tile.x, tile.y);
    const dx = robots.x[id] - center.x;
    const dy = robots.y[id] - center.y;
    const distance = dx * dx + dy * dy;
    if (
      distance < bestDistance ||
      (distance === bestDistance &&
        (tile.y < (best?.y ?? Infinity) ||
          (tile.y === best?.y && tile.x < (best?.x ?? Infinity))))
    ) {
      best = tile;
      bestDistance = distance;
    }
  }
  return best;
}

/**
 * True when another robot is in the square or is already walking to it. A
 * square
 * used to reach a structure belongs to exactly one robot at a time.
 */
function occupiedByOther(
  world: World,
  id: number,
  tile: { x: number; y: number }
): boolean {
  const robots = world.robots;
  for (let other = 0; other < robots.count; other += 1) {
    if (other === id) {
      continue;
    }
    const otherTile = hexTileAt(robots.x[other], robots.y[other]);
    if (otherTile.x === tile.x && otherTile.y === tile.y) {
      return true;
    }
    if (
      robots.destActive[other] === 1 &&
      robots.goalX[other] === tile.x &&
      robots.goalY[other] === tile.y
    ) {
      return true;
    }
  }
  return false;
}

/** Robot currently busy on one tile, or null when the square is free. */
function tileBusyRobot(
  world: World,
  x: number,
  y: number
): number | null {
  const key = tileKey(world, x, y);
  const robots = world.robots;
  for (let id = 0; id < robots.count; id += 1) {
    if (robots.busy[id] === 1 && robots.busyTile[id] === key) {
      return id;
    }
  }
  return null;
}

/** True when another robot is interacting with the given tile. */
export function isTileBusy(
  world: World,
  x: number,
  y: number,
  exceptId = -1
): boolean {
  const owner = tileBusyRobot(world, x, y);
  return owner !== null && owner !== exceptId;
}

/**
 * Finds the free square nearest to the robot that touches the target and is not
 * claimed by another robot. Returns null when every adjacent square is blocked
 * or taken, which is what limits a single-tile structure to eight users.
 */
function nearestFreeSlot(
  world: World,
  id: number,
  tiles: ReadonlyArray<{ x: number; y: number }>,
  claimed?: ReadonlySet<number>
): { x: number; y: number } | null {
  const inside = new Set(tiles.map((tile) => tileKey(world, tile.x, tile.y)));
  const seen = new Set<number>();
  let best: { x: number; y: number } | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;

  for (const tile of tiles) {
    for (const neighbor of hexNeighbors(tile.x, tile.y)) {
      const key = tileKey(world, neighbor.x, neighbor.y);
      if (inside.has(key) || seen.has(key) || claimed?.has(key)) {
        continue;
      }
      seen.add(key);
      const center = hexCenter(neighbor.x, neighbor.y);
      if (blockedAt(world, center.x, center.y)) {
        continue;
      }
      if (occupiedByOther(world, id, neighbor)) {
        continue;
      }
      const dx = world.robots.x[id] - center.x;
      const dy = world.robots.y[id] - center.y;
      const distance = dx * dx + dy * dy;
      if (
        distance < bestDistance ||
        (distance === bestDistance &&
          (neighbor.y < (best?.y ?? Infinity) ||
            (neighbor.y === best?.y &&
              neighbor.x < (best?.x ?? Infinity))))
      ) {
        best = neighbor;
        bestDistance = distance;
      }
    }
  }
  return best;
}

/** Finds a free square adjacent to a target for an action that needs one. */
function approachSlot(
  world: World,
  id: number,
  x: number,
  y: number,
  claimed?: ReadonlySet<number>
): { x: number; y: number } | null {
  return nearestFreeSlot(world, id, targetTiles(world, x, y), claimed);
}

/**
 * Resolves a move point. Structures and veins are approached from a free
 * adjacent square; other blocked points fall back to the nearest free tile. An
 * open point is kept exactly, so robots can stop anywhere.
 */
function resolveMoveDestination(
  world: World,
  id: number,
  x: number,
  y: number,
  claimed?: ReadonlySet<number>
): { x: number; y: number } {
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    return { x: world.robots.x[id], y: world.robots.y[id] };
  }
  const tile = hexTileAt(x, y);
  const ore = world.oreAt.get(tileKey(world, tile.x, tile.y));
  const structure = structureAt(world, tile.x, tile.y);
  const tiles = ore?.tiles ?? structure?.tiles;
  if (tiles !== undefined) {
    const slot = nearestFreeSlot(world, id, tiles, claimed);
    if (slot !== null) {
      return hexCenter(slot.x, slot.y);
    }
  }
  if (!blockedAt(world, x, y)) {
    return { x, y };
  }
  const free = nearestFreeTile(world, tile.x, tile.y, 12, claimed);
  return hexCenter(free.x, free.y);
}

/** Sets an exact destination and queues a route to its containing square. */
function setDestinationPoint(
  world: World,
  id: number,
  x: number,
  y: number,
  claimed?: Set<number>
): void {
  const tile = hexTileAt(x, y);
  claimed?.add(tileKey(world, tile.x, tile.y));
  world.robots.version[id] += 1;
  world.robots.setDestination(id, x, y, tile.x, tile.y);
  requestPath(world, id, tile.x, tile.y);
}

/** Sets a destination at the centre of one square. */
function setDestinationTile(
  world: World,
  id: number,
  x: number,
  y: number,
  claimed?: Set<number>
): void {
  const center = hexCenter(x, y);
  claimed?.add(tileKey(world, x, y));
  world.robots.version[id] += 1;
  world.robots.setDestination(id, center.x, center.y, x, y);
  requestPath(world, id, x, y);
}

/**
 * True when the robot stands in an entirely free square adjacent to the target.
 * This is the only interaction range: a single-tile structure has eight such
 * squares, so at most eight robots can use it at once.
 */
export function inRangeAt(
  world: World,
  id: number,
  x: number,
  y: number
): boolean {
  if (x < 0 || y < 0 || x >= world.terrain.width || y >= world.terrain.height) {
    return false;
  }
  const robots = world.robots;
  const robotTile = hexTileAt(robots.x[id], robots.y[id]);
  if (blockedAt(world, robots.x[id], robots.y[id])) {
    return false;
  }
  if (occupiedByOther(world, id, robotTile)) {
    return false;
  }
  const tiles = targetTiles(world, x, y);
  return (
    isAdjacentToTiles(robotTile, tiles) &&
    withinInteractionRange(world, id, tiles)
  );
}

/** Returns a placement failure code or null. */
function buildPlacementProblem(
  world: World,
  kind: BuildKind,
  x: number,
  y: number,
  recipe?: RecipeId
): number | null {
  if (
    x < 0 ||
    y < 0 ||
    x >= world.terrain.width ||
    y >= world.terrain.height
  ) {
    return REASON_INVALID_TILE;
  }
  const terrainKind = world.terrain.get(x, y);
  if (terrainKind === ROCK) {
    return REASON_INVALID_TILE;
  }
  if (resourceKindAt(world.terrain, x, y) !== null) {
    return REASON_INVALID_TILE;
  }
  if (world.structureAt.has(tileKey(world, x, y))) {
    return REASON_INVALID_TILE;
  }
  for (let id = 0; id < world.robots.count; id += 1) {
    const tile = hexTileAt(world.robots.x[id], world.robots.y[id]);
    if (tile.x === x && tile.y === y) {
      return REASON_INVALID_TILE;
    }
  }
  if (kind === "robot") {
    return world.robots.count >= MAX_ROBOTS ? REASON_INVALID_TILE : null;
  }
  if (kind === "assembler") {
    const chosen = recipe ?? "iron_gear";
    const itemRecipe = RECIPES_BY_ID[chosen];
    if (itemRecipe === undefined || itemRecipe.station !== "assembler") {
      return REASON_INVALID_TILE;
    }
  }
  return null;
}

/** Turns a placement failure code into a player notice. */
function placementProblemText(reason: number): string {
  if (reason === REASON_INVALID_TILE) {
    return "Cannot place there";
  }
  return "Cannot place";
}

/** Reads the shared remaining amount of the ore vein on a tile. */
export function resourceAmount(world: World, x: number, y: number): number {
  if (x < 0 || y < 0 || x >= world.terrain.width || y >= world.terrain.height) {
    return 0;
  }
  return world.oreAt.get(y * world.terrain.width + x)?.amount ?? 0;
}

/** Writes one ore vein's shared amount, removing it forever at zero. */
function setResourceAmount(
  world: World,
  x: number,
  y: number,
  amount: number
): void {
  if (x < 0 || y < 0 || x >= world.terrain.width || y >= world.terrain.height) {
    return;
  }
  const ore = world.oreAt.get(y * world.terrain.width + x);
  if (ore === undefined) {
    return;
  }
  ore.amount = Math.max(0, Math.min(ore.max, amount));
  if (ore.amount === 0) {
    removeOreVein(world, ore);
  }
}

/** Removes a depleted ore structure and makes its tiles walkable forever. */
function removeOreVein(world: World, ore: OreVein): void {
  const index = world.ores.indexOf(ore);
  if (index >= 0) {
    world.ores.splice(index, 1);
  }
  for (const tile of ore.tiles) {
    world.oreAt.delete(tile.y * world.terrain.width + tile.x);
    world.terrain.set(tile.x, tile.y, GRASS);
  }
  world.terrainVersion += 1;
  world.pathVersion += 1;
}

/** Packs a tile coordinate into one integer key. */
function tileKey(world: World, x: number, y: number): number {
  return y * world.terrain.width + x;
}

/** Bounds-checks a robot id. */
function isRobot(robots: Robots, id: number): boolean {
  return Number.isInteger(id) && id >= 0 && id < robots.count;
}

/** Checks a cost against one robot's cargo. */
function canAffordRobotCargo(
  robots: Robots,
  id: number,
  cost: Readonly<Partial<Record<ItemKind, number>>>
): boolean {
  for (const item of ITEM_KINDS) {
    if (robots.carried(id, item) < (cost[item] ?? 0)) {
      return false;
    }
  }
  return true;
}

/** Deducts a cost from one robot's cargo. */
function payRobotCargo(
  robots: Robots,
  id: number,
  cost: Readonly<Partial<Record<ItemKind, number>>>
): void {
  for (const item of ITEM_KINDS) {
    robots.removeCargo(id, item, cost[item] ?? 0);
  }
}

/** Publishes a short player-facing notice. */
export function setNotice(world: World, message: string): void {
  world.notice = message;
  world.noticeTick = world.tick;
}

/** Convenience for tests and the inspector: remaining path length. */
export function remainingPath(robots: Robots, id: number): number {
  return Math.max(0, Math.min(MAX_PATH, robots.pathLength[id]) - robots.pathIndex[id]);
}

/** Returns a structure's build cost. */
export function structureCost(kind: StructureKind): Readonly<
  Partial<Record<ItemKind, number>>
> {
  return STRUCTURE_DEFS_BY_KIND[kind].cost;
}

/** Returns a structure definition. */
export function structureDefinition(kind: StructureKind) {
  return STRUCTURE_DEFS_BY_KIND[kind];
}

/** Lists every buildable structure kind. */
export function structureList(): readonly StructureKind[] {
  return STRUCTURE_DEFS.map((definition) => definition.kind);
}

/** Returns the base carrying capacity of a robot with no modules. */
export function robotCapacity(): number {
  return ROBOT_CAPACITY;
}
