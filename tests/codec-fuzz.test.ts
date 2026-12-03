import { describe, expect, it } from 'vitest';
import {
  decodeClientInput,
  decodeServerInputs,
  encodeClientInput,
  encodeServerInputs,
} from '../src/net/inputCodec';
import {
  MAX_BUILDING_LIST,
  MAX_CARGO_LIST,
  MAX_COMMANDS_PER_TICK,
  MAX_ENTITY_LIST,
  MAX_INPUT_SPAN,
  MAX_TRANSPORT_LIST,
  sanitizeCommand,
} from '../src/net/protocol';
import type { Command } from '../src/sim/types';

function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

describe('binary codec mutation fuzz', () => {
  it('never throws on truncated, oversized or random frames', () => {
    const random = seeded(0xdecafbad);
    const int = (max: number): number => Math.floor(random() * max);
    const ids = (max: number): number[] =>
      Array.from({ length: 1 + int(max) }, () => 1 + int(4000));
    const commands: Command[] = [
      { t: 'move', units: ids(20), cell: int(10_000), attackMove: true },
      { t: 'patrol', units: ids(10), cell: int(10_000) },
      { t: 'attack', units: ids(8), target: 1 + int(4000) },
      { t: 'stop', units: ids(10) },
      { t: 'build', builders: ids(4), defId: 'factory2', cell: int(10_000) },
      { t: 'assist', builders: ids(3), target: 1 + int(4000) },
      { t: 'repair', builders: ids(3), target: 1 + int(4000) },
      { t: 'load', transports: ids(3), units: ids(5) },
      { t: 'unload', transports: ids(3), cell: int(10_000) },
      { t: 'selfDestruct', buildings: ids(4) },
      { t: 'toggleWork', units: ids(5), buildings: ids(3) },
      { t: 'produce', buildings: ids(4), defId: 'navalEngineer', count: 3 },
      { t: 'cancelProduction', building: 1 + int(4000), index: int(9) },
      { t: 'clearProduction', buildings: ids(4) },
      { t: 'setRepeat', buildings: ids(4), enabled: true },
      { t: 'rally', buildings: ids(4), cell: int(10_000) },
    ];
    for (let i = 0; i < 500; i++) {
      const frame = encodeClientInput(int(1000), int(4), commands, {
        tick: int(1000),
        hash: int(0xffffffff),
      });
      expect(decodeClientInput(frame)?.cmds).toEqual(commands);
      const cut = int(frame.length + 1);
      const truncated = decodeClientInput(frame.slice(0, cut));
      if (cut < frame.length) expect(truncated).toBeNull();
      const mutated = frame.slice();
      for (let n = 0; n < 4; n++) mutated[int(mutated.length)] = int(256);
      const decoded = decodeClientInput(mutated);
      if (decoded) {
        expect(decoded.tick).toBeGreaterThanOrEqual(0);
        expect(decoded.tick).toBeLessThanOrEqual(10_000_000);
        expect(decoded.span).toBeLessThanOrEqual(MAX_INPUT_SPAN);
        expect(decoded.cmds.length).toBeLessThanOrEqual(MAX_COMMANDS_PER_TICK);
      }
    }
    for (let i = 0; i < 500; i++) {
      const bytes = new Uint8Array(int(512));
      for (let n = 0; n < bytes.length; n++) bytes[n] = int(256);
      expect(() => decodeServerInputs(bytes)).not.toThrow();
      const decoded = decodeClientInput(bytes);
      if (decoded) {
        expect(decoded.tick).toBeGreaterThanOrEqual(0);
        expect(decoded.tick).toBeLessThanOrEqual(10_000_000);
        expect(decoded.span).toBeLessThanOrEqual(MAX_INPUT_SPAN);
        expect(decoded.cmds.length).toBeLessThanOrEqual(MAX_COMMANDS_PER_TICK);
      }
    }
  });

  it('round-trips sanitizer output at every list maximum', () => {
    const ids = (count: number): number[] => Array.from({ length: count }, (_, i) => i + 1);
    const raw: unknown[] = [
      { t: 'move', units: ids(MAX_ENTITY_LIST + 20), cell: 7 },
      { t: 'stop', units: ids(MAX_ENTITY_LIST + 20) },
      {
        t: 'toggleWork',
        units: ids(MAX_ENTITY_LIST + 20),
        buildings: ids(MAX_BUILDING_LIST + 20),
      },
      { t: 'load', transports: ids(MAX_TRANSPORT_LIST + 20), units: ids(MAX_CARGO_LIST + 20) },
      { t: 'selfDestruct', buildings: ids(MAX_BUILDING_LIST + 20) },
      { t: 'produce', buildings: ids(MAX_BUILDING_LIST + 20), defId: 'infantry', count: 10 },
      { t: 'clearProduction', buildings: ids(MAX_BUILDING_LIST + 20) },
      { t: 'setRepeat', buildings: ids(MAX_BUILDING_LIST + 20), enabled: true },
      { t: 'rally', buildings: ids(MAX_BUILDING_LIST + 20), cell: 9 },
    ];
    const commands = raw
      .map((command) => sanitizeCommand(command))
      .filter((command): command is Command => command !== null);
    expect(commands).toHaveLength(raw.length);

    const toggle = commands.find(
      (command): command is Extract<Command, { t: 'toggleWork' }> =>
        command.t === 'toggleWork',
    )!;
    expect(toggle.units).toHaveLength(MAX_ENTITY_LIST);
    expect(toggle.buildings).toHaveLength(MAX_BUILDING_LIST);
    const load = commands.find(
      (command): command is Extract<Command, { t: 'load' }> => command.t === 'load',
    )!;
    expect(load.transports).toHaveLength(MAX_TRANSPORT_LIST);
    expect(load.units).toHaveLength(MAX_CARGO_LIST);
    for (const command of commands) {
      if (command.t === 'move' || command.t === 'stop') {
        expect(command.units).toHaveLength(MAX_ENTITY_LIST);
      }
      if (
        command.t === 'selfDestruct' ||
        command.t === 'produce' ||
        command.t === 'clearProduction' ||
        command.t === 'setRepeat' ||
        command.t === 'rally'
      ) {
        expect(command.buildings).toHaveLength(MAX_BUILDING_LIST);
      }
    }

    const client = encodeClientInput(3, 0, commands);
    expect(decodeClientInput(client)?.cmds).toEqual(commands);

    const server = encodeServerInputs(3, [{ player: 0, span: 0, cmds: commands }]);
    expect(decodeServerInputs(server)?.batches[0]?.cmds).toEqual(commands);
  });
});