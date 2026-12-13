import type { Path } from "./path";
import { hexCenter } from "./hex";
import {
  ITEM_COUNT,
  ITEM_INDEX,
  ITEM_KINDS,
  ROBOT_CAPACITY,
  type ItemKind,
} from "../content";
import {
  STATE_IDLE,
  STATE_MOVING,
  STATE_WORKING,
} from "./protocol";
import type { Terrain } from "./terrain";

export const MAX_ROBOTS = 512;
export const MAX_PATH = 512;
export const ROBOT_SPEED = 3.2;
export const ROBOT_RADIUS = 0.3;
/** Soft personal-space radius; robots slow down before their discs touch. */
export const SEPARATION_RADIUS = 0.9;

/**
 * Columnar robot storage. Each property is its own array, so stepping 200
 * robots touches contiguous memory and render snapshots can be built without
 * chasing objects.
 */
export class Robots {
  count = 0;

  readonly x = new Float64Array(MAX_ROBOTS);
  readonly y = new Float64Array(MAX_ROBOTS);
  readonly speed = new Float64Array(MAX_ROBOTS);
  /** Exact continuous destination, independent of the navigation grid. */
  readonly destX = new Float64Array(MAX_ROBOTS);
  readonly destY = new Float64Array(MAX_ROBOTS);
  readonly destActive = new Uint8Array(MAX_ROBOTS);
  /** Goal tile used by the route planner and the inspector. */
  readonly goalX = new Int16Array(MAX_ROBOTS);
  readonly goalY = new Int16Array(MAX_ROBOTS);
  readonly pathIndex = new Uint16Array(MAX_ROBOTS);
  readonly pathLength = new Uint16Array(MAX_ROBOTS);
  readonly state = new Uint8Array(MAX_ROBOTS);
  readonly working = new Uint8Array(MAX_ROBOTS);
  /** True while the robot is in the work phase of a timed action. */
  readonly busy = new Uint8Array(MAX_ROBOTS);
  /** Tile key of the structure/ore tile this robot has locked, or -1. */
  readonly busyTile = new Int32Array(MAX_ROBOTS);
  readonly wander = new Uint8Array(MAX_ROBOTS);
  readonly pending = new Uint8Array(MAX_ROBOTS);
  readonly waitTicks = new Uint16Array(MAX_ROBOTS);
  readonly version = new Uint32Array(MAX_ROBOTS);
  readonly pinned = new Uint8Array(MAX_ROBOTS);
  /** Smoothed separation velocity, so crowded robots do not flip direction. */
  readonly softX = new Float32Array(MAX_ROBOTS);
  readonly softY = new Float32Array(MAX_ROBOTS);

  /** action, phase, progress, target, reason; see protocol.ts */
  readonly action = new Uint8Array(MAX_ROBOTS);
  readonly actionPhase = new Uint8Array(MAX_ROBOTS);
  readonly actionProgress = new Float32Array(MAX_ROBOTS);
  readonly actionTargetX = new Int16Array(MAX_ROBOTS);
  readonly actionTargetY = new Int16Array(MAX_ROBOTS);
  readonly actionReason = new Uint8Array(MAX_ROBOTS);
  readonly actionItem = new Uint8Array(MAX_ROBOTS);
  readonly actionStartTick = new Uint32Array(MAX_ROBOTS);
  readonly actionCount = new Uint16Array(MAX_ROBOTS);

  /**
   * Separate inventory, excluding the holding slot: robot i owns the slice at
   * i * ITEM_COUNT. Capacity is zero until an inventory module is installed.
   */
  readonly cargo = new Uint16Array(MAX_ROBOTS * ITEM_COUNT);
  /** Item in the holding slot, stored as item index + 1; 0 means empty. */
  readonly holding = new Uint8Array(MAX_ROBOTS);
  /** Inventory spaces installed by upgrade modules. */
  readonly inventoryBonus = new Uint16Array(MAX_ROBOTS);

  /** Flat paths: robot i owns the slice at i * MAX_PATH. */
  readonly pathX = new Float32Array(MAX_ROBOTS * MAX_PATH);
  readonly pathY = new Float32Array(MAX_ROBOTS * MAX_PATH);

  /** Appends one robot and initializes every columnar field. */
  add(x: number, y: number, speed = ROBOT_SPEED): number {
    if (this.count >= MAX_ROBOTS) {
      throw new Error(`robot capacity exceeded (${MAX_ROBOTS})`);
    }
    const id = this.count;
    this.count += 1;
    this.x[id] = x;
    this.y[id] = y;
    this.speed[id] = speed;
    this.destX[id] = x;
    this.destY[id] = y;
    this.destActive[id] = 0;
    this.pathIndex[id] = 0;
    this.pathLength[id] = 0;
    this.state[id] = STATE_IDLE;
    this.working[id] = 0;
    this.busy[id] = 0;
    this.busyTile[id] = -1;
    this.wander[id] = 1;
    this.pending[id] = 0;
    this.waitTicks[id] = 0;
    this.version[id] = 0;
    this.pinned[id] = 0;
    this.action[id] = 0;
    this.actionPhase[id] = 0;
    this.actionProgress[id] = 0;
    this.actionTargetX[id] = 0;
    this.actionTargetY[id] = 0;
    this.actionReason[id] = 0;
    this.actionItem[id] = 255;
    this.actionStartTick[id] = 0;
    this.actionCount[id] = 0;
    this.softX[id] = 0;
    this.softY[id] = 0;
    this.holding[id] = 0;
    this.inventoryBonus[id] = 0;
    return id;
  }

  /** Returns how many of one item a robot carries, including its held item. */
  carried(id: number, item: ItemKind): number {
    const index = ITEM_INDEX[item];
    return (
      this.cargo[id * ITEM_COUNT + index] +
      (this.holding[id] === index + 1 ? 1 : 0)
    );
  }

  /** Returns the item code in the holding slot (item index + 1, or 0). */
  holdingCode(id: number): number {
    return this.holding[id];
  }

  /** Returns the item currently in the holding slot. */
  heldItem(id: number): ItemKind | null {
    const code = this.holding[id];
    return code === 0 ? null : ITEM_KINDS[code - 1] ?? null;
  }

  /** Returns how many items are stowed in the separate inventory. */
  inventoryCount(id: number): number {
    let total = 0;
    const offset = id * ITEM_COUNT;
    for (let i = 0; i < ITEM_COUNT; i += 1) {
      total += this.cargo[offset + i];
    }
    return total;
  }

  /** Sums the holding slot and separate inventory for one robot. */
  cargoCount(id: number): number {
    return this.inventoryCount(id) + (this.holding[id] === 0 ? 0 : 1);
  }

  /** Total capacity: base holding slot plus installed inventory modules. */
  capacity(id: number): number {
    return ROBOT_CAPACITY + this.inventoryBonus[id];
  }

  /** Inventory capacity added by modules. */
  inventoryCapacity(id: number): number {
    return this.inventoryBonus[id];
  }

  /** Free inventory spaces, excluding the holding slot. */
  inventorySpace(id: number): number {
    return Math.max(0, this.inventoryCapacity(id) - this.inventoryCount(id));
  }

  /** Returns the remaining total capacity for one robot. */
  cargoSpace(id: number): number {
    return Math.max(0, this.capacity(id) - this.cargoCount(id));
  }

  /** Installs inventory spaces from an upgrade module. */
  addInventoryCapacity(id: number, spaces: number): void {
    const amount = Math.max(0, Math.floor(spaces));
    this.inventoryBonus[id] = Math.min(0xffff, this.inventoryBonus[id] + amount);
  }

  /** Moves the held item into free inventory space. */
  stowHolding(id: number): boolean {
    const code = this.holding[id];
    if (code === 0) {
      return true;
    }
    if (this.inventorySpace(id) <= 0) {
      return false;
    }
    this.cargo[id * ITEM_COUNT + code - 1] += 1;
    this.holding[id] = 0;
    return true;
  }

  /**
   * Adds items to the holding slot first and stows the previous held item into
   * inventory before taking a different item.
   */
  addCargo(id: number, item: ItemKind, count: number): number {
    let remaining = Math.min(Math.max(0, count), this.cargoSpace(id));
    const accepted = remaining;
    while (remaining > 0) {
      if (this.holding[id] === 0) {
        this.holding[id] = ITEM_INDEX[item] + 1;
        remaining -= 1;
        continue;
      }
      if (!this.stowHolding(id)) {
        break;
      }
    }
    return accepted - remaining;
  }

  /** Removes inventory items first, then the held item. */
  removeCargo(id: number, item: ItemKind, count: number): number {
    let remaining = Math.min(Math.max(0, count), this.carried(id, item));
    const removed = remaining;
    const index = ITEM_INDEX[item];
    const stored = Math.min(this.cargo[id * ITEM_COUNT + index], remaining);
    this.cargo[id * ITEM_COUNT + index] -= stored;
    remaining -= stored;
    if (remaining > 0 && this.holding[id] === index + 1) {
      this.holding[id] = 0;
      remaining -= 1;
    }
    return removed - remaining;
  }

  /** Empties the holding slot and separate inventory for every robot. */
  clearAllCargo(): void {
    this.cargo.fill(0);
    this.holding.fill(0);
  }

  /** Resets executor fields while preserving pinned work. */
  clearAction(id: number): void {
    this.action[id] = 0;
    this.actionPhase[id] = 0;
    this.actionProgress[id] = 0;
    this.actionReason[id] = 0;
    this.actionItem[id] = 255;
    this.actionStartTick[id] = 0;
    this.actionCount[id] = 0;
    this.busy[id] = 0;
    this.busyTile[id] = -1;
    if (this.pinned[id] === 0) {
      this.working[id] = 0;
    }
  }

  /** Copies a path into the robot's flat path slice. */
  setPath(id: number, path: Path): void {
    const length = Math.min(path.length, MAX_PATH);
    const offset = id * MAX_PATH;
    for (let i = 0; i < length; i += 1) {
      const center = hexCenter(path.points[i * 2], path.points[i * 2 + 1]);
      this.pathX[offset + i] = center.x;
      this.pathY[offset + i] = center.y;
    }
    this.pathIndex[id] = 0;
    this.pathLength[id] = length;
    this.pending[id] = 0;
    this.goalX[id] = path.goalX;
    this.goalY[id] = path.goalY;
    this.state[id] =
      this.working[id] === 1
        ? STATE_WORKING
        : length > 0 || this.destActive[id] === 1
          ? STATE_MOVING
          : STATE_IDLE;
  }

  /** Sets an exact continuous destination and its navigation goal tile. */
  setDestination(
    id: number,
    x: number,
    y: number,
    goalX: number,
    goalY: number
  ): void {
    this.destX[id] = x;
    this.destY[id] = y;
    this.destActive[id] = 1;
    this.goalX[id] = goalX;
    this.goalY[id] = goalY;
    this.state[id] = this.working[id] === 1 ? STATE_WORKING : STATE_MOVING;
  }

  /** Clears the current path and pending request. */
  clearPath(id: number): void {
    this.pathIndex[id] = 0;
    this.pathLength[id] = 0;
    this.pending[id] = 0;
    this.destActive[id] = 0;
    this.destX[id] = this.x[id];
    this.destY[id] = this.y[id];
  }

  /** Reads the x coordinate of the current waypoint. */
  waypointX(id: number): number {
    return this.pathX[id * MAX_PATH + this.pathIndex[id]];
  }

  /** Reads the y coordinate of the current waypoint. */
  waypointY(id: number): number {
    return this.pathY[id * MAX_PATH + this.pathIndex[id]];
  }
}

const CELL_SIZE = 4;

/**
 * Uniform spatial hash rebuilt at the start of every tick from a position
 * snapshot. Separation reads that snapshot, so visiting robots in a different
 * order cannot change the result.
 */
export class SpatialHash {
  readonly cols: number;
  readonly rows: number;
  private readonly head: Int32Array;
  private readonly next: Int32Array;
  private readonly px = new Float64Array(MAX_ROBOTS);
  private readonly py = new Float64Array(MAX_ROBOTS);
  private readonly states = new Uint8Array(MAX_ROBOTS);
  private candidates: number[] = [];
  private hits = 0;

  /** Allocates the spatial-hash grid and snapshot buffers. */
  constructor(
    readonly width: number,
    readonly height: number,
    readonly cellSize = CELL_SIZE
  ) {
    this.cols = Math.ceil(width / cellSize);
    this.rows = Math.ceil(height / cellSize);
    this.head = new Int32Array(this.cols * this.rows);
    this.next = new Int32Array(MAX_ROBOTS);
  }

  /** Rebuilds cell buckets from tick-start robot positions. */
  rebuild(robots: Robots): void {
    this.head.fill(-1);
    for (let id = 0; id < robots.count; id += 1) {
      this.px[id] = robots.x[id];
      this.py[id] = robots.y[id];
      this.states[id] = robots.working[id];

      const cx = clamp(Math.floor(robots.x[id] / this.cellSize), 0, this.cols - 1);
      const cy = clamp(Math.floor(robots.y[id] / this.cellSize), 0, this.rows - 1);
      const cell = cy * this.cols + cx;
      this.next[id] = this.head[cell];
      this.head[cell] = id;
    }
  }

  /** Snapshot position of a robot. */
  x(id: number): number {
    return this.px[id];
  }

  /** Reads a robot's snapshot y position. */
  y(id: number): number {
    return this.py[id];
  }

  /** Reports whether a robot was working at snapshot time. */
  isWorking(id: number): boolean {
    return this.states[id] === 1;
  }

  /**
   * Neighbours within `radius`, sorted by (distance, id) as the determinism
   * rules require. The returned array is reused; copy it if it must persist.
   */
  query(x: number, y: number, radius: number): readonly number[] {
    const result = this.candidates;
    result.length = 0;
    const minX = clamp(Math.floor((x - radius) / this.cellSize), 0, this.cols - 1);
    const maxX = clamp(Math.floor((x + radius) / this.cellSize), 0, this.cols - 1);
    const minY = clamp(Math.floor((y - radius) / this.cellSize), 0, this.rows - 1);
    const maxY = clamp(Math.floor((y + radius) / this.cellSize), 0, this.rows - 1);
    const radius2 = radius * radius;

    for (let cy = minY; cy <= maxY; cy += 1) {
      for (let cx = minX; cx <= maxX; cx += 1) {
        let id = this.head[cy * this.cols + cx];
        while (id !== -1) {
          const dx = this.px[id] - x;
          const dy = this.py[id] - y;
          if (dx * dx + dy * dy <= radius2) {
            result.push(id);
          }
          id = this.next[id];
        }
      }
    }

    result.sort((a, b) => {
      const da = distance2(this.px[a] - x, this.py[a] - y);
      const db = distance2(this.px[b] - x, this.py[b] - y);
      if (da !== db) {
        return da - db;
      }
      return a - b;
    });
    this.hits += result.length;
    return result;
  }

  /** Diagnostics for the inspector/tests, not part of the simulation. */
  get candidateHits(): number {
    return this.hits;
  }
}

/** Squared distance helper used for deterministic sorting. */
function distance2(dx: number, dy: number): number {
  return dx * dx + dy * dy;
}

/** Clamps a number into an inclusive range. */
function clamp(value: number, min: number, max: number): number {
  if (value < min) {
    return min;
  }
  if (value > max) {
    return max;
  }
  return value;
}

/** Moves in sub-steps and slides along blocked axes. */
export function moveToward(
  robots: Robots,
  id: number,
  stepX: number,
  stepY: number,
  terrain: Terrain,
  subSteps = 4,
  blockedAt: (x: number, y: number) => boolean = (x, y) =>
    terrain.isBlockedAt(x, y)
): void {
  const sx = stepX / subSteps;
  const sy = stepY / subSteps;
  for (let i = 0; i < subSteps; i += 1) {
    const nx = robots.x[id] + sx;
    const ny = robots.y[id] + sy;
    if (!blockedAt(nx, ny)) {
      robots.x[id] = nx;
      robots.y[id] = ny;
      continue;
    }
    // Slide along whichever axis remains open.
    if (!blockedAt(nx, robots.y[id])) {
      robots.x[id] = nx;
    }
    if (!blockedAt(robots.x[id], ny)) {
      robots.y[id] = ny;
    }
  }
}
