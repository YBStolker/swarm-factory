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
 * Normalizes a movement delta for positioning attached decoration such as the
 * held-item pip. A stale direction is kept when the robot is momentarily still,
 * preventing the pip from snapping back to a default corner between ticks.
 */
export function unitDirection(
  deltaX: number,
  deltaY: number,
  previousX = Math.SQRT1_2,
  previousY = -Math.SQRT1_2
): { x: number; y: number } {
  const length = Math.sqrt(deltaX * deltaX + deltaY * deltaY);
  if (length < 1e-6) {
    return { x: previousX, y: previousY };
  }
  return { x: deltaX / length, y: deltaY / length };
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
