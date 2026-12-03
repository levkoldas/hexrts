import { ENTITY_INDEX_MASK, type Entity } from '../sim/ecs';

function isEntityHandle(e: Entity): boolean {
  return Number.isInteger(e) && e > 0 && e <= 0xffffffff;
}

function nextCapacity(current: number, index: number): number {
  let next = Math.max(64, current);
  while (next <= index) next *= 2;
  return next;
}

/**
 * Dense membership for entity selections. Entity handles carry a generation;
 * storing the full handle beside the byte mask prevents a recycled index from
 * appearing selected before the UI prunes stale handles.
 */
export class EntityHandleSet {
  private handles = new Uint32Array(0);
  private positions = new Int32Array(0);
  private readonly entries: Entity[] = [];

  get size(): number {
    return this.entries.length;
  }

  clear(): void {
    for (const e of this.entries) {
      const index = e & ENTITY_INDEX_MASK;
      if (this.handles[index] === e) this.handles[index] = 0;
      this.positions[index] = -1;
    }
    this.entries.length = 0;
  }

  set(values: Iterable<Entity>): void {
    this.clear();
    for (const e of values) this.add(e);
  }

  add(e: Entity): void {
    if (!isEntityHandle(e)) return;
    const index = e & ENTITY_INDEX_MASK;
    this.ensure(index);
    const previous = this.handles[index];
    if (previous === e) return;
    if (previous !== 0) this.removeAt(index, previous!);
    this.handles[index] = e;
    this.positions[index] = this.entries.length;
    this.entries.push(e);
  }

  delete(e: Entity): boolean {
    if (!isEntityHandle(e)) return false;
    const index = e & ENTITY_INDEX_MASK;
    if (index >= this.handles.length || this.handles[index] !== e) return false;
    this.handles[index] = 0;
    this.removeAt(index, e);
    return true;
  }

  has(e: Entity): boolean {
    if (!isEntityHandle(e)) return false;
    const index = e & ENTITY_INDEX_MASK;
    return index < this.handles.length && this.handles[index] === e;
  }

  [Symbol.iterator](): Iterator<Entity> {
    return this.entries[Symbol.iterator]();
  }

  private removeAt(index: number, e: Entity): void {
    const position = this.positions[index];
    if (position! < 0 || position! >= this.entries.length || this.entries[position!] !== e) return;
    const last = this.entries.pop()!;
    if (last !== e) {
      this.entries[position!] = last;
      this.positions[last & ENTITY_INDEX_MASK] = position!;
    }
    this.positions[index] = -1;
  }

  private ensure(index: number): void {
    if (index < this.handles.length) return;
    const capacity = nextCapacity(this.handles.length, index);
    const handles = new Uint32Array(capacity);
    const positions = new Int32Array(capacity).fill(-1);
    handles.set(this.handles);
    positions.set(this.positions);
    this.handles = handles;
    this.positions = positions;
  }
}

/**
 * Sparse entity-keyed map backed by dense arrays and entity-index slots.
 * Full handles are compared on every access so a destroyed entity's slot can
 * never be confused with a later generation using the same index.
 */
export class EntityMap<T> {
  private data: Array<T | undefined> = [];
  private handles = new Uint32Array(0);
  private readonly keys: Entity[] = [];
  private positions = new Int32Array(0);

  get size(): number {
    return this.keys.length;
  }

  clear(): void {
    this.data.length = 0;
    this.handles.fill(0);
    this.positions.fill(-1);
    this.keys.length = 0;
  }

  get(e: Entity): T | undefined {
    if (!isEntityHandle(e)) return undefined;
    const index = e & ENTITY_INDEX_MASK;
    return index < this.handles.length && this.handles[index] === e
      ? this.data[index]
      : undefined;
  }

  has(e: Entity): boolean {
    if (!isEntityHandle(e)) return false;
    const index = e & ENTITY_INDEX_MASK;
    return index < this.handles.length && this.handles[index] === e;
  }

  /** Returns the value displaced by a recycled entity index, if any. */
  set(e: Entity, value: T): T | undefined {
    if (!isEntityHandle(e)) return undefined;
    const index = e & ENTITY_INDEX_MASK;
    this.ensure(index);
    const previous = this.handles[index];
    if (previous === e) {
      this.data[index] = value;
      return undefined;
    }
    const displaced = previous !== 0 ? this.data[index] : undefined;
    if (previous !== 0) this.removeKey(previous!);
    this.handles[index] = e;
    this.data[index] = value;
    this.positions[index] = this.keys.length;
    this.keys.push(e);
    return displaced;
  }

  delete(e: Entity): boolean {
    if (!isEntityHandle(e)) return false;
    const index = e & ENTITY_INDEX_MASK;
    if (index >= this.handles.length || this.handles[index] !== e) return false;
    this.handles[index] = 0;
    this.data[index] = undefined;
    this.removeKey(e);
    return true;
  }

  /** Live keys in insertion order until a deletion moves the final key. */
  all(): readonly Entity[] {
    return this.keys;
  }

  private removeKey(e: Entity): void {
    const index = e & ENTITY_INDEX_MASK;
    const position = this.positions[index];
    if (position! < 0 || position! >= this.keys.length || this.keys[position!] !== e) return;
    const last = this.keys.pop()!;
    if (last !== e) {
      this.keys[position!] = last;
      this.positions[last & ENTITY_INDEX_MASK] = position!;
    }
    this.positions[index] = -1;
  }

  private ensure(index: number): void {
    if (index < this.handles.length) return;
    const capacity = nextCapacity(this.handles.length, index);
    const handles = new Uint32Array(capacity);
    const positions = new Int32Array(capacity).fill(-1);
    handles.set(this.handles);
    positions.set(this.positions);
    this.handles = handles;
    this.positions = positions;
  }
}

/**
 * Reusable per-frame membership marker. Call begin() once per pass, then add()
 * and has() for the rest of that pass. This removes per-frame Set allocation
 * and hashing without losing entity-generation safety.
 */
export class EntityStampSet {
  private stamps = new Uint32Array(0);
  private handles = new Uint32Array(0);
  private stamp = 0;
  private active = false;

  begin(): void {
    this.active = true;
    // Uint32Array stores truncate the stamp, so wrap it before comparison.
    // The previous implementation compared an untruncated 2^32 stamp against
    // truncated array entries and silently failed every membership test.
    this.stamp = (this.stamp + 1) >>> 0;
    if (this.stamp !== 0) return;
    this.stamps.fill(0);
    this.stamp = 1;
  }

  add(e: Entity): void {
    if (!this.active) throw new Error('EntityStampSet.begin() required before add()');
    if (!isEntityHandle(e)) return;
    const index = e & ENTITY_INDEX_MASK;
    this.ensure(index);
    this.stamps[index] = this.stamp;
    this.handles[index] = e;
  }

  has(e: Entity): boolean {
    if (!this.active || !isEntityHandle(e)) return false;
    const index = e & ENTITY_INDEX_MASK;
    return (
      index < this.stamps.length &&
      this.stamps[index] === this.stamp &&
      this.handles[index] === e
    );
  }

  private ensure(index: number): void {
    if (index < this.stamps.length) return;
    const capacity = nextCapacity(this.stamps.length, index);
    const stamps = new Uint32Array(capacity);
    const handles = new Uint32Array(capacity);
    stamps.set(this.stamps);
    handles.set(this.handles);
    this.stamps = stamps;
    this.handles = handles;
  }
}
