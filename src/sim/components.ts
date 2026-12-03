import { defineComponent } from './ecs';
import type { Entity } from './ecs';
import type { BuildingDef, ProjectileKind, UnitDef } from './defs';
import type { DomainId } from './map';

export interface Transform {
  x: number;
  y: number;
  z: number;
  px: number;
  py: number;
  pz: number;
  yaw: number;
  pyaw: number;
  turretYaw: number;
  pturretYaw: number;
  scaleY: number;
}

export interface Health {
  hp: number;
  maxHp: number;
  shield: number;
  maxShield: number;
  shieldRegen: number;
  lastHitTick: number;
  lastAttacker: number;
}

export type OrderKind =
  | 'move'
  | 'attackMove'
  | 'attack'
  | 'patrol'
  | 'build'
  | 'repair'
  | 'assist'
  | 'load'
  | 'unload';

export interface Order {
  kind: OrderKind;
  cell: number;
  target: Entity;
  origin: number;
  /** Builder being followed by a right-click assist order. */
  follow?: Entity;
}

export interface UnitComp {
  def: UnitDef;
  entity: Entity;
  player: number;
  domain: DomainId;
  speed: number;
  vision: number;
  /** Anchor/head cell. */
  cell: number;
  /** Contiguous occupied cells, head first, tail trailing behind movement. */
  cells: number[];
  /** Swapped with cells on every multi-cell step to avoid per-step arrays. */
  cellsScratch: number[];
  toCell: number;
  moveT: number;
  /** Path cells consumed when a rifle squad crosses a vehicle hex. */
  moveAdvance: number;
  /** Cached geometry of the active move segment. */
  moveFromX: number;
  moveFromY: number;
  moveFromZ: number;
  moveToX: number;
  moveToY: number;
  moveToZ: number;
  moveDistance: number;
  moveSlopeSpeed: number;
  target: Entity;
  orders: Order[];
  path: number[];
  pathIndex: number;
  awaitingPath: boolean;
  /** Monotonic identity for the queued path request; stale requests are dropped. */
  pathRequest: number;
  pathFailures: number;
  weaponCooldowns: number[];
  burstLeft: number[];
  burstTimer: number[];
  scanTimer: number;
  /** Idle armed state handled by the outer unit loop without a Set lookup. */
  sleeping: boolean;
  stuckTime: number;
  repathTimer: number;
  buildPower: number;
  canBuild: boolean;
  builderTier: number;
  /** Set when a ground unit must wait after a failed move attempt. */
  waitTimer: number;
  /** Explicit user pause for construction/repair/assist work. */
  workPaused: boolean;
  /** Last constructibility verdict for the current order target. */
  workCanTarget: Entity;
  workCanResult: boolean;
  /** Last work-range verdict; keyed by target, target cell and builder cell. */
  workRangeTarget: Entity;
  workRangeTargetCell: number;
  workRangeSelfCell: number;
  workRangeResult: boolean;
  /** Bumped on non-interpolated model changes such as footprint eviction. */
  visualRevision: number;
  /** Units currently carried by this transport. */
  cargo: Entity[];
  /** Transport carrying this unit, or 0 when deployed. */
  transport: Entity;
}

export interface ProductionItem {
  defId: string;
  progress: number;
}

export interface BuildingComp {
  defId: string;
  /** Cached static definition; avoids repeated string-key lookups in hot loops. */
  def: BuildingDef;
  /** Immutable owner player index. */
  player: number;
  anchor: number;
  cells: number[];
  terrain: 'land' | 'water';
  active: boolean;
  /** Becomes true when a builder first reaches and starts this site. */
  started: boolean;
  /**
   * Existing T1 structure to remove when this replacement site actually starts.
   * Kept alive while the plan is queued or the builder is travelling.
   */
  replaces: Entity;
  progress: number;
  queue: ProductionItem[];
  repeat: boolean;
  repeatCycle: string[];
  /** Pauses construction work and production progress. */
  paused: boolean;
  assistPower: number;
  rally: number;
  target: Entity;
  scanTimer: number;
  weaponCooldowns: number[];
  burstLeft: number[];
  burstTimer: number[];
}

export interface ProjectileComp {
  kind: ProjectileKind;
  owner: number;
  target: Entity;
  x: number;
  y: number;
  z: number;
  tx: number;
  ty: number;
  tz: number;
  sx: number;
  sy: number;
  sz: number;
  speed: number;
  damage: number;
  splash: number;
  ttl: number;
  arcHeight: number;
  /** Domain bitmask: 1 ground, 2 air, 4 water. */
  targetMask: number;
}

export const TransformC = defineComponent<Transform>('transform');
export const HealthC = defineComponent<Health>('health');
export const UnitC = defineComponent<UnitComp>('unit');
export const BuildingC = defineComponent<BuildingComp>('building');
export const ProjectileC = defineComponent<ProjectileComp>('projectile');
