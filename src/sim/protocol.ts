import { ITEM_COUNT } from "../content";
import type {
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

/**
 * Snapshot rows: x, y, kind, id, state, speed, pathIndex, pathLength, goalX,
 * goalY, working, wandering, then cargo counts, then action fields.
 */
export const ROBOT_STRIDE = 12 + ITEM_COUNT + 8;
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
export const R_WANDER = 11;
export const R_CARGO = 12;
export const R_ACTION = 12 + ITEM_COUNT;
export const R_ACTION_PHASE = 13 + ITEM_COUNT;
export const R_ACTION_PROGRESS = 14 + ITEM_COUNT;
export const R_PINNED = 15 + ITEM_COUNT;
export const R_ACTION_X = 16 + ITEM_COUNT;
export const R_ACTION_Y = 17 + ITEM_COUNT;
export const R_ACTION_REASON = 18 + ITEM_COUNT;
export const R_ACTION_ITEM = 19 + ITEM_COUNT;

export type ToWorker =
  | { type: "hello" }
  | { type: "speed"; speed: Speed }
  | { type: "move"; ids: readonly number[]; x: number; y: number }
  | { type: "work"; ids: readonly number[]; working: boolean }
  | { type: "wander"; ids: readonly number[]; enabled: boolean }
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
      kind: StructureKind;
      x: number;
      y: number;
      rotation: number;
      recipe?: RecipeId;
    }
  | { type: "cancel"; ids: readonly number[] }
  | {
      type: "place";
      kind: StructureKind;
      x: number;
      y: number;
      rotation: number;
      recipe?: RecipeId;
    }
  | { type: "deconstruct"; x: number; y: number }
  | { type: "craft"; recipe: RecipeId }
  | { type: "collect"; x: number; y: number }
  | { type: "deposit"; x: number; y: number; item: ItemKind; count: number };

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
  input: number[];
  output: number[];
  fuel: number;
  progress: number;
  recipe: RecipeId | null;
}

export interface GroundState {
  x: number;
  y: number;
  items: number[];
}

export interface ResourceState {
  x: number;
  y: number;
  kind: ResourceKind;
  amount: number;
}

export interface WorldStateMessage {
  type: "state";
  tick: number;
  inventory: number[];
  structures: StructureState[];
  ground: GroundState[];
  resources: ResourceState[];
  notice: string;
  noticeTick: number;
}

export type FromWorker = TerrainMessage | SnapshotMessage | WorldStateMessage;
