import { describe, expect, it } from 'vitest';
import type { Entity } from '../src/sim/ecs';
import { BUILDING_DEFS, UNIT_DEFS } from '../src/sim/defs';
import { Game } from '../src/sim/game';
import { TICK_DT } from '../src/sim/types';
import { commander, freeGroundCells, passiveGame, spawn } from './helpers';

describe('repair economy', () => {
  it('charges only for hp actually healed when a shared budget overflows', () => {
    const game = passiveGame(9137, 128, 128);
    const target = spawn(
      game,
    ).createUnit(
      0,
      'tank',
      freeGroundCells(game, game.getCell(commander(game)), 4, 20)[0]!,
    );
    expect(target).toBeGreaterThan(0);
    const targetCell = game.getCell(target);
    const targetHealth = game.getHealth(target)!;
    targetHealth.hp = Math.floor(targetHealth.maxHp * 0.5);

    const neighbors: number[] = [];
    game.map.neighborsOf(targetCell, neighbors);
    const builders: Entity[] = [];
    for (const cell of neighbors) {
      if (!game.isCellFree(cell, 'ground')) continue;
      const builder = spawn(game).createUnit(0, 'engineer', cell);
      if (builder > 0) builders.push(builder);
      if (builders.length === 4) break;
    }
    expect(builders.length).toBeGreaterThanOrEqual(2);

    game.step([
      {
        player: 0,
        cmd: { t: 'repair', builders, target: target! },
      },
    ]);
    targetHealth.hp = Math.floor(targetHealth.maxHp * 0.5);

    const player = game.players[0]!;
    const def = UNIT_DEFS['tank']!;
    const massPerHp = (def.cost.mass / targetHealth.maxHp) * 0.5;
    const energyPerHp = (def.cost.energy / targetHealth.maxHp) * 0.5;
    // Size the budget below the combined demand so the shared fraction is 0.8
    // and the surplus intents are partially wasted.
    const missing = targetHealth.maxHp - targetHealth.hp;
    let demandMass = 0;
    let demandEnergy = 0;
    for (const builder of builders) {
      const unit = game.getUnit(builder)!;
      const amount = Math.min(55 * unit.buildPower * TICK_DT, missing);
      demandMass += amount * massPerHp;
      demandEnergy += amount * energyPerHp;
    }
    player.mass = Math.max(1, demandMass * 0.8);
    player.energy = Math.max(1, demandEnergy * 0.8);
    const before = targetHealth.hp;
    game.step([]);

    const healed = targetHealth.hp - before;
    expect(healed).toBeGreaterThan(0);
    expect(healed).toBeLessThan(missing);
    expect(player.massSpentTick).toBeGreaterThan(0);
    expect(player.energySpentTick).toBeGreaterThan(0);
    expect(player.massSpentTick).toBeCloseTo(massPerHp * healed, 6);
    expect(player.energySpentTick).toBeCloseTo(energyPerHp * healed, 6);
  });
  it('repairs allied ships but not enemy ships', () => {
    const game = new Game({
      seed: 9138,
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
    let buoyCell = -1;
    for (let cell = 0; cell < game.map.cellCount; cell++) {
      if (game.map.isWater(cell) && game.canPlaceStructure('repairBuoy', cell, 0)) {
        buoyCell = cell;
        break;
      }
    }
    expect(buoyCell).toBeGreaterThanOrEqual(0);
    const buoy = spawn(game).createBuilding(0, 'repairBuoy', buoyCell, true);
    expect(buoy).toBeGreaterThan(0);
    const radius = BUILDING_DEFS['repairBuoy']!.repairAura!.radius;
    const ships: Entity[] = [];
    game.map.forEachInRangeCells(buoyCell, 8, (cell) => {
      if (ships.length >= 2 || !game.map.isWater(cell) || !game.isCellFree(cell, 'water')) return;
      const ship = spawn(game).createUnit(ships.length === 0 ? 1 : 2, 'navalEngineer', cell);
      if (ship && Math.hypot(
        game.map.centerX(cell) - game.map.centerX(buoyCell),
        game.map.centerZ(cell) - game.map.centerZ(buoyCell),
      ) < radius - 2) {
        ships.push(ship);
      }
    });
    expect(ships).toHaveLength(2);
    const ally = game.getHealth(ships[0]!)!;
    const enemy = game.getHealth(ships[1]!)!;
    ally.hp = ally.maxHp * 0.5;
    enemy.hp = enemy.maxHp * 0.5;
    const allyBefore = ally.hp;
    const enemyBefore = enemy.hp;
    for (let i = 0; i < 20; i++) game.step([]);
    expect(ally.hp).toBeGreaterThan(allyBefore);
    expect(enemy.hp).toBeCloseTo(enemyBefore, 5);
  });
});