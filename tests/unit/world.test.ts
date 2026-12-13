import { describe, expect, it } from "vitest";
import { hashWorld } from "../../src/sim/hash";
import { STATE_MOVING, STATE_WORKING } from "../../src/sim/protocol";
import { ROCK, oreNodeSize } from "../../src/sim/terrain";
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

  it("spawns the three starting robots on free squares", () => {
    const world = createWorld(7);
    expect(world.robots.count).toBe(3);
    for (let id = 0; id < world.robots.count; id += 1) {
      expect(world.terrain.isBlockedAt(world.robots.x[id], world.robots.y[id])).toBe(
        false
      );
    }
  });

  it("starts with an empty nine-tile hub", () => {
    const world = createWorld(7);
    const hub = world.structures.find((structure) => structure.kind === "hub");
    expect(hub).toBeDefined();
    expect(hub?.tiles).toHaveLength(9);
    const hubKeys = new Set(
      hub?.tiles.map((tile) => tile.y * world.terrain.width + tile.x)
    );
    expect(hubKeys.size).toBe(9);
    for (const tile of hub?.tiles ?? []) {
      expect(
        world.structureAt.get(tile.y * world.terrain.width + tile.x)?.id
      ).toBe(hub?.id);
    }
    expect(hub?.input).toEqual([]);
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

  it("scales ore node size from one tile to seven at the map edge", () => {
    expect(oreNodeSize(0)).toBe(1);
    expect(oreNodeSize(14)).toBe(1);
    expect(oreNodeSize(22)).toBe(1);
    expect(oreNodeSize(23)).toBe(2);
    expect(oreNodeSize(29)).toBe(2);
    expect(oreNodeSize(30)).toBe(3);
    expect(oreNodeSize(36)).toBe(3);
    expect(oreNodeSize(37)).toBe(4);
    expect(oreNodeSize(43)).toBe(4);
    expect(oreNodeSize(44)).toBe(5);
    expect(oreNodeSize(50)).toBe(5);
    expect(oreNodeSize(51)).toBe(6);
    expect(oreNodeSize(57)).toBe(6);
    expect(oreNodeSize(58)).toBe(7);
    expect(oreNodeSize(64)).toBe(7);
    expect(oreNodeSize(90)).toBe(7);
  });

  it("places small ore nodes near the hub and seven-tile nodes at the edge", () => {
    const world = createWorld(1234, 1);
    const hubX = Math.floor(world.terrain.width / 2);
    const hubY = Math.floor(world.terrain.height / 2);
    const sizes = new Set<number>();
    let nearestDistance = Number.POSITIVE_INFINITY;
    let nearestSize = 0;
    let farthestDistance = 0;
    let farthestSize = 0;
    let totalTiles = 0;

    for (const ore of world.ores) {
      sizes.add(ore.tiles.length);
      totalTiles += ore.tiles.length;
      let sumDistance = 0;
      for (const tile of ore.tiles) {
        const dx = tile.x - hubX;
        const dy = tile.y - hubY;
        sumDistance += Math.sqrt(dx * dx + dy * dy);
      }
      const centerDistance = sumDistance / ore.tiles.length;
      if (centerDistance < nearestDistance) {
        nearestDistance = centerDistance;
        nearestSize = ore.tiles.length;
      }
      if (centerDistance > farthestDistance) {
        farthestDistance = centerDistance;
        farthestSize = ore.tiles.length;
      }
    }

    expect(nearestSize).toBe(1);
    expect(farthestSize).toBe(7);
    expect([...sizes].sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(totalTiles).toBeLessThan(300);
    expect(world.ores.length).toBeGreaterThan(40);

    const opening = world.oreAt.get(62 * world.terrain.width + 79);
    expect(opening?.kind).toBe("iron_vein");
    expect(opening?.tiles).toHaveLength(1);
  });

  it("generates stone veins alongside the other resources", () => {
    const world = createWorld(1234, 1);
    expect(new Set(world.ores.map((ore) => ore.kind))).toEqual(
      new Set(["iron_vein", "copper_vein", "coal_vein", "stone_vein"])
    );
  });

  it("generates no rock obstacles", () => {
    const world = createWorld(7);
    for (let y = 0; y < world.terrain.height; y += 1) {
      for (let x = 0; x < world.terrain.width; x += 1) {
        expect(world.terrain.get(x, y)).not.toBe(ROCK);
      }
    }
  });

  it("keeps robots inside the map", () => {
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
