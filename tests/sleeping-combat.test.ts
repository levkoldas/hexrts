import { describe, expect, it } from 'vitest';
import { Game } from '../src/sim/game';
import { freeGroundCells, spawn } from './helpers';

describe('idle combat cadence', () => {
  it('wakes an idle armed unit when an enemy becomes visible', () => {
    const game = new Game({
      seed: 9905,
      localPlayer: 0,
      width: 128,
      height: 128,
      players: [
        { name: 'A', team: 0, isBot: false },
        { name: 'B', team: 1, isBot: false },
      ],
    });
    const start = game.startCellForPlayer[0];
    const stand = freeGroundCells(game, start!, 1, 8)[0]!;
    expect(stand).toBeGreaterThanOrEqual(0);
    const mover = spawn(game).createUnit(0, 'infantry', stand);
    expect(mover).toBeGreaterThan(0);
    for (let i = 0; i < 600; i++) game.step([]);

    const neighbors: number[] = [];
    game.map.neighborsOf(stand, neighbors);
    const target = neighbors.find((cell) => game.checkPlacement('wall', cell, 1).ok);
    expect(target).toBeDefined();
    const wall = spawn(game).createBuilding(1, 'wall', target!, true);
    expect(wall).toBeGreaterThan(0);
    const before = game.getHealth(wall)!.hp;
    let damaged = false;
    for (let i = 0; i < 600 && !damaged; i++) {
      game.step([]);
      damaged = game.getHealth(wall)!.hp < before;
    }
    expect(damaged).toBe(true);
  });
});
