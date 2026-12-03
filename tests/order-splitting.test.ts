import { describe, expect, it } from 'vitest';
import { splitOrderCommand, OrderController, type OrderHost } from '../src/orders';
import { SelectionModel } from '../src/selection';
import {
  MAX_BUILDING_LIST,
  MAX_ENTITY_LIST,
  MAX_TRANSPORT_LIST,
} from '../src/net/protocol';
import { passiveGame } from './helpers';
import type { Command } from '../src/sim/types';

describe('order splitting', () => {
  it('preserves every unit and replace semantics across move chunks', () => {
    const units = Array.from({ length: 300 }, (_, index) => index + 1);
    const parts = splitOrderCommand({ t: 'move', units, cell: 42 });
    expect(parts).toHaveLength(2);
    expect(parts.every((part) => part.t === 'move')).toBe(true);
    const moved = parts.flatMap((part) => (part.t === 'move' ? part.units : []));
    expect(moved).toEqual(units);
    expect(
      parts.every((part) => part.t === 'move' && part.queue === undefined),
    ).toBe(true);
    const queued = splitOrderCommand({ t: 'move', units, cell: 42, queue: true });
    expect(queued).toHaveLength(2);
    expect(
      queued.flatMap((part) => (part.t === 'move' ? part.units : [])),
    ).toEqual(units);
    expect(
      queued.every((part) => part.t === 'move' && part.queue === true),
    ).toBe(true);
  });

  it('splits building-only commands without multiplying their target list', () => {
    const buildings = Array.from({ length: 130 }, (_, index) => index + 1);
    const parts = splitOrderCommand({ t: 'selfDestruct', buildings });
    expect(parts).toHaveLength(3);
    expect(parts.flatMap((part) => (part.t === 'selfDestruct' ? part.buildings : []))).toEqual(
      buildings,
    );
    const repeat = splitOrderCommand({ t: 'setRepeat', buildings, enabled: true });
    expect(repeat).toHaveLength(3);
    expect(repeat.every((part) => part.t === 'setRepeat' && part.enabled)).toBe(true);
  });

  it('splits oversized build and produce lists without dropping selections', () => {
    const builders = Array.from({ length: 300 }, (_, index) => index + 1);
    const build = splitOrderCommand({
      t: 'build',
      builders,
      defId: 'factory',
      cell: 42,
    });
    expect(build).toHaveLength(2);
    expect(build.flatMap((part) => (part.t === 'build' ? part.builders : []))).toEqual(builders);
    expect(
      build.every((part) => part.t === 'build' && part.queue === undefined),
    ).toBe(true);

    const factories = Array.from({ length: 130 }, (_, index) => index + 1);
    const produce = splitOrderCommand({ t: 'produce', buildings: factories, defId: 'infantry' });
    expect(produce).toHaveLength(3);
    expect(
      produce.flatMap((part) => (part.t === 'produce' ? part.buildings : [])),
    ).toEqual(factories);
    expect(produce.every((part) => part.t === 'produce' && part.defId === 'infantry')).toBe(true);

    const transports = Array.from({ length: 70 }, (_, index) => index + 1);
    const cargo = Array.from({ length: 140 }, (_, index) => index + 1000);
    const load = splitOrderCommand({ t: 'load', transports, units: cargo });
    expect(load.length).toBeGreaterThan(1);
    expect(
      new Set(load.flatMap((part) => (part.t === 'load' ? part.transports : []))),
    ).toEqual(new Set(transports));
    expect(
      new Set(load.flatMap((part) => (part.t === 'load' ? part.units : []))),
    ).toEqual(new Set(cargo));
    expect(load[0]!.t === 'load' ? load[0]!.queue : undefined).toBeUndefined();
    expect(
      load.filter((part) => part.t === 'load' && part.queue === undefined),
    ).toHaveLength(3);
    expect(load.filter((part) => part.t === 'load' && part.queue === true)).toHaveLength(6);
  });

  it('splits the remaining command list variants without dropping selections', () => {
    const units = Array.from({ length: 300 }, (_, index) => index + 1);
    const buildings = Array.from({ length: 130 }, (_, index) => index + 1000);
    const transports = Array.from({ length: 40 }, (_, index) => index + 2000);
    const assertBounds = (parts: Command[]): void => {
      for (const part of parts) {
        if ('units' in part && part.units) {
          expect(part.units.length).toBeLessThanOrEqual(MAX_ENTITY_LIST);
        }
        if ('builders' in part) {
          expect(part.builders.length).toBeLessThanOrEqual(MAX_ENTITY_LIST);
        }
        if ('buildings' in part) {
          expect(part.buildings.length).toBeLessThanOrEqual(MAX_BUILDING_LIST);
        }
        if ('transports' in part) {
          expect(part.transports.length).toBeLessThanOrEqual(MAX_TRANSPORT_LIST);
        }
      }
    };
    const unitCommands: Command[] = [
      { t: 'patrol', units, cell: 5 },
      { t: 'attack', units, target: 9 },
      { t: 'assist', builders: units, target: 9 },
      { t: 'repair', builders: units, target: 9 },
      { t: 'build', builders: units, defId: 'wall', cell: 5 },
    ];
    for (const command of unitCommands) {
      const parts = splitOrderCommand(command);
      assertBounds(parts);
      const list = parts.flatMap((part) => {
        if (part.t === 'move' || part.t === 'patrol' || part.t === 'attack') return part.units;
        if (part.t === 'build' || part.t === 'assist' || part.t === 'repair') {
          return part.builders;
        }
        return [];
      });
      expect(new Set(list)).toEqual(new Set(units));
    }
    const buildingCommands: Command[] = [
      { t: 'selfDestruct', buildings },
      { t: 'produce', buildings, defId: 'infantry', count: 1 },
      { t: 'rally', buildings, cell: 5 },
      { t: 'clearProduction', buildings },
      { t: 'setRepeat', buildings, enabled: true },
    ];
    for (const command of buildingCommands) {
      const parts = splitOrderCommand(command);
      assertBounds(parts);
      const list = parts.flatMap((part) => {
        if (part.t === 'selfDestruct' || part.t === 'clearProduction') return part.buildings;
        if (part.t === 'produce' || part.t === 'rally' || part.t === 'setRepeat') {
          return part.buildings;
        }
        return [];
      });
      expect(new Set(list)).toEqual(new Set(buildings));
    }
    const unload = splitOrderCommand({ t: 'unload', transports, cell: 5 });
    assertBounds(unload);
    expect(
      new Set(unload.flatMap((part) => (part.t === 'unload' ? part.transports : []))),
    ).toEqual(new Set(transports));
    const combined = splitOrderCommand({ t: 'toggleWork', units, buildings });
    assertBounds(combined);
    expect(
      new Set(
        combined.flatMap((part) =>
          part.t === 'toggleWork' ? (part.units ?? []) : [],
        ),
      ),
    ).toEqual(new Set(units));
    expect(
      new Set(
        combined.flatMap((part) =>
          part.t === 'toggleWork' ? (part.buildings ?? []) : [],
        ),
      ),
    ).toEqual(new Set(buildings));
  });

  it('leaves already-bounded commands untouched by identity', () => {
    const boundedMove = { t: 'move' as const, units: [1, 2, 3], cell: 4 };
    expect(splitOrderCommand(boundedMove)[0]).toBe(boundedMove);
    const command = { t: 'stop' as const, units: [1, 2, 3] };
    expect(splitOrderCommand(command)).toEqual([command]);
    const attack = { t: 'attack' as const, units: [1], target: 9, queue: true };
    expect(splitOrderCommand(attack)).toEqual([attack]);
  });

  it('sends every split chunk through local and lockstep dispatch', () => {
    const game = passiveGame(9081, 64, 64);
    const selection = new SelectionModel(() => game, () => {});
    const units = Array.from({ length: 300 }, (_, index) => index + 1);
    const queued: Command[] = [];
    const lockstepHost = {
      game: () => game,
      renderer: () => null,
      lockstep: () => ({ queueCommand: (cmd: Command) => queued.push(cmd) }),
      active: () => true,
      paused: () => false,
    } as unknown as OrderHost;
    const lockstepOrders = new OrderController(selection, lockstepHost);
    lockstepOrders.issue({ t: 'move', units, cell: 4 });
    expect(queued).toHaveLength(2);
    expect(
      queued.flatMap((cmd) => (cmd.t === 'move' ? cmd.units : [])),
    ).toEqual(units);

    const localHost = {
      game: () => game,
      renderer: () => null,
      lockstep: () => null,
      active: () => true,
      paused: () => false,
    } as unknown as OrderHost;
    const localOrders = new OrderController(selection, localHost);
    localOrders.issue({ t: 'move', units, cell: 4 });
    const pending = localOrders.takePending();
    expect(pending).toHaveLength(2);
    expect(
      pending.flatMap((command) => (command.cmd.t === 'move' ? command.cmd.units : [])),
    ).toEqual(units);
  });
});