/**
 * Square-grid geometry. The module keeps its historical `hex` filename so the
 * simulation and renderer imports stay stable while every tile is now a square.
 *
 * Tile `(x, y)` is centred exactly at world position `(x, y)`. The square spans
 * `x ± 0.5` and `y ± 0.5`, so integer positions are tile centres and a position
 * is never scaled or offset before it reaches the grid.
 */
export interface HexTile {
  x: number;
  y: number;
}

/** Horizontal distance between square centres, in tile units. */
export const HEX_WIDTH = 1;
/** Vertical distance between square centres, in tile units. */
export const HEX_HEIGHT = 1;
/** Maximum centre distance between two adjacent squares (the diagonal). */
export const HEX_STEP = Math.SQRT2;
/** Robot interaction range in tile units: the width of one tile. */
export const INTERACT_RANGE = 1;

/** Centre x of a square column, in tile units. */
export function hexCenterX(col: number): number {
  return col;
}

/** Centre y of a square row, in tile units. */
export function hexCenterY(_col: number, row: number): number {
  return row;
}

/** Centre of a square in simulation tile units. */
export function hexCenter(col: number, row: number): { x: number; y: number } {
  return { x: hexCenterX(col), y: hexCenterY(col, row) };
}

/** Square corner offsets around a centre, in clockwise order. */
export function hexCornerOffsets(
  radius = 0.5
): ReadonlyArray<{ x: number; y: number }> {
  return [
    { x: -radius, y: -radius },
    { x: radius, y: -radius },
    { x: radius, y: radius },
    { x: -radius, y: radius },
  ];
}

/** Converts a simulation point into the containing square tile. */
export function hexTileAt(x: number, y: number): HexTile {
  return { x: Math.round(x), y: Math.round(y) };
}

/** Square-grid step distance between two tiles. */
export function hexDistance(
  ax: number,
  ay: number,
  bx: number,
  by: number
): number {
  return Math.max(Math.abs(ax - bx), Math.abs(ay - by));
}

/** The eight neighbours of a square tile, in deterministic clockwise order. */
export function hexNeighbors(col: number, row: number): HexTile[] {
  return [
    { x: col, y: row - 1 },
    { x: col + 1, y: row - 1 },
    { x: col + 1, y: row },
    { x: col + 1, y: row + 1 },
    { x: col, y: row + 1 },
    { x: col - 1, y: row + 1 },
    { x: col - 1, y: row },
    { x: col - 1, y: row - 1 },
  ];
}

/** Render-space origin for the leftmost square centre, in tile units. */
export const HEX_RENDER_ORIGIN_X = 0.5;
/** Render-space origin for the top square centre, in tile units. */
export const HEX_RENDER_ORIGIN_Y = 0.5;
