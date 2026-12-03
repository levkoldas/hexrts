import { performance } from 'node:perf_hooks';
import { Game } from '../src/sim/game';
import { parseBenchmarkCounts } from './benchmark-args';

const counts = parseBenchmarkCounts(process.argv.slice(2), {
  ticks: 18_000,
  trials: 3,
});
const ticks = counts.ticks;
const trials = counts.trials;
const players = Array.from({ length: 24 }, (_, id) => ({
  id,
  name: `B${id}`,
  team: id % 2,
  isBot: true,
  difficulty: 'normal' as const,
}));

const results: Array<{
  msPerTick: number;
  cpuMsPerTick: number;
  p95TickMs: number;
  p99TickMs: number;
  maxTickMs: number;
  worstTicks: Array<{ tick: number; ms: number }>;
  units: number;
  buildings: number;
  checksum: number;
}> = [];
for (let trial = 0; trial < trials; trial++) {
  const game = new Game({ seed: 13579, localPlayer: 0, players });
  const tickTimes = new Float64Array(ticks);
  const cpuStart = process.cpuUsage();
  const start = performance.now();
  for (let i = 1; i <= ticks; i++) {
    const tickStart = performance.now();
    game.step([]);
    tickTimes[i - 1] = performance.now() - tickStart;
  }
  const elapsed = performance.now() - start;
  const cpu = process.cpuUsage(cpuStart);
  const sortedTicks = tickTimes.slice().sort();
  const percentile = (fraction: number): number =>
    sortedTicks[Math.min(sortedTicks.length - 1, Math.floor(sortedTicks.length * fraction))]!;
  results.push({
    msPerTick: +(elapsed / ticks).toFixed(3),
    cpuMsPerTick: +((cpu.user + cpu.system) / 1000 / ticks).toFixed(3),
    p95TickMs: +percentile(0.95).toFixed(3),
    p99TickMs: +percentile(0.99).toFixed(3),
    maxTickMs: +sortedTicks[sortedTicks.length - 1]!.toFixed(3),
    worstTicks: Array.from(tickTimes)
      .map((ms, index) => ({ tick: index + 1, ms }))
      .sort((a, b) => b.ms - a.ms)
      .slice(0, 5)
      .map((entry) => ({ tick: entry.tick, ms: +entry.ms.toFixed(3) })),
    units: game.units.length,
    buildings: game.buildings.length,
    checksum: game.lastChecksum,
  });
}

const sorted = results.map((result) => result.msPerTick).sort((a, b) => a - b);
const sortedCpu = results.map((result) => result.cpuMsPerTick).sort((a, b) => a - b);
const median = sorted[(sorted.length / 2) | 0];
const cpuMedian = sortedCpu[(sortedCpu.length / 2) | 0]!;
console.log(
  JSON.stringify({
    ticks,
    trials,
    medianMsPerTick: median,
    minMsPerTick: sorted[0],
    maxMsPerTick: sorted[sorted.length - 1],
    medianCpuMsPerTick: cpuMedian,
    minCpuMsPerTick: sortedCpu[0],
    maxCpuMsPerTick: sortedCpu[sortedCpu.length - 1],
    results,
  }),
);
