import {
  ITEM_KINDS,
  HUB_SCAN_RADIUS,
  SCAN_RADIUS,
  STRUCTURE_DEFS_BY_KIND,
  addItem,
  canAfford,
  emptyInventory,
  inventoryCovers,
  isStorageKind,
  nextRobotName,
  workbenchRequirements,
  type Inventory,
  type ItemKind,
  type RecipeId,
  type StructureKind,
} from "../content";
import {
  ACTION_NONE,
  PHASE_DONE,
  PHASE_FAILED,
  TICK_MS,
  actionLabel,
  reasonLabel,
} from "./protocol";
import type { ScriptErrorState, ScriptRobotState } from "./protocol";
import type { OreVein, Structure, World } from "./world";
import { hexCenter, hexTileAt } from "./hex";
import {
  createContext,
  type CheckResult,
  type ScriptHost,
  type TilePoint,
} from "../vm/context";
import { ModuleInstance, type RunOutcome } from "../vm/interpreter";
import { compileProgram, type ScriptDiagnostic } from "../vm/validate";
import {
  ScriptIntent,
  ScriptObject,
  ScriptArray,
  freezeValue,
  frozenObject,
  type IntentOp,
  type ScriptValue,
} from "../vm/value";

/** Resource ids are offset so they never collide with robot or structure ids. */
export const RESOURCE_ID_BASE = 1_000_000;

/** The compile outcome of one deploy request. */
export type ScriptStatus = "running" | "stopped" | "controlled";

/** The outcome of compiling and starting one or more robot scripts. */
export interface ScriptResult {
  ok: boolean;
  errors: ScriptDiagnostic[];
  applied: number[];
}

/** The default program every robot starts with, before the player edits it. */
export const EMPTY_SCRIPT = `export function main(ctx: RobotContext): Intent | null {
  return null;
}`;

/** Per-robot script state, including its private module instance. */
interface RobotScript {
  source: string;
  instance: ModuleInstance | null;
  status: ScriptStatus;
  error: ScriptDiagnostic | null;
  line: number;
  steps: number;
  outcome: RunOutcome | null;
  /** Retained log history, including ctx.log, intents, and external notices. */
  logs: string[];
  /** Clears the retained log before each main call when true. */
  keepOnlyRecent: boolean;
  /** Records the intent returned by main as a log line when true. */
  logIntent: boolean;
}

/** Serialized script state for save files. */
export interface ScriptSave {
  robots: Array<{
    id: number;
    name: string;
    source: string;
    status: ScriptStatus;
    memory: unknown;
    globals: Record<string, unknown>;
    randomState: number;
  }>;
}

/**
 * Owns one script per robot in the simulation worker. A script only runs while
 * its robot is Running; manual orders switch the robot to Controlled and then
 * Stopped. Each evaluation reads a frozen snapshot and returns an intent.
 */
export class ScriptRuntime {
  private readonly robots = new Map<number, RobotScript>();
  private readonly names = new Map<number, string>();

  /** Creates a stopped default script for every starting robot. */
  initRobots(count: number): void {
    for (let id = 0; id < count; id += 1) {
      this.ensure(id);
    }
    for (let id = 0; id < count; id += 1) {
      this.assignName(id);
    }
  }

  /** Creates a stopped default script for a newly built robot. */
  initRobot(id: number): void {
    this.ensure(id);
    this.assignName(id);
  }

  /** Compiles and starts one program on the requested robots. */
  deploy(
    ids: readonly number[],
    source: string,
    name: string,
    seed: number
  ): ScriptResult {
    const result = compileProgram(source, name);
    const applied: number[] = [];
    if (result.program === null) {
      for (const id of ids) {
        if (!Number.isInteger(id) || id < 0) {
          continue;
        }
        const script = this.ensure(id);
        script.source = source;
        script.status = "stopped";
        script.error = result.diagnostics[0] ?? null;
        script.line = script.error?.line ?? 0;
        script.steps = 0;
        script.outcome = null;
        script.logs = [];
      }
      return { ok: false, errors: result.diagnostics, applied };
    }

    for (const id of ids) {
      if (!Number.isInteger(id) || id < 0) {
        continue;
      }
      const script = this.ensure(id);
      const memory = script.instance?.serializeMemory();
      const instance = new ModuleInstance(
        result.program,
        seed ^ (id * 0x9e3779b1),
        memory
      );
      script.source = source;
      script.instance = instance;
      script.status = instance.error === null ? "running" : "stopped";
      script.error = instance.error;
      script.line = 0;
      script.steps = 0;
      script.outcome = null;
      script.logs = [];
      applied.push(id);
    }

    return { ok: true, errors: [], applied };
  }

  /** Compiles and starts one robot's current script. */
  run(id: number, source: string, seed: number): ScriptResult {
    const script = this.ensure(id);
    script.source = source;
    const result = compileProgram(source, this.fileOf(id));
    if (result.program === null) {
      script.status = "stopped";
      script.error = result.diagnostics[0] ?? null;
      script.line = script.error?.line ?? 0;
      script.steps = 0;
      script.outcome = null;
      script.logs = [];
      return { ok: false, errors: result.diagnostics, applied: [] };
    }

    const memory = script.instance?.serializeMemory();
    const instance = new ModuleInstance(
      result.program,
      seed ^ (id * 0x9e3779b1),
      memory
    );
    script.instance = instance;
    script.status = instance.error === null ? "running" : "stopped";
    script.error = instance.error;
    script.line = 0;
    script.steps = 0;
    script.outcome = null;
    script.logs = [];
    return { ok: true, errors: [], applied: [id] };
  }

  /** Stops polling a robot's script without discarding its source or memory. */
  stop(id: number): void {
    this.ensure(id).status = "stopped";
  }

  /** Appends an external notice to one robot's retained log. */
  notice(id: number, message: string): void {
    this.ensure(id).logs.push(message);
  }

  /** Updates how one robot retains ctx.log output and records intents. */
  setLogOptions(
    id: number,
    keepOnlyRecent: boolean,
    logIntent: boolean
  ): void {
    const script = this.ensure(id);
    script.keepOnlyRecent = keepOnlyRecent;
    script.logIntent = logIntent;
  }

  /** Clears one robot's retained log history. */
  clearLog(id: number): void {
    this.ensure(id).logs = [];
  }

  /** Marks a robot as manually controlled until its order finishes. */
  controlled(id: number): void {
    this.ensure(id).status = "controlled";
  }

  /**
   * Stores an edited draft. A running script stops immediately so the new code
   * is not polled until the player presses Run again. Returns true when an edit
   * stopped a running script.
   */
  write(id: number, source: string): boolean {
    const script = this.ensure(id);
    if (script.source === source) {
      return false;
    }
    script.source = source;
    if (script.status === "running") {
      script.status = "stopped";
      return true;
    }
    script.error = null;
    script.line = 0;
    return false;
  }

  /** True when a robot is actively polling its script. */
  isRunning(id: number): boolean {
    return this.robots.get(id)?.status === "running";
  }

  /** Current run state for one robot. */
  statusOf(id: number): ScriptStatus {
    return this.robots.get(id)?.status ?? "stopped";
  }

  /** Current source for one robot, including unsaved editor drafts. */
  sourceOf(id: number): string {
    return this.robots.get(id)?.source ?? EMPTY_SCRIPT;
  }

  /** File name shown for one robot's script. */
  fileOf(id: number): string {
    return `${this.nameOf(id)}.ts`;
  }

  /** Stable numeric state for the deterministic world hash. */
  statusCodeOf(id: number): number {
    const status = this.statusOf(id);
    return status === "running" ? 1 : status === "controlled" ? 2 : 0;
  }

  /** Number of robots currently polling their scripts. */
  runningCount(): number {
    let count = 0;
    for (const script of this.robots.values()) {
      if (script.status === "running") {
        count += 1;
      }
    }
    return count;
  }

  /** Per-robot PRNG state, used by the deterministic world hash. */
  randomStateOf(id: number): number {
    return this.robots.get(id)?.instance?.randomState ?? 0;
  }

  /** Serialized memory length, a cheap fingerprint for the world hash. */
  memorySizeOf(id: number): number {
    const script = this.robots.get(id);
    if (script === undefined || script.instance === null) {
      return 0;
    }
    try {
      return JSON.stringify(script.instance.serializeMemory()).length;
    } catch {
      return -1;
    }
  }

  /** Sets a display name for one robot, clamped to a friendly length. */
  setName(id: number, name: string): void {
    this.names.set(id, name.slice(0, 40));
  }

  /** Returns a robot's display name, or its numeric id when unnamed. */
  nameOf(id: number): string {
    return this.names.get(id) ?? `robot ${id}`;
  }

  /** Gives a new robot the first human name not used by another robot. */
  private assignName(id: number): void {
    if (this.names.has(id)) {
      return;
    }
    const used = new Set<string>();
    for (const otherId of this.robots.keys()) {
      if (otherId !== id) {
        used.add(this.nameOf(otherId));
      }
    }
    this.names.set(id, nextRobotName(used));
  }

  /** Creates a stopped default script entry for one robot when missing. */
  private ensure(id: number): RobotScript {
    let script = this.robots.get(id);
    if (script === undefined) {
      script = {
        source: EMPTY_SCRIPT,
        instance: null,
        status: "stopped",
        error: null,
        line: 0,
        steps: 0,
        outcome: null,
        logs: [],
        keepOnlyRecent: true,
        logIntent: true,
      };
      this.robots.set(id, script);
    }
    return script;
  }

  /**
   * Evaluates every running script in ascending id order. Stopped and manually
   * controlled robots are never polled.
   */
  evaluate(
    world: World,
    checkIntent: (id: number, intent: IntentOp) => CheckResult,
    inRange: (world: World, id: number, x: number, y: number) => boolean,
    tileBusy: (world: World, x: number, y: number) => boolean
  ): Array<{ id: number; intent: ScriptIntent }> {
    const intents: Array<{ id: number; intent: ScriptIntent }> = [];
    for (let id = 0; id < world.robots.count; id += 1) {
      const script = this.robots.get(id);
      if (
        script === undefined ||
        script.status !== "running" ||
        script.instance === null ||
        script.instance.error !== null
      ) {
        continue;
      }
      if (script.keepOnlyRecent) {
        script.logs = [];
      }
      const host = this.makeHost(
        world,
        id,
        script.instance,
        checkIntent,
        inRange,
        tileBusy
      );
      const context = createContext(host);
      const outcome = script.instance.run(context);
      if (script.logIntent && outcome.intent !== null) {
        script.instance.pushLog(
          `[${(world.time / 1000).toFixed(1)}s] ${String(outcome.intent)}`,
          world.tick
        );
      }
      outcome.logs = [...script.instance.logs];
      script.logs.push(...outcome.logs);
      script.outcome = outcome;
      script.error = outcome.error;
      script.line = outcome.line;
      script.steps = outcome.steps;
      if (outcome.error !== null || outcome.halted) {
        script.status = "stopped";
      }
      if (outcome.intent !== null) {
        intents.push({ id, intent: outcome.intent });
      }
    }
    return intents;
  }

  /** Lists every robot currently stopped by a script error. */
  errorStates(world: World): ScriptErrorState[] {
    const result: ScriptErrorState[] = [];
    for (const [id, script] of this.robots) {
      if (script.status !== "stopped" || script.error === null) {
        continue;
      }
      if (!Number.isInteger(id) || id < 0 || id >= world.robots.count) {
        continue;
      }
      result.push({
        id,
        name: this.nameOf(id),
        x: world.robots.x[id],
        y: world.robots.y[id],
        message: script.error.message,
      });
    }
    return result.sort((a, b) => a.id - b.id);
  }

  /** Builds the inspector payload for the requested robots. */
  states(ids: readonly number[]): ScriptRobotState[] {    const result: ScriptRobotState[] = [];
    for (const id of ids) {
      const script = this.robots.get(id);
      if (script === undefined) {
        continue;
      }
      result.push({
        id,
        name: this.nameOf(id),
        file: this.fileOf(id),
        source: script.source,
        status: script.status,
        error: script.error,
        line: script.line,
        logs: [...script.logs],
        keepOnlyRecent: script.keepOnlyRecent,
        logIntent: script.logIntent,
        memory: script.instance?.serializeMemory() ?? {},
        steps: script.steps,
      });
    }
    return result;
  }

  /** Serializes every robot's script, draft source, and run state. */
  save(): ScriptSave {
    const robots: ScriptSave["robots"] = [];
    for (const [id, script] of this.robots) {
      robots.push({
        id,
        name: this.nameOf(id),
        source: script.source,
        status: script.status,
        memory: script.instance?.serializeMemory() ?? {},
        globals: script.instance?.serializeGlobals() ?? {},
        randomState: script.instance?.randomState ?? 0,
      });
    }
    return { robots };
  }

  /** Restores per-robot sources and, when trusted, running instances. */
  restore(save: ScriptSave, seed: number, activeScripts = true): void {
    this.robots.clear();
    this.names.clear();
    for (const entry of save.robots) {
      if (entry.name !== `robot ${entry.id}`) {
        this.names.set(entry.id, entry.name);
      }
      const script = this.ensure(entry.id);
      script.source = entry.source;
      script.status = activeScripts ? entry.status : "stopped";
      script.instance = null;
      script.error = null;
      script.line = 0;
      script.steps = 0;
      script.outcome = null;

      if (!activeScripts || entry.status !== "running") {
        continue;
      }
      const result = compileProgram(entry.source, this.fileOf(entry.id));
      if (result.program === null) {
        script.status = "stopped";
        script.error = result.diagnostics[0] ?? null;
        script.line = script.error?.line ?? 0;
        continue;
      }
      const instance = new ModuleInstance(
        result.program,
        seed ^ (entry.id * 0x9e3779b1),
        entry.memory,
        entry.globals
      );
      instance.randomState = entry.randomState >>> 0;
      script.instance = instance;
      script.error = instance.error;
      script.status = instance.error === null ? "running" : "stopped";
    }
    // Older saves used `robot N`; give those robots a human name too.
    for (const entry of save.robots) {
      this.assignName(entry.id);
    }
  }

  /** Builds the host adapter for one robot evaluation. */
  private makeHost(
    world: World,
    id: number,
    instance: ModuleInstance,
    checkIntent: (id: number, intent: IntentOp) => CheckResult,
    inRange: (world: World, id: number, x: number, y: number) => boolean,
    tileBusy: (world: World, x: number, y: number) => boolean
  ): ScriptHost {
    const robots = world.robots;
    return {
      id,
      x: robots.x[id],
      y: robots.y[id],
      busy: robots.busy[id] === 1,
      capacity: robots.capacity(id),
      time: world.time,
      memory: instance.memory,
      random: () => instance.nextRandom(),
      log: (message: string) =>
        instance.pushLog(
          `[${(world.time / 1000).toFixed(1)}s] ${message}`,
          world.tick
        ),
      heldItem: () => robots.heldItem(id),
      count: (item: ItemKind) => robots.carried(id, item),
      scan: (kind: string) => scanWorld(world, id, kind, tileBusy),
      structureTile: (targetId: number) => {
        const structure = structureById(world, targetId);
        return structure === null ? null : { x: structure.x, y: structure.y };
      },
      resourceTile: (targetId: number) => oreTile(world, id, targetId),
      robotTile: (targetId: number) => {
        if (!Number.isInteger(targetId) || targetId < 0 || targetId >= robots.count) {
          return null;
        }
        return hexTileAt(robots.x[targetId], robots.y[targetId]);
      },
      isInRange: (x: number, y: number) => {
        const tile = hexTileAt(x, y);
        return inRange(world, id, tile.x, tile.y);
      },
      action: () => actionSnapshot(world, id),
      distanceTo: (x: number, y: number) => distanceToPoint(world, id, x, y),
      intent: (op: IntentOp) => new ScriptIntent(op),
      check: (op: IntentOp) => checkIntent(id, op),
    };
  }
}

/** Finds a structure by its stable id. */
function structureById(world: World, id: number): Structure | null {
  for (const structure of world.structures) {
    if (structure.id === id) {
      return structure;
    }
  }
  return null;
}

/** Returns the tile of an ore vein nearest to the robot. */
function nearestOreTile(world: World, id: number, ore: OreVein): TilePoint {
  let best = ore.tiles[0];
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const tile of ore.tiles) {
    const center = hexCenter(tile.x, tile.y);
    const dx = world.robots.x[id] - center.x;
    const dy = world.robots.y[id] - center.y;
    const distance = dx * dx + dy * dy;
    if (distance < bestDistance) {
      bestDistance = distance;
      best = tile;
    }
  }
  return best;
}

/** Returns the covered tile of a structure nearest to the robot. */
function nearestStructureTile(
  world: World,
  id: number,
  structure: Structure
): TilePoint {
  let best = structure.tiles[0];
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const tile of structure.tiles) {
    const center = hexCenter(tile.x, tile.y);
    const dx = world.robots.x[id] - center.x;
    const dy = world.robots.y[id] - center.y;
    const distance = dx * dx + dy * dy;
    if (distance < bestDistance) {
      bestDistance = distance;
      best = tile;
    }
  }
  return best;
}

/** Resolves a scan resource id back into its nearest ore tile. */
function oreTile(
  world: World,
  robotId: number,
  id: number
): TilePoint | null {
  const oreId = id - RESOURCE_ID_BASE;
  if (!Number.isInteger(oreId) || oreId <= 0) {
    return null;
  }
  const ore = world.ores.find((entry) => entry.id === oreId);
  return ore === undefined ? null : nearestOreTile(world, robotId, ore);
}

/** Rounds a distance to the four-decimal grid scripts see. */
function quantizeDistance(distance: number): number {
  return Math.round(distance * 10000) / 10000;
}

/** Quantized centre-to-point distance used for every script-visible range. */
function distanceToPoint(world: World, id: number, x: number, y: number): number {
  const dx = world.robots.x[id] - x;
  const dy = world.robots.y[id] - y;
  return quantizeDistance(Math.sqrt(dx * dx + dy * dy));
}

const SCAN_RADIUS_SQ = SCAN_RADIUS * SCAN_RADIUS;
const HUB_SCAN_RADIUS_SQ = HUB_SCAN_RADIUS * HUB_SCAN_RADIUS;

interface ScanRanges {
  hubX: number;
  hubY: number;
  hubActive: boolean;
  /** True when the robot's own disc is wholly inside the hub's field. */
  robotCovered: boolean;
}

/**
 * Precomputes the robot's own scan disc and the hub field for one scan. The
 * hub is fixed at the map centre, so no structure lookup is needed.
 */
function scanRanges(world: World, id: number): ScanRanges {
  const hub = hexCenter(
    Math.floor(world.terrain.width / 2),
    Math.floor(world.terrain.height / 2)
  );
  const dx = world.robots.x[id] - hub.x;
  const dy = world.robots.y[id] - hub.y;
  const distance = Math.sqrt(dx * dx + dy * dy);
  const hubActive = distance <= HUB_SCAN_RADIUS;
  return {
    hubX: hub.x,
    hubY: hub.y,
    hubActive,
    robotCovered: hubActive && distance + SCAN_RADIUS <= HUB_SCAN_RADIUS,
  };
}

/**
 * Returns the robot distance when a point is in the robot's own scan disc or,
 * while the robot stands in the hub field, anywhere in that field. When the
 * robot disc is fully covered, the hub test runs first so points outside the
 * larger field never pay for a robot-distance calculation.
 */
function scanDistance(
  world: World,
  id: number,
  x: number,
  y: number,
  ranges: ScanRanges
): number | null {
  const robots = world.robots;
  if (ranges.robotCovered) {
    const hx = x - ranges.hubX;
    const hy = y - ranges.hubY;
    if (hx * hx + hy * hy > HUB_SCAN_RADIUS_SQ) {
      return null;
    }
    const dx = robots.x[id] - x;
    const dy = robots.y[id] - y;
    return quantizeDistance(Math.sqrt(dx * dx + dy * dy));
  }

  const dx = robots.x[id] - x;
  const dy = robots.y[id] - y;
  const robotDistanceSq = dx * dx + dy * dy;
  if (robotDistanceSq <= SCAN_RADIUS_SQ) {
    return quantizeDistance(Math.sqrt(robotDistanceSq));
  }
  if (!ranges.hubActive) {
    return null;
  }
  const hx = x - ranges.hubX;
  const hy = y - ranges.hubY;
  if (hx * hx + hy * hy > HUB_SCAN_RADIUS_SQ) {
    return null;
  }
  return quantizeDistance(Math.sqrt(robotDistanceSq));
}

/** Checks the nearest covered tile against the combined scan range. */
function scannedTile(
  world: World,
  id: number,
  tile: TilePoint,
  ranges: ScanRanges
): {
  tile: TilePoint;
  point: { x: number; y: number };
  distance: number;
} | null {
  const point = hexCenter(tile.x, tile.y);
  const distance = scanDistance(world, id, point.x, point.y, ranges);
  return distance === null ? null : { tile, point, distance };
}

/** Scans robots, structures, and resource tiles within the robot's radius. */
function scanWorld(
  world: World,
  id: number,
  kind: string,
  tileBusy: (world: World, x: number, y: number) => boolean
): ScriptArray {
  const hits: Array<{
    id: number;
    kind: string;
    point: { x: number; y: number };
    distance: number;
    data: ScriptValue;
  }> = [];
  const robots = world.robots;
  const ranges = scanRanges(world, id);

  if (kind === "plan") {
    for (const structure of world.structures) {
      if (!structure.plan) {
        continue;
      }
      const hit = scannedTile(
        world,
        id,
        nearestStructureTile(world, id, structure),
        ranges
      );
      if (hit === null) {
        continue;
      }
      hits.push({
        id: structure.id,
        kind,
        point: hit.point,
        distance: hit.distance,
        data: planData(
          structure,
          tileBusy(world, hit.tile.x, hit.tile.y)
        ),
      });
    }
  } else if (kind === "robot") {
    for (let other = 0; other < robots.count; other += 1) {
      if (other === id) {
        continue;
      }
      const point = { x: robots.x[other], y: robots.y[other] };
      const distance = scanDistance(world, id, point.x, point.y, ranges);
      if (distance === null) {
        continue;
      }
      hits.push({
        id: other,
        kind,
        point,
        distance,
        data: robotData(world, other),
      });
    }
  } else if (
    kind === "iron_vein" ||
    kind === "copper_vein" ||
    kind === "coal_vein" ||
    kind === "stone_vein"
  ) {
    for (const ore of world.ores) {
      if (ore.kind !== kind) {
        continue;
      }
      const hit = scannedTile(
        world,
        id,
        nearestOreTile(world, id, ore),
        ranges
      );
      if (hit === null) {
        continue;
      }
      hits.push({
        id: RESOURCE_ID_BASE + ore.id,
        kind,
        point: hit.point,
        distance: hit.distance,
        data: frozenObject([
          ["amount", ore.amount],
          ["max", ore.max],
          ["busy", tileBusy(world, hit.tile.x, hit.tile.y)],
        ]),
      });
    }
  } else {
    for (const structure of world.structures) {
      if (structure.kind !== kind) {
        continue;
      }
      const hit = scannedTile(
        world,
        id,
        nearestStructureTile(world, id, structure),
        ranges
      );
      if (hit === null) {
        continue;
      }
      hits.push({
        id: structure.id,
        kind,
        point: hit.point,
        distance: hit.distance,
        data: structureData(
          structure,
          tileBusy(world, hit.tile.x, hit.tile.y)
        ),
      });
    }
  }

  hits.sort((a, b) => (a.distance !== b.distance ? a.distance - b.distance : a.id - b.id));
  const result = new ScriptArray(
    hits.map((hit) =>
      frozenObject([
        ["id", hit.id],
        ["kind", hit.kind],
        ["pos", frozenObject([["x", hit.point.x], ["y", hit.point.y]])],
        ["distance", hit.distance],
        ["data", hit.data],
      ])
    )
  );
  return freezeValue(result) as ScriptArray;
}

/** Returns the exact build-cost inventory for a structure kind. */
function requiredInventory(kind: StructureKind): Inventory {
  const required = emptyInventory();
  const cost = STRUCTURE_DEFS_BY_KIND[kind].cost;
  for (const item of ITEM_KINDS) {
    addItem(required, item, cost[item] ?? 0);
  }
  return required;
}

/** Builds the frozen `data` object for a construction-plan hit. */
function planData(structure: Structure, busy: boolean): ScriptObject {
  const required = requiredInventory(structure.kind);
  const complete = canAfford(
    structure.input,
    STRUCTURE_DEFS_BY_KIND[structure.kind].cost
  );
  return frozenObject([
    ["kind", structure.kind],
    ["required", inventoryArray(required)],
    ["stored", inventoryArray(structure.input)],
    ["complete", complete],
    ["busy", busy],
  ]);
}

/** Builds the frozen `data` object for a structure hit. */
function structureData(structure: Structure, busy: boolean): ScriptObject {
  if (structure.kind === "workbench" && !structure.plan) {
    const required = workbenchRequirements(structure.recipe);
    return frozenObject([
      ["input", inventoryArray(structure.input)],
      ["output", inventoryArray(structure.output)],
      ["fuel", structure.fuel],
      ["progress", structure.progress],
      ["pattern", structure.recipe],
      ["recipe", structure.recipe],
      ["busy", busy],
      ["plan", false],
      [
        "complete",
        structure.recipe !== null &&
          inventoryCovers(structure.input, required),
      ],
      ["required", inventoryArray(required)],
      ["stored", inventoryArray(structure.input)],
    ]);
  }
  const required = requiredInventory(structure.kind);
  const complete =
    !structure.plan ||
    canAfford(
      structure.input,
      STRUCTURE_DEFS_BY_KIND[structure.kind].cost
    );
  const planFields = [
    ["plan", structure.plan],
    ["complete", complete],
    ["required", inventoryArray(required)],
    ["stored", inventoryArray(structure.input)],
  ] as const;
  if (isStorageKind(structure.kind)) {
    return frozenObject([
      ["contents", inventoryArray(structure.input)],
      ["capacity", STRUCTURE_DEFS_BY_KIND[structure.kind].capacity],
      ["busy", busy],
      ...planFields,
    ]);
  }
  return frozenObject([
    ["input", inventoryArray(structure.input)],
    ["output", inventoryArray(structure.output)],
    ["fuel", structure.fuel],
    ["progress", structure.progress],
    ["recipe", structure.recipe],
    ["pattern", null],
    ["busy", busy],
    ...planFields,
  ]);
}

/** Builds the frozen `data` object for a robot hit. */
function robotData(world: World, id: number): ScriptObject {
  const robots = world.robots;
  const carrying: Inventory = [];
  for (const item of ITEM_KINDS) {
    addItem(carrying, item, robots.carried(id, item));
  }
  return frozenObject([
    ["carrying", inventoryArray(carrying)],
    ["capacity", robots.capacity(id)],
    ["busy", robots.busy[id] === 1],
  ]);
}

/** Converts a sparse inventory into a frozen array of item stacks. */
function inventoryArray(inventory: Inventory): ScriptArray {
  const result = new ScriptArray(
    inventory.map((entry) =>
      frozenObject([
        ["item", entry.item],
        ["count", entry.count],
      ])
    )
  );
  result.frozen = true;
  return result;
}

/** Builds the read-only description of the robot's current action. */
function actionSnapshot(world: World, id: number): ScriptObject | null {
  const action = world.robots.action[id];
  if (action === ACTION_NONE) {
    return null;
  }
  const phase = world.robots.actionPhase[id];
  return frozenObject([
    ["kind", actionLabel(action)],
    ["progress", Math.max(0, Math.min(1, world.robots.actionProgress[id]))],
    ["done", phase === PHASE_DONE],
    ["failed", phase === PHASE_FAILED],
    ["reason", phase === PHASE_FAILED ? reasonLabel(world.robots.actionReason[id]).toLowerCase() : null],
    [
      "elapsed",
      Math.max(0, world.tick - world.robots.actionStartTick[id]) * TICK_MS,
    ],
  ]);
}

/** Re-exported so tests can hold a project-typed handle. */
export type { StructureKind, RecipeId };
