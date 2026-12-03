import { describe, expect, it } from 'vitest';
import type { Command } from '../src/sim/types';
import {
  decodeClientInput,
  decodeServerInputs,
  encodeClientInput,
  encodeServerInputs,
  encodeServerInputsBounded,
} from '../src/net/inputCodec';
import {
  MAX_COMMANDS_PER_TICK,
  MAX_ENTITY_LIST,
  MAX_INPUT_FRAME_BYTES,
  MAX_LOCKSTEP_COMMANDS_PER_TICK,
} from '../src/net/protocol';

const COMMANDS: Command[] = [
  { t: 'move', units: [1, 2, 3], cell: 42, attackMove: true, queue: true },
  { t: 'patrol', units: [4], cell: 77 },
  { t: 'attack', units: [5, 6], target: 99, queue: true },
  { t: 'stop', units: [7] },
  { t: 'build', builders: [8], defId: 'factory', cell: 123, queue: true, ignoreUnits: true },
  { t: 'assist', builders: [9, 10], target: 200 },
  { t: 'repair', builders: [11], target: 201, queue: true },
  { t: 'load', transports: [12], units: [13, 14], queue: true },
  { t: 'unload', transports: [15], cell: 55 },
  { t: 'selfDestruct', buildings: [16] },
  { t: 'toggleWork', units: [17], buildings: [18] },
  { t: 'produce', buildings: [19], defId: 'infantry', count: 5 },
  { t: 'cancelProduction', building: 20, index: 3 },
  { t: 'clearProduction', buildings: [21] },
  { t: 'setRepeat', buildings: [22], enabled: true },
  { t: 'rally', buildings: [23], cell: 321 },
];

describe('binary input codec', () => {
  it('round-trips every command type and checksum report', () => {
    const frame = encodeClientInput(1234, 3, COMMANDS, { tick: 1200, hash: 0xdeadbeef });
    const decoded = decodeClientInput(frame);
    expect(decoded).toEqual({
      tick: 1234,
      span: 3,
      cmds: COMMANDS,
      checksum: { tick: 1200, hash: 0xdeadbeef },
    });
    expect(frame.length).toBeLessThan(JSON.stringify(COMMANDS).length);
  });

  it('round-trips an aggregated server frame with multiple players', () => {
    const frame = encodeServerInputs(500, [
      { player: 0, span: 3, cmds: COMMANDS },
      { player: 23, span: 1, cmds: [] },
    ]);
    expect(decodeServerInputs(frame)).toEqual({
      tick: 500,
      batches: [
        { player: 0, span: 3, cmds: COMMANDS },
        { player: 23, span: 1, cmds: [] },
      ],
    });
  });

  it('rejects truncated, unknown and oversized frames', () => {
    const frame = encodeClientInput(1, 3, COMMANDS);
    expect(decodeClientInput(frame.subarray(0, frame.length - 3))).toBeNull();
    const badMagic = frame.slice();
    badMagic[0] = 0;
    expect(decodeClientInput(badMagic)).toBeNull();
    const trailing = new Uint8Array(frame.length + 1);
    trailing.set(frame);
    expect(decodeClientInput(trailing)).toBeNull();
    expect(decodeClientInput(new Uint8Array([1, 2, 3, 4]))).toBeNull();
    expect(decodeServerInputs(frame)).toBeNull();
    expect(decodeClientInput(encodeServerInputs(1, []))).toBeNull();
  });

  it('caps commands at the shared tick limit', () => {
    const many = Array.from(
      { length: MAX_COMMANDS_PER_TICK + 20 },
      (_, index): Command => ({ t: 'stop', units: [index + 1] }),
    );
    const decoded = decodeClientInput(encodeClientInput(9, 3, many));
    expect(decoded?.cmds).toHaveLength(MAX_COMMANDS_PER_TICK);
  });

  it('truncates at a caller cap while still validating the whole frame', () => {
    const many = Array.from(
      { length: MAX_LOCKSTEP_COMMANDS_PER_TICK + 8 },
      (_, index): Command => ({ t: 'stop', units: [index + 1] }),
    );
    const frame = encodeClientInput(9, 3, many);
    const decoded = decodeClientInput(frame, MAX_LOCKSTEP_COMMANDS_PER_TICK);
    expect(decoded?.cmds).toEqual(many.slice(0, MAX_LOCKSTEP_COMMANDS_PER_TICK));
    // The skipped commands are still parsed for truncation/trailing validity.
    const broken = frame.slice(0, frame.length - 1);
    expect(decodeClientInput(broken, MAX_LOCKSTEP_COMMANDS_PER_TICK)).toBeNull();
  });

  it('rejects out-of-range player ids and ticks on the relay aggregate', () => {
    expect(() =>
      encodeServerInputs(1, [{ player: -1, span: 0, cmds: [] }]),
    ).toThrow(RangeError);
    expect(() =>
      encodeServerInputs(1, [{ player: 256, span: 0, cmds: [] }]),
    ).toThrow(RangeError);
    expect(() =>
      encodeServerInputs(-1, [{ player: 0, span: 0, cmds: [] }]),
    ).toThrow(RangeError);
  });

  it('keeps the maximum legal frame inside the relay payload cap', () => {
    const units = Array.from({ length: 256 }, (_, index) => index + 1);
    const buildings = Array.from({ length: 64 }, (_, index) => 1000 + index);
    const cmds = Array.from(
      { length: MAX_COMMANDS_PER_TICK },
      (): Command => ({ t: 'toggleWork', units, buildings }),
    );
    const frame = encodeClientInput(1, 3, cmds);
    expect(frame.length).toBeLessThanOrEqual(MAX_INPUT_FRAME_BYTES);
    expect(decodeClientInput(frame)?.cmds).toHaveLength(MAX_COMMANDS_PER_TICK);
  });

  it('round-trips present-but-empty toggleWork lists and rejects truncated lists', () => {
    const frame = encodeClientInput(1, 0, [{ t: 'toggleWork', units: [], buildings: [5] }]);
    expect(decodeClientInput(frame)).toEqual({
      tick: 1,
      span: 0,
      cmds: [{ t: 'toggleWork', buildings: [5] }],
    });
    expect(() =>
      encodeClientInput(1, 0, [{ t: 'stop', units: Array.from({ length: 70_000 }, (_, i) => i + 1) }]),
    ).toThrow(RangeError);

    const valid = encodeClientInput(1, 0, [{ t: 'stop', units: [1, 2] }]);
    // Header is magic/kind/version (3) + tick (4) + span (1) + checksum flag (1)
    // + command count (2); the stop opcode is next and its list count follows.
    const listCountOffset = 12;
    expect(decodeClientInput(valid.subarray(0, valid.length - 4))).toBeNull();
    const overLimit = valid.slice();
    new DataView(overLimit.buffer).setUint16(
      listCountOffset,
      MAX_ENTITY_LIST + 1,
      true,
    );
    expect(decodeClientInput(overLimit)).toBeNull();
  });

  it('rejects an aggregate that would exceed the relay frame cap', () => {
    const units = Array.from({ length: 256 }, (_, index) => index + 1);
    const buildings = Array.from({ length: 64 }, (_, index) => 1000 + index);
    const cmds = Array.from(
      { length: MAX_COMMANDS_PER_TICK },
      (): Command => ({ t: 'toggleWork', units, buildings }),
    );
    const batches = Array.from({ length: 24 }, (_, player) => ({
      player,
      span: 3,
      cmds,
    }));
    expect(encodeServerInputs(7, batches).length).toBeGreaterThan(MAX_INPUT_FRAME_BYTES);
    expect(encodeServerInputsBounded(7, batches)).toBeNull();

    const capped = batches.map((batch) => ({
      ...batch,
      cmds: batch.cmds.slice(0, MAX_LOCKSTEP_COMMANDS_PER_TICK),
    }));
    const bounded = encodeServerInputsBounded(7, capped);
    expect(bounded).not.toBeNull();
    expect(bounded!.length).toBeLessThanOrEqual(MAX_INPUT_FRAME_BYTES);
    const decoded = decodeServerInputs(bounded!);
    expect(decoded?.batches).toHaveLength(24);
    expect(decoded?.batches.every((batch) => batch.cmds.length === 16)).toBe(true);

    const small = [
      { player: 0, span: 3, cmds: [{ t: 'stop', units: [1] } satisfies Command] },
    ];
    expect(encodeServerInputsBounded(1, small)).toEqual(encodeServerInputs(1, small));
  });
});
