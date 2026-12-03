/**
 * Binary min-heap over unsigned integer ids with numeric priorities.
 * Lazy deletion: A* pushes duplicates and skips stale entries.
 * Ids are stored as Uint32 so full entity handles never become negative;
 * pop() returns -1 only when the heap is empty.
 *
 * Typed buffers avoid the growth/GC churn of JS number arrays in the path
 * queue. Capacity grows geometrically when a search pushes many improvements.
 */
export class MinHeap {
  private ids: Uint32Array;
  private keys: Float32Array;
  private count = 0;

  constructor(capacity = 4096) {
    const safeCapacity = Number.isFinite(capacity) ? Math.max(1, Math.floor(capacity)) : 1;
    this.ids = new Uint32Array(safeCapacity);
    this.keys = new Float32Array(safeCapacity);
  }

  get size(): number {
    return this.count;
  }

  clear(): void {
    this.count = 0;
  }

  private grow(): void {
    const nextCapacity = Math.max(1, this.ids.length * 2);
    const ids = new Uint32Array(nextCapacity);
    const keys = new Float32Array(nextCapacity);
    ids.set(this.ids);
    keys.set(this.keys);
    this.ids = ids;
    this.keys = keys;
  }

  push(id: number, key: number): void {
    if (Number.isNaN(key)) throw new RangeError('heap priority must not be NaN');
    if (this.count >= this.ids.length) this.grow();
    const ids = this.ids;
    const keys = this.keys;
    let i = this.count++;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (keys[p]! <= key) break;
      ids[i] = ids[p]!;
      keys[i] = keys[p]!;
      i = p;
    }
    ids[i] = id;
    keys[i] = key;
  }

  pop(): number {
    const ids = this.ids;
    const keys = this.keys;
    const n = this.count;
    if (n === 0) return -1;
    const top = ids[0];
    this.count = n - 1;
    if (this.count > 0) {
      const lastId = ids[this.count];
      const lastKey = keys[this.count];
      let i = 0;
      const half = this.count >> 1;
      while (i < half) {
        let child = 2 * i + 1;
        if (child + 1 < this.count && keys[child + 1]! < keys[child]!) child++;
        if (keys[child]! >= lastKey!) break;
        ids[i] = ids[child]!;
        keys[i] = keys[child]!;
        i = child;
      }
      ids[i] = lastId!;
      keys[i] = lastKey!;
    }
    return top!;
  }

}
