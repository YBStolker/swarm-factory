import { describe, expect, it } from "vitest";
import { hexCenter, hexTileAt } from "../../src/sim/hex";
import { applyOrders, createWorld, queueOrder, step } from "../../src/sim/world";

/** Places a robot at one hex centre. */
function placeAt(world: ReturnType<typeof createWorld>, id: number, col: number, row: number): void {
  const center = hexCenter(col, row);
  world.robots.x[id] = center.x;
  world.robots.y[id] = center.y;
  world.robots.clearPath(id);
  world.robots.clearAction(id);
  world.robots.wander[id] = 0;
}

describe("crowd movement", () => {
  it("spreads a group move across distinct nearby hexes", () => {
    const world = createWorld(601, 12);
    const ids = Array.from({ length: 12 }, (_value, index) => index);
    queueOrder(world, { kind: "move", ids, x: 64, y: 64 });
    applyOrders(world);

    const goals = new Set<string>();
    for (const id of ids) {
      goals.add(`${world.robots.goalX[id]},${world.robots.goalY[id]}`);
    }
    expect(goals.size).toBe(ids.length);
  });

  it("lets overlapping robots keep moving instead of stopping dead", () => {
    const world = createWorld(602, 2);
    placeAt(world, 0, 10, 10);
    placeAt(world, 1, 10, 11);
    // Put the second robot inside the first robot's personal space.
    world.robots.y[1] = world.robots.y[0] + 0.45;

    queueOrder(world, { kind: "move", ids: [0, 1], x: 16, y: 10 });
    applyOrders(world);
    const start = [
      { x: world.robots.x[0], y: world.robots.y[0] },
      { x: world.robots.x[1], y: world.robots.y[1] },
    ];

    for (let tick = 0; tick < 40; tick += 1) {
      step(world);
    }

    for (let id = 0; id < 2; id += 1) {
      const dx = world.robots.x[id] - start[id].x;
      const dy = world.robots.y[id] - start[id].y;
      expect(Math.sqrt(dx * dx + dy * dy)).toBeGreaterThan(0.5);
      expect(Number.isFinite(world.robots.softX[id])).toBe(true);
      expect(Number.isFinite(world.robots.softY[id])).toBe(true);
    }
  });

  it("keeps a 200-robot group progressing without overlap jitter", () => {
    const world = createWorld(604, 200);
    const ids = Array.from({ length: 200 }, (_value, index) => index);
    const start = ids.map((id) => ({ x: world.robots.x[id], y: world.robots.y[id] }));
    queueOrder(world, { kind: "move", ids, x: 64, y: 64 });
    applyOrders(world);

    const goals = new Set<string>();
    for (const id of ids) {
      goals.add(`${world.robots.goalX[id]},${world.robots.goalY[id]}`);
    }
    expect(goals.size).toBe(ids.length);

    for (let tick = 0; tick < 500; tick += 1) {
      step(world);
    }

    let moved = 0;
    for (const id of ids) {
      const dx = world.robots.x[id] - start[id].x;
      const dy = world.robots.y[id] - start[id].y;
      expect(Number.isFinite(world.robots.softX[id])).toBe(true);
      if (dx * dx + dy * dy > 0.25) {
        moved += 1;
      }
    }
    expect(moved).toBeGreaterThan(100);
  });

  it("keeps a dense group finite and progressing", () => {
    const world = createWorld(603, 24);
    const ids = Array.from({ length: 24 }, (_value, index) => index);
    const start = ids.map((id) => ({ x: world.robots.x[id], y: world.robots.y[id] }));
    queueOrder(world, { kind: "move", ids, x: 70, y: 70 });
    applyOrders(world);

    for (let tick = 0; tick < 300; tick += 1) {
      step(world);
    }

    let moved = 0;
    for (const id of ids) {
      const tile = hexTileAt(world.robots.x[id], world.robots.y[id]);
      expect(tile.x).toBeGreaterThanOrEqual(0);
      expect(tile.x).toBeLessThan(128);
      expect(tile.y).toBeGreaterThanOrEqual(0);
      expect(tile.y).toBeLessThan(128);
      expect(Number.isFinite(world.robots.x[id])).toBe(true);
      const dx = world.robots.x[id] - start[id].x;
      const dy = world.robots.y[id] - start[id].y;
      if (dx * dx + dy * dy > 0.25) {
        moved += 1;
      }
    }
    expect(moved).toBeGreaterThan(12);
  });
});
