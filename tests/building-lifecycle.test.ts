import { describe, expect, it } from 'vitest';
import { BUILDING_DEFS } from '../src/sim/defs';
import { DomainId } from '../src/sim/map';
import { TICK_DT } from '../src/sim/types';
import {
  advanceUntil,
  command,
  commander,
  findAnchor,
  freeGroundCells,
  kill,
  passiveGame,
  spawn,
} from './helpers';

describe('building lifecycle', () => {
  it('does not credit an attacker when a T1 is replaced by an upgrade', () => {
    const game = passiveGame(9904, 128, 128);
    const rig = commander(game);
    const mexCell = findAnchor(game, 'mex', game.getCell(rig), 16);
    expect(mexCell).toBeGreaterThanOrEqual(0);
    const mex = spawn(game).createBuilding(0, 'mex', mexCell, true);
    const fieldCell = freeGroundCells(game, mexCell, 1, 6)[0];
    const field = spawn(game).createUnit(0, 'engineer2', fieldCell!);
    expect(mex).toBeGreaterThan(0);
    expect(field).toBeGreaterThan(0);
    game.players[0]!.mass = 30000;
    game.players[0]!.energy = 30000;
    const kills = game.players[1]!.stats.kills;
    game.getHealth(mex)!.lastAttacker = 1;

    command(game, 0, { t: 'build', builders: [field], defId: 'mex2', cell: mexCell });
    const plan = game.buildings.find((e) => game.getBuilding(e)?.defId === 'mex2');
    expect(plan).toBeDefined();
    expect(
      advanceUntil(game, () => game.getBuilding(plan!)?.started === true, 2400),
    ).toBe(true);

    expect(game.getBuilding(mex)).toBeUndefined();
    expect(game.players[1]!.stats.kills).toBe(kills);
  });

  it('recycles a discarded repair plan into one active repair aura', () => {
    const game = passiveGame(9902, 128, 128);
    let planCell = -1;
    let shipCell = -1;
    const neighbors: number[] = [];
    for (let cell = 0; cell < game.map.cellCount && planCell < 0; cell++) {
      if (!game.checkPlacement('repairBuoy', cell, 0).ok) continue;
      const component = game.map.componentOf(DomainId.Water, cell);
      game.map.neighborsOf(cell, neighbors);
      for (const next of neighbors) {
        if (!game.map.isWaterPassableStatic(next) || !game.isCellFree(next, 'water')) continue;
        if (game.map.componentOf(DomainId.Water, next) !== component) continue;
        planCell = cell;
        shipCell = next;
        break;
      }
    }
    expect(planCell).toBeGreaterThanOrEqual(0);
    expect(shipCell).toBeGreaterThanOrEqual(0);
    const ship = spawn(game).createUnit(0, 'gunboat', shipCell);
    expect(ship).toBeGreaterThan(0);
    const plan = spawn(game).createBuilding(0, 'repairBuoy', planCell, false);
    expect(plan).toBeGreaterThan(0);
    command(game, 0, { t: 'selfDestruct', buildings: [plan] });
    const active = spawn(game).createBuilding(0, 'repairBuoy', planCell, true);
    expect(active).toBeGreaterThan(0);
    const health = game.getHealth(ship)!;
    health.hp = health.maxHp - 100;
    const before = health.hp;
    game.step([]);
    const aura = BUILDING_DEFS['repairBuoy']!.repairAura!;
    expect(health.hp - before).toBeCloseTo(aura.hpPerSecond * TICK_DT, 5);
  });

  it('invalidates cached owner and anchor queries when a building dies', () => {
    const game = passiveGame(9905, 128, 128);
    const rig = commander(game);
    const cell = findAnchor(game, 'wall', game.getCell(rig), 12);
    expect(cell).toBeGreaterThanOrEqual(0);
    const wall = spawn(game).createBuilding(0, 'wall', cell, true);

    // Prime both caches.
    expect(game.getOwner(wall)).toBe(0);
    expect(game.getCell(wall)).toBe(cell);
    expect(game.getOwner(wall)).toBe(0);
    expect(game.getCell(wall)).toBe(cell);

    kill(game, wall);
    game.step([]);

    expect(game.getOwner(wall)).toBe(-1);
    expect(game.getCell(wall)).toBe(-1);
  });

  it('removes a self-destructed building from the public building list', () => {
    const game = passiveGame(9901, 128, 128);
    const rig = commander(game);
    const cell = findAnchor(game, 'wall', game.getCell(rig), 12);
    expect(cell).toBeGreaterThanOrEqual(0);
    const wall = spawn(game).createBuilding(0, 'wall', cell, true);
    expect(wall).toBeGreaterThan(0);
    expect(game.buildings).toContain(wall);

    command(game, 0, { t: 'selfDestruct', buildings: [wall] });

    expect(game.getBuilding(wall)).toBeUndefined();
    expect(game.buildings).not.toContain(wall);
  });
});
