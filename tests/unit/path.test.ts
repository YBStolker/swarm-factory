import { describe, expect, it } from "vitest";
import { PathCache, findPath } from "../../src/sim/path";
import { ROCK, Terrain } from "../../src/sim/terrain";

/** Builds a small map with a wall down the middle for routing tests. */
function walledTerrain(): Terrain {
  const terrain = new Terrain(24, 24);
  for (let y = 2; y < 20; y += 1) {
    terrain.set(12, y, ROCK);
  }
  return terrain;
}

describe("pathfinding", () => {
  it("routes around a wall instead of through it", () => {
    const terrain = walledTerrain();
    const path = findPath(terrain, 3, 10, 21, 10);

    expect(path).not.toBeNull();
    if (path === null) {
      return;
    }

    expect(path.goalX).toBe(21);
    expect(path.goalY).toBe(10);
    expect(path.length).toBeGreaterThan(0);

    let px = path.startX;
    let py = path.startY;
    for (let i = 0; i < path.length; i += 1) {
      const x = path.points[i * 2];
      const y = path.points[i * 2 + 1];
      expect(terrain.isBlocked(x, y)).toBe(false);
      expect(Math.abs(x - px) <= 1 && Math.abs(y - py) <= 1).toBe(true);
      px = x;
      py = y;
    }
    expect(px).toBe(21);
    expect(py).toBe(10);
  });

  it("returns a zero-length path for the same tile", () => {
    const terrain = walledTerrain();
    const path = findPath(terrain, 4, 4, 4, 4);
    expect(path).not.toBeNull();
    expect(path?.length).toBe(0);
  });

  it("finds no path when the goal is fully walled in", () => {
    const terrain = walledTerrain();
    terrain.set(20, 4, ROCK);
    terrain.set(21, 4, ROCK);
    terrain.set(22, 4, ROCK);
    terrain.set(20, 5, ROCK);
    terrain.set(22, 5, ROCK);
    terrain.set(20, 6, ROCK);
    terrain.set(21, 6, ROCK);
    terrain.set(22, 6, ROCK);
    expect(findPath(terrain, 3, 10, 21, 5)).toBeNull();
  });

  it("reuses a cached path for the same endpoints", () => {
    const terrain = walledTerrain();
    const cache = new PathCache(8);
    const first = cache.get(terrain, 3, 10, 21, 10);
    const second = cache.get(terrain, 3, 10, 21, 10);

    expect(first).toBe(second);
    expect(cache.misses).toBe(1);
    expect(cache.hits).toBe(1);
  });

  it("evicts the oldest entry past capacity", () => {
    const terrain = walledTerrain();
    const cache = new PathCache(2);
    cache.get(terrain, 1, 1, 2, 2);
    cache.get(terrain, 2, 2, 3, 3);
    cache.get(terrain, 3, 3, 4, 4);
    cache.get(terrain, 1, 1, 2, 2);
    expect(cache.hits).toBe(0);
    expect(cache.misses).toBe(4);
  });
});
