import { describe, expect, it } from 'vitest';
import { offsetDistance } from '../src/core/hex';
import {
  BUILDING_DEFS,
  CONVERTER_MIN_POWER_FRACTION,
  UNIT_DEFS,
} from '../src/sim/defs';
import type { Entity } from '../src/sim/ecs';
import type { Command } from '../src/sim/types';
import type { Game } from '../src/sim/game';
import {
  advanceUntil,
  command,
  commander,
  engineer,
  findAnchor,
  freeGroundCells,
  kill,
  ownBuildings,
  ownUnits,
  passiveGame,
  spawn,
} from './helpers';

function buildStructure(
  game: Game,
  player: number,
  defId: string,
  builder: Entity,
  maxRadius = 26,
): Entity | null {
  const anchor = findAnchor(game, defId, game.getCell(builder), maxRadius);
  if (anchor < 0) return null;
  const before = new Set(ownBuildings(game, player));
  command(game, player, {
    t: 'build',
    builders: [builder],
    defId,
    cell: anchor,
  } as Command);
  const site = ownBuildings(game, player).find((e) => !before.has(e));
  if (!site) return null;
  advanceUntil(game, () => game.getBuilding(site)?.active === true, 5000);
  return game.getBuilding(site)?.active ? site : null;
}

describe('continuous economy and construction', () => {
  it('builds a base and turns production structures into income', () => {
    const game = passiveGame(4242, 128, 128);
    game.players[0]!.mass = 20000;
    game.players[0]!.energy = 20000;
    const startMass = game.players[0]!.mass;
    const cmd = commander(game);

    const eng = engineer(game)!;
    const power = buildStructure(game, 0, 'power', eng);
    expect(power).not.toBeNull();
    const mex = buildStructure(game, 0, 'mex', eng);
    expect(mex).not.toBeNull();
    const factory = buildStructure(game, 0, 'factory', cmd);
    expect(factory).not.toBeNull();
    expect(game.players[0]!.mass).toBeLessThan(startMass);
    expect(game.getHealth(factory!)!.maxHp).toBe(BUILDING_DEFS['factory']!.hp);

    game.step([]);
    const player = game.players[0];
    expect(player!.incomeMass).toBeGreaterThan(0);
    expect(player!.incomeEnergy).toBeGreaterThan(0);
    expect(player!.mass).toBeLessThan(20000);
    expect(player!.massCap).toBeGreaterThanOrEqual(2500);
  });

  it('updates storage and income aggregates on completion and removal', () => {
    const game = passiveGame(9101, 128, 128);
    game.players[0]!.mass = 30000;
    game.players[0]!.energy = 30000;
    const rig = commander(game);
    const baseMassCap = game.players[0]!.massCap;
    const baseEnergyCap = game.players[0]!.energyCap;
    const baseEnergyIncome = game.players[0]!.incomeEnergy;
    const storage = buildStructure(game, 0, 'storage', rig);
    expect(storage).not.toBeNull();
    game.step([]);
    expect(game.players[0]!.massCap).toBe(baseMassCap + BUILDING_DEFS['storage']!.storage!);
    expect(game.players[0]!.energyCap).toBe(baseEnergyCap + BUILDING_DEFS['storage']!.storage!);
    expect(game.players[0]!.incomeEnergy).toBe(baseEnergyIncome + BUILDING_DEFS['storage']!.energyIncome!);
    command(game, 0, { t: 'selfDestruct', buildings: [storage!] });
    game.step([]);
    expect(game.players[0]!.massCap).toBe(baseMassCap);
    expect(game.players[0]!.energyCap).toBe(baseEnergyCap);
    expect(game.players[0]!.incomeEnergy).toBe(baseEnergyIncome);
  });

  it('keeps live unit and started-building counts in sync', () => {
    const game = passiveGame(9107, 128, 128);
    const p = game.players[0];
    const unitBase = p!.unitCount;
    const buildingBase = p!.buildingCount;
    const cell = freeGroundCells(game, game.startCellForPlayer[0]!, 2, 14).find((c) =>
      game.isCellFree(c),
    );
    expect(cell).toBeDefined();
    const unit = spawn(game).createUnit(0, 'infantry', cell!);
    expect(unit).toBeGreaterThan(0);
    expect(p!.unitCount).toBe(unitBase + 1);

    const anchor = findAnchor(game, 'wall', game.startCellForPlayer[0]!, 20);
    expect(anchor).toBeGreaterThanOrEqual(0);
    const building = spawn(game).createBuilding(0, 'wall', anchor, true);
    expect(building).toBeGreaterThan(0);
    expect(p!.buildingCount).toBe(buildingBase + 1);

    command(game, 0, { t: 'selfDestruct', buildings: [building] });
    game.step([]);
    expect(p!.buildingCount).toBe(buildingBase);

    kill(game, unit);
    game.step([]);
    expect(p!.unitCount).toBe(unitBase);
    expect(p!.unitCount).toBe(game.unitsOf(0).length);
    expect(p!.buildingCount).toBe(
      game.buildingsOf(0).filter((e) => game.getBuilding(e)?.started).length,
    );
  });

  it('follows production lists and tiered construction', () => {
    const game = passiveGame(6060, 128, 128);
    const p = game.players[0];
    p!.mass = 30000;
    p!.energy = 30000;
    const cmd = commander(game);
    const eng = engineer(game)!;
    expect(buildStructure(game, 0, 'power', eng)).not.toBeNull();
    const factory = buildStructure(game, 0, 'factory', cmd);
    expect(factory).not.toBeNull();

    // A T1 land factory does not list the T2 tank.
    command(game, 0, { t: 'produce', buildings: [factory!], defId: 'tank' });
    expect(game.getBuilding(factory!)!.queue).toHaveLength(0);

    // T1 factories list T1 combat units but no longer the Field Engineer.
    command(game, 0, { t: 'produce', buildings: [factory!], defId: 'buggy' });
    expect(game.getBuilding(factory!)!.queue).toHaveLength(1);
    command(game, 0, { t: 'cancelProduction', building: factory!, index: 0 });
    command(game, 0, { t: 'produce', buildings: [factory!], defId: 'engineer2' });
    expect(game.getBuilding(factory!)!.queue).toHaveLength(0);

    const field = spawn(game).createUnit(
      0,
      'engineer2',
      freeGroundCells(game, game.getCell(cmd), 3, 20)[0]!,
    );
    expect(field).toBeGreaterThan(0);

    const factory2Cell = findAnchor(game, 'factory2', game.getCell(field), 20);
    expect(factory2Cell).toBeGreaterThanOrEqual(0);
    const factory2 = spawn(game).createBuilding(0, 'factory2', factory2Cell, true);
    expect(factory2).toBeGreaterThan(0);
    command(game, 0, { t: 'produce', buildings: [factory2!], defId: 'engineer2' });
    expect(game.getBuilding(factory2!)!.queue).toHaveLength(1);
    command(game, 0, { t: 'cancelProduction', building: factory2!, index: 0 });
    command(game, 0, { t: 'produce', buildings: [factory2!], defId: 'tank' });
    expect(game.getBuilding(factory2!)!.queue).toHaveLength(1);

    for (let i = 0; i < 3000; i++) {
      p!.mass = 30000;
      p!.energy = 30000;
      game.step([]);
      if (ownUnits(game, 0).some((e) => game.getUnit(e)?.def.id === 'tank')) break;
    }
    expect(ownUnits(game, 0).some((e) => game.getUnit(e)?.def.id === 'tank')).toBe(true);
  });
});

describe('combat', () => {
  it('keeps target acquisition current across movement and death', () => {
    const game = passiveGame(8188, 128, 128);
    const rig = commander(game, 0);
    const originCell = game.getCell(rig);
    const near = freeGroundCells(game, originCell, 4, 7);
    expect(near.length).toBeGreaterThan(0);
    const target = spawn(game).createUnit(1, 'engineer', near[0]!);
    expect(target).toBeGreaterThan(0);
    game.getHealth(target)!.hp = 1_000_000;

    advanceUntil(game, () => game.getUnit(rig)?.target === target, 300);
    expect(game.getUnit(rig)?.target).toBe(target);

    const far = freeGroundCells(game, originCell, 9, 13).find((cell) => game.isCellFree(cell));
    expect(far).toBeDefined();
    command(game, 1, { t: 'move', units: [target], cell: far! });
    advanceUntil(game, () => game.getCell(target) === far, 1200);
    expect(game.getCell(target)).toBe(far);
    advanceUntil(game, () => game.getUnit(rig)?.target !== target, 300);
    expect(game.getUnit(rig)?.target).not.toBe(target);

    const back = freeGroundCells(game, originCell, 3, 8).find(
      (cell) => cell !== near[0] && game.isCellFree(cell),
    );
    expect(back).toBeDefined();
    command(game, 1, { t: 'move', units: [target], cell: back! });
    advanceUntil(game, () => game.getCell(target) === back, 1200);
    advanceUntil(game, () => game.getUnit(rig)?.target === target, 300);
    expect(game.getUnit(rig)?.target).toBe(target);

    kill(game, target);
    advanceUntil(game, () => game.getUnit(rig)?.target !== target, 300);
    expect(game.getUnit(rig)?.target).not.toBe(target);
  });

  it('applies the exact listed weapon damage', () => {
    const game = passiveGame(8184, 128, 128);
    const rig = commander(game, 0);
    let target = 0;
    for (const cell of freeGroundCells(game, game.getCell(rig), 2, 7)) {
      target = spawn(game).createUnit(1, 'heavy', cell);
      if (target) break;
    }
    expect(target).toBeGreaterThan(0);
    // Isolate the duel so support infantry cannot land the first hit.
    for (const e of game.units) {
      if (e === rig || e === target) continue;
      kill(game, e);
    }
    game.step([]);
    const before = game.getHealth(target)!.hp;
    command(game, 0, { t: 'attack', units: [rig], target });
    for (let i = 0; i < 180; i++) {
      game.step([]);
      const after = game.getHealth(target)!.hp;
      if (after < before) {
        expect(before - after).toBeCloseTo(UNIT_DEFS['commander']!.weapons[0]!.damage, 5);
        return;
      }
    }
    throw new Error('commander never fired');
  });

  it('auto-acquires nearby units and structures without a manual order', () => {
    const game = passiveGame(8182, 128, 128);
    const rig = commander(game, 0);
    const spots = freeGroundCells(game, game.getCell(rig), 3, 9);
    let targetUnit = 0;
    for (const cell of spots) {
      targetUnit = spawn(game).createUnit(1, 'infantry', cell);
      if (targetUnit) break;
    }
    expect(targetUnit).toBeGreaterThan(0);
    const targetHp = game.getHealth(targetUnit)!.hp;
    for (let i = 0; i < 180; i++) game.step([]);
    expect(game.getHealth(targetUnit)?.hp ?? 0).toBeLessThan(targetHp);

    const game2 = passiveGame(8183, 128, 128);
    const rig2 = commander(game2, 0);
    let wall = 0;
    for (const cell of freeGroundCells(game2, game2.getCell(rig2), 3, 9)) {
      if (!game2.checkPlacement('wall', cell).ok) continue;
      wall = spawn(game2).createBuilding(1, 'wall', cell, true);
      if (wall) break;
    }
    expect(wall).toBeGreaterThan(0);
    const wallHp = game2.getHealth(wall)!.hp;
    for (let i = 0; i < 180; i++) game2.step([]);
    expect(game2.getHealth(wall)?.hp ?? 0).toBeLessThan(wallHp);
  });

  it('resolves an attack with turret aim, projectiles and damage', () => {
    const game = passiveGame(8181, 128, 128);
    const start = game.startCellForPlayer[0];
    const free = freeGroundCells(game, start!, 10, 35);
    let a = -1;
    let b = -1;
    for (const cell of free) {
      if (a < 0) {
        a = cell;
        continue;
      }
      const d = Math.hypot(
        game.map.centerX(cell) - game.map.centerX(a),
        game.map.centerZ(cell) - game.map.centerZ(a),
      );
      if (d > 8 && d < 20) {
        b = cell;
        break;
      }
    }
    expect(a).toBeGreaterThanOrEqual(0);
    expect(b).toBeGreaterThanOrEqual(0);
    const seam = spawn(game);
    const tank = seam.createUnit(0, 'tank', a);
    const enemy = seam.createUnit(1, 'tank', b);
    expect(tank).toBeGreaterThan(0);
    expect(enemy).toBeGreaterThan(0);
    const shots: string[] = [];
    const impacts: string[] = [];
    game.onEvent((event) => {
      if (event.type === 'shot') shots.push(event.kind);
      if (event.type === 'impact') impacts.push('impact');
    });
    command(game, 0, { t: 'attack', units: [tank], target: enemy });
    for (let i = 0; i < 800; i++) {
      game.step([]);
      const h = game.getHealth(enemy);
      if (shots.length > 0 && impacts.length > 0 && (!h || h.hp < h.maxHp - 1)) break;
    }
    const health = game.getHealth(enemy);
    expect(health).toBeDefined();
    if (health) expect(health.hp).toBeLessThan(health.maxHp);
    expect(shots.length).toBeGreaterThan(0);
    expect(impacts.length).toBeGreaterThan(0);
    expect(shots.some((kind) => kind === 'shell' || kind === 'bullet' || kind === 'beam')).toBe(true);
  });
});
describe('tiered construction and queued logistics', () => {
  it('lets a T1 engineer start the advanced factories', () => {
    const game = passiveGame(9100, 128, 128);
    const rig = commander(game);
    const eng = engineer(game);
    expect(eng).toBeDefined();
    game.players[0]!.mass = 30000;
    game.players[0]!.energy = 30000;
    const anchor = findAnchor(game, 'factory2', game.getCell(rig), 20);
    expect(anchor).toBeGreaterThanOrEqual(0);
    const before = ownBuildings(game, 0).length;
    command(game, 0, { t: 'build', builders: [eng!], defId: 'factory2', cell: anchor });
    expect(ownBuildings(game, 0).length).toBe(before + 1);
  });

  it('requires a tier-2 engineer for advanced structures', () => {
    const game = passiveGame(9101, 128, 128);
    const rig = commander(game);
    const fieldCell = freeGroundCells(game, game.getCell(rig), 2, 10)[0];
    const field = spawn(game).createUnit(0, 'engineer2', fieldCell!);
    expect(field).toBeGreaterThan(0);
    expect(game.getUnit(field)?.builderTier).toBe(2);
    const radarAnchor = findAnchor(game, 'radar2', game.getCell(field), 20);
    expect(radarAnchor).toBeGreaterThanOrEqual(0);
    const before = ownBuildings(game).length;
    command(game, 0, { t: 'build', builders: [rig], defId: 'radar2', cell: radarAnchor });
    expect(ownBuildings(game).length).toBe(before);
    command(game, 0, { t: 'build', builders: [field], defId: 'radar2', cell: radarAnchor });
    expect(ownBuildings(game).length).toBe(before + 1);
  });

  it('keeps a T1 extractor alive until the T2 upgrade is actively building', () => {
    const game = passiveGame(9102, 128, 128);
    const rig = commander(game);
    game.players[0]!.mass = 0;
    game.players[0]!.energy = 0;

    const mexCell = findAnchor(game, 'mex', game.getCell(rig), 30);
    expect(mexCell).toBeGreaterThanOrEqual(0);
    const mex = spawn(game).createBuilding(0, 'mex', mexCell, true);
    expect(mex).toBeGreaterThan(0);
    const start = game.getCell(rig);
    const fieldCell = freeGroundCells(game, start, 1, 8).find(
      (cell) =>
        offsetDistance(
          game.map.colOf(cell),
          game.map.rowOf(cell),
          game.map.colOf(mexCell),
          game.map.rowOf(mexCell),
        ) > 7,
    );
    expect(fieldCell).toBeDefined();
    const field = spawn(game).createUnit(0, 'engineer2', fieldCell!);
    expect(field).toBeGreaterThan(0);
    // Remove the only energy income so the T2 site can reach build range but
    // cannot make positive construction progress.
    kill(game, rig);
    expect(advanceUntil(game, () => !game.getUnit(rig), 10)).toBe(true);
    game.players[0]!.mass = 0;
    game.players[0]!.energy = 0;

    command(game, 0, { t: 'build', builders: [field], defId: 'mex2', cell: mexCell });
    expect(game.getBuilding(mex)?.active).toBe(true);
    const plan = ownBuildings(game, 0).find(
      (e) => game.getBuilding(e)?.defId === 'mex2' && !game.getBuilding(e)!.started,
    );
    expect(plan).toBeDefined();

    // In range is not enough: the stalled T2 plan gains work power but must not
    // start construction or consume the T1.
    expect(
      advanceUntil(game, () => (game.getBuilding(plan!)?.assistPower ?? 0) > 0, 2400),
    ).toBe(true);
    expect(game.getBuilding(plan!)?.started).toBe(false);
    expect(game.getBuilding(plan!)?.progress).toBe(0);
    expect(game.getBuilding(mex)?.active).toBe(true);

    game.players[0]!.mass = 30000;
    game.players[0]!.energy = 30000;
    game.step([]);
    expect(game.getBuilding(plan!)?.started).toBe(true);
    expect(game.getBuilding(plan!)?.progress).toBeGreaterThan(0);
    expect(game.getBuilding(mex)).toBeUndefined();
    expect(game.buildings).not.toContain(mex);
  });

  it('queues several T2 extractor upgrades without destroying their T1s', () => {
    const game = passiveGame(9103, 128, 128);
    const rig = commander(game);
    game.players[0]!.mass = 60000;
    game.players[0]!.energy = 60000;
    const start = game.getCell(rig);
    const field = spawn(game).createUnit(
      0,
      'engineer2',
      freeGroundCells(game, start, 1, 8)[0]!,
    );
    expect(field).toBeGreaterThan(0);
    const fieldCell = game.getCell(field);
    const candidates = game.map.massSpots.filter((cell) => {
      if (!game.checkPlacement('mex', cell, 0).ok) return false;
      return (
        offsetDistance(
          game.map.colOf(fieldCell),
          game.map.rowOf(fieldCell),
          game.map.colOf(cell),
          game.map.rowOf(cell),
        ) > 10
      );
    });
    expect(candidates.length).toBeGreaterThanOrEqual(3);
    const cells = candidates.slice(0, 3);
    const t1s = cells.map((cell) => spawn(game).createBuilding(0, 'mex', cell, true));
    expect(t1s.every((e) => e > 0)).toBe(true);
    for (let i = 0; i < cells.length; i++) {
      command(game, 0, {
        t: 'build',
        builders: [field],
        defId: 'mex2',
        cell: cells[i]!,
        queue: i > 0,
      });
    }
    for (const t1 of t1s) expect(game.getBuilding(t1)?.active).toBe(true);
    const plans = ownBuildings(game, 0).filter(
      (e) => game.getBuilding(e)?.defId === 'mex2',
    );
    expect(plans).toHaveLength(3);
    expect(plans.every((e) => !game.getBuilding(e)!.started)).toBe(true);
  });

  it('keeps a construction order through early path failures and drops it at the threshold', () => {
    const game = passiveGame(9106, 128, 128);
    const rig = commander(game);
    const start = game.getCell(rig);
    const neighbors: number[] = [];
    const count = game.map.neighborsOf(start, neighbors);
    const ring = new Set<number>();
    for (let i = 0; i < count; i++) {
      const cell = neighbors[i]!;
      ring.add(cell);
      if (game.isCellFree(cell)) {
        expect(spawn(game).createBuilding(0, 'wall', cell, true)).toBeGreaterThan(0);
      }
    }
    const anchor = freeGroundCells(game, start, 6, 24).find(
      (cell) => !ring.has(cell) && game.checkPlacement('wall', cell, 0).ok,
    );
    expect(anchor).toBeDefined();
    command(game, 0, {
      t: 'build',
      builders: [rig],
      defId: 'wall',
      cell: anchor!,
    });
    const u = game.getUnit(rig)!;
    expect(u.orders[0]?.kind).toBe('build');
    for (let i = 0; i < 300; i++) game.step([]);
    expect(u.orders[0]?.kind).toBe('build');
    for (let i = 0; i < 1500; i++) game.step([]);
    expect(u.orders).toHaveLength(0);
  });

  it('self-destructs owned structures', () => {
    const game = passiveGame(9103, 128, 128);
    const rig = commander(game);
    const cell = findAnchor(game, 'wall', game.getCell(rig), 12);
    expect(cell).toBeGreaterThanOrEqual(0);
    const wall = spawn(game).createBuilding(0, 'wall', cell, true);
    expect(wall).toBeGreaterThan(0);
    const before = ownBuildings(game, 0).length;
    command(game, 0, { t: 'selfDestruct', buildings: [wall] });
    expect(game.getBuilding(wall)).toBeUndefined();
    expect(ownBuildings(game, 0)).toHaveLength(before - 1);
  });

  it('does not run fabricators without surplus energy', () => {
    const game = passiveGame(9104, 128, 128);
    const rig = commander(game);
    const converterCell = findAnchor(game, 'converter', game.getCell(rig), 20);
    expect(converterCell).toBeGreaterThanOrEqual(0);
    expect(spawn(game).createBuilding(0, 'converter', converterCell, true)).toBeGreaterThan(0);
    for (let i = 0; i < 3; i++) {
      const shieldCell = findAnchor(game, 'shield', game.getCell(rig), 28);
      expect(shieldCell).toBeGreaterThanOrEqual(0);
      expect(spawn(game).createBuilding(0, 'shield', shieldCell, true)).toBeGreaterThan(0);
    }
    const p = game.players[0];
    const baseMass = UNIT_DEFS['commander']!.massIncome!;
    p!.mass = 0;
    p!.energy = p!.energyCap * 0.5;
    game.step([]);
    expect(p!.incomeMass).toBeCloseTo(baseMass, 5);
    expect(p!.mass).toBeCloseTo(baseMass / 30, 5);
  });

  it('converts surplus energy into mass without spending stored energy', () => {
    const game = passiveGame(9105, 128, 128);
    const rig = commander(game);
    const converterCell = findAnchor(game, 'converter', game.getCell(rig), 20);
    expect(converterCell).toBeGreaterThanOrEqual(0);
    expect(spawn(game).createBuilding(0, 'converter', converterCell, true)).toBeGreaterThan(0);
    const powerCell = findAnchor(game, 'power2', game.getCell(rig), 28);
    expect(powerCell).toBeGreaterThanOrEqual(0);
    expect(spawn(game).createBuilding(0, 'power2', powerCell, true)).toBeGreaterThan(0);
    const p = game.players[0];
    const baseMass = UNIT_DEFS['commander']!.massIncome!;
    const baseEnergy = UNIT_DEFS['commander']!.energyIncome!;
    const converter = BUILDING_DEFS['converter']!.energyToMass!;
    const powerIncome = BUILDING_DEFS['power2']!.energyIncome!;
    p!.mass = 0;
    p!.energy = p!.energyCap * 0.5;
    game.step([]);
    expect(p!.incomeMass).toBeCloseTo(baseMass + converter.massPerSecond, 5);
    expect(p!.mass).toBeCloseTo((baseMass + converter.massPerSecond) / 30, 5);
    expect(p!.upkeepEnergy).toBeCloseTo(converter.energyPerSecond, 5);
    expect(p!.energy).toBeCloseTo(
      p!.energyCap * 0.5 + (baseEnergy + powerIncome - converter.energyPerSecond) / 30,
      4,
    );
  });

  it('keeps a full reserve intact while fabricators run from surplus', () => {
    const game = passiveGame(9107, 128, 128);
    const rig = commander(game);
    const converterCell = findAnchor(game, 'converter', game.getCell(rig), 20);
    expect(converterCell).toBeGreaterThanOrEqual(0);
    expect(spawn(game).createBuilding(0, 'converter', converterCell, true)).toBeGreaterThan(0);
    const powerCell = findAnchor(game, 'power2', game.getCell(rig), 28);
    expect(powerCell).toBeGreaterThanOrEqual(0);
    expect(spawn(game).createBuilding(0, 'power2', powerCell, true)).toBeGreaterThan(0);
    const p = game.players[0]!;
    const baseMass = UNIT_DEFS['commander']!.massIncome!;
    const converter = BUILDING_DEFS['converter']!.energyToMass!;
    p.mass = 0;
    p.energy = p.energyCap;
    game.step([]);
    expect(p.energy).toBeCloseTo(p.energyCap, 6);
    expect(p.incomeMass).toBeCloseTo(baseMass + converter.massPerSecond, 5);
    expect(p.mass).toBeCloseTo((baseMass + converter.massPerSecond) / 30, 5);
  });

  it('shuts fabricators off at the 10% stored-power floor', () => {
    const game = passiveGame(9106, 128, 128);
    const rig = commander(game);
    const converterCell = findAnchor(game, 'converter', game.getCell(rig), 20);
    expect(converterCell).toBeGreaterThanOrEqual(0);
    expect(spawn(game).createBuilding(0, 'converter', converterCell, true)).toBeGreaterThan(0);
    const powerCell = findAnchor(game, 'power2', game.getCell(rig), 28);
    expect(powerCell).toBeGreaterThanOrEqual(0);
    expect(spawn(game).createBuilding(0, 'power2', powerCell, true)).toBeGreaterThan(0);
    const p = game.players[0];
    const baseMass = UNIT_DEFS['commander']!.massIncome!;
    const baseEnergy = UNIT_DEFS['commander']!.energyIncome!;
    const converter = BUILDING_DEFS['converter']!.energyToMass!;
    const powerIncome = BUILDING_DEFS['power2']!.energyIncome!;
    const threshold = p!.energyCap * CONVERTER_MIN_POWER_FRACTION;

    p!.mass = 0;
    p!.energy = threshold;
    game.step([]);
    expect(p!.incomeMass).toBeCloseTo(baseMass, 5);
    expect(p!.mass).toBeCloseTo(baseMass / 30, 5);
    expect(p!.energy).toBeCloseTo(
      threshold + (baseEnergy + powerIncome) / 30,
      5,
    );

    p!.mass = 0;
    p!.energy = threshold - 1;
    game.step([]);
    expect(p!.incomeMass).toBeCloseTo(baseMass, 5);
    expect(p!.mass).toBeCloseTo(baseMass / 30, 5);
    expect(p!.energy).toBeCloseTo(
      threshold - 1 + (baseEnergy + powerIncome) / 30,
      5,
    );

    p!.mass = 0;
    p!.energy = threshold + 1;
    game.step([]);
    expect(p!.incomeMass).toBeCloseTo(baseMass + converter.massPerSecond, 5);
    expect(p!.mass).toBeCloseTo((baseMass + converter.massPerSecond) / 30, 5);
    expect(p!.energy).toBeCloseTo(
      threshold + 1 + (baseEnergy + powerIncome - converter.energyPerSecond) / 30,
      5,
    );
  });

  it('pauses attack-move movement while engaging a target', () => {
    const game = passiveGame(9105, 128, 128);
    const start = game.startCellForPlayer[0];
    const free = freeGroundCells(game, start!, 8, 45);
    expect(free.length).toBeGreaterThan(4);
    const seam = spawn(game);
    const tank = seam.createUnit(0, 'tank', free[0]!);
    const enemy = seam.createUnit(1, 'heavy', free[3]!);
    expect(tank).toBeGreaterThan(0);
    expect(enemy).toBeGreaterThan(0);
    const startCell = game.getUnit(tank)!.cell;
    const dest = free[1]!;
    command(game, 0, { t: 'move', units: [tank], cell: dest, attackMove: true });
    const enemyHp = game.getHealth(enemy)!.hp;
    for (let i = 0; i < 240; i++) {
      game.step([]);
      if (game.getHealth(enemy)!.hp < enemyHp) break;
    }
    expect(game.getHealth(enemy)!.hp).toBeLessThan(enemyHp);
    expect(game.getUnit(tank)!.cell).toBe(startCell);
  });
});

describe('repeat queue patterns', () => {

  it('loops the complete repeat production pattern', () => {
    const game = passiveGame(9106, 128, 128);
    const rig = commander(game);
    game.players[0]!.mass = 2500;
    game.players[0]!.energy = 2500;
    const factory = buildStructure(game, 0, 'factory', rig);
    expect(factory).not.toBeNull();
    command(game, 0, { t: 'setRepeat', buildings: [factory!], enabled: true });
    command(game, 0, { t: 'produce', buildings: [factory!], defId: 'engineer' });
    command(game, 0, { t: 'produce', buildings: [factory!], defId: 'infantry' });
    for (let i = 0; i < 1500; i++) {
      game.players[0]!.mass = 2500;
      game.players[0]!.energy = 2500;
      game.step([]);
      const q = game.getBuilding(factory!)!.queue;
      if (q.length === 2 && q[0]!.defId === 'engineer' && q[1]!.defId === 'infantry') break;
    }
    const b = game.getBuilding(factory!)!;
    expect(b.queue.map((q) => q.defId)).toEqual(['engineer', 'infantry']);
    expect(b.repeatCycle).toEqual([]);
  });
});


describe('patrol persistence', () => {

  it('reverses a patrol and keeps the order alive at the far waypoint', () => {
    const game = passiveGame(9202, 128, 128);
    const start = game.startCellForPlayer[0];
    const free = freeGroundCells(game, start!, 3, 30);
    expect(free.length).toBeGreaterThan(10);
    const tank = spawn(game).createUnit(0, 'tank', free[0]!);
    expect(tank).toBeGreaterThan(0);
    const u = game.getUnit(tank)!;
    const origin = u.cell;
    let dest = free[0]!;
    for (const cell of free) {
      const d = Math.hypot(
        game.map.centerX(cell) - game.map.centerX(origin),
        game.map.centerZ(cell) - game.map.centerZ(origin),
      );
      if (d > 12 && d < 24) {
        dest = cell;
        break;
      }
    }
    command(game, 0, { t: 'patrol', units: [tank], cell: dest });
    let reachedFar = false;
    let returned = false;
    for (let i = 0; i < 1600; i++) {
      game.step([]);
      const current = game.getUnit(tank);
      if (!current) break;
      if (current.cell === dest) reachedFar = true;
      if (reachedFar && current.cell === origin) {
        returned = true;
        break;
      }
    }
    expect(reachedFar).toBe(true);
    expect(returned).toBe(true);
    expect(game.getUnit(tank)!.orders.length).toBeGreaterThan(0);
  });
});
