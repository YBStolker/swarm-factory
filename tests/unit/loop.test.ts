import { describe, expect, it } from "vitest";
import { advance } from "../../src/sim/loop";
import { TICK_MS, type Speed } from "../../src/sim/protocol";

/** Drive `advance` the way the worker does: one call per rendered frame. */
function stepsOver(elapsedMs: number, speed: Speed, frameMs = 25): number {
  let accumulator = 0;
  let steps = 0;

  for (let t = 0; t < elapsedMs; t += frameMs) {
    const dt = Math.min(frameMs, elapsedMs - t);
    const result = advance(accumulator, dt, speed);
    accumulator = result.acc;
    steps += result.steps;
  }

  return steps;
}

describe("advance", () => {
  it("runs 20 steps per simulated second at 1x", () => {
    expect(stepsOver(1000, 1)).toBe(20);
  });

  it("runs 80 steps per simulated second at 4x", () => {
    expect(stepsOver(1000, 4)).toBe(80);
  });

  it("scales linearly with speed", () => {
    expect(stepsOver(2000, 4)).toBe(stepsOver(2000, 1) * 4);
  });

  it("does nothing while paused", () => {
    expect(advance(37, 1000, 0)).toEqual({ steps: 0, acc: 0, dropped: 0 });
  });

  it("carries the remainder into the next frame", () => {
    const result = advance(0, TICK_MS + 10, 1);
    expect(result.steps).toBe(1);
    expect(result.acc).toBeCloseTo(10);
  });

  it("caps catch-up and drops the backlog", () => {
    const result = advance(0, 10_000, 1, 8);
    expect(result.steps).toBe(8);
    expect(result.dropped).toBeGreaterThan(0);
    expect(result.acc).toBe(0);
  });
});
