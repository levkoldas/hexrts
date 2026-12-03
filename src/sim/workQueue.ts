import type { Entity } from './ecs';
import type { BuildingComp, Health } from './components';

type WorkKind = 'construct' | 'produce' | 'repair';

interface WorkIntent {
  kind: WorkKind;
  /** Construction/production building, or repairing builder. */
  entity: Entity;
  /** Construction/production target or repair target. */
  target: Entity;
  owner: number;
  amount: number;
  mass: number;
  energy: number;
  /** Live components captured at push time; same-tick liveness is established. */
  building: BuildingComp | undefined;
  health: Health | undefined;
}

/** Reused per-tick work intents, allocated only when a higher slot is needed. */
export class WorkQueue {
  private readonly intents: WorkIntent[] = [];
  private count = 0;

  constructor(private readonly addDemand: (owner: number, mass: number, energy: number) => void) {}

  begin(): void {
    this.count = 0;
  }

  get size(): number {
    return this.count;
  }

  push(
    kind: WorkKind,
    entity: Entity,
    target: Entity,
    owner: number,
    amount: number,
    mass: number,
    energy: number,
    building?: BuildingComp,
    health?: Health,
  ): void {
    const index = this.count++;
    let intent = this.intents[index];
    if (!intent) {
      intent = { kind, entity, target, owner, amount, mass, energy, building, health };
      this.intents.push(intent);
    } else {
      intent.kind = kind;
      intent.entity = entity;
      intent.target = target;
      intent.owner = owner;
      intent.amount = amount;
      intent.mass = mass;
      intent.energy = energy;
      intent.building = building;
      intent.health = health;
    }
    this.addDemand(owner, mass, energy);
  }

  at(index: number): WorkIntent {
    return this.intents[index]!;
  }
}
