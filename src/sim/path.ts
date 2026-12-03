import { MinHeap } from '../core/heap';
import {
  axialDistance,
  axialToOffsetCol,
  offsetDistance,
  offsetToAxialQ,
} from '../core/hex';
import { BattleMap, DomainId } from './map';
import { takeLandmarks } from './landmarkCache';

/** Normal-map single-search cap; larger legal maps scale this at runtime. */
export const SINGLE_PATH_EXPANSION_LIMIT = 49152;

/**
 * Grid A* on the hex map.
 *
 * Maps hold up to ~124k cells; full-grid A* remains cheaper than maintaining a
 * hierarchical portal graph at this scale. Search state arrays are allocated
 * once and invalidated with a monotonic stamp, so a query does no clearing.
 * Callers queue queries across ticks to bound frame cost; see Game.
 */
export class Pathfinder {
  private map: BattleMap;
  /** True when the most recent find() stopped at the expansion budget. */
  budgetExhausted = false;
  /** Expansions performed by the most recent find()/findManyFromGoals(). */
  lastExpansions = 0;
  private stamp = 0;
  private visited: Int32Array;
  private groupStartMark: Uint32Array;
  private g: Float32Array;
  private came: Int32Array;
  private open: MinHeap;
  private landmarkClosed = new Uint32Array(0);
  private landmarkStamp = 0;
  private readonly landmarkHeap: MinHeap;
  private readonly groundLandmarks: Float32Array[];
  /** Landmark arrays selected for the current query (goal-reachable only). */
  private readonly queryLandmarks: Float32Array[] = [];
  private readonly queryGoalDistances: Float32Array;
  readonly maxExpansions: number;
  readonly expansionLimit: number;
  /**
   * bounded-suboptimal A* weight for searches with dynamic occupancy costs.
   * Static queries stay exact for map tests and flow-field cost checks; live
   * RTS routes trade up to 30% path cost for far fewer expansions in crowded
   * bases. Measured 18% lower whole-simulation wall time than 1.2×.
   */
  dynamicHeuristicWeight = 1.3;

  constructor(map: BattleMap) {
    this.map = map;
    const n = map.cellCount;
    this.visited = new Int32Array(n);
    this.groupStartMark = new Uint32Array(n);
    this.g = new Float32Array(n);
    this.came = new Int32Array(n);
    this.expansionLimit = Math.max(SINGLE_PATH_EXPANSION_LIMIT, n + 1);
    this.open = new MinHeap(Math.min(n, this.expansionLimit));
    this.landmarkHeap = new MinHeap(n);
    this.maxExpansions = n + 16;
    this.queryGoalDistances = new Float32Array(8);
    // Ground routes cross the whole theater and benefit most. Water regions
    // are small lakes/lanes on these maps (largest component < 3k cells) and
    // their hex distance is already a tight bound, so water uses the cheap
    // distance heuristic instead of paying additional Dijkstra builds.
    // A preview worker may have already built the six ALT fields for this
    // exact map. Consume them instead of repeating startup Dijkstra work.
    const cachedLandmarks = takeLandmarks(map);
    this.groundLandmarks =
      cachedLandmarks ??
      selectLandmarks(map, 6).map((cell) => this.landmarkDistances(cell));
  }

  /** Transferable copies of the ALT fields for map-preview precomputation. */
  snapshotLandmarks(): Float32Array[] {
    return this.groundLandmarks.map((field) => field.slice());
  }

  /** Advance search stamps, resetting marker arrays at the Int32 boundary. */
  private nextStamp(): number {
    this.stamp++;
    if (this.stamp >= 0x7fffffff) {
      this.visited.fill(0);
      this.groupStartMark.fill(0);
      this.stamp = 1;
    }
    return this.stamp;
  }

  /**
   * Shortest distances on the static passability graph for one domain. Using
   * the real terrain (including bridge detours) instead of a free-space lower
   * bound makes the ALT heuristic far tighter. Static searches use the
   * one-sided directed delta for admissibility; dynamic searches already run
   * with a weighted-suboptimal heuristic and use the tighter absolute delta.
   * Previous free-space landmarks underestimated sea detours badly and
   * expanded 10-20k nodes on long routes.
   */
  private landmarkDistances(start: number): Float32Array {
    const map = this.map;
    const n = map.cellCount;
    const dist = new Float32Array(n).fill(Infinity);
    if (this.landmarkClosed.length !== n) this.landmarkClosed = new Uint32Array(n);
    const closed = this.landmarkClosed;
    const stamp = ++this.landmarkStamp;
    const open = this.landmarkHeap;
    open.clear();
    const neighborCount = map.neighborCount;
    const neighborCells = map.neighborCells;
    const stepMasks = map.groundStepMask;
    const costs = map.groundCostTable;
    if (!map.isGroundPassableStatic(start)) return dist;
    dist[start] = 0;
    open.push(start, 0);
    while (open.size > 0) {
      const cur = open.pop();
      if (cur < 0 || closed[cur] === stamp) continue;
      closed[cur] = stamp;
      const count = neighborCount[cur]!;
      const base = cur * 6;
      const mask = stepMasks[cur]!;
      for (let i = 0; i < count; i++) {
        if (((mask >> i) & 1) === 0) continue;
        const next = neighborCells[base + i]!;
        if (closed[next] === stamp) continue;
        const tentative = dist[cur]! + costs[next]!;
        if (tentative < dist[next]!) {
          dist[next] = tentative;
          open.push(next, tentative);
        }
      }
    }
    return dist;
  }

  /**
   * Air has no pathing obstacles: a straight hex line is already one shortest
   * route. Generating it directly avoids an A* search for every aircraft and
   * keeps the exact same unit edge cost.
   */
  private airLine(start: number, goal: number): number[] | null {
    const map = this.map;
    const startRow = map.cellRow[start]!;
    const goalRow = map.cellRow[goal]!;
    const aq = offsetToAxialQ(map.cellCol[start]!, startRow);
    const bq = offsetToAxialQ(map.cellCol[goal]!, goalRow);
    const a = { q: aq, r: startRow };
    const b = { q: bq, r: goalRow };
    const distance = axialDistance(a.q, a.r, b.q, b.r);
    if (distance <= 0) return [];
    const path: number[] = [];
    let prevQ = a.q;
    let prevR = a.r;
    for (let i = 1; i <= distance; i++) {
      const t = i / distance;
      const qf = a.q + (b.q - a.q) * t;
      const rf = a.r + (b.r - a.r) * t;
      const sf = -qf - rf;
      let q = Math.round(qf);
      let r = Math.round(rf);
      const s = Math.round(sf);
      const dq = Math.abs(q - qf);
      const dr = Math.abs(r - rf);
      const ds = Math.abs(s - sf);
      if (dq > dr && dq > ds) q = -r - s;
      else if (dr > ds) r = -q - s;
      if (axialDistance(prevQ, prevR, q, r) !== 1) return null;
      const col = axialToOffsetCol(q, r);
      if (!map.inBounds(col, r)) return null;
      path.push(r * map.width + col);
      prevQ = q;
      prevR = r;
    }
    return path;
  }

  /**
   * One multi-source Dijkstra field for a group. Every returned path follows an
   * optimal route to the nearest goal, so N unit orders cost one search instead
   * of N independent A* searches. Dynamic occupancy/congestion enters through
   * the same edge-cost callback as A*.
   */
  findManyFromGoals(
    starts: readonly number[],
    goals: readonly number[],
    domain: DomainId,
    extraCost?: (cell: number) => number,
    expansionLimit = this.maxExpansions,
  ): Array<number[] | null> {
    this.budgetExhausted = false;
    this.lastExpansions = 0;
    if (!starts.length) return [];
    const limit = Math.max(1, Math.min(this.maxExpansions, expansionLimit));
    const map = this.map;
    const passable = (cell: number): boolean =>
      domain === DomainId.Ground
        ? map.isGroundPassable(cell)
        : domain === DomainId.Water
          ? map.isWaterPassable(cell)
          : domain === DomainId.Air;
    const stamp = this.nextStamp();
    const visited = this.visited;
    const g = this.g;
    const came = this.came;
    const open = this.open;
    open.clear();
    for (const goal of goals) {
      if (!Number.isInteger(goal) || goal < 0 || goal >= g.length || !passable(goal)) continue;
      visited[goal] = stamp;
      g[goal] = 0;
      came[goal] = -1;
      open.push(goal, 0);
    }
    if (open.size === 0) return starts.map(() => null);

    const startMark = this.groupStartMark;
    let remaining = 0;
    let invalidStart = false;
    for (const start of starts) {
      if (!Number.isInteger(start) || start < 0 || start >= g.length) {
        invalidStart = true;
        continue;
      }
      if (domain !== DomainId.Air) {
        const component = map.componentOf(domain, start);
        let reachable = false;
        for (const goal of goals) {
          if (
            Number.isInteger(goal) &&
            goal >= 0 &&
            goal < g.length &&
            passable(goal) &&
            map.componentOf(domain, goal) === component
          ) {
            reachable = true;
            break;
          }
        }
        if (!reachable) {
          invalidStart = true;
          continue;
        }
      }
      if (startMark[start] === stamp) continue;
      startMark[start] = stamp;
      remaining++;
    }
    const countedStartGoals = new Set<number>();
    for (const goal of goals) {
      if (startMark[goal] !== stamp || countedStartGoals.has(goal)) continue;
      countedStartGoals.add(goal);
      startMark[goal] = 0;
      remaining--;
    }
    if (remaining === 0) {
      if (!invalidStart) return starts.map(() => []);
      // Only starts that are also goals are reachable in this case.
      return starts.map((start) => {
        if (!Number.isInteger(start) || start < 0 || start >= g.length) return null;
        return goals.includes(start) ? [] : null;
      });
    }
    const blocked =
      domain === DomainId.Ground
        ? map.groundBlocked
        : domain === DomainId.Water
          ? map.waterBlocked
          : null;
    const costs =
      domain === DomainId.Ground
        ? map.groundCostTable
        : domain === DomainId.Water
          ? map.waterCostTable
          : null;
    const stepMasks =
      domain === DomainId.Ground
        ? map.groundStepMask
        : domain === DomainId.Water
          ? map.waterStepMask
          : null;
    const neighborCount = map.neighborCount;
    const neighborCells = map.neighborCells;
    let expansions = 0;
    let exhausted = false;
    while (open.size > 0) {
      if (expansions++ >= limit) {
        exhausted = true;
        break;
      }
      const cur = open.pop();
      if (cur < 0 || visited[cur] === -stamp) continue;
      visited[cur] = -stamp;
      if (startMark[cur] === stamp) {
        startMark[cur] = 0;
        remaining--;
        if (remaining === 0) break;
      }
      const count = neighborCount[cur]!;
      const base = cur * 6;
      const currentG = g[cur]!;
      const stepMask = stepMasks ? stepMasks[cur]! : 0xff;
      for (let i = 0; i < count; i++) {
        if (((stepMask >> i) & 1) === 0) continue;
        const next = neighborCells[base + i]!;
        if (visited[next] === -stamp) continue;
        if (blocked && blocked[next]) continue;
        const stepCost = costs ? costs[next]! : 1;
        const extra = extraCost ? extraCost(next) : 0;
        const baseCost = currentG + stepCost;
        if (visited[next] === stamp && baseCost >= g[next]!) continue;
        const tentative = baseCost + extra;
        if (visited[next] !== stamp || tentative < g[next]!) {
          visited[next] = stamp;
          g[next] = tentative;
          came[next] = cur;
          open.push(next, tentative);
        }
      }
    }

    this.lastExpansions = expansions;
    this.budgetExhausted = exhausted;
    const paths: Array<number[] | null> = [];
    for (const start of starts) {
      if (
        !Number.isInteger(start) ||
        start < 0 ||
        start >= g.length ||
        (visited[start] !== stamp && visited[start] !== -stamp)
      ) {
        paths.push(null);
        continue;
      }
      if (g[start]! <= 1e-6) {
        paths.push([]);
        continue;
      }
      const path: number[] = [];
      let cur = start;
      let guard = 0;
      while (came[cur]! >= 0 && guard++ < this.maxExpansions) {
        cur = came[cur]!;
        path.push(cur);
      }
      if (came[cur]! >= 0) {
        paths.push(null);
        continue;
      }
      paths.push(path);
    }
    return paths;
  }

  /**
   * Returns a cell path excluding the start, including the goal.
   * Null means unreachable or the search budget was exhausted.
   * `excluded` is a hard cell mask used for unit-body cells; `extraCost`
   * remains a soft congestion cost.
   */
  find(
    start: number,
    goal: number,
    domain: DomainId,
    extraCost?: (cell: number) => number,
    expansionLimit?: number,
    excluded?: (cell: number) => boolean,
  ): number[] | null {
    this.budgetExhausted = false;
    this.lastExpansions = 0;
    const limit = expansionLimit ?? this.expansionLimit;
    const map = this.map;
    if (
      !Number.isInteger(start) ||
      !Number.isInteger(goal) ||
      start < 0 ||
      start >= map.cellCount ||
      goal < 0 ||
      goal >= map.cellCount
    ) {
      return null;
    }
    if (domain === DomainId.Ground) {
      if (!map.isGroundPassable(goal)) return null;
    } else if (domain === DomainId.Water) {
      if (!map.isWaterPassable(goal)) return null;
    } else if (domain !== DomainId.Air) {
      return null;
    }
    if (
      domain !== DomainId.Air &&
      map.componentOf(domain, start) !== map.componentOf(domain, goal)
    ) {
      return null;
    }
    if (excluded?.(goal)) return null;
    if (start === goal) return [];
    if (domain === DomainId.Air) {
      const line = this.airLine(start, goal);
      if (line) {
        let clear = true;
        for (const cell of line) {
          if ((extraCost && extraCost(cell) > 0) || excluded?.(cell)) {
            clear = false;
            break;
          }
        }
        if (clear) return line;
      }
    }
    // An adjacent destination has exactly one possible route. Avoid setting up
    // the full A* frontier for it.
    if (
      (domain === DomainId.Ground || domain === DomainId.Water) &&
      offsetDistance(
        map.colOf(start),
        map.rowOf(start),
        map.colOf(goal),
        map.rowOf(goal),
      ) === 1 &&
      (domain === DomainId.Ground
        ? map.groundStepAllowed(start, goal)
        : map.waterStepAllowed(start, goal))
    ) {
      return [goal];
    }
    const stamp = this.nextStamp();
    const visited = this.visited;
    const g = this.g;
    const came = this.came;
    const open = this.open;
    open.clear();

    const goalRow = map.cellRow[goal];
    const goalQ = map.cellQ[goal];
    const landmarks = domain === DomainId.Ground ? this.groundLandmarks : null;
    // A landmark in another static component cannot bound this query. Filter
    // by the goal distance once instead of testing every cell in the heuristic.
    const queryLandmarks = this.queryLandmarks;
    const queryGoalDistances = this.queryGoalDistances;
    let landmarkCount = 0;
    if (landmarks) {
      for (let i = 0; i < landmarks.length; i++) {
        const distances = landmarks[i]!;
        const goalDistance = distances[goal]!;
        if (!Number.isFinite(goalDistance)) continue;
        queryLandmarks[landmarkCount] = distances;
        queryGoalDistances[landmarkCount] = goalDistance;
        landmarkCount++;
      }
    }
    const heuristic =
      landmarkCount > 0
        ? (cell: number): number => {
            let h = 0;
            for (let i = 0; i < landmarkCount; i++) {
              // Static searches need an admissible lower bound. Directed
              // entered-cell costs give d(goal) - d(cell), not the absolute
              // delta. Dynamic searches are already weighted-suboptimal and
              // retain the tighter symmetric delta for fewer expansions.
              const delta = extraCost
                ? Math.abs(queryGoalDistances[i]! - queryLandmarks[i]![cell]!)
                : queryGoalDistances[i]! - queryLandmarks[i]![cell]!;
              if (delta > h) h = delta;
            }
            return h;
          }
        : (cell: number): number => {
            // Air/water edges cost one; the ground table's cheapest entered
            // cell is a bridge at 0.7, so raw hex distance would overestimate
            // on the rare component with no landmark bound.
            const dq = map.cellQ[cell]! - goalQ!;
            const dr = map.cellRow[cell]! - goalRow!;
            const distance = (Math.abs(dq) + Math.abs(dr) + Math.abs(-dq - dr)) * 0.5;
            return distance * (domain === DomainId.Ground ? 0.7 : 1);
          };

    visited[start] = stamp;
    g[start] = 0;
    came[start] = -1;
    const heuristicWeight = extraCost ? this.dynamicHeuristicWeight : 1;
    open.push(start, heuristic(start) * heuristicWeight);
    const blocked =
      domain === DomainId.Ground
        ? map.groundBlocked
        : domain === DomainId.Water
          ? map.waterBlocked
          : null;
    const costs =
      domain === DomainId.Ground
        ? map.groundCostTable
        : domain === DomainId.Water
          ? map.waterCostTable
          : null;
    const stepMasks =
      domain === DomainId.Ground
        ? map.groundStepMask
        : domain === DomainId.Water
          ? map.waterStepMask
          : null;
    const neighborCount = map.neighborCount;
    const neighborCells = map.neighborCells;

    let expansions = 0;
    let found = false;

    while (open.size > 0) {
      const cur = open.pop();
      if (cur < 0 || visited[cur] === -stamp) continue;
      visited[cur] = -stamp;
      if (cur === goal) {
        found = true;
        break;
      }
      if (++expansions > limit) {
        this.budgetExhausted = true;
        this.lastExpansions = expansions;
        break;
      }
      const count = neighborCount[cur]!;
      const base = cur * 6;
      const currentG = g[cur]!;
      const stepMask = stepMasks ? stepMasks[cur]! : 0xff;
      for (let i = 0; i < count; i++) {
        if (((stepMask >> i) & 1) === 0) continue;
        const next = neighborCells[base + i]!;
        if (visited[next] === -stamp) continue;
        if (blocked && blocked[next]) continue;
        if (excluded?.(next)) continue;
        const stepCost = costs ? costs[next]! : 1;
        const baseCost = currentG + stepCost;
        // Extra costs are non-negative. If the base cost alone cannot improve
        // a seen node, the dynamic-cost callback cannot change that.
        if (visited[next] === stamp && baseCost >= g[next]!) continue;
        const extra = extraCost ? extraCost(next) : 0;
        const tentative = baseCost + extra;
        if (visited[next] !== stamp || tentative < g[next]!) {
          visited[next] = stamp;
          g[next] = tentative;
          came[next] = cur;
          open.push(next, tentative + heuristic(next) * heuristicWeight);
        }
      }
    }

    this.lastExpansions = expansions;
    if (!found) return null;
    const path: number[] = [];
    let cur = goal;
    let guard = 0;
    while (cur !== start && cur !== -1 && guard++ < this.maxExpansions) {
      path.push(cur);
      cur = came[cur]!;
    }
    if (cur !== start) return null;
    path.reverse();
    return path;
  }


}

/**
 * Pick widely separated passable cells for ALT landmarks. Ground landmarks
 * also include both ends of the bridge network because sea crossings are the
 * routes whose free-space distance most severely underestimates the detour.
 */
function selectLandmarks(map: BattleMap, count: number): number[] {
  const passable: number[] = [];
  const n = map.cellCount;
  for (let cell = 0; cell < n; cell++) {
    if (map.isGroundPassableStatic(cell)) passable.push(cell);
  }
  if (!passable.length) return [];
  const w = map.width;
  const h = map.height;
  // Corners + edge midpoints are the classic ALT layout: they sit outside
  // most routes, so landmark distance differences stay close to the true
  // distance. Quantile sampling along row-major cells put many landmarks on
  // the same side of the sea and expanded 10-40k nodes.
  const targets = [
    0,
    w - 1,
    (h - 1) * w,
    h * w - 1,
    w >> 1,
    (h - 1) * w + (w >> 1),
    (h >> 1) * w,
    (h >> 1) * w + (w - 1),
  ];
  const picks: number[] = [];
  for (const target of targets) {
    let best = -1;
    let bestDistance = Infinity;
    const tx = map.cellX[target]!;
    const tz = map.cellZ[target]!;
    for (const cell of passable) {
      const dx = map.cellX[cell]! - tx;
      const dz = map.cellZ[cell]! - tz;
      const distance = dx * dx + dz * dz;
      if (distance < bestDistance) {
        bestDistance = distance;
        best = cell;
      }
    }
    if (best >= 0) picks.push(best);
  }
  const unique = [...new Set(picks)];
  // Small or one-sided domains may collapse several targets to one cell.
  // Fill up to `count` with evenly spaced passable cells.
  for (let i = 0; unique.length < count && i < count * 2; i++) {
    const cell = passable[Math.floor(((i + 0.5) / (count * 2)) * passable.length)]!;
    if (!unique.includes(cell)) unique.push(cell);
  }
  return unique.slice(0, count);
}

/**
 * Formation slots on passable, unoccupied cells, nearest first, center-out.
 * One unit per slot keeps a group from stacking on a single hex.
 */
export function formationSlots(
  map: BattleMap,
  center: number,
  count: number,
  domain: DomainId,
  isFree: (cell: number) => boolean,
): number[] {
  if (count <= 0) return [];
  const slots: number[] = [];
  const maxRadius = Math.max(2, Math.ceil(Math.sqrt(count) * 1.4) + 2);
  const add = (cell: number): void => {
    if (slots.length >= count) return;
    if (domain === DomainId.Ground) {
      if (!map.isGroundPassable(cell)) return;
    } else if (domain === DomainId.Water) {
      if (!map.isWaterPassable(cell)) return;
    }
    if (!isFree(cell)) return;
    slots.push(cell);
  };
  for (let radius = 0; radius <= maxRadius && slots.length < count; radius++) {
    map.forEachInRingCells(center, radius, add);
  }
  return slots;
}
