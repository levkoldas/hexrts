/**
 * Minimal deterministic ECS.
 *
 * Design choices:
 * - Packed entity handle = index | generation << 20. Stale handles fail isAlive.
 *   Indexes are retired instead of wrapping their generation, so an old handle
 *   can never be revived by later recycling.
 * - Components are sparse arrays indexed by entity index.
 * - No archetype bookkeeping: with an RTS entity count in the hundreds/thousands
 *   and ~6 components, direct indexed access is cheaper than maintaining chunks.
 *   Hot loops use typed occupancy arrays plus dense entity lists maintained by
 *   the simulation (units/buildings/projectiles).
 * - Entity creation and the free list are deterministic.
 */
const INDEX_BITS = 20;
const INDEX_MASK = (1 << INDEX_BITS) - 1;
const GEN_SHIFT = 20;
const GEN_MASK = 0xfff;

export const ENTITY_INDEX_MASK = INDEX_MASK;

export type Entity = number;

interface ComponentType<T> {
  readonly id: number;
  readonly name: string;
  /** Phantom marker tying the runtime handle to its component shape. */
  readonly __type?: T;
}

let nextComponentId = 0;

export function defineComponent<T>(name: string): ComponentType<T> {
  if (nextComponentId >= 31) throw new Error(`ECS component limit exceeded: ${name}`);
  return { id: nextComponentId++, name };
}

export class Ecs {
  private capacity: number;
  private alive: Uint8Array;
  private generation: Uint16Array;
  private stores: Array<Array<unknown> | undefined> = [];
  private free: Int32Array;
  private freeTop = 0;
  private nextIndex = 0;
  private maxIndex = 0;

  constructor(capacity = 4096) {
    if (!Number.isSafeInteger(capacity) || capacity <= 0) {
      throw new Error('ECS capacity must be a positive integer');
    }
    this.capacity = capacity;
    this.alive = new Uint8Array(capacity);
    this.generation = new Uint16Array(capacity);
    this.free = new Int32Array(capacity);
  }

  private ensure(index: number): void {
    if (index > INDEX_MASK) throw new Error('entity handle space exhausted');
    if (index < this.capacity) return;
    let next = this.capacity;
    while (next <= index) next *= 2;
    const alive = new Uint8Array(next);
    const gen = new Uint16Array(next);
    alive.set(this.alive);
    gen.set(this.generation);
    this.alive = alive;
    this.generation = gen;
    this.capacity = next;
  }

  create(): Entity {
    let index: number;
    if (this.freeTop > 0) {
      index = this.free[--this.freeTop]!;
    } else {
      index = this.nextIndex++;
      this.ensure(index);
    }
    this.generation[index] = (this.generation[index]! + 1) & GEN_MASK;
    if (this.generation[index] === 0) this.generation[index] = 1;
    this.alive[index] = 1;
    if (index + 1 > this.maxIndex) this.maxIndex = index + 1;
    return (index | (this.generation[index]! << GEN_SHIFT)) >>> 0;
  }

  destroy(e: Entity): void {
    if (!this.isAlive(e)) return;
    const index = e & INDEX_MASK;
    this.alive[index] = 0;
    for (const store of this.stores) {
      if (store && store[index] !== undefined) store[index] = undefined;
    }
    // Never recycle an index after its generation is exhausted: wrapping would
    // make an old handle resolve to a different entity.
    if (this.generation[index] === GEN_MASK) return;
    if (this.freeTop >= this.free.length) {
      const free = new Int32Array(this.free.length * 2);
      free.set(this.free);
      this.free = free;
    }
    this.free[this.freeTop++] = index;
  }

  isAlive(e: Entity): boolean {
    // Handles are unsigned 32-bit integers: 20 index bits + 12 generation bits.
    if (!Number.isInteger(e) || e <= 0 || e > 0xffffffff) return false;
    const index = e & INDEX_MASK;
    return (
      index < this.maxIndex &&
      this.alive[index] === 1 &&
      this.generation[index] === (e >>> GEN_SHIFT)
    );
  }

  add<T>(e: Entity, type: ComponentType<T>, value: T): T {
    if (!this.isAlive(e)) throw new Error(`add on dead entity ${e}`);
    const index = e & INDEX_MASK;
    let store = this.stores[type.id];
    if (!store) {
      store = [];
      this.stores[type.id] = store;
    }
    store[index] = value;
    return value;
  }

  get<T>(e: Entity, type: ComponentType<T>): T | undefined {
    if (!Number.isInteger(e) || e <= 0 || e > 0xffffffff) return undefined;
    const index = e & INDEX_MASK;
    if (
      index >= this.maxIndex ||
      this.alive[index] !== 1 ||
      this.generation[index] !== e >>> GEN_SHIFT
    ) {
      return undefined;
    }
    const store = this.stores[type.id];
    if (!store) return undefined;
    return store[index] as T | undefined;
  }

  /**
   * Indexed component access for callers that already validated the handle
   * (or iterate a live entity list). Skips the generation/alive test.
   */
  getUnchecked<T>(e: Entity, type: ComponentType<T>): T | undefined {
    const store = this.stores[type.id];
    return store ? (store[e & INDEX_MASK] as T | undefined) : undefined;
  }

  /** Stable backing array for bulk reads of a known-alive component kind. */
  store<T>(type: ComponentType<T>): ReadonlyArray<T | undefined> | undefined {
    return this.stores[type.id] as ReadonlyArray<T | undefined> | undefined;
  }

}
