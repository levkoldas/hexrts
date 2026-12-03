import { describe, expect, it } from 'vitest';
import { MinHeap } from '../src/core/heap';

function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

describe('MinHeap', () => {
  it('grows correctly from zero, one and non-power-of-two capacities', () => {
    for (const capacity of [0, 1, 3, 7]) {
      const heap = new MinHeap(capacity);
      for (let i = 0; i < 100; i++) heap.push(i, 100 - i);
      const popped: number[] = [];
      while (heap.size > 0) popped.push(heap.pop());
      expect(popped).toEqual(Array.from({ length: 100 }, (_, i) => 99 - i));
      expect(heap.pop()).toBe(-1);
    }
  });

  it('returns ids in non-decreasing key order for a fixed inserted set', () => {
    const heap = new MinHeap(1);
    const keyById = new Map<number, number>();
    const random = seeded(0x5eed);
    for (let i = 0; i < 4000; i++) {
      const id = i + 1;
      const key = Math.floor(random() * 11);
      keyById.set(id, key);
      heap.push(id, key);
    }
    let lastKey = -Infinity;
    while (heap.size > 0) {
      const id = heap.pop();
      const key = keyById.get(id)!;
      keyById.delete(id);
      expect(key).toBeGreaterThanOrEqual(lastKey);
      lastKey = key;
    }
  });

  it('pops the current minimum through interleaved inserts and deletes', () => {
    const heap = new MinHeap(1);
    const keyById = new Map<number, number>();
    const random = seeded(0x1dea);
    for (let i = 0; i < 2000; i++) {
      if (heap.size > 0 && random() < 0.4) {
        const id = heap.pop();
        let minimum = Infinity;
        for (const key of keyById.values()) minimum = Math.min(minimum, key);
        expect(keyById.get(id)).toBe(minimum);
        keyById.delete(id);
      } else {
        const id = i + 1;
        const key = Math.floor(random() * 11);
        keyById.set(id, key);
        heap.push(id, key);
      }
    }
  });

  it('accepts infinity keys, rejects NaN priorities, and preserves full uint32 ids', () => {
    const heap = new MinHeap(0);
    heap.push(0xffffffff, Infinity);
    heap.push(7, -Infinity);
    expect(heap.pop()).toBe(7);
    expect(heap.pop()).toBe(0xffffffff);
    expect(heap.pop()).toBe(-1);
    expect(() => heap.push(1, NaN)).toThrow(RangeError);
  });

  it('treats invalid capacities as a usable minimum', () => {
    for (const capacity of [NaN, -1, 0.5]) {
      const heap = new MinHeap(capacity);
      heap.push(3, 1);
      heap.push(4, 0);
      expect(heap.pop()).toBe(4);
      expect(heap.pop()).toBe(3);
    }
  });
});
