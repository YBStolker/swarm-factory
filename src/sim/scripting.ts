import {
  INTERACT_RADIUS,
  ITEM_INDEX,
  ITEM_KINDS,
  SCAN_RADIUS,
  STRUCTURE_DEFS_BY_KIND,
  isStorageKind,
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
import type { ScriptRobotState } from "./protocol";
import type { Structure, World } from "./world";
import { resourceKindAt } from "./terrain";
import { hexCenter, hexTileAt } from "./hex";
import {
  createContext,
  type CheckResult,
  type ScriptHost,
  type TilePoint,
} from "../vm/context";
import { ModuleInstance, type RunOutcome } from "../vm/interpreter";
import { compileProgram, type CompiledProgram, type ScriptDiagnostic } from "../vm/validate";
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
export interface DeployResult {
  ok: boolean;
  errors: ScriptDiagnostic[];
  applied: number[];
  programId: number | null;
  name: string;
}

/** One compiled program shared by every robot that was deployed with it. */
interface ProgramEntry {
  id: number;
  name: string;
  source: string;
  program: CompiledProgram;
}

/** Per-robot script state, including its private module instance. */
interface RobotScript {
  programId: number;
  instance: ModuleInstance;
  error: ScriptDiagnostic | null;
  line: number;
  steps: number;
  outcome: RunOutcome | null;
}

/** Serialized script state for save files and program libraries. */
export interface ScriptSave {
  nextProgramId: number;
  programs: Array<{ id: number; name: string; source: string }>;
  robots: Array<{
    id: number;
    programId: number;
    name: string;
    memory: unknown;
    globals: Record<string, unknown>;
    randomState: number;
  }>;
}

/**
 * Owns player scripts in the simulation worker. Programs are compiled once and
 * instantiated per robot; each evaluation reads a frozen snapshot and returns
 * an intent that the world applies in id order.
 */
export class ScriptRuntime {
  private readonly programs = new Map<number, ProgramEntry>();
  private readonly robots = new Map<number, RobotScript>();
  private readonly names = new Map<number, string>();
  private nextProgramId = 1;

  /** Compiles and deploys one program to the requested robots. */
  deploy(
    ids: readonly number[],
    source: string,
    name: string,
    seed: number
  ): DeployResult {
    const result = compileProgram(source, name);
    if (result.program === null) {
      return {
        ok: false,
        errors: result.diagnostics,
        applied: [],
        programId: null,
        name,
      };
    }

    const programId = this.nextProgramId;
    this.nextProgramId += 1;
    this.programs.set(programId, {
      id: programId,
      name,
      source,
      program: result.program,
    });

    const applied: number[] = [];
    for (const id of ids) {
      if (!Number.isInteger(id) || id < 0) {
        continue;
      }
      const previous = this.robots.get(id);
      const memory = previous?.instance.serializeMemory();
      const instance = new ModuleInstance(
        result.program,
        seed ^ (id * 0x9e3779b1),
        memory
      );
      this.robots.set(id, {
        programId,
        instance,
        error: instance.error,
        line: 0,
        steps: 0,
        outcome: null,
      });
      applied.push(id);
    }

    return { ok: true, errors: [], applied, programId, name };
  }

  /** Removes scripts from robots, halting their module instances. */
  detach(ids: readonly number[]): void {
    for (const id of ids) {
      this.robots.delete(id);
    }
  }

  /** True when a robot has a deployed program. */
  hasProgram(id: number): boolean {
    return this.robots.has(id);
  }

  /** Number of robots with a deployed program. */
  programmedCount(): number {
    return this.robots.size;
  }

  /** Program id assigned to a robot, or 0 when it has no program. */
  programIdOf(id: number): number {
    return this.robots.get(id)?.programId ?? 0;
  }

  /** Per-robot PRNG state, used by the deterministic world hash. */
  randomStateOf(id: number): number {
    return this.robots.get(id)?.instance.randomState ?? 0;
  }

  /** Serialized memory length, a cheap fingerprint for the world hash. */
  memorySizeOf(id: number): number {
    const script = this.robots.get(id);
    if (script === undefined) {
      return 0;
    }
    try {
      return JSON.stringify(script.instance.serializeMemory()).length;
    } catch {
      return -1;
    }
  }

  /** Returns the program name assigned to a robot, or null. */
  programName(id: number): string | null {
    const script = this.robots.get(id);
    if (script === undefined) {
      return null;
    }
    return this.programs.get(script.programId)?.name ?? null;
  }

  /** Sets a display name for one robot, clamped to a friendly length. */
  setName(id: number, name: string): void {
    this.names.set(id, name.slice(0, 40));
  }

  /** Returns a robot's display name, or its numeric id when unnamed. */
  nameOf(id: number): string {
    return this.names.get(id) ?? `robot ${id}`;
  }

  /**
   * Evaluates every robot with a program in ascending id order. Robots for
   * which `shouldRun` returns false are skipped, so manual orders can pause
   * automation without resetting script memory or state.
   */
  evaluate(
    world: World,
    checkIntent: (id: number, intent: IntentOp) => CheckResult,
    shouldRun?: (id: number) => boolean
  ): Array<{ id: number; intent: ScriptIntent }> {
    const intents: Array<{ id: number; intent: ScriptIntent }> = [];
    for (let id = 0; id < world.robots.count; id += 1) {
      const script = this.robots.get(id);
      if (script === undefined || script.instance.error !== null) {
        continue;
      }
      if (shouldRun !== undefined && !shouldRun(id)) {
        continue;
      }
      const host = this.makeHost(world, id, script.instance, checkIntent);
      const context = createContext(host);
      const outcome = script.instance.run(context);
      script.outcome = outcome;
      script.error = outcome.error;
      script.line = outcome.line;
      script.steps = outcome.steps;
      if (outcome.intent !== null) {
        intents.push({ id, intent: outcome.intent });
      }
    }
    return intents;
  }

  /** Builds the inspector payload for the requested robots. */
  states(ids: readonly number[]): ScriptRobotState[] {
    const result: ScriptRobotState[] = [];
    for (const id of ids) {
      const script = this.robots.get(id);
      if (script === undefined) {
        continue;
      }
      const entry = this.programs.get(script.programId);
      result.push({
        id,
        program: entry?.name ?? null,
        status:
          script.error !== null
            ? "error"
            : script.outcome?.halted === true
              ? "halted"
              : "running",
        error: script.error,
        line: script.line,
        logs: script.instance.logs.slice(-10),
        memory: script.instance.serializeMemory(),
        steps: script.steps,
        name: this.nameOf(id),
      });
    }
    return result;
  }

  /** Serializes every program and per-robot state for a save file. */
  save(): ScriptSave {
    const robots: ScriptSave["robots"] = [];
    for (const [id, script] of this.robots) {
      robots.push({
        id,
        programId: script.programId,
        name: this.nameOf(id),
        memory: script.instance.serializeMemory(),
        globals: script.instance.serializeGlobals(),
        randomState: script.instance.randomState,
      });
    }
    return {
      nextProgramId: this.nextProgramId,
      programs: [...this.programs.values()].map((entry) => ({
        id: entry.id,
        name: entry.name,
        source: entry.source,
      })),
      robots,
    };
  }

  /** Restores programs and, when trusted, per-robot instances from a save. */
  restore(save: ScriptSave, seed: number, activeScripts = true): void {
    this.programs.clear();
    this.robots.clear();
    this.names.clear();
    this.nextProgramId = Math.max(1, save.nextProgramId);
    for (const entry of save.programs) {
      const result = compileProgram(entry.source, entry.name);
      if (result.program === null) {
        continue;
      }
      this.programs.set(entry.id, {
        id: entry.id,
        name: entry.name,
        source: entry.source,
        program: result.program,
      });
    }
    if (!activeScripts) {
      return;
    }
    for (const entry of save.robots) {
      const program = this.programs.get(entry.programId);
      if (program === undefined) {
        continue;
      }
      const instance = new ModuleInstance(
        program.program,
        seed ^ (entry.id * 0x9e3779b1),
        entry.memory,
        entry.globals
      );
      instance.randomState = entry.randomState >>> 0;
      this.robots.set(entry.id, {
        programId: entry.programId,
        instance,
        error: instance.error,
        line: 0,
        steps: 0,
        outcome: null,
      });
      if (entry.name !== `robot ${entry.id}`) {
        this.names.set(entry.id, entry.name);
      }
    }
  }

  /** Builds the host adapter for one robot evaluation. */
  private makeHost(
    world: World,
    id: number,
    instance: ModuleInstance,
    checkIntent: (id: number, intent: IntentOp) => CheckResult
  ): ScriptHost {
    const robots = world.robots;
    const tile = hexTileAt(robots.x[id], robots.y[id]);
    return {
      id,
      x: robots.x[id],
      y: robots.y[id],
      tileX: tile.x,
      tileY: tile.y,
      capacity: robots.capacity(id),
      time: world.time,
      memory: instance.memory,
      random: () => instance.nextRandom(),
      log: (message: string) => instance.pushLog(message, world.tick),
      carrying: (item: ItemKind) => robots.carried(id, item),
      scan: (kind: string) => scanWorld(world, id, kind),
      structureTile: (targetId: number) => {
        const structure = structureById(world, targetId);
        return structure === null ? null : { x: structure.x, y: structure.y };
      },
      resourceTile: (targetId: number) => resourceTile(world, targetId),
      robotTile: (targetId: number) => {
        if (!Number.isInteger(targetId) || targetId < 0 || targetId >= robots.count) {
          return null;
        }
        return hexTileAt(robots.x[targetId], robots.y[targetId]);
      },
      isInRange: (targetId: number) => {
        const point = targetPoint(world, id, targetId);
        return point !== null && distanceToTile(world, id, point.x, point.y) <= INTERACT_RADIUS;
      },
      action: () => actionSnapshot(world, id),
      distanceTo: (x: number, y: number) => distanceToTile(world, id, x, y),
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

/** Resolves any scan id to a tile centre. */
function targetPoint(world: World, id: number, targetId: number): TilePoint | null {
  const structure = structureById(world, targetId);
  if (structure !== null) {
    return { x: structure.x, y: structure.y };
  }
  const resource = resourceTile(world, targetId);
  if (resource !== null) {
    return resource;
  }
  if (targetId >= 0 && targetId < world.robots.count && targetId !== id) {
    return hexTileAt(world.robots.x[targetId], world.robots.y[targetId]);
  }
  return null;
}

/** Parses a resource id back into the tile it names. */
function resourceTile(world: World, id: number): TilePoint | null {
  const key = id - RESOURCE_ID_BASE;
  if (!Number.isInteger(key) || key < 0 || key >= world.terrain.width * world.terrain.height) {
    return null;
  }
  const x = key % world.terrain.width;
  const y = Math.floor(key / world.terrain.width);
  return { x, y };
}

/** Quantized centre-to-centre distance used for every script-visible range. */
function distanceToTile(world: World, id: number, x: number, y: number): number {
  const center = hexCenter(x, y);
  const dx = world.robots.x[id] - center.x;
  const dy = world.robots.y[id] - center.y;
  const distance = Math.sqrt(dx * dx + dy * dy);
  return Math.round(distance * 10000) / 10000;
}

/** Scans robots, structures, and resource tiles within the robot's radius. */
function scanWorld(world: World, id: number, kind: string): ScriptArray {
  const hits: Array<{ id: number; kind: string; tile: TilePoint; distance: number; data: ScriptValue }> = [];
  const robots = world.robots;

  if (kind === "robot") {
    for (let other = 0; other < robots.count; other += 1) {
      if (other === id) {
        continue;
      }
      const tile = hexTileAt(robots.x[other], robots.y[other]);
      const distance = distanceToTile(world, id, tile.x, tile.y);
      if (distance > SCAN_RADIUS) {
        continue;
      }
      hits.push({
        id: other,
        kind,
        tile,
        distance,
        data: robotData(world, other),
      });
    }
  } else if (kind === "iron_vein" || kind === "copper_vein" || kind === "coal_vein") {
    const robotTile = hexTileAt(robots.x[id], robots.y[id]);
    const radius = Math.ceil(SCAN_RADIUS);
    for (let y = Math.max(0, robotTile.y - radius); y <= Math.min(world.terrain.height - 1, robotTile.y + radius); y += 1) {
      for (let x = Math.max(0, robotTile.x - radius); x <= Math.min(world.terrain.width - 1, robotTile.x + radius); x += 1) {
        const amount = world.resources[y * world.terrain.width + x];
        if (amount <= 0) {
          continue;
        }
        const actualKind = resourceKindAt(world.terrain, x, y);
        if (actualKind !== kind) {
          continue;
        }
        const distance = distanceToTile(world, id, x, y);
        if (distance > SCAN_RADIUS) {
          continue;
        }
        hits.push({
          id: RESOURCE_ID_BASE + y * world.terrain.width + x,
          kind,
          tile: { x, y },
          distance,
          data: frozenObject([["amount", amount]]),
        });
      }
    }
  } else {
    for (const structure of world.structures) {
      if (structure.kind !== kind) {
        continue;
      }
      const distance = distanceToTile(world, id, structure.x, structure.y);
      if (distance > SCAN_RADIUS) {
        continue;
      }
      hits.push({
        id: structure.id,
        kind,
        tile: { x: structure.x, y: structure.y },
        distance,
        data: structureData(structure),
      });
    }
  }

  hits.sort((a, b) => (a.distance !== b.distance ? a.distance - b.distance : a.id - b.id));
  const result = new ScriptArray(
    hits.map((hit) =>
      frozenObject([
        ["id", hit.id],
        ["kind", hit.kind],
        ["pos", frozenObject([["x", hit.tile.x], ["y", hit.tile.y]])],
        ["distance", hit.distance],
        ["data", hit.data],
      ])
    )
  );
  return freezeValue(result) as ScriptArray;
}

/** Returns the exact build-cost inventory for a structure kind. */
function requiredInventory(kind: StructureKind): number[] {
  const required = new Array<number>(ITEM_KINDS.length).fill(0);
  const cost = STRUCTURE_DEFS_BY_KIND[kind].cost;
  for (const item of ITEM_KINDS) {
    required[ITEM_INDEX[item]] = cost[item] ?? 0;
  }
  return required;
}

/** Builds the frozen `data` object for a structure hit. */
function structureData(structure: Structure): ScriptObject {
  const required = requiredInventory(structure.kind);
  const complete =
    !structure.plan ||
    ITEM_KINDS.every(
      (item) =>
        structure.input[ITEM_INDEX[item]] >= required[ITEM_INDEX[item]]
    );
  const planFields = [
    ["plan", structure.plan],
    ["complete", complete],
    ["required", inventoryObject(required)],
    ["stored", inventoryObject(structure.input)],
  ] as const;
  if (isStorageKind(structure.kind)) {
    return frozenObject([
      ["contents", inventoryObject(structure.input)],
      ["capacity", STRUCTURE_DEFS_BY_KIND[structure.kind].capacity],
      ...planFields,
    ]);
  }
  return frozenObject([
    ["input", inventoryObject(structure.input)],
    ["output", inventoryObject(structure.output)],
    ["fuel", structure.fuel],
    ["progress", structure.progress],
    ["recipe", structure.recipe],
    ...planFields,
  ]);
}

/** Builds the frozen `data` object for a robot hit. */
function robotData(world: World, id: number): ScriptObject {
  const robots = world.robots;
  const carrying = ITEM_KINDS.map((item) => robots.carried(id, item));
  return frozenObject([
    ["carrying", inventoryObject(carrying)],
    ["capacity", robots.capacity(id)],
  ]);
}

/** Converts a columnar inventory into a frozen item-name record. */
function inventoryObject(inventory: readonly number[]): ScriptObject {
  return frozenObject(
    ITEM_KINDS.map((item) => [item, inventory[ITEM_INDEX[item]] ?? 0] as const)
  );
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
