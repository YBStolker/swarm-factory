import { describe, expect, it } from "vitest";
import {
  ITEM_KINDS,
  STRUCTURE_DEFS_BY_KIND,
  addItem,
  inventoryCount,
  itemCount,
  removeItem,
  type Inventory,
  type ItemKind,
  type StructureKind,
} from "../../src/content";
import { ROCK, type Terrain } from "../../src/sim/terrain";
import {
  INTERACT_RANGE,
  hexCenter,
  hexNeighbors,
  hexTileAt,
} from "../../src/sim/hex";
import {
  applyOrders,
  checkIntent,
  createWorld,
  inRangeAt,
  queueOrder,
  resourceAmount,
  resourceKindAt,
  step,
  type World,
} from "../../src/sim/world";
import {
  PHASE_APPROACH,
  PHASE_FAILED,
  PHASE_WORK,
  REASON_HANDS_BUSY,
  REASON_OUT_OF_RANGE,
  REASON_PLAN_INCOMPLETE,
} from "../../src/sim/protocol";

/** All robot ids, used to fund player commands from cargo. */
function allIds(world: World): number[] {
  return Array.from({ length: world.robots.count }, (_value, index) => index);
}

/** Sums one item across every robot's cargo. */
function totalCargo(world: World, item: ItemKind): number {
  let total = 0;
  for (let id = 0; id < world.robots.count; id += 1) {
    total += world.robots.carried(id, item);
  }
  return total;
}

/** Sums every stack in a sparse inventory. */
function totalItems(inventory: Inventory): number {
  return inventoryCount(inventory);
}

/** Replaces one item stack in a sparse inventory. */
function setItem(inventory: Inventory, item: ItemKind, count: number): void {
  removeItem(inventory, item, itemCount(inventory, item));
  addItem(inventory, item, count);
}

/** Empties every robot so cargo assertions start from a known state. */
function clearCargo(world: World): void {
  world.robots.clearAllCargo();
}

/** Simulates installed inventory modules for bulk-cargo tests. */
function grantInventory(world: World, spaces: number): void {
  for (let id = 0; id < world.robots.count; id += 1) {
    world.robots.addInventoryCapacity(id, spaces);
  }
}

/** Test-only hub stock; new games start with an empty hub. */
const TEST_KIT: Partial<Record<ItemKind, number>> = {
  iron_plate: 24,
  copper_plate: 12,
  iron_gear: 10,
  copper_wire: 4,
  circuit: 3,
  coal: 40,
  iron_ore: 30,
  copper_ore: 15,
  stone: 40,
};

/** Stocks the hub with test materials, then collects them into all robots. */
function claimStartingKit(world: World): void {
  const hub = world.structures.find((structure) => structure.kind === "hub");
  if (hub === undefined) {
    return;
  }
  for (const item of ITEM_KINDS) {
    addItem(hub.input, item, TEST_KIT[item] ?? 0);
  }
  grantInventory(world, 200);
  queueOrder(world, {
    kind: "collect",
    ids: allIds(world),
    x: hub.x,
    y: hub.y,
  });
  applyOrders(world);
}

/** Finds an unblocked, unoccupied tile near the requested map position. */
function freeTile(world: World, cx = 64, cy = 64): { x: number; y: number } {
  return world.terrain.nearestFree(cx, cy, 20, (x, y) => {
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
  });
}

/** Finds a free tile whose six neighbours are all free and in bounds. */
function openTile(world: World, cx = 64, cy = 64): { x: number; y: number } {
  for (let radius = 0; radius <= 20; radius += 1) {
    for (let y = cy - radius; y <= cy + radius; y += 1) {
      for (let x = cx - radius; x <= cx + radius; x += 1) {
        if (
          x < 0 ||
          y < 0 ||
          x >= world.terrain.width ||
          y >= world.terrain.height
        ) {
          continue;
        }
        if (
          world.terrain.isBlocked(x, y) ||
          world.structureAt.has(y * world.terrain.width + x)
        ) {
          continue;
        }
        const neighbors = hexNeighbors(x, y);
        if (
          neighbors.every(
            (tile) =>
              tile.x >= 0 &&
              tile.y >= 0 &&
              tile.x < world.terrain.width &&
              tile.y < world.terrain.height &&
              !world.terrain.isBlocked(tile.x, tile.y) &&
              !world.structureAt.has(tile.y * world.terrain.width + tile.x)
          )
        ) {
          return { x, y };
        }
      }
    }
  }
  throw new Error("no open tile");
}

/** Returns the first map tile containing the requested resource kind. */
function resourceTile(terrain: Terrain, kind: "iron" | "copper" | "coal") {
  for (let y = 0; y < terrain.height; y += 1) {
    for (let x = 0; x < terrain.width; x += 1) {
      if (resourceKindAt(terrain, x, y) === `${kind}_vein`) {
        return { x, y };
      }
    }
  }
  throw new Error(`no ${kind} vein`);
}

/** Finds the closest resource tile to robot 0. */
function nearestResourceTile(world: World, kind: "iron" | "copper" | "coal") {
  let closest: { x: number; y: number } | null = null;
  let closestDistanceSq = Number.POSITIVE_INFINITY;
  for (let y = 0; y < world.terrain.height; y += 1) {
    for (let x = 0; x < world.terrain.width; x += 1) {
      if (resourceKindAt(world.terrain, x, y) !== `${kind}_vein`) {
        continue;
      }
      const center = hexCenter(x, y);
      const deltaX = world.robots.x[0] - center.x;
      const deltaY = world.robots.y[0] - center.y;
      const distanceSq = deltaX * deltaX + deltaY * deltaY;
      if (distanceSq < closestDistanceSq) {
        closestDistanceSq = distanceSq;
        closest = { x, y };
      }
    }
  }
  if (closest === null) {
    throw new Error(`no ${kind} vein`);
  }
  return closest;
}

/** Places a plan, supplies its build cost, and finishes it with robot 0. */
function place(
  world: World,
  structure: Exclude<StructureKind, "hub">,
  x: number,
  y: number,
  recipe?: "iron_gear" | "copper_wire" | "circuit"
): void {
  claimStartingKit(world);
  queueOrder(world, {
    kind: "place",
    ids: allIds(world),
    structure,
    x,
    y,
    rotation: 0,
    recipe,
  });
  applyOrders(world);

  const plan = world.structureAt.get(y * world.terrain.width + x);
  if (plan?.plan !== true) {
    return;
  }
  const cost = STRUCTURE_DEFS_BY_KIND[structure].cost;
  for (const item of ITEM_KINDS) {
    const count = cost[item] ?? 0;
    if (count > 0) {
      deposit(world, x, y, item, count);
    }
  }
  const spot = hexNeighbors(x, y).find(
    (neighbor) =>
      !world.terrain.isBlocked(neighbor.x, neighbor.y) &&
      !world.structureAt.has(neighbor.y * world.terrain.width + neighbor.x)
  );
  if (spot !== undefined) {
    const center = hexCenter(spot.x, spot.y);
    world.robots.x[0] = center.x;
    world.robots.y[0] = center.y;
    world.robots.clearPath(0);
    world.robots.clearAction(0);
  }
  queueOrder(world, { kind: "construct", ids: [0], x, y });
  run(world, 100);
}

/** Places a direct player deposit from every selected robot. */
function deposit(world: World, x: number, y: number, item: ItemKind, count: number) {
  queueOrder(world, { kind: "deposit", ids: allIds(world), x, y, item, count });
  applyOrders(world);
}

/** Collects a structure's output into every selected robot. */
function collect(world: World, x: number, y: number) {
  queueOrder(world, { kind: "collect", ids: allIds(world), x, y });
  applyOrders(world);
}

/** Reads one item count from a structure's output buffer. */
function outputCount(world: World, x: number, y: number, item: ItemKind): number {
  const structure = world.structureAt.get(y * world.terrain.width + x);
  return structure === undefined ? 0 : itemCount(structure.output, item);
}

/** Advances a test world by a fixed number of simulation ticks. */
function run(world: World, ticks: number) {
  for (let tickIndex = 0; tickIndex < ticks; tickIndex += 1) {
    step(world);
  }
}

describe("economy", () => {
  it("furnace turns ore and coal into plates", () => {
    const world = createWorld(12, 4);
    const tile = freeTile(world);
    place(world, "furnace", tile.x, tile.y);
    deposit(world, tile.x, tile.y, "iron_ore", 2);
    deposit(world, tile.x, tile.y, "coal", 2);
    run(world, 45);

    expect(outputCount(world, tile.x, tile.y, "iron_plate")).toBe(1);
    const before = totalCargo(world, "iron_plate");
    collect(world, tile.x, tile.y);
    expect(totalCargo(world, "iron_plate")).toBeGreaterThan(before);
  });

  it("assembler runs the selected recipe", () => {
    const world = createWorld(13, 4);
    const tile = freeTile(world);
    place(world, "assembler", tile.x, tile.y, "iron_gear");
    deposit(world, tile.x, tile.y, "iron_plate", 2);
    run(world, 32);

    expect(outputCount(world, tile.x, tile.y, "iron_gear")).toBe(1);
  });

  it("robot crafts from storage in range and ends up holding the product", () => {
    const world = createWorld(14, 4);
    const hub = world.structures.find((structure) => structure.kind === "hub");
    expect(hub).toBeDefined();
    if (hub === undefined) {
      return;
    }
    world.robots.clearAllCargo();
    addItem(hub.input, "iron_ore", 2);
    const oreBefore = itemCount(hub.input, "iron_ore");
    world.script.deploy(
      [0],
      `export function main(ctx: RobotContext): Intent | null {
        if (ctx.carrying() === "iron_plate") { return null; }
        return ctx.doCraft("iron_plate");
      }`,
      "crafter",
      world.seed
    );
    run(world, 120);

    expect(world.robots.heldItem(0)).toBe("iron_plate");
    expect(itemCount(hub.input, "iron_ore")).toBe(oreBefore - 1);
  });

  it("robot can craft while holding one of the recipe inputs", () => {
    const world = createWorld(27, 4);
    const hub = world.structures.find((structure) => structure.kind === "hub");
    expect(hub).toBeDefined();
    if (hub === undefined) {
      return;
    }
    world.robots.clearAllCargo();
    removeItem(hub.input, "iron_ore", itemCount(hub.input, "iron_ore"));
    world.robots.addCargo(0, "iron_ore", 1);
    world.script.deploy(
      [0],
      `export function main(ctx: RobotContext): Intent | null {
        return ctx.doCraft("iron_plate");
      }`,
      "held-crafter",
      world.seed
    );
    run(world, 120);

    expect(world.robots.carried(0, "iron_ore")).toBe(0);
    expect(world.robots.heldItem(0)).toBe("iron_plate");
  });

  it("robot cannot craft while holding an unrelated item", () => {
    const world = createWorld(28, 4);
    const hub = world.structures.find((structure) => structure.kind === "hub");
    expect(hub).toBeDefined();
    if (hub === undefined) {
      return;
    }
    world.robots.clearAllCargo();
    world.robots.addCargo(0, "coal", 1);
    const oreBefore = itemCount(hub.input, "iron_ore");
    world.script.deploy(
      [0],
      `export function main(ctx: RobotContext): Intent | null {
        return ctx.doCraft("iron_plate");
      }`,
      "blocked-crafter",
      world.seed
    );
    run(world, 10);

    expect(world.robots.heldItem(0)).toBe("coal");
    expect(itemCount(hub.input, "iron_ore")).toBe(oreBefore);
    expect(world.robots.actionReason[0]).toBe(REASON_HANDS_BUSY);
  });

  it("refunds the build cost but destroys stored contents", () => {
    const world = createWorld(15, 4);
    const tile = freeTile(world);
    place(world, "chest", tile.x, tile.y);
    deposit(world, tile.x, tile.y, "coal", 5);
    const coalBefore = totalCargo(world, "coal");
    const plateBefore = totalCargo(world, "iron_plate");
    queueOrder(world, {
      kind: "deconstruct",
      ids: allIds(world),
      x: tile.x,
      y: tile.y,
    });
    applyOrders(world);

    expect(world.structures).toHaveLength(1);
    expect(world.structures[0].kind).toBe("hub");
    expect(totalCargo(world, "coal")).toBe(coalBefore);
    expect(totalCargo(world, "iron_plate")).toBe(plateBefore + 4);
    expect(world.notice).toContain("contents lost");
  });

  it("stops producing when the output buffer is full", () => {
    const world = createWorld(26, 4);
    const tile = freeTile(world);
    place(world, "furnace", tile.x, tile.y);
    deposit(world, tile.x, tile.y, "iron_ore", 20);
    deposit(world, tile.x, tile.y, "coal", 20);
    run(world, 800);

    const furnace = world.structureAt.get(
      tile.y * world.terrain.width + tile.x
    );
    expect(furnace).toBeDefined();
    expect(totalItems(furnace?.output ?? [])).toBe(
      STRUCTURE_DEFS_BY_KIND.furnace.outputCap
    );
    expect(world.structures).toHaveLength(2);
  });

  it("places only on valid tiles and refuses rock", () => {
    const world = createWorld(16, 4);
    const rock = freeTile(world);
    world.terrain.set(rock.x, rock.y, ROCK);
    const before = world.structures.length;
    place(world, "chest", rock.x, rock.y);
    expect(world.structures.length).toBe(before);
  });

  it("robot harvests only when already in range", () => {
    const world = createWorld(17, 4);
    clearCargo(world);
    const ore = nearestResourceTile(world, "iron");
    queueOrder(world, { kind: "harvest", ids: [0], x: ore.x, y: ore.y });
    run(world, 20);
    expect(world.robots.actionReason[0]).toBe(REASON_OUT_OF_RANGE);
    expect(world.robots.cargoCount(0)).toBe(0);

    const spot = hexNeighbors(ore.x, ore.y).find(
      (neighbor) =>
        !world.terrain.isBlocked(neighbor.x, neighbor.y) &&
        !world.structureAt.has(
          neighbor.y * world.terrain.width + neighbor.x
        )
    );
    expect(spot).toBeDefined();
    if (spot === undefined) {
      return;
    }
    const center = hexCenter(spot.x, spot.y);
    world.robots.x[0] = center.x;
    world.robots.y[0] = center.y;
    world.robots.clearPath(0);
    world.robots.clearAction(0);
    queueOrder(world, { kind: "harvest", ids: [0], x: ore.x, y: ore.y });
    run(world, 80);

    expect(world.robots.cargoCount(0)).toBeGreaterThan(0);
    expect(world.robots.heldItem(0)).not.toBeNull();
    expect(
      world.robots.carried(0, "iron_ore") +
        world.robots.carried(0, "copper_ore") +
        world.robots.carried(0, "coal")
    ).toBeGreaterThan(0);
  });

  it("strict mine fails out of range without walking", () => {
    const world = createWorld(20, 4);
    const ore = resourceTile(world.terrain, "iron");
    const x = world.robots.x[0];
    const y = world.robots.y[0];
    queueOrder(world, { kind: "mine", ids: [0], x: ore.x, y: ore.y });
    applyOrders(world);
    expect(world.robots.actionPhase[0]).toBe(PHASE_FAILED);
    expect(world.robots.actionReason[0]).toBe(REASON_OUT_OF_RANGE);
    expect(world.robots.x[0]).toBe(x);
    expect(world.robots.y[0]).toBe(y);
  });

  it("re-issuing the same action preserves its progress", () => {
    const world = createWorld(21, 4);
    const ore = resourceTile(world.terrain, "iron");
    const spot = hexNeighbors(ore.x, ore.y).find(
      (neighbor) =>
        !world.terrain.isBlocked(neighbor.x, neighbor.y) &&
        !world.structureAt.has(
          neighbor.y * world.terrain.width + neighbor.x
        )
    );
    expect(spot).toBeDefined();
    if (spot === undefined) {
      return;
    }
    const center = hexCenter(spot.x, spot.y);
    world.robots.x[0] = center.x;
    world.robots.y[0] = center.y;
    world.robots.clearPath(0);
    world.robots.clearAction(0);
    queueOrder(world, { kind: "harvest", ids: [0], x: ore.x, y: ore.y });
    run(world, 3);
    const progress = world.robots.actionProgress[0];
    queueOrder(world, { kind: "harvest", ids: [0], x: ore.x, y: ore.y });
    applyOrders(world);
    expect(world.robots.actionProgress[0]).toBe(progress);
  });

  it("robot puts cargo into a chest and takes it back", () => {
    const world = createWorld(18, 4);
    const free = freeTile(world);
    place(world, "chest", free.x, free.y);
    clearCargo(world);
    const neighbor = hexCenter(
      hexNeighbors(free.x, free.y)[0].x,
      hexNeighbors(free.x, free.y)[0].y
    );
    world.robots.x[0] = neighbor.x;
    world.robots.y[0] = neighbor.y;
    world.robots.addCargo(0, "coal", 5);

    queueOrder(world, { kind: "put", ids: [0], x: free.x, y: free.y });
    run(world, 20);
    const chest = world.structureAt.get(free.y * world.terrain.width + free.x);
    expect(itemCount(chest?.input ?? [], "coal")).toBe(5);
    expect(world.robots.cargoCount(0)).toBe(0);

    queueOrder(world, { kind: "take", ids: [0], x: free.x, y: free.y });
    run(world, 50);
    expect(world.robots.carried(0, "coal")).toBe(5);
  });

  it("robot approaches the seven-tile hub to put and take", () => {
    const world = createWorld(24, 4);
    const hub = world.structures.find((structure) => structure.kind === "hub");
    expect(hub).toBeDefined();
    if (hub === undefined) {
      return;
    }
    clearCargo(world);
    world.robots.addInventoryCapacity(0, 50);
    const start = world.terrain.nearestFree(hub.x + 6, hub.y, 16, (x, y) => {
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
    });
    const center = hexCenter(start.x, start.y);
    world.robots.x[0] = center.x;
    world.robots.y[0] = center.y;
    world.robots.clearPath(0);
    world.robots.clearAction(0);
    world.robots.addCargo(0, "coal", 5);

    const coalBefore = itemCount(hub.input, "coal");
    queueOrder(world, {
      kind: "put",
      ids: [0],
      x: hub.x,
      y: hub.y,
      item: "coal",
    });
    run(world, 20);
    expect(itemCount(hub.input, "coal")).toBe(coalBefore);
    expect(world.robots.actionReason[0]).toBe(REASON_OUT_OF_RANGE);

    let spot: { x: number; y: number } | null = null;
    for (const tile of hub.tiles) {
      for (const neighbor of hexNeighbors(tile.x, tile.y)) {
        if (
          world.structureAt.has(
            neighbor.y * world.terrain.width + neighbor.x
          ) ||
          world.terrain.isBlocked(neighbor.x, neighbor.y)
        ) {
          continue;
        }
        spot = neighbor;
        break;
      }
      if (spot !== null) {
        break;
      }
    }
    expect(spot).not.toBeNull();
    if (spot === null) {
      return;
    }
    const adjacent = hexCenter(spot.x, spot.y);
    world.robots.x[0] = adjacent.x;
    world.robots.y[0] = adjacent.y;
    world.robots.clearPath(0);
    world.robots.clearAction(0);
    queueOrder(world, {
      kind: "put",
      ids: [0],
      x: hub.x,
      y: hub.y,
      item: "coal",
    });
    run(world, 20);
    expect(itemCount(hub.input, "coal")).toBe(coalBefore + 5);
    expect(world.robots.carried(0, "coal")).toBe(0);

    queueOrder(world, {
      kind: "take",
      ids: [0],
      x: hub.x,
      y: hub.y,
      item: "coal",
    });
    run(world, 300);
    expect(world.robots.carried(0, "coal")).toBe(coalBefore + 5);
  });

  it("right-click put targets the clicked hub tile", () => {
    const world = createWorld(40, 1);
    const hub = world.structures.find((structure) => structure.kind === "hub");
    if (hub === undefined) {
      throw new Error("no hub");
    }
    clearCargo(world);
    world.robots.addInventoryCapacity(0, 50);
    world.robots.addCargo(0, "coal", 5);

    const target = hub.tiles.find(
      (tile) => tile.x === hub.x - 1 && tile.y === hub.y
    );
    if (target === undefined) {
      throw new Error("no west hub tile");
    }
    const start = world.terrain.nearestFree(
      hub.x + 6,
      hub.y,
      16,
      (x, y) =>
        world.terrain.isBlocked(x, y) ||
        world.structureAt.has(y * world.terrain.width + x)
    );
    const center = hexCenter(start.x, start.y);
    world.robots.x[0] = center.x;
    world.robots.y[0] = center.y;
    world.robots.clearPath(0);
    world.robots.clearAction(0);

    const targetKey = target.y * world.terrain.width + target.x;
    queueOrder(world, {
      kind: "context",
      ids: [0],
      x: target.x,
      y: target.y,
    });
    applyOrders(world);

    let usedTarget = false;
    for (let tick = 0; tick < 800; tick += 1) {
      step(world);
      if (
        world.robots.busy[0] === 1 &&
        world.robots.busyTile[0] === targetKey
      ) {
        usedTarget = true;
      }
    }
    expect(usedTarget).toBe(true);
    expect(itemCount(hub.input, "coal")).toBe(5);
  });

  it("right-click mine targets the clicked vein tile", () => {
    const world = createWorld(41, 1);
    const free = (tile: { x: number; y: number }): boolean =>
      !world.terrain.isBlocked(tile.x, tile.y) &&
      !world.structureAt.has(tile.y * world.terrain.width + tile.x);

    let setup: {
      target: { x: number; y: number };
      spot: { x: number; y: number };
    } | null = null;
    for (const ore of world.ores) {
      for (const target of ore.tiles) {
        if (!hexNeighbors(target.x, target.y).some(free)) {
          continue;
        }
        for (const other of ore.tiles) {
          if (
            (other.x === target.x && other.y === target.y) ||
            setup !== null
          ) {
            continue;
          }
          for (const spot of hexNeighbors(other.x, other.y)) {
            if (!free(spot)) {
              continue;
            }
            const dx = spot.x - target.x;
            const dy = spot.y - target.y;
            if (dx * dx + dy * dy > 2.25) {
              setup = { target, spot };
              break;
            }
          }
        }
        if (setup !== null) {
          break;
        }
      }
      if (setup !== null) {
        break;
      }
    }
    if (setup === null) {
      throw new Error("no reachable multi-tile vein target");
    }

    clearCargo(world);
    const center = hexCenter(setup.spot.x, setup.spot.y);
    world.robots.x[0] = center.x;
    world.robots.y[0] = center.y;
    world.robots.clearPath(0);
    world.robots.clearAction(0);

    const targetKey = setup.target.y * world.terrain.width + setup.target.x;
    queueOrder(world, {
      kind: "context",
      ids: [0],
      x: setup.target.x,
      y: setup.target.y,
    });
    applyOrders(world);

    let distanceAtWork = Number.POSITIVE_INFINITY;
    for (let tick = 0; tick < 800; tick += 1) {
      step(world);
      if (
        world.robots.busy[0] === 1 &&
        world.robots.busyTile[0] === targetKey
      ) {
        const dx = world.robots.x[0] - setup.target.x;
        const dy = world.robots.y[0] - setup.target.y;
        distanceAtWork = Math.sqrt(dx * dx + dy * dy);
        break;
      }
    }
    expect(distanceAtWork).toBeLessThanOrEqual(1.000001);
  });

  it("take from a clicked hub tile after moving there", () => {
    const world = createWorld(42, 1);
    const hub = world.structures.find((structure) => structure.kind === "hub");
    if (hub === undefined) {
      throw new Error("no hub");
    }
    clearCargo(world);
    world.robots.addInventoryCapacity(0, 50);
    addItem(hub.input, "coal", 5);

    const west = hub.tiles.find(
      (tile) => tile.x === hub.x - 1 && tile.y === hub.y
    );
    const east = hub.tiles.find(
      (tile) => tile.x === hub.x + 1 && tile.y === hub.y
    );
    if (west === undefined || east === undefined) {
      throw new Error("no hub side tiles");
    }
    const spot = hexNeighbors(west.x, west.y).find(
      (tile) =>
        tile.x < west.x &&
        !world.terrain.isBlocked(tile.x, tile.y) &&
        !world.structureAt.has(tile.y * world.terrain.width + tile.x)
    );
    if (spot === undefined) {
      throw new Error("no west hub slot");
    }
    const center = hexCenter(spot.x, spot.y);
    world.robots.x[0] = center.x;
    world.robots.y[0] = center.y;
    world.robots.clearPath(0);
    world.robots.clearAction(0);

    queueOrder(world, { kind: "move", ids: [0], x: east.x, y: east.y });
    applyOrders(world);
    for (
      let tick = 0;
      tick < 400 &&
      (world.robots.destActive[0] === 1 ||
        world.robots.pathLength[0] > 0 ||
        world.robots.pending[0] === 1);
      tick += 1
    ) {
      step(world);
    }

    const eastKey = east.y * world.terrain.width + east.x;
    queueOrder(world, {
      kind: "take",
      ids: [0],
      x: east.x,
      y: east.y,
      item: "coal",
    });
    applyOrders(world);
    let tookFromTarget = false;
    for (let tick = 0; tick < 300; tick += 1) {
      step(world);
      if (
        world.robots.busy[0] === 1 &&
        world.robots.busyTile[0] === eastKey
      ) {
        tookFromTarget = true;
      }
    }
    expect(tookFromTarget).toBe(true);
    expect(world.robots.carried(0, "coal")).toBe(5);
  });

  it("context order walks to ore before mining", () => {
    const world = createWorld(25, 4);
    clearCargo(world);
    const ore = nearestResourceTile(world, "iron");
    const oreCenter = hexCenter(ore.x, ore.y);
    queueOrder(world, {
      kind: "context",
      ids: [0],
      x: oreCenter.x,
      y: oreCenter.y,
    });
    applyOrders(world);
    expect(world.script.statusOf(0)).toBe("controlled");

    let ticks = 0;
    while (world.robots.cargoCount(0) === 0 && ticks < 3000) {
      step(world);
      ticks += 1;
    }
    expect(world.robots.cargoCount(0)).toBe(1);
    step(world);
    expect(world.script.statusOf(0)).toBe("stopped");
  });

  it("context order sends selected robots to unload their cargo", () => {
    const world = createWorld(26, 4);
    const hub = world.structures.find((structure) => structure.kind === "hub");
    if (hub === undefined) {
      throw new Error("no hub");
    }
    clearCargo(world);
    world.robots.addInventoryCapacity(0, 20);
    world.robots.addInventoryCapacity(1, 20);
    world.robots.addCargo(0, "coal", 5);
    world.robots.addCargo(1, "iron_plate", 1);
    const blocked = (x: number, y: number): boolean => {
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
    };
    const start = world.terrain.nearestFree(hub.x + 6, hub.y, 16, blocked);
    const center = hexCenter(start.x, start.y);
    world.robots.x[0] = center.x;
    world.robots.y[0] = center.y;
    world.robots.clearPath(0);
    world.robots.clearAction(0);
    const second = world.terrain.nearestFree(hub.x + 7, hub.y, 16, blocked);
    const secondCenter = hexCenter(second.x, second.y);
    world.robots.x[1] = secondCenter.x;
    world.robots.y[1] = secondCenter.y;
    world.robots.clearPath(1);
    world.robots.clearAction(1);

    const coalBefore = itemCount(hub.input, "coal");
    const plateBefore = itemCount(hub.input, "iron_plate");
    const hubCenter = hexCenter(hub.x, hub.y);
    queueOrder(world, {
      kind: "context",
      ids: [0, 1],
      x: hubCenter.x,
      y: hubCenter.y,
    });
    applyOrders(world);
    expect(world.script.statusOf(0)).toBe("controlled");

    let ticks = 0;
    while (
      (world.robots.cargoCount(0) > 0 || world.robots.cargoCount(1) > 0) &&
      ticks < 3000
    ) {
      step(world);
      ticks += 1;
    }
    expect(itemCount(hub.input, "coal")).toBe(coalBefore + 5);
    expect(itemCount(hub.input, "iron_plate")).toBe(plateBefore + 1);
    expect(world.robots.cargoCount(0)).toBe(0);
    expect(world.robots.cargoCount(1)).toBe(0);
    step(world);
    expect(world.script.statusOf(0)).toBe("stopped");
  });

  it("lets four robots use a single-tile structure from orthogonal free squares", () => {
    const world = createWorld(27, 8);
    const tile = openTile(world);
    place(world, "chest", tile.x, tile.y);
    const chest = world.structureAt.get(tile.y * world.terrain.width + tile.x);
    expect(chest?.kind).toBe("chest");

    const neighbors = hexNeighbors(tile.x, tile.y);
    const orthogonal = neighbors.filter(
      (entry) => entry.x === tile.x || entry.y === tile.y
    );
    expect(orthogonal).toHaveLength(4);
    for (let id = 0; id < orthogonal.length; id += 1) {
      const center = hexCenter(orthogonal[id].x, orthogonal[id].y);
      world.robots.x[id] = center.x;
      world.robots.y[id] = center.y;
      world.robots.clearPath(id);
      world.robots.clearAction(id);
      expect(inRangeAt(world, id, tile.x, tile.y)).toBe(true);
    }

    const far = world.terrain.nearestFree(
      tile.x + 4,
      tile.y,
      6,
      (x, y) =>
        world.terrain.isBlocked(x, y) ||
        world.structureAt.has(y * world.terrain.width + x) ||
        neighbors.some((entry) => entry.x === x && entry.y === y)
    );
    const farCenter = hexCenter(far.x, far.y);
    world.robots.x[1] = farCenter.x;
    world.robots.y[1] = farCenter.y;
    world.robots.clearPath(1);
    world.robots.clearAction(1);
    expect(inRangeAt(world, 1, tile.x, tile.y)).toBe(false);

    // Sharing a neighbour square means that square is not entirely free.
    const shared = hexCenter(orthogonal[0].x, orthogonal[0].y);
    world.robots.x[1] = shared.x + 0.1;
    world.robots.y[1] = shared.y;
    expect(inRangeAt(world, 1, tile.x, tile.y)).toBe(false);
    expect(inRangeAt(world, 0, tile.x, tile.y)).toBe(false);
  });

  it("limits interaction to one tile width from the target centre", () => {
    const world = createWorld(29, 1);
    const tile = openTile(world);
    place(world, "chest", tile.x, tile.y);
    const target = hexCenter(tile.x, tile.y);
    const neighbors = hexNeighbors(tile.x, tile.y);
    const orthogonal = neighbors.find(
      (entry) => entry.x === tile.x || entry.y === tile.y
    );
    const diagonal = neighbors.find(
      (entry) => entry.x !== tile.x && entry.y !== tile.y
    );
    if (orthogonal === undefined || diagonal === undefined) {
      throw new Error("missing neighbour");
    }
    const center = hexCenter(orthogonal.x, orthogonal.y);
    const dx = center.x - target.x;
    const dy = center.y - target.y;
    const length = Math.sqrt(dx * dx + dy * dy);
    expect(length).toBeCloseTo(INTERACT_RANGE, 6);
    const outX = dx / length;
    const outY = dy / length;

    const setRobot = (x: number, y: number): void => {
      world.robots.x[0] = x;
      world.robots.y[0] = y;
      world.robots.clearPath(0);
      world.robots.clearAction(0);
    };

    // At the orthogonal neighbour centre the robot is exactly one tile away.
    setRobot(center.x, center.y);
    expect(inRangeAt(world, 0, tile.x, tile.y)).toBe(true);

    // Moving toward the structure stays inside the range.
    setRobot(center.x - outX * 0.4, center.y - outY * 0.4);
    expect(inRangeAt(world, 0, tile.x, tile.y)).toBe(true);

    // Moving past one tile width exceeds the range.
    setRobot(center.x + outX * 0.1, center.y + outY * 0.1);
    expect(hexTileAt(world.robots.x[0], world.robots.y[0])).toEqual(orthogonal);
    expect(inRangeAt(world, 0, tile.x, tile.y)).toBe(false);

    // A diagonal neighbour centre is sqrt(2) tiles away, outside the range.
    const diagonalCenter = hexCenter(diagonal.x, diagonal.y);
    setRobot(diagonalCenter.x, diagonalCenter.y);
    expect(inRangeAt(world, 0, tile.x, tile.y)).toBe(false);
  });

  it("waits for a busy structure tile and uses it one robot at a time", () => {
    const world = createWorld(30, 2);
    const tile = openTile(world);
    place(world, "chest", tile.x, tile.y);
    clearCargo(world);
    grantInventory(world, 10);
    const neighbors = hexNeighbors(tile.x, tile.y).filter(
      (entry) => entry.x === tile.x || entry.y === tile.y
    );
    for (let id = 0; id < 2; id += 1) {
      const center = hexCenter(neighbors[id].x, neighbors[id].y);
      world.robots.x[id] = center.x;
      world.robots.y[id] = center.y;
      world.robots.clearPath(id);
      world.robots.clearAction(id);
      world.robots.addCargo(id, "coal", 1);
    }

    const chestCenter = hexCenter(tile.x, tile.y);
    queueOrder(world, {
      kind: "context",
      ids: [0, 1],
      x: chestCenter.x,
      y: chestCenter.y,
    });
    applyOrders(world);
    expect(world.robots.busy[0]).toBe(1);
    expect(world.robots.busy[1]).toBe(0);
    expect(world.robots.actionPhase[0]).toBe(PHASE_WORK);
    expect(world.robots.actionPhase[1]).toBe(PHASE_APPROACH);
    const check = checkIntent(world, 1, {
      kind: "put",
      x: tile.x,
      y: tile.y,
      item: "coal",
      count: 1,
    });
    expect(check.ok).toBe(false);
    expect(check.possible).toBe(false);
    expect(check.reason).toBe("target busy");

    const chestKey = tile.y * world.terrain.width + tile.x;
    let maxBusy = 0;
    for (let tick = 0; tick < 100; tick += 1) {
      step(world);
      let busy = 0;
      for (let id = 0; id < 2; id += 1) {
        if (
          world.robots.busy[id] === 1 &&
          world.robots.busyTile[id] === chestKey
        ) {
          busy += 1;
        }
      }
      maxBusy = Math.max(maxBusy, busy);
    }
    expect(maxBusy).toBe(1);
    const chest = world.structureAt.get(chestKey);
    expect(itemCount(chest?.input ?? [], "coal")).toBe(2);
    expect(world.robots.cargoCount(0)).toBe(0);
    expect(world.robots.cargoCount(1)).toBe(0);
  });

  it("check reports ok and specific failure reasons", () => {
    const world = createWorld(29, 2);
    const tile = openTile(world);
    place(world, "chest", tile.x, tile.y);
    const chest = world.structureAt.get(tile.y * world.terrain.width + tile.x);
    if (chest === undefined) {
      throw new Error("no chest");
    }
    const spot = hexNeighbors(tile.x, tile.y).find(
      (neighbor) =>
        !world.terrain.isBlocked(neighbor.x, neighbor.y) &&
        !world.structureAt.has(neighbor.y * world.terrain.width + neighbor.x)
    );
    if (spot === undefined) {
      throw new Error("no free spot beside chest");
    }
    const center = hexCenter(spot.x, spot.y);
    world.robots.x[0] = center.x;
    world.robots.y[0] = center.y;
    world.robots.clearPath(0);
    world.robots.clearAction(0);
    clearCargo(world);

    const put = (item: ItemKind) =>
      checkIntent(world, 0, {
        kind: "put",
        x: tile.x,
        y: tile.y,
        item,
        count: 1,
      });
    const take = (item: ItemKind) =>
      checkIntent(world, 0, {
        kind: "take",
        x: tile.x,
        y: tile.y,
        item,
        count: 1,
      });

    world.robots.addCargo(0, "coal", 1);
    expect(put("coal")).toEqual({
      ok: true,
      possible: true,
      reason: "Ok",
    });

    world.robots.removeCargo(0, "coal", 1);
    expect(put("coal")).toMatchObject({
      ok: false,
      possible: false,
      reason: "robot empty",
    });

    setItem(
      chest.input,
      "coal",
      STRUCTURE_DEFS_BY_KIND.chest.capacity
    );
    world.robots.addCargo(0, "coal", 1);
    expect(put("coal")).toMatchObject({
      ok: false,
      reason: "target storage full",
    });
    world.robots.removeCargo(0, "coal", 1);
    setItem(chest.input, "coal", 0);

    expect(take("coal")).toMatchObject({
      ok: false,
      reason: "target empty",
    });

    setItem(chest.input, "coal", 1);
    world.robots.addCargo(0, "iron_plate", world.robots.capacity(0));
    expect(take("coal")).toMatchObject({
      ok: false,
      reason: "robot full",
    });
  });

  it("sends four robots to a single-tile structure and rejects the fifth", () => {
    const world = createWorld(28, 5);
    const tile = openTile(world);
    place(world, "chest", tile.x, tile.y);
    const chest = world.structureAt.get(tile.y * world.terrain.width + tile.x);
    if (chest === undefined) {
      throw new Error("no chest");
    }
    clearCargo(world);
    grantInventory(world, 10);
    const parking = new Set<number>();
    for (let id = 0; id < world.robots.count; id += 1) {
      const spot = world.terrain.nearestFree(
        tile.x + 10 + id,
        tile.y + 10,
        12,
        (x, y) => {
          const key = y * world.terrain.width + x;
          return (
            parking.has(key) ||
            world.terrain.isBlocked(x, y) ||
            world.structureAt.has(key)
          );
        }
      );
      parking.add(spot.y * world.terrain.width + spot.x);
      const center = hexCenter(spot.x, spot.y);
      world.robots.x[id] = center.x;
      world.robots.y[id] = center.y;
      world.robots.clearPath(id);
      world.robots.clearAction(id);
      world.robots.addCargo(id, "coal", 1);
    }

    const chestCenter = hexCenter(tile.x, tile.y);
    queueOrder(world, {
      kind: "context",
      ids: allIds(world),
      x: chestCenter.x,
      y: chestCenter.y,
    });
    applyOrders(world);
    expect(world.robots.actionPhase[4]).toBe(PHASE_FAILED);
    expect(world.robots.actionReason[4]).toBe(REASON_OUT_OF_RANGE);

    const chestKey = tile.y * world.terrain.width + tile.x;
    let maxBusy = 0;
    for (let tick = 0; tick < 2000; tick += 1) {
      step(world);
      let busy = 0;
      for (let id = 0; id < 4; id += 1) {
        if (
          world.robots.busy[id] === 1 &&
          world.robots.busyTile[id] === chestKey
        ) {
          busy += 1;
        }
      }
      maxBusy = Math.max(maxBusy, busy);
    }
    expect(maxBusy).toBe(1);
    expect(itemCount(chest.input, "coal")).toBeGreaterThanOrEqual(2);
    expect(world.robots.carried(4, "coal")).toBe(1);
  });

  it("groups ore into one-to-seven-tile structures", () => {
    const world = createWorld(31, 1);
    expect(world.ores.length).toBeGreaterThan(0);
    const ids = new Set<number>();
    for (const ore of world.ores) {
      expect(ore.tiles.length).toBeGreaterThanOrEqual(1);
      expect(ore.tiles.length).toBeLessThanOrEqual(7);
      expect(ore.amount).toBe(ore.max);
      expect(ore.max).toBe(ore.tiles.length * 200);
      expect(ids.has(ore.id)).toBe(false);
      ids.add(ore.id);
      for (const tile of ore.tiles) {
        expect(world.oreAt.get(tile.y * world.terrain.width + tile.x)).toBe(
          ore
        );
        expect(world.terrain.isBlocked(tile.x, tile.y)).toBe(true);
      }
    }
  });

  it("removes depleted ore forever and makes its tiles walkable", () => {
    const world = createWorld(32, 1);
    const ore = world.ores[0];
    const tile = ore.tiles[0];
    ore.amount = 1;
    const neighbor = hexNeighbors(tile.x, tile.y).find(
      (entry) =>
        !world.terrain.isBlocked(entry.x, entry.y) &&
        !world.structureAt.has(entry.y * world.terrain.width + entry.x)
    );
    if (neighbor === undefined) {
      throw new Error("no free tile beside ore");
    }
    const center = hexCenter(neighbor.x, neighbor.y);
    world.robots.x[0] = center.x;
    world.robots.y[0] = center.y;
    world.robots.clearPath(0);
    world.robots.clearAction(0);

    const terrainVersion = world.terrainVersion;
    queueOrder(world, {
      kind: "mine",
      ids: [0],
      x: tile.x,
      y: tile.y,
    });
    run(world, 80);

    expect(world.ores.includes(ore)).toBe(false);
    expect(world.terrainVersion).toBeGreaterThan(terrainVersion);
    expect(world.oreAt.has(tile.y * world.terrain.width + tile.x)).toBe(false);
    expect(world.terrain.isBlocked(tile.x, tile.y)).toBe(false);
    expect(resourceAmount(world, tile.x, tile.y)).toBe(0);
  });

  it("does not regenerate ore", () => {
    const world = createWorld(33, 1);
    const ore = world.ores[0];
    ore.amount = 1;

    run(world, 500);
    expect(ore.amount).toBe(1);
  });

  it("plans reserve the tile and accept only the exact build cost", () => {
    const world = createWorld(29, 4);
    const tile = freeTile(world);
    queueOrder(world, {
      kind: "place",
      ids: allIds(world),
      structure: "chest",
      x: tile.x,
      y: tile.y,
      rotation: 0,
    });
    applyOrders(world);

    const plan = world.structureAt.get(tile.y * world.terrain.width + tile.x);
    expect(plan?.kind).toBe("chest");
    expect(plan?.plan).toBe(true);
    expect(itemCount(plan?.input ?? [], "iron_plate")).toBe(0);

    claimStartingKit(world);
    deposit(world, tile.x, tile.y, "coal", 5);
    expect(
      itemCount(
        world.structureAt.get(tile.y * world.terrain.width + tile.x)?.input ??
          [],
        "coal"
      )
    ).toBe(0);

    deposit(world, tile.x, tile.y, "iron_plate", 10);
    expect(
      itemCount(
        world.structureAt.get(tile.y * world.terrain.width + tile.x)?.input ??
          [],
        "iron_plate"
      )
    ).toBe(STRUCTURE_DEFS_BY_KIND.chest.cost.iron_plate);

    queueOrder(world, {
      kind: "place",
      ids: allIds(world),
      structure: "furnace",
      x: tile.x,
      y: tile.y,
      rotation: 0,
    });
    applyOrders(world);
    expect(world.notice).toBe("Cannot place there");

    queueOrder(world, { kind: "construct", ids: [0], x: tile.x, y: tile.y });
    run(world, 600);
    const built = world.structureAt.get(
      tile.y * world.terrain.width + tile.x
    );
    expect(built?.plan).toBe(false);
    expect(inventoryCount(built?.input ?? [])).toBe(0);
  });

  it("an incomplete plan cannot be built", () => {
    const world = createWorld(30, 4);
    const tile = freeTile(world);
    claimStartingKit(world);
    queueOrder(world, {
      kind: "place",
      ids: allIds(world),
      structure: "chest",
      x: tile.x,
      y: tile.y,
      rotation: 0,
    });
    applyOrders(world);
    deposit(world, tile.x, tile.y, "iron_plate", 2);
    queueOrder(world, { kind: "construct", ids: [0], x: tile.x, y: tile.y });
    run(world, 300);

    const plan = world.structureAt.get(tile.y * world.terrain.width + tile.x);
    expect(plan?.plan).toBe(true);
    expect(world.robots.actionReason[0]).toBe(REASON_PLAN_INCOMPLETE);

    deposit(world, tile.x, tile.y, "iron_plate", 2);
    queueOrder(world, { kind: "construct", ids: [0], x: tile.x, y: tile.y });
    run(world, 300);
    expect(
      world.structureAt.get(tile.y * world.terrain.width + tile.x)?.plan
    ).toBe(false);
  });

  it("takes delivered materials back out of a plan", () => {
    const world = createWorld(32, 1);
    const tile = freeTile(world);
    queueOrder(world, {
      kind: "place",
      ids: [0],
      structure: "chest",
      x: tile.x,
      y: tile.y,
      rotation: 0,
    });
    applyOrders(world);
    const plan = world.structureAt.get(tile.y * world.terrain.width + tile.x);
    if (plan === undefined || !plan.plan) {
      throw new Error("no plan");
    }
    addItem(plan.input, "iron_plate", 4);

    const spot = hexNeighbors(tile.x, tile.y).find(
      (entry) =>
        !world.terrain.isBlocked(entry.x, entry.y) &&
        !world.structureAt.has(entry.y * world.terrain.width + entry.x)
    );
    if (spot === undefined) {
      throw new Error("no free tile beside the plan");
    }
    const center = hexCenter(spot.x, spot.y);
    world.robots.x[0] = center.x;
    world.robots.y[0] = center.y;
    world.robots.clearPath(0);
    world.robots.clearAction(0);

    queueOrder(world, {
      kind: "take",
      ids: [0],
      x: tile.x,
      y: tile.y,
      item: "iron_plate",
    });
    applyOrders(world);
    run(world, 80);

    expect(world.robots.carried(0, "iron_plate")).toBe(1);
    expect(itemCount(plan.input, "iron_plate")).toBe(3);
  });

  it("refuses to place another structure on any hub tile", () => {
    const world = createWorld(25, 4);
    claimStartingKit(world);
    const hub = world.structures.find((structure) => structure.kind === "hub");
    expect(hub).toBeDefined();
    if (hub === undefined) {
      return;
    }
    for (const tile of hub.tiles) {
      queueOrder(world, {
        kind: "place",
        ids: allIds(world),
        structure: "chest",
        x: tile.x,
        y: tile.y,
        rotation: 0,
      });
      applyOrders(world);
      expect(world.notice).toBe("Cannot place there");
    }
    expect(world.structures).toHaveLength(1);
    expect(world.structures[0].kind).toBe("hub");
  });

  it("robot build command consumes carried materials", () => {
    const world = createWorld(19, 4);
    const tile = freeTile(world, 64, 64);
    clearCargo(world);
    world.robots.addInventoryCapacity(0, 10);
    const neighbor = hexNeighbors(tile.x, tile.y)[0];
    const center = hexCenter(neighbor.x, neighbor.y);
    world.robots.x[0] = center.x;
    world.robots.y[0] = center.y;
    world.robots.addCargo(0, "iron_plate", 4);

    queueOrder(world, {
      kind: "build",
      ids: [0],
      structure: "chest",
      x: tile.x,
      y: tile.y,
      rotation: 0,
    });
    run(world, 50);
    expect(world.structureAt.has(tile.y * world.terrain.width + tile.x)).toBe(
      true
    );
  });
});
