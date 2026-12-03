import { ENTITY_INDEX_MASK, type Entity } from './ecs';
import { EntityStampSet } from '../core/entitySets';
import type { BuildingComp, Health, Transform } from './components';
import type { WeaponDef } from './defs';
import type { DomainId } from './map';

export interface TargetScanStores {
  transform: ReadonlyArray<Transform | undefined>;
  health: ReadonlyArray<Health | undefined>;
  building: ReadonlyArray<BuildingComp | undefined>;
}

/**
 * Per-acquisition scratch for one unit or building search. A single instance is
 * reused between queries; `begin` resets all mutable scan state so no caller
 * can observe another query's candidate or winner.
 */
export class TargetScan {
  private readonly seen = new EntityStampSet();
  private from!: Transform;
  private weapons: readonly WeaponDef[] = [];
  private best = 0;
  private bestDist = Infinity;
  private self: Entity = 0;
  private visible: Uint8Array | null = null;
  private stores: TargetScanStores = { transform: [], health: [], building: [] };

  constructor(
    private readonly weaponReaches: (w: WeaponDef, targetMaskBit: number, dist2: number) => boolean,
  ) {}

  begin(
    self: Entity,
    from: Transform,
    weapons: readonly WeaponDef[],
    visible: Uint8Array | null,
    stores: TargetScanStores,
  ): void {
    this.seen.begin();
    this.self = self;
    this.from = from;
    this.weapons = weapons;
    this.visible = visible;
    this.stores = stores;
    this.best = 0;
    this.bestDist = Infinity;
  }

  get result(): Entity {
    return this.best;
  }

  transformAt(index: number): Transform | undefined {
    return this.stores.transform[index];
  }

  buildingAt(index: number): BuildingComp | undefined {
    return this.stores.building[index];
  }

  consider(
    e: Entity,
    domain: DomainId,
    cell: number,
    dedupe = false,
    visibilityChecked = false,
  ): void {
    if (e === this.self || cell < 0) return;
    if (dedupe && this.seen.has(e)) return;
    // The target index only links cells whose live occupant/building has a
    // positive-health health component; occupancy cleanup refreshes the index
    // on death, transport load and building removal. The health probe below is
    // therefore the liveness check and also rejects dying entities.
    const index = e & ENTITY_INDEX_MASK;
    const targetHealth = this.stores.health[index];
    if (!targetHealth || targetHealth.hp <= 0) return;
    // The target-index team mask already rejects same-team cells. A defeated
    // player has no living assets left in the index.
    if (!visibilityChecked && !this.visible?.[cell]) return;
    const targetTr = this.stores.transform[index];
    if (!targetTr) return;
    if (dedupe) this.seen.add(e);
    this.score(e, targetTr, domain);
  }

  private score(e: Entity, targetTr: Transform, domain: DomainId): void {
    const tr = this.from;
    const dx = targetTr.x - tr.x;
    const dz = targetTr.z - tr.z;
    const dist2 = dx * dx + dz * dz;
    const domainBit = 1 << domain;
    let canHit = false;
    for (const w of this.weapons) {
      if (this.weaponReaches(w, domainBit, dist2)) {
        canHit = true;
        break;
      }
    }
    if (!canHit) return;
    if (dist2 < this.bestDist || (dist2 === this.bestDist && (this.best === 0 || e < this.best))) {
      this.bestDist = dist2;
      this.best = e;
    }
  }
}
