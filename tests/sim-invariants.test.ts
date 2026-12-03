import { describe, expect, it } from 'vitest';
import { Game } from '../src/sim/game';
import type { Entity } from '../src/sim/ecs';
import { UNIT_HEX_FOOTPRINTS } from '../src/sim/defs';
import { offsetDistance } from '../src/core/hex';
import { DomainId } from '../src/sim/map';
import type { MatchConfig } from '../src/sim/types';
import { freeGroundCells, passiveGame, spawn, commander } from './helpers';
import { splitOrderCommand } from '../src/orders';

interface OccupancySeams {
  groundAt: Uint32Array;
  airAt: Uint32Array;
  waterAt: Uint32Array;
  buildingAt: Uint32Array;
  activeWorkers: Set<Entity>;
  activeSupport: Set<Entity>;
  formationCells: Array<Map<number, Entity>>;
  formationOwners: Array<Map<Entity, Set<number>>>;
}

function checkInvariants(game: Game): void {
  const seams = game as unknown as OccupancySeams;
  const occupancy = [seams.groundAt, seams.airAt, seams.waterAt];
  const stationaryCells = [new Set<number>(), new Set<number>(), new Set<number>()];
  const fail = (message: string): never => {
    throw new Error(`tick ${game.tick}: ${message}`);
  };
  const finite = (value: number, label: string): void => {
    if (!Number.isFinite(value)) fail(`${label} is not finite (${value})`);
  };
  const cellCount = game.map.cellCount;

  for (const p of game.players) {
    finite(p.mass, `player${p.id}.mass`);
    finite(p.energy, `player${p.id}.energy`);
    finite(p.incomeMass, `player${p.id}.incomeMass`);
    finite(p.incomeEnergy, `player${p.id}.incomeEnergy`);
    finite(p.massDrain, `player${p.id}.massDrain`);
    finite(p.energyDrain, `player${p.id}.energyDrain`);
    finite(p.upkeepEnergy, `player${p.id}.upkeepEnergy`);
    if (p.mass < -1e-6 || p.mass > p.massCap + 1e-6) {
      fail(`player${p.id}.mass out of range ${p.mass}/${p.massCap}`);
    }
    if (p.energy < -1e-6 || p.energy > p.energyCap + 1e-6) {
      fail(`player${p.id}.energy out of range ${p.energy}/${p.energyCap}`);
    }
    const liveUnits = game.unitsOf(p.id).length;
    const startedBuildings = game.buildings.filter(
      (entity) => game.getOwner(entity) === p.id && game.getBuilding(entity)?.started,
    ).length;
    if (p.unitCount !== liveUnits) fail(`player${p.id}.unitCount ${p.unitCount}/${liveUnits}`);
    if (p.buildingCount !== startedBuildings) {
      fail(`player${p.id}.buildingCount ${p.buildingCount}/${startedBuildings}`);
    }
    if (p.assets !== liveUnits + startedBuildings) {
      fail(`player${p.id}.assets ${p.assets}/${liveUnits + startedBuildings}`);
    }
    for (const key of ['kills', 'unitsBuilt', 'buildingsBuilt', 'massGathered'] as const) {
      finite(p.stats[key], `player${p.id}.stats.${key}`);
    }
  }

  for (const e of game.units) {
    const u = game.getUnit(e);
    const tr = game.getTransform(e);
    const h = game.getHealth(e);
    if (!u) throw new Error(`tick ${game.tick}: unit ${e} missing unit component`);
    if (!tr) throw new Error(`tick ${game.tick}: unit ${e} missing transform component`);
    if (!h) throw new Error(`tick ${game.tick}: unit ${e} missing health component`);
    finite(h.hp, `unit${e}.hp`);
    finite(h.maxHp, `unit${e}.maxHp`);
    if (h.hp <= 0 || h.hp > h.maxHp + 1e-6) fail(`unit ${e} hp ${h.hp}/${h.maxHp}`);
    finite(tr.x, `unit${e}.x`);
    finite(tr.y, `unit${e}.y`);
    finite(tr.z, `unit${e}.z`);
    finite(tr.yaw, `unit${e}.yaw`);
    if (u.transport !== 0) {
      const transport = game.getUnit(u.transport);
      if (!transport) fail(`unit ${e} in dead transport ${u.transport}`);
      else if (!transport.cargo.includes(e)) fail(`unit ${e} missing from transport ${u.transport}`);
      continue;
    }
    if (u.cell < 0 || u.cell >= cellCount) fail(`unit ${e} cell ${u.cell}`);
    if (u.cells.length === 0 || u.cells.length > 4) fail(`unit ${e} cells ${u.cells.length}`);
    if (u.cells[0] !== u.cell) fail(`unit ${e} head ${u.cell} does not match cells[0] ${u.cells[0]}`);
    for (let i = 1; i < u.cells.length; i++) {
      const a = u.cells[i - 1]!;
      const b = u.cells[i]!;
      if (
        offsetDistance(
          game.map.colOf(a),
          game.map.rowOf(a),
          game.map.colOf(b),
          game.map.rowOf(b),
        ) !== 1
      ) {
        fail(`unit ${e} footprint is not contiguous`);
      }
    }
    if (u.cells.length !== Math.max(1, Math.min(4, UNIT_HEX_FOOTPRINTS[u.def.id] ?? 1))) {
      fail(`unit ${e} ${u.def.id} footprint ${u.cells.length}`);
    }
    for (const cell of u.cells) {
      if (cell < 0 || cell >= cellCount) fail(`unit ${e} cell ${cell} out of bounds`);
      const occupant = occupancy[u.domain]![cell]!;
      if (occupant !== e) {
        const other = occupant !== 0 ? game.getUnit(occupant) : undefined;
        const movingSwap =
          (u.toCell >= 0 &&
            (occupant === 0 ||
              (!!other && other.domain === u.domain && other.toCell >= 0))) ||
          (!!other &&
            other.domain === u.domain &&
            u.toCell < 0 &&
            other.toCell >= 0);
        if (!movingSwap) fail(`unit ${e} domain ${u.domain} cell ${cell} occupancy ${occupant}`);
      }
    }
    if (u.toCell < 0) {
      for (const cell of u.cells) {
        if (stationaryCells[u.domain]!.has(cell)) fail(`stationary unit ${e} shares cell ${cell}`);
        stationaryCells[u.domain]!.add(cell);
      }
    }
    for (const order of u.orders) {
      if (order.cell < -1 || order.cell >= cellCount) fail(`unit ${e} order cell ${order.cell}`);
      if (order.target !== 0 && !game.isAlive(order.target)) {
        fail(`unit ${e} order targets dead entity ${order.target}`);
      }
    }
    if (u.target !== 0 && !game.isAlive(u.target)) {
      fail(`unit ${e} targets dead entity ${u.target}`);
    }
    for (const cargoEntity of u.cargo) {
      const cargo = game.getUnit(cargoEntity);
      if (!cargo) fail(`transport ${e} carries dead cargo ${cargoEntity}`);
      else if (cargo.transport !== e) fail(`cargo ${cargoEntity} transport ${cargo.transport}`);
    }
  }

  const buildingCells = new Set<number>();
  for (const e of seams.activeWorkers) {
    const u = game.getUnit(e);
    if (!u) {
      fail(`activeWorker ${e} is not a live unit`);
      continue;
    }
    if (
      !u.orders.some(
        (order) =>
          order.kind === 'build' || order.kind === 'assist' || order.kind === 'repair',
      )
    ) {
      fail(`activeWorker ${e} has no worker order`);
    }
  }
  for (const e of seams.activeSupport) {
    if (!game.getUnit(e)) fail(`activeSupport ${e} is not a live unit`);
  }
  for (let domain = 0; domain < seams.formationCells.length; domain++) {
    const cells = seams.formationCells[domain]!;
    const owners = seams.formationOwners[domain]!;
    for (const [key, entity] of cells) {
      const cell = Math.floor(key / 32);
      const team = key & 31;
      const unit = game.getUnit(entity);
      if (!unit) fail(`formation claim ${cell} belongs to dead unit ${entity}`);
      if (((game.players[unit!.player]?.team ?? -1) & 31) !== team) {
        fail(`formation claim ${cell} has wrong team ${team}`);
      }
      if (!owners.get(entity)?.has(cell)) fail(`formation owner ${entity} lacks claim ${cell}`);
      if (!unit!.orders.some((order) => order.cell === cell)) {
        fail(`formation claim ${cell} has no live order on unit ${entity}`);
      }
    }
    for (const [entity, owned] of owners) {
      const unit = game.getUnit(entity);
      if (!unit) fail(`formation owner ${entity} is not a live unit`);
      const team = (game.players[unit!.player]?.team ?? -1) & 31;
      for (const cell of owned) {
        if (cells.get(cell * 32 + team) !== entity) {
          fail(`formation owner ${entity} lost claim ${cell}`);
        }
        if (!unit!.orders.some((order) => order.cell === cell)) {
          fail(`formation owner ${entity} has stale claim ${cell}`);
        }
      }
    }
  }
  for (const e of game.buildings) {
    const b = game.getBuilding(e);
    const tr = game.getTransform(e);
    const h = game.getHealth(e);
    if (!b) throw new Error(`tick ${game.tick}: building ${e} missing building component`);
    if (!tr) throw new Error(`tick ${game.tick}: building ${e} missing transform component`);
    if (!h) throw new Error(`tick ${game.tick}: building ${e} missing health component`);
    finite(h.hp, `building${e}.hp`);
    finite(h.maxHp, `building${e}.maxHp`);
    if (h.hp <= 0 || h.hp > h.maxHp + 1e-6) fail(`building ${e} hp ${h.hp}/${h.maxHp}`);
    finite(tr.x, `building${e}.x`);
    finite(tr.z, `building${e}.z`);
    finite(b.progress, `building${e}.progress`);
    if (b.progress < -1e-6 || b.progress > 1 + 1e-6) fail(`building ${e} progress ${b.progress}`);
    if (b.target !== 0 && !game.isAlive(b.target)) {
      fail(`building ${e} targets dead entity ${b.target}`);
    }
    if (b.cells.length === 0 || b.cells.length > 7) fail(`building ${e} cells ${b.cells.length}`);
    for (const cell of b.cells) {
      if (cell < 0 || cell >= cellCount) fail(`building ${e} cell ${cell} out of bounds`);
      if (!b.started) continue;
      if (seams.buildingAt[cell] !== e) fail(`started building ${e} cell ${cell} is not indexed`);
      if (buildingCells.has(cell)) fail(`started building ${e} shares cell ${cell}`);
      buildingCells.add(cell);
    }
  }

  for (const e of game.projectiles) {
    const p = game.getProjectile(e);
    const tr = game.getTransform(e);
    if (!p) throw new Error(`tick ${game.tick}: projectile ${e} missing projectile component`);
    if (!tr) throw new Error(`tick ${game.tick}: projectile ${e} missing transform component`);
    finite(p.ttl, `projectile${e}.ttl`);
    if (p.ttl <= 0) fail(`projectile ${e} ttl ${p.ttl}`);
    if (p.speed <= 0) fail(`projectile ${e} speed ${p.speed}`);
    for (const value of [p.x, p.y, p.z, p.tx, p.ty, p.tz, p.speed]) finite(value, `projectile${e}`);
  }
}

describe('simulation invariants under sustained bot play', () => {
  it.each([1, 7])('keeps entity, occupancy and resource state coherent (seed %i)', (seed) => {
    const players = [
      { name: 'ALPHA', team: 0, isBot: true, difficulty: 'normal' as const },
      { name: 'BETA', team: 1, isBot: true, difficulty: 'normal' as const },
      { name: 'GAMMA', team: 1, isBot: true, difficulty: 'normal' as const },
      { name: 'DELTA', team: 0, isBot: true, difficulty: 'normal' as const },
    ];
    const config: MatchConfig = {
      seed,
      players,
      localPlayer: 0,
      checksums: true,
      width: 160,
      height: 160,
    };
    const game = new Game(config);
    for (let tick = 0; tick < 2500; tick++) {
      game.step([]);
      if (tick % 250 === 0) checkInvariants(game);
    }
    checkInvariants(game);
    expect(
      game.players.some(
        (player) => player.stats.unitsBuilt > 0 || player.stats.buildingsBuilt > 0,
      ),
    ).toBe(true);
  });
});

describe('formation movement occupancy', () => {
  it('does not overlap stationary units while resolving a blocked head-on swap', () => {
    const game = passiveGame(6001, 128, 128);
    const center = game.getCell(commander(game));
    const cells = freeGroundCells(game, center, 1, 50);
    const ground: Entity[] = [];
    for (const cell of cells) {
      if (ground.length >= 300) break;
      const entity = spawn(game).createUnit(0, 'infantry', cell);
      if (entity) ground.push(entity);
    }
    const air: Entity[] = [];
    for (const cell of cells) {
      if (air.length >= 150) break;
      const entity = spawn(game).createUnit(0, 'strafer', cell);
      if (entity) air.push(entity);
    }
    const units = [...ground, ...air];
    const initialCells = new Map(units.map((entity) => [entity, game.getCell(entity)]));
    const goal = freeGroundCells(game, center, 14, 30)[0]!;
    const parts = splitOrderCommand({ t: 'move', units, cell: goal });
    expect(parts.length).toBeGreaterThan(1);
    game.step(parts.map((cmd) => ({ player: 0, cmd })));

    for (let tick = 0; tick < 300; tick++) {
      for (let domain = 0; domain < 3; domain++) {
        const seen = new Set<number>();
        for (const entity of game.units) {
          const unit = game.getUnit(entity);
          if (!unit || unit.transport !== 0 || unit.domain !== domain) continue;
          if (unit.toCell >= 0) continue;
          for (const cell of unit.cells) {
            expect(
              seen.has(cell),
              `tick ${game.tick}: stationary units overlap in domain ${domain} cell ${cell}`,
            ).toBe(false);
            seen.add(cell);
          }
        }
      }
      game.step([]);
    }
    expect(units.some((entity) => game.getCell(entity) !== initialCells.get(entity))).toBe(true);
  });
});

describe('air and surface layers', () => {
  interface SplashSeam {
    applySplash(
      x: number,
      z: number,
      radius: number,
      damage: number,
      owner: number,
      targetMask: number,
    ): void;
  }

  it('lets an aircraft share a ground-occupied hex but not another aircraft cell', () => {
    const game = passiveGame(9182, 128, 128);
    const center = game.getCell(commander(game));
    const cell = freeGroundCells(game, center, 5, 20)[0]!;
    const tank = spawn(game).createUnit(0, 'tank', cell);
    const drone = spawn(game).createUnit(0, 'drone', cell);
    expect(tank).toBeGreaterThan(0);
    expect(drone).toBeGreaterThan(0);
    expect(game.getCell(tank)).toBe(cell);
    expect(game.getCell(drone)).toBe(cell);
    expect(game.isCellFree(cell, 'ground')).toBe(false);
    expect(game.isCellFree(cell, 'air')).toBe(false);
    expect(spawn(game).createUnit(0, 'drone', cell)).toBe(0);
  });

  it('resolves ground and air splash independently on an overlapping cell', () => {
    const game = passiveGame(9183, 128, 128);
    const center = game.getCell(commander(game));
    const cell = freeGroundCells(game, center, 5, 20)[0]!;
    const tank = spawn(game).createUnit(1, 'tank', cell);
    const drone = spawn(game).createUnit(1, 'drone', cell);
    expect(tank).toBeGreaterThan(0);
    expect(drone).toBeGreaterThan(0);
    const x = game.map.centerX(cell);
    const z = game.map.centerZ(cell);
    const tankHp = game.getHealth(tank)!.hp;
    const droneHp = game.getHealth(drone)!.hp;
    const seam = game as unknown as SplashSeam;
    seam.applySplash(x, z, 3, 50, 0, 1 << DomainId.Ground);
    expect(game.getHealth(tank)!.hp).toBeLessThan(tankHp);
    expect(game.getHealth(drone)!.hp).toBe(droneHp);

    seam.applySplash(x, z, 3, 40, 0, 1 << DomainId.Air);
    expect(game.getHealth(drone)!.hp).toBeLessThan(droneHp);
  });
});
