/**
 * Per-system simulation profiler.
 *
 * Wraps the top-level Game systems (and bot think / pathfinder searches) to
 * report total, per-tick and worst-case cost for one 24-bot match. Usage:
 *
 *   npm run bench:profile            # 12,000 ticks
 *   npm run bench:profile -- 2000    # custom tick count
 *
 * The numbers exclude the first 200 ticks (JIT/map warmup) and are indicative:
 * compare repeated runs on an idle machine, or use `bench:sim` for throughput.
 */
import { performance } from 'node:perf_hooks';
import { Game } from '../src/sim/game';
import { BotBrain } from '../src/sim/ai';
import { Pathfinder } from '../src/sim/path';
import { parseBenchmarkCounts } from './benchmark-args';

const slowPaths: string[] = [];
const pathProto = Pathfinder.prototype as unknown as Record<string, (...args: unknown[]) => unknown>;
for (const key of ['find', 'findManyFromGoals'] as const) {
  const original = pathProto[key];
  pathProto[key] = function (this: Pathfinder, ...args: unknown[]): unknown {
    const start = performance.now();
    const result = original!.apply(this, args);
    const dt = performance.now() - start;
    if (dt > 4) {
      slowPaths.push(
        `${key} ${dt.toFixed(1)}ms expansions=${this.lastExpansions} exhausted=${this.budgetExhausted} args=${JSON.stringify(args.slice(0, 3))} pathLen=${Array.isArray(result) ? (Array.isArray(result[0]) ? 'many' : result.length) : 'null'}`,
      );
    }
    return result;
  };
}

const names = [
  'updateEconomy',
  'updateVisibility',
  'processPathQueue',
  'updateUnits',
  'prepareAssists',
  'applyWork',
  'updateBuildings',
  'updateProjectiles',
  'updateShields',
  'cleanupDead',
  'checkDefeat',
  'checksum',
  'pruneUnstartedSites',
] as const;

const totals = new Map<string, number>();
const maxes = new Map<string, number>();
const counts = new Map<string, number>();
const proto = Game.prototype as unknown as Record<string, (...args: unknown[]) => unknown>;
const brainProto = BotBrain.prototype as unknown as Record<string, (...args: unknown[]) => unknown>;

function wrap(obj: Record<string, (...args: unknown[]) => unknown>, key: string, label: string): void {
  const original = obj[key];
  if (!original) return;
  obj[key] = function (this: unknown, ...args: unknown[]): unknown {
    const start = performance.now();
    try {
      return original.apply(this, args);
    } finally {
      const dt = performance.now() - start;
      totals.set(label, (totals.get(label) ?? 0) + dt);
      maxes.set(label, Math.max(maxes.get(label) ?? 0, dt));
      counts.set(label, (counts.get(label) ?? 0) + 1);
    }
  };
}
for (const name of names) wrap(proto, name, name);
wrap(brainProto, 'think', 'ai.think');

const ticks = parseBenchmarkCounts(process.argv.slice(2), {
  ticks: 12_000,
  trials: 1,
}).ticks;
const warmup = 200;
if (ticks <= warmup) {
  throw new Error(`bench:profile requires --ticks greater than the ${warmup}-tick warmup`);
}
const players = Array.from({ length: 24 }, (_, id) => ({
  id,
  name: `B${id}`,
  team: id % 2,
  isBot: true,
  difficulty: 'normal' as const,
}));
const constructStart = performance.now();
const game = new Game({ players, seed: 12345, localPlayer: 0, checksums: true });
console.log(`construct=${(performance.now() - constructStart).toFixed(0)}ms map=${game.map.width}x${game.map.height}`);
for (const map of [totals, maxes, counts]) map.clear();
const startAll = performance.now();
for (let i = 0; i < ticks; i++) {
  if (i === warmup) {
    for (const map of [totals, maxes, counts]) map.clear();
    slowPaths.length = 0;
  }
  game.step([]);
}
const totalMs = performance.now() - startAll;
const measuredTicks = ticks - warmup;
const rows = [...totals.entries()].sort((a, b) => b[1] - a[1]);
console.log(`ticks=${ticks} measured=${measuredTicks} total=${totalMs.toFixed(0)}ms`);
console.log(
  `units=${game.units.length} buildings=${game.buildings.length} projectiles=${game.projectiles.length}`,
);
for (const [name, ms] of rows) {
  console.log(
    `${name.padEnd(26)} total=${ms.toFixed(0).padStart(7)}ms  perTick=${((ms / measuredTicks) * 1000).toFixed(1).padStart(7)}us  max=${(maxes.get(name) ?? 0).toFixed(2)}ms  calls=${counts.get(name)}`,
  );
}
console.log(`slow path calls=${slowPaths.length}`);
for (const line of slowPaths.slice(0, 15)) console.log(line);
