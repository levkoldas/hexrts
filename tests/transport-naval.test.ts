import { describe, expect, it } from 'vitest';
import { BUILDING_DEFS, UNIT_DEFS, builderCanConstruct } from '../src/sim/defs';
import type { Entity } from '../src/sim/ecs';
import type { Game } from '../src/sim/game';
import type { PlayerCommand } from '../src/sim/types';
import {
  UNIT_MODEL_IDS,
  BUILDING_MODEL_IDS,
  unitModel,
  type ModelDef,
} from '../src/render/models';
import {
  advanceUntil,
  command,
  commander,
  engineer,
  freeGroundCells,
  kill,
  modelContentKey,
  ownBuildings,
  passiveGame,
  silenceUnitVision,
  spawn,
} from './helpers';

function expectDistinctModels(ids: readonly string[], model: (id: string) => ModelDef): void {
  const signatures = ids.map((id) => modelContentKey(model(id)));
  expect(new Set(signatures).size).toBe(ids.length);
  for (let i = 0; i < signatures.length; i++) {
    for (let j = i + 1; j < signatures.length; j++) {
      expect(signatures[i], `${ids[i]} vs ${ids[j]}`).not.toBe(signatures[j]);
    }
  }
}

function waterCells(game: Game): number[] {
  const cells: number[] = [];
  for (let cell = 0; cell < game.map.cellCount; cell++) {
    if (game.map.isWater(cell) && game.isCellFree(cell, 'water')) cells.push(cell);
  }
  return cells;
}

function placeWaterUnit(game: Game, defId: string): { entity: Entity; cell: number } {
  for (const cell of waterCells(game)) {
    const entity = spawn(game).createUnit(0, defId, cell);
    if (entity > 0) return { entity, cell };
  }
  throw new Error(`no water cell for ${defId}`);
}

describe('air transports', () => {
  it('loads one unit into a T1 transport and unloads it', () => {
    const game = passiveGame(7711, 128, 128);
    const cells = freeGroundCells(game, game.getCell(commander(game)), 4, 28);
    const transport = spawn(game).createUnit(0, 'transport1', cells[0]!);
    const cargo = spawn(game).createUnit(0, 'infantry', cells[1]!);
    expect(transport).toBeGreaterThan(0);
    expect(cargo).toBeGreaterThan(0);
    command(game, 0, { t: 'load', transports: [transport], units: [cargo] });
    expect(
      advanceUntil(game, () => (game.getUnit(transport)?.cargo.length ?? 0) === 1, 4000),
    ).toBe(true);
    expect(game.getUnit(cargo)?.transport).toBe(transport);
    expect(game.getCell(cargo)).toBe(-1);
    command(game, 0, { t: 'unload', transports: [transport], cell: -1 });
    expect(game.getUnit(transport)?.orders.some((order) => order.kind === 'unload')).toBe(false);
    command(game, 0, { t: 'unload', transports: [transport], cell: cells[2]! });
    expect(
      advanceUntil(game, () => (game.getUnit(cargo)?.transport ?? 0) === 0, 4000),
    ).toBe(true);
    expect(game.getUnit(transport)?.cargo.length).toBe(0);
    expect(game.getCell(cargo)).toBeGreaterThanOrEqual(0);
  });

  it('does not queue more cargo slots than a transport can carry', () => {
    const game = passiveGame(7723, 128, 128);
    const cells = freeGroundCells(game, game.getCell(commander(game)), 4, 32);
    const transport = spawn(game).createUnit(0, 'transport2', cells[0]!);
    const tanks: Entity[] = [];
    for (let i = 0; i < 4; i++) {
      const tank = spawn(game).createUnit(0, 'tank', cells[5 + i]!);
      expect(tank).toBeGreaterThan(0);
      tanks.push(tank);
    }
    game.step([
      { player: 0, cmd: { t: 'load', transports: [transport], units: tanks.slice(0, 2) } },
      {
        player: 0,
        cmd: { t: 'load', transports: [transport], units: tanks.slice(2), queue: true },
      },
    ]);
    const transportUnit = game.getUnit(transport)!;
    expect(transportUnit.orders.filter((order) => order.kind === 'load')).toHaveLength(2);
    for (const tank of tanks.slice(2)) {
      expect(game.getUnit(tank)?.orders).toHaveLength(0);
    }
  });

  it('lets a replace-style load command replace pending cargo orders', () => {
    const game = passiveGame(7725, 128, 128);
    const cells = freeGroundCells(game, game.getCell(commander(game)), 4, 24);
    const transport = spawn(game).createUnit(0, 'transport1', cells[0]!);
    const first = spawn(game).createUnit(0, 'engineer', cells[1]!);
    const second = spawn(game).createUnit(0, 'engineer', cells[2]!);
    command(game, 0, { t: 'load', transports: [transport], units: [first] });
    expect(game.getUnit(transport)?.orders[0]?.target).toBe(first);
    command(game, 0, { t: 'load', transports: [transport], units: [second] });
    expect(game.getUnit(transport)?.orders[0]?.target).toBe(second);
  });

  it('reserves a cargo unit for only one transport load', () => {
    const game = passiveGame(7724, 128, 128);
    const cells = freeGroundCells(game, game.getCell(commander(game)), 4, 32);
    const first = spawn(game).createUnit(0, 'transport2', cells[0]!);
    const second = spawn(game).createUnit(0, 'transport2', cells[1]!);
    const cargo = spawn(game).createUnit(0, 'infantry', cells[5]!);
    game.step([
      { player: 0, cmd: { t: 'load', transports: [first], units: [cargo] } },
      { player: 0, cmd: { t: 'load', transports: [second], units: [cargo] } },
    ]);
    const loadOrders = [first, second]
      .flatMap((entity) => game.getUnit(entity)!.orders)
      .filter((order) => order.kind === 'load' && order.target === cargo);
    expect(loadOrders).toHaveLength(1);
  });

  it('replaces stale load orders on every selected transport', () => {
    const game = passiveGame(9001, 128, 128);
    const cells = freeGroundCells(game, game.getCell(commander(game)), 5, 32);
    const first = spawn(game).createUnit(0, 'transport2', cells[0]!);
    const second = spawn(game).createUnit(0, 'transport2', cells[5]!);
    const cargo = Array.from({ length: 4 }, (_, index) =>
      spawn(game).createUnit(0, 'infantry', cells[8 + index]!),
    );
    command(game, 0, { t: 'load', transports: [first], units: cargo });
    command(game, 0, { t: 'load', transports: [second, first], units: cargo });

    const targets = [first, second].flatMap((transport) =>
      (game.getUnit(transport)?.orders ?? [])
        .filter((order) => order.kind === 'load')
        .map((order) => order.target),
    );
    expect(targets).toHaveLength(4);
    expect(new Set(targets).size).toBe(targets.length);
  });

  it('skips a full transport queue without reserving cargo from an empty one', () => {
    const game = passiveGame(9002, 128, 128);
    const cells = freeGroundCells(game, game.getCell(commander(game)), 5, 32);
    const full = spawn(game).createUnit(0, 'transport1', cells[0]!);
    const spare = spawn(game).createUnit(0, 'transport1', cells[5]!);
    const cargo = spawn(game).createUnit(0, 'infantry', cells[8]!);
    const goal = freeGroundCells(game, game.getCell(commander(game)), 1, 40).find(
      (cell) => cell > 500,
    )!;
    const commands: PlayerCommand[] = Array.from({ length: 40 }, () => ({
      player: 0,
      cmd: { t: 'move', units: [full], cell: goal, queue: true },
    }));
    commands.push({
      player: 0,
      cmd: { t: 'load', transports: [full, spare], units: [cargo], queue: true },
    });
    game.step(commands);

    expect(game.getUnit(full)?.orders.length).toBe(32);
    expect(
      game.getUnit(spare)?.orders.some(
        (order) => order.kind === 'load' && order.target === cargo,
      ),
    ).toBe(true);
  });

  it('carries multiple infantry in the T2 transport', () => {
    const game = passiveGame(7722, 128, 128);
    const cells = freeGroundCells(game, game.getCell(commander(game)), 4, 32);
    const transport = spawn(game).createUnit(0, 'transport2', cells[0]!);
    const cargo: Entity[] = [];
    for (let i = 0; i < 4; i++) {
      const entity = spawn(game).createUnit(0, 'infantry', cells[5 + i]!);
      expect(entity).toBeGreaterThan(0);
      cargo.push(entity);
    }
    command(game, 0, { t: 'load', transports: [transport], units: cargo });
    expect(
      advanceUntil(game, () => (game.getUnit(transport)?.cargo.length ?? 0) === 4, 8000),
    ).toBe(true);
    expect(UNIT_DEFS['transport2']!.transportCapacity).toBe(4);
    expect(cargo.every((e) => game.getUnit(e)?.transport === transport)).toBe(true);
    command(game, 0, { t: 'unload', transports: [transport], cell: cells[5]! });
    expect(
      advanceUntil(game, () => (game.getUnit(transport)?.cargo.length ?? 0) === 0, 4000),
    ).toBe(true);
    expect(cargo.every((e) => (game.getUnit(e)?.transport ?? 0) === 0)).toBe(true);
    expect(new Set(cargo.map((e) => game.getCell(e))).size).toBe(4);
  });

  it('limits T2 transport cargo by vehicle slot size', () => {
    const game = passiveGame(7755, 128, 128);
    const cells = freeGroundCells(game, game.getCell(commander(game)), 4, 30);
    const transport = spawn(game).createUnit(0, 'transport2', cells[0]!);
    const cargo: Entity[] = [];
    for (let i = 0; i < 3; i++) {
      const entity = spawn(game).createUnit(0, 'tank', cells[5 + i]!);
      expect(entity).toBeGreaterThan(0);
      cargo.push(entity);
    }
    command(game, 0, { t: 'load', transports: [transport], units: cargo });
    expect(
      advanceUntil(game, () => (game.getUnit(transport)?.cargo.length ?? 0) === 2, 8000),
    ).toBe(true);
    expect(game.getUnit(transport)?.cargo.length).toBe(2);
    for (let i = 0; i < 200; i++) game.step([]);
    expect(game.getUnit(transport)?.cargo.length).toBe(2);
    expect(game.getUnit(cargo[2]!)?.transport).toBe(0);
  });

  it('destroys carried cargo with the transport', () => {
    const game = passiveGame(7744, 128, 128);
    const cells = freeGroundCells(game, game.getCell(commander(game)), 4, 24);
    const transport = spawn(game).createUnit(0, 'transport1', cells[0]!);
    const cargo = spawn(game).createUnit(0, 'infantry', cells[1]!);
    command(game, 0, { t: 'load', transports: [transport], units: [cargo] });
    expect(
      advanceUntil(game, () => (game.getUnit(transport)?.cargo.length ?? 0) === 1, 4000),
    ).toBe(true);
    kill(game, transport);
    for (let i = 0; i < 5; i++) game.step([]);
    expect(game.isAlive(transport)).toBe(false);
    expect(game.isAlive(cargo)).toBe(false);
  });

  it('credits carried cargo kills to the transport attacker', () => {
    const game = passiveGame(7746, 128, 128);
    silenceUnitVision(game);
    const cells = freeGroundCells(game, game.getCell(commander(game)), 4, 24);
    const transport = spawn(game).createUnit(0, 'transport1', cells[0]!);
    const cargo = spawn(game).createUnit(0, 'infantry', cells[1]!);
    const cargoHealth = game.getHealth(cargo)!;
    cargoHealth.hp -= 10;
    cargoHealth.lastAttacker = 0;
    command(game, 0, { t: 'load', transports: [transport], units: [cargo] });
    expect(
      advanceUntil(game, () => (game.getUnit(transport)?.cargo.length ?? 0) === 1, 4000),
    ).toBe(true);
    kill(game, transport, 1);
    for (let i = 0; i < 5; i++) game.step([]);
    expect(game.isAlive(transport)).toBe(false);
    expect(game.isAlive(cargo)).toBe(false);
    expect(game.players[0]!.stats.kills).toBe(0);
    expect(game.players[1]!.stats.kills).toBe(2);
  });

  it('cleans up cargo that precedes its transport in unit order', () => {
    const game = passiveGame(7745, 128, 128);
    const cells = freeGroundCells(game, game.getCell(commander(game)), 4, 24);
    const cargo = spawn(game).createUnit(0, 'infantry', cells[1]!);
    const transport = spawn(game).createUnit(0, 'transport1', cells[0]!);
    expect(cargo).toBeGreaterThan(0);
    expect(transport).toBeGreaterThan(0);
    command(game, 0, { t: 'load', transports: [transport], units: [cargo] });
    expect(
      advanceUntil(game, () => (game.getUnit(transport)?.cargo.length ?? 0) === 1, 4000),
    ).toBe(true);

    kill(game, transport);
    for (let i = 0; i < 5; i++) game.step([]);

    expect(game.isAlive(transport)).toBe(false);
    expect(game.isAlive(cargo)).toBe(false);
    expect(game.units).not.toContain(cargo);
  });

  it('rejects non-ground cargo and oversized command units', () => {
    const game = passiveGame(7733, 128, 128);
    const cells = freeGroundCells(game, game.getCell(commander(game)), 4, 24);
    const transport = spawn(game).createUnit(0, 'transport1', cells[0]!);
    const rig = commander(game);
    const tank = spawn(game).createUnit(0, 'tank', cells[1]!);
    command(game, 0, { t: 'load', transports: [transport], units: [rig, tank] });
    for (let i = 0; i < 120; i++) game.step([]);
    expect(game.getUnit(transport)?.cargo.length).toBe(0);
  });
});

describe('naval constructors and water structures', () => {
  it('gates specialized water structures to naval constructors', () => {
    const game = passiveGame(8801, 128, 128);
    game.players[0]!.mass = 30000;
    game.players[0]!.energy = 30000;
    const landBuilder = engineer(game)!;
    const naval = placeWaterUnit(game, 'navalEngineer');
    const water = waterCells(game).find(
      (cell) => game.checkPlacement('tidal', cell, 0).ok,
    );
    expect(water).toBeDefined();
    const before = ownBuildings(game, 0).length;
    command(game, 0, { t: 'build', builders: [landBuilder], defId: 'tidal', cell: water! });
    expect(ownBuildings(game, 0).length).toBe(before);
    command(game, 0, { t: 'build', builders: [naval.entity], defId: 'tidal', cell: water! });
    expect(ownBuildings(game, 0).length).toBe(before + 1);
    expect(builderCanConstruct(BUILDING_DEFS['factory']!, 1, 'water')).toBe(true);
    expect(builderCanConstruct(BUILDING_DEFS['tidal2']!, 1, 'water')).toBe(false);
    expect(builderCanConstruct(BUILDING_DEFS['tidal2']!, 2, 'water')).toBe(true);
    expect(builderCanConstruct(BUILDING_DEFS['tidal']!, 2, 'ground')).toBe(false);
    expect(builderCanConstruct(BUILDING_DEFS['navalyard']!, 1, 'ground')).toBe(true);
    expect(builderCanConstruct(BUILDING_DEFS['navalyard']!, 1, 'water')).toBe(true);
    expect(builderCanConstruct(BUILDING_DEFS['navalyard2']!, 1, 'ground')).toBe(false);
    expect(builderCanConstruct(BUILDING_DEFS['navalyard2']!, 1, 'water')).toBe(true);
  });

  it('lets a ground constructor establish the first naval yard', () => {
    const game = passiveGame(8803, 128, 128);
    game.players[0]!.mass = 30000;
    game.players[0]!.energy = 30000;
    const builder = engineer(game)!;
    const water = waterCells(game).find(
      (cell) => game.checkPlacement('navalyard', cell, 0).ok,
    );
    expect(water).toBeDefined();
    const before = ownBuildings(game, 0).length;
    command(game, 0, { t: 'build', builders: [builder], defId: 'navalyard', cell: water! });
    expect(ownBuildings(game, 0).length).toBe(before + 1);
    const yard = ownBuildings(game, 0).find((e) => game.getBuilding(e)?.defId === 'navalyard');
    expect(yard).toBeDefined();
    expect(advanceUntil(game, () => game.getBuilding(yard!)?.active === true, 4000)).toBe(true);
  });

  it('repairs nearby ships with a fleet support structure', () => {
    const game = passiveGame(8802, 128, 128);
    const enemyPositions = game.units
      .filter((e) => game.getOwner(e) === 1)
      .map((e) => game.getTransform(e)!);
    let buoyCell = -1;
    let bestDistance = -1;
    for (const cell of waterCells(game)) {
      if (!game.checkPlacement('repairBuoy', cell, 0).ok) continue;
      const x = game.map.centerX(cell);
      const z = game.map.centerZ(cell);
      const distance = Math.min(
        ...enemyPositions.map((tr) => Math.hypot(tr.x - x, tr.z - z)),
      );
      if (distance > bestDistance) {
        bestDistance = distance;
        buoyCell = cell;
      }
    }
    expect(buoyCell).toBeGreaterThanOrEqual(0);
    const buoyEntity = spawn(game).createBuilding(0, 'repairBuoy', buoyCell, true);
    expect(buoyEntity).toBeGreaterThan(0);
    const buoy = { entity: buoyEntity, cell: buoyCell };
    expect(game.getBuilding(buoy.entity)?.active).toBe(true);
    const buoyPos = {
      x: game.map.centerX(buoy.cell),
      z: game.map.centerZ(buoy.cell),
    };
    let shipCell = -1;
    for (const cell of waterCells(game)) {
      const d = Math.hypot(game.map.centerX(cell) - buoyPos.x, game.map.centerZ(cell) - buoyPos.z);
      if (d > 2 && d < 16 && game.isCellFree(cell, 'water')) {
        shipCell = cell;
        break;
      }
    }
    expect(shipCell).toBeGreaterThanOrEqual(0);
    const ship = spawn(game).createUnit(0, 'gunboat', shipCell);
    expect(ship).toBeGreaterThan(0);
    const health = game.getHealth(ship)!;
    health.hp = health.maxHp - 40;
    const before = health.hp;
    const aura = BUILDING_DEFS['repairBuoy']!.repairAura!;
    let farCell = -1;
    for (const cell of waterCells(game)) {
      const d = Math.hypot(game.map.centerX(cell) - buoyPos.x, game.map.centerZ(cell) - buoyPos.z);
      if (d > aura.radius + 2 && game.isCellFree(cell, 'water')) {
        farCell = cell;
        break;
      }
    }
    expect(farCell).toBeGreaterThanOrEqual(0);
    const farShip = spawn(game).createUnit(0, 'gunboat', farCell);
    expect(farShip).toBeGreaterThan(0);
    const farHealth = game.getHealth(farShip)!;
    farHealth.hp = farHealth.maxHp - 40;
    const farBefore = farHealth.hp;
    for (let i = 0; i < 30; i++) game.step([]);
    expect(game.getHealth(ship)!.hp).toBeGreaterThan(before);
    expect(game.getHealth(farShip)!.hp).toBe(farBefore);
  });

  it('defines distinct models for every new unit and structure', () => {
    const units = ['transport1', 'transport2', 'navalEngineer', 'navalEngineer2'] as const;
    const buildings = [
      'tidal',
      'tidal2',
      'sonar',
      'sonar2',
      'coastal',
      'coastal2',
      'repairBuoy',
      'repairDock',
    ] as const;
    for (const id of units) expect(UNIT_MODEL_IDS).toContain(id);
    for (const id of buildings) expect(BUILDING_MODEL_IDS).toContain(id);
    expectDistinctModels(units, unitModel);
    // Structure model uniqueness is covered globally by balance.test.ts.
  });
});
