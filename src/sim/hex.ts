/** A logical hex tile in odd-q offset coordinates. */
export interface HexTile {
  x: number;
  y: number;
}

/** Horizontal distance between flat-top hex centres, in tile units. */
export const HEX_WIDTH = 1.5;
/** Vertical distance between rows in one column, in tile units. */
export const HEX_HEIGHT = Math.sqrt(3);
/** Centre-to-centre distance between adjacent flat-top hexes, in tile units. */
export const HEX_STEP = HEX_HEIGHT;
/** Conversion constants for the inverse flat-top transform. */
const SQRT3 = Math.sqrt(3);

/** Centre x of a flat-top hex column, in tile units. */
export function hexCenterX(col: number): number {
  return col * HEX_WIDTH;
}

/** Centre y of a flat-top odd-q hex, in tile units. */
export function hexCenterY(col: number, row: number): number {
  return (row + 0.5 * (col & 1)) * HEX_HEIGHT;
}

/** Centre of a flat-top hex in simulation tile units. */
export function hexCenter(col: number, row: number): { x: number; y: number } {
  return { x: hexCenterX(col), y: hexCenterY(col, row) };
}

/** Flat-top corner offsets around a centre, in clockwise order. */
export function hexCornerOffsets(
  radius = 1
): ReadonlyArray<{ x: number; y: number }> {
  const corners: Array<{ x: number; y: number }> = [];
  for (let index = 0; index < 6; index += 1) {
    const angle = (Math.PI / 3) * index;
    corners.push({ x: Math.cos(angle) * radius, y: Math.sin(angle) * radius });
  }
  return corners;
}

/** Converts a simulation point into the containing hex tile. */
export function hexTileAt(x: number, y: number): HexTile {
  const q = (2 / 3) * x;
  const r = (-1 / 3) * x + (SQRT3 / 3) * y;
  const rounded = roundAxial(q, r);
  const row = rounded.r + (rounded.q - (rounded.q & 1)) / 2;
  return { x: rounded.q, y: row };
}

/** Rounds fractional axial coordinates to the nearest hex. */
function roundAxial(q: number, r: number): { q: number; r: number } {
  const s = -q - r;
  let rq = Math.round(q);
  let rr = Math.round(r);
  const rs = Math.round(s);
  const qDiff = Math.abs(rq - q);
  const rDiff = Math.abs(rr - r);
  const sDiff = Math.abs(rs - s);
  if (qDiff > rDiff && qDiff > sDiff) {
    rq = -rr - rs;
  } else if (rDiff > sDiff) {
    rr = -rq - rs;
  }
  return { q: rq, r: rr };
}

/** Converts odd-q offset coordinates into axial coordinates. */
function offsetToAxial(col: number, row: number): { q: number; r: number } {
  return { q: col, r: row - (col - (col & 1)) / 2 };
}

/** Hex-grid step distance between two offset-coordinate tiles. */
export function hexDistance(
  ax: number,
  ay: number,
  bx: number,
  by: number
): number {
  const fromAxial = offsetToAxial(ax, ay);
  const toAxial = offsetToAxial(bx, by);
  const deltaQ = fromAxial.q - toAxial.q;
  const deltaR = fromAxial.r - toAxial.r;
  return (Math.abs(deltaQ) + Math.abs(deltaR) + Math.abs(deltaQ + deltaR)) / 2;
}

/** The six neighbours of an odd-q offset tile, in deterministic order. */
export function hexNeighbors(col: number, row: number): HexTile[] {
  const offsets =
    (col & 1) === 0
      ? [
          [0, -1],
          [1, -1],
          [1, 0],
          [0, 1],
          [-1, 0],
          [-1, -1],
        ]
      : [
          [0, -1],
          [1, 0],
          [1, 1],
          [0, 1],
          [-1, 1],
          [-1, 0],
        ];
  return offsets.map(([dx, dy]) => ({ x: col + dx, y: row + dy }));
}

/** Render-space origin for the leftmost hex centre, in tile units. */
export const HEX_RENDER_ORIGIN_X = 1;
/** Render-space origin for the top row, in tile units. */
export const HEX_RENDER_ORIGIN_Y = HEX_HEIGHT / 2;
