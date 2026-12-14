/**
 * Swarm Factory — robot scripting API
 * Version 0.1 (MVP)
 *
 * This file is the contract between the game and player scripts. It is the
 * type-checker's input, the API documentation, and the editor's autocomplete
 * source. Keep it authoritative; generate the unions from content JSON once
 * the content pipeline exists.
 *
 * ===========================================================================
 * HOW A SCRIPT IS SHAPED
 *
 * A script is one module. It exports exactly one entry function, named `main`,
 * and may define any number of helper functions:
 *
 *   export function main(ctx: RobotContext): Intent | null {
 *     if (ctx.carrying() === "iron_ore") {
 *       return deliver(ctx);
 *     }
 *     return mineNearest(ctx);
 *   }
 *
 *   function mineNearest(ctx: RobotContext): Intent | null {
 *     const veins = ctx.scan("iron_vein");
 *     if (veins.length === 0) {
 *       return null;
 *     }
 *     const vein = veins[0];
 *     if (!ctx.isInRange(vein.pos)) {
 *       return ctx.doMoveTo(vein.pos);
 *     }
 *     return ctx.doMine(vein.id);
 *   }
 *
 *   function deliver(ctx: RobotContext): Intent | null {
 *     const furnaces = ctx.scan("furnace");
 *     if (furnaces.length === 0) {
 *       return null;
 *     }
 *     return ctx.doPut(furnaces[0].id, "iron_ore");
 *   }
 *
 * Helpers are encouraged, not merely tolerated. Extracting repeated logic into
 * a function is the first real lesson the game teaches (mission 3), the editor
 * shows an outline of every function in the file, and code that repeats is a
 * hint that a function is missing.
 *
 * `main` must be exported; helpers may be plain declarations. Function
 * declarations are hoisted, so call order does not matter. Recursion is
 * allowed, subject to the call-depth cap.
 *
 * The simulation calls `main` once per evaluation (default: every 50 ms). The
 * returned Intent is the robot's goal. If the robot is already pursuing that
 * same goal, the return value is ignored and progress is preserved.
 * A different Intent preempts the current goal. null means idle.
 *
 * Each robot gets its OWN module instance, even when two robots run identical
 * source text. Two robots never share top-level state.
 *
 * Top-level `let` and `const` bindings persist between calls and are saved
 * with the robot, exactly like ctx.memory. Both are capped at 1 KB serialized.
 * Only JSON-serializable values persist; anything else resets with a warning.
 * Editing and redeploying a script resets that robot's top-level state.
 *
 * ===========================================================================
 * TERMINOLOGY
 *
 * One word for everything: object. Anything a script can point at — a vein, a
 * furnace, a robot, a plate of iron — is an object. Every object has two
 * handles:
 *
 *   ObjectKind   what it is      the string you scan for      "furnace"
 *   ObjectId     which one it is the number you act on        17
 *
 * Every object has an informative toString: its properties render as compact
 * JSON, with cycle markers for circular references.
 *
 * Kinds are for finding. Ids are for acting. scan takes a kind; every command
 * that acts on one specific thing takes an id.
 *
 * Four kinds of object, split by what they can do:
 *
 *   ItemKind       can be carried        iron_ore, coal, iron_plate, ...
 *   StructureKind  placed, occupies tiles  hub, furnace, assembler, workbench, chest
 *   EntityKind     placed, moves, occupies no tile  robot
 *   ResourceKind   natural, occupies tiles, depletes forever  iron_vein, ...
 *
 * Items are the only kind with no presence in the world. An item exists as a
 * count inside a robot or a structure — there is no id for "the 30 iron ore in
 * your cargo", because there is nothing in the world to point at. So scan
 * takes a WorldKind (structures, entities, resources), while doPut and doTake
 * take an ItemKind: you act on a structure by id and name the cargo by kind.
 *
 * scan("iron_vein") finds deposits. doMine(id) yields the item the vein holds:
 *
 *   iron_vein    -> iron_ore
 *   copper_vein  -> copper_ore
 *   coal_vein    -> coal
 *   stone_vein   -> stone
 *
 * Nothing scans for "iron_ore". That is what ends up in your cargo after you
 * mine. The compiler enforces the distinction: scan("iron_ore") is a type
 * error, not an empty result.
 *
 * ===========================================================================
 * MOVEMENT AND CROWDING
 *
 * Robots move continuously. A move target is a point, not a tile, and the
 * robot stops at that exact point. They collide with ore and structures,
 * but not with each other: they push each other apart, so a crowd slows them
 * down, but they never block each other. Every move command completes
 * eventually, and no pair of scripts can deadlock.
 *
 * Congestion is therefore a layout problem, not a script problem. You fix it by
 * spreading the work out, building a second furnace, or moving the ore — not by
 * adding checks to main(). A worked robot (mining, putting, taking) cannot be
 * shoved off its square, so a crowd will flow around it rather than through it.
 *
 * Interaction is square-based even though movement is not. To use a structure
 * or mine a vein, the robot must stand in an entirely free square next to it
 * and within one tile width (1) of its nearest covered square centre. At square
 * centres, a single-tile structure has four orthogonal approach squares, but
 * only one busy flag: one robot interacts at a time and the others wait.
 * ctx.pos is the
 * robot's exact position; scan hits carry exact positions too, so
 * doMoveTo(hit.pos) walks to the object.
 *
 * The grid is square. Tile (x, y) is centred exactly at position (x, y), so
 * integer coordinates are square centres and the square spans x ± 0.5. This is
 * true for robot positions, structure anchors, ore tiles, and scan hit pos.
 *
 * ===========================================================================
 * SCANNING
 *
 *   scan(kind: WorldKind): ScanHit[]
 *
 * One argument: the kind of object you are looking for. There is no radius
 * argument, because range is a property of the scanner, not of the question.
 * A robot sees ctx.scanRadius tiles. The starting hub projects a 40-tile scan
 * field; while the robot stands inside it, scan also returns everything in
 * that field. When the robot's own 16-tile disc lies wholly inside the hub
 * field, only the hub field is queried. Better chassis, and later sensor
 * modules, widen the robot's own radius. Hits found only through the hub field
 * can have a distance greater than ctx.scanRadius; distance is always measured
 * from the robot.
 *
 * The result contains every matching object in range, nearest first, ties
 * broken by id so the order is deterministic. It is an empty array when
 * nothing matches — never null — so check .length before using [0].
 *
 * The scanning robot is not included in its own results.
 *
 * An ore vein is one hit even when it spans several square tiles. Its `pos` is
 * the exact centre of the nearest vein tile, and `data.amount` / `data.max` are
 * the current ore and the vein's original capacity. Veins near the hub
 * are single tiles; their size grows with distance, up to seven tiles at the
 * map edge. A multi-tile structure's `pos` is likewise the nearest covered
 * square centre; a robot's `pos` is its exact position. `doMoveTo(hit.pos)`
 * therefore walks to the object.
 *
 * `scan("plan")` returns only construction plans. A plan hit's `kind` is
 * "plan"; `data.kind` says which building it will become, `data.required` is
 * the exact build cost, and `data.stored` is what has been delivered so far.
 * `data.complete` is true when the plan can be constructed. Scanning a
 * structure kind such as "furnace" also returns furnace plans, with `data.plan`
 * true; use "plan" when you want plans of every kind.
 *
 * Every hit carries a `data` object with the details of that kind of thing:
 * ore left in a vein, buffers and progress in a structure, cargo in a robot.
 * `data` is typed from the kind you asked for, so the editor knows exactly
 * what is on it and offers nothing else:
 *
 *   const veins = ctx.scan("iron_vein");
 *   if (veins.length === 0) {
 *     return null;
 *   }
 *   if (veins[0].data.amount < 50) {
 *     ctx.log("thin deposit, skipping");
 *   }
 *
 * There is no type annotation in that snippet. scan is generic over the kind,
 * and the argument you pass decides the shape you get back. That is why data
 * is not `any`: `any` would compile, autocomplete nothing, and turn every typo
 * into a runtime failure.
 *
 * `data` is a read-only snapshot taken when scan ran, deep-cloned and frozen.
 * It does not update while you hold it. See HITS ARE SNAPSHOTS below.
 *
 * Because the whole list comes back, a script can do things a "nearest" query
 * could never express: skip a vein another robot is working, prefer the richest
 * deposit, or spread a group of robots out. Choosing is the script's job, so
 * the tool for it is an array method, not another API verb:
 *
 *   const best = ctx.scan("iron_vein")
 *     .filter((v) => v.data.amount > 100)[0];
 *
 * There is no scanFilter. It would be this expression with a new name, and the
 * name after it would be scanBest, which is mineNearest again.
 *
 * Structures will use the same query later, with their own radius.
 *
 * ===========================================================================
 * HITS ARE SNAPSHOTS, NOT HANDLES
 *
 * A ScanHit is a photograph of one object at the moment scan ran. Its pos and
 * data are deep clones, frozen, rebuilt on the next scan. Nothing in a hit is
 * connected to the simulation.
 *
 *   ctx.memory.target = veins[0];         // a photograph, not the vein
 *   ...
 *   ctx.memory.target.data.amount         // the number from that scan, forever
 *
 * So hold the id, not the hit. Ids are durable; hits are not.
 *
 *   ctx.memory.targetId = veins[0].id;    // survives, still means that vein
 *   ...
 *   ctx.scan("iron_vein")                 // re-read the world when you need it
 *
 * The same rule covers ctx.pos and ctx.action: every object a script receives
 * is a frozen clone, and writing to one is silently inert.
 *
 * ---------------------------------------------------------------------------
 * WHY data IS A PLAIN PROPERTY AND NOT A LAZY GETTER
 *
 * Cloning data for every hit on every scan looks wasteful. A getter that
 * cloned only when read would avoid it. It is not worth it, for two reasons.
 *
 * First, a getter has to read something, and there is no third option:
 *
 *   live entity     lazy, but a retained hit becomes a live window onto an
 *                   object that may have moved, emptied, or been destroyed.
 *                   That means out-of-range reads, dangling references, and
 *                   save files whose contents depend on when they were taken.
 *   scan-time copy  safe, but the clone already happened at scan time, so it
 *                   saves nothing over a plain property.
 *   per-step view   lazy and safe, because the view dies with the step. This
 *                   is the only correct lazy design, and it is an
 *                   architecture change: every system would write through a
 *                   copy-on-write layer instead of mutating entities.
 *
 * Second, the clone is not expensive. A StructureData is a handful of scalars
 * and short item-stack arrays: roughly 100 ns to clone and freeze. Even at 100
 * robots scanning 30 hits each, 20 times a second, that is about 6 ms of CPU
 * per second — under 1% of the sim budget. Defining an accessor, which is what
 * a per-hit getter costs, is slower than the clone it would defer.
 *
 * Revisit only on evidence: scan cloning above ~5% of the sim budget at 100
 * robots. The fix then is the per-step immutable view, not a getter.
 *
 * ===========================================================================
 * RANGE: SEEING VERSUS TOUCHING
 *
 * Two ranges are properties of the robot, and one rule is spatial.
 *
 *   ctx.scanRadius      how far it can see (scan)
 *   ctx.interactRadius  one tile width (1), centre to centre
 *
 * Scanning is a circle measured from the robot's centre. Interaction range is
 * one tile width: a robot can only act on a structure or vein when it stands in
 * an entirely free square next to it and its centre is within ctx.interactRadius
 * of the nearest covered square centre. Orthogonally adjacent square centres
 * are exactly one tile away, while diagonal centres are √2 tiles away and
 * outside range; a single-tile structure has four orthogonal approach slots,
 * one robot each. Each structure tile has its own busy flag, so only one robot
 * may interact with a given tile at a time; the others wait or use another tile
 * of the same structure. A square is free when it has no other robot in it (or
 * walking into it) and no blocking terrain or structure.
 *
 * doMine(), doPut(), doTake(), doConstruct(), and doStop() refuse to act when the robot
 * is not in such a square, and fail with "out of range". They do not walk for
 * you. isInRange(point) asks the executor's own question, so a script can look
 * before it leaps:
 *
 *   if (!ctx.isInRange(vein.pos)) {
 *     return ctx.doMoveTo(vein.pos);
 *   }
 *   return ctx.doMine(vein.id);
 *
 * So a script that wants to mine says so over several evaluations:
 *
 *   call 1      isInRange is false  ->  return ctx.doMoveTo(vein.pos)
 *   call 2      isInRange is false  ->  return ctx.doMoveTo(vein.pos)
 *   ...
 *   call 7      isInRange is true   ->  return ctx.doMine(vein.id)
 *
 * That is not boilerplate to be hidden. It is the central habit the game
 * teaches: look at the world, decide what to do right now, let the simulation
 * carry it out. Once that clicks, every later behaviour is a variation on it.
 *
 * ===========================================================================
 * BUSY HEXES AND INTERACTION TIME
 *
 * A structure or ore tile is busy while a robot is interacting with it. Scan
 * hits expose data.busy for the hit's nearest covered tile. A robot's own
 * ctx.busy is true while it is in the work phase. Only one robot may interact
 * with a given tile at a time. Other robots wait for it to free up, or choose a
 * different tile of the same multi-tile structure.
 *
 * Interaction time starts at 1 second and scales by the action:
 *
 *   mining          3x   3.0s
 *   taking          2x   2.0s
 *   putting         1x   1.0s
 *   constructing    2x   2.0s
 *   building        1x   1.0s
 *
 * The final time never drops below 0.2 seconds. Stopping another robot is an
 * immediate robot-to-robot command; it does not start a timed action.
 *
 * ===========================================================================
 * THE DESIGN RULE: THE API ANSWERS "HOW", THE SCRIPT ANSWERS "WHAT"
 *
 * Every command takes an explicit target. The script decides which target to
 * act on, in what order, and under what conditions. Every method that returns
 * an Intent starts with `do`; read-only and check helpers do not.
 *
 *   doMoveTo(point)       walk to a point and stop there
 *   doMine(id)            mine a resource you are already in range of
 *   doPut(id, item?)      insert carried items into a structure in range
 *   doTake(id, item)      withdraw items from a structure in range
 *   doBuild(kind, point)  place a construction plan on the containing square
 *   doConstruct(id)       finish a fully supplied construction plan
 *   doCraft(recipe)       hand-craft from reachable inputs, holding the product
 *   doSetPattern(id, item) set the item a workbench can make
 *   doCraftAt(id)         craft the workbench pattern from its delivered resources
 *   doStop(id, message?)  stop another robot in range and log who did it
 *
 * Nothing takes a "nearest" or "best" shortcut. scan gives you the list;
 * choosing from it is the script's job. That is why there is no mineNearest,
 * no deliverTo, and no craftNearest: those are the functions the player writes.
 *
 * Furnaces and assemblers run themselves. A furnace smelts whatever ore is in
 * its input buffer. An assembler runs the recipe it was built with. A workbench
 * is different: a robot sets its pattern, delivers the recursive base
 * resources, and calls doCraftAt to perform the craft. Coal placed into a furnace
 * goes to its fuel slot automatically.
 *
 * ===========================================================================
 * WHAT IS ABSENT, AND WHY
 *
 * Capabilities (security: scripts run in the player's browser, on the game's
 * origin, and may be code someone else shared):
 *
 *   window, self, document, navigator, location, fetch, XMLHttpRequest,
 *   WebSocket, localStorage, sessionStorage, indexedDB, caches, import,
 *   require, postMessage, MessageChannel, Worker, SharedWorker, Function,
 *   eval, setTimeout, setInterval, queueMicrotask, requestAnimationFrame,
 *   console, process, module, globalThis, importScripts
 *
 * Nondeterminism (replays, saves, tests, future multiplayer):
 *
 *   Date, Date.now(), performance.now(), Math.random()
 *
 * Use ctx.time for time and ctx.random() for randomness. ctx.time is the only
 * clock a script has.
 *
 * Pure built-ins remain available: arithmetic, comparisons, template strings,
 * optional chaining, array and string methods, and Math.floor / abs / min /
 * max / round / ceil / pow / sqrt. Math.random is removed.
 *
 * Array methods are the selection language: filter, find, some, every, map,
 * sort, reduce. They work on any array, including the result of scan.
 *
 * ===========================================================================
 * THE CORE IDIOM
 *
 * main() is re-evaluated constantly, so you react to outcomes on the NEXT
 * call rather than through a return value:
 *
 *   if (ctx.action?.failed) {
 *     ctx.memory.skipCoalUntil = ctx.time + 4000;
 *   }
 *
 * ctx.action describes what the robot is doing now. The Intent you return
 * describes what it should do next. They are different things.
 * ===========================================================================
 */

/**
 * A point in world tile units. Square (x, y) is centred exactly at (x, y), so
 * integer coordinates are square centres and fractional coordinates move
 * inside or between squares. Use scan hits' `pos` to target a specific object.
 */
interface Point {
  readonly x: number;
  readonly y: number;
}

/** @deprecated Use Point. Kept so older annotations still compile. */
type Tile = Point;

/** Every item in the MVP. */
type ItemKind =
  | "iron_ore"
  | "copper_ore"
  | "coal"
  | "stone"
  | "iron_plate"
  | "copper_plate"
  | "iron_gear"
  | "copper_wire"
  | "circuit";

/** Objects placed in the world that occupy one or more tiles. */
type StructureKind = "hub" | "furnace" | "assembler" | "workbench" | "chest";

/** Objects placed in the world that move and occupy no tile. */
type EntityKind = "robot";

/** Natural deposits. One or more tiles of the same resource. */
type ResourceKind =
  | "iron_vein"
  | "copper_vein"
  | "coal_vein"
  | "stone_vein";

/** Every kind of object in the game. */
type ObjectKind = ItemKind | StructureKind | EntityKind | ResourceKind;

/** Objects that exist at a position in the world. What scan() can find. */
type WorldKind = StructureKind | EntityKind | ResourceKind | "plan";

/** A stable handle to one object in the world. */
type ObjectId = number;

/**
 * What doBuild() can create: structures and entities, never items, veins, or the
 * fixed starting hub.
 */
type BuildKind = Exclude<StructureKind, "hub"> | EntityKind;

/** Recipe ids, generated from content/recipes.json. */
type RecipeId =
  | "iron_plate"
  | "copper_plate"
  | "iron_gear"
  | "copper_wire"
  | "circuit";

type ActionKind = "move" | "mine" | "put" | "take" | "build" | "wait";

/** Details of a resource object. */
interface ResourceData {
  /** Units left in the deposit. */
  readonly amount: number;
  /** Original capacity of the deposit. */
  readonly max: number;
  /** True while another robot is interacting with the nearest ore tile. */
  readonly busy: boolean;
}

/** One positive stack in a sparse inventory. */
interface InventoryEntry {
  readonly item: ItemKind;
  readonly count: number;
}

/** Details of a furnace, assembler, or workbench. */
interface StructureData {
  /** Items waiting to be processed or delivered. */
  readonly input: readonly InventoryEntry[];
  /** Finished items waiting to be collected. */
  readonly output: readonly InventoryEntry[];
  /** Fuel units left. Always 0 for structures that do not burn fuel. */
  readonly fuel: number;
  /** 0..1 through the current craft; 0 when idle. */
  readonly progress: number;
  /** Assembler recipe or workbench pattern; null when unset. */
  readonly recipe: RecipeId | null;
  /** Workbench pattern; null for other structures or an unset bench. */
  readonly pattern: RecipeId | null;
  /** True while another robot is interacting with the nearest covered tile. */
  readonly busy: boolean;
  /** True when this hit is still a construction plan. */
  readonly plan: boolean;
  /** True for completed buildings; plans are false until fully supplied. */
  readonly complete: boolean;
  /** Build cost, or a workbench's recursive base-resource requirements. */
  readonly required: readonly InventoryEntry[];
  /** Items currently delivered to a plan or workbench. */
  readonly stored: readonly InventoryEntry[];
}

/** Details of the hub or a chest. */
interface StorageData {
  readonly contents: readonly InventoryEntry[];
  readonly capacity: number;
  /** True while another robot is interacting with the nearest covered tile. */
  readonly busy: boolean;
  /** True when this hit is still a construction plan. */
  readonly plan: boolean;
  readonly complete: boolean;
  readonly required: readonly InventoryEntry[];
  readonly stored: readonly InventoryEntry[];
}

/** Details of a construction plan. */
interface PlanData {
  /** The structure this plan will become. */
  readonly kind: StructureKind;
  /** Exact build-cost requirements. */
  readonly required: readonly InventoryEntry[];
  /** Items currently delivered to the plan. */
  readonly stored: readonly InventoryEntry[];
  /** True when every required item has been delivered. */
  readonly complete: boolean;
  /** True while another robot is interacting with the nearest covered tile. */
  readonly busy: boolean;
}

/** Details of another robot. */
interface RobotData {
  /**
   * Snapshot of that robot's holding slot plus separate inventory as positive
   * item stacks. ctx.carrying() returns only the held item and ctx.has() counts
   * the totals.
   */
  readonly carrying: readonly InventoryEntry[];
  /** Holding slot plus inventory spaces from installed modules. */
  readonly capacity: number;
  /** True while the robot is in the work phase of a timed action. */
  readonly busy: boolean;
}

/** The shape of `data` for each kind of object. */
interface ObjectDataMap {
  iron_vein: ResourceData;
  copper_vein: ResourceData;
  coal_vein: ResourceData;
  stone_vein: ResourceData;
  hub: StorageData;
  furnace: StructureData;
  assembler: StructureData;
  workbench: StructureData;
  chest: StorageData;
  plan: PlanData;
  robot: RobotData;
}

/**
 * One object returned by scan().
 *
 * A hit is a snapshot, not a handle. Every field is a frozen clone taken when
 * scan ran; none of it is connected to the simulation. Hold the `id` if you
 * need to refer to the object later, and re-scan to read it again.
 *
 * `K` is the kind that was scanned for, inferred from the argument. So
 * scan("furnace") gives ScanHit<"furnace">, whose data is a StructureData.
 * Bare `ScanHit` means any kind, and then `data` is the union of every shape.
 */
interface ScanHit<K extends WorldKind = WorldKind> {
  readonly id: ObjectId;
  readonly kind: K;
  /** For a multi-tile object, the centre of the nearest covered tile. */
  readonly pos: Point;
  /** Euclidean distance from the scanner's centre, in tiles. */
  readonly distance: number;
  /**
   * Read-only snapshot of the object's own state, deep-cloned and frozen when
   * scan ran. It does not update while you hold it.
   *
   * A plain property on purpose. A lazy getter would have to read either the
   * live entity — cheap, but then a retained hit is a live window onto an
   * object that may have moved, emptied, or been destroyed — or a copy taken
   * at scan time, which has already paid the clone. The only lazy and safe
   * design reads from a per-step immutable world view, which is an
   * architecture change. The clone costs roughly 100 ns; see HITS ARE
   * SNAPSHOTS in the header.
   */
  readonly data: ObjectDataMap[K];
}

/** Read-only description of what the robot is currently doing. */
interface RunningAction {
  readonly kind: ActionKind;
  /** 0..1 for actions with measurable progress, otherwise 0. */
  readonly progress: number;
  readonly done: boolean;
  readonly failed: boolean;
  /** Human-readable reason when failed is true. */
  readonly reason: string | null;
  /** Milliseconds spent on this action. */
  readonly elapsed: number;
}

declare const IntentBrand: unique symbol;

/**
 * A goal to return from main().
 *
 * Opaque on purpose: construct it only with the helpers on RobotContext so the
 * simulation can validate and schedule it. Returning a forged or mutated
 * Intent has no effect.
 */
interface Intent {
  readonly [IntentBrand]: never;
}

/** The answer from ctx.check: can this intent run right now? */
interface CheckResult {
  /** True when the intent can run now. */
  readonly ok: boolean;
  /** Alias of `ok`, kept for scripts written against the first API. */
  readonly possible: boolean;
  /**
   * "Ok" when possible; otherwise a short blocker such as "out of range",
   * "target busy", "target storage full", "robot full", or "target empty".
   */
  readonly reason: string;
}

interface RobotContext {
  /** Stable id. Also the evaluation order: lower ids are evaluated first. */
  readonly id: ObjectId;

  /** The robot's exact position in world tile units. Frozen. */
  readonly pos: Point;

  /** True while this robot is in the work phase of a timed action. */
  readonly busy: boolean;

  /**
   * The item in the robot's holding slot, or null when its hands are empty.
   * This is the single item shown in the held-item pip. Use has() to count the
   * holding slot plus the separate inventory.
   */
  carrying(): ItemKind | null;

  /**
   * Maximum total items the robot can carry: one holding slot plus inventory
   * spaces added by upgrade modules. The base chassis has no inventory spaces.
   */
  readonly capacity: number;

  /**
   * How far this robot can see, in tiles. A stat of the chassis, not a
   * per-call choice. The hub's larger 40-tile field is separate and applies
   * while the robot stands inside it.
   */
  readonly scanRadius: number;

  /**
   * How far this robot can act from, in tiles, centre to centre. This is one
   * tile width: 1, the distance between orthogonally adjacent square centres;
   * diagonal neighbour centres are √2 tiles away and outside range.
   * Interaction also requires a free adjacent square; the range is a cap, not a
   * replacement for the slot rule.
   */
  readonly interactRadius: number;

  /** null when idle. */
  readonly action: RunningAction | null;

  /**
   * Milliseconds since the world was created. Keeps counting across save and
   * load, so it is a property of the world, not of the session. It advances in
   * discrete steps rather than continuously, so it is not a high-resolution
   * timer — use it for decisions, not for measuring work.
   */
  readonly time: number;

  /**
   * Persistent storage between calls. Serialized with the save.
   * Capped at 1 KB serialized; exceeding the cap halts the robot with an error.
   */
  memory: Record<string, unknown>;

  /**
   * Appends to this robot's log panel with a simulation-time prefix. Strings
   * print as-is; other values print as indented JSON. Rate-limited to 20 lines
   * per second.
   */
  log(value: unknown): void;

  /** Seeded PRNG. The same save always produces the same sequence. */
  random(): number;

  /** True when the holding slot plus inventory hold at least n of the item. */
  has(item: ItemKind, n: number): boolean;

  /**
   * Every object of the given kind within ctx.scanRadius or, while the robot
   * is inside the hub's 40-tile field, anywhere in that field; nearest first.
   * Takes a WorldKind, so item kinds are rejected at compile time. The kind
   * argument also decides the shape of each hit's `data`. `scan("plan")`
   * returns only plans, with the planned building in `data.kind`.
   * Empty array when nothing is in range. Excludes the scanning robot.
   */
  scan<K extends WorldKind>(kind: K): ScanHit<K>[];

  /**
   * True when the robot stands in an entirely free square adjacent to the
   * point's square and its centre is within ctx.interactRadius (one tile width)
   * of that square's centre. That is the same test the executor applies
   * before doMine(), doPut(), doTake(), doConstruct(), or doStop() will run. It does not
   * test whether the target tile is busy; inspect the scan hit's data.busy for
   * that. A single-tile structure has four orthogonal approach squares but only
   * one busy flag, so one robot interacts at a time. Returns false for a point
   * outside the map.
   */
  isInRange(point: Point): boolean;

  /** Euclidean distance from the robot's centre to the point, in tiles. */
  distanceTo(point: Point): number;

  // --- Commands -----------------------------------------------------------
  // Each returns an Intent. Re-returning the same target is a no-op, so a
  // command keeps running until it completes, fails, or is replaced.
  //
  // Commands are atomic: none walks toward its target. If the target is out of
  // interaction range the command fails with "out of range"; call doMoveTo first.
  // Use check() to test an intent without issuing it.

  /**
   * Tests an intent against the current world without issuing it. `null` means
   * "no action" and is always Ok. The check uses the same rules as the executor,
   * including range, materials, hands, capacity, target busy, and plan state.
   * `ok` is true when the intent can run; otherwise `reason` names the blocker.
   */
  check(intent: Intent | null): CheckResult;

  /** Stand still for a number of milliseconds, rounded up to a sim step. */
  doWait(ms: number): Intent;

  /**
   * Walk to an exact point. Robots move continuously, so the robot stops where
   * you asked. Integer coordinates are exactly the centres of squares; a
   * fractional point stops inside or between squares. Fails if unreachable.
   * Other robots never block it; a crowd only slows it down.
   */
  doMoveTo(point: Point): Intent;

  /**
   * Mine a resource you are already in range of. Requires the robot to stand in
   * an entirely free square adjacent to the vein and within one tile width of
   * its nearest covered centre; otherwise it fails with "out of range" and the
   * robot does not move. Use isInRange to check first. Extracts as much as fits
   * in the holding slot and inventory. Fails if the robot is full or the
   * resource is exhausted.
   */
  doMine(id: ObjectId): Intent;

  /**
   * Insert carried items into a structure already in interaction range. Omit
   * `item` to put every carried item the target accepts; items it does not
   * accept stay in the robot. `n` defaults to all carried units. Coal goes to
   * the fuel slot. Fails outside range or when the structure is full.
   */
  doPut(id: ObjectId, item?: ItemKind, n?: number): Intent;

  /**
   * Withdraw up to n (default: as much as fits) from a structure or plan in
   * range. Storage uses its contents, producers use their output buffer, and a
   * plan uses the materials delivered to it.
   */
  doTake(id: ObjectId, item: ItemKind, n?: number): Intent;

  /**
   * Place a construction plan at the square containing the point, or build a
   * robot directly from carried items. Plans are free to place; supplying their
   * exact build cost and then calling doConstruct finishes them. Assembler plans
   * require a recipe.
   */
  doBuild(kind: BuildKind, point: Point, recipe?: RecipeId): Intent;

  /**
   * Finish a fully supplied construction plan in interaction range. Requires a
   * free adjacent square within one tile width of the plan; fails while the
   * plan is missing materials or the robot is out of range.
   */
  doConstruct(id: ObjectId): Intent;

  /**
   * Hand-craft a recipe. The robot must reach every input through its holding
   * slot, its inventory, or storage containers adjacent to its free square and
   * within one tile width. Its hands must be empty or holding one of the
   * recipe inputs. The finished
   * product ends up in the holding slot; multi-unit output overflows into free
   * inventory space. Hand-crafting ignores station and fuel requirements;
   * assemblers remain the automated option.
   */
  doCraft(recipe: RecipeId): Intent;

  /**
   * Set the pattern of a workbench in interaction range. The item must have a
   * recipe; only one pattern can be set per workbench. Changing the pattern
   * keeps any resources already delivered.
   */
  doSetPattern(id: ObjectId, item: ItemKind): Intent;

  /**
   * Craft the workbench's current pattern from the resources delivered to it.
   * The recursive base resources must be present in the bench, and the robot
   * must have room for the product. Crafting takes one second per recursive
   * base-resource item; coal is never counted.
   */
  doCraftAt(id: ObjectId): Intent;

  /**
   * Stop another robot. Your robot must stand in an entirely free square
   * adjacent to the target and within one tile width. The target's script and
   * any manual orders stop immediately; its path and current action are
   * cleared. Its log gets a timestamped line naming your robot and the optional
   * message. Stopping a robot that is already stopped does nothing. Fails with
   * `"no target"` for an invalid id or your own robot, and `"out of range"`
   * otherwise.
   */
  doStop(id: ObjectId, message?: string): Intent;

  /**
   * Stop this robot with a script error carrying the message. The robot's
   * status becomes Stopped, the message appears in its robot selection view,
   * and the hub selection view lists it. Use this for unrecoverable states the
   * player should investigate. This function never returns.
   */
  error(message: string): never;
}

/**
 * The signature the exported entry point must satisfy. The engine reports a
 * deploy error naming the mismatch if `main` does not conform.
 */
type ScriptMain = (ctx: RobotContext) => Intent | null;
