import { EntityStampSet } from '../core/entitySets';
import { Rng } from '../core/rng';
import { DomainId, type BattleMap } from './map';
import type { BuildingComp, Health, UnitComp } from './components';
import {
  BUILDING_DEFS,
  UNIT_DEFS,
  builderCanConstruct,
  type BuildingDef,
  type Domain,
  type UnitDef,
} from './defs';
import { ENTITY_INDEX_MASK, type Entity } from './ecs';
import type { Game, PlayerState } from './game';
import { BUILD_RANGE, type Command, type Difficulty } from './types';

const SECTOR_SIZE = 16;
const PRODUCER_DEF_IDS = Object.values(BUILDING_DEFS)
  .filter((def) => def.production)
  .map((def) => def.id)
  .sort();
const T1_GENERATOR_OUTPUT = BUILDING_DEFS['power']!.energyIncome ?? 1;
/** Ring radius searched around a known water cell for a water structure. */
const NAVAL_BUILD_RADIUS = 16;
const SECTOR_NEIGHBOR_OFFSETS = [
  [-1, -1],
  [0, -1],
  [1, -1],
  [-1, 0],
  [1, 0],
  [-1, 1],
  [0, 1],
  [1, 1],
] as const;

/**
 * Static map analysis shared by every bot. Sector centers, terrain
 * classification and water lookups are O(map cells) once per map, regardless
 * of player count. Reachability reuses BattleMap's conservative static
 * components: a component mismatch proves unreachability, so bots do not need
 * their own dynamic full-map BFS.
 */
class MapIntel {
  private static readonly cache = new WeakMap<BattleMap, MapIntel>();
  readonly cols: number;
  readonly rows: number;
  readonly count: number;
  readonly hasWater: boolean;
  readonly sectorOfCell: Uint16Array;
  readonly landCells: Uint16Array;
  readonly waterCells: Uint16Array;
  readonly centerCell: Int32Array;
  readonly neighbors: number[][];
  /** Land mass-spot anchors that can physically host an extractor. */
  readonly mexSpots: readonly number[];
  private readonly sectorGroundComponent: Int32Array;
  /** Nearest shore-accessible water cell, for centring water structures. */
  private readonly nearestWaterBuild: Int32Array;
  private readonly nearestWaterByComponent = new Map<number, Int32Array>();
  private readonly largestWaterComponent: number;
  private readonly floodQueue: Int32Array;

  static forMap(map: BattleMap): MapIntel {
    let intel = this.cache.get(map);
    if (!intel) {
      intel = new MapIntel(map);
      this.cache.set(map, intel);
    }
    return intel;
  }

  private constructor(private readonly map: BattleMap) {
    this.cols = Math.ceil(map.width / SECTOR_SIZE);
    this.rows = Math.ceil(map.height / SECTOR_SIZE);
    this.count = this.cols * this.rows;
    this.sectorOfCell = new Uint16Array(map.cellCount);
    this.landCells = new Uint16Array(this.count);
    this.waterCells = new Uint16Array(this.count);
    this.centerCell = new Int32Array(this.count).fill(-1);
    this.neighbors = Array.from({ length: this.count }, () => [] as number[]);
    this.sectorGroundComponent = new Int32Array(this.count).fill(-1);
    this.nearestWaterBuild = new Int32Array(map.cellCount).fill(-1);
    this.floodQueue = new Int32Array(map.cellCount);
    this.mexSpots = map.massSpots.filter(
      (cell) => map.mass[cell]! > 0 && !map.isWater(cell) && !map.isBridge(cell),
    );

    const firstLand = new Int32Array(this.count).fill(-1);
    const firstWater = new Int32Array(this.count).fill(-1);
    const waterSizes = new Map<number, number>();
    for (let cell = 0; cell < map.cellCount; cell++) {
      const col = map.colOf(cell);
      const row = map.rowOf(cell);
      const sector = (row / SECTOR_SIZE | 0) * this.cols + (col / SECTOR_SIZE | 0);
      this.sectorOfCell[cell] = sector;
      if (map.isWater(cell)) {
        this.waterCells[sector]!++;
        if (firstWater[sector]! < 0) firstWater[sector] = cell;
        const component = map.waterComponent[cell]!;
        if (component >= 0) waterSizes.set(component, (waterSizes.get(component) ?? 0) + 1);
      } else {
        this.landCells[sector]!++;
        if (firstLand[sector]! < 0) firstLand[sector] = cell;
      }
    }
    let largestWater = -1;
    let largestWaterSize = 0;
    for (const [component, size] of waterSizes) {
      if (size > largestWaterSize || (size === largestWaterSize && component < largestWater)) {
        largestWater = component;
        largestWaterSize = size;
      }
    }
    this.largestWaterComponent = largestWater;
    let hasWater = false;
    for (let sector = 0; sector < this.count; sector++) {
      if (this.waterCells[sector]! > 0) {
        hasWater = true;
        break;
      }
    }
    this.hasWater = hasWater;
    for (let sector = 0; sector < this.count; sector++) {
      const center =
        this.landCells[sector]! > 0 ? firstLand[sector]! : firstWater[sector]!;
      this.centerCell[sector] = center;
      if (center >= 0) this.sectorGroundComponent[sector] = map.groundComponent[center]!;
      const sx = sector % this.cols;
      const sy = (sector / this.cols) | 0;
      for (const [dx, dy] of SECTOR_NEIGHBOR_OFFSETS) {
        const x = sx + dx;
        const y = sy + dy;
        if (x >= 0 && y >= 0 && x < this.cols && y < this.rows) {
          this.neighbors[sector]!.push(y * this.cols + x);
        }
      }
    }

    if (hasWater) {
      let seeded = false;
      for (let cell = 0; cell < map.cellCount; cell++) {
        if (!map.isWater(cell) || map.shoreAccess[cell] !== 1) continue;
        this.nearestWaterBuild[cell] = cell;
        seeded = true;
      }
      if (!seeded) {
        for (let cell = 0; cell < map.cellCount; cell++) {
          if (map.isWater(cell)) this.nearestWaterBuild[cell] = cell;
        }
      }
      this.floodNearest(this.nearestWaterBuild);
    }
  }

  /** Multi-source BFS: copy the nearest seeded cell index into every cell. */
  private floodNearest(out: Int32Array): void {
    const map = this.map;
    const queue = this.floodQueue;
    let tail = 0;
    for (let cell = 0; cell < out.length; cell++) {
      if (out[cell]! >= 0) queue[tail++] = cell;
    }
    let head = 0;
    while (head < tail) {
      const cell = queue[head++]!;
      const nearest = out[cell]!;
      const count = map.neighborCount[cell]!;
      const base = cell * 6;
      for (let i = 0; i < count; i++) {
        const next = map.neighborCells[base + i]!;
        if (out[next]! >= 0) continue;
        out[next] = nearest;
        queue[tail++] = next;
      }
    }
  }

  groundComponentOf(cell: number): number {
    return cell >= 0 ? this.map.groundComponent[cell]! : -1;
  }

  waterComponentOf(cell: number): number {
    return cell >= 0 ? this.map.waterComponent[cell]! : -1;
  }

  sectorGroundComponentOf(sector: number): number {
    return sector >= 0 ? this.sectorGroundComponent[sector]! : -1;
  }

  /**
   * Nearest water cell in a component for every map cell. Results are cached
   * per component (bounded to four cached components) so naval groups in
   * different water bodies do not evict and rebuild a full-map field.
   */
  nearestWaterCell(cell: number, component: number): number {
    if (cell < 0 || component < 0) return -1;
    let out = this.nearestWaterByComponent.get(component);
    if (!out) {
      out = new Int32Array(this.map.cellCount).fill(-1);
      const waterComponent = this.map.waterComponent;
      for (let i = 0; i < out.length; i++) {
        if (waterComponent[i] === component) out[i] = i;
      }
      this.floodNearest(out);
      if (this.nearestWaterByComponent.size >= 4) {
        const oldest = this.nearestWaterByComponent.keys().next().value;
        if (oldest !== undefined) this.nearestWaterByComponent.delete(oldest);
      }
      this.nearestWaterByComponent.set(component, out);
    } else {
      // Refresh insertion order so eviction is least-recently-used instead of
      // oldest-inserted, which could repeatedly discard a hot component.
      this.nearestWaterByComponent.delete(component);
      this.nearestWaterByComponent.set(component, out);
    }
    return out[cell]!;
  }

  /** Nearest water cell that can host a water structure. */
  nearestWaterBuildCell(cell: number): number {
    return cell >= 0 ? this.nearestWaterBuild[cell]! : -1;
  }

  largestWaterBody(): number {
    return this.largestWaterComponent;
  }

  distanceSq(a: number, b: number): number {
    const dx = this.map.cellX[a]! - this.map.cellX[b]!;
    const dz = this.map.cellZ[a]! - this.map.cellZ[b]!;
    return dx * dx + dz * dz;
  }
}

/**
 * Numeric ids for every unit and building definition, assigned once at module
 * load in definition order. Count lookups then avoid per-think string-keyed
 * objects while remaining independent of runtime object identity.
 */
const DEF_INDEX = new Map<string, number>();
function registerDefId(id: string): void {
  if (!DEF_INDEX.has(id)) DEF_INDEX.set(id, DEF_INDEX.size);
}
for (const def of Object.values(UNIT_DEFS)) registerDefId(def.id);
for (const def of Object.values(BUILDING_DEFS)) registerDefId(def.id);

/** Definition-count table reused per bot view. Counts are always positive. */
class CountTable {
  private readonly data = new Uint16Array(DEF_INDEX.size);

  get(id: string): number {
    const index = DEF_INDEX.get(id);
    return index === undefined ? 0 : this.data[index]!;
  }

  add(id: string, delta = 1): void {
    const index = DEF_INDEX.get(id);
    if (index === undefined) return;
    this.data[index]! += delta;
  }

  has(id: string): boolean {
    return this.get(id) > 0;
  }

  clear(): void {
    this.data.fill(0);
  }
}

interface ProducerInfo {
  units: readonly string[];
  unitSet: ReadonlySet<string>;
  /** Cheapest non-builder unit, used only for unhandled production kinds. */
  cheapest: UnitDef | undefined;
}

/** Per-production-definition metadata computed once at module load. */
const PRODUCER_INFO = new Map<string, ProducerInfo>();
for (const def of Object.values(BUILDING_DEFS)) {
  const production = def.production;
  if (!production) continue;
  let cheapest: UnitDef | undefined;
  for (const id of production.units) {
    const unit = UNIT_DEFS[id];
    if (!unit || unit.canBuild) continue;
    if (!cheapest || unit.cost.mass < cheapest.cost.mass) cheapest = unit;
  }
  PRODUCER_INFO.set(def.id, {
    units: production.units,
    unitSet: new Set(production.units),
    cheapest,
  });
}

const ENGINEER_IDS = ['engineer'] as const;
const FIELD_ENGINEER_IDS = ['engineer2'] as const;
const AA_VEHICLE_IDS = ['aa'] as const;
const ARTILLERY_UNIT_IDS = ['artillery'] as const;
const FIGHTER_IDS = ['fighter'] as const;
const BOMBER_IDS = ['bomber'] as const;
const LINE_UNIT_IDS = [
  'infantry',
  'buggy',
  'mortar',
  'apc',
  'tank',
  'heavy',
  'titan',
  'behemoth',
] as const;
const T1_AIR_IDS = ['drone', 'strafer', 'attackdrone'] as const;
const T1_NAVY_IDS = ['gunboat', 'frigate'] as const;
const T2_NAVY_IDS = ['destroyer', 'cruiser'] as const;
const NAVAL_ENGINEER_IDS = ['navalEngineer', 'navalEngineer2'] as const;
const EXPERIMENTAL_UNIT_IDS = ['titan', 'behemoth'] as const;
const SCOUT_CAR_IDS = ['scout'] as const;
const BUGGY_IDS = ['buggy'] as const;
const MORTAR_IDS = ['mortar'] as const;
const DRONE_IDS = ['drone'] as const;
const STRAFER_IDS = ['strafer'] as const;
const GUNBOAT_IDS = ['gunboat'] as const;
const NAVAL_ENGINEER2_IDS = ['navalEngineer2'] as const;

/** Free constructor row with its cached component, tier and domain. */
interface BuilderEntry {
  entity: Entity;
  unit: UnitComp;
  tier: number;
  domain: Domain;
}

interface BotView {
  /** Free constructors in unit-list order. */
  freeBuilders: BuilderEntry[];
  /** Every constructor, including those currently busy. */
  builders: BuilderEntry[];
  idleScouts: Entity[];
  waterBuilders: Entity[];
  waterBuilderTier: number;
  assignedSites: EntityStampSet;
  combat: Entity[];
  idleGroundCombat: Entity[];
  attackShips: Entity[];
  producers: Record<string, Entity[]>;
  sortedProducers: Entity[];
  incomplete: Entity[];
  /** Completed extractor buildings, for replacement searches. */
  extractors: Entity[];
  /** Cells occupied by this player's extractors. */
  extractorCells: Set<number>;
  /** Online generator output in T1-generator units (20 E/s). */
  activePower: number;
  waterCenter: number;
  unitCounts: CountTable;
  buildingCounts: CountTable;
  queuedCounts: CountTable;
}

interface BuildTask {
  defId: string;
  center: number;
  radius: number;
  score: number;
}

interface KnownBuilding {
  cell: number;
  defId: string;
  def: BuildingDef;
  lastSeen: number;
  value: number;
  sector: number;
  terrain: 'land' | 'water';
  groundComponent: number;
  waterComponent: number;
}

interface TeamBuildingIntel {
  buildings: Map<Entity, KnownBuilding>;
  lastScanTick: number;
}



/** Protocol command lists cap at 256; bots must split oversized armies. */
const MAX_ENTITY_ORDERS = 256;

function pushAttackMove(cmds: Command[], units: readonly Entity[], cell: number): void {
  for (let index = 0; index < units.length; index += MAX_ENTITY_ORDERS) {
    cmds.push({
      t: 'move',
      units: units.slice(index, index + MAX_ENTITY_ORDERS),
      cell,
      attackMove: true,
    });
  }
}

function weaponDps(w: { damage: number; cooldown: number; burst: number; burstInterval: number }): number {
  return (w.damage * w.burst) / (w.cooldown + (w.burst - 1) * w.burstInterval);
}

function unitDps(def: UnitDef): number {
  let dps = 0;
  for (const w of def.weapons) dps += weaponDps(w);
  return dps;
}

/** Combat-power rating; computed once at module load for every unit def. */
function unitPower(def: UnitDef): number {
  return def.power ?? (def.hp + unitDps(def) * 8);
}

/**
 * Strategic value of an enemy structure. The perception loop caches the
 * result per known building; `def.power` caches unit combat power at load.
 */
export function buildingValue(def: BuildingDef): number {
  if (def.production) {
    return def.id === 'gantry' ? 180 : def.tier >= 2 ? 140 : 110;
  }
  let value = 15;
  if (def.extractor) value = 55;
  else if ((def.energyIncome ?? 0) > 0) value = 45;
  else if (def.weapons.length > 0) value = 35;
  else if (def.category === 'intel') value = 30;
  else if (def.shield) value = 45;
  else if ((def.storage ?? 0) > 0) value = 22;
  return def.tier >= 2 && value > 15 ? value * 1.6 : value;
}

for (const def of Object.values(UNIT_DEFS)) {
  def.power ??= def.hp + unitDps(def) * 8;
}
function countOf(counts: CountTable, ids: readonly string[]): number {
  let n = 0;
  for (const id of ids) n += counts.get(id);
  return n;
}

function canDamageDomain(def: UnitDef, domain: 'ground' | 'water' | 'air'): boolean {
  const bit = domain === 'ground' ? 1 : domain === 'air' ? 2 : 4;
  return ((def.targetMask ?? 0) & bit) !== 0;
}

function canAttackSurface(def: UnitDef): boolean {
  return canDamageDomain(def, 'ground') || canDamageDomain(def, 'water');
}


/**
 * Deterministic layered RTS AI.
 *
 * The design is intentionally decomposed into the levels identified by modern
 * RTS AI literature: a strategic economy/tech planner, an operational build
 * and production manager, tactical squad control, and reactive micro decisions
 * already handled by the simulation. Spatial decisions use a sector influence
 * map (enemy threat / friendly strength), while build and production choices
 * are scored with utility functions rather than a static procedural script.
 *
 * No wall clock, Math.random or hidden enemy information is used. The relay,
 * clients and all lockstep peers therefore compute the same commands.
 */
export class BotBrain {
  private static readonly teamBuildingIntel = new WeakMap<
    Game,
    Map<number, TeamBuildingIntel>
  >();
  readonly playerId: number;
  readonly difficulty: Difficulty;
  private readonly rng: Rng;
  private nextThinkTick = 0;
  private intel: MapIntel | null = null;
  private homeCell = -1;
  private threat = new Float32Array(0);
  private unitStore: ReadonlyArray<UnitComp | undefined> = [];
  private buildingStore: ReadonlyArray<BuildingComp | undefined> = [];
  private healthStore: ReadonlyArray<Health | undefined> = [];
  private nextDefenseTick = 0;
  private nextAttackTick = 0;
  private nextScoutTick = 0;
  private scoutEntity: Entity = 0;
  private scoutSweepSector = 0;
  private attackSweepSector = 0;
  private visibleEnemies: readonly Entity[] = [];
  private enemyAir = 0;
  private enemyGround = 0;
  private enemyNavy = 0;
  private enemyDefense = 0;
  private enemyIntelAge = 0;
  private lastIntelTick = -1;
  private pressureCell = -1;
  private pressureGroundCell = -1;
  private pressureAirCell = -1;
  private pressureWaterCell = -1;
  private nextNavalAttackTick = 0;
  private nextNavalDefenseTick = 0;
  private knownEnemyBuildings = new Map<Entity, KnownBuilding>();
  private teamBuildingIntel: TeamBuildingIntel | null = null;
  private readonly view: BotView = {
    freeBuilders: [],
    builders: [],
    idleScouts: [],
    waterBuilders: [],
    waterBuilderTier: 1,
    assignedSites: new EntityStampSet(),
    combat: [],
    idleGroundCombat: [],
    attackShips: [],
    producers: Object.create(null) as Record<string, Entity[]>,
    sortedProducers: [],
    incomplete: [],
    extractors: [],
    extractorCells: new Set<number>(),
    activePower: 0,
    waterCenter: -1,
    unitCounts: new CountTable(),
    buildingCounts: new CountTable(),
    queuedCounts: new CountTable(),
  };
  /**
   * Scratch command list returned to Game.step, which consumes it in the same
   * tick. Every command is rebuilt each think; entity arrays stored in commands
   * are copies so they never alias a reusable scratch buffer.
   */
  private readonly commandBuf: Command[] = [];
  private readonly usedBuilders = new EntityStampSet();
  private readonly buildTasks: BuildTask[] = [];
  private readonly buildTaskPool: BuildTask[] = [];
  /** Cells claimed by own unstarted plans or earlier tasks this think. */
  private readonly plannedCells = new Set<number>();
  private buildTaskCount = 0;
  /** Avoid rescanning unreachable shore plots on every bot think. */
  private navalBootstrapRetryAt = -1;
  private readonly builderPool: BuilderEntry[] = [];
  private readonly idleCombatBuf: Entity[] = [];
  private readonly defenderBuf: Entity[] = [];
  private readonly defenderDistBuf: number[] = [];
  private readonly attackerBuf: Entity[] = [];
  private readonly shipsBuf: Entity[] = [];
  private readonly navalDefenderBuf: Entity[] = [];
  private readonly remainingBuilders: BuilderEntry[] = [];
  private readonly eligibleBuilders: BuilderEntry[] = [];
  private readonly preferredBuilders: BuilderEntry[] = [];
  private readonly rallyCache = new WeakMap<BuildingComp, number>();

  constructor(playerId: number, difficulty: Difficulty, seed: number) {
    this.playerId = playerId;
    this.difficulty = difficulty;
    this.rng = new Rng(seed ^ (0xb07b07 + playerId * 0x9e3779b1));
    this.nextThinkTick = 1 + ((playerId * 3) % 7);
  }

  rngState(): number {
    return this.rng.state();
  }

  get nextThinkAt(): number {
    return this.nextThinkTick;
  }

  think(game: Game): Command[] {
    if (game.gameOver) return [];
    if (game.tick < this.nextThinkTick) return [];
    const interval = this.difficulty === 'easy' ? 36 : this.difficulty === 'hard' ? 14 : 22;
    this.nextThinkTick = game.tick + interval;
    const p = game.players[this.playerId];
    if (!p || p.defeated) return [];

    this.ensureIntel(game);
    this.unitStore = game.unitComponents();
    this.buildingStore = game.buildingComponents();
    this.healthStore = game.healthComponents();
    this.attachTeamBuildingIntel(game, p.team);
    this.observe(game, p);

    const view = this.makeView(game);
    const cmds = this.commandBuf;
    cmds.length = 0;
    this.usedBuilders.begin();
    this.resumeConstruction(view, cmds);
    this.planConstruction(game, p, view, cmds);
    this.planProduction(game, p, view, cmds);
    this.planScouting(game, p, view, cmds);
    this.planMilitary(game, view, cmds);
    this.planNaval(game, view, cmds);
    return cmds;
  }

  private attachTeamBuildingIntel(game: Game, team: number): void {
    if (this.teamBuildingIntel) return;
    let teams = BotBrain.teamBuildingIntel.get(game);
    if (!teams) {
      teams = new Map();
      BotBrain.teamBuildingIntel.set(game, teams);
    }
    let entry = teams.get(team);
    if (!entry) {
      entry = { buildings: new Map(), lastScanTick: -1 };
      teams.set(team, entry);
    }
    this.teamBuildingIntel = entry;
    this.knownEnemyBuildings = entry.buildings;
  }

  private ensureIntel(game: Game): void {
    if (this.intel) return;
    this.intel = MapIntel.forMap(game.map);
    this.threat = new Float32Array(this.intel.count);
    this.homeCell = game.startCellForPlayer[this.playerId] ?? 0;
  }

  /** Component-store access; callers pass entities from the current tick. */
  private unitAt(e: Entity): UnitComp | undefined {
    return this.unitStore[e & ENTITY_INDEX_MASK];
  }

  private buildingAt(e: Entity): BuildingComp | undefined {
    return this.buildingStore[e & ENTITY_INDEX_MASK];
  }

  private makeView(game: Game): BotView {
    const units = game.unitsOf(this.playerId);
    const buildings = game.buildingsOf(this.playerId);
    const unitStore = this.unitStore;
    const buildingStore = this.buildingStore;
    const healthStore = this.healthStore;
    const view = this.view;
    view.freeBuilders.length = 0;
    view.builders.length = 0;
    view.idleScouts.length = 0;
    view.waterBuilders.length = 0;
    view.waterBuilderTier = 1;
    view.assignedSites.begin();
    view.combat.length = 0;
    view.idleGroundCombat.length = 0;
    view.attackShips.length = 0;
    for (const defId in view.producers) view.producers[defId]!.length = 0;
    view.sortedProducers.length = 0;
    view.incomplete.length = 0;
    view.extractors.length = 0;
    view.extractorCells.clear();
    view.activePower = 0;
    view.waterCenter = -1;
    view.unitCounts.clear();
    view.buildingCounts.clear();
    view.queuedCounts.clear();
    for (const e of units) {
      const index = e & ENTITY_INDEX_MASK;
      const u = unitStore[index];
      const h = healthStore[index];
      if (!u || !h || h.hp <= 0 || u.transport) continue;
      view.unitCounts.add(u.def.id);
      if (u.orders.length === 0 && (u.def.id === 'drone' || u.def.id === 'scout')) {
        view.idleScouts.push(e);
      }
      if (u.canBuild) {
        if (u.def.domain === 'water') {
          view.waterBuilders.push(e);
          if (u.builderTier > view.waterBuilderTier) {
            view.waterBuilderTier = u.builderTier;
          }
        }
        let busy = false;
        for (const order of u.orders) {
          if (order.kind === 'build' || order.kind === 'assist') {
            view.assignedSites.add(order.target);
          }
          if (order.kind === 'build' || order.kind === 'assist' || order.kind === 'repair') {
            busy = true;
          }
        }
        let entry = this.builderPool[view.builders.length];
        if (!entry) {
          entry = { entity: e, unit: u, tier: u.builderTier, domain: u.def.domain };
          this.builderPool.push(entry);
        }
        entry.entity = e;
        entry.unit = u;
        entry.tier = u.builderTier;
        entry.domain = u.def.domain;
        view.builders.push(entry);
        if (!busy) {
          view.freeBuilders.push(entry);
        }
      } else if (u.def.weapons.length > 0) {
        view.combat.push(e);
        if (u.orders.length === 0) {
          if (u.def.domain === 'water') {
            if (canAttackSurface(u.def)) view.attackShips.push(e);
          } else {
            view.idleGroundCombat.push(e);
          }
        }
      }
    }
    for (const e of buildings) {
      const index = e & ENTITY_INDEX_MASK;
      const b = buildingStore[index];
      const h = healthStore[index];
      if (!b || !h || h.hp <= 0) continue;
      view.buildingCounts.add(b.defId);
      if (b.def.terrain === 'water' && view.waterCenter < 0) view.waterCenter = b.anchor;
      if (b.def.extractor) {
        view.extractorCells.add(b.anchor);
        if (b.active && b.defId === 'mex') view.extractors.push(e);
      }
      if (!b.active) {
        const buildable = view.builders.some((entry) =>
          builderCanConstruct(b.def, entry.tier, entry.domain),
        );
        // A site whose constructor no longer exists must not permanently
        // consume the bot's concurrent-site budget.
        if (buildable) view.incomplete.push(e);
      } else {
        if ((b.def.energyIncome ?? 0) > 0) {
          view.activePower += (b.def.energyIncome ?? 0) / T1_GENERATOR_OUTPUT;
        }
        if (b.def.production) {
          let group = view.producers[b.defId];
          if (!group) view.producers[b.defId] = group = [];
          group.push(e);
          for (const item of b.queue) view.queuedCounts.add(item.defId);
        }
      }
    }
    for (const defId of PRODUCER_DEF_IDS) {
      const group = view.producers[defId];
      if (!group?.length) continue;
      group.sort((a, b) => a - b);
      for (const e of group) view.sortedProducers.push(e);
    }
    return view;
  }

  // ── Perception ──────────────────────────────────────────────────────────

  private observe(game: Game, p: PlayerState): void {
    const summary = game.enemySummaryForTeam(p.team);
    this.visibleEnemies = summary.armedUnits;
    const intel = this.intel!;
    const map = game.map;
    const threat = this.threat;
    const elapsed = this.lastIntelTick < 0 ? 0 : game.tick - this.lastIntelTick;
    this.lastIntelTick = game.tick;
    // 22 ticks is the normal think interval the original per-think constants
    // were tuned against. Scale decay by actual elapsed time so difficulty
    // cadence changes do not change map-memory duration.
    const threatDecay = Math.pow(0.82, elapsed / 22);
    for (let i = 0; i < threat.length; i++) threat[i]! *= threatDecay;

    const buildingIntel = this.teamBuildingIntel;
    if (buildingIntel && buildingIntel.lastScanTick !== game.tick) {
      for (const e of game.visibleEnemyBuildingsForTeam(p.team)) {
        const b = this.buildingAt(e);
        if (!b) continue;
        const def = b.def;
        const neighborSector = intel.sectorOfCell[b.anchor]!;
        const groundComponent = map.groundComponent[b.anchor]!;
        const waterComponent = map.waterComponent[b.anchor]!;
        const known = this.knownEnemyBuildings.get(e);
        if (known) {
          known.cell = b.anchor;
          known.defId = b.defId;
          known.def = def;
          known.lastSeen = game.tick;
          known.value = buildingValue(def);
          known.sector = neighborSector;
          known.terrain = def.terrain;
          known.groundComponent = groundComponent;
          known.waterComponent = waterComponent;
        } else {
          this.knownEnemyBuildings.set(e, {
            cell: b.anchor,
            defId: b.defId,
            def,
            lastSeen: game.tick,
            value: buildingValue(def),
            sector: neighborSector,
            terrain: def.terrain,
            groundComponent,
            waterComponent,
          });
        }
      }
      buildingIntel.lastScanTick = game.tick;
    }

    // One pass per think: expire stale intel and project threat from recent
    // observations. Commands never depend on Map iteration order.
    const healthStore = this.healthStore;
    for (const [e, info] of this.knownEnemyBuildings) {
      if (!game.isAlive(e) || info.lastSeen < game.tick - 1500) {
        this.knownEnemyBuildings.delete(e);
        continue;
      }
      if (game.tick - info.lastSeen > 120) continue;
      this.depositInfluence(
        threat,
        info.cell,
        healthStore[e & ENTITY_INDEX_MASK]?.hp ?? info.value * 10,
      );
    }

    if (summary.sawUnits) {
      this.enemyAir = summary.air;
      this.enemyGround = summary.ground;
      this.enemyNavy = summary.navy;
      this.enemyIntelAge = 0;
    } else if (this.enemyIntelAge < 900) {
      this.enemyIntelAge = Math.min(900, this.enemyIntelAge + elapsed);
    } else {
      this.enemyAir = 0;
      this.enemyGround = 0;
      this.enemyNavy = 0;
    }
    if (summary.sawBuildings) {
      this.enemyDefense = summary.defense;
    } else if (this.enemyIntelAge >= 900) {
      this.enemyDefense = 0;
    }

    this.pressureCell = -1;
    this.pressureGroundCell = -1;
    this.pressureAirCell = -1;
    this.pressureWaterCell = -1;
    let best = Infinity;
    let bestGround = Infinity;
    let bestAir = Infinity;
    let bestWater = Infinity;
    const homeQ = map.cellQ[this.homeCell];
    const homeRow = map.cellRow[this.homeCell];
    for (const e of this.visibleEnemies) {
      const u = this.unitAt(e);
      if (!u || u.entity !== e) continue;
      this.depositInfluence(threat, u.cell, unitPower(u.def));
      const dq = map.cellQ[u.cell]! - homeQ!;
      const dr = map.cellRow[u.cell]! - homeRow!;
      const d = (Math.abs(dq) + Math.abs(dr) + Math.abs(-dq - dr)) >> 1;
      if (d > 38) continue;
      if (d < best) {
        best = d;
        this.pressureCell = u.cell;
      }
      if (u.def.domain === 'water') {
        if (d < bestWater) {
          bestWater = d;
          this.pressureWaterCell = u.cell;
        }
      } else if (u.def.domain === 'air') {
        if (d < bestAir) {
          bestAir = d;
          this.pressureAirCell = u.cell;
        }
      } else if (d < bestGround) {
        bestGround = d;
        this.pressureGroundCell = u.cell;
      }
    }
  }

  private depositInfluence(arr: Float32Array, cell: number, amount: number): void {
    const intel = this.intel!;
    const sector = cell >= 0 ? intel.sectorOfCell[cell]! : -1;
    if (sector < 0) return;
    arr[sector]! += amount;
    const neighbors = intel.neighbors[sector]!;
    const spill = amount * 0.45;
    for (const neighbor of neighbors) arr[neighbor]! += spill;
  }

  // ── Construction ────────────────────────────────────────────────────────

  private resumeConstruction(view: BotView, cmds: Command[]): void {
    const builders = view.freeBuilders;
    if (!view.incomplete.length || !builders.length) return;
    const used = this.usedBuilders;
    const assignedSites = view.assignedSites;
    for (const site of view.incomplete) {
      if (assignedSites.has(site)) continue;
      const target = this.buildingAt(site);
      if (!target) continue;
      const targetDef = target.def;
      let chosen: BuilderEntry | undefined;
      for (const entry of builders) {
        if (used.has(entry.entity)) continue;
        if (builderCanConstruct(targetDef, entry.tier, entry.domain)) {
          chosen = entry;
          break;
        }
      }
      // A later site may still have a compatible builder, so keep scanning.
      if (!chosen) continue;
      used.add(chosen.entity);
      cmds.push({ t: 'assist', builders: [chosen.entity], target: site });
    }
  }

  private planConstruction(
    game: Game,
    p: PlayerState,
    view: BotView,
    cmds: Command[],
  ): void {
    const candidates = view.freeBuilders;
    const used = this.usedBuilders;
    const remaining = this.remainingBuilders;
    remaining.length = 0;
    for (const entry of candidates) {
      if (used.has(entry.entity)) continue;
      remaining.push(entry);
    }
    if (!remaining.length) return;
    const incompleteSites = view.incomplete.length;
    const maxSites = this.difficulty === 'hard' ? 4 : this.difficulty === 'normal' ? 3 : 2;
    const budget = p.mass;
    const powerCount = view.buildingCounts.get('power');
    const activePower = view.activePower;
    const powerTarget = Math.min(8, 3 + Math.floor(game.timeSeconds / 150));
    const powerEmergency = activePower === 0 && powerCount < 2 && p.mass >= 130;
    const power2Count = view.buildingCounts.get('power2');
    if (incompleteSites >= maxSites && !powerEmergency) return;
    if (budget < 75 && !powerEmergency) return;
    const t = game.timeSeconds;
    const counts = view.buildingCounts;
    const factory = counts.get('factory');
    const factory2 = counts.get('factory2');
    const airpad = counts.get('airpad');
    const airpad2 = counts.get('airpad2');
    const navalyard = counts.get('navalyard');
    const navalyard2 = counts.get('navalyard2');
    const radar = counts.get('radar');
    const radar2 = counts.get('radar2');
    const mex = counts.get('mex');
    const mex2 = counts.get('mex2');
    const converter = counts.get('converter');
    const converter2 = counts.get('converter2');
    const storage = counts.get('storage');
    const storage2 = counts.get('storage2');
    const turret = counts.get('turret');
    const turret2 = counts.get('turret2');
    const aa = counts.get('aa');
    const aa2 = counts.get('aa2');
    const gantry = counts.get('gantry');
    const shield = counts.get('shield');
    const shield2 = counts.get('shield2');
    const artillery = counts.get('artillery');
    const artillery2 = counts.get('artillery2');
    const wall = counts.get('wall');
    const wall2 = counts.get('wall2');
    const threat = this.pressureCell >= 0;
    const tasks = this.buildTasks;
    tasks.length = 0;
    this.buildTaskCount = 0;
    this.plannedCells.clear();
    for (const e of game.buildingsOf(this.playerId)) {
      const b = game.getBuilding(e);
      if (!b || b.started) continue;
      for (const cell of b.cells) this.plannedCells.add(cell);
    }

    if (factory === 0) {
      this.pushBuildTask('factory', this.homeCell, 36, 1000);
    }
    if (powerEmergency || activePower < powerTarget) {
      this.pushBuildTask(
        'power',
        this.homeCell,
        powerEmergency ? 48 : 28,
        powerEmergency ? 1500 : 760,
      );
    }
    if (t > 240 && power2Count === 0 && factory2 > 0) {
      this.pushBuildTask('power2', this.homeCell, 36, 440);
    }
    if (mex < Math.min(8, 3 + Math.floor(t / 140))) {
      const spot = this.findMexSpot(game, view, this.homeCell);
      if (spot >= 0) this.pushBuildTask('mex', spot, 0, 820);
    }
    const readyForAdvancedFactory =
      t > 360 &&
      activePower >= 6 &&
      p.incomeEnergy >= 100 &&
      p.incomeMass >= 14 &&
      view.combat.length >= 6;
    if (factory2 === 0 && readyForAdvancedFactory && p.mass > 800) {
      this.pushBuildTask('factory2', this.homeCell, 44, 900);
    }
    if (mex2 < Math.min(8, 2 + Math.floor(t / 180))) {
      const spot = this.findMexReplacementSpot(game, view);
      if (spot >= 0) this.pushBuildTask('mex2', spot, 0, 700);
    }
    if (radar === 0 && t > 80) {
      this.pushBuildTask('radar', this.homeCell, 28, 410);
    }
    if (radar2 === 0 && t > 210 && p.incomeEnergy > 120 && p.energy > 1200) {
      this.pushBuildTask('radar2', this.homeCell, 32, 380);
    }
    if (airpad === 0 && t > 160 && p.energy > 1000 && (this.enemyAir > 0 || t > 230)) {
      this.pushBuildTask('airpad', this.homeCell, 36, 500);
    }
    if (airpad2 === 0 && t > 260 && factory2 > 0 && p.energy > 1500) {
      this.pushBuildTask('airpad2', this.homeCell, 40, 470);
    }
    if (navalyard === 0 && t > 210 && p.energy > 1200 && this.hasWater()) {
      const center = this.navalBuildCenter(view);
      if (center >= 0) {
        this.pushBuildTask('navalyard', center, NAVAL_BUILD_RADIUS, 420);
      }
    }
    if (navalyard2 === 0 && t > 300 && p.energy > 1600 && this.hasWater() && factory2 > 0) {
      const center = this.navalBuildCenter(view);
      if (center >= 0) {
        this.pushBuildTask('navalyard2', center, NAVAL_BUILD_RADIUS, 400);
      }
    }
    if (converter === 0 && t > 180 && p.incomeEnergy > 70 && p.energy > 500 && p.incomeMass < 20) {
      this.pushBuildTask('converter', this.homeCell, 28, 520);
    }
    if (converter2 === 0 && t > 300 && p.incomeEnergy > 600 && p.energy > 2000) {
      this.pushBuildTask('converter2', this.homeCell, 32, 430);
    }
    if (storage === 0 && (p.mass > p.massCap * 0.72 || t > 220)) {
      this.pushBuildTask('storage', this.homeCell, 26, 310);
    }
    if (storage2 < 4 && t > 260 && p.energyCap < 30000) {
      this.pushBuildTask('storage2', this.homeCell, 32, 290);
    }
    if (threat && turret + turret2 < (this.difficulty === 'easy' ? 1 : 2)) {
      this.pushBuildTask(
        turret2 === 0 && factory2 > 0 ? 'turret2' : 'turret',
        this.pressureCell,
        24,
        940,
      );
    }
    if ((this.enemyAir > 0 || t > 180) && aa + aa2 < (this.enemyAir > 0 ? 3 : 1)) {
      this.pushBuildTask(
        aa2 === 0 && factory2 > 0 ? 'aa2' : 'aa',
        threat ? this.pressureCell : this.homeCell,
        28,
        this.enemyAir > 0 ? 930 : 350,
      );
    }
    if (gantry === 0 && t > 300 && p.incomeMass > 14 && factory2 > 0) {
      this.pushBuildTask('gantry', this.homeCell, 40, 480);
    }
    if (shield + shield2 === 0 && t > 260 && threat) {
      this.pushBuildTask(factory2 > 0 ? 'shield2' : 'shield', this.homeCell, 32, 360);
    }
    if (artillery + artillery2 === 0 && t > 240 && (this.enemyDefense > 0 || threat)) {
      this.pushBuildTask(
        factory2 > 0 ? 'artillery2' : 'artillery',
        threat ? this.pressureCell : this.homeCell,
        32,
        340,
      );
    }
    if (threat && wall + wall2 < 2 && t > 240) {
      this.pushBuildTask(
        factory2 > 0 ? 'wall2' : 'wall',
        this.pressureCell,
        18,
        250,
      );
    }

    const waterBuilders = view.waterBuilders;
    if (waterBuilders.length) {
      const waterCenter = view.waterCenter;
      if (waterCenter >= 0) {
        const waterTier = view.waterBuilderTier;
        if (counts.get('tidal') === 0) {
          this.pushBuildTask('tidal', waterCenter, 36, 330);
        }
        if (counts.get('sonar') === 0 && t > 150) {
          this.pushBuildTask('sonar', waterCenter, 40, 320);
        }
        if (counts.get('repairBuoy') === 0 && t > 180) {
          this.pushBuildTask('repairBuoy', waterCenter, 40, 300);
        }
        if (
          counts.get('coastal') === 0 &&
          (this.enemyNavy > 0 || this.enemyGround > 0 || threat)
        ) {
          this.pushBuildTask('coastal', waterCenter, 48, 350);
        }
        if (waterTier >= 2 && counts.get('tidal2') === 0 && t > 480) {
          this.pushBuildTask('tidal2', waterCenter, 44, 280);
        }
        if (waterTier >= 2 && counts.get('repairDock') === 0 && t > 520) {
          this.pushBuildTask('repairDock', waterCenter, 48, 270);
        }
        if (waterTier >= 2 && counts.get('sonar2') === 0 && t > 480) {
          this.pushBuildTask('sonar2', waterCenter, 44, 280);
        }
        if (
          waterTier >= 2 &&
          counts.get('coastal2') === 0 &&
          t > 560 &&
          (this.enemyNavy > 0 || this.enemyGround > 0 || threat)
        ) {
          this.pushBuildTask('coastal2', waterCenter, 52, 260);
        }
      }
    }

    tasks.sort(
      (a, b) =>
        b.score - a.score ||
        (a.defId < b.defId ? -1 : a.defId > b.defId ? 1 : 0),
    );
    let newSites = 0;
    for (const task of tasks) {
      const emergencyPower =
        powerEmergency && task.defId === 'power' && newSites === 0;
      if (!emergencyPower && incompleteSites + newSites >= maxSites) break;
      const def = BUILDING_DEFS[task.defId];
      if (!def) continue;
      const eligible = this.eligibleBuilders;
      eligible.length = 0;
      for (const entry of remaining) {
        if (used.has(entry.entity)) continue;
        if (builderCanConstruct(def, entry.tier, entry.domain)) eligible.push(entry);
      }
      if (!eligible.length) continue;
      const preferred = this.preferredBuilders;
      preferred.length = 0;
      const wantWater = def.terrain === 'water';
      for (const entry of eligible) {
        if ((entry.domain === 'water') === wantWater) preferred.push(entry);
      }
      const groundBootstrap = wantWater && !def.requiredBuilderDomain;
      if (groundBootstrap && this.navalBootstrapRetryAt > game.tick) continue;
      let approachComponents: Set<number> | undefined;
      if (groundBootstrap) {
        const components = new Set<number>();
        for (const entry of eligible) {
          if (entry.domain === 'ground') {
            components.add(this.intel!.groundComponentOf(entry.unit.cell));
          }
        }
        if (components.size > 0) approachComponents = components;
      }
      // Never fall back to a constructor of the other domain: it may be in a
      // different path component and would burn retries against an
      // unreachable site. Same-domain candidates are also filtered by the
      // site's component once the placement cell is known.
      let cell = this.findPlacement(game, task, def, approachComponents);
      if (cell < 0 && approachComponents) {
        // No shore-approachable plot for a land constructor. A surviving water
        // builder may still be able to establish the yard; otherwise the
        // builder-specific check below will decline the order.
        cell = this.findPlacement(game, task, def);
      }
      if (cell < 0) {
        if (groundBootstrap) this.navalBootstrapRetryAt = game.tick + 300;
        continue;
      }
      const intel = this.intel!;
      const targetComponent = wantWater
        ? intel.waterComponentOf(cell)
        : intel.groundComponentOf(cell);
      let pool = preferred.filter((entry) =>
        (wantWater
          ? intel.waterComponentOf(entry.unit.cell)
          : intel.groundComponentOf(entry.unit.cell)) === targetComponent,
      );
      if (!pool.length && wantWater && !def.requiredBuilderDomain) {
        // The first naval yard is deliberately exempt from the water-builder
        // requirement. A land constructor can start it from shore; this also
        // covers a surviving water builder stranded in another water body.
        pool = eligible.filter(
          (entry) =>
            entry.domain === 'ground' &&
            this.builderCanApproachWater(game, def, cell, entry.unit),
        );
      }
      if (!pool.length) {
        if (groundBootstrap) this.navalBootstrapRetryAt = game.tick + 300;
        continue;
      }
      const builder = this.nearestBuilder(pool, cell);
      if (!builder) {
        if (groundBootstrap) this.navalBootstrapRetryAt = game.tick + 300;
        continue;
      }
      cmds.push({ t: 'build', builders: [builder.entity], defId: task.defId, cell });
      used.add(builder.entity);
      newSites++;
    }
  }

  private pushBuildTask(defId: string, center: number, radius: number, score: number): void {
    const index = this.buildTaskCount++;
    let task = this.buildTaskPool[index];
    if (task) {
      task.defId = defId;
      task.center = center;
      task.radius = radius;
      task.score = score;
    } else {
      task = { defId, center, radius, score };
      this.buildTaskPool.push(task);
    }
    this.buildTasks.push(task);
  }

  private findMexSpot(game: Game, view: BotView, center: number): number {
    const intel = this.intel!;
    const def = BUILDING_DEFS['mex'];
    let best = -1;
    let bestD = Infinity;
    for (const cell of intel.mexSpots) {
      if (view.extractorCells.has(cell) || game.map.groundBlocked[cell] !== 0) continue;
      if (!game.canPlaceStructure(def!, cell)) continue;
      const d = intel.distanceSq(center, cell);
      if (d < bestD || (d === bestD && cell < best)) {
        bestD = d;
        best = cell;
      }
    }
    return best;
  }

  private findMexReplacementSpot(game: Game, view: BotView): number {
    const def = BUILDING_DEFS['mex2'];
    let best = -1;
    let bestD = Infinity;
    for (const e of view.extractors) {
      const b = this.buildingAt(e);
      if (!b) continue;
      if (view.incomplete.some((site) => {
        const plan = this.buildingAt(site);
        return plan?.defId === 'mex2' &&
          (plan.replaces === e || plan.anchor === b.anchor || plan.cells.includes(b.anchor));
      })) {
        continue;
      }
      if (!game.canPlaceStructure(def!, b.anchor, this.playerId)) continue;
      const d = this.intel!.distanceSq(this.homeCell, b.anchor);
      if (d < bestD || (d === bestD && (best < 0 || b.anchor < best))) {
        bestD = d;
        best = b.anchor;
      }
    }
    return best;
  }

  private hasGroundApproach(
    game: Game,
    cells: readonly number[],
    accept: (component: number) => boolean,
    self?: UnitComp,
  ): boolean {
    const map = game.map;
    let found = false;
    for (const target of cells) {
      map.forEachInRangeCells(target, BUILD_RANGE, (cell) => {
        if (found || !map.isGroundPassableStatic(cell)) return;
        if (!accept(map.groundComponent[cell]!)) return;
        // The builder's own head/body is a valid work position even though it
        // is occupied; any other candidate must be dynamically free.
        if (self && (cell === self.cell || self.cells.includes(cell))) {
          found = true;
          return;
        }
        if (!game.isCellFree(cell, 'ground')) return;
        found = true;
      });
      if (found) return true;
    }
    return false;
  }

  private builderCanApproachWater(
    game: Game,
    def: BuildingDef,
    cell: number,
    builder: UnitComp,
  ): boolean {
    const placement = game.checkPlacement(def.id, cell, this.playerId);
    if (!placement.ok) return false;
    const component = game.map.groundComponent[builder.cell];
    return this.hasGroundApproach(
      game,
      placement.cells,
      (value) => value === component,
      builder,
    );
  }

  private rememberPlanned(
    game: Game,
    def: BuildingDef,
    cell: number,
  ): boolean {
    const placement = game.checkPlacement(def.id, cell, this.playerId);
    if (!placement.ok) return false;
    for (const occupied of placement.cells) {
      if (this.plannedCells.has(occupied)) return false;
    }
    for (const occupied of placement.cells) this.plannedCells.add(occupied);
    return true;
  }

  private findPlacement(
    game: Game,
    task: BuildTask,
    def: BuildingDef,
    approachComponents?: ReadonlySet<number>,
  ): number {
    // Extractor anchors were already validated by the mex search helpers.
    if (def.extractor) {
      return this.rememberPlanned(game, def, task.center) ? task.center : -1;
    }
    if (def.replaces) {
      return this.rememberPlanned(game, def, task.center) ? task.center : -1;
    }
    // Ring search gives a deterministic nearest anchor and lets us stop as soon
    // as a valid plot exists. Scanning the whole disk first was a top AI cost.
    const water = def.terrain === 'water';
    const waterComponent = water ? game.map.waterComponent[task.center]! : -1;
    const blocked = water ? game.map.waterBlocked : game.map.groundBlocked;
    for (let radius = 0; radius <= task.radius; radius++) {
      let best = -1;
      game.map.forEachInRingCells(task.center, radius, (cell) => {
        if (game.map.mass[cell]! > 0) return;
        if (water ? !game.map.isWater(cell) : game.map.isWater(cell)) return;
        if (water && waterComponent >= 0 && game.map.waterComponent[cell] !== waterComponent) {
          return;
        }
        if (game.map.isBridge(cell) || blocked[cell] !== 0) return;
        if (!game.canPlaceStructure(def, cell, this.playerId)) return;
        const placement =
          this.plannedCells.size > 0 || approachComponents
            ? game.checkPlacement(def.id, cell, this.playerId)
            : undefined;
        if (placement && !placement.ok) return;
        if (placement && this.plannedCells.size > 0) {
          for (const occupied of placement.cells) {
            if (this.plannedCells.has(occupied)) return;
          }
        }
        if (approachComponents && placement) {
          if (
            !this.hasGroundApproach(game, placement.cells, (component) =>
              approachComponents.has(component),
            )
          ) {
            return;
          }
        }
        if (best < 0 || cell < best) best = cell;
      });
      if (best >= 0) {
        return this.rememberPlanned(game, def, best) ? best : -1;
      }
    }
    return -1;
  }

  private nearestBuilder(
    builders: readonly BuilderEntry[],
    cell: number,
  ): BuilderEntry | undefined {
    const intel = this.intel!;
    let best: BuilderEntry | undefined;
    let bestDist = Infinity;
    for (const entry of builders) {
      const d = intel.distanceSq(entry.unit.cell, cell);
      if (d < bestDist || (d === bestDist && (best === undefined || entry.entity < best.entity))) {
        bestDist = d;
        best = entry;
      }
    }
    return best;
  }

  private navalBuildCenter(view: BotView): number {
    const intel = this.intel!;
    if (view.waterCenter >= 0) return view.waterCenter;
    const counts = new Map<number, number>();
    for (const entity of view.waterBuilders) {
      const unit = this.unitAt(entity);
      if (!unit) continue;
      const component = intel.waterComponentOf(unit.cell);
      if (component < 0) continue;
      counts.set(component, (counts.get(component) ?? 0) + 1);
    }
    let component = -1;
    let count = 0;
    for (const [candidate, total] of counts) {
      if (total > count || (total === count && candidate < component)) {
        component = candidate;
        count = total;
      }
    }
    if (component < 0) component = intel.largestWaterBody();
    if (component >= 0) {
      const cell = intel.nearestWaterCell(this.homeCell, component);
      if (cell >= 0) return cell;
    }
    return intel.nearestWaterBuildCell(this.homeCell);
  }

  // ── Production ──────────────────────────────────────────────────────────

  private planProduction(
    game: Game,
    p: PlayerState,
    view: BotView,
    cmds: Command[],
  ): void {
    if (view.sortedProducers.length === 0 || p.mass < 80) return;
    if (p.lowPower || p.energy < 400) return;
    const units = view.unitCounts;
    const queued = view.queuedCounts;
    const unitCount = (ids: readonly string[]): number =>
      countOf(units, ids) + countOf(queued, ids);
    const t = game.timeSeconds;
    const engineers = unitCount(ENGINEER_IDS);
    const fieldEngineers = unitCount(FIELD_ENGINEER_IDS);
    // Counters are per production line. Sharing one counter across units built
    // by different factories permanently stalls a line once any sibling fills
    // the shared quota (for example a recon drone suppressing scout cars).
    const aaVehicles = unitCount(AA_VEHICLE_IDS);
    const artilleryUnits = unitCount(ARTILLERY_UNIT_IDS);
    const fighters = unitCount(FIGHTER_IDS);
    const bombers = unitCount(BOMBER_IDS);
    const line = unitCount(LINE_UNIT_IDS);
    const t1Air = unitCount(T1_AIR_IDS);
    const t1Navy = unitCount(T1_NAVY_IDS);
    const t2Navy = unitCount(T2_NAVY_IDS);
    const navalEngineers = unitCount(NAVAL_ENGINEER_IDS);
    const experimental = unitCount(EXPERIMENTAL_UNIT_IDS);
    const scouts = unitCount(SCOUT_CAR_IDS);
    const buggies = unitCount(BUGGY_IDS);
    const mortars = unitCount(MORTAR_IDS);
    const drones = unitCount(DRONE_IDS);
    const strafers = unitCount(STRAFER_IDS);
    const gunboats = unitCount(GUNBOAT_IDS);
    const navalEngineer2s = unitCount(NAVAL_ENGINEER2_IDS);
    const lineTarget = Math.min(16, 5 + Math.floor(t / 55));
    const aaTarget = this.enemyAir > 0 ? Math.min(7, 2 + Math.ceil(this.enemyAir / 3)) : t > 180 ? 1 : 0;
    const siegeTarget = this.enemyDefense > 0 || t > 230 ? 2 : 0;
    const airTarget = this.enemyGround > 0 ? 3 : t > 220 ? 2 : t > 160 ? 1 : 0;
    const navyTarget =
      this.enemyNavy > 0
        ? 3
        : view.buildingCounts.has('navalyard') || view.buildingCounts.has('navalyard2')
          ? 2
          : 0;
    const queueLimit = 2;
    let issued = 0;

    for (const e of view.sortedProducers) {
      if (issued >= 4) break;
      const b = this.buildingAt(e);
      if (!b || !b.active || b.queue.length >= queueLimit) continue;
      const info = PRODUCER_INFO.get(b.defId);
      if (!info) continue;
      const def = b.def;
      if (b.rally < 0) {
        const rally = this.findRally(game, b);
        if (rally >= 0) cmds.push({ t: 'rally', buildings: [e], cell: rally });
      }
      let unitId = '';
      let handledProducer = true;
      if (def.id === 'factory') {
        if (engineers < 2) unitId = 'engineer';
        else if (scouts < 1) unitId = 'scout';
        else if (buggies < 2) unitId = 'buggy';
        else if (mortars < 2) unitId = 'mortar';
        else unitId = line < lineTarget ? 'infantry' : 'buggy';
      } else if (def.id === 'factory2') {
        if (fieldEngineers < 2) unitId = 'engineer2';
        else if (this.enemyAir > 0 && aaVehicles < aaTarget) unitId = 'aa';
        else if (artilleryUnits < siegeTarget) unitId = 'artillery';
        else if (line < lineTarget) {
          if (p.mass > 1200 && t > 300) unitId = 'heavy';
          else if (line % 4 === 0) unitId = 'apc';
          else unitId = 'tank';
        } else unitId = p.mass > 1200 ? 'heavy' : 'tank';
      } else if (def.id === 'airpad') {
        if (t1Air < airTarget) {
          if (drones < 1) unitId = 'drone';
          else if (strafers < 2) unitId = 'strafer';
          else unitId = 'attackdrone';
        }
      } else if (def.id === 'airpad2') {
        if (this.enemyAir > 0 && fighters < aaTarget) unitId = 'fighter';
        else if (bombers < siegeTarget) unitId = 'bomber';
        else if (t1Air < airTarget + 2) unitId = 'attackdrone';
      } else if (def.id === 'navalyard') {
        if (navalEngineers < 1) unitId = 'navalEngineer';
        else if (t1Navy < navyTarget) {
          unitId = gunboats < 2 ? 'gunboat' : 'frigate';
        }
      } else if (def.id === 'navalyard2') {
        if (navalEngineer2s < 1) unitId = 'navalEngineer2';
        else if (t2Navy < navyTarget + 1) {
          if (p.mass > 900 && t > 300) unitId = 'cruiser';
          else unitId = 'destroyer';
        }
      } else if (def.id === 'gantry') {
        if (experimental < (this.difficulty === 'hard' ? 2 : 1) && p.mass > 900) {
          unitId = experimental === 0 ? 'titan' : 'behemoth';
        }
      } else {
        handledProducer = false;
      }
      if (!unitId && !handledProducer) {
        unitId = info.cheapest?.id ?? '';
      }
      if (!unitId) continue;
      const unitDef = UNIT_DEFS[unitId];
      if (!unitDef || !info.unitSet.has(unitId)) continue;
      if (p.mass < Math.min(unitDef.cost.mass, 200)) continue;
      cmds.push({ t: 'produce', buildings: [e], defId: unitId, count: 1 });
      issued++;
    }
  }

  private findRally(game: Game, b: BuildingComp): number {
    const domain = b.terrain === 'water' ? 'water' : 'ground';
    const cached = this.rallyCache.get(b);
    if (cached !== undefined) {
      // Only successful cells are cached; retry when the cell became occupied.
      if (game.isCellFree(cached, domain)) return cached;
      this.rallyCache.delete(b);
    }
    let best = -1;
    // Stop at the first ring that contains a free cell; the smallest cell id in
    // that ring is the deterministic pick.
    for (let radius = 1; radius <= 16 && best < 0; radius++) {
      game.map.forEachInRingCells(b.anchor, radius, (cell) => {
        if (!game.isCellFree(cell, domain)) return;
        if (best < 0 || cell < best) best = cell;
      });
    }
    if (best >= 0) this.rallyCache.set(b, best);
    return best;
  }

  // ── Military ────────────────────────────────────────────────────────────

  private planMilitary(game: Game, view: BotView, cmds: Command[]): void {
    const idle = this.idleCombatBuf;
    idle.length = 0;
    for (const e of view.idleGroundCombat) {
      if (e !== this.scoutEntity) idle.push(e);
    }
    if (!idle.length) return;
    const threshold = this.difficulty === 'easy' ? 1600 : this.difficulty === 'normal' ? 900 : 600;
    const groundThreat = this.pressureGroundCell >= 0;
    const airThreat = this.pressureAirCell >= 0;
    const homeGround = this.intel!.groundComponentOf(this.homeCell);
    const airStaging =
      airThreat
        ? game.map.findFreeCellNear(
            this.pressureAirCell,
            16,
            (cell) => this.intel!.groundComponentOf(cell) !== homeGround,
            'land',
          )
        : -1;
    let defenseCell = groundThreat
      ? this.pressureGroundCell
      : airThreat
        ? airStaging
        : -1;
    // Pressure cells can sit on the opposite shore of a lake or sea. A ground
    // army cannot path there, so do not burn attack-move retries on it. If an
    // air threat is also active, keep defending its reachable land staging.
    if (defenseCell >= 0 && this.intel!.groundComponentOf(defenseCell) !== homeGround) {
      defenseCell = airThreat ? airStaging : -1;
    }

    if (game.tick >= this.nextDefenseTick && defenseCell >= 0) {
      const defenders = this.defenderBuf;
      const distances = this.defenderDistBuf;
      defenders.length = 0;
      distances.length = 0;
      const defenseComponent = this.intel!.groundComponentOf(defenseCell);
      for (const e of idle) {
        const u = this.unitAt(e);
        if (!u) continue;
        if (this.intel!.groundComponentOf(u.cell) !== defenseComponent) continue;
        const eligible = groundThreat
          ? canAttackSurface(u.def) || (airThreat && canDamageDomain(u.def, 'air'))
          : canDamageDomain(u.def, 'air');
        if (!eligible) continue;
        defenders.push(e);
        distances.push(this.intel!.distanceSq(u.cell, defenseCell));
      }
      if (defenders.length) {
        // Stable insertion sort over cached distances: no repeated component
        // lookups per comparison and no Infinity - Infinity NaN results.
        for (let i = 1; i < defenders.length; i++) {
          const entity = defenders[i];
          const distance = distances[i];
          let j = i - 1;
          while (j >= 0 && distances[j]! > distance!) {
            defenders[j + 1] = defenders[j]!;
            distances[j + 1] = distances[j]!;
            j--;
          }
          defenders[j + 1] = entity!;
          distances[j + 1] = distance!;
        }
        const count = Math.max(2, Math.ceil(defenders.length * 0.6));
        pushAttackMove(cmds, defenders.slice(0, count), defenseCell);
        this.nextDefenseTick = game.tick + (this.difficulty === 'hard' ? 60 : 100);
        return;
      }
    }

    if (game.tick < this.nextAttackTick) return;
    const attackers = this.attackerBuf;
    attackers.length = 0;
    let power = 0;
    for (const e of idle) {
      const u = this.unitAt(e);
      if (!u) continue;
      if (canAttackSurface(u.def) || (this.enemyAir > 0 && canDamageDomain(u.def, 'air'))) {
        attackers.push(e);
        power += unitPower(u.def);
      }
    }
    if (!attackers.length) return;
    if (power < threshold || attackers.length < 3) return;
    const target = this.chooseAttackTarget(game);
    if (target < 0) return;
    pushAttackMove(cmds, attackers, target);
    const base = this.difficulty === 'easy' ? 45 : this.difficulty === 'hard' ? 12 : 24;
    this.nextAttackTick = game.tick + Math.floor(base * 30 * this.rng.range(0.9, 1.1));
  }

  /**
   * Surface fleets need their own objective selection: ships cannot path to a
   * land target and ground armies cannot chase a water target. Naval attacks
   * therefore stage on a reachable water cell, including shore bombardment.
   */
  private planNaval(game: Game, view: BotView, cmds: Command[]): void {
    const ships = this.shipsBuf;
    ships.length = 0;
    for (const e of view.attackShips) {
      if (e !== this.scoutEntity) ships.push(e);
    }
    if (!ships.length) return;

    if (game.tick >= this.nextNavalDefenseTick && this.pressureWaterCell >= 0) {
      const component = game.map.componentOf(DomainId.Water, this.pressureWaterCell);
      const defenders = this.navalDefenderBuf;
      defenders.length = 0;
      if (component >= 0) {
        for (const e of ships) {
          const u = this.unitAt(e);
          if (!u) continue;
          if (game.map.componentOf(DomainId.Water, u.cell) === component) defenders.push(e);
        }
      }
      if (defenders.length) {
        pushAttackMove(
          cmds,
          defenders.slice(),
          this.pressureWaterCell,
        );
        this.nextNavalDefenseTick = game.tick + (this.difficulty === 'hard' ? 60 : 100);
        return;
      }
    }

    if (game.tick < this.nextNavalAttackTick) return;
    const threshold = this.difficulty === 'easy' ? 800 : this.difficulty === 'normal' ? 450 : 300;
    const components = new Map<number, Entity[]>();
    for (const e of ships) {
      const u = this.unitAt(e);
      if (!u) continue;
      const component = game.map.componentOf(DomainId.Water, u.cell);
      if (component < 0) continue;
      const group = components.get(component);
      if (group) group.push(e);
      else components.set(component, [e]);
    }
    let bestShips: Entity[] | null = null;
    let bestTarget = -1;
    let bestPower = -Infinity;
    for (const group of components.values()) {
      let power = 0;
      for (const e of group) {
        const u = this.unitAt(e);
        if (u) power += unitPower(u.def);
      }
      if (power < threshold || power <= bestPower) continue;
      const target = this.chooseNavalTarget(game, group[0]!);
      if (target < 0) continue;
      bestShips = group;
      bestTarget = target;
      bestPower = power;
    }
    if (!bestShips) return;
    pushAttackMove(cmds, bestShips, bestTarget);
    for (const group of components.values()) {
      if (group === bestShips) continue;
      let power = 0;
      for (const e of group) {
        const u = this.unitAt(e);
        if (u) power += unitPower(u.def);
      }
      if (power < threshold) continue;
      const target = this.chooseNavalTarget(game, group[0]!);
      if (target < 0) continue;
      pushAttackMove(cmds, group, target);
    }
    const base = this.difficulty === 'easy' ? 45 : this.difficulty === 'hard' ? 12 : 24;
    this.nextNavalAttackTick = game.tick + Math.floor(base * 30 * this.rng.range(0.9, 1.1));
  }

  private chooseNavalTarget(game: Game, ship: Entity): number {
    const intel = this.intel!;
    const unit = this.unitAt(ship);
    if (!unit) return -1;
    const component = intel.waterComponentOf(unit.cell);
    if (component < 0) return -1;
    const shipQ = game.map.cellQ[unit.cell]!;
    const shipRow = game.map.cellRow[unit.cell]!;
    let best = -1;
    let bestScore = -Infinity;
    for (const info of this.knownEnemyBuildings.values()) {
      let staging = -1;
      if (info.terrain === 'water') {
        if (info.waterComponent !== component) continue;
        staging = info.cell;
      } else {
        staging = this.findWaterStaging(game, info.cell, component, 60);
        if (staging < 0) continue;
      }
      const dq = game.map.cellQ[staging]! - shipQ;
      const dr = game.map.cellRow[staging]! - shipRow;
      const d = (Math.abs(dq) + Math.abs(dr) + Math.abs(-dq - dr)) >> 1;
      const sector = intel.sectorOfCell[staging]!;
      const danger = this.threat[sector]!;
      const score = info.value * 20 - d * 2.4 - danger * 0.04;
      if (score > bestScore) {
        bestScore = score;
        best = staging;
      }
    }
    if (best >= 0) return best;
    const start = this.enemyStartCell(game);
    return start >= 0 ? this.findWaterStaging(game, start, component, 80) : -1;
  }

  private findWaterStaging(
    game: Game,
    center: number,
    component: number,
    radius: number,
  ): number {
    const nearest = this.intel!.nearestWaterCell(center, component);
    if (
      nearest >= 0 &&
      game.map.isWaterPassableStatic(nearest) &&
      game.map.waterBlocked[nearest] === 0
    ) {
      return nearest;
    }
    // A naval structure can temporarily block the nearest seed; fall back to
    // the ring search only in that rare case.
    return game.map.findFreeCellNear(
      center,
      radius,
      (candidate) => this.intel!.waterComponentOf(candidate) !== component,
      'water',
    );
  }

  /**
   * When every sector has been explored but hostiles remain unknown, cycle
   * reachable land sectors instead of parking at the enemy start forever.
   */
  private nextSweepCell(game: Game, domain: DomainId, kind: 'scout' | 'attack'): number {
    const intel = this.intel!;
    const homeGround = intel.groundComponentOf(this.homeCell);
    const start = kind === 'scout' ? this.scoutSweepSector : this.attackSweepSector;
    for (let offset = 0; offset < intel.count; offset++) {
      const sector = (start + offset) % intel.count;
      if (intel.landCells[sector] === 0 && domain !== DomainId.Air) continue;
      if (domain !== DomainId.Air && intel.sectorGroundComponentOf(sector) !== homeGround) {
        continue;
      }
      const cell = intel.centerCell[sector];
      if (cell! < 0) continue;
      if (domain !== DomainId.Air && !game.map.isGroundPassable(cell!)) continue;
      if (kind === 'scout') this.scoutSweepSector = (sector + 1) % intel.count;
      else this.attackSweepSector = (sector + 1) % intel.count;
      return cell!;
    }
    return -1;
  }

  private chooseAttackTarget(game: Game): number {
    let best = -1;
    let bestScore = -Infinity;
    const homeGround = this.intel!.groundComponentOf(this.homeCell);
    const homeQ = game.map.cellQ[this.homeCell];
    const homeRow = game.map.cellRow[this.homeCell];
    for (const info of this.knownEnemyBuildings.values()) {
      // Ground/air attack groups cannot path onto a water structure. Ships
      // handle those in chooseNavalTarget; air can still strike land targets.
      if (info.terrain === 'water') continue;
      if (info.groundComponent !== homeGround) continue;
      const dq = game.map.cellQ[info.cell]! - homeQ!;
      const dr = game.map.cellRow[info.cell]! - homeRow!;
      const d = (Math.abs(dq) + Math.abs(dr) + Math.abs(-dq - dr)) >> 1;
      const danger = this.threat[info.sector];
      const score = info.value * 20 - d * 2.4 - danger! * 0.04;
      if (score > bestScore) {
        bestScore = score;
        best = info.cell;
      }
    }
    if (best >= 0) return best;
    if (game.timeSeconds <= 150) return -1;
    const sweep = this.nextSweepCell(game, DomainId.Ground, 'attack');
    if (sweep >= 0) return sweep;
    const start = this.enemyStartCell(game);
    return start >= 0 && this.intel!.groundComponentOf(start) === homeGround ? start : -1;
  }

  // ── Scouting ────────────────────────────────────────────────────────────

  private planScouting(game: Game, p: PlayerState, view: BotView, cmds: Command[]): void {
    if (game.tick < this.nextScoutTick) return;
    this.nextScoutTick = game.tick + 45;
    let scout = this.scoutEntity;
    let scoutUnit = scout ? this.unitAt(scout) : undefined;
    if (
      !scoutUnit ||
      scoutUnit.entity !== scout ||
      scoutUnit.orders.length > 0 ||
      scoutUnit.transport !== 0
    ) {
      scout = 0;
      for (const e of view.idleScouts) {
        const u = this.unitAt(e);
        if (!u || u.orders.length > 0 || u.transport !== 0) continue;
        scout = e;
        scoutUnit = u;
        break;
      }
    }
    if (!scout || !scoutUnit) return;
    this.scoutEntity = scout;
    const target = this.chooseScoutTarget(game, p, scoutUnit.domain);
    if (target < 0) return;
    if (scoutUnit.cell !== target) cmds.push({ t: 'move', units: [scout], cell: target });
  }

  private chooseScoutTarget(game: Game, p: PlayerState, domain: number): number {
    const intel = this.intel!;
    const homeGround = intel.groundComponentOf(this.homeCell);
    let best = -1;
    let bestScore = -Infinity;
    for (let sector = 0; sector < intel.count; sector++) {
      if (intel.landCells[sector] === 0) continue;
      const cell = intel.centerCell[sector];
      if (cell! < 0 || p.explored[cell!] !== 0) continue;
      if (domain !== DomainId.Air && intel.sectorGroundComponentOf(sector) !== homeGround) continue;
      const d = intel.distanceSq(this.homeCell, cell!);
      const score = intel.landCells[sector]! * 2 - d * 0.04;
      if (score > bestScore) {
        bestScore = score;
        best = cell!;
      }
    }
    if (best >= 0) return best;
    const reachable = (cell: number): boolean =>
      cell >= 0 && (domain === DomainId.Air || intel.groundComponentOf(cell) === homeGround);
    // Once explored, patrol remembered enemy structures.
    for (const info of this.knownEnemyBuildings.values()) {
      if (game.tick - info.lastSeen < 900 && reachable(info.cell)) return info.cell;
    }
    const sweep = this.nextSweepCell(game, domain, 'scout');
    if (sweep >= 0) return sweep;
    const start = this.enemyStartCell(game);
    return reachable(start) ? start : -1;
  }

  private enemyStartCell(game: Game): number {
    let best = -1;
    let bestD = Infinity;
    for (const other of game.players) {
      if (other.defeated || other.team === game.players[this.playerId]!.team) continue;
      const cell = game.startCellForPlayer[other.id];
      if (cell === undefined || cell < 0) continue;
      const d = this.intel!.distanceSq(this.homeCell, cell);
      if (d < bestD || (d === bestD && cell < best)) {
        bestD = d;
        best = cell;
      }
    }
    return best;
  }

  // ── Shared spatial helpers ──────────────────────────────────────────────

  private hasWater(): boolean {
    return this.intel!.hasWater;
  }
}
