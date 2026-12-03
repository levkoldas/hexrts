import { describe, expect, it } from 'vitest';
import { Game } from '../src/sim/game';
import type { MatchConfig } from '../src/sim/types';

describe('long-running bot matches', () => {
  it.each([311, 907])('keeps components and player counters coherent (seed %i)', (seed) => {
    const config: MatchConfig = {
      seed,
      localPlayer: 0,
      checksums: true,
      width: 144,
      height: 144,
      players: [
        { name: 'ALPHA', team: 0, isBot: true, difficulty: 'normal' },
        { name: 'BRAVO', team: 0, isBot: true, difficulty: 'hard' },
        { name: 'CHARLIE', team: 0, isBot: true, difficulty: 'easy' },
        { name: 'DELTA', team: 1, isBot: true, difficulty: 'normal' },
        { name: 'ECHO', team: 1, isBot: true, difficulty: 'hard' },
        { name: 'FOXTROT', team: 1, isBot: true, difficulty: 'easy' },
      ],
    };
    const game = new Game(config);
    for (let tick = 0; tick < 6000; tick++) {
      game.step([]);
      if (tick % 500 !== 0) continue;

      const seenUnits = new Set<number>();
      for (const entity of game.units) {
        expect(seenUnits.has(entity), `duplicate unit ${entity} at tick ${game.tick}`).toBe(false);
        seenUnits.add(entity);
        const unit = game.getUnit(entity)!;
        const health = game.getHealth(entity);
        const transform = game.getTransform(entity);
        expect(health, `unit ${entity} health`).toBeDefined();
        expect(transform, `unit ${entity} transform`).toBeDefined();
        expect(Number.isFinite(health!.hp), `unit ${entity} hp`).toBe(true);
        expect(health!.hp).toBeGreaterThan(0);
        expect(Number.isFinite(transform!.x), `unit ${entity} x`).toBe(true);
        expect(Number.isFinite(transform!.z), `unit ${entity} z`).toBe(true);
        expect(unit.pathIndex).toBeGreaterThanOrEqual(0);
        expect(unit.pathIndex).toBeLessThanOrEqual(unit.path.length);
        if (unit.toCell >= 0) {
          expect(unit.toCell).toBeLessThan(game.map.cellCount);
        }
      }

      const seenBuildings = new Set<number>();
      for (const entity of game.buildings) {
        expect(
          seenBuildings.has(entity),
          `duplicate building ${entity} at tick ${game.tick}`,
        ).toBe(false);
        seenBuildings.add(entity);
        const building = game.getBuilding(entity)!;
        const health = game.getHealth(entity);
        expect(health, `building ${entity} health`).toBeDefined();
        expect(health!.hp).toBeGreaterThan(0);
        expect(building.progress).toBeGreaterThanOrEqual(0);
        expect(building.progress).toBeLessThanOrEqual(1);
      }

      for (const player of game.players) {
        const liveUnits = game.units.filter(
          (entity) => game.getOwner(entity) === player.id,
        ).length;
        const startedBuildings = game.buildings.filter((entity) => {
          const building = game.getBuilding(entity);
          return game.getOwner(entity) === player.id && !!building?.started;
        }).length;
        expect(player.unitCount, `player ${player.id} unit count`).toBe(liveUnits);
        expect(player.buildingCount, `player ${player.id} building count`).toBe(
          startedBuildings,
        );
        expect(player.assets, `player ${player.id} assets`).toBe(
          liveUnits + startedBuildings,
        );
        expect(Number.isFinite(player.mass)).toBe(true);
        expect(Number.isFinite(player.energy)).toBe(true);
      }
    }

    expect(
      game.players.some(
        (player) =>
          player.stats.unitsBuilt > 0 &&
          player.stats.buildingsBuilt > 0,
      ),
    ).toBe(true);
  });
});
