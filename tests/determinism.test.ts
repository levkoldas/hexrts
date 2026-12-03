import { describe, expect, it } from 'vitest';
import { Game } from '../src/sim/game';
import { findAnchor, freeGroundCells } from './helpers';
import type { MatchConfig } from '../src/sim/types';

const config: MatchConfig = {
  seed: 987654,
  localPlayer: 0,
  width: 64,
  height: 64,
  players: [
    { name: 'A', team: 0, isBot: true },
    { name: 'B', team: 1, isBot: true },
    { name: 'C', team: 0, isBot: true },
    { name: 'D', team: 1, isBot: true },
  ],
};

describe('deterministic simulation', () => {
  function expectDiverges(mutate: (game: Game, peer: Game) => void): void {
    const a = new Game(config);
    const b = new Game(config);
    expect(a.checksum()).toBe(b.checksum());
    mutate(a, b);
    expect(a.checksum()).not.toBe(b.checksum());
  }

  it('hashes weapon cooldown state', () => {
    expectDiverges((a) => {
      const u = a.getUnit(a.units.find((e) => a.getUnit(e)?.weaponCooldowns.length)!);
      u!.weaponCooldowns[0] = 1;
    });
  });

  it('hashes path content even when path length and index match', () => {
    expectDiverges((a, b) => {
      const ua = a.getUnit(a.units[0]!)!;
      const ub = b.getUnit(b.units[0]!)!;
      const cells = freeGroundCells(a, a.getCell(ua.entity), 2, 8);
      ua.path = [cells[0]!];
      ub.path = [cells[1]!];
      ua.pathIndex = 0;
      ub.pathIndex = 0;
      ua.awaitingPath = false;
      ub.awaitingPath = false;
    });
  });

  it('hashes player low-power state', () => {
    expectDiverges((a) => {
      a.players[0]!.lowPower = true;
    });
  });

  it('hashes player work fraction and unit last-hit timing', () => {
    expectDiverges((a) => {
      a.players[0]!.workFraction = 0.5;
    });
    expectDiverges((a) => {
      a.getHealth(a.units[0]!)!.lastHitTick = a.tick + 17;
    });
  });

  it('hashes bot RNG state', () => {
    expectDiverges((a) => {
      (a.players[0]!.bot as unknown as { rng: { nextU32(): number } }).rng.nextU32();
    });
  });

  it('produces identical state for identical bot matches', () => {
    const a = new Game(config);
    const b = new Game(config);
    for (let i = 0; i < 900; i++) {
      a.step([]);
      b.step([]);
    }
    expect(a.tick).toBe(900);
    expect(a.checksum()).toBe(b.checksum());
    expect(a.checksumHistory).toEqual(b.checksumHistory);
    expect(a.units.length).toBe(b.units.length);
    expect(
      a.units.map((e) => [e, a.getCell(e), Math.round(a.getHealth(e)!.hp)]),
    ).toEqual(b.units.map((e) => [e, b.getCell(e), Math.round(b.getHealth(e)!.hp)]));
  });

  it('keeps identical history when both peers receive the same commands', () => {
    const gameConfig: MatchConfig = {
      seed: 223344,
      localPlayer: 0,
      width: 128,
      height: 128,
      players: [
        { name: 'A', team: 0, isBot: false },
        { name: 'B', team: 1, isBot: false },
      ],
    };
    const a = new Game(gameConfig);
    const b = new Game(gameConfig);
    // Both games use the same command stream; the remote player is simulated
    // identically in this test, as it would be through lockstep.
    for (let tick = 0; tick < 360; tick++) {
      if (tick === 5) {
        const commanderA = a.units.find((e) => a.getOwner(e) === 0 && a.getUnit(e)?.def.id === 'commander')!;
        const commanderB = b.units.find((e) => b.getOwner(e) === 0 && b.getUnit(e)?.def.id === 'commander')!;
        const goals = freeGroundCells(a, a.getCell(commanderA), 6, 30).slice(0, 1);
        const goal = goals[0];
        const factoryA = findAnchor(a, 'factory', a.getCell(commanderA), 15);
        const factoryB = findAnchor(b, 'factory', b.getCell(commanderB), 15);
        if (goal !== undefined) {
          a.step([{ player: 0, cmd: { t: 'move', units: [commanderA], cell: goal } }]);
          b.step([{ player: 0, cmd: { t: 'move', units: [commanderB], cell: goal } }]);
        }
        if (factoryA >= 0 && factoryB >= 0) {
          a.step([{ player: 0, cmd: { t: 'build', builders: [commanderA], defId: 'factory', cell: factoryA } }]);
          b.step([{ player: 0, cmd: { t: 'build', builders: [commanderB], defId: 'factory', cell: factoryB } }]);
        }
      } else {
        a.step([]);
        b.step([]);
      }
      if (tick % 60 === 0) expect(a.checksum()).toBe(b.checksum());
    }
    expect(a.checksumHistory.length).toBeGreaterThan(3);
    expect(a.checksumHistory).toEqual(b.checksumHistory);
    expect(a.buildings.map((e) => a.getBuilding(e)?.defId)).toEqual(
      b.buildings.map((e) => b.getBuilding(e)?.defId),
    );
  });
});
