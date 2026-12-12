import { describe, expect, it } from "vitest";
import { hashWorld } from "../../src/sim/hash";
import { STATE_MOVING, STATE_WORKING } from "../../src/sim/protocol";
import { ITEM_INDEX, ITEM_KINDS, STARTING_KIT } from "../../src/content";
import { ROCK } from "../../src/sim/terrain";
import { hexCenter, hexNeighbors, hexTileAt } from "../../src/sim/hex";
import { createWorld, queueOrder, step } from "../../src/sim/world";

/** Runs a seeded world without orders and returns its final state hash. */
function run(seed: number, ticks: number): number {
  const world = createWorld(seed, 48);
  for (let tickIndex = 0; tickIndex < ticks; tickIndex += 1) {
    step(world);
  }
  return hashWorld(world);
}

/** Replays a fixed move-order script, optionally mirrored, for replay tests. */
function runWithOrders(seed: number, reverse: boolean): number {
  const world = createWorld(seed, 64);
  const robotIds = [0, 1, 2, 3, 4, 5, 6, 7];
  const destinations = reverse
    ? [
        { x: 20, y: 20 },
        { x: 90, y: 90 },
        { x: 20, y: 90 },
        { x: 90, y: 20 },
      ]
    : [
        { x: 90, y: 20 },
        { x: 20, y: 90 },
        { x: 90, y: 90 },
        { x: 20, y: 20 },
      ];

  for (let tick = 1; tick <= 240; tick += 1) {
    if (tick === 5 || tick === 45 || tick === 90) {
      const destination = destinations[(tick / 5) % destinations.length];
      queueOrder(world, {
        kind: "move",
        ids: tick === 90 ? robotIds.slice(0, 4) : robotIds,
        x: destination.x,
        y: destination.y,
      });
    }
    step(world);
  }

  return hashWorld(world);
}

describe("world", () => {
  it("reaches an identical state for the same seed", () => {
    expect(run(1234, 400)).toBe(run(1234, 400));
  });

  it("reaches a different state for a different seed", () => {
    expect(run(1234, 400)).not.toBe(run(9999, 400));
  });

  it("replays the same input log identically", () => {
    expect(runWithOrders(77, false)).toBe(runWithOrders(77, false));
    expect(runWithOrders(77, false)).not.toBe(runWithOrders(77, true));
  });

  it("advances time by exactly one fixed tick", () => {
    const world = createWorld(1, 8);
    step(world);
    expect(world.tick).toBe(1);
    expect(world.time).toBe(50);
  });

  it("spawns the three starting robots on free hexes", () => {
    const world = createWorld(7);
    expect(world.robots.count).toBe(3);
    for (let id = 0; id < world.robots.count; id += 1) {
      expect(world.terrain.isBlockedAt(world.robots.x[id], world.robots.y[id])).toBe(
        false
      );
    }
  });

  it("starts with a seven-tile hub holding the whole starting kit", () => {
    const world = createWorld(7);
    const hub = world.structures.find((structure) => structure.kind === "hub");
    expect(hub).toBeDefined();
    expect(hub?.tiles).toHaveLength(7);
    const hubKeys = new Set(
      hub?.tiles.map((tile) => tile.y * world.terrain.width + tile.x)
    );
    expect(hubKeys.size).toBe(7);
    for (const tile of hub?.tiles ?? []) {
      expect(
        world.structureAt.get(tile.y * world.terrain.width + tile.x)?.id
      ).toBe(hub?.id);
    }
    for (const item of ITEM_KINDS) {
      expect(hub?.input[ITEM_INDEX[item]]).toBe(
        STARTING_KIT[ITEM_INDEX[item]]
      );
    }
    expect(world.robots.cargoCount(0)).toBe(0);
    for (let id = 0; id < world.robots.count; id += 1) {
      const tile = hexTileAt(world.robots.x[id], world.robots.y[id]);
      expect(hub?.tiles.some((entry) => entry.x === tile.x && entry.y === tile.y)).toBe(
        false
      );
      const touchesHub = hexNeighbors(tile.x, tile.y).some(
        (neighbor) =>
          world.structureAt.get(
            neighbor.y * world.terrain.width + neighbor.x
          )?.kind === "hub"
      );
      expect(touchesHub).toBe(true);
    }
  });

  it("keeps robots inside the map and out of rocks", () => {
    const world = createWorld(7, 48);
    for (let i = 0; i < 1200; i += 1) {
      step(world);
    }
    for (let id = 0; id < world.robots.count; id += 1) {
      const x = world.robots.x[id];
      const y = world.robots.y[id];
      const tile = hexTileAt(x, y);
      expect(tile.x).toBeGreaterThanOrEqual(0);
      expect(tile.x).toBeLessThan(128);
      expect(tile.y).toBeGreaterThanOrEqual(0);
      expect(tile.y).toBeLessThan(128);
      expect(Number.isFinite(x)).toBe(true);
      expect(Number.isFinite(y)).toBe(true);
      expect(world.terrain.get(tile.x, tile.y)).not.toBe(ROCK);
    }
  });

  it("pins working robots in place", () => {
    const world = createWorld(3, 32);
    for (let i = 0; i < 10; i += 1) {
      step(world);
    }

    const id = 0;
    const x = world.robots.x[id];
    const y = world.robots.y[id];
    queueOrder(world, { kind: "work", ids: [id], working: true });
    for (let i = 0; i < 100; i += 1) {
      step(world);
    }

    expect(world.robots.working[id]).toBe(1);
    expect(world.robots.state[id]).toBe(STATE_WORKING);
    expect(world.robots.x[id]).toBe(x);
    expect(world.robots.y[id]).toBe(y);
  });

  it("accepts a move order and leaves wandering mode", () => {
    const world = createWorld(5, 24);
    const id = 0;
    const startX = world.robots.x[id];
    const startY = world.robots.y[id];
    const startTile = hexTileAt(startX, startY);
    const goal = world.terrain.nearestFree(
      startTile.x + 6,
      startTile.y,
      8,
      (x, y) =>
        world.terrain.isBlocked(x, y) ||
        world.structureAt.has(y * world.terrain.width + x)
    );

    const goalCenter = hexCenter(goal.x, goal.y);
    queueOrder(world, {
      kind: "move",
      ids: [id],
      x: goalCenter.x,
      y: goalCenter.y,
    });
    for (let i = 0; i < 300; i += 1) {
      step(world);
    }

    expect(world.robots.wander[id]).toBe(0);
    expect(world.robots.goalX[id]).toBe(goal.x);
    expect(world.robots.goalY[id]).toBe(goal.y);
    expect(
      Math.abs(world.robots.x[id] - startX) +
        Math.abs(world.robots.y[id] - startY)
    ).toBeGreaterThan(2);
    expect(world.robots.state[id]).not.toBe(STATE_MOVING);
  });

  it("runs 200 robots without leaving the deterministic path", () => {
    const world = createWorld(0x5eed, 200);
    queueOrder(world, {
      kind: "move",
      ids: [0, 1, 2, 3, 4, 5],
      x: 90,
      y: 90,
    });
    for (let i = 0; i < 300; i += 1) {
      step(world);
    }
    expect(world.robots.count).toBe(200);
    expect(Number.isFinite(hashWorld(world))).toBe(true);
    expect(world.paths.misses).toBeGreaterThan(0);
  });
});
