import type { Terrain } from "./terrain";

const SQRT2 = Math.sqrt(2);
const DIRS = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
  [1, 1],
  [1, -1],
  [-1, 1],
  [-1, -1],
] as const;

export interface Path {
  /** Flat x, y tile pairs, excluding the start tile and including the goal. */
  readonly points: Int32Array;
  readonly length: number;
  readonly startX: number;
  readonly startY: number;
  readonly goalX: number;
  readonly goalY: number;
}

/**
 * A* over the 8-connected walkable tiles. The heuristic is octile distance. The
 * open list is a binary heap ordered by (f, h, node index), which makes equal
 * paths resolve identically on every run.
 */
export function findPath(
  terrain: Terrain,
  startX: number,
  startY: number,
  goalX: number,
  goalY: number,
  blockedAt: (x: number, y: number) => boolean = (x, y) =>
    terrain.isBlocked(x, y)
): Path | null {
  const start = terrain.nearestFree(startX, startY, 3, blockedAt);
  const goal = terrain.nearestFree(goalX, goalY, 8, blockedAt);
  const width = terrain.width;
  const height = terrain.height;

  if (blockedAt(start.x, start.y) || blockedAt(goal.x, goal.y)) {
    return null;
  }

  const nodeCount = width * height;
  const startNode = start.y * width + start.x;
  const goalNode = goal.y * width + goal.x;

  if (startNode === goalNode) {
    return {
      points: new Int32Array(0),
      length: 0,
      startX: start.x,
      startY: start.y,
      goalX: goal.x,
      goalY: goal.y,
    };
  }

  ensureScratch(nodeCount);
  const gScore = scratch.gScore;
  const cameFrom = scratch.cameFrom;
  const closed = scratch.closed;
  const stamp = ++scratch.stamp;
  const heap = scratch.heap;
  const heapF = scratch.heapF;
  const heapH = scratch.heapH;
  let heapSize = 0;

  gScore.fill(Number.POSITIVE_INFINITY, 0, nodeCount);
  memset(cameFrom, -1, 0, nodeCount);
  gScore[startNode] = 0;

  heap[0] = startNode;
  heapF[0] = heuristic(start.x, start.y, goal.x, goal.y);
  heapH[0] = heapF[0];
  heapSize = 1;

  while (heapSize > 0) {
    const current = pop(heap, heapF, heapH, heapSize);
    heapSize -= 1;
    if (closed[current] === stamp) {
      continue;
    }
    closed[current] = stamp;

    if (current === goalNode) {
      return reconstruct(cameFrom, current, width, start, goal);
    }

    const cx = current % width;
    const cy = (current - cx) / width;
    const currentG = gScore[current];

    for (let d = 0; d < DIRS.length; d += 1) {
      const dx = DIRS[d][0];
      const dy = DIRS[d][1];
      const nx = cx + dx;
      const ny = cy + dy;
      if (blockedAt(nx, ny)) {
        continue;
      }
      if (dx !== 0 && dy !== 0) {
        // No corner cutting: both orthogonal neighbours must be open.
        if (blockedAt(cx + dx, cy) || blockedAt(cx, cy + dy)) {
          continue;
        }
      }

      const next = ny * width + nx;
      if (closed[next] === stamp) {
        continue;
      }

      const stepCost = dx !== 0 && dy !== 0 ? SQRT2 : 1;
      const tentative = currentG + stepCost;
      if (tentative >= gScore[next]) {
        continue;
      }

      gScore[next] = tentative;
      cameFrom[next] = current;
      const f = tentative + heuristic(nx, ny, goal.x, goal.y);
      const h = heuristic(nx, ny, goal.x, goal.y);
      heap[heapSize] = next;
      heapF[heapSize] = f;
      heapH[heapSize] = h;
      heapSize += 1;
      siftUp(heap, heapF, heapH, heapSize - 1);
    }
  }

  return null;
}

/** Rebuilds a path by walking parent links from goal to start. */
function reconstruct(
  cameFrom: Int32Array,
  node: number,
  width: number,
  start: { x: number; y: number },
  goal: { x: number; y: number }
): Path {
  let length = 0;
  let cursor = node;
  while (cursor !== -1) {
    length += 1;
    cursor = cameFrom[cursor];
  }

  const points = new Int32Array(Math.max(0, length - 1) * 2);
  cursor = node;
  let index = length - 2;
  while (cursor !== -1 && index >= 0) {
    const x = cursor % width;
    const y = (cursor - x) / width;
    points[index * 2] = x;
    points[index * 2 + 1] = y;
    cursor = cameFrom[cursor];
    index -= 1;
  }

  return {
    points,
    length: length - 1,
    startX: start.x,
    startY: start.y,
    goalX: goal.x,
    goalY: goal.y,
  };
}

/** Octile distance estimate from one tile to the goal. */
function heuristic(ax: number, ay: number, bx: number, by: number): number {
  const dx = Math.abs(ax - bx);
  const dy = Math.abs(ay - by);
  const min = dx < dy ? dx : dy;
  const max = dx > dy ? dx : dy;
  return max + (SQRT2 - 1) * min;
}

interface Scratch {
  stamp: number;
  gScore: Float64Array;
  cameFrom: Int32Array;
  closed: Uint32Array;
  heap: Int32Array;
  heapF: Float64Array;
  heapH: Float64Array;
}

let scratch: Scratch = {
  stamp: 0,
  gScore: new Float64Array(1),
  cameFrom: new Int32Array(1),
  closed: new Uint32Array(1),
  heap: new Int32Array(1),
  heapF: new Float64Array(1),
  heapH: new Float64Array(1),
};

/** Grows reusable A* scratch buffers when the map needs it. */
function ensureScratch(nodeCount: number): void {
  if (scratch.gScore.length >= nodeCount) {
    return;
  }
  const heapSize = Math.max(1024, nodeCount * 12);
  scratch = {
    stamp: scratch.stamp,
    gScore: new Float64Array(nodeCount),
    cameFrom: new Int32Array(nodeCount),
    closed: new Uint32Array(nodeCount),
    heap: new Int32Array(heapSize),
    heapF: new Float64Array(heapSize),
    heapH: new Float64Array(heapSize),
  };
}

/** Fills a typed array slice with one value. */
function memset(
  target: Int32Array,
  value: number,
  from: number,
  to: number
): void {
  for (let i = from; i < to; i += 1) {
    target[i] = value;
  }
}

/** Removes and returns the lowest-priority open node. */
function pop(
  heap: Int32Array,
  heapF: Float64Array,
  heapH: Float64Array,
  size: number
): number {
  const result = heap[0];
  const last = size - 1;
  if (last > 0) {
    heap[0] = heap[last];
    heapF[0] = heapF[last];
    heapH[0] = heapH[last];
    siftDown(heap, heapF, heapH, last);
  }
  return result;
}

/** Restores the binary min-heap invariant upward. */
function siftUp(
  heap: Int32Array,
  heapF: Float64Array,
  heapH: Float64Array,
  index: number
): void {
  let child = index;
  while (child > 0) {
    const parent = (child - 1) >> 1;
    if (!less(heap, heapF, heapH, child, parent)) {
      break;
    }
    swap(heap, heapF, heapH, child, parent);
    child = parent;
  }
}

/** Restores the binary min-heap invariant downward. */
function siftDown(
  heap: Int32Array,
  heapF: Float64Array,
  heapH: Float64Array,
  size: number
): void {
  let parent = 0;
  for (;;) {
    const left = parent * 2 + 1;
    if (left >= size) {
      return;
    }
    const right = left + 1;
    let best = left;
    if (right < size && less(heap, heapF, heapH, right, left)) {
      best = right;
    }
    if (!less(heap, heapF, heapH, best, parent)) {
      return;
    }
    swap(heap, heapF, heapH, parent, best);
    parent = best;
  }
}

/** Orders heap nodes by f, then h, then node index. */
function less(
  heap: Int32Array,
  heapF: Float64Array,
  heapH: Float64Array,
  a: number,
  b: number
): boolean {
  if (heapF[a] !== heapF[b]) {
    return heapF[a] < heapF[b];
  }
  if (heapH[a] !== heapH[b]) {
    return heapH[a] < heapH[b];
  }
  return heap[a] < heap[b];
}

/** Swaps two heap entries in both parallel arrays. */
function swap(
  heap: Int32Array,
  heapF: Float64Array,
  heapH: Float64Array,
  a: number,
  b: number
): void {
  const node = heap[a];
  heap[a] = heap[b];
  heap[b] = node;
  const f = heapF[a];
  heapF[a] = heapF[b];
  heapF[b] = f;
  const h = heapH[a];
  heapH[a] = heapH[b];
  heapH[b] = h;
}

/** Bounded LRU of recently computed paths. */
export class PathCache {
  private readonly map = new Map<string, Path | null>();
  hits = 0;
  misses = 0;

  /** Creates an LRU path cache with a fixed capacity. */
  constructor(private readonly capacity = 512) {}

  /** Looks up a cached path or runs one bounded A* search. */
  get(
    terrain: Terrain,
    startX: number,
    startY: number,
    goalX: number,
    goalY: number,
    version = 0,
    blockedAt?: (x: number, y: number) => boolean
  ): Path | null {
    const key = `${startX},${startY},${goalX},${goalY},${version}`;
    if (this.map.has(key)) {
      this.hits += 1;
      const value = this.map.get(key) ?? null;
      this.map.delete(key);
      this.map.set(key, value);
      return value;
    }

    this.misses += 1;
    const value = findPath(
      terrain,
      startX,
      startY,
      goalX,
      goalY,
      blockedAt
    );
    this.map.set(key, value);
    if (this.map.size > this.capacity) {
      const oldest = this.map.keys().next();
      if (!oldest.done) {
        this.map.delete(oldest.value);
      }
    }
    return value;
  }

  /** Drops every cached path after the blocking map changes. */
  clear(): void {
    this.map.clear();
    this.hits = 0;
    this.misses = 0;
  }
}
