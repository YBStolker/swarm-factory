import { describe, expect, it } from "vitest";
import {
  HEX_HEIGHT,
  hexCenter,
  hexDistance,
  hexNeighbors,
  hexTileAt,
} from "../../src/sim/hex";

describe("hex geometry", () => {
  it("round-trips every hex centre through pixel-to-tile conversion", () => {
    for (let row = 0; row < 128; row += 1) {
      for (let col = 0; col < 128; col += 1) {
        const center = hexCenter(col, row);
        const tile = hexTileAt(center.x, center.y);
        expect(tile).toEqual({ x: col, y: row });
      }
    }
  });

  it("returns six reciprocal neighbours at distance one", () => {
    for (const [col, row] of [
      [10, 10],
      [11, 10],
      [64, 64],
      [65, 64],
    ] as const) {
      const neighbours = hexNeighbors(col, row);
      expect(neighbours).toHaveLength(6);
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

  it("uses the expected flat-top row offset", () => {
    expect(hexCenter(0, 0).y).toBe(0);
    expect(hexCenter(1, 0).y).toBeCloseTo(HEX_HEIGHT / 2);
    expect(hexCenter(2, 0).y).toBe(0);
    expect(hexCenter(0, 1).y).toBeCloseTo(HEX_HEIGHT);
  });
});
