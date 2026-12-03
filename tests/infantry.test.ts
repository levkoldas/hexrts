import { describe, expect, it } from 'vitest';
import {
  advanceUntil,
  command,
  commander,
  passiveGame,
  spawn,
} from './helpers';

describe('rifle squad movement', () => {
  it('crosses a friendly vehicle hex without stopping on it', () => {
    const game = passiveGame(9911, 128, 128);
    const rig = commander(game);
    const rigCell = game.getCell(rig);
    let center = -1;
    for (let cell = 0; cell < game.map.cellCount && center < 0; cell++) {
      const d = Math.hypot(
        game.map.centerX(cell) - game.map.centerX(rigCell),
        game.map.centerZ(cell) - game.map.centerZ(rigCell),
      );
      if (d < 6 || d > 30 || !game.map.isGroundPassable(cell)) continue;
      const neighbors: number[] = [];
      const count = game.map.neighborsOf(cell, neighbors);
      if (count !== 6 || neighbors.some((n) => !game.map.isGroundPassable(n))) continue;
      center = cell;
    }
    expect(center).toBeGreaterThanOrEqual(0);
    const tank = spawn(game).createUnit(0, 'tank', center);
    expect(tank).toBeGreaterThan(0);
    const tankCells = new Set(game.getUnit(tank)!.cells);
    const neighbors: number[] = [];
    game.map.neighborsOf(center, neighbors);
    const free = neighbors.filter((cell) => !tankCells.has(cell) && game.isCellFree(cell));
    expect(free.length).toBeGreaterThanOrEqual(2);
    const entry = free[0]!;
    const exit = free[free.length - 1]!;
    const rifle = spawn(game).createUnit(0, 'infantry', entry);
    expect(rifle).toBeGreaterThan(0);

    // Seal the rest of the map so the only route from entry to exit crosses
    // the tank's anchor. This replaces the old one-cell wall corridor, whose
    // compact building plots no longer fit around a single hex.
    const keep = new Set([center, entry, exit]);
    const blocked: number[] = [];
    for (let cell = 0; cell < game.map.cellCount; cell++) {
      if (!keep.has(cell)) blocked.push(cell);
    }
    game.map.setBlocked(blocked, 'land', true);

    command(game, 0, { t: 'move', units: [rifle], cell: exit });
    expect(advanceUntil(game, () => game.getCell(rifle) === exit, 3000)).toBe(true);
    expect(game.getCell(tank)).toBe(center);
    expect(game.getCell(rifle)).not.toBe(center);
  });

  it('cannot end an order on an occupied vehicle hex', () => {
    const game = passiveGame(9912, 128, 128);
    const rig = commander(game);
    const center = game.getCell(rig);
    let tankCell = -1;
    for (let cell = 0; cell < game.map.cellCount; cell++) {
      const d = Math.hypot(
        game.map.centerX(cell) - game.map.centerX(center),
        game.map.centerZ(cell) - game.map.centerZ(center),
      );
      if (d < 6 || d > 24 || !game.map.isGroundPassable(cell)) continue;
      if (!game.isCellFree(cell)) continue;
      tankCell = cell;
      break;
    }
    expect(tankCell).toBeGreaterThanOrEqual(0);
    const tank = spawn(game).createUnit(0, 'tank', tankCell);
    expect(tank).toBeGreaterThan(0);
    const occupied = new Set(game.getUnit(tank)!.cells);
    let rifleCell = -1;
    for (let radius = 1; radius <= 8 && rifleCell < 0; radius++) {
      game.map.forEachInRingCells(game.getCell(tank), radius, (cell) => {
        if (rifleCell >= 0) return;
        if (occupied.has(cell) || !game.isCellFree(cell) || !game.map.isGroundPassable(cell)) return;
        rifleCell = cell;
      });
    }
    expect(rifleCell).toBeGreaterThanOrEqual(0);
    const rifle = spawn(game).createUnit(0, 'infantry', rifleCell);
    expect(rifle).toBeGreaterThan(0);
    command(game, 0, { t: 'move', units: [rifle], cell: game.getCell(tank) });
    for (let i = 0; i < 600; i++) game.step([]);
    expect(game.getCell(rifle)).not.toBe(game.getCell(tank));
  });
});
