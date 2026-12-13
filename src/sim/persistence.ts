import {
  ITEM_COUNT,
  ITEM_INDEX,
  ITEM_KINDS,
  type RecipeId,
} from "../content";
import type {
  SaveGame,
  OreSave,
  RobotSave,
  StructureSave,
} from "../save/schema";
import { SAVE_VERSION } from "../save/schema";
import { MAX_PATH, Robots } from "./entities";
import { COAL, COPPER, GRASS, IRON, STONE, isOreKind } from "./terrain";
import {
  createWorld,
  restoreRobotPaths,
  type OreVein,
  type Structure,
  type World,
} from "./world";

/** Captures every mutable field needed to resume the simulation exactly. */
export function saveWorld(world: World): SaveGame {
  const robots: RobotSave[] = [];
  for (let id = 0; id < world.robots.count; id += 1) {
    const extra = world.actionExtra.get(id);
    robots.push({
      id,
      x: world.robots.x[id],
      y: world.robots.y[id],
      speed: world.robots.speed[id],
      state: world.robots.state[id],
      working: world.robots.working[id],
      busy: world.robots.busy[id],
      busyTile:
        world.robots.busyTile[id] < 0
          ? null
          : world.robots.busyTile[id],
      wander: world.robots.wander[id],
      pinned: world.robots.pinned[id],
      goalX: world.robots.goalX[id],
      goalY: world.robots.goalY[id],
      destX: world.robots.destX[id],
      destY: world.robots.destY[id],
      destActive: world.robots.destActive[id],
      pathLength: world.robots.pathLength[id],
      pathIndex: world.robots.pathIndex[id],
      path: Array.from({ length: world.robots.pathLength[id] }, (_value, index) => ({
        x: world.robots.pathX[id * MAX_PATH + index],
        y: world.robots.pathY[id * MAX_PATH + index],
      })),
      waitTicks: world.robots.waitTicks[id],
      version: world.robots.version[id],
      softX: world.robots.softX[id],
      softY: world.robots.softY[id],
      holding: world.robots.heldItem(id),
      inventoryBonus: world.robots.inventoryBonus[id],
      cargo: ITEM_KINDS.map((item, index) => ({
        item,
        count: world.robots.cargo[id * ITEM_COUNT + index],
      })).filter((entry) => entry.count > 0),
      action: world.robots.action[id],
      actionPhase: world.robots.actionPhase[id],
      actionProgress: world.robots.actionProgress[id],
      actionTargetX: world.robots.actionTargetX[id],
      actionTargetY: world.robots.actionTargetY[id],
      actionReason: world.robots.actionReason[id],
      actionItem: world.robots.actionItem[id],
      actionStartTick: world.robots.actionStartTick[id],
      actionCount: world.robots.actionCount[id],
      actionExtra:
        extra === undefined
          ? null
          : {
              structure: extra.structure ?? null,
              rotation: extra.rotation ?? null,
              recipe: extra.recipe ?? null,
            },
    });
  }

  const structures: StructureSave[] = world.structures.map((structure) => ({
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
  }));

  const ores: OreSave[] = world.ores.map((ore) => ({
    id: ore.id,
    kind: ore.kind,
    amount: ore.amount,
    max: ore.max,
    tiles: ore.tiles.map((tile) => ({ x: tile.x, y: tile.y })),
  }));

  return {
    version: SAVE_VERSION,
    seed: world.seed,
    tick: world.tick,
    time: world.time,
    rngState: world.rngState,
    ores,
    structures,
    robots,
    scripts: world.script.save(),
    nextStructureId: world.nextStructureId,
    nextOreId: world.nextOreId,
    scriptAction: [...world.scriptAction].sort((a, b) => a - b),
    notice: world.notice,
    noticeTick: world.noticeTick,
  };
}

/** Rebuilds a world from a validated save, recompiling scripts with validation. */
export function restoreWorld(save: SaveGame, activeScripts = true): World {
  const world = createWorld(save.seed, 1);
  const robots = new Robots();
  robots.count = save.robots.length;
  for (let id = 0; id < save.robots.length; id += 1) {
    const entry = save.robots[id];
    robots.x[id] = entry.x;
    robots.y[id] = entry.y;
    robots.speed[id] = entry.speed;
    robots.state[id] = entry.state;
    robots.working[id] = entry.working;
    robots.busy[id] = entry.busy;
    robots.busyTile[id] = entry.busyTile ?? -1;
    robots.wander[id] = entry.wander;
    robots.pinned[id] = entry.pinned;
    robots.goalX[id] = entry.goalX;
    robots.goalY[id] = entry.goalY;
    robots.destX[id] = entry.destX;
    robots.destY[id] = entry.destY;
    robots.destActive[id] = entry.destActive;
    robots.waitTicks[id] = entry.waitTicks;
    robots.version[id] = entry.version;
    robots.softX[id] = entry.softX;
    robots.softY[id] = entry.softY;
    robots.holding[id] =
      entry.holding === null ? 0 : ITEM_INDEX[entry.holding] + 1;
    robots.inventoryBonus[id] = entry.inventoryBonus;
    robots.pending[id] = 0;
    robots.pathIndex[id] = entry.pathIndex;
    robots.pathLength[id] = entry.pathLength;
    for (let index = 0; index < entry.path.length; index += 1) {
      robots.pathX[id * MAX_PATH + index] = entry.path[index].x;
      robots.pathY[id * MAX_PATH + index] = entry.path[index].y;
    }
    robots.action[id] = entry.action;
    robots.actionPhase[id] = entry.actionPhase;
    robots.actionProgress[id] = entry.actionProgress;
    robots.actionTargetX[id] = entry.actionTargetX;
    robots.actionTargetY[id] = entry.actionTargetY;
    robots.actionReason[id] = entry.actionReason;
    robots.actionItem[id] = entry.actionItem;
    robots.actionStartTick[id] = entry.actionStartTick;
    robots.actionCount[id] = entry.actionCount;
    for (const cargo of entry.cargo) {
      robots.cargo[id * ITEM_COUNT + ITEM_INDEX[cargo.item]] = cargo.count;
    }
    if (entry.actionExtra !== null) {
      world.actionExtra.set(id, {
        structure:
          entry.actionExtra.structure === null
            ? undefined
            : entry.actionExtra.structure,
        rotation: entry.actionExtra.rotation ?? undefined,
        recipe:
          entry.actionExtra.recipe === null
            ? undefined
            : (entry.actionExtra.recipe as RecipeId),
      });
    }
  }
  world.robots = robots;
  world.tick = save.tick;
  world.time = save.time;
  world.rngState = save.rngState >>> 0;
  for (let y = 0; y < world.terrain.height; y += 1) {
    for (let x = 0; x < world.terrain.width; x += 1) {
      if (isOreKind(world.terrain.get(x, y))) {
        world.terrain.set(x, y, GRASS);
      }
    }
  }
  world.ores = [];
  world.oreAt.clear();
  for (const entry of save.ores) {
    if (entry.amount <= 0) {
      continue;
    }
    const kindCode =
      entry.kind === "iron_vein"
        ? IRON
        : entry.kind === "copper_vein"
          ? COPPER
          : entry.kind === "coal_vein"
            ? COAL
            : STONE;
    const tiles = entry.tiles.filter(
      (tile) =>
        tile.x >= 0 &&
        tile.y >= 0 &&
        tile.x < world.terrain.width &&
        tile.y < world.terrain.height
    );
    if (tiles.length === 0) {
      continue;
    }
    const ore: OreVein = {
      id: entry.id,
      kind: entry.kind,
      amount: Math.min(entry.amount, entry.max),
      max: entry.max,
      tiles,
    };
    world.ores.push(ore);
    for (const tile of tiles) {
      world.terrain.set(tile.x, tile.y, kindCode);
      world.oreAt.set(tile.y * world.terrain.width + tile.x, ore);
    }
  }
  world.nextOreId = save.nextOreId;
  world.terrainVersion += 1;
  world.structures = save.structures.map((entry) => restoreStructure(entry));
  world.structureAt.clear();
  for (const structure of world.structures) {
    for (const tile of structure.tiles) {
      world.structureAt.set(
        tile.y * world.terrain.width + tile.x,
        structure
      );
    }
  }
  world.nextStructureId = save.nextStructureId;
  world.notice = save.notice;
  world.noticeTick = save.noticeTick;
  world.scriptAction = new Set(save.scriptAction);
  world.script.restore(save.scripts, save.seed, activeScripts);
  world.orders = [];
  world.requests = [];
  world.pathVersion += 1;
  world.paths.clear();
  restoreRobotPaths(world);
  return world;
}

/** Rebuilds one structure object from its save entry. */
function restoreStructure(entry: StructureSave): Structure {
  return {
    id: entry.id,
    kind: entry.kind,
    x: entry.x,
    y: entry.y,
    rotation: entry.rotation,
    input: entry.input.map((item) => ({ ...item })),
    output: entry.output.map((item) => ({ ...item })),
    fuel: entry.fuel,
    progress: entry.progress,
    recipe: entry.recipe,
    plan: entry.plan,
    tiles: entry.tiles.map((tile) => ({ x: tile.x, y: tile.y })),
  };
}
