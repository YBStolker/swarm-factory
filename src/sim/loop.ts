import { TICK_MS, type Speed } from "./protocol";

export interface AdvanceResult {
  /** Fixed steps to run this frame. */
  steps: number;
  /** Leftover time, carried to the next frame. */
  acc: number;
  /** Steps skipped because the frame took too long. */
  dropped: number;
}

/**
 * Fixed-timestep scheduling. The accumulator only decides *how many* steps to
 * run; every step is identical, which is why 1x and 4x reach the same state at
 * the same tick. Capped so a slow frame cannot spiral.
 */
export function advance(
  acc: number,
  elapsedMs: number,
  speed: Speed,
  maxSteps = 8
): AdvanceResult {
  if (speed === 0) {
    return { steps: 0, acc: 0, dropped: 0 };
  }

  let remaining = acc + elapsedMs * speed;
  let steps = 0;

  while (remaining >= TICK_MS && steps < maxSteps) {
    remaining -= TICK_MS;
    steps += 1;
  }

  let dropped = 0;
  if (remaining >= TICK_MS) {
    dropped = Math.floor(remaining / TICK_MS);
    remaining = 0;
  }

  return { steps, acc: remaining, dropped };
}
