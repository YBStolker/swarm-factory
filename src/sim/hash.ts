import { ITEM_COUNT, ITEM_KINDS } from "../content";
import type { World } from "./world";

/**
 * FNV-1a over the quantised simulation state. Positions are rounded to 1/100000
 * of a tile, far below anything a script can act on but enough to catch drift.
 */
export function hashWorld(world: World): number {
  let h = 0x811c9dc5;

  const mix = (value: number): void => {
    h ^= value >>> 0;
    h = Math.imul(h, 0x01000193);
  };
  const mixText = (value: string): void => {
    for (let i = 0; i < value.length; i += 1) {
      mix(value.charCodeAt(i));
    }
  };

  mix(world.seed);
  mix(world.tick);
  mix(world.rngState);
  mix(world.robots.count);

  const robots = world.robots;
  for (let id = 0; id < robots.count; id += 1) {
    mix(Math.round(robots.x[id] * 100000));
    mix(Math.round(robots.y[id] * 100000));
    mix(robots.state[id]);
    mix(robots.working[id]);
    mix(robots.pinned[id]);
    mix(robots.wander[id]);
    mix(robots.goalX[id]);
    mix(robots.goalY[id]);
    mix(robots.pathIndex[id]);
    mix(robots.pathLength[id]);
    mix(robots.waitTicks[id]);
    mix(robots.version[id]);
    mix(robots.action[id]);
    mix(robots.actionPhase[id]);
    mix(Math.round(robots.actionProgress[id] * 100000));
    mix(robots.actionTargetX[id]);
    mix(robots.actionTargetY[id]);
    mix(robots.actionReason[id]);
    mix(robots.actionStartTick[id]);
    mix(robots.actionCount[id]);
    mix(Math.round(robots.softX[id] * 100000));
    mix(Math.round(robots.softY[id] * 100000));
    mix(robots.holding[id]);
    mix(robots.inventoryBonus[id]);
    mix(world.script.programIdOf(id));
    mix(world.script.randomStateOf(id));
    mix(world.script.memorySizeOf(id));
    for (let item = 0; item < ITEM_COUNT; item += 1) {
      mix(robots.cargo[id * ITEM_COUNT + item]);
    }
  }

  for (const amount of world.resources) {
    if (amount > 0) {
      mix(amount);
    }
  }

  for (const structure of world.structures) {
    mix(structure.id);
    mixText(structure.kind);
    mix(structure.x);
    mix(structure.y);
    mix(structure.rotation);
    mix(structure.plan ? 1 : 0);
    mix(structure.fuel);
    mix(Math.round(structure.progress * 100000));
    mixText(structure.recipe ?? "");
    for (const count of structure.input) {
      mix(count);
    }
    for (const count of structure.output) {
      mix(count);
    }
    for (const tile of structure.tiles) {
      mix(tile.x);
      mix(tile.y);
    }
  }

  // Keep item order stable in the hash even if a future content file is reordered.
  for (const item of ITEM_KINDS) {
    mixText(item);
  }

  return h >>> 0;
}
