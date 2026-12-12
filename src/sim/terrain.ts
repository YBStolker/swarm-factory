import { mulberry32 } from "./rng";
import type { ResourceKind } from "../content";
import {
  HEX_HEIGHT,
  HEX_WIDTH,
  hexCenter,
  hexDistance,
  hexTileAt,
} from "./hex";

export const MAP_W = 128;
export const MAP_H = 128;
export const CHUNK_SIZE = 32;
/** Simulation-space span of the hex map, including edge padding. */
export const MAP_SPAN_W = MAP_W * HEX_WIDTH + 2;
export const MAP_SPAN_H = (MAP_H + 0.5) * HEX_HEIGHT + 2;

export const GRASS = 0;
export const IRON = 1;
export const COPPER = 2;
export const COAL = 3;
export const ROCK = 4;

/** True when a terrain tile contains one of the ore structures. */
export function isOreKind(kind: number): boolean {
  return kind === IRON || kind === COPPER || kind === COAL;
}

export interface Chunk {
  readonly cx: number;
  readonly cy: number;
  readonly size: number;
  readonly tiles: Uint8Array;
}

export interface ChunkData {
  cx: number;
  cy: number;
  size: number;
  tiles: Uint8Array;
}

/**
 * The map is stored as square chunks, each with its own tile buffer. Systems
 * never need the whole map at once: blocking tests, pathfinding, spawning and
 * the renderer all work chunk by chunk.
 */
export class Terrain {
  readonly width: number;
  readonly height: number;
  readonly chunkSize: number;
  readonly chunkCols: number;
  readonly chunkRows: number;
  readonly chunks: Chunk[];

  /** Allocates tile storage and a blocked-flag bitmap. */
  constructor(width: number, height: number, chunkSize = CHUNK_SIZE) {
    this.width = width;
    this.height = height;
    this.chunkSize = chunkSize;
    this.chunkCols = Math.ceil(width / chunkSize);
    this.chunkRows = Math.ceil(height / chunkSize);
    this.chunks = [];

    for (let cy = 0; cy < this.chunkRows; cy += 1) {
      for (let cx = 0; cx < this.chunkCols; cx += 1) {
        this.chunks.push({
          cx,
          cy,
          size: chunkSize,
          tiles: new Uint8Array(chunkSize * chunkSize),
        });
      }
    }
  }

  /** Reads one tile kind, returning ROCK outside the map. */
  get(tx: number, ty: number): number {
    if (tx < 0 || ty < 0 || tx >= this.width || ty >= this.height) {
      return ROCK;
    }
    const cx = Math.floor(tx / this.chunkSize);
    const cy = Math.floor(ty / this.chunkSize);
    const lx = tx - cx * this.chunkSize;
    const ly = ty - cy * this.chunkSize;
    return this.chunks[cy * this.chunkCols + cx].tiles[
      ly * this.chunkSize + lx
    ];
  }

  /** Writes one tile kind inside map bounds. */
  set(tx: number, ty: number, value: number): void {
    if (tx < 0 || ty < 0 || tx >= this.width || ty >= this.height) {
      return;
    }
    const cx = Math.floor(tx / this.chunkSize);
    const cy = Math.floor(ty / this.chunkSize);
    const lx = tx - cx * this.chunkSize;
    const ly = ty - cy * this.chunkSize;
    this.chunks[cy * this.chunkCols + cx].tiles[
      ly * this.chunkSize + lx
    ] = value;
  }

  /** Reports whether a tile blocks movement. Ore is walked around, not over. */
  isBlocked(tx: number, ty: number): boolean {
    const kind = this.get(tx, ty);
    return kind === ROCK || isOreKind(kind);
  }

  /** Reports whether a fractional world position is inside a blocked hex. */
  isBlockedAt(x: number, y: number): boolean {
    const tile = hexTileAt(x, y);
    return this.isBlocked(tile.x, tile.y);
  }

  /** Splits the terrain into chunk buffers for the renderer. */
  chunkData(): ChunkData[] {
    return this.chunks.map((chunk) => ({
      cx: chunk.cx,
      cy: chunk.cy,
      size: chunk.size,
      tiles: chunk.tiles.slice(),
    }));
  }

  /** Searches the hex ring around a tile for the nearest unblocked tile. */
  nearestFree(
    tx: number,
    ty: number,
    maxRadius = 8,
    blockedAt: (x: number, y: number) => boolean = (x, y) =>
      this.isBlocked(x, y)
  ): { x: number; y: number } {
    const cx = Math.floor(tx);
    const cy = Math.floor(ty);
    if (!blockedAt(cx, cy)) {
      return { x: cx, y: cy };
    }

    const candidates: Array<{ x: number; y: number; distance: number }> = [];
    for (let y = cy - maxRadius; y <= cy + maxRadius; y += 1) {
      for (let x = cx - maxRadius; x <= cx + maxRadius; x += 1) {
        if (blockedAt(x, y)) {
          continue;
        }
        candidates.push({ x, y, distance: hexDistance(cx, cy, x, y) });
      }
    }
    candidates.sort(
      (a, b) => a.distance - b.distance || a.y - b.y || a.x - b.x
    );
    return candidates[0] ?? { x: cx, y: cy };
  }

  /** Free tile centres around `(tx, ty)`, one robot per tile. */
  spawnPositions(count: number, tx = Math.floor(MAP_W / 2), ty = Math.floor(MAP_H / 2)): { x: number; y: number }[] {
    const positions: { x: number; y: number }[] = [];
    const used = new Set<number>();

    for (let radius = 0; positions.length < count && radius < 64; radius += 1) {
      for (let y = ty - radius; y <= ty + radius; y += 1) {
        for (let x = tx - radius; x <= tx + radius; x += 1) {
          if (Math.abs(x - tx) !== radius && Math.abs(y - ty) !== radius) {
            continue;
          }
          if (this.isBlocked(x, y)) {
            continue;
          }
          const key = y * this.width + x;
          if (used.has(key)) {
            continue;
          }
          used.add(key);
          const center = hexCenter(x, y);
          positions.push({ x: center.x, y: center.y });
          if (positions.length === count) {
            return positions;
          }
        }
      }
    }

    return positions;
  }

  /** Clears a rectangular region to GRASS. */
  clearRect(x: number, y: number, width: number, height: number): void {
    for (let ty = y; ty < y + height; ty += 1) {
      for (let tx = x; tx < x + width; tx += 1) {
        this.set(tx, ty, GRASS);
      }
    }
  }
}

/** Builds the seeded 128x128 map with ore and rock patches. */
export function generateTerrain(seed: number): Terrain {
  const rng = mulberry32(seed);
  const terrain = new Terrain(MAP_W, MAP_H);
  const cx = Math.floor(MAP_W / 2);
  const cy = Math.floor(MAP_H / 2);

  // Ore is placed relative to the base so the first factory has something to
  // work with; rocks are scattered and become the first blocking terrain.
  oreBlob(terrain, rng, cx + 18, cy - 4, 4, IRON);
  oreBlob(terrain, rng, cx + 28, cy + 18, 3, IRON);
  oreBlob(terrain, rng, cx - 12, cy + 20, 3, COPPER);
  oreBlob(terrain, rng, cx - 26, cy - 10, 3, COPPER);
  oreBlob(terrain, rng, cx - 4, cy - 22, 3, COAL);
  oreBlob(terrain, rng, cx + 8, cy + 28, 2, COAL);

  for (let i = 0; i < 9; i += 1) {
    rockBlob(
      terrain,
      Math.floor(rng() * MAP_W),
      Math.floor(rng() * MAP_H),
      2 + Math.floor(rng() * 4)
    );
  }

  // A clear starting yard keeps the first 200 robots out of the rocks and ore.
  terrain.clearRect(cx - 12, cy - 12, 24, 24);
  return terrain;
}

/** Paints a circular ore patch. */
function oreBlob(
  terrain: Terrain,
  rng: () => number,
  cx: number,
  cy: number,
  baseRadius: number,
  kind: number
): void {
  const radius = baseRadius + Math.floor(rng() * 3);
  for (let y = cy - radius; y <= cy + radius; y += 1) {
    for (let x = cx - radius; x <= cx + radius; x += 1) {
      const dx = x - cx;
      const dy = y - cy;
      if (dx * dx + dy * dy <= radius * radius) {
        terrain.set(x, y, kind);
      }
    }
  }
}

/** Paints a circular rock obstacle. */
function rockBlob(
  terrain: Terrain,
  cx: number,
  cy: number,
  radius: number
): void {
  for (let y = cy - radius; y <= cy + radius; y += 1) {
    for (let x = cx - radius; x <= cx + radius; x += 1) {
      const dx = x - cx;
      const dy = y - cy;
      if (dx * dx + dy * dy <= radius * radius) {
        terrain.set(x, y, ROCK);
      }
    }
  }
}

/** Samples a free tile, falling back to the map centre. */
export function randomFreeTile(
  terrain: Terrain,
  rng: () => number
): { x: number; y: number } {
  for (let attempt = 0; attempt < 128; attempt += 1) {
    const x = Math.floor(rng() * terrain.width);
    const y = Math.floor(rng() * terrain.height);
    if (!terrain.isBlocked(x, y)) {
      return { x, y };
    }
  }
  return terrain.nearestFree(
    Math.floor(terrain.width / 2),
    Math.floor(terrain.height / 2)
  );
}

/** Maps a terrain tile to its script-visible resource kind, if any. */
export function resourceKindAt(
  terrain: Terrain,
  x: number,
  y: number
): ResourceKind | null {
  const tile = terrain.get(x, y);
  if (tile === IRON) {
    return "iron_vein";
  }
  if (tile === COPPER) {
    return "copper_vein";
  }
  if (tile === COAL) {
    return "coal_vein";
  }
  return null;
}
