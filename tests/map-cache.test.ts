import { beforeEach, describe, expect, it } from 'vitest';
import { Game } from '../src/sim/game';
import { BattleMap } from '../src/sim/map';
import { clearPreviewMap, hasPreviewMap, rememberPreviewMap, takePreviewMap } from '../src/sim/mapCache';
import type { MatchConfig } from '../src/sim/types';

const WIDTH = 64;
const HEIGHT = 64;
const config: MatchConfig = {
  seed: 4242,
  localPlayer: 0,
  width: WIDTH,
  height: HEIGHT,
  players: [
    { name: 'ALPHA', team: 0, isBot: false },
    { name: 'BETA', team: 1, isBot: false },
  ],
};

describe('preview map cache', () => {
  beforeEach(() => clearPreviewMap());

  it('hands one cached map to the next matching match only', () => {
    const preview = BattleMap.generate(config.seed, 2, WIDTH, HEIGHT);
    rememberPreviewMap(preview);
    expect(hasPreviewMap(config.seed, 2, WIDTH, HEIGHT)).toBe(true);
    const game = new Game(config);
    expect(game.map).toBe(preview);
    expect(hasPreviewMap(config.seed, 2, WIDTH, HEIGHT)).toBe(false);
    expect(takePreviewMap(config.seed, 2, WIDTH, HEIGHT)).toBeUndefined();
  });

  it('does not re-cache a map instance after a match claims it', () => {
    const preview = BattleMap.generate(config.seed, 2, WIDTH, HEIGHT);
    rememberPreviewMap(preview);
    const game = new Game(config);
    expect(game.map).toBe(preview);
    rememberPreviewMap(preview);
    expect(hasPreviewMap(config.seed, 2, WIDTH, HEIGHT)).toBe(false);
  });

  it('requires an exact seed, player count and size match', () => {
    const preview = BattleMap.generate(config.seed, 2, WIDTH, HEIGHT);
    rememberPreviewMap(preview);
    expect(takePreviewMap(config.seed + 1, 2, WIDTH, HEIGHT)).toBeUndefined();
    expect(takePreviewMap(config.seed, 3, WIDTH, HEIGHT)).toBeUndefined();
    expect(takePreviewMap(config.seed, 2, 128, 128)).toBeUndefined();
    expect(takePreviewMap(config.seed, 2, WIDTH, HEIGHT)).toBe(preview);
  });
});
