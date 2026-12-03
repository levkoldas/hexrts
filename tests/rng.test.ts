import { describe, expect, it } from 'vitest';
import { Rng, hash2 } from '../src/core/rng';

describe('deterministic hash2', () => {
  it('mixes 32-bit inputs without floating-point precision loss', () => {
    expect(hash2(123456789, 987654321, 0xdeadbeef)).toBeCloseTo(
      0.604686614125967,
      12,
    );
  });
});

describe('Rng', () => {
  it('produces the documented mulberry32 sequence', () => {
    const rng = new Rng(123);
    expect(Array.from({ length: 8 }, () => rng.nextU32())).toEqual([
      3381219976, 766838775, 2127363934, 993692063,
      1614012641, 3579227506, 3709479727, 3990426738,
    ]);
  });

  it('keeps seed 0 distinct from the old fallback seed', () => {
    const zero = new Rng(0);
    const magic = new Rng(0x9e3779b9);
    expect(zero.state()).toBe(0);
    expect(zero.nextU32()).not.toBe(magic.nextU32());
  });

  it('advances state by the mulberry32 constant on every draw', () => {
    const rng = new Rng(123);
    for (let i = 0; i < 20; i++) {
      const before = rng.state();
      rng.nextU32();
      expect(rng.state()).toBe((before + 0x6d2b79f5) >>> 0);
    }
  });

  it('keeps float and range outputs in their documented intervals', () => {
    const rng = new Rng(0xffffffff);
    for (let i = 0; i < 10000; i++) {
      const value = rng.float();
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThan(1);
      const ranged = rng.range(-3, 7);
      expect(ranged).toBeGreaterThanOrEqual(-3);
      expect(ranged).toBeLessThan(7);
    }
  });

  it('wraps signed and oversized seeds into the same uint32 space', () => {
    expect(new Rng(-1).state()).toBe(new Rng(0xffffffff).state());
    expect(new Rng(0x100000001).state()).toBe(new Rng(1).state());
  });
});
