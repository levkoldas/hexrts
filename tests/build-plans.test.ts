import { describe, expect, it } from 'vitest';
import { Game } from '../src/sim/game';
import { command, commander, engineer, findAnchor, freeGroundCells, passiveGame, spawn } from './helpers';

describe('shared unstarted build plans', () => {
  it('joins an unstarted site instead of creating duplicate plans', () => {
    const game = passiveGame(4432, 128, 128);
    const rig = commander(game);
    const eng = engineer(game)!;
    const target = findAnchor(game, 'wall', game.startCellForPlayer[0]!, 30);
    expect(target).toBeGreaterThanOrEqual(0);
    game.step([
      { player: 0, cmd: { t: 'build', builders: [rig], defId: 'wall', cell: target } },
      { player: 0, cmd: { t: 'build', builders: [eng], defId: 'wall', cell: target } },
    ]);
    const plans = game.buildings.filter(
      (e) => game.getBuilding(e)?.defId === 'wall' && game.getBuilding(e)?.anchor === target,
    );
    expect(plans).toHaveLength(1);
    for (const builder of [rig, eng]) {
      const order = game.getUnit(builder)?.orders[0];
      expect(order?.kind === 'build' || order?.kind === 'assist').toBe(true);
      expect(order?.target).toBe(plans[0]);
    }
  });

  it('discards an unstarted plan joined by assist when a started site blocks it', () => {
    const game = passiveGame(4433, 128, 128);
    const target = findAnchor(game, 'wall', game.startCellForPlayer[0]!, 30);
    expect(target).toBeGreaterThanOrEqual(0);
    const plan = spawn(game).createBuilding(0, 'wall', target, false);
    expect(plan).toBeGreaterThan(0);
    expect(spawn(game).createBuilding(1, 'wall', target, true)).toBeGreaterThan(0);
    const builder = engineer(game)!;
    command(game, 0, { t: 'build', builders: [builder], defId: 'wall', cell: target });
    expect(game.getBuilding(plan)).toBeUndefined();
    expect(game.getUnit(builder)?.orders).toHaveLength(0);
  });

  it('lets teammates queue the same cell and gives it to the first builder to arrive', () => {
    const game = new Game({
      seed: 4431,
      localPlayer: 0,
      width: 128,
      height: 128,
      players: [
        { name: 'ALPHA', team: 0, isBot: false },
        { name: 'BETA', team: 0, isBot: false },
        { name: 'ENEMY', team: 1, isBot: false },
      ],
    });
    const start = game.startCellForPlayer[0];
    let target = -1;
    let spots: number[] = [];
    for (const cell of freeGroundCells(game, start!, 4, 40)) {
      if (!game.checkPlacement('wall', cell, 0).ok) continue;
      const near = freeGroundCells(game, cell, 35, 70);
      if (near.length >= 2) {
        target = cell;
        spots = near;
        break;
      }
    }
    expect(target).toBeGreaterThanOrEqual(0);
    const a = spawn(game).createUnit(0, 'engineer', spots[0]!);
    const b = spawn(game).createUnit(1, 'engineer', spots[1]!);
    expect(a).toBeGreaterThan(0);
    expect(b).toBeGreaterThan(0);

    game.step([
      { player: 0, cmd: { t: 'build', builders: [a], defId: 'wall', cell: target } },
      { player: 1, cmd: { t: 'build', builders: [b], defId: 'wall', cell: target } },
    ]);
    const blueprints = game.buildings.filter((e) => game.getBuilding(e)?.defId === 'wall');
    expect(blueprints.length).toBe(2);
    expect(blueprints.every((e) => !game.getBuilding(e)!.started)).toBe(true);

    for (let i = 0; i < 1200; i++) {
      game.players[0]!.mass = 30000;
      game.players[0]!.energy = 30000;
      game.players[1]!.mass = 30000;
      game.players[1]!.energy = 30000;
      game.step([]);
    }
    const built = game.buildings.filter((e) => game.getBuilding(e)?.defId === 'wall');
    expect(built.length).toBe(1);
    expect(game.getBuilding(built[0]!)!.active).toBe(true);
  });

  it('selects T1 or T2 extractors by selected constructor tier', () => {
    const game = passiveGame(4433, 128, 128);
    let massCell = -1;
    for (let cell = 0; cell < game.map.cellCount && massCell < 0; cell++) {
      if (game.map.mass[cell]! > 0 && game.checkPlacement('mex', cell, 0).ok) massCell = cell;
    }
    expect(massCell).toBeGreaterThanOrEqual(0);
    const t1 = game.units.find(
      (e) => game.getOwner(e) === 0 && game.getUnit(e)?.def.id === 'commander',
    )!;
    const t2 = spawn(game).createUnit(
      0,
      'engineer2',
      freeGroundCells(game, game.startCellForPlayer[0]!, 2, 18)[0]!,
    );
    expect(t2).toBeGreaterThan(0);

    expect(game.extractorBuildGroups([t1], massCell, 0).map((g) => g.defId)).toEqual([
      'mex',
    ]);
    expect(game.extractorBuildGroups([t2], massCell, 0).map((g) => g.defId)).toEqual([
      'mex2',
    ]);
    expect(
      game.extractorBuildGroups([t1, t2], massCell, 0).map((g) => g.defId),
    ).toEqual(['mex', 'mex2']);
    expect(game.extractorBuildGroups([t1], game.startCellForPlayer[0]!, 0)).toEqual([]);
  });

  it('allows a T2 extractor directly on a deposit with no T1 extractor', () => {
    const game = passiveGame(4432, 128, 128);
    let massCell = -1;
    for (let cell = 0; cell < game.map.cellCount && massCell < 0; cell++) {
      if (game.map.mass[cell]! <= 0) continue;
      if (game.checkPlacement('mex2', cell, 0).ok) massCell = cell;
    }
    expect(massCell).toBeGreaterThanOrEqual(0);
    expect(
      game.buildings.some((e) => game.getBuilding(e)?.defId === 'mex'),
    ).toBe(false);
    const field = spawn(game).createUnit(
      0,
      'engineer2',
      freeGroundCells(game, game.startCellForPlayer[0]!, 2, 20)[0]!,
    );
    expect(field).toBeGreaterThan(0);
    command(game, 0, { t: 'build', builders: [field], defId: 'mex2', cell: massCell });
    expect(
      game.buildings.filter((e) => game.getBuilding(e)?.defId === 'mex2'),
    ).toHaveLength(1);
  });
});
