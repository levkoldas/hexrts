import { describe, expect, it } from 'vitest';
import type { BuildingComp, Transform } from '../src/sim/components';
import type { Entity } from '../src/sim/ecs';
import {
  advanceUntil,
  command,
  findAnchor,
  freeGroundCells,
  passiveGame,
  spawn,
} from './helpers';

interface SimulationSeams {
  groundAt: Uint32Array;
  reservedGround: Uint32Array;
  findTargetForBuilding(self: Entity, b: BuildingComp, tr: Transform, owner: number): Entity;
  buildingCanAttack(b: BuildingComp, target: Entity, tr: Transform, owner: number): boolean;
}

describe('target retention under partial building visibility', () => {
  it('keeps a building lock when only a non-anchor footprint cell is visible', () => {
    const game = passiveGame(9184, 128, 128);
    const enemyAnchor = findAnchor(game, 'factory', game.startCellForPlayer[1]!, 30);
    expect(enemyAnchor).toBeGreaterThanOrEqual(0);
    const factory = spawn(game).createBuilding(1, 'factory', enemyAnchor, true);
    expect(factory).toBeGreaterThan(0);
    const factoryComp = game.getBuilding(factory)!;
    const visibleCell = factoryComp.cells.find((cell) => cell !== factoryComp.anchor);
    expect(visibleCell).toBeDefined();

    const turretCell = freeGroundCells(game, enemyAnchor, 6, 22).find((cell) => {
      if (!game.canPlaceStructure('turret', cell, 0)) return false;
      const dx = game.map.centerX(cell) - game.map.centerX(enemyAnchor);
      const dz = game.map.centerZ(cell) - game.map.centerZ(enemyAnchor);
      return Math.hypot(dx, dz) <= 24;
    });
    expect(turretCell).toBeDefined();
    const turret = spawn(game).createBuilding(0, 'turret', turretCell!, true);
    expect(turret).toBeGreaterThan(0);

    const player = game.players[0];
    player!.visible.fill(0);
    player!.visible[visibleCell!] = 1;

    const seams = game as unknown as SimulationSeams;
    const turretComp = game.getBuilding(turret)!;
    const turretTr = game.getTransform(turret)!;
    expect(seams.findTargetForBuilding(turret, turretComp, turretTr, 0)).toBe(factory);
    expect(seams.buildingCanAttack(turretComp, factory, turretTr, 0)).toBe(true);
  });
});

describe('loaded cargo target cleanup', () => {
  it('clears repair orders and cannot heal cargo inside a transport', () => {
    const game = passiveGame(9185, 128, 128);
    const cells = freeGroundCells(game, game.startCellForPlayer[0]!, 4, 16);
    const engineerCell = cells.find((cell) => game.isCellFree(cell));
    const tankCell = cells.find(
      (cell) => cell !== engineerCell && game.isCellFree(cell),
    );
    expect(engineerCell).toBeDefined();
    expect(tankCell).toBeDefined();

    const engineer = spawn(game).createUnit(0, 'engineer', engineerCell!);
    const tank = spawn(game).createUnit(0, 'infantry', tankCell!);
    const transport = spawn(game).createUnit(0, 'transport1', engineerCell!);
    expect(engineer).toBeGreaterThan(0);
    expect(tank).toBeGreaterThan(0);
    expect(transport).toBeGreaterThan(0);

    game.getHealth(tank)!.hp = 10;
    command(game, 0, { t: 'repair', builders: [engineer], target: tank });
    expect(
      game.getUnit(engineer)!.orders.some(
        (order) => order.kind === 'repair' && order.target === tank,
      ),
    ).toBe(true);
    command(game, 0, { t: 'load', transports: [transport], units: [tank] });
    expect(
      advanceUntil(
        game,
        () => (game.getUnit(transport)?.cargo.includes(tank) ?? false),
        2000,
      ),
    ).toBe(true);

    game.getHealth(tank)!.hp = 10;
    const engineerOrders = game.getUnit(engineer)!.orders;
    expect(engineerOrders.some((order) => order.target === tank)).toBe(false);
    for (let i = 0; i < 120; i++) game.step([]);
    expect(game.getHealth(tank)!.hp).toBe(10);
  });
});

describe('construction accounting', () => {
  it('does not charge for a replacement site that cannot start this tick', () => {
    const game = passiveGame(9186, 128, 128);
    const player = game.players[0];
    player!.mass = 20000;
    player!.energy = 20000;
    const anchor = findAnchor(game, 'mex', game.startCellForPlayer[0]!, 30);
    expect(anchor).toBeGreaterThanOrEqual(0);
    const mex = spawn(game).createBuilding(0, 'mex', anchor, true);
    expect(mex).toBeGreaterThan(0);
    const builderCell = freeGroundCells(game, anchor, 2, 6).find((cell) =>
      game.canPlaceStructure('wall', cell, 0),
    );
    expect(builderCell).toBeDefined();
    const builder = spawn(game).createUnit(0, 'engineer2', builderCell!);
    expect(builder).toBeGreaterThan(0);

    // Hold the builder so the plan survives its command tick unstarted; this
    // lets us inject the start failure before applyWork runs.
    game.getUnit(builder)!.workPaused = true;
    command(game, 0, { t: 'build', builders: [builder], defId: 'mex2', cell: anchor });
    const site = game.buildings.find((e) => game.getBuilding(e)?.defId === 'mex2');
    expect(site).toBeDefined();

    const seams = game as unknown as SimulationSeams;
    seams.reservedGround[anchor] = builder;
    game.getUnit(builder)!.workPaused = false;
    game.step([]);
    expect(game.getBuilding(site!)!.progress).toBe(0);
    expect(player!.massSpentTick).toBe(0);
    expect(player!.energySpentTick).toBe(0);

    seams.reservedGround[anchor] = 0;
    game.step([]);
    expect(game.getBuilding(site!)!.progress).toBeGreaterThan(0);
    expect(player!.massSpentTick).toBeGreaterThan(0);
  });
});
