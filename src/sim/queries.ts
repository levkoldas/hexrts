import { ENTITY_INDEX_MASK, type Entity, type Ecs } from './ecs';
import {
  BuildingC,
  HealthC,
  ProjectileC,
  TransformC,
  UnitC,
  type BuildingComp,
  type Health,
  type ProjectileComp,
  type Transform,
  type UnitComp,
} from './components';
import type { PlayerState, TeamEnemySummary } from './game';
import { TICK_RATE } from './types';

const EMPTY_ENTITIES: readonly Entity[] = [];
const EMPTY_COMPONENTS: readonly undefined[] = [];

interface QueryContext {
  ecs: Ecs;
  players: readonly PlayerState[];
  localPlayer: number;
  unitsByPlayer: readonly Entity[][];
  buildingsByPlayer: readonly Entity[][];
  teamEnemyUnits: ReadonlyMap<number, Entity[]>;
  teamEnemyBuildings: ReadonlyMap<number, Entity[]>;
  teamEnemySummary: ReadonlyMap<number, TeamEnemySummary>;
  unstartedSites: ReadonlySet<Entity>;
  activeWorkers: ReadonlySet<Entity>;
  tick: () => number;
}

/** Read-only entity, visibility and index access used by UI, AI and renderers. */
export class SimulationQueries {
  // Unit/building owners and building anchors are immutable for the lifetime of
  // an entity handle. Cache them by handle: generation reuse misses naturally,
  // and getOwner still validates liveness before reading a cached value.
  private ownerHandles = new Uint32Array(0);
  private ownerValues = new Int16Array(0);
  private buildingCellHandles = new Uint32Array(0);
  private buildingCellValues = new Int32Array(0);

  constructor(private readonly context: QueryContext) {}

  private cacheOwner(index: number, entity: Entity, owner: number): void {
    if (index >= this.ownerHandles.length) {
      let size = Math.max(64, this.ownerHandles.length * 2);
      while (size <= index) size *= 2;
      const handles = new Uint32Array(size);
      handles.set(this.ownerHandles);
      const values = new Int16Array(size);
      values.set(this.ownerValues);
      this.ownerHandles = handles;
      this.ownerValues = values;
    }
    this.ownerHandles[index] = entity;
    this.ownerValues[index] = owner;
  }

  private cacheBuildingCell(index: number, entity: Entity, cell: number): void {
    if (index >= this.buildingCellHandles.length) {
      let size = Math.max(64, this.buildingCellHandles.length * 2);
      while (size <= index) size *= 2;
      const handles = new Uint32Array(size);
      handles.set(this.buildingCellHandles);
      const values = new Int32Array(size);
      values.set(this.buildingCellValues);
      this.buildingCellHandles = handles;
      this.buildingCellValues = values;
    }
    this.buildingCellHandles[index] = entity;
    this.buildingCellValues[index] = cell;
  }

  getLocalPlayer(): PlayerState | undefined {
    return this.context.players[this.context.localPlayer];
  }

  get timeSeconds(): number {
    return this.context.tick() / TICK_RATE;
  }

  unitsOf(player: number): readonly Entity[] {
    return this.context.unitsByPlayer[player] ?? EMPTY_ENTITIES;
  }

  buildingsOf(player: number): readonly Entity[] {
    return this.context.buildingsByPlayer[player] ?? EMPTY_ENTITIES;
  }

  getUnit(e: Entity): UnitComp | undefined {
    return this.context.ecs.get(e, UnitC);
  }

  unitComponents(): ReadonlyArray<UnitComp | undefined> {
    return this.context.ecs.store(UnitC) ?? EMPTY_COMPONENTS;
  }

  buildingComponents(): ReadonlyArray<BuildingComp | undefined> {
    return this.context.ecs.store(BuildingC) ?? EMPTY_COMPONENTS;
  }

  transformComponents(): ReadonlyArray<Transform | undefined> {
    return this.context.ecs.store(TransformC) ?? EMPTY_COMPONENTS;
  }

  healthComponents(): ReadonlyArray<Health | undefined> {
    return this.context.ecs.store(HealthC) ?? EMPTY_COMPONENTS;
  }

  projectileComponents(): ReadonlyArray<ProjectileComp | undefined> {
    return this.context.ecs.store(ProjectileC) ?? EMPTY_COMPONENTS;
  }

  getBuilding(e: Entity): BuildingComp | undefined {
    return this.context.ecs.get(e, BuildingC);
  }

  getProjectile(e: Entity): ProjectileComp | undefined {
    return this.context.ecs.get(e, ProjectileC);
  }

  getTransform(e: Entity): Transform | undefined {
    return this.context.ecs.get(e, TransformC);
  }

  getOwner(e: Entity): number {
    if (!this.context.ecs.isAlive(e)) return -1;
    const index = e & ENTITY_INDEX_MASK;
    if (index < this.ownerHandles.length && this.ownerHandles[index] === e) {
      return this.ownerValues[index]!;
    }
    const unit = this.context.ecs.getUnchecked(e, UnitC);
    if (unit) {
      this.cacheOwner(index, e, unit.player);
      return unit.player;
    }
    const building = this.context.ecs.getUnchecked(e, BuildingC);
    if (building) {
      this.cacheOwner(index, e, building.player);
      return building.player;
    }
    // Projectile ownership changes every time a pooled entity is reused, so it
    // is deliberately not cached.
    return this.context.ecs.getUnchecked(e, ProjectileC)?.owner ?? -1;
  }

  getHealth(e: Entity): Health | undefined {
    return this.context.ecs.get(e, HealthC);
  }

  getCell(e: Entity): number {
    const unit = this.context.ecs.get(e, UnitC);
    if (unit) return unit.cell;
    const index = e & ENTITY_INDEX_MASK;
    if (index < this.buildingCellHandles.length && this.buildingCellHandles[index] === e) {
      // A destroyed building must report no cell even though its anchor cache
      // is still present.
      return this.context.ecs.isAlive(e) ? this.buildingCellValues[index]! : -1;
    }
    const building = this.context.ecs.get(e, BuildingC);
    if (building) this.cacheBuildingCell(index, e, building.anchor);
    return building ? building.anchor : -1;
  }

  isAlive(e: Entity): boolean {
    const h = this.context.ecs.get(e, HealthC);
    return !!h && h.hp > 0;
  }

  activeWorkerUnits(): ReadonlySet<Entity> {
    return this.context.activeWorkers;
  }

  visibleEnemyUnitsForTeam(team: number): readonly Entity[] {
    return this.context.teamEnemyUnits.get(team) ?? EMPTY_ENTITIES;
  }

  visibleEnemyBuildingsForTeam(team: number): readonly Entity[] {
    return this.context.teamEnemyBuildings.get(team) ?? EMPTY_ENTITIES;
  }

  enemySummaryForTeam(team: number): TeamEnemySummary {
    return this.context.teamEnemySummary.get(team) ?? {
      armedUnits: [],
      air: 0,
      ground: 0,
      navy: 0,
      defense: 0,
      sawEnemy: false,
      sawUnits: false,
      sawBuildings: false,
    };
  }

  unstartedSitesView(): ReadonlySet<Entity> {
    return this.context.unstartedSites;
  }

  isVisibleTo(player: number, e: Entity): boolean {
    const p = this.context.players[player];
    if (player < 0 || !p) return false;
    const visible = p.visible;
    const unit = this.context.ecs.get(e, UnitC);
    if (unit) {
      if (unit.transport !== 0) return false;
      for (const cell of unit.cells) if (visible[cell] === 1) return true;
      return false;
    }
    const building = this.context.ecs.get(e, BuildingC);
    if (building) {
      for (const cell of building.cells) if (visible[cell] === 1) return true;
      return false;
    }
    const cell = this.getCell(e);
    return cell >= 0 && visible[cell] === 1;
  }

  isEnemy(a: number, b: number): boolean {
    const pa = this.context.players[a];
    const pb = this.context.players[b];
    return !!pa && !!pb && pa.team !== pb.team;
  }
}
