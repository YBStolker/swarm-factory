/** Clamps an interpolation factor into 0..1. */
export function clamp01(value: number): number {
  if (value < 0) {
    return 0;
  }
  if (value > 1) {
    return 1;
  }
  return value;
}

/** Linearly interpolates between two numbers. */
export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/**
 * Fraction of a tick elapsed since the newest snapshot arrived. Rendering
 * between the previous and newest snapshot lags one tick but never stutters.
 */
export function alphaFor(elapsedMs: number, tickMs: number): number {
  if (tickMs <= 0) {
    return 1;
  }
  return clamp01(elapsedMs / tickMs);
}
