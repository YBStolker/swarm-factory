import { describe, expect, it } from "vitest";
import { ITEM_INDEX } from "../../src/content";
import { hashWorld } from "../../src/sim/hash";
import { restoreWorld, saveWorld } from "../../src/sim/persistence";
import { parseSave, stringifySave, validateSave } from "../../src/save/schema";
import {
  applyOrders,
  createWorld,
  queueOrder,
  step,
  type World,
} from "../../src/sim/world";

const COUNTER = `
  let n = 0;
  export function main(ctx: RobotContext): Intent | null {
    n += 1;
    ctx.memory.n = n;
    return null;
  }
`;

const MINER = `
  export function main(ctx: RobotContext): Intent | null {
    const veins = ctx.scan("iron_vein");
    if (veins.length === 0) {
      return null;
    }
    const vein = veins[0];
    if (!ctx.isInRange(vein.id)) {
      return ctx.moveTo(vein.pos);
    }
    return ctx.mine(vein.id);
  }
`;

/** Advances a world by a number of fixed ticks. */
function run(world: World, ticks: number): void {
  for (let i = 0; i < ticks; i += 1) {
    step(world);
  }
}

describe("save and load", () => {
  it("round-trips the economy, structures, robots, and paths", () => {
    const world = createWorld(401, 4);
    const ids = [0, 1, 2, 3];
    queueOrder(world, { kind: "craft", ids, recipe: "circuit" });
    queueOrder(world, {
      kind: "place",
      ids,
      structure: "furnace",
      x: 64,
      y: 64,
      rotation: 0,
    });
    applyOrders(world);
    world.script.deploy([0, 1], COUNTER, "counter", world.seed);
    world.script.deploy([2], MINER, "miner", world.seed);
    run(world, 120);

    const save = saveWorld(world);
    const json = stringifySave(save);
    const parsed = parseSave(json);
    expect(parsed.error).toBeNull();
    expect(parsed.save).not.toBeNull();
    expect(validateSave(parsed.save)).toBe(true);

    const restored = restoreWorld(parsed.save!);
    expect(hashWorld(restored)).toBe(hashWorld(world));
    expect(totalCargo(restored, "circuit")).toBe(totalCargo(world, "circuit"));
    expect(restored.structures).toHaveLength(world.structures.length);
    expect(restored.script.states([0, 1])[0].memory).toEqual(
      world.script.states([0, 1])[0].memory
    );

    run(world, 200);
    run(restored, 200);
    expect(hashWorld(restored)).toBe(hashWorld(world));
  });

  it("restores script programs but can leave them undeployed for imports", () => {
    const world = createWorld(402, 2);
    world.script.deploy([0], COUNTER, "counter", world.seed);
    run(world, 20);
    const save = saveWorld(world);

    const restored = restoreWorld(save);
    expect(restored.script.states([0])).toHaveLength(1);

    const imported = restoreWorld(save, false);
    expect(imported.script.states([0])).toHaveLength(0);
    expect(imported.script.save().programs.length).toBe(1);
  });

  it("rejects malformed saves before restoring anything", () => {
    expect(parseSave("not json").save).toBeNull();
    expect(parseSave("{}").save).toBeNull();
    const save = saveWorld(createWorld(403, 1));
    expect(validateSave({ ...save, version: 999 })).toBe(false);
    expect(validateSave({ ...save, structures: "nope" })).toBe(false);
    expect(validateSave({ ...save, robots: "nope" })).toBe(false);
    expect(validateSave(save)).toBe(true);
  });
});

/** Sums one item across every robot's cargo. */
function totalCargo(world: World, item: keyof typeof ITEM_INDEX): number {
  let total = 0;
  for (let id = 0; id < world.robots.count; id += 1) {
    total += world.robots.carried(id, item);
  }
  return total;
}
