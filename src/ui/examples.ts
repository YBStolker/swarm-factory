/** The starter program: mine one ore, then walk to a furnace and put it in. */
export const DEFAULT_SCRIPT = `
// One robot: mine iron, carry it to the nearest furnace, repeat.
// Helpers are ordinary functions and are hoisted, so order does not matter.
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
`.trim();

/** Demonstrates hand-crafting from nearby storage. */
const CRAFTER = `
// Craft one iron plate from storage in range, then stop holding it.
export function main(ctx: RobotContext): Intent | null {
  if (ctx.carrying() === "iron_plate") {
    return null;
  }
  return ctx.doCraft("iron_plate");
}
`.trim();

/** A tiny observability program for new players. */
const WATCHER = `
// Logs once per second without doing any work.
let last = -1000;

export function main(ctx: RobotContext): Intent | null {
  if (ctx.time - last >= 1000) {
    last = ctx.time;
    ctx.log("t=" + ctx.time + " carrying=" + ctx.carrying());
  }
  return null;
}
`.trim();

/** Programs offered in the editor's library. */
export const EXAMPLES: ReadonlyArray<{ name: string; source: string }> = [
  { name: "miner", source: DEFAULT_SCRIPT },
  { name: "crafter", source: CRAFTER },
  { name: "watcher", source: WATCHER },
];
