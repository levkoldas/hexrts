import { describe, expect, it } from 'vitest';
import { BUILDING_DEFS, UNIT_DEFS } from '../src/sim/defs';
import {
  INPUT_BATCH_INTERVAL,
  MAX_COMMANDS_PER_TICK,
  MAX_INPUT_SPAN,
  sanitizeCommand,
  sanitizeCommands,
  sanitizeServerMsg,
} from '../src/net/protocol';

function roomMessage(humans: Array<{ clientId: string; name: string; ready: boolean }>) {
  return {
    t: 'room',
    room: {
      id: 'ROOM',
      name: 'THEATER',
      seed: 1234,
      mode: '1v1',
      difficulty: 'normal',
      hostClientId: 'a',
      status: 'lobby',
      humans,
    },
  };
}

describe('network command boundary', () => {
  it('accepts every buildable and producible definition id', () => {
    for (const id of Object.keys(BUILDING_DEFS)) {
      expect(
        sanitizeCommand({ t: 'build', builders: [1], defId: id, cell: 1 }),
        `build ${id}`,
      ).not.toBeNull();
    }
    for (const id of Object.keys(UNIT_DEFS)) {
      expect(
        sanitizeCommand({ t: 'produce', buildings: [1], defId: id }),
        `produce ${id}`,
      ).not.toBeNull();
    }
  });
  it('canonicalizes valid commands, clamps counts, and omits false flags', () => {
    expect(
      sanitizeCommand({
        t: 'produce',
        buildings: [10, 10, 11],
        defId: 'tank',
        count: 999,
        extra: 'ignored',
      }),
    ).toEqual({ t: 'produce', buildings: [10, 11], defId: 'tank', count: 10 });
    expect(
      sanitizeCommand({ t: 'move', units: [3], cell: 42, attackMove: true }),
    ).toEqual({ t: 'move', units: [3], cell: 42, attackMove: true });
    expect(sanitizeCommand({ t: 'move', units: [3], cell: 42 })).toEqual({
      t: 'move',
      units: [3],
      cell: 42,
    });
    expect(
      sanitizeCommand({
        t: 'build',
        builders: [2],
        defId: 'wall',
        cell: 3,
        queue: true,
        ignoreUnits: true,
      }),
    ).toEqual({
      t: 'build',
      builders: [2],
      defId: 'wall',
      cell: 3,
      queue: true,
      ignoreUnits: true,
    });
    expect(sanitizeCommand({ t: 'stop', units: [1, 2, 1] })).toEqual({
      t: 'stop',
      units: [1, 2],
    });
    expect(sanitizeCommand({ t: 'selfDestruct', buildings: [7, 7, 8] })).toEqual({
      t: 'selfDestruct',
      buildings: [7, 8],
    });
    expect(
      sanitizeCommand({ t: 'toggleWork', units: [3, 3, 4], buildings: [5] }),
    ).toEqual({ t: 'toggleWork', units: [3, 4], buildings: [5] });
    expect(
      sanitizeCommand({ t: 'load', transports: [5, 5, 6], units: [7, 7, 8] }),
    ).toEqual({ t: 'load', transports: [5, 6], units: [7, 8] });
    expect(
      sanitizeCommand({ t: 'unload', transports: [5], cell: 42, queue: true }),
    ).toEqual({ t: 'unload', transports: [5], cell: 42, queue: true });
    expect(
      sanitizeCommand({ t: 'cancelProduction', building: 9, index: 137 }),
    ).toEqual({ t: 'cancelProduction', building: 9, index: 137 });
    expect(
      sanitizeCommand({ t: 'clearProduction', buildings: [4, 4, 5] }),
    ).toEqual({ t: 'clearProduction', buildings: [4, 5] });
    const oversized = Array.from({ length: 300 }, (_, index) => index + 1);
    const move = sanitizeCommand({ t: 'move', units: oversized, cell: 42 });
    expect(move?.t).toBe('move');
    if (move?.t === 'move') expect(move.units).toHaveLength(256);
  });

  it('omits default single-unit production counts', () => {
    expect(sanitizeCommand({ t: 'produce', buildings: [3], defId: 'tank' })).toEqual({
      t: 'produce',
      buildings: [3],
      defId: 'tank',
    });
    expect(sanitizeCommand({ t: 'produce', buildings: [3], defId: 'tank', count: 1 })).toEqual({
      t: 'produce',
      buildings: [3],
      defId: 'tank',
    });
  });

  it('rejects malformed or out-of-range commands', () => {
    expect(sanitizeCommand(null)).toBeNull();
    expect(sanitizeCommand({ t: 'move', units: [], cell: 3 })).toBeNull();
    expect(sanitizeCommand({ t: 'move', units: [-2], cell: 3 })).toBeNull();
    expect(
      sanitizeCommand({ t: 'cancelProduction', building: 9, index: 2 ** 32 }),
    ).toBeNull();
    expect(sanitizeCommand({ t: 'move', units: [2], cell: -1 })).toBeNull();
    expect(sanitizeCommand({ t: 'build', builders: [2], defId: '<script>', cell: 3 })).toBeNull();
    for (const defId of ['constructor', 'toString', 'valueOf', 'hasOwnProperty']) {
      expect(
        sanitizeCommand({ t: 'build', builders: [2], defId, cell: 3 }),
        defId,
      ).toBeNull();
      expect(
        sanitizeCommand({ t: 'produce', buildings: [2], defId }),
        defId,
      ).toBeNull();
    }
    expect(sanitizeCommand({ t: 'attack', units: [2], target: 0 })).toBeNull();
    expect(sanitizeCommand({ t: 'toggleWork', units: [], buildings: [] })).toBeNull();
    expect(sanitizeCommand({ t: 'load', transports: [], units: [2] })).toBeNull();
    expect(sanitizeCommand({ t: 'load', transports: [2], units: [] })).toBeNull();
    expect(sanitizeCommand({ t: 'unload', transports: [2], cell: -1 })).toBeNull();
    expect(sanitizeCommand({ t: 'unknown' })).toBeNull();
    expect(sanitizeCommands('not an array')).toEqual([]);
  });

  it('drops invalid elements but keeps valid batches', () => {
    const out = sanitizeCommands([
      { t: 'stop', units: [1] },
      { t: 'move', units: [], cell: 2 },
      { t: 'rally', buildings: [3], cell: 4 },
    ]);
    expect(out).toEqual([{ t: 'stop', units: [1] }, { t: 'rally', buildings: [3], cell: 4 }]);
  });

  it('caps sanitized batches at the decode limit', () => {
    const raw = Array.from({ length: MAX_COMMANDS_PER_TICK + 50 }, (_, index) => ({
      t: 'stop',
      units: [index + 1],
    }));
    const out = sanitizeCommands(raw);
    expect(out).toHaveLength(MAX_COMMANDS_PER_TICK);
    expect(out[0]).toEqual({ t: 'stop', units: [1] });
    expect(out.at(-1)).toEqual({ t: 'stop', units: [MAX_COMMANDS_PER_TICK] });
  });

  it('honours an explicit cap while preserving first-valid ordering', () => {
    const out = sanitizeCommands(
      [
        { t: 'move', units: [], cell: 1 },
        { t: 'stop', units: [1] },
        { t: 'unknown' },
        { t: 'stop', units: [2] },
        { t: 'stop', units: [3] },
        { t: 'stop', units: [4] },
      ],
      2,
    );
    expect(out).toEqual([
      { t: 'stop', units: [1] },
      { t: 'stop', units: [2] },
    ]);
    expect(sanitizeCommands([{ t: 'stop', units: [1] }], 0)).toEqual([]);
  });

  it('rejects rosters above the mode cap or with duplicate clients', () => {
    expect(
      sanitizeServerMsg(
        roomMessage([
          { clientId: 'a', name: 'A', ready: true },
          { clientId: 'b', name: 'B', ready: false },
          { clientId: 'c', name: 'C', ready: false },
        ]),
      ),
    ).toBeNull();
    expect(
      sanitizeServerMsg(
        roomMessage([
          { clientId: 'a', name: 'A', ready: true },
          { clientId: 'a', name: 'A2', ready: false },
        ]),
      ),
    ).toBeNull();
    expect(
      sanitizeServerMsg(
        roomMessage([
          { clientId: 'a', name: 'A', ready: true },
          { clientId: 'b', name: 'B', ready: false },
        ]),
      ),
    ).not.toBeNull();
  });

  it('keeps batch coverage contiguous', () => {
    expect(MAX_INPUT_SPAN).toBe(INPUT_BATCH_INTERVAL - 1);
  });
});
