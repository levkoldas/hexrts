import { describe, expect, it } from 'vitest';
import {
  axialDistance,
  axialRing,
  axialToOffset,
  offsetDistance,
  offsetToAxial,
} from '../src/core/hex';

describe('hex coordinate math', () => {
  it('round-trips odd-r offset and axial coordinates', () => {
    for (let row = 0; row < 32; row++) {
      for (let col = 0; col < 32; col++) {
        const axial = offsetToAxial(col, row);
        const back = axialToOffset(axial.q, axial.r);
        expect(back).toEqual({ col, row });
      }
    }
  });

  it('computes correct hex distances', () => {
    expect(offsetDistance(0, 0, 1, 0)).toBe(1);
    expect(offsetDistance(0, 0, 2, 0)).toBe(2);
    expect(offsetDistance(0, 0, 0, 1)).toBe(1);
    expect(offsetDistance(5, 5, 5, 5)).toBe(0);
    const a = offsetToAxial(10, 14);
    const b = offsetToAxial(18, 9);
    expect(axialDistance(a.q, a.r, b.q, b.r)).toBe(11);
  });

  it('builds axial rings with the expected cardinality', () => {
    for (let r = 1; r <= 6; r++) {
      const ring = axialRing(0, 0, r);
      expect(ring).toHaveLength(6 * r);
      expect(new Set(ring.map((h) => `${h.q},${h.r}`)).size).toBe(ring.length);
      for (const h of ring) expect(axialDistance(h.q, h.r, 0, 0)).toBe(r);
    }
  });
});
