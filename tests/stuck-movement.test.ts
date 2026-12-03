import { describe, expect, it } from 'vitest';
import { Game } from '../src/sim/game';
import { command, freeGroundCells, spawn } from './helpers';

describe('blocked ground movement', () => {
  it('repaths an ordered unit when its next path cell becomes blocked', () => {
    const game = new Game({
      seed: 9903,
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
    let target = -1;
    for (const cell of freeGroundCells(game, start!, 1, 90)) {
      const dq = game.map.cellQ[cell]! - game.map.cellQ[stand]!;
      const dr = game.map.cellRow[cell]! - game.map.cellRow[stand]!;
      if (((Math.abs(dq) + Math.abs(dr) + Math.abs(-dq - dr)) >> 1) > 18) {
        target = cell;
        break;
      }
    }
    expect(target).toBeGreaterThanOrEqual(0);
    command(game, 0, { t: 'move', units: [mover], cell: target });
    let blocked = -1;
    for (let i = 0; i < 20 && blocked < 0; i++) {
      game.step([]);
      const unit = game.getUnit(mover)!;
      blocked =
        unit.path.find(
          (cell, index) =>
            index >= 3 && cell !== stand && game.checkPlacement('wall', cell, 1).ok,
        ) ?? -1;
    }
    expect(blocked).toBeGreaterThanOrEqual(0);
    const wall = spawn(game).createBuilding(1, 'wall', blocked, true);
    expect(wall).toBeGreaterThan(0);

    let reached = false;
    for (let i = 0; i < 4000 && !reached; i++) {
      game.step([]);
      if (game.getCell(mover) === target) {
        reached = true;
        break;
      }
      const unit = game.getUnit(mover);
      if (!unit || unit.orders.length === 0) break;
    }
    expect(game.getCell(mover)).toBe(target);
    expect(reached).toBe(true);
  });
});
