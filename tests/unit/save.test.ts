import { describe, expect, it } from "vitest";
import { addItem, type ItemKind } from "../../src/content";
import { hashWorld } from "../../src/sim/hash";
import { hexTileAt } from "../../src/sim/hex";
import { STATE_MOVING } from "../../src/sim/protocol";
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
    if (!ctx.isInRange(vein.pos)) {
      return ctx.doMoveTo(vein.pos);
    }
    return ctx.doMine(vein.id);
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
    for (const id of ids) {
      world.robots.addInventoryCapacity(id, 50);
    }
    const hub = world.structures.find((structure) => structure.kind === "hub");
    if (hub !== undefined) {
      addItem(hub.input, "iron_plate", 8);
      addItem(hub.input, "coal", 8);
      addItem(hub.input, "circuit", 2);
      queueOrder(world, { kind: "collect", ids, x: hub.x, y: hub.y });
    }
    const buildTile = world.terrain.nearestFree(
      (hub?.x ?? 64) + 5,
      hub?.y ?? 64,
      12,
      (x, y) => {
        if (
          world.terrain.isBlocked(x, y) ||
          world.structureAt.has(y * world.terrain.width + x)
        ) {
          return true;
        }
        for (let id = 0; id < world.robots.count; id += 1) {
          const tile = hexTileAt(world.robots.x[id], world.robots.y[id]);
          if (tile.x === x && tile.y === y) {
            return true;
          }
        }
        return false;
      }
    );
    queueOrder(world, {
      kind: "place",
      ids,
      structure: "furnace",
      x: buildTile.x,
      y: buildTile.y,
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
    const hubSave = save.structures.find((entry) => entry.kind === "hub");
    expect(hubSave?.tiles).toHaveLength(9);
    expect(save.structures.some((entry) => entry.plan)).toBe(true);
    expect(save.robots.some((entry) => entry.holding !== null)).toBe(true);
    expect(save.robots.every((entry) => entry.inventoryBonus === 50)).toBe(true);
    expect(restored.structures).toHaveLength(world.structures.length);
    const restoredHub = restored.structures.find(
      (entry) => entry.kind === "hub"
    );
    expect(restoredHub?.tiles).toEqual(hubSave?.tiles);
    expect(restoredHub?.input).toEqual(hubSave?.input);
    expect(hashWorld(restored)).toBe(hashWorld(world));
    expect(totalCargo(restored, "circuit")).toBe(totalCargo(world, "circuit"));
    expect(restored.script.states([0, 1])[0].memory).toEqual(
      world.script.states([0, 1])[0].memory
    );

    run(world, 200);
    run(restored, 200);
    expect(hashWorld(restored)).toBe(hashWorld(world));
  });

  it("restores scripts but stops imported runs", () => {
    const world = createWorld(402, 2);
    world.script.deploy([0], COUNTER, "counter", world.seed);
    run(world, 20);
    const save = saveWorld(world);

    const restored = restoreWorld(save);
    expect(restored.script.states([0])[0].status).toBe("running");

    const imported = restoreWorld(save, false);
    const importedState = imported.script.states([0])[0];
    expect(importedState.status).toBe("stopped");
    expect(importedState.source).toBe(COUNTER);
  });

  it("round-trips an exact continuous destination", () => {
    const world = createWorld(404, 1);
    world.robots.destX[0] = world.robots.x[0] + 0.25;
    world.robots.destY[0] = world.robots.y[0] - 0.125;
    world.robots.destActive[0] = 1;
    world.robots.state[0] = STATE_MOVING;

    const restored = restoreWorld(saveWorld(world));
    expect(restored.robots.destX[0]).toBe(world.robots.destX[0]);
    expect(restored.robots.destY[0]).toBe(world.robots.destY[0]);
    expect(restored.robots.destActive[0]).toBe(1);
    expect(hashWorld(restored)).toBe(hashWorld(world));
  });

  it("gives legacy default robot names a human name on restore", () => {
    const world = createWorld(405, 3);
    world.script.setName(0, "robot 0");
    world.script.setName(1, "robot 1");
    world.script.setName(2, "robot 2");

    const restored = restoreWorld(saveWorld(world));
    expect(restored.script.nameOf(0)).toBe("Alice");
    expect(restored.script.nameOf(1)).toBe("Adam");
    expect(restored.script.nameOf(2)).toBe("Bella");
  });

  it("round-trips busy flags", () => {
    const world = createWorld(406, 1);
    world.robots.busy[0] = 1;
    world.robots.busyTile[0] = 1234;

    const restored = restoreWorld(saveWorld(world));
    expect(restored.robots.busy[0]).toBe(1);
    expect(restored.robots.busyTile[0]).toBe(1234);
    expect(hashWorld(restored)).toBe(hashWorld(world));
  });

  it("rejects malformed saves before restoring anything", () => {
    expect(parseSave("not json").save).toBeNull();
    expect(parseSave("{}").save).toBeNull();
    const save = saveWorld(createWorld(403, 1));
    expect(validateSave({ ...save, version: 999 })).toBe(false);
    expect(validateSave({ ...save, structures: "nope" })).toBe(false);
    expect(validateSave({ ...save, robots: "nope" })).toBe(false);
    expect(
      validateSave({
        ...save,
        structures: [{ ...save.structures[0], tiles: [] }],
      })
    ).toBe(false);
    expect(
      validateSave({
        ...save,
        structures: [
          { ...save.structures[0], input: [{ item: "coal", count: 0 }] },
        ],
      })
    ).toBe(false);
    expect(
      validateSave({
        ...save,
        structures: [
          {
            ...save.structures[0],
            output: [
              { item: "coal", count: 1 },
              { item: "coal", count: 2 },
            ],
          },
        ],
      })
    ).toBe(false);
    expect(validateSave(save)).toBe(true);
  });
});

/** Sums one item across every robot's cargo. */
function totalCargo(world: World, item: ItemKind): number {
  let total = 0;
  for (let id = 0; id < world.robots.count; id += 1) {
    total += world.robots.carried(id, item);
  }
  return total;
}
