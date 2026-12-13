import { describe, expect, it } from "vitest";
import {
  hexCenter,
  hexDistance,
  hexNeighbors,
  hexTileAt,
} from "../../src/sim/hex";

describe("square geometry", () => {
  it("round-trips every square centre through point-to-tile conversion", () => {
    for (let row = 0; row < 128; row += 1) {
      for (let col = 0; col < 128; col += 1) {
        const center = hexCenter(col, row);
        const tile = hexTileAt(center.x, center.y);
        expect(tile).toEqual({ x: col, y: row });
      }
    }
  });

  it("returns eight reciprocal neighbours at distance one", () => {
    for (const [col, row] of [
      [10, 10],
      [11, 10],
      [64, 64],
      [65, 64],
    ] as const) {
      const neighbours = hexNeighbors(col, row);
      expect(neighbours).toHaveLength(8);
      for (const neighbour of neighbours) {
        expect(hexDistance(col, row, neighbour.x, neighbour.y)).toBe(1);
        expect(
          hexNeighbors(neighbour.x, neighbour.y).some(
            (back) => back.x === col && back.y === row
          )
        ).toBe(true);
      }
    }
  });

  it("puts every square centre on integer coordinates and rounds inside it", () => {
    expect(hexCenter(0, 0)).toEqual({ x: 0, y: 0 });
    expect(hexCenter(3, 4)).toEqual({ x: 3, y: 4 });
    expect(hexTileAt(3.49, 4.49)).toEqual({ x: 3, y: 4 });
    expect(hexTileAt(3.51, 4.49)).toEqual({ x: 4, y: 4 });
  });
});
