import { describe, expect, it } from 'vitest';
import { defineComponent, Ecs } from '../src/sim/ecs';

const Value = defineComponent<{ value: number }>('audit-value');

describe('entity handle lifetime', () => {
  it('rejects invalid capacities instead of hanging or creating dead handles', () => {
    expect(() => new Ecs(0)).toThrow(/capacity/);
    expect(() => new Ecs(-1)).toThrow(/capacity/);
    expect(() => new Ecs(Number.NaN)).toThrow(/capacity/);
    expect(() => new Ecs(1.5)).toThrow(/capacity/);
  });

  it('rejects 32-bit aliases and fractional handles', () => {
    const ecs = new Ecs(1);
    const entity = ecs.create();
    const value = ecs.add(entity, Value, { value: 1 });
    expect(ecs.isAlive(entity + 2 ** 32)).toBe(false);
    expect(ecs.get(entity + 2 ** 32, Value)).toBeUndefined();
    expect(ecs.isAlive(entity + 0.5)).toBe(false);
    expect(ecs.get(entity + 0.5, Value)).toBeUndefined();
    expect(ecs.get(entity, Value)).toBe(value);
  });

  it('refuses to pack an index beyond the 20-bit handle field', () => {
    const ecs = new Ecs(1);
    const seam = ecs as unknown as { nextIndex: number };
    seam.nextIndex = 0x100000;
    expect(() => ecs.create()).toThrow(/exhausted/);
  });

  it('retires an index instead of making an old handle alive after generation wrap', () => {
    const ecs = new Ecs(1);
    const old = ecs.create();
    ecs.add(old, Value, { value: 1 });
    ecs.destroy(old);
    for (let i = 0; i < 4094; i++) {
      const cycle = ecs.create();
      ecs.destroy(cycle);
    }
    const fresh = ecs.create();
    expect(fresh).not.toBe(old);
    expect(ecs.isAlive(old)).toBe(false);
    expect(ecs.get(old, Value)).toBeUndefined();
    expect(() => ecs.add(old, Value, { value: 2 })).toThrow(/dead entity/);
    expect(ecs.isAlive(fresh)).toBe(true);
  });

  it('keeps recycled handles valid when the generation crosses the sign bit', () => {
    const ecs = new Ecs(1);
    const first = ecs.create();
    ecs.destroy(first);

    // Generation 0x800 sets bit 31 of the packed handle. It is reachable after
    // 2,047 reuses of a single index, which sustained projectile churn can hit
    // within a normal match.
    for (let i = 0; i < 2046; i++) {
      const entity = ecs.create();
      ecs.destroy(entity);
    }

    const highGeneration = ecs.create();
    expect(highGeneration).toBeGreaterThan(0);
    expect(ecs.isAlive(highGeneration)).toBe(true);
    const value = ecs.add(highGeneration, Value, { value: 7 });
    expect(ecs.get(highGeneration, Value)).toBe(value);
  });

  it('rejects component reads through stale handles after index reuse', () => {
    const ecs = new Ecs(1);
    const old = ecs.create();
    ecs.add(old, Value, { value: 1 });
    ecs.destroy(old);

    const fresh = ecs.create();
    ecs.add(fresh, Value, { value: 2 });

    expect(ecs.get(old, Value)).toBeUndefined();
    expect(ecs.get(fresh, Value)?.value).toBe(2);
  });
});
