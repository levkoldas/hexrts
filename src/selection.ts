import type { Entity } from './sim/ecs';
import type { Game } from './sim/game';

export interface SelectionRoles {
  units: Entity[];
  builders: Entity[];
  factories: Entity[];
  transports: Entity[];
  loadedTransports: Entity[];
}

/** Owns the selected entity set and the nine control groups. */
export class SelectionModel {
  private current = new Set<Entity>();
  private readonly groups: Entity[][] = Array.from({ length: 9 }, () => []);

  constructor(
    private readonly getGame: () => Game | null,
    private readonly onChange: () => void,
  ) {}

  get selection(): Set<Entity> {
    return this.current;
  }

  reset(): void {
    this.current.clear();
    for (const group of this.groups) group.length = 0;
  }

  sanitize(ids: Iterable<Entity>): Entity[] {
    const game = this.getGame();
    if (!game) return [];
    const local = game.localPlayer;
    const seen = new Set<Entity>();
    const out: Entity[] = [];
    for (const e of ids) {
      if (seen.has(e)) continue;
      if (!game.isAlive(e) || game.getOwner(e) !== local) continue;
      const unit = game.getUnit(e);
      if (!unit && !game.getBuilding(e)) continue;
      if (unit?.transport) continue;
      seen.add(e);
      out.push(e);
    }
    return out;
  }

  select(ids: Iterable<Entity>, additive: boolean): void {
    const clean = this.sanitize(ids);
    if (additive) {
      let changed = false;
      for (const e of clean) {
        if (this.current.has(e)) continue;
        this.current.add(e);
        changed = true;
      }
      if (!changed) return;
    } else {
      if (clean.length === this.current.size) {
        let same = true;
        for (const e of clean) {
          if (!this.current.has(e)) {
            same = false;
            break;
          }
        }
        if (same) return;
      }
      this.current = new Set(clean);
    }
    this.onChange();
  }

  remove(ids: Iterable<Entity>): void {
    let changed = false;
    for (const e of ids) {
      if (this.current.delete(e)) changed = true;
    }
    if (changed) this.onChange();
  }

  roles(): SelectionRoles {
    const game = this.getGame();
    if (!game) {
      return { units: [], builders: [], factories: [], transports: [], loadedTransports: [] };
    }
    const selected = [...this.current];
    const units = selected.filter((e) => {
      const unit = game.getUnit(e);
      return !!unit && !unit.transport && game.getOwner(e) === game.localPlayer;
    });
    const builders = units.filter((e) => game.getUnit(e)?.canBuild);
    const factories = selected.filter((e) => {
      const b = game.getBuilding(e);
      return b && b.active && !!b.def?.production;
    });
    const transports = units.filter(
      (e) => (game.getUnit(e)?.def.transportCapacity ?? 0) > 0,
    );
    const loadedTransports = transports.filter(
      (e) => (game.getUnit(e)?.cargo.length ?? 0) > 0,
    );
    return { units, builders, factories, transports, loadedTransports };
  }

  assignGroup(index: number): number {
    if (index < 0 || index > 8) return 0;
    const ids = this.sanitize(this.current);
    this.groups[index] = ids;
    return ids.length;
  }

  appendGroup(index: number): number {
    if (index < 0 || index > 8) return 0;
    const current = new Set(this.groups[index]);
    for (const e of this.sanitize(this.current)) current.add(e);
    this.groups[index] = [...current].sort((a, b) => a - b);
    return current.size;
  }

  controlGroupCounts(): number[] {
    const game = this.getGame();
    if (!game) return Array.from({ length: 9 }, () => 0);
    const local = game.localPlayer;
    return this.groups.map((group) => {
      let count = 0;
      for (const e of group) {
        if (
          game.isAlive(e) &&
          game.getOwner(e) === local &&
          (game.getUnit(e)?.transport ?? 0) === 0
        ) {
          count++;
        }
      }
      return count;
    });
  }

  recallGroup(index: number): Entity[] {
    if (index < 0 || index > 8) return [];
    const game = this.getGame();
    if (!game) return [];
    const ids = this.groups[index]!.filter(
      (e) =>
        game.isAlive(e) &&
        game.getOwner(e) === game.localPlayer &&
        (game.getUnit(e)?.transport ?? 0) === 0,
    );
    this.groups[index] = ids;
    return ids;
  }

  prune(): boolean {
    const game = this.getGame();
    if (!game) return false;
    let changed = false;
    for (const e of this.current) {
      const unit = game.getUnit(e);
      if (
        !game.isAlive(e) ||
        game.getOwner(e) !== game.localPlayer ||
        (unit?.transport ?? 0) !== 0
      ) {
        this.current.delete(e);
        changed = true;
      }
    }
    if (changed) this.onChange();
    return changed;
  }
}
