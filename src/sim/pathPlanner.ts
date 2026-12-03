import { offsetDistance } from '../core/hex';
import type { Entity } from './ecs';
import type { Order, UnitComp } from './components';
import { DomainId, type BattleMap } from './map';
import { SINGLE_PATH_EXPANSION_LIMIT, type Pathfinder } from './path';
import { BUILD_RANGE } from './types';

const PATH_BUDGET = 8;
// Terrain-aware ALT landmarks cut successful long routes to a few thousand
// expansions. On larger legal maps a capped search is retried alone with the
// pathfinder's map-scaled allowance on the next tick.
const PATH_EXPANSION_BUDGET = SINGLE_PATH_EXPANSION_LIMIT;
const PATH_QUEUE_LIMIT = 4096;
const FAILED_PATH_MAX_AGE = 600;
// Budget-exhausted searches are often reachable once congestion clears; retry
// them sooner than graph-exhausted failures instead of parking them for 10 s.
const FAILED_PATH_BUDGET_AGE = 60;
const PATH_REUSE_TICKS = 120;

interface PathRequest {
  entity: Entity;
  order: Order;
  mode: 'cell' | 'target';
  goals: number[];
  goalIndex: number;
  /** A capped shared-budget search is retried alone with the full allowance. */
  fullSearch: boolean;
  /** Incremented per unit request; a newer request supersedes this one. */
  token: number;
}

export class PathCostCache {
  private readonly seen: Uint32Array;
  private readonly value: Uint8Array;
  /** Start at 1 so an un-begun cache cannot match the zeroed seen array. */
  private stamp = 1;

  constructor(cellCount: number) {
    this.seen = new Uint32Array(cellCount);
    this.value = new Uint8Array(cellCount);
  }

  begin(): void {
    this.stamp++;
    if (this.stamp > 0xffffffff) {
      this.seen.fill(0);
      this.stamp = 1;
    }
  }

  /** Cached value for this stamp, or -1 when absent. */
  lookup(cell: number): number {
    return this.seen[cell] === this.stamp ? this.value[cell]! : -1;
  }

  set(cell: number, value: 0 | 1 | 2): void {
    this.seen[cell] = this.stamp;
    this.value[cell] = value;
  }
}

interface PathPlannerCallbacks {
  tick: () => number;
  getUnit: (e: Entity) => UnitComp | undefined;
  isAlive: (e: Entity) => boolean;
  goalsFor: (e: Entity, u: UnitComp, order: Order) => number[];
  onFailed: (u: UnitComp, order: Order) => void;
  cellValue: (cell: number, domain: DomainId, e: Entity, u: UnitComp) => 0 | 1 | 2;
  /** Reject cached path cells that are no longer valid for the unit. */
  pathAllowed?: (cell: number, domain: DomainId, e: Entity, u: UnitComp) => boolean;
}

/** Queued route requests plus reusable/failed route caches. */
export class PathPlanner {
  private readonly queue: PathRequest[] = [];
  private queueHead = 0;
  private readonly costs: PathCostCache;
  private readonly failedPaths = new Map<
    number,
    { expiresTick: number; bodyKey: number; capped: boolean }
  >();
  private readonly reusablePaths = new Map<
    number,
    { path: number[]; expiresTick: number; blockedVersion: number }
  >();

  constructor(
    private readonly map: BattleMap,
    private readonly pathfinder: Pathfinder,
    private readonly callbacks: PathPlannerCallbacks,
  ) {
    this.costs = new PathCostCache(map.cellCount);
  }

  request(e: Entity, u: UnitComp, order: Order): void {
    if (u.awaitingPath) return;
    if (this.queue.length - this.queueHead >= PATH_QUEUE_LIMIT) return;
    const mode: 'cell' | 'target' =
      order.kind === 'move' ||
      order.kind === 'attackMove' ||
      order.kind === 'patrol' ||
      order.kind === 'load' ||
      order.kind === 'unload'
        ? 'cell'
        : 'target';
    u.awaitingPath = true;
    u.pathRequest = (u.pathRequest + 1) >>> 0;
    this.queue.push({
      entity: e,
      order,
      mode,
      goals: mode === 'cell' ? [0] : [],
      goalIndex: 0,
      fullSearch: false,
      token: u.pathRequest,
    });
  }

  invalidateFailed(): void {
    if (this.failedPaths.size) this.failedPaths.clear();
  }

  private bodyKey(u: UnitComp): number {
    let key = u.cells.length;
    for (const cell of u.cells) key = (Math.imul(key, 131) + cell) >>> 0;
    return key;
  }

  process(): void {
    let budget = PATH_BUDGET;
    let expansionBudget = PATH_EXPANSION_BUDGET;
    while (budget > 0 && expansionBudget > 0 && this.queueHead < this.queue.length) {
      const req = this.queue[this.queueHead]!;
      budget--;
      const u = this.callbacks.getUnit(req.entity);
      if (!u || !this.callbacks.isAlive(req.entity)) {
        this.queueHead++;
        continue;
      }
      if (u.pathRequest !== req.token || !u.awaitingPath) {
        this.queueHead++;
        continue;
      }
      if (u.orders[0] !== req.order) {
        this.queueHead++;
        continue;
      }
      const domain = u.domain;
      if (req.mode === 'cell') {
        req.goals[0] = req.order.cell;
      } else if (req.goals.length === 0) {
        const resolved = this.callbacks.goalsFor(req.entity, u, req.order);
        if (!resolved.length) {
          this.queueHead++;
          u.awaitingPath = false;
          this.callbacks.onFailed(u, req.order);
          continue;
        }
        req.goals = resolved.slice();
      }
      this.costs.begin();
      const goals = req.goals;
      const bodyKey = this.bodyKey(u);
      let extraCost: ((cell: number) => number) | undefined;
      const startComponent = this.map.componentOf(domain, u.cell);
      let path: number[] | null = null;
      let requeueAt = -1;
      for (let gi = req.goalIndex; gi < goals.length; gi++) {
        if (expansionBudget <= 0) {
          requeueAt = gi;
          break;
        }
        const goal = goals[gi]!;
        if (!this.map.inBounds(this.map.colOf(goal), this.map.rowOf(goal))) continue;
        if (this.map.componentOf(domain, goal) !== startComponent) continue;
        if (goal === u.cell) {
          path = [];
          break;
        }
        const failKey = domain * 0x2000000000 + u.cell * 0x20000 + goal;
        const reused = this.reusablePaths.get(failKey);
        if (reused) {
          const allowed =
            u.cells.length <= 2 ||
            reused.path.every(
              (cell) =>
                this.callbacks.pathAllowed?.(cell, domain, req.entity, u) ?? true,
            );
          if (
            allowed &&
            reused.expiresTick > this.callbacks.tick() &&
            (reused.blockedVersion === this.map.blockedVersion ||
              this.pathStillPassable(reused.path, domain))
          ) {
            reused.blockedVersion = this.map.blockedVersion;
            path = reused.path;
            break;
          }
          this.reusablePaths.delete(failKey);
        }
        const cached = this.failedPaths.get(failKey);
        if (cached) {
          if (
            cached.expiresTick > this.callbacks.tick() &&
            cached.bodyKey === bodyKey &&
            !(cached.capped && u.pathFailures >= 2)
          ) {
            continue;
          }
          this.failedPaths.delete(failKey);
        }
        if (!extraCost) extraCost = (cell) => this.cellCost(cell, domain, req.entity, u);
        const singleLimit = this.pathfinder.expansionLimit;
        const limit = req.fullSearch
          ? singleLimit
          : Math.min(singleLimit, Math.max(1, expansionBudget));
        path = this.pathfinder.find(
          u.cell,
          goal,
          domain,
          extraCost,
          limit,
          u.cells.length > 2
            ? (cell) => this.callbacks.pathAllowed?.(cell, domain, req.entity, u) === false
            : undefined,
        );
        expansionBudget -= this.pathfinder.lastExpansions + 1;
        if (path) {
          if (domain !== DomainId.Air) {
            this.reusablePaths.set(failKey, {
              path,
              expiresTick: this.callbacks.tick() + PATH_REUSE_TICKS,
              blockedVersion: this.map.blockedVersion,
            });
            if (this.reusablePaths.size > 4096) this.reusablePaths.clear();
          }
          break;
        }
        // A cap-limited search is not proof of unreachability: if the tick
        // budget was the limiter, retry the same goal with a full budget next
        // tick. Only a full single-search limit is cached as a failure.
        const capped = this.pathfinder.budgetExhausted;
        const tickLimited = capped && limit < this.pathfinder.expansionLimit;
        if (tickLimited) {
          req.fullSearch = true;
          requeueAt = gi;
          break;
        }
        this.failedPaths.set(failKey, {
          expiresTick:
            this.callbacks.tick() +
            (capped ? FAILED_PATH_BUDGET_AGE : FAILED_PATH_MAX_AGE),
          bodyKey,
          capped,
        });
        if (this.failedPaths.size > 8192) this.failedPaths.clear();
        if (capped || expansionBudget <= 0) {
          if (gi + 1 < goals.length) requeueAt = gi + 1;
          break;
        }
      }
      if (requeueAt >= 0) {
        req.goalIndex = requeueAt;
        u.awaitingPath = true;
        break;
      }
      this.queueHead++;
      if (!path) {
        u.awaitingPath = false;
        this.callbacks.onFailed(u, req.order);
        continue;
      }
      if (u.pathRequest !== req.token || u.toCell >= 0 || !u.awaitingPath) {
        // The request was superseded, or the unit is already committed to a
        // movement segment. Dropping it is safe: the order re-requests after
        // the segment completes.
        if (u.pathRequest === req.token) u.awaitingPath = false;
        continue;
      }
      u.awaitingPath = false;
      u.path = path;
      u.pathIndex = 0;
      u.pathFailures = 0;
    }
    const queued = this.queue.length;
    if (this.queueHead === queued) {
      this.queue.length = 0;
      this.queueHead = 0;
    } else if (this.queueHead >= 64) {
      this.queue.splice(0, this.queueHead);
      this.queueHead = 0;
    }
  }

  private cellCost(cell: number, domain: DomainId, e: Entity, u: UnitComp): number {
    let value = this.costs.lookup(cell);
    if (value < 0) {
      value = this.callbacks.cellValue(cell, domain, e, u);
      this.costs.set(cell, value as 0 | 1 | 2);
    }
    return value === 1 ? 30 : value === 2 ? 4 : 0;
  }

  private pathStillPassable(path: readonly number[], domain: DomainId): boolean {
    if (domain === DomainId.Air) return true;
    const map = this.map;
    for (const cell of path) {
      if (domain === DomainId.Ground) {
        if (!map.isGroundPassable(cell)) return false;
      } else if (!map.isWaterPassable(cell)) {
        return false;
      }
    }
    return true;
  }
}

interface ApproachOptions {
  radius?: number;
  accept?: (cell: number) => boolean;
}

/**
 * Reused scratch for the cells adjacent to an attack/build target. Candidates
 * are distance-sorted and capped to the nearest 32 valid cells.
 */
export class ApproachSearch {
  private readonly candidates: number[] = [];
  private seen: Uint32Array;
  private distances: Uint16Array;
  private stamp = 0;

  constructor(
    private readonly map: BattleMap,
    private readonly cellFree: (cell: number, domain: DomainId, self: Entity) => boolean,
  ) {
    this.seen = new Uint32Array(map.cellCount);
    this.distances = new Uint16Array(map.cellCount);
  }

  private nextStamp(): number {
    this.stamp++;
    if (this.stamp > 0xffffffff) {
      this.seen.fill(0);
      this.stamp = 1;
    }
    return this.stamp;
  }

  collect(
    self: Entity,
    u: UnitComp,
    order: Order,
    target: { cells?: readonly number[]; cell?: number } | null,
    options: ApproachOptions = {},
  ): number[] {
    if (!target) return [];
    const map = this.map;
    const radius = options.radius ?? (order.kind === 'attack' ? 8 : BUILD_RANGE);
    const stamp = this.nextStamp();
    const candidates = this.candidates;
    candidates.length = 0;
    // Filter by the requester's static path component before ranking by
    // distance. Otherwise an unreachable-but-close pocket can fill every
    // candidate slot and retire an order that has a reachable approach.
    const component = map.componentOf(u.domain, u.cell);
    const addCandidate = (cell: number): void => {
      if (this.seen[cell] === stamp) return;
      if (map.componentOf(u.domain, cell) !== component) return;
      if (!this.cellFree(cell, u.domain, self)) return;
      if (options.accept && !options.accept(cell)) return;
      this.seen[cell] = stamp;
      candidates.push(cell);
    };
    if (target.cells && target.cells.length > 1) {
      // A footprint is contiguous. Scan its expanded offset bounding box once
      // and filter by true hex distance instead of walking one full disk per
      // footprint cell, which repeated thousands of overlapping probes for
      // 7-cell factories.
      let minRow = Infinity;
      let maxRow = -Infinity;
      let minCol = Infinity;
      let maxCol = -Infinity;
      for (const cell of target.cells) {
        const row = map.cellRow[cell];
        const col = map.cellCol[cell];
        if (row! < minRow) minRow = row!;
        if (row! > maxRow) maxRow = row!;
        if (col! < minCol) minCol = col!;
        if (col! > maxCol) maxCol = col!;
      }
      const rowStart = Math.max(0, minRow - radius);
      const rowEnd = Math.min(map.height - 1, maxRow + radius);
      // Odd-r offset columns drift half a column per row, so a hex disk's
      // column extent is wider than its axial radius.
      const colPad = radius + ((radius + 1) >> 1);
      const colStart = Math.max(0, minCol - colPad);
      const colEnd = Math.min(map.width - 1, maxCol + colPad);
      for (let row = rowStart; row <= rowEnd; row++) {
        for (let col = colStart; col <= colEnd; col++) {
          let covered = false;
          for (const targetCell of target.cells) {
            if (
              offsetDistance(col, row, map.cellCol[targetCell]!, map.cellRow[targetCell]!) <=
              radius
            ) {
              covered = true;
              break;
            }
          }
          if (covered) addCandidate(row * map.width + col);
        }
      }
    } else if (target.cells) {
      for (const cell of target.cells) map.forEachInRangeCells(cell, radius, addCandidate);
    } else if (target.cell !== undefined) {
      map.forEachInRangeCells(target.cell, radius, addCandidate);
    }
    const uc = map.colOf(u.cell);
    const ur = map.rowOf(u.cell);
    for (const cell of candidates) {
      this.distances[cell] = offsetDistance(map.colOf(cell), map.rowOf(cell), uc, ur);
    }
    candidates.sort((a, b) => this.distances[a]! - this.distances[b]! || a - b);
    if (candidates.length > 32) candidates.length = 32;
    return candidates;
  }
}
