import { ITEM_COUNT, ITEM_KINDS, itemCount } from "../content";
import type { World } from "./world";

/**
 * FNV-1a over the quantised simulation state. Positions are rounded to 1/100000
 * of a tile, far below anything a script can act on but enough to catch drift.
 */
export function hashWorld(world: World): number {
  let hash = 0x811c9dc5;

  /** Folds one integer into the running FNV-1a hash. */
  const mixHashValue = (value: number): void => {
    hash ^= value >>> 0;
    hash = Math.imul(hash, 0x01000193);
  };
  /** Folds a string one UTF-16 code unit at a time so labels affect the hash. */
  const mixHashText = (value: string): void => {
    for (let index = 0; index < value.length; index += 1) {
      mixHashValue(value.charCodeAt(index));
    }
  };

  mixHashValue(world.seed);
  mixHashValue(world.tick);
  mixHashValue(world.rngState);
  mixHashValue(world.robots.count);

  const robots = world.robots;
  for (let id = 0; id < robots.count; id += 1) {
    mixHashValue(Math.round(robots.x[id] * 100000));
    mixHashValue(Math.round(robots.y[id] * 100000));
    mixHashValue(Math.round(robots.destX[id] * 100000));
    mixHashValue(Math.round(robots.destY[id] * 100000));
    mixHashValue(robots.destActive[id]);
    mixHashValue(robots.state[id]);
    mixHashValue(robots.working[id]);
    mixHashValue(robots.busy[id]);
    mixHashValue(robots.busyTile[id]);
    mixHashValue(robots.pinned[id]);
    mixHashValue(robots.wander[id]);
    mixHashValue(robots.goalX[id]);
    mixHashValue(robots.goalY[id]);
    mixHashValue(robots.pathIndex[id]);
    mixHashValue(robots.pathLength[id]);
    mixHashValue(robots.waitTicks[id]);
    mixHashValue(robots.version[id]);
    mixHashValue(robots.action[id]);
    mixHashValue(robots.actionPhase[id]);
    mixHashValue(Math.round(robots.actionProgress[id] * 100000));
    mixHashValue(robots.actionTargetX[id]);
    mixHashValue(robots.actionTargetY[id]);
    mixHashValue(robots.actionReason[id]);
    mixHashValue(robots.actionStartTick[id]);
    mixHashValue(robots.actionCount[id]);
    mixHashValue(Math.round(robots.softX[id] * 100000));
    mixHashValue(Math.round(robots.softY[id] * 100000));
    mixHashValue(robots.holding[id]);
    mixHashValue(robots.inventoryBonus[id]);
    mixHashValue(world.script.statusCodeOf(id));
    mixHashValue(world.script.randomStateOf(id));
    mixHashValue(world.script.memorySizeOf(id));
    for (let item = 0; item < ITEM_COUNT; item += 1) {
      mixHashValue(robots.cargo[id * ITEM_COUNT + item]);
    }
  }

  for (const ore of world.ores) {
    mixHashValue(ore.id);
    mixHashText(ore.kind);
    mixHashValue(ore.amount);
    mixHashValue(ore.max);
    mixHashValue(ore.regen);
    mixHashValue(ore.tiles.length);
    for (const tile of ore.tiles) {
      mixHashValue(tile.x);
      mixHashValue(tile.y);
    }
  }

  for (const structure of world.structures) {
    mixHashValue(structure.id);
    mixHashText(structure.kind);
    mixHashValue(structure.x);
    mixHashValue(structure.y);
    mixHashValue(structure.rotation);
    mixHashValue(structure.plan ? 1 : 0);
    mixHashValue(structure.fuel);
    mixHashValue(Math.round(structure.progress * 100000));
    mixHashText(structure.recipe ?? "");
    for (const item of ITEM_KINDS) {
      mixHashValue(itemCount(structure.input, item));
    }
    for (const item of ITEM_KINDS) {
      mixHashValue(itemCount(structure.output, item));
    }
    for (const tile of structure.tiles) {
      mixHashValue(tile.x);
      mixHashValue(tile.y);
    }
  }

  // Keep item order stable in the hash even if a future content file is reordered.
  for (const item of ITEM_KINDS) {
    mixHashText(item);
  }

  return hash >>> 0;
}
