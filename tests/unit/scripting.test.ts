import { describe, expect, it } from "vitest";
import { addItem, itemCount } from "../../src/content";
import { hashWorld } from "../../src/sim/hash";
import { ROCK } from "../../src/sim/terrain";
import { hexCenter, hexNeighbors, hexTileAt } from "../../src/sim/hex";
import { STATE_IDLE } from "../../src/sim/protocol";
import {
  applyOrders,
  createWorld,
  queueOrder,
  step,
  type World,
} from "../../src/sim/world";

const MINE_AND_DELIVER = `
  export function main(ctx: RobotContext): Intent | null {
    if (ctx.carrying() === "iron_ore") {
      return deliver(ctx);
    }
    return mineNearest(ctx);
  }
  function mineNearest(ctx: RobotContext): Intent | null {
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
  function deliver(ctx: RobotContext): Intent | null {
    const furnaces = ctx.scan("furnace");
    if (furnaces.length === 0) {
      return null;
    }
    const furnace = furnaces[0];
    if (!ctx.isInRange(furnace.pos)) {
      return ctx.doMoveTo(furnace.pos);
    }
    return ctx.doPut(furnace.id, "iron_ore", 1);
  }
`;

/** Finds the iron vein closest to the robot plus free adjacent tiles. */
function findMineSite(world: World): {
  vein: { x: number; y: number };
  robot: { x: number; y: number };
  furnace: { x: number; y: number };
} {
  const robot = { x: world.robots.x[0], y: world.robots.y[0] };
  let best: { x: number; y: number } | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (let y = 0; y < world.terrain.height; y += 1) {
    for (let x = 0; x < world.terrain.width; x += 1) {
      if (world.terrain.get(x, y) !== 1) {
        continue;
      }
      const center = hexCenter(x, y);
      const dx = center.x - robot.x;
      const dy = center.y - robot.y;
      const distance = dx * dx + dy * dy;
      if (distance < bestDistance) {
        bestDistance = distance;
        best = { x, y };
      }
    }
  }
  if (best === null) {
    throw new Error("no iron vein");
  }

  /** True when a square can host a robot and is not part of a structure. */
  const free = (tile: { x: number; y: number }): boolean =>
    !world.terrain.isBlocked(tile.x, tile.y) &&
    !world.structureAt.has(tile.y * world.terrain.width + tile.x);

  const robotTile = hexNeighbors(best.x, best.y).find(free);
  if (robotTile === undefined) {
    throw new Error("no free tile beside the vein");
  }

  let furnaceTile: { x: number; y: number } | null = null;
  for (let radius = 2; radius <= 8 && furnaceTile === null; radius += 1) {
    for (let y = best.y - radius; y <= best.y + radius && furnaceTile === null; y += 1) {
      for (let x = best.x - radius; x <= best.x + radius; x += 1) {
        const tile = { x, y };
        if (!free(tile)) {
          continue;
        }
        if (tile.x === robotTile.x && tile.y === robotTile.y) {
          continue;
        }
        if (hexNeighbors(tile.x, tile.y).some(free)) {
          furnaceTile = tile;
          break;
        }
      }
    }
  }
  if (furnaceTile === null) {
    throw new Error("no free furnace tile near the vein");
  }
  return { vein: best, robot: robotTile, furnace: furnaceTile };
}

/** Moves a robot to a tile and clears any manual action before deploying. */
function placeRobot(world: World, id: number, x: number, y: number): void {
  const center = hexCenter(x, y);
  world.robots.x[id] = center.x;
  world.robots.y[id] = center.y;
  world.robots.clearPath(id);
  world.robots.clearAction(id);
}

/** Places a plan, supplies its cost from robot 0, and finishes the furnace. */
function placeFurnace(world: World, x: number, y: number): void {
  world.robots.addInventoryCapacity(0, 50);
  world.robots.addCargo(0, "stone", 6);
  queueOrder(world, {
    kind: "place",
    ids: [0],
    structure: "furnace",
    x,
    y,
    rotation: 0,
  });
  applyOrders(world);
  queueOrder(world, {
    kind: "deposit",
    ids: [0],
    x,
    y,
    item: "stone",
    count: 6,
  });
  applyOrders(world);

  const neighbor = hexNeighbors(x, y).find(
    (entry) =>
      !world.terrain.isBlocked(entry.x, entry.y) &&
      !world.structureAt.has(entry.y * world.terrain.width + entry.x)
  );
  if (neighbor === undefined) {
    throw new Error("no free tile beside the furnace");
  }
  const center = hexCenter(neighbor.x, neighbor.y);
  world.robots.x[0] = center.x;
  world.robots.y[0] = center.y;
  world.robots.clearPath(0);
  world.robots.clearAction(0);
  queueOrder(world, { kind: "construct", ids: [0], x, y });
  for (let tick = 0; tick < 100; tick += 1) {
    step(world);
  }
}

/** Places and completes a workbench, leaving robot 0 beside it. */
function placeWorkbench(world: World, x: number, y: number): void {
  world.robots.addInventoryCapacity(0, 50);
  world.robots.addCargo(0, "stone", 4);
  world.robots.addCargo(0, "iron_plate", 6);
  queueOrder(world, {
    kind: "place",
    ids: [0],
    structure: "workbench",
    x,
    y,
    rotation: 0,
  });
  applyOrders(world);
  queueOrder(world, {
    kind: "deposit",
    ids: [0],
    x,
    y,
    item: "stone",
    count: 4,
  });
  applyOrders(world);
  queueOrder(world, {
    kind: "deposit",
    ids: [0],
    x,
    y,
    item: "iron_plate",
    count: 6,
  });
  applyOrders(world);

  const neighbor = hexNeighbors(x, y).find(
    (entry) =>
      !world.terrain.isBlocked(entry.x, entry.y) &&
      !world.structureAt.has(entry.y * world.terrain.width + entry.x)
  );
  if (neighbor === undefined) {
    throw new Error("no free tile beside the workbench");
  }
  const center = hexCenter(neighbor.x, neighbor.y);
  world.robots.x[0] = center.x;
  world.robots.y[0] = center.y;
  world.robots.clearPath(0);
  world.robots.clearAction(0);
  queueOrder(world, { kind: "construct", ids: [0], x, y });
  for (let tick = 0; tick < 100; tick += 1) {
    step(world);
  }
}

/** Empties every robot so cargo/space assertions start from a known state. */
function clearCargo(world: World): void {
  world.robots.clearAllCargo();
}

/** Simulates an inventory module on one robot. */
function grantInventory(world: World, id: number, spaces: number): void {
  world.robots.addInventoryCapacity(id, spaces);
}

describe("scripting runtime", () => {
  it("gives new robots the first available human name", () => {
    const world = createWorld(118, 53);
    expect(world.script.nameOf(0)).toBe("Alice");
    expect(world.script.nameOf(1)).toBe("Adam");
    expect(world.script.nameOf(2)).toBe("Bella");
    expect(world.script.nameOf(3)).toBe("Benjamin");
    expect(world.script.nameOf(52)).toBe("Amelia");

    world.script.setName(0, "Custom");
    world.script.initRobot(53);
    expect(world.script.nameOf(53)).toBe("Alice");
  });

  it("deploys a helper script that mines and delivers unattended", () => {
    const world = createWorld(101, 1);
    const site = findMineSite(world);
    clearCargo(world);
    placeFurnace(world, site.furnace.x, site.furnace.y);
    placeRobot(world, 0, site.robot.x, site.robot.y);

    const furnace = world.structures[0];
    expect(furnace).toBeDefined();
    const result = world.script.deploy([0], MINE_AND_DELIVER, "miner", world.seed);
    expect(result.ok).toBe(true);
    expect(result.applied).toEqual([0]);

    for (let tick = 0; tick < 12_000; tick += 1) {
      step(world);
    }

    const script = world.script.states([0])[0];
    expect(script.error).toBeNull();
    expect(world.robots.cargoCount(0) + itemCount(furnace?.input ?? [], "iron_ore")).toBeGreaterThan(0);
  });

  it("preserves progress when the same intent is re-issued", () => {
    const world = createWorld(102, 1);
    const site = findMineSite(world);
    placeRobot(world, 0, site.vein.x, site.vein.y);
    world.script.deploy(
      [0],
      `export function main(ctx: RobotContext): Intent | null {
        return ctx.doWait(1000);
      }`,
      "waiter",
      world.seed
    );
    step(world);
    const before = world.robots.actionProgress[0];
    step(world);
    expect(world.robots.action[0]).toBe(5);
    expect(world.robots.actionProgress[0]).toBeGreaterThan(before);
  });

  it("resets top-level state when a script is redeployed", () => {
    const world = createWorld(103, 1);
    const source = `
      let n = 0;
      export function main(ctx: RobotContext): Intent | null {
        n += 1;
        ctx.memory.n = n;
        return null;
      }
    `;
    world.script.deploy([0], source, "counter", world.seed);
    for (let i = 0; i < 5; i += 1) {
      step(world);
    }
    expect(world.script.states([0])[0].memory).toMatchObject({ n: 5 });

    world.script.deploy([0], source, "counter", world.seed);
    expect(world.script.states([0])[0].memory).toMatchObject({});
    step(world);
    expect(world.script.states([0])[0].memory).toMatchObject({ n: 1 });
  });

  it("halts one bad robot without stopping a good one", () => {
    const world = createWorld(104, 2);
    world.script.deploy(
      [0],
      `export function main(ctx: RobotContext): Intent | null { return missingName; }`,
      "bad",
      world.seed
    );
    world.script.deploy(
      [1],
      `export function main(ctx: RobotContext): Intent | null { ctx.memory.ok = true; return null; }`,
      "good",
      world.seed
    );
    for (let i = 0; i < 3; i += 1) {
      step(world);
    }
    const states = world.script.states([0, 1]);
    expect(states[0].error?.message).toMatch(/not defined/);
    expect(states[1].error).toBeNull();
    expect(states[1].memory).toMatchObject({ ok: true });
  });

  it("runs a three-helper script identically to its inlined form", () => {
    const scripted = createWorld(105, 1);
    const inlined = createWorld(105, 1);
    const site = findMineSite(scripted);
    clearCargo(scripted);
    clearCargo(inlined);
    placeFurnace(scripted, site.furnace.x, site.furnace.y);
    placeFurnace(inlined, site.furnace.x, site.furnace.y);
    placeRobot(scripted, 0, site.robot.x, site.robot.y);
    placeRobot(inlined, 0, site.robot.x, site.robot.y);

    const inlinedSource = `
      export function main(ctx: RobotContext): Intent | null {
        if (ctx.carrying() === "iron_ore") {
          const furnaces = ctx.scan("furnace");
          if (furnaces.length === 0) { return null; }
          const furnace = furnaces[0];
          if (!ctx.isInRange(furnace.pos)) { return ctx.doMoveTo(furnace.pos); }
          return ctx.doPut(furnace.id, "iron_ore", 1);
        }
        const veins = ctx.scan("iron_vein");
        if (veins.length === 0) { return null; }
        const vein = veins[0];
        if (!ctx.isInRange(vein.pos)) { return ctx.doMoveTo(vein.pos); }
        return ctx.doMine(vein.id);
      }
    `;
    scripted.script.deploy([0], MINE_AND_DELIVER, "helpers", scripted.seed);
    inlined.script.deploy([0], inlinedSource, "inlined", inlined.seed);

    for (let i = 0; i < 600; i += 1) {
      step(scripted);
      step(inlined);
    }
    expect(hashWorld(scripted)).toBe(hashWorld(inlined));
  });

  it("keeps script state out of other robots and caps save data", () => {
    const world = createWorld(106, 2);
    world.script.deploy(
      [0, 1],
      `let n = 0;
       export function main(ctx: RobotContext): Intent | null { n += 1; ctx.memory.n = n; return null; }`,
      "shared",
      world.seed
    );
    step(world);
    step(world);
    const states = world.script.states([0, 1]);
    expect(states[0].memory).toMatchObject({ n: 2 });
    expect(states[1].memory).toMatchObject({ n: 2 });

    const save = world.script.save();
    expect(save.robots).toHaveLength(2);
    expect(save.robots.every((entry) => entry.status === "running")).toBe(true);
    expect(save.robots.every((entry) => entry.source.includes("n += 1"))).toBe(
      true
    );

    const restored = createWorld(106, 2);
    restored.script.restore(save, restored.seed);
    const restoredStates = restored.script.states([0, 1]);
    expect(restoredStates[0].memory).toMatchObject({ n: 2 });
    expect(restoredStates[1].memory).toMatchObject({ n: 2 });
  });

  it("builds a robot from selected cargo with the placement tool", () => {
    const world = createWorld(109, 1);
    const target = world.terrain.nearestFree(66, 66, 12, (x, y) => {
      if (world.terrain.get(x, y) === ROCK) {
        return true;
      }
      if (world.structureAt.has(y * world.terrain.width + x)) {
        return true;
      }
      return Math.floor(world.robots.x[0]) === x && Math.floor(world.robots.y[0]) === y;
    });
    clearCargo(world);
    grantInventory(world, 0, 50);
    world.robots.addCargo(0, "iron_plate", 8);
    world.robots.addCargo(0, "iron_gear", 4);
    world.robots.addCargo(0, "circuit", 1);
    world.robots.addCargo(0, "copper_wire", 2);
    queueOrder(world, {
      kind: "place",
      ids: [0],
      structure: "robot",
      x: target.x,
      y: target.y,
      rotation: 0,
    });
    applyOrders(world);
    expect(world.robots.count).toBe(2);
    expect(world.robots.cargoCount(0)).toBe(0);
  });

  it("builds a robot from cargo through the script API", () => {
    const world = createWorld(110, 1);
    const target = world.terrain.nearestFree(66, 66, 12, (x, y) => {
      if (world.terrain.get(x, y) === ROCK) {
        return true;
      }
      if (world.structureAt.has(y * world.terrain.width + x)) {
        return true;
      }
      return Math.floor(world.robots.x[0]) === x && Math.floor(world.robots.y[0]) === y;
    });
    const approach = hexNeighbors(target.x, target.y).find(
      (tile) =>
        !world.terrain.isBlocked(tile.x, tile.y) &&
        !world.structureAt.has(tile.y * world.terrain.width + tile.x)
    );
    expect(approach).toBeDefined();
    const center = hexCenter(approach!.x, approach!.y);
    world.robots.x[0] = center.x;
    world.robots.y[0] = center.y;
    world.robots.clearPath(0);
    world.robots.clearAction(0);
    clearCargo(world);
    grantInventory(world, 0, 50);
    world.robots.addCargo(0, "iron_plate", 8);
    world.robots.addCargo(0, "iron_gear", 4);
    world.robots.addCargo(0, "circuit", 1);
    world.robots.addCargo(0, "copper_wire", 2);
    const targetCenter = hexCenter(target.x, target.y);
    world.script.deploy(
      [0],
      `export function main(ctx: RobotContext): Intent | null {
        return ctx.doBuild("robot", { x: ${targetCenter.x}, y: ${targetCenter.y} });
      }`,
      "builder",
      world.seed
    );
    for (let tick = 0; tick < 300; tick += 1) {
      step(world);
    }
    expect(world.robots.count).toBe(2);
    expect(world.robots.cargoCount(0)).toBe(0);
    const state = world.script.states([0])[0];
    expect(state.error).toBeNull();
  });

  it("marks a manual move as controlled and stopped on arrival", () => {
    const world = createWorld(113, 1);
    const scriptTarget = hexCenter(20, 20);
    world.script.deploy(
      [0],
      `export function main(ctx: RobotContext): Intent | null {
        return ctx.doMoveTo({ x: ${scriptTarget.x}, y: ${scriptTarget.y} });
      }`,
      "mover",
      world.seed
    );
    step(world);
    expect(world.script.statusOf(0)).toBe("running");
    expect(world.robots.goalX[0]).toBe(20);
    expect(world.robots.goalY[0]).toBe(20);

    const start = hexTileAt(world.robots.x[0], world.robots.y[0]);
    const target = world.terrain.nearestFree(
      start.x + 5,
      start.y,
      6,
      (x, y) =>
        world.terrain.isBlocked(x, y) ||
        world.structureAt.has(y * world.terrain.width + x)
    );
    const targetCenter = hexCenter(target.x, target.y);
    queueOrder(world, {
      kind: "move",
      ids: [0],
      x: targetCenter.x,
      y: targetCenter.y,
    });
    step(world);
    expect(world.robots.goalX[0]).toBe(target.x);
    expect(world.robots.goalY[0]).toBe(target.y);
    expect(world.script.statusOf(0)).toBe("controlled");

    let ticks = 0;
    while (world.robots.state[0] !== STATE_IDLE && ticks < 500) {
      step(world);
      expect(world.robots.goalX[0]).toBe(target.x);
      expect(world.robots.goalY[0]).toBe(target.y);
      ticks += 1;
    }
    expect(world.robots.state[0]).toBe(STATE_IDLE);
    expect(world.script.statusOf(0)).toBe("stopped");

    step(world);
    expect(world.script.statusOf(0)).toBe("stopped");
    expect(world.robots.goalX[0]).toBe(target.x);
    expect(world.robots.goalY[0]).toBe(target.y);
  });

  it("only polls a script while it is running", () => {
    const world = createWorld(114, 1);
    const source = `export function main(ctx: RobotContext): Intent | null {
        const n = ctx.memory.n;
        ctx.memory.n = typeof n === "number" ? n + 1 : 1;
        return null;
      }`;
    expect(world.script.run(0, source, world.seed).ok).toBe(true);
    expect(world.script.statusOf(0)).toBe("running");
    step(world);
    expect(world.script.states([0])[0].memory).toMatchObject({ n: 1 });

    world.script.stop(0);
    expect(world.script.statusOf(0)).toBe("stopped");
    step(world);
    expect(world.script.states([0])[0].memory).toMatchObject({ n: 1 });

    expect(world.script.run(0, source, world.seed).ok).toBe(true);
    step(world);
    expect(world.script.states([0])[0].memory).toMatchObject({ n: 2 });
  });

  it("scan reports current and maximum ore for a vein", () => {
    const world = createWorld(117, 1);
    const ore = world.ores.find((entry) => entry.kind === "iron_vein");
    if (ore === undefined) {
      throw new Error("no iron vein");
    }
    const tile = ore.tiles[0];
    const spot = hexNeighbors(tile.x, tile.y).find(
      (entry) =>
        !world.terrain.isBlocked(entry.x, entry.y) &&
        !world.structureAt.has(entry.y * world.terrain.width + entry.x)
    );
    if (spot === undefined) {
      throw new Error("no free tile beside iron vein");
    }
    placeRobot(world, 0, spot.x, spot.y);
    ore.amount = 123;

    world.script.run(
      0,
      `export function main(ctx: RobotContext): Intent | null {
        const vein = ctx.scan("iron_vein")[0];
        if (vein !== undefined) {
          ctx.memory.amount = vein.data.amount;
          ctx.memory.max = vein.data.max;
          ctx.memory.pos = vein.pos;
        }
        return null;
      }`,
      world.seed
    );
    step(world);
    const memory = world.script.states([0])[0].memory as {
      amount: number;
      max: number;
      pos: { x: number; y: number };
    };
    expect(memory.amount).toBe(123);
    expect(memory.max).toBe(ore.max);
    expect(
      ore.tiles.some((entry) => {
        const center = hexCenter(entry.x, entry.y);
        return center.x === memory.pos.x && center.y === memory.pos.y;
      })
    ).toBe(true);
  });

  it("extends scans through the hub field and skips the covered robot disc", () => {
    const world = createWorld(121, 1);
    const hub = world.structures.find((structure) => structure.kind === "hub");
    if (hub === undefined) {
      throw new Error("no hub");
    }
    const hubCenter = hexCenter(hub.x, hub.y);
    // Keep only one ore vein, on the far side of the hub, so the hit count
    // measures the hub field rather than unrelated generated ore.
    world.ores.length = 0;
    const oreTile = { x: hub.x - 13, y: hub.y };
    world.ores.push({
      id: 999,
      kind: "iron_vein",
      amount: 100,
      max: 100,
      tiles: [oreTile],
    });

    const runScan = (offset: number): { hubHits: number; oreHits: number } => {
      world.robots.x[0] = hubCenter.x + offset;
      world.robots.y[0] = hubCenter.y;
      world.script.run(
        0,
        `export function main(ctx: RobotContext): Intent | null {
          ctx.memory.hubHits = ctx.scan("hub").length;
          ctx.memory.oreHits = ctx.scan("iron_vein").length;
          return null;
        }`,
        world.seed
      );
      step(world);
      return world.script.states([0])[0].memory as {
        hubHits: number;
        oreHits: number;
      };
    };

    // 20 tiles out: 20 + 16 is inside the 40-tile hub field, so the covered
    // robot disc is skipped and the hub field alone finds both objects.
    expect(runScan(20)).toEqual({ hubHits: 1, oreHits: 1 });
    // 30 tiles out: the robot disc is not covered, but the hub field still
    // extends the scan beyond the robot's own 16-tile radius.
    expect(runScan(30)).toEqual({ hubHits: 1, oreHits: 1 });
    // 41 tiles out: outside the hub field, and both objects are beyond the
    // robot's own radius.
    expect(runScan(41)).toEqual({ hubHits: 0, oreHits: 0 });
  });

  it("scan reports busy structure and robot flags", () => {
    const world = createWorld(119, 2);
    const hub = world.structures.find((structure) => structure.kind === "hub");
    if (hub === undefined) {
      throw new Error("no hub");
    }
    let hubTile = hub.tiles[0];
    let best = Number.POSITIVE_INFINITY;
    for (const tile of hub.tiles) {
      const center = hexCenter(tile.x, tile.y);
      const dx = world.robots.x[0] - center.x;
      const dy = world.robots.y[0] - center.y;
      const distance = dx * dx + dy * dy;
      if (distance < best) {
        best = distance;
        hubTile = tile;
      }
    }
    world.robots.busy[1] = 1;
    world.robots.busyTile[1] =
      hubTile.y * world.terrain.width + hubTile.x;

    world.script.run(
      0,
      `export function main(ctx: RobotContext): Intent | null {
        const hub = ctx.scan("hub")[0];
        const robot = ctx.scan("robot")[0];
        ctx.memory.hubBusy = hub?.data.busy ?? false;
        ctx.memory.robotBusy = robot?.data.busy ?? false;
        return null;
      }`,
      world.seed
    );
    step(world);
    const memory = world.script.states([0])[0].memory as {
      hubBusy: boolean;
      robotBusy: boolean;
    };
    expect(memory.hubBusy).toBe(true);
    expect(memory.robotBusy).toBe(true);
  });

  it("prefixes every log line with simulation time", () => {
    const world = createWorld(116, 1);
    world.script.run(
      0,
      `export function main(ctx: RobotContext): Intent | null {
        ctx.log("hello");
        return null;
      }`,
      world.seed
    );
    step(world);
    expect(world.script.states([0])[0].logs).toEqual(["[0.1s] hello"]);
  });

  it("keeps only the most recent main call in the log by default", () => {
    const world = createWorld(116, 1);
    world.script.run(
      0,
      `export function main(ctx: RobotContext): Intent | null {
        ctx.memory.n = (ctx.memory.n ?? 0) + 1;
        ctx.log("line " + ctx.memory.n);
        return null;
      }`,
      world.seed
    );
    step(world);
    expect(world.script.states([0])[0].logs).toEqual(["[0.1s] line 1"]);
    step(world);
    expect(world.script.states([0])[0].logs).toEqual(["[0.1s] line 2"]);
  });

  it("appends logs across main calls when keep-only-recent is off", () => {
    const world = createWorld(116, 1);
    world.script.setLogOptions(0, false, false);
    world.script.run(
      0,
      `export function main(ctx: RobotContext): Intent | null {
        ctx.memory.n = (ctx.memory.n ?? 0) + 1;
        ctx.log("line " + ctx.memory.n);
        return null;
      }`,
      world.seed
    );
    step(world);
    step(world);
    expect(world.script.states([0])[0].logs).toEqual([
      "[0.1s] line 1",
      "[0.1s] line 2",
    ]);
  });

  it("logs the intent returned by main by default", () => {
    const world = createWorld(117, 1);
    world.script.run(
      0,
      `export function main(ctx: RobotContext): Intent | null {
        ctx.log("go");
        return ctx.doWait(100);
      }`,
      world.seed
    );
    step(world);
    expect(world.script.states([0])[0].logs).toEqual([
      "[0.1s] go",
      "[0.1s] Intent(wait 100ms)",
    ]);
  });

  it("omits returned intents when intent logging is off", () => {
    const world = createWorld(117, 1);
    world.script.setLogOptions(0, true, false);
    world.script.run(
      0,
      `export function main(ctx: RobotContext): Intent | null {
        return ctx.doWait(100);
      }`,
      world.seed
    );
    step(world);
    expect(world.script.states([0])[0].logs).toEqual([]);
  });

  it("clears retained logs on request", () => {
    const world = createWorld(118, 1);
    world.script.run(
      0,
      `export function main(ctx: RobotContext): Intent | null {
        ctx.log("remove me");
        return null;
      }`,
      world.seed
    );
    step(world);
    expect(world.script.states([0])[0].logs).toEqual(["[0.1s] remove me"]);
    world.script.clearLog(0);
    expect(world.script.states([0])[0].logs).toEqual([]);
  });

  it("keeps a separate source and run state per robot", () => {
    const world = createWorld(115, 2);
    const first = `export function main(ctx: RobotContext): Intent | null {
      const n = ctx.memory.n;
      ctx.memory.n = typeof n === "number" ? n + 1 : 1;
      return null;
    }`;
    const second = `export function main(ctx: RobotContext): Intent | null {
      ctx.memory.second = true;
      return null;
    }`;
    world.script.run(0, first, world.seed);
    world.script.write(1, second);
    expect(world.script.sourceOf(0)).toBe(first);
    expect(world.script.sourceOf(1)).toBe(second);
    expect(world.script.statusOf(0)).toBe("running");
    expect(world.script.statusOf(1)).toBe("stopped");

    step(world);
    expect(world.script.states([0])[0].memory).toMatchObject({ n: 1 });
    expect(world.script.states([1])[0].memory).toMatchObject({});

    world.script.run(1, second, world.seed);
    step(world);
    expect(world.script.states([1])[0].memory).toMatchObject({ second: true });
  });

  it("carrying returns the held item while has counts inventory", () => {
    const world = createWorld(116, 1);
    world.robots.clearAllCargo();
    const source = `export function main(ctx: RobotContext): Intent | null {
      ctx.memory.held = ctx.carrying();
      ctx.memory.ore = ctx.has("iron_ore", 1);
      return null;
    }`;
    world.script.deploy([0], source, "carrier", world.seed);
    step(world);
    expect(world.script.states([0])[0].memory).toEqual({
      held: null,
      ore: false,
    });

    world.robots.addCargo(0, "iron_ore", 1);
    step(world);
    expect(world.script.states([0])[0].memory).toEqual({
      held: "iron_ore",
      ore: true,
    });

    grantInventory(world, 0, 1);
    world.robots.addCargo(0, "coal", 1);
    step(world);
    expect(world.script.states([0])[0].memory).toEqual({
      held: "coal",
      ore: true,
    });
  });

  it("put with no item deposits every legal carried item", () => {
    const world = createWorld(118, 1);
    const hub = world.structures.find((structure) => structure.kind === "hub");
    if (hub === undefined) {
      throw new Error("no hub");
    }
    const spot = hub.tiles
      .flatMap((tile) => hexNeighbors(tile.x, tile.y))
      .find(
        (tile) =>
          !world.terrain.isBlocked(tile.x, tile.y) &&
          !world.structureAt.has(tile.y * world.terrain.width + tile.x)
      );
    if (spot === undefined) {
      throw new Error("no free hub perimeter");
    }
    placeRobot(world, 0, spot.x, spot.y);
    world.robots.clearAllCargo();
    grantInventory(world, 0, 2);
    world.robots.addCargo(0, "iron_ore", 1);
    world.robots.addCargo(0, "coal", 1);
    const oreBefore = itemCount(hub.input, "iron_ore");
    const coalBefore = itemCount(hub.input, "coal");

    world.script.deploy(
      [0],
      `export function main(ctx: RobotContext): Intent | null {
        const hub = ctx.scan("hub")[0];
        return hub === undefined ? null : ctx.doPut(hub.id);
      }`,
      "put-all",
      world.seed
    );
    for (let tick = 0; tick < 120; tick += 1) {
      step(world);
    }

    expect(world.robots.cargoCount(0)).toBe(0);
    expect(itemCount(hub.input, "iron_ore")).toBe(oreBefore + 1);
    expect(itemCount(hub.input, "coal")).toBe(coalBefore + 1);
  });

  it("sets a workbench pattern and scans recursive resources", () => {
    const world = createWorld(130, 1);
    const site = findMineSite(world);
    placeWorkbench(world, site.furnace.x, site.furnace.y);
    const bench = world.structures.find(
      (structure) => structure.kind === "workbench"
    );
    if (bench === undefined) {
      throw new Error("no workbench");
    }
    addItem(bench.input, "iron_ore", 1);

    world.script.deploy(
      [0],
      `export function main(ctx: RobotContext): Intent | null {
        const bench = ctx.scan("workbench")[0];
        if (bench === undefined) { return null; }
        return ctx.doSetPattern(bench.id, "iron_gear");
      }`,
      "pattern-setter",
      world.seed
    );
    step(world);
    expect(bench.recipe).toBe("iron_gear");

    world.script.deploy(
      [0],
      `export function main(ctx: RobotContext): Intent | null {
        const bench = ctx.scan("workbench")[0];
        ctx.memory.pattern = bench === undefined ? null : bench.data.pattern;
        ctx.memory.required = bench === undefined ? null : bench.data.required;
        ctx.memory.stored = bench === undefined ? null : bench.data.stored;
        return null;
      }`,
      "pattern-scanner",
      world.seed
    );
    step(world);
    const memory = world.script.states([0])[0].memory as {
      pattern: string | null;
      required: Array<{ item: string; count: number }> | null;
      stored: Array<{ item: string; count: number }> | null;
    };
    expect(memory.pattern).toBe("iron_gear");
    expect(
      memory.required?.find((entry) => entry.item === "iron_ore")?.count
    ).toBe(2);
    expect(
      memory.stored?.find((entry) => entry.item === "iron_ore")?.count
    ).toBe(1);
  });

  it("workbench crafts after one second per recursive resource", () => {
    const world = createWorld(131, 1);
    const site = findMineSite(world);
    placeWorkbench(world, site.furnace.x, site.furnace.y);
    const bench = world.structures.find(
      (structure) => structure.kind === "workbench"
    );
    if (bench === undefined) {
      throw new Error("no workbench");
    }
    bench.recipe = "iron_gear";
    addItem(bench.input, "iron_ore", 2);
    world.robots.clearAllCargo();

    world.script.deploy(
      [0],
      `export function main(ctx: RobotContext): Intent | null {
        const bench = ctx.scan("workbench")[0];
        return bench === undefined ? null : ctx.doCraftAt(bench.id);
      }`,
      "workbench-crafter",
      world.seed
    );

    for (let tick = 0; tick < 39; tick += 1) {
      step(world);
    }
    expect(world.robots.heldItem(0)).toBeNull();
    expect(itemCount(bench.input, "iron_ore")).toBe(2);

    let finishTicks = 0;
    while (world.robots.heldItem(0) === null && finishTicks < 5) {
      step(world);
      finishTicks += 1;
    }
    expect(finishTicks).toBeLessThanOrEqual(2);
    expect(world.robots.heldItem(0)).toBe("iron_gear");
    expect(itemCount(bench.input, "iron_ore")).toBe(0);
  });

  it("workbench accepts only its pattern resources", () => {
    const world = createWorld(132, 1);
    const site = findMineSite(world);
    placeWorkbench(world, site.furnace.x, site.furnace.y);
    const bench = world.structures.find(
      (structure) => structure.kind === "workbench"
    );
    if (bench === undefined) {
      throw new Error("no workbench");
    }
    bench.recipe = "iron_gear";
    world.robots.clearAllCargo();
    world.robots.addCargo(0, "iron_ore", 2);
    world.robots.addCargo(0, "stone", 1);

    world.script.deploy(
      [0],
      `export function main(ctx: RobotContext): Intent | null {
        const bench = ctx.scan("workbench")[0];
        return bench === undefined ? null : ctx.doPut(bench.id);
      }`,
      "workbench-depositor",
      world.seed
    );
    for (let tick = 0; tick < 20; tick += 1) {
      step(world);
    }

    expect(itemCount(bench.input, "iron_ore")).toBe(2);
    expect(itemCount(bench.input, "stone")).toBe(0);
    expect(world.robots.carried(0, "stone")).toBe(1);
  });

  it("scan returns sparse item stacks for storage and robots", () => {
    const world = createWorld(119, 2);
    const hub = world.structures.find((structure) => structure.kind === "hub");
    if (hub === undefined) {
      throw new Error("no hub");
    }
    addItem(hub.input, "iron_plate", 3);
    world.script.deploy(
      [0],
      `export function main(ctx: RobotContext): Intent | null {
        const hub = ctx.scan("hub")[0];
        ctx.memory.contents = hub === undefined ? null : hub.data.contents;
        const other = ctx.scan("robot")[0];
        ctx.memory.carrying = other === undefined ? null : other.data.carrying;
        return null;
      }`,
      "inventory-scanner",
      world.seed
    );
    step(world);
    const memory = world.script.states([0])[0].memory as {
      contents: Array<{ item: string; count: number }> | null;
      carrying: Array<{ item: string; count: number }> | null;
    };
    expect(Array.isArray(memory.contents)).toBe(true);
    expect(
      memory.contents?.find((entry) => entry.item === "iron_plate")?.count
    ).toBe(3);
    expect(memory.carrying).toEqual([]);
  });

  it("stops another robot in range and logs who did it", () => {
    const world = createWorld(120, 2);
    const targetTile = hexTileAt(world.robots.x[0], world.robots.y[0]);
    const spot = hexNeighbors(targetTile.x, targetTile.y).find(
      (tile) =>
        !world.terrain.isBlocked(tile.x, tile.y) &&
        !world.structureAt.has(tile.y * world.terrain.width + tile.x)
    );
    if (spot === undefined) {
      throw new Error("no free tile beside the target robot");
    }
    placeRobot(world, 1, spot.x, spot.y);
    world.script.deploy(
      [0],
      `export function main(ctx: RobotContext): Intent | null {
        return ctx.doWait(60000);
      }`,
      "waiter",
      world.seed
    );
    world.script.deploy(
      [1],
      `export function main(ctx: RobotContext): Intent | null {
        const other = ctx.scan("robot")[0];
        if (other === undefined || !ctx.isInRange(other.pos)) { return null; }
        return ctx.doStop(other.id, "Hold position");
      }`,
      "stopper",
      world.seed
    );

    step(world);

    expect(world.script.statusOf(0)).toBe("stopped");
    expect(world.robots.busy[0]).toBe(0);
    expect(world.robots.pathLength[0]).toBe(0);
    expect(world.robots.state[0]).toBe(STATE_IDLE);
    expect(world.script.statusOf(1)).toBe("running");
    expect(world.script.states([0])[0].logs).toContainEqual(
      expect.stringMatching(
        /^\[\d+\.\d+s\] Adam stopped you: Hold position$/
      )
    );
  });

  it("rejects stop targets that are not another robot in range", () => {
    const world = createWorld(121, 2);
    world.robots.x[1] = world.robots.x[0] + 10;
    world.robots.y[1] = world.robots.y[0];
    world.robots.clearPath(1);
    world.robots.clearAction(1);
    world.script.deploy(
      [1],
      `export function main(ctx: RobotContext): Intent | null {
        const other = ctx.scan("robot")[0];
        ctx.memory.self = ctx.check(ctx.doStop(ctx.id));
        ctx.memory.far = other === undefined ? null : ctx.check(ctx.doStop(other.id));
        return null;
      }`,
      "range-checker",
      world.seed
    );

    step(world);

    const memory = world.script.states([1])[0].memory as {
      self: { ok: boolean; reason: string };
      far: { ok: boolean; reason: string } | null;
    };
    expect(memory.self).toMatchObject({ ok: false, reason: "no target" });
    expect(memory.far).toMatchObject({ ok: false, reason: "out of range" });
  });

  it("stops itself with ctx.error and reports the message", () => {
    const world = createWorld(122, 1);
    world.script.deploy(
      [0],
      `export function main(ctx: RobotContext): Intent | null {
        ctx.error("Broken drive");
        return null;
      }`,
      "erroring",
      world.seed
    );

    step(world);

    expect(world.script.statusOf(0)).toBe("stopped");
    expect(world.script.states([0])[0].error?.message).toBe("Broken drive");
    expect(world.script.errorStates(world)).toEqual([
      {
        id: 0,
        name: "Alice",
        x: world.robots.x[0],
        y: world.robots.y[0],
        message: "Broken drive",
      },
    ]);
  });

  it("stops a running script when its source is edited", () => {
    const world = createWorld(116, 1);
    const source = `export function main(ctx: RobotContext): Intent | null {
      ctx.memory.n = 1;
      return null;
    }`;
    world.script.run(0, source, world.seed);
    expect(world.script.statusOf(0)).toBe("running");

    expect(world.script.write(0, `${source}\n// edited`)).toBe(true);
    expect(world.script.statusOf(0)).toBe("stopped");
    expect(world.script.sourceOf(0)).toContain("// edited");

    step(world);
    expect(world.script.states([0])[0].memory).toEqual({});
    expect(world.script.write(0, world.script.sourceOf(0))).toBe(false);
    expect(world.script.statusOf(0)).toBe("stopped");
  });

  it("check reports atomic action feasibility without moving", () => {
    const world = createWorld(112, 1);
    const site = findMineSite(world);
    placeRobot(world, 0, site.robot.x, site.robot.y);

    const source = `
      export function main(ctx: RobotContext): Intent | null {
        const veins = ctx.scan("iron_vein");
        if (veins.length === 0) { return null; }
        const result = ctx.check(ctx.doMine(veins[0].id));
        ctx.memory.ok = result.ok;
        ctx.memory.possible = result.possible;
        ctx.memory.reason = result.reason;
        return null;
      }
    `;
    world.script.deploy([0], source, "checker", world.seed);
    step(world);
    const before = world.script.states([0])[0].memory as {
      ok: boolean;
      possible: boolean;
      reason: string;
    };
    expect(before.ok).toBe(true);
    expect(before.possible).toBe(true);
    expect(before.reason).toBe("Ok");

    let away: { x: number; y: number } | null = null;
    for (let y = 0; y < world.terrain.height && away === null; y += 1) {
      for (let x = 0; x < world.terrain.width; x += 1) {
        if (
          world.terrain.isBlocked(x, y) ||
          world.structureAt.has(y * world.terrain.width + x)
        ) {
          continue;
        }
        const distance = Math.hypot(x - site.vein.x, y - site.vein.y);
        if (distance < 6 || distance > 12) {
          continue;
        }
        let nearIron = false;
        for (let dy = -3; dy <= 3 && !nearIron; dy += 1) {
          for (let dx = -3; dx <= 3; dx += 1) {
            if (world.terrain.get(x + dx, y + dy) === 1) {
              nearIron = true;
              break;
            }
          }
        }
        if (!nearIron) {
          away = { x, y };
          break;
        }
      }
    }
    if (away === null) {
      throw new Error("no out-of-range tile");
    }
    const awayCenter = hexCenter(away.x, away.y);
    world.robots.x[0] = awayCenter.x;
    world.robots.y[0] = awayCenter.y;
    step(world);
    const outside = world.script.states([0])[0].memory as {
      ok: boolean;
      possible: boolean;
      reason: string;
    };
    expect(outside.ok).toBe(false);
    expect(outside.possible).toBe(false);
    expect(outside.reason).toBe("out of range");
    expect(world.robots.x[0]).toBe(awayCenter.x);
  });

  it("robot places a plan and later constructs it", () => {
    const world = createWorld(111, 1);
    const target = world.terrain.nearestFree(70, 64, 12, (x, y) => {
      if (world.terrain.get(x, y) === ROCK) {
        return true;
      }
      if (world.structureAt.has(y * world.terrain.width + x)) {
        return true;
      }
      return Math.floor(world.robots.x[0]) === x && Math.floor(world.robots.y[0]) === y;
    });
    const spot = hexNeighbors(target.x, target.y).find(
      (neighbor) =>
        !world.terrain.isBlocked(neighbor.x, neighbor.y) &&
        !world.structureAt.has(neighbor.y * world.terrain.width + neighbor.x)
    );
    expect(spot).toBeDefined();
    if (spot !== undefined) {
      placeRobot(world, 0, spot.x, spot.y);
    }
    const targetCenter = hexCenter(target.x, target.y);
    world.script.deploy(
      [0],
      `export function main(ctx: RobotContext): Intent | null {
        return ctx.doBuild("chest", { x: ${targetCenter.x}, y: ${targetCenter.y} });
      }`,
      "planner",
      world.seed
    );
    for (let tick = 0; tick < 500; tick += 1) {
      step(world);
    }

    const plan = world.structureAt.get(
      target.y * world.terrain.width + target.x
    );
    expect(plan?.plan).toBe(true);
    expect(plan?.kind).toBe("chest");

    const scanSource = `export function main(ctx: RobotContext): Intent | null {
      const plans = ctx.scan("plan");
      ctx.memory.planCount = plans.length;
      const plan = plans[0];
      if (plan !== undefined) {
        ctx.memory.kind = plan.data.kind;
        ctx.memory.required = plan.data.required;
        ctx.memory.stored = plan.data.stored;
        ctx.memory.complete = plan.data.complete;
        ctx.memory.id = plan.id;
      }
      return null;
    }`;
    world.script.deploy([0], scanSource, "plan-scanner", world.seed);
    step(world);
    const scan = world.script.states([0])[0].memory as {
      planCount: number;
      kind: string;
      required: Array<{ item: string; count: number }>;
      stored: Array<{ item: string; count: number }>;
      complete: boolean;
      id: number;
    };
    expect(scan.planCount).toBe(1);
    expect(scan.kind).toBe("chest");
    expect(
      scan.required.find((entry) => entry.item === "iron_plate")?.count
    ).toBe(4);
    expect(
      scan.stored.find((entry) => entry.item === "iron_plate")?.count ?? 0
    ).toBe(0);
    expect(scan.complete).toBe(false);
    expect(scan.id).toBe(plan?.id);

    grantInventory(world, 0, 10);
    world.robots.addCargo(0, "iron_plate", 4);
    queueOrder(world, {
      kind: "deposit",
      ids: [0],
      x: target.x,
      y: target.y,
      item: "iron_plate",
      count: 4,
    });
    applyOrders(world);
    expect(itemCount(plan?.input ?? [], "iron_plate")).toBe(4);

    world.script.deploy([0], scanSource, "plan-scanner", world.seed);
    step(world);
    const after = world.script.states([0])[0].memory as {
      stored: Array<{ item: string; count: number }>;
      complete: boolean;
    };
    expect(
      after.stored.find((entry) => entry.item === "iron_plate")?.count ?? 0
    ).toBe(4);
    expect(after.complete).toBe(true);

    world.script.deploy(
      [0],
      `export function main(ctx: RobotContext): Intent | null {
        const plan = ctx.scan("plan")[0];
        return plan === undefined ? null : ctx.doConstruct(plan.id);
      }`,
      "builder",
      world.seed
    );
    for (let tick = 0; tick < 400; tick += 1) {
      step(world);
    }
    expect(plan?.plan).toBe(false);
    expect(itemCount(plan?.input ?? [], "iron_plate")).toBe(0);
  });

  // The hub scan field legitimately widens each scan, so this deterministic
  // run clones more hits than the robot's own 16-tile disc alone.
  it("runs 100 robots deterministically under the per-call budget", () => {
    const ids = Array.from({ length: 100 }, (_value, index) => index);
    const source = `
      export function main(ctx: RobotContext): Intent | null {
        ctx.memory.ticks = (ctx.memory.ticks ?? 0) + 1;
        if (ctx.memory.ticks % 20 === 0) {
          ctx.log("tick " + ctx.memory.ticks);
        }
        const veins = ctx.scan("iron_vein");
        if (veins.length > 0 && !ctx.has("iron_ore", 3)) {
          return ctx.doMoveTo(veins[0].pos);
        }
        return null;
      }
    `;
    const first = createWorld(108, 100);
    const second = createWorld(108, 100);
    first.script.deploy(ids, source, "hundred", first.seed);
    second.script.deploy(ids, source, "hundred", second.seed);
    for (let tick = 0; tick < 100; tick += 1) {
      step(first);
      step(second);
    }
    expect(hashWorld(first)).toBe(hashWorld(second));
    expect(first.script.states([0, 99]).every((state) => state.error === null)).toBe(
      true
    );
  }, 15_000);

  it("does not let a null return erase a manual order", () => {
    const world = createWorld(107, 1);
    world.script.deploy(
      [0],
      `export function main(ctx: RobotContext): Intent | null { return null; }`,
      "idle",
      world.seed
    );
    queueOrder(world, { kind: "move", ids: [0], x: 8, y: 8 });
    applyOrders(world);
    expect(world.robots.destActive[0]).toBe(1);
    step(world);
    expect(world.robots.destActive[0]).toBe(1);
  });
});
