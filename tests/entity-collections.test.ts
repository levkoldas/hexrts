import { describe, expect, it } from 'vitest';
import { EntityHandleSet, EntityMap, EntityStampSet } from '../src/core/entitySets';
import { Ecs, ENTITY_INDEX_MASK } from '../src/sim/ecs';

describe('typed entity collections', () => {
  it('ignores non-integer and out-of-range handles', () => {
    const handles = new EntityHandleSet();
    const map = new EntityMap<string>();
    const stamps = new EntityStampSet();
    stamps.begin();
    for (const value of [Number.NaN, Infinity, -Infinity, 1.5, -1, 0]) {
      handles.add(value);
      expect(map.set(value, 'bad')).toBeUndefined();
      stamps.add(value);
      expect(handles.has(value)).toBe(false);
      expect(map.has(value)).toBe(false);
      expect(stamps.has(value)).toBe(false);
    }
    expect(handles.size).toBe(0);
    expect(map.size).toBe(0);
  });

  it('rejects stamped-set use before begin and wraps stamps safely', () => {
    const stamps = new EntityStampSet();
    expect(stamps.has(1)).toBe(false);
    expect(() => stamps.add(1)).toThrow(/begin/);
    stamps.begin();
    stamps.add(1);
    expect(stamps.has(1)).toBe(true);
    expect(stamps.has(0)).toBe(false);
    stamps.add(0);
    expect(stamps.has(0)).toBe(false);
    (stamps as unknown as { stamp: number }).stamp = 0xffffffff;
    stamps.begin();
    expect(stamps.has(1)).toBe(false);
    stamps.add(1);
    expect(stamps.has(1)).toBe(true);
  });
  it('rejects stale handles after an ECS index is recycled', () => {
    const ecs = new Ecs(16);
    const first = ecs.create();
    const index = first & ENTITY_INDEX_MASK;
    ecs.destroy(first);
    const second = ecs.create();

    expect(second & ENTITY_INDEX_MASK).toBe(index);
    expect(second).not.toBe(first);

    const handles = new EntityHandleSet();
    handles.add(first);
    expect(handles.has(first)).toBe(true);
    expect(handles.has(second)).toBe(false);
    handles.clear();
    handles.add(second);
    expect(handles.has(first)).toBe(false);
    expect(handles.has(second)).toBe(true);

    const map = new EntityMap<string>();
    expect(map.set(first, 'old')).toBeUndefined();
    expect(map.get(second)).toBeUndefined();
    expect(map.set(second, 'new')).toBe('old');
    expect(map.get(first)).toBeUndefined();
    expect(map.get(second)).toBe('new');
    map.delete(second);
    expect(map.has(second)).toBe(false);
  });

  it('resets per-pass stamps and keeps live keys dense', () => {
    const ecs = new Ecs(8);
    const a = ecs.create();
    const b = ecs.create();
    const stamps = new EntityStampSet();
    stamps.begin();
    stamps.add(a);
    stamps.add(b);
    expect(stamps.has(a)).toBe(true);
    expect(stamps.has(b)).toBe(true);
    stamps.begin();
    expect(stamps.has(a)).toBe(false);
    expect(stamps.has(b)).toBe(false);
    stamps.add(b);
    expect(stamps.has(a)).toBe(false);
    expect(stamps.has(b)).toBe(true);

    const map = new EntityMap<number>();
    map.set(a, 1);
    map.set(b, 2);
    expect(map.all()).toEqual([a, b]);
    map.delete(a);
    expect(map.all()).toEqual([b]);
    expect(map.size).toBe(1);
  });
});
