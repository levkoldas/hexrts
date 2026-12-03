import { describe, expect, it } from 'vitest';
import { trimInputFanout } from '../server/fanout';
import {
  encodeServerInputsBounded,
  decodeServerInputs,
} from '../src/net/inputCodec';
import type { PlayerBatch } from '../src/net/protocol';
import type { Command } from '../src/sim/types';

function heavyBatch(player: number): PlayerBatch {
  const units = Array.from({ length: 256 }, (_, index) => index + 1);
  const buildings = Array.from({ length: 64 }, (_, index) => 1000 + index);
  const cmds = Array.from(
    { length: 16 },
    (): Command => ({ t: 'toggleWork', units, buildings }),
  );
  return { player, span: 3, cmds };
}

function tinyBatch(player: number): PlayerBatch {
  return { player, span: 3, cmds: [] };
}

describe('input fanout trimming', () => {
  it('keeps a legal aggregate intact', () => {
    const batches = [tinyBatch(0), tinyBatch(1)];
    const payload = encodeServerInputsBounded(1, batches)!;
    const trimmed = trimInputFanout(1, batches, () => payload.byteLength);
    expect(trimmed.offenders.size).toBe(0);
    expect(trimmed.batches).toEqual(batches);
    expect(trimmed.payload).toEqual(payload);
  });

  it('removes only the heaviest contributor and preserves small peers', () => {
    const small = tinyBatch(0);
    const heavy = heavyBatch(1);
    const smallSize = encodeServerInputsBounded(1, [small])!.byteLength;
    const trimmed = trimInputFanout(
      1,
      [small, heavy],
      (offenders) => (offenders.has(1) ? smallSize : 0),
    );
    expect([...trimmed.offenders]).toEqual([1]);
    expect(trimmed.batches).toEqual([small]);
    expect(decodeServerInputs(trimmed.payload!)?.batches).toEqual([small]);
  });

  it('drops the whole aggregate when no sender can fit', () => {
    const trimmed = trimInputFanout(
      1,
      [tinyBatch(0), heavyBatch(1)],
      () => 0,
    );
    expect(trimmed.payload).toBeNull();
    expect(trimmed.batches).toEqual([]);
    expect([...trimmed.offenders].sort()).toEqual([0, 1]);
  });
});
