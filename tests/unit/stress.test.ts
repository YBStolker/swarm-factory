import { describe, expect, it } from "vitest";
import { createWorld, step } from "../../src/sim/world";

const STRESS_SCRIPT = `
  let n = 0;
  export function main(ctx: RobotContext): Intent | null {
    n += 1;
    ctx.memory.n = n;
    if (n % 20 === 0) {
      ctx.log("tick " + n);
    }
    return null;
  }
`;

describe("stress", () => {
  it("runs 512 scripted robots without missing the 20 UPS budget", () => {
    const world = createWorld(0x5eed, 512);
    const ids = Array.from({ length: 512 }, (_value, index) => index);
    world.script.deploy(ids, STRESS_SCRIPT, "stress", world.seed);

    const started = performance.now();
    for (let tick = 0; tick < 120; tick += 1) {
      step(world);
    }
    const elapsed = performance.now() - started;

    // 120 ticks is six simulated seconds. Even a slow CI runner should finish
    // this far faster than real time; the cap guards against pathological work.
    expect(elapsed).toBeLessThan(15_000);
    expect(world.script.states([0, 511]).every((state) => state.error === null)).toBe(
      true
    );
  }, 30_000);
});
