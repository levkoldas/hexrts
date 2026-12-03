import { describe, expect, it } from 'vitest';
import { EntityHandleSet } from '../src/core/entitySets';

const handle = (index: number, generation: number): number =>
  (index | (generation << 20)) >>> 0;

describe('EntityHandleSet', () => {
  it('never treats the null entity as present', () => {
    const set = new EntityHandleSet();
    expect(set.has(0)).toBe(false);
    expect(set.delete(0)).toBe(false);
    set.add(0);
    expect(set.size).toBe(0);
    set.add(5);
    expect(set.has(0)).toBe(false);
  });
  it('replaces stale entries when a recycled index enters the set', () => {
    const set = new EntityHandleSet();
    const first = handle(7, 1);
    const second = handle(7, 2);
    set.add(first);
    set.add(second);
    expect(set.size).toBe(1);
    expect([...set]).toEqual([second]);
    expect(set.delete(first)).toBe(false);
    expect(set.delete(second)).toBe(true);
    expect(set.size).toBe(0);
  });

  it('keeps indexed positions correct through high-generation churn', () => {
    const set = new EntityHandleSet();
    const handles: number[] = [];
    for (let i = 0; i < 200; i++) {
      const value = handle(i, 3000 + i);
      handles.push(value);
      set.add(value);
    }
    expect(set.size).toBe(200);
    for (let i = 0; i < 200; i += 2) expect(set.delete(handles[i]!)).toBe(true);
    expect(set.size).toBe(100);
    expect(handles.filter((value) => set.has(value))).toHaveLength(100);
    set.set([handles[1]!, handles[1]!, handles[199]!]);
    expect(set.size).toBe(2);
    expect([...set]).toEqual([handles[1], handles[199]]);
    set.clear();
    expect(set.size).toBe(0);
    expect([...set]).toEqual([]);
  });
});
