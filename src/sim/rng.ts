/**
 * Seeded PRNG. Everything random in the sim comes from here, never from
 * Math.random(), so two runs with the same seed are identical.
 */
export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    const next = nextMulberry32(state);
    state = next.state;
    return next.value;
  };
}

/** Advances one mulberry32 step and returns its value plus the next state. */
export function nextMulberry32(state: number): { value: number; state: number } {
  const nextState = (state + 0x6d2b79f5) >>> 0;
  let mixed = nextState;
  mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1);
  mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
  return {
    value: ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296,
    state: nextState,
  };
}
