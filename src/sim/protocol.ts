import { ITEM_COUNT } from "../content";
import type { SaveGame } from "../save/schema";
import type {
  BuildKind,
  Inventory,
  ItemKind,
  RecipeId,
  ResourceKind,
  StructureKind,
} from "../content";

/** The simulation runs at a fixed 20 ticks per second, whatever the render rate. */
export const TICK_MS = 50;
export const TICK_HZ = 1000 / TICK_MS;

/** 0 is paused. Every speed advances the same number of fixed steps. */
export type Speed = 0 | 1 | 2 | 4;

export const KIND_ROBOT = 0;

export const STATE_IDLE = 0;
export const STATE_MOVING = 1;
export const STATE_WORKING = 2;

export const ACTION_NONE = 0;
export const ACTION_MINE = 1;
export const ACTION_PUT = 2;
export const ACTION_TAKE = 3;
export const ACTION_BUILD = 4;
export const ACTION_WAIT = 5;
export const ACTION_CRAFT = 6;
export const ACTION_CONSTRUCT = 7;
export const ACTION_WORKBENCH = 8;

export const PHASE_NONE = 0;
export const PHASE_APPROACH = 1;
export const PHASE_WORK = 2;
export const PHASE_DONE = 3;
export const PHASE_FAILED = 4;

export const REASON_NONE = 0;
export const REASON_OUT_OF_RANGE = 1;
export const REASON_NO_TARGET = 2;
export const REASON_FULL = 3;
export const REASON_EMPTY = 4;
export const REASON_MISSING_ITEMS = 5;
export const REASON_INVALID_TILE = 6;
export const REASON_UNREACHABLE = 7;
export const REASON_HANDS_BUSY = 8;
export const REASON_PLAN_INCOMPLETE = 9;
export const REASON_BUSY = 10;
export const REASON_NO_PATTERN = 11;

/**
 * Snapshot rows: x, y, kind, id, state, speed, pathIndex, pathLength, goalX,
 * goalY, working, then inventory counts, action fields, the held item code,
 * and total capacity.
 */
export const ROBOT_STRIDE = 11 + ITEM_COUNT + 9;
export const R_X = 0;
export const R_Y = 1;
export const R_KIND = 2;
export const R_ID = 3;
export const R_STATE = 4;
export const R_SPEED = 5;
export const R_PATH_INDEX = 6;
export const R_PATH_LENGTH = 7;
export const R_GOAL_X = 8;
export const R_GOAL_Y = 9;
export const R_WORKING = 10;
export const R_CARGO = 11;
export const R_ACTION = 11 + ITEM_COUNT;
export const R_ACTION_PHASE = 12 + ITEM_COUNT;
export const R_ACTION_PROGRESS = 13 + ITEM_COUNT;
export const R_ACTION_X = 14 + ITEM_COUNT;
export const R_ACTION_Y = 15 + ITEM_COUNT;
export const R_ACTION_REASON = 16 + ITEM_COUNT;
export const R_ACTION_ITEM = 17 + ITEM_COUNT;
export const R_HOLDING = 18 + ITEM_COUNT;
export const R_CAPACITY = 19 + ITEM_COUNT;

export type ToWorker =
  | { type: "hello" }
  | { type: "speed"; speed: Speed }
  | { type: "move"; ids: readonly number[]; x: number; y: number }
  | { type: "context"; ids: readonly number[]; x: number; y: number }
  | { type: "mine"; ids: readonly number[]; x: number; y: number }
  | { type: "harvest"; ids: readonly number[]; x: number; y: number }
  | {
      type: "take";
      ids: readonly number[];
      x: number;
      y: number;
      item?: ItemKind;
    }
  | {
      type: "put";
      ids: readonly number[];
      x: number;
      y: number;
      item?: ItemKind;
    }
  | {
      type: "build";
      ids: readonly number[];
      kind: BuildKind;
      x: number;
      y: number;
      rotation: number;
      recipe?: RecipeId;
    }
  | {
      type: "place";
      ids: readonly number[];
      kind: BuildKind;
      x: number;
      y: number;
      rotation: number;
      recipe?: RecipeId;
    }
  | { type: "deconstruct"; ids: readonly number[]; x: number; y: number }
  | { type: "construct"; ids: readonly number[]; x: number; y: number }
  | {
      type: "pattern";
      id: number;
      recipe: RecipeId | null;
    }
  | {
      type: "collect";
      ids: readonly number[];
      x: number;
      y: number;
      item?: ItemKind;
    }
  | {
      type: "deposit";
      ids: readonly number[];
      x: number;
      y: number;
      item: ItemKind;
      count: number;
    }
  | { type: "run"; id: number; source: string }
  | { type: "stop"; id: number }
  | { type: "write"; id: number; source: string }
  | {
      type: "logOptions";
      id: number;
      keepOnlyRecent: boolean;
      logIntent: boolean;
    }
  | { type: "clearLog"; id: number }
  | { type: "watch"; ids: readonly number[] }
  | { type: "rename"; id: number; name: string }
  | { type: "save"; id: number }
  | { type: "load"; id: number; data: SaveGame; activeScripts?: boolean };

export interface ChunkMessage {
  cx: number;
  cy: number;
  size: number;
  tiles: ArrayBuffer;
}

export interface TerrainMessage {
  type: "terrain";
  width: number;
  height: number;
  chunkSize: number;
  chunks: ChunkMessage[];
}

export interface SnapshotMessage {
  type: "snapshot";
  tick: number;
  time: number;
  speed: Speed;
  hash: number;
  count: number;
  entities: ArrayBuffer;
}

export interface StructureState {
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
  /** True while this is a construction plan rather than a working building. */
  plan: boolean;
  /** Every square covered by the structure. */
  tiles: Array<{ x: number; y: number }>;
}

export interface ResourceState {
  /** Vein id, shared by every covered tile. */
  id: number;
  /** Anchor tile used for targeting. */
  x: number;
  y: number;
  kind: ResourceKind;
  amount: number;
  max: number;
  /** Every square covered by the vein. */
  tiles: Array<{ x: number; y: number }>;
}

/** One robot stopped by a script error, shown in the hub's error panel. */
export interface ScriptErrorState {
  id: number;
  name: string;
  /** Current square coordinate, so the hub panel can centre the camera. */
  x: number;
  y: number;
  message: string;
}

export interface WorldStateMessage {
  type: "state";
  tick: number;
  structures: StructureState[];
  resources: ResourceState[];
  errors: ScriptErrorState[];
  notice: string;
  noticeTick: number;
  /** Number of robots currently polling their scripts. */
  scripted: number;
}

/** One robot's script source, file, and run state for the editor. */
export interface ScriptRobotState {
  id: number;
  name: string;
  file: string;
  source: string;
  status: "running" | "stopped" | "controlled";
  error: { message: string; line: number; column: number } | null;
  line: number;
  /** Retained log history, oldest first. */
  logs: string[];
  /** True when the log is cleared before each main call. */
  keepOnlyRecent: boolean;
  /** True when the intent returned by main is logged. */
  logIntent: boolean;
  memory: unknown;
  steps: number;
}

/** Script status for the robots the UI is currently watching. */
export interface ScriptsMessage {
  type: "scripts";
  robots: ScriptRobotState[];
}

/** Human-readable label for one robot script run state. */
export function scriptStatusLabel(
  status: ScriptRobotState["status"]
): string {
  switch (status) {
    case "running":
      return "Running";
    case "controlled":
      return "Controlled";
    default:
      return "Stopped";
  }
}

/** Human-readable name for an internal action id. */
export function actionLabel(action: number): string {
  switch (action) {
    case ACTION_MINE:
      return "mine";
    case ACTION_PUT:
      return "put";
    case ACTION_TAKE:
      return "take";
    case ACTION_BUILD:
      return "build";
    case ACTION_WAIT:
      return "wait";
    case ACTION_CRAFT:
      return "craft";
    case ACTION_CONSTRUCT:
      return "construct";
    case ACTION_WORKBENCH:
      return "workbench";
    default:
      return "none";
  }
}

/** Human-readable text for an internal failure reason. */
export function reasonLabel(reason: number): string {
  switch (reason) {
    case REASON_OUT_OF_RANGE:
      return "Out of range";
    case REASON_NO_TARGET:
      return "No target";
    case REASON_FULL:
      return "Full";
    case REASON_EMPTY:
      return "Empty";
    case REASON_MISSING_ITEMS:
      return "Missing items";
    case REASON_INVALID_TILE:
      return "Invalid tile";
    case REASON_UNREACHABLE:
      return "Unreachable";
    case REASON_HANDS_BUSY:
      return "Hands busy";
    case REASON_PLAN_INCOMPLETE:
      return "Plan incomplete";
    case REASON_BUSY:
      return "Busy";
    case REASON_NO_PATTERN:
      return "No pattern";
    default:
      return "Failed";
  }
}

/** A completed save request carrying the full world snapshot. */
export interface SavedMessage {
  type: "saved";
  id: number;
  data: SaveGame;
}

/** The outcome of a load request. */
export interface LoadedMessage {
  type: "loaded";
  id: number;
  ok: boolean;
  error: string | null;
}

export type FromWorker =
  | TerrainMessage
  | SnapshotMessage
  | WorldStateMessage
  | ScriptsMessage
  | SavedMessage
  | LoadedMessage;
