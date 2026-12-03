import { describe, expect, it } from 'vitest';
import type { Transform } from '../src/sim/components';
import { presentationPosition } from '../src/render/presentation';

function transform(): Transform {
  return {
    px: 0,
    py: 1,
    pz: 0,
    x: 10,
    y: 3,
    z: 20,
    yaw: 0,
    pyaw: 0,
    turretYaw: 0,
    pturretYaw: 0,
    scaleY: 1,
  };
}

describe('presentation interpolation', () => {
  it('returns the same interpolated position used by rendered models', () => {
    const out = presentationPosition(42, transform(), 0.25, 0, false, { x: 0, y: 0, z: 0 });
    expect(out).toEqual({ x: 2.5, y: 1.5, z: 5 });
  });

  it('adds a deterministic airborne bob only to aircraft', () => {
    const at = (time: number, air: boolean): number =>
      presentationPosition(42, transform(), 0.5, time, air, {
        x: 0,
        y: 0,
        z: 0,
      }).y;
    const times = [0.4, 1.25, 2.1];
    const ground = times.map((time) => at(time, false));
    const air = times.map((time) => at(time, true));
    expect(ground).toEqual([2, 2, 2]);
    expect(air).toEqual(
      times.map((time) => 2 + Math.sin(time * 2.1 + (42 & 255) * 0.7) * 0.22),
    );
    expect(air).not.toEqual(ground);
    for (const y of air) {
      expect(Number.isFinite(y)).toBe(true);
      expect(y).toBeGreaterThan(1);
      expect(y).toBeLessThan(3);
    }
  });
});
