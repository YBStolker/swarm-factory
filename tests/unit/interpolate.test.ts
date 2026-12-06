import { describe, expect, it } from "vitest";
import { alphaFor, clamp01, lerp } from "../../src/render/interpolate";

describe("interpolation", () => {
  it("clamps alpha to a tick", () => {
    expect(alphaFor(-10, 50)).toBe(0);
    expect(alphaFor(25, 50)).toBe(0.5);
    expect(alphaFor(100, 50)).toBe(1);
  });

  it("handles a zero tick length", () => {
    expect(alphaFor(10, 0)).toBe(1);
  });

  it("lerps between snapshots", () => {
    expect(lerp(0, 10, 0)).toBe(0);
    expect(lerp(0, 10, 0.5)).toBe(5);
    expect(lerp(0, 10, 1)).toBe(10);
  });

  it("exposes clamp01", () => {
    expect(clamp01(-1)).toBe(0);
    expect(clamp01(2)).toBe(1);
  });
});
