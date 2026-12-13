import {
  ITEM_KINDS,
  RECIPES_BY_ID,
  STRUCTURE_DEFS_BY_KIND,
  type BuildKind,
  type Inventory,
  type ItemKind,
  type RecipeId,
  type ResourceKind,
  type StructureKind,
} from "../content";
import type { ScriptSave } from "../sim/scripting";

/** Increment when the save shape changes in a breaking way. */
export const SAVE_VERSION = 12;

/** One robot's executor and cargo state. */
export interface RobotSave {
  id: number;
  x: number;
  y: number;
  speed: number;
  state: number;
  working: number;
  busy: number;
  busyTile: number | null;
  wander: number;
  pinned: number;
  goalX: number;
  goalY: number;
  /** Exact continuous destination, even when it is not a square centre. */
  destX: number;
  destY: number;
  destActive: number;
  pathLength: number;
  pathIndex: number;
  path: Array<{ x: number; y: number }>;
  waitTicks: number;
  version: number;
  softX: number;
  softY: number;
  /** Item in the single holding slot, or null when empty. */
  holding: ItemKind | null;
  /** Inventory spaces installed by upgrade modules. */
  inventoryBonus: number;
  cargo: Inventory;
  action: number;
  actionPhase: number;
  actionProgress: number;
  actionTargetX: number;
  actionTargetY: number;
  actionReason: number;
  actionItem: number;
  actionStartTick: number;
  actionCount: number;
  actionExtra: {
    structure: BuildKind | null;
    rotation: number | null;
    recipe: RecipeId | null;
  } | null;
}

/** One structure and its buffers. */
export interface StructureSave {
  id: number;
  kind: StructureKind;
  x: number;
  y: number;
  rotation: number;
  input: Inventory;
  output: Inventory;
  fuel: number;
  progress: number;
  recipe: RecipeId | null;
  plan: boolean;
  tiles: Array<{ x: number; y: number }>;
}

/** One finite, regenerating ore structure. */
export interface OreSave {
  id: number;
  kind: ResourceKind;
  amount: number;
  max: number;
  regen: number;
  tiles: Array<{ x: number; y: number }>;
}

/** A complete deterministic snapshot of the world. */
export interface SaveGame {
  version: number;
  seed: number;
  tick: number;
  time: number;
  rngState: number;
  ores: OreSave[];
  structures: StructureSave[];
  robots: RobotSave[];
  scripts: ScriptSave;
  nextStructureId: number;
  nextOreId: number;
  scriptAction: number[];
  notice: string;
  noticeTick: number;
}

/** Parses and validates a save file without executing anything. */
export function parseSave(text: string): { save: SaveGame | null; error: string | null } {
  let value: unknown;
  try {
    value = JSON.parse(text) as unknown;
  } catch {
    return { save: null, error: "Save is not valid JSON" };
  }
  return validateSave(value)
    ? { save: value, error: null }
    : { save: null, error: "Save has an unsupported shape or version" };
}

/** Validates every field that the restore path dereferences. */
export function validateSave(value: unknown): value is SaveGame {
  if (!isRecord(value) || value.version !== SAVE_VERSION) {
    return false;
  }
  if (
    !isNumber(value.seed) ||
    !isNumber(value.tick) ||
    !isNumber(value.time) ||
    !isNumber(value.rngState) ||
    !isNumber(value.nextStructureId) ||
    !isNumber(value.nextOreId) ||
    !isNumber(value.noticeTick) ||
    typeof value.notice !== "string"
  ) {
    return false;
  }
  if (!isIntArray(value.scriptAction)) {
    return false;
  }
  if (
    !Array.isArray(value.ores) ||
    value.ores.length > 20_000 ||
    !value.ores.every(isOreSave)
  ) {
    return false;
  }
  if (
    !Array.isArray(value.structures) ||
    value.structures.length > 5_000 ||
    !value.structures.every(isStructureSave)
  ) {
    return false;
  }
  if (
    !Array.isArray(value.robots) ||
    value.robots.length > 512 ||
    !value.robots.every(isRobotSave)
  ) {
    return false;
  }
  if (!isScriptSave(value.scripts)) {
    return false;
  }
  return true;
}

/** Serializes any value to stable JSON for local storage or download. */
export function stringifySave(save: SaveGame): string {
  return JSON.stringify(save);
}

/** Reads a non-negative whole number. */
function isNonNegativeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

/** Reads any finite number. */
function isNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** Reads a plain record. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Reads a sparse inventory of positive item stacks. */
function isInventory(value: unknown): value is Inventory {
  if (!Array.isArray(value)) {
    return false;
  }
  const seen = new Set<string>();
  for (const entry of value) {
    if (
      !isRecord(entry) ||
      typeof entry.item !== "string" ||
      !ITEM_KINDS.includes(entry.item as ItemKind) ||
      !isPositiveInt(entry.count)
    ) {
      return false;
    }
    if (seen.has(entry.item)) {
      return false;
    }
    seen.add(entry.item);
  }
  return true;
}

/** Reads a positive whole number. */
function isPositiveInt(value: unknown): value is number {
  return isNonNegativeInt(value) && value > 0;
}

/** Reads an array of non-negative whole numbers. */
function isIntArray(value: unknown): value is number[] {
  return Array.isArray(value) && value.every(isNonNegativeInt);
}

/** Validates one finite ore structure. */
function isOreSave(value: unknown): value is OreSave {
  if (
    !isRecord(value) ||
    !isNonNegativeInt(value.id) ||
    (value.kind !== "iron_vein" &&
      value.kind !== "copper_vein" &&
      value.kind !== "coal_vein") ||
    !isNonNegativeInt(value.amount) ||
    !isNonNegativeInt(value.max) ||
    value.amount > value.max ||
    !isNonNegativeInt(value.regen) ||
    !Array.isArray(value.tiles) ||
    value.tiles.length < 1 ||
    value.tiles.length > 7
  ) {
    return false;
  }
  return value.tiles.every(
    (tile) =>
      isRecord(tile) &&
      isNonNegativeInt(tile.x) &&
      isNonNegativeInt(tile.y)
  );
}

/** Validates one structure entry against current content. */
function isStructureSave(value: unknown): value is StructureSave {
  if (
    !isRecord(value) ||
    !isNonNegativeInt(value.id) ||
    typeof value.kind !== "string" ||
    STRUCTURE_DEFS_BY_KIND[value.kind as StructureKind] === undefined ||
    !isNonNegativeInt(value.x) ||
    !isNonNegativeInt(value.y) ||
    !isNonNegativeInt(value.rotation) ||
    !isInventory(value.input) ||
    !isInventory(value.output) ||
    !isNonNegativeInt(value.fuel) ||
    !isNumber(value.progress) ||
    typeof value.plan !== "boolean" ||
    !(
      value.recipe === null ||
      (typeof value.recipe === "string" &&
        RECIPES_BY_ID[value.recipe as RecipeId] !== undefined)
    )
  ) {
    return false;
  }
  const kind = value.kind as StructureKind;
  if (!isStructureTiles(value.tiles, kind)) {
    return false;
  }
  return value.tiles.some(
    (tile) => tile.x === value.x && tile.y === value.y
  );
}

/** Reads a structure footprint: nine tiles for the hub, one otherwise. */
function isStructureTiles(
  value: unknown,
  kind: StructureKind
): value is Array<{ x: number; y: number }> {
  if (
    !Array.isArray(value) ||
    value.length !== (kind === "hub" ? 9 : 1)
  ) {
    return false;
  }
  const seen = new Set<string>();
  for (const tile of value) {
    if (
      !isRecord(tile) ||
      !isNonNegativeInt(tile.x) ||
      !isNonNegativeInt(tile.y)
    ) {
      return false;
    }
    const key = `${tile.x},${tile.y}`;
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
  }
  return true;
}

/** Validates one robot entry, including its compact action extra. */
function isRobotSave(value: unknown): value is RobotSave {
  if (
    !isRecord(value) ||
    !isNonNegativeInt(value.id) ||
    !isNumber(value.x) ||
    !isNumber(value.y) ||
    !isNumber(value.speed) ||
    !isNonNegativeInt(value.state) ||
    !isNonNegativeInt(value.working) ||
    (value.busy !== 0 && value.busy !== 1) ||
    !(value.busyTile === null || isNonNegativeInt(value.busyTile)) ||
    (value.busy === 1 && value.busyTile === null) ||
    !isNonNegativeInt(value.wander) ||
    !isNonNegativeInt(value.pinned) ||
    !isNumber(value.goalX) ||
    !isNumber(value.goalY) ||
    !isNumber(value.destX) ||
    !isNumber(value.destY) ||
    !isNonNegativeInt(value.destActive) ||
    !isNonNegativeInt(value.pathLength) ||
    value.pathLength > 512 ||
    !isNonNegativeInt(value.pathIndex) ||
    !Array.isArray(value.path) ||
    value.path.length > 512 ||
    !value.path.every(
      (point) =>
        isRecord(point) && isNumber(point.x) && isNumber(point.y)
    ) ||
    !isNonNegativeInt(value.waitTicks) ||
    !isNonNegativeInt(value.version) ||
    !isNumber(value.softX) ||
    !isNumber(value.softY) ||
    !(
      value.holding === null ||
      (typeof value.holding === "string" &&
        ITEM_KINDS.includes(value.holding as ItemKind))
    ) ||
    !isNonNegativeInt(value.inventoryBonus) ||
    value.inventoryBonus > 0xffff ||
    !isInventory(value.cargo) ||
    !isNonNegativeInt(value.action) ||
    !isNonNegativeInt(value.actionPhase) ||
    !isNumber(value.actionProgress) ||
    !isNumber(value.actionTargetX) ||
    !isNumber(value.actionTargetY) ||
    !isNonNegativeInt(value.actionReason) ||
    !isNonNegativeInt(value.actionItem) ||
    !isNonNegativeInt(value.actionStartTick) ||
    !isNonNegativeInt(value.actionCount)
  ) {
    return false;
  }
  if (value.actionExtra === null) {
    return true;
  }
  return (
    isRecord(value.actionExtra) &&
    (value.actionExtra.structure === null ||
      value.actionExtra.structure === "robot" ||
      (typeof value.actionExtra.structure === "string" &&
        STRUCTURE_DEFS_BY_KIND[value.actionExtra.structure as StructureKind] !== undefined)) &&
    (value.actionExtra.rotation === null || isNonNegativeInt(value.actionExtra.rotation)) &&
    (value.actionExtra.recipe === null ||
      (typeof value.actionExtra.recipe === "string" &&
        RECIPES_BY_ID[value.actionExtra.recipe as RecipeId] !== undefined))
  );
}

/** Validates the per-robot script payload that the runtime will recompile. */
function isScriptSave(value: unknown): value is ScriptSave {
  if (!isRecord(value) || !Array.isArray(value.robots)) {
    return false;
  }
  return value.robots.every(
    (entry) =>
      isRecord(entry) &&
      isNonNegativeInt(entry.id) &&
      typeof entry.name === "string" &&
      typeof entry.source === "string" &&
      (entry.status === "running" ||
        entry.status === "stopped" ||
        entry.status === "controlled") &&
      isRecord(entry.globals) &&
      isNonNegativeInt(entry.randomState)
  );
}
