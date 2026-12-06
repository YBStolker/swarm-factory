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

describe("robot carrying", () => {
  it("starts with one holding slot and no inventory space", () => {
    const robots = new Robots();
    const id = robots.add(1, 1);

    expect(robots.capacity(id)).toBe(1);
    expect(robots.cargoSpace(id)).toBe(1);
    expect(robots.addCargo(id, "iron_ore", 1)).toBe(1);
    expect(robots.heldItem(id)).toBe("iron_ore");
    expect(robots.cargoCount(id)).toBe(1);
    expect(robots.cargoSpace(id)).toBe(0);

    expect(robots.addCargo(id, "coal", 1)).toBe(0);
    expect(robots.heldItem(id)).toBe("iron_ore");
  });

  it("stows the held item into module inventory before holding a new one", () => {
    const robots = new Robots();
    const id = robots.add(1, 1);
    robots.addInventoryCapacity(id, 2);

    expect(robots.addCargo(id, "iron_ore", 1)).toBe(1);
    expect(robots.addCargo(id, "coal", 1)).toBe(1);
    expect(robots.heldItem(id)).toBe("coal");
    expect(robots.carried(id, "iron_ore")).toBe(1);
    expect(robots.inventoryCount(id)).toBe(1);
    expect(robots.capacity(id)).toBe(3);

    expect(robots.addCargo(id, "circuit", 3)).toBe(1);
    expect(robots.heldItem(id)).toBe("circuit");
    expect(robots.carried(id, "coal")).toBe(1);
    expect(robots.carried(id, "circuit")).toBe(1);
    expect(robots.cargoSpace(id)).toBe(0);
  });

  it("removes inventory first and the held item last", () => {
    const robots = new Robots();
    const id = robots.add(1, 1);
    robots.addInventoryCapacity(id, 4);
    robots.addCargo(id, "coal", 3);

    expect(robots.heldItem(id)).toBe("coal");
    expect(robots.inventoryCount(id)).toBe(2);
    expect(robots.removeCargo(id, "coal", 1)).toBe(1);
    expect(robots.heldItem(id)).toBe("coal");
    expect(robots.removeCargo(id, "coal", 2)).toBe(2);
    expect(robots.heldItem(id)).toBe(null);
    expect(robots.cargoCount(id)).toBe(0);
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
