interface BenchmarkCounts {
  ticks: number;
  trials: number;
}

function positiveInteger(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const floored = Math.floor(Number(value));
  return Number.isFinite(floored) && floored > 0 ? floored : undefined;
}

/** Parse positional or `--ticks`/`--trials` benchmark counts. */
export function parseBenchmarkCounts(
  args: readonly string[],
  defaults: BenchmarkCounts,
): BenchmarkCounts {
  const positional: string[] = [];
  let ticks: number | undefined;
  let trials: number | undefined;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === '--ticks' || arg === '--trials') {
      const key = arg.slice(2) as 'ticks' | 'trials';
      const next = args[i + 1];
      if (next !== undefined && !next.startsWith('-')) {
        i++;
        const value = positiveInteger(next);
        if (key === 'ticks') ticks = value;
        else trials = value;
      }
    } else if (arg.startsWith('--ticks=')) {
      ticks = positiveInteger(arg.slice(8));
    } else if (arg.startsWith('--trials=')) {
      trials = positiveInteger(arg.slice(9));
    } else if (!arg.startsWith('-')) {
      positional.push(arg);
    }
  }
  return {
    ticks: ticks ?? positiveInteger(positional[0]) ?? defaults.ticks,
    trials: trials ?? positiveInteger(positional[1]) ?? defaults.trials,
  };
}
