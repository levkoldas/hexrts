/**
 * Deterministic RNG for simulation. Never use Math.random inside the sim.
 * Mulberry32: fast, tiny, good enough distribution for games, 32-bit state.
 */
export class Rng {
  private s: number;

  constructor(seed: number) {
    // State 0 is valid for mulberry32; substituting a magic value here made
    // seeds 0 and 0x9e3779b9 indistinguishable for the whole stream.
    this.s = seed >>> 0;
  }

  state(): number {
    return this.s;
  }

  nextU32(): number {
    let t = (this.s = (this.s + 0x6d2b79f5) >>> 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (t ^ (t >>> 14)) >>> 0;
  }

  float(): number {
    return this.nextU32() / 4294967296;
  }

  range(min: number, max: number): number {
    return min + this.float() * (max - min);
  }

}

/** Cheap deterministic hash for map decoration / visual jitter. */
export function hash2(x: number, y: number, seed = 0): number {
  let h =
    (Math.imul(x, 374761393) +
      Math.imul(y, 668265263) +
      Math.imul(seed, 1442695041)) |
    0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** FNV-1a over a stream of 32-bit words, used for desync checksums. */
export function fnv1a(hash: number, value: number): number {
  let h = hash ^ (value >>> 0);
  h = Math.imul(h, 16777619);
  return h >>> 0;
}

/** Cryptographically seeded 32-bit seed; falls back only if unavailable. */
export function randomSeed(): number {
  const buf = new Uint32Array(1);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(buf);
    return buf[0]! >>> 0;
  }
  return Math.floor(Math.random() * 0xffffffff) >>> 0;
}
