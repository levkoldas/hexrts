import { describe, expect, it } from 'vitest';
import { parseBenchmarkCounts } from '../scripts/benchmark-args';

describe('benchmark arguments', () => {
  it('supports positional and flag forms with defaults', () => {
    expect(parseBenchmarkCounts([], { ticks: 100, trials: 2 })).toEqual({
      ticks: 100,
      trials: 2,
    });
    expect(parseBenchmarkCounts(['500', '4'], { ticks: 100, trials: 2 })).toEqual({
      ticks: 500,
      trials: 4,
    });
    expect(
      parseBenchmarkCounts(['--ticks', '700', '--trials=3'], { ticks: 100, trials: 2 }),
    ).toEqual({ ticks: 700, trials: 3 });
  });

  it('does not consume the next flag as a missing value', () => {
    expect(
      parseBenchmarkCounts(['--ticks', '--trials', '5'], { ticks: 100, trials: 2 }),
    ).toEqual({ ticks: 100, trials: 5 });
    expect(parseBenchmarkCounts(['--ticks'], { ticks: 100, trials: 2 })).toEqual({
      ticks: 100,
      trials: 2,
    });
  });

  it('ignores invalid, zero and negative counts', () => {
    expect(
      parseBenchmarkCounts(['--ticks=0', '--trials', '-4'], { ticks: 100, trials: 2 }),
    ).toEqual({ ticks: 100, trials: 2 });
    expect(
      parseBenchmarkCounts(['--ticks=-1', '--trials=-4'], { ticks: 100, trials: 2 }),
    ).toEqual({ ticks: 100, trials: 2 });
    expect(parseBenchmarkCounts(['--ticks=NaN'], { ticks: 100, trials: 2 })).toEqual({
      ticks: 100,
      trials: 2,
    });
    expect(parseBenchmarkCounts(['--ticks=0.5'], { ticks: 100, trials: 2 })).toEqual({
      ticks: 100,
      trials: 2,
    });
  });
});
