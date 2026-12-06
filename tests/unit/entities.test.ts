import { describe, expect, it } from "vitest";
import { MAX_PATH, Robots, SpatialHash } from "../../src/sim/entities";

describe("columnar robot store", () => {
  it("keeps path data in per-robot slices", () => {
    const robots = new Robots();
    const a = robots.add(1, 1);
    const b = robots.add(2, 2);

    robots.pathLength[a] = 2;
    robots.pathX[a * MAX_PATH] = 3.5;
    robots.pathY[a * MAX_PATH] = 4.5;

    expect(a).toBe(0);
    expect(b).toBe(1);
    expect(robots.waypointX(a)).toBe(3.5);
    expect(robots.waypointY(a)).toBe(4.5);
    expect(robots.pathLength[b]).toBe(0);
  });
});

describe("spatial hash", () => {
  it("returns neighbours sorted by distance then id", () => {
    const robots = new Robots();
    robots.add(2, 2);
    robots.add(2.4, 2);
    robots.add(2.8, 2);
    robots.add(9, 9);

    const hash = new SpatialHash(16, 16);
    hash.rebuild(robots);

    expect(hash.query(2, 2, 1.5)).toEqual([0, 1, 2]);
    expect(hash.query(9, 9, 0.5)).toEqual([3]);
    expect(hash.query(5, 5, 0.5)).toEqual([]);
  });

  it("uses tick-start positions during a tick", () => {
    const robots = new Robots();
    robots.add(1, 1);
    const hash = new SpatialHash(16, 16);
    hash.rebuild(robots);

    robots.x[0] = 10;
    robots.y[0] = 10;

    expect(hash.query(1, 1, 0.1)).toEqual([0]);
    expect(hash.query(10, 10, 0.1)).toEqual([]);
  });
});
