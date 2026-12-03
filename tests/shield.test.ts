import { describe, expect, it } from 'vitest';
import { BUILDING_DEFS } from '../src/sim/defs';
import { Game } from '../src/sim/game';
import {
  command,
  commander,
  freeGroundCells,
  passiveGame,
  spawn,
} from './helpers';

describe('shield coverage bookkeeping', () => {
  it('clears shield points after the projector is removed', () => {
    const game = passiveGame(4430, 128, 128);
    const rig = commander(game);
    const start = game.getCell(rig);
    const radius = BUILDING_DEFS['shield']!.shield!.radius;
    const shieldCell = freeGroundCells(game, start, 4, 20).find(
      (cell) => game.checkPlacement('shield', cell, 0).ok,
    );
    expect(shieldCell).toBeDefined();
    const shield = spawn(game).createBuilding(0, 'shield', shieldCell!, true);
    expect(shield).toBeGreaterThan(0);

    for (let i = 0; i < 12; i++) game.step([]);
    const health = game.getHealth(rig)!;
    expect(health.maxShield).toBeGreaterThan(0);
    health.shield = health.maxShield;
    const distance = Math.hypot(
      game.getTransform(rig)!.x - game.getTransform(shield)!.x,
      game.getTransform(rig)!.z - game.getTransform(shield)!.z,
    );
    expect(distance).toBeLessThan(radius);

    command(game, 0, { t: 'selfDestruct', buildings: [shield] });
    for (let i = 0; i < 8; i++) game.step([]);
    expect(game.getHealth(rig)!.maxShield).toBe(0);
    expect(game.getHealth(rig)!.shield).toBe(0);
  });

  it('lets a stronger overlapping projector override a weaker one', () => {
    const game = passiveGame(4431, 128, 128);
    const rig = commander(game);
    const start = game.getCell(rig);
    const sx = game.map.centerX(start);
    const sz = game.map.centerZ(start);
    const near = freeGroundCells(game, start, 4, 10).filter((cell) => {
      const d = Math.hypot(game.map.centerX(cell) - sx, game.map.centerZ(cell) - sz);
      return d < BUILDING_DEFS['shield']!.shield!.radius - 2;
    });
    const first = near.find((cell) => game.checkPlacement('shield', cell, 0).ok);
    expect(first).toBeDefined();
    const light = spawn(game).createBuilding(0, 'shield', first!, true);
    expect(light).toBeGreaterThan(0);
    const second = near.find(
      (cell) =>
        cell !== first &&
        game.checkPlacement('shield2', cell, 0).ok &&
        Math.hypot(
          game.map.centerX(cell) - game.getTransform(rig)!.x,
          game.map.centerZ(cell) - game.getTransform(rig)!.z,
        ) < BUILDING_DEFS['shield2']!.shield!.radius - 2,
    );
    expect(second).toBeDefined();
    const heavy = spawn(game).createBuilding(0, 'shield2', second!, true);
    expect(heavy).toBeGreaterThan(0);

    for (let i = 0; i < 12; i++) game.step([]);
    const health = game.getHealth(rig)!;
    expect(health.maxShield).toBe(BUILDING_DEFS['shield2']!.shield!.strength);
    expect(health.shieldRegen).toBe(BUILDING_DEFS['shield2']!.shield!.regen);

    command(game, 0, { t: 'selfDestruct', buildings: [heavy] });
    for (let i = 0; i < 12; i++) game.step([]);
    expect(game.getHealth(rig)!.maxShield).toBe(BUILDING_DEFS['shield']!.shield!.strength);
    expect(game.getHealth(rig)!.shieldRegen).toBe(BUILDING_DEFS['shield']!.shield!.regen);
  });

  it('covers allied units but not enemies', () => {
    const game = new Game({
      seed: 4432,
      localPlayer: 0,
      width: 128,
      height: 128,
      players: [
        { name: 'ALPHA', team: 0, isBot: false },
        { name: 'ALLY', team: 0, isBot: false },
        { name: 'ENEMY', team: 1, isBot: false },
        { name: 'ENEMY2', team: 1, isBot: false },
      ],
    });
    const center = game.getCell(commander(game, 0));
    const radius = BUILDING_DEFS['shield']!.shield!.radius;
    const shieldCell = freeGroundCells(game, center, 4, 30).find((cell) => {
      const d = Math.hypot(
        game.map.centerX(cell) - game.map.centerX(center),
        game.map.centerZ(cell) - game.map.centerZ(center),
      );
      return d < radius - 2 && game.checkPlacement('shield', cell, 0).ok;
    });
    expect(shieldCell).toBeDefined();
    const shield = spawn(game).createBuilding(0, 'shield', shieldCell!, true);
    expect(shield).toBeGreaterThan(0);
    const sx = game.map.centerX(shieldCell!);
    const sz = game.map.centerZ(shieldCell!);
    const candidates = freeGroundCells(game, shieldCell!, 2, 20).filter(
      (cell) =>
        Math.hypot(game.map.centerX(cell) - sx, game.map.centerZ(cell) - sz) < radius - 3,
    );
    expect(candidates.length).toBeGreaterThanOrEqual(2);
    const ally = spawn(game).createUnit(1, 'engineer', candidates[0]!);
    const enemy = spawn(game).createUnit(2, 'engineer', candidates[1]!);
    expect(ally).toBeGreaterThan(0);
    expect(enemy).toBeGreaterThan(0);

    for (let i = 0; i < 12; i++) game.step([]);
    expect(game.getHealth(ally)!.maxShield).toBeGreaterThan(0);
    expect(game.getHealth(enemy)!.maxShield).toBe(0);
  });
});