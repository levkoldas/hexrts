import { describe, expect, it } from 'vitest';
import { offsetDistance } from '../src/core/hex';
import { Game } from '../src/sim/game';
import type { Entity } from '../src/sim/ecs';
import { HEX_SIZE } from '../src/sim/map';
import { UNIT_DEFS } from '../src/sim/defs';
import { Pathfinder } from '../src/sim/path';
import { SelectionModel } from '../src/selection';
import type { BuildingComp, Order, UnitComp } from '../src/sim/components';
import {
  advanceUntil,
  command,
  commander,
  engineer,
  findAnchor,
  freeGroundCells,
  kill,
  passiveGame,
  spawn,
} from './helpers';

describe('confirmed bug regressions', () => {
  it('closes to weapon range for short-range attack orders', () => {
    const game = passiveGame(7314, 128, 128);
    const rig = commander(game);
    const start = game.getCell(rig);
    const enemyCell = freeGroundCells(game, start, 1, 40).find((cell) => {
      const distance = offsetDistance(
        game.map.colOf(start),
        game.map.rowOf(start),
        game.map.colOf(cell),
        game.map.rowOf(cell),
      );
      return distance === 6;
    });
    expect(enemyCell).toBeDefined();
    const enemy = spawn(game).createUnit(1, 'engineer', enemyCell!);
    expect(enemy).toBeGreaterThan(0);
    expect(advanceUntil(game, () => game.isVisibleTo(0, enemy), 60)).toBe(true);
    const hp = game.getHealth(enemy)!.hp;
    command(game, 0, { t: 'attack', units: [rig], target: enemy });
    expect(advanceUntil(game, () => game.getHealth(enemy)!.hp < hp, 1800)).toBe(true);
  });

  it('backs artillery out of its minimum range instead of locking the order', () => {
    const game = passiveGame(7316, 128, 128);
    const rig = commander(game);
    const artilleryCell = freeGroundCells(game, game.getCell(rig), 20, 35)[0]!;
    const artillery = spawn(game).createUnit(0, 'artillery', artilleryCell);
    expect(artillery).toBeGreaterThan(0);
    const targetCell = freeGroundCells(game, artilleryCell, 2, 7).find(
      (cell) => cell !== game.getCell(rig),
    );
    expect(targetCell).toBeDefined();
    const enemy = spawn(game).createUnit(1, 'engineer', targetCell!);
    expect(enemy).toBeGreaterThan(0);
    expect(advanceUntil(game, () => game.isVisibleTo(0, enemy), 90)).toBe(true);
    const hp = game.getHealth(enemy)!.hp;
    const startCell = game.getCell(artillery);
    const minRange = UNIT_DEFS['artillery']!.weapons[0]!.minRange ?? 0;
    const minHexes = Math.ceil(minRange / (HEX_SIZE * Math.sqrt(3)));
    command(game, 0, { t: 'attack', units: [artillery], target: enemy });
    let firstHit = -1;
    for (let i = 0; i < 2500; i++) {
      game.step([]);
      if (game.getHealth(enemy)!.hp < hp) {
        firstHit = i;
        break;
      }
    }
    expect(firstHit).toBeGreaterThanOrEqual(0);
    expect(game.getCell(artillery)).not.toBe(startCell);
    const artilleryCellNow = game.getCell(artillery);
    const distance = offsetDistance(
      game.map.colOf(artilleryCellNow),
      game.map.rowOf(artilleryCellNow),
      game.map.colOf(game.getCell(enemy)),
      game.map.rowOf(game.getCell(enemy)),
    );
    expect(distance).toBeGreaterThanOrEqual(minHexes);
  });

  it('bounds attack orders after repeated path failures', () => {
    const game = passiveGame(7317, 128, 128);
    const rig = commander(game);
    const enemy = spawn(
      game,
    ).createUnit(1, 'engineer', freeGroundCells(game, game.getCell(rig), 10, 30)[0]!);
    const order = {
      kind: 'attack' as const,
      cell: game.getCell(enemy),
      target: enemy,
      origin: game.getCell(rig),
    };
    const unit = game.getUnit(rig)!;
    unit.orders = [order];
    unit.pathFailures = 0;
    const seam = game as unknown as {
      failPath(u: UnitComp, order: Order): void;
    };
    for (let i = 0; i < 12; i++) seam.failPath(unit, order);
    expect(unit.orders).toHaveLength(0);
  });

  it('retries a path whose search hit the per-tick expansion budget', () => {
    const game = passiveGame(7320, 128, 128);
    const rig = commander(game);
    const cells = freeGroundCells(game, game.getCell(rig), 5, 30);
    const first = spawn(game).createUnit(0, 'infantry', cells[0]!);
    const second = spawn(game).createUnit(0, 'infantry', cells[1]!);
    const pathfinder = (game as unknown as { pathfinder: Pathfinder }).pathfinder;
    const original = pathfinder.find.bind(pathfinder);
    let calls = 0;
    pathfinder.find = (...args: Parameters<Pathfinder['find']>) => {
      calls++;
      if (calls === 1) {
        const path = original(...args);
        pathfinder.budgetExhausted = false;
        // Leave only a sliver of the per-tick budget for the next request.
        pathfinder.lastExpansions = 30_000;
        return path;
      }
      if (calls === 2) {
        const limit = args[4] ?? 0;
        expect(limit).toBeLessThan(49_152);
        pathfinder.budgetExhausted = true;
        pathfinder.lastExpansions = limit;
        return null;
      }
      pathfinder.budgetExhausted = false;
      return original(...args);
    };
    const firstGoal = freeGroundCells(game, game.getCell(first), 15, 40)[0]!;
    const secondGoal = freeGroundCells(game, game.getCell(second), 15, 40)[0]!;
    game.step([
      { player: 0, cmd: { t: 'move', units: [first], cell: firstGoal } },
      { player: 0, cmd: { t: 'move', units: [second], cell: secondGoal } },
    ]);

    const unit = game.getUnit(second)!;
    expect(unit.orders).toHaveLength(1);
    expect(unit.awaitingPath).toBe(true);
    for (let i = 0; i < 5 && unit.awaitingPath; i++) game.step([]);
    expect(unit.orders).toHaveLength(1);
    expect(unit.path.length > 0 || unit.pathIndex > 0).toBe(true);
  });

  it('does not replace a path while a movement segment is in flight', () => {
    const game = passiveGame(7322, 128, 128);
    const rig = commander(game);
    const cells = freeGroundCells(game, game.getCell(rig), 5, 40);
    const mover = spawn(game).createUnit(0, 'infantry', cells[0]!);
    const goal = freeGroundCells(game, game.getCell(mover), 20, 45)[0]!;
    command(game, 0, { t: 'move', units: [mover], cell: goal });
    let started = false;
    for (let i = 0; i < 80 && !started; i++) {
      game.step([]);
      started = (game.getUnit(mover)?.toCell ?? -1) >= 0;
    }
    expect(started).toBe(true);
    const unit = game.getUnit(mover)!;
    const planner = (game as unknown as {
      pathPlanner: {
        request(e: Entity, u: UnitComp, order: Order): void;
        process(): void;
      };
    }).pathPlanner;
    const order = unit.orders[0]!;
    const path = unit.path;
    const pathIndex = unit.pathIndex;
    unit.awaitingPath = false;
    planner.request(mover, unit, order);
    planner.process();
    expect(unit.path).toBe(path);
    expect(unit.pathIndex).toBe(pathIndex);
  });

  it('does not resolve a mentioned builder queued work when following it', () => {
    const game = passiveGame(7323, 128, 128);
    const leader = engineer(game)!;
    const follower = commander(game);
    const moveCell = freeGroundCells(game, game.getCell(leader), 12, 30)[0]!;
    const target = findAnchor(game, 'wall', game.startCellForPlayer[0]!, 30);
    expect(target).toBeGreaterThanOrEqual(0);
    game.step([
      { player: 0, cmd: { t: 'move', units: [leader], cell: moveCell } },
      {
        player: 0,
        cmd: { t: 'build', builders: [leader], defId: 'wall', cell: target, queue: true },
      },
    ]);
    expect(game.getUnit(leader)?.orders[0]?.kind).toBe('move');
    command(game, 0, { t: 'assist', builders: [follower], target: leader });
    const order = game.getUnit(follower)?.orders[0];
    expect(order?.kind).toBe('assist');
    expect(order?.target).toBe(leader);
    expect(order?.follow).toBe(leader);
  });

  it('starts a queued patrol from the cell where the previous order ended', () => {
    const game = passiveGame(7324, 128, 128);
    const unit = commander(game);
    const moveCell = freeGroundCells(game, game.getCell(unit), 10, 30)[0]!;
    const patrolCell = freeGroundCells(game, moveCell, 10, 30)[0]!;
    command(game, 0, { t: 'move', units: [unit], cell: moveCell });
    command(game, 0, { t: 'patrol', units: [unit], cell: patrolCell, queue: true });
    expect(game.getUnit(unit)?.orders.map((order) => order.kind)).toEqual(['move', 'patrol']);
    expect(advanceUntil(game, () => game.getCell(unit) === moveCell, 4000)).toBe(true);
    for (let i = 0; i < 3; i++) game.step([]);
    const patrol = game.getUnit(unit)?.orders[0];
    expect(patrol?.kind).toBe('patrol');
    expect(patrol?.origin).toBe(moveCell);
  });

  it('fails a persistently capped head request instead of starving the queue', () => {
    const game = passiveGame(7321, 128, 128);
    const rig = commander(game);
    const cells = freeGroundCells(game, game.getCell(rig), 5, 30);
    const first = spawn(game).createUnit(0, 'infantry', cells[0]!);
    const second = spawn(game).createUnit(0, 'infantry', cells[1]!);
    const pathfinder = (game as unknown as { pathfinder: Pathfinder }).pathfinder;
    pathfinder.find = (...args: Parameters<Pathfinder['find']>) => {
      const limit = args[4] ?? 0;
      pathfinder.budgetExhausted = true;
      pathfinder.lastExpansions = limit;
      return null;
    };
    const firstGoal = freeGroundCells(game, game.getCell(first), 15, 40)[0]!;
    const secondGoal = freeGroundCells(game, game.getCell(second), 15, 40)[0]!;
    game.step([
      { player: 0, cmd: { t: 'move', units: [first], cell: firstGoal } },
      { player: 0, cmd: { t: 'move', units: [second], cell: secondGoal } },
    ]);
    for (let i = 0; i < 600; i++) game.step([]);
    expect(game.getUnit(first)?.orders).toHaveLength(0);
    expect(game.getUnit(second)?.orders).toHaveLength(0);
  });

  it('does not let a capped search block the path queue forever', () => {
    const game = passiveGame(7319, 128, 128);
    const rig = commander(game);
    const cells = freeGroundCells(game, game.getCell(rig), 5, 30);
    const first = spawn(game).createUnit(0, 'infantry', cells[0]!);
    const second = spawn(game).createUnit(0, 'infantry', cells[1]!);
    expect(first).toBeGreaterThan(0);
    expect(second).toBeGreaterThan(0);
    const pathfinder = (game as unknown as { pathfinder: Pathfinder }).pathfinder;
    const original = pathfinder.find.bind(pathfinder);
    let capOnce = true;
    pathfinder.find = (...args: Parameters<Pathfinder['find']>) => {
      if (capOnce) {
        capOnce = false;
        pathfinder.budgetExhausted = true;
        pathfinder.lastExpansions = 32_000;
        return null;
      }
      pathfinder.budgetExhausted = false;
      return original(...args);
    };
    const firstGoal = freeGroundCells(game, game.getCell(first), 15, 40)[0]!;
    const secondGoal = freeGroundCells(game, game.getCell(second), 15, 40)[0]!;
    command(game, 0, { t: 'move', units: [first], cell: firstGoal });
    command(game, 0, { t: 'move', units: [second], cell: secondGoal });
    for (let i = 0; i < 10; i++) game.step([]);
    const secondUnit = game.getUnit(second)!;
    expect(
      secondUnit.path.length > 0 ||
        secondUnit.pathIndex > 0 ||
        game.getCell(second) !== cells[1],
    ).toBe(true);
  });

  it('re-searches a capped route before retiring the order', () => {
    const game = passiveGame(7322, 128, 128);
    const unit = commander(game);
    const goal = freeGroundCells(game, game.getCell(unit), 4, 30)[0]!;
    const pathfinder = (game as unknown as { pathfinder: Pathfinder }).pathfinder;
    const original = pathfinder.find.bind(pathfinder);
    let calls = 0;
    pathfinder.find = (...args: Parameters<Pathfinder['find']>) => {
      calls++;
      if (calls === 1) {
        const limit = args[4] ?? 0;
        pathfinder.budgetExhausted = true;
        pathfinder.lastExpansions = limit;
        return null;
      }
      pathfinder.budgetExhausted = false;
      return original(...args);
    };
    command(game, 0, { t: 'move', units: [unit], cell: goal });
    for (let i = 0; i < 120; i++) game.step([]);
    expect(calls).toBeGreaterThanOrEqual(2);
    expect(game.getUnit(unit)?.orders.length).toBeGreaterThan(0);
  });

  it('does not lock targets for attacks rejected by the order queue cap', () => {
    const game = passiveGame(7323, 128, 128);
    const center = game.getCell(commander(game));
    const cells = freeGroundCells(game, center, 4, 40);
    const unit = spawn(game).createUnit(0, 'infantry', cells[0]!);
    const target = spawn(game).createUnit(1, 'infantry', cells[cells.length - 1]!);
    expect(unit).toBeGreaterThan(0);
    expect(target).toBeGreaterThan(0);
    for (let i = 0; i < 40; i++) {
      command(game, 0, { t: 'move', units: [unit], cell: cells[1 + (i % 8)]!, queue: true });
    }
    const queued = game.getUnit(unit)!;
    expect(queued.orders).toHaveLength(32);
    command(game, 0, { t: 'attack', units: [unit], target, queue: true });
    const after = game.getUnit(unit)!;
    expect(after.orders.some((order) => order.kind === 'attack')).toBe(false);
    expect(after.target).not.toBe(target);
  });

  it('ignores prototype names used as definition ids', () => {
    const game = passiveGame(7327, 128, 128);
    const builder = commander(game);
    const before = game.buildings.length;
    for (const defId of ['constructor', 'toString', 'valueOf', 'hasOwnProperty']) {
      expect(() =>
        game.step([
          {
            player: 0,
            cmd: {
              t: 'build',
              builders: [builder],
              defId,
              cell: game.getCell(builder),
            },
          },
          {
            player: 0,
            cmd: { t: 'produce', buildings: [], defId, count: 1 },
          },
        ]),
      ).not.toThrow();
    }
    expect(game.buildings.length).toBe(before);
  });

  it('does not displace friendlies when a footprint start is blocked by an enemy', () => {
    const game = passiveGame(7318, 128, 128);
    const anchor = findAnchor(game, 'factory', game.startCellForPlayer[0]!, 30);
    expect(anchor).toBeGreaterThanOrEqual(0);
    const site = spawn(game).createBuilding(0, 'factory', anchor, false);
    expect(site).toBeGreaterThan(0);
    const b = game.getBuilding(site)!;
    expect(b.cells.length).toBeGreaterThan(2);
    const friendly = spawn(game).createUnit(0, 'engineer', b.cells[0]!);
    const enemy = spawn(game).createUnit(1, 'infantry', b.cells[1]!);
    expect(friendly).toBeGreaterThan(0);
    expect(enemy).toBeGreaterThan(0);
    const before = game.getCell(friendly);
    const seam = game as unknown as {
      markBuildingStarted(e: number, b: BuildingComp, owner: number): boolean;
    };
    expect(seam.markBuildingStarted(site, b, 0)).toBe(false);
    expect(game.getCell(friendly)).toBe(before);
    expect(game.getBuilding(site)!.started).toBe(false);
  });
  it('does not give ground units an attack order against aircraft', () => {
    const game = passiveGame(7301, 128, 128);
    const rig = commander(game);
    const cells = freeGroundCells(game, game.getCell(rig), 5, 18);
    const tank = spawn(game).createUnit(0, 'tank', cells[0]!);
    const drone = spawn(game).createUnit(1, 'drone', cells[1]!);
    expect(tank).toBeGreaterThan(0);
    expect(drone).toBeGreaterThan(0);
    for (let i = 0; i < 10 && !game.isVisibleTo(0, drone); i++) game.step([]);
    expect(game.isVisibleTo(0, drone)).toBe(true);

    command(game, 0, { t: 'attack', units: [tank], target: drone });

    expect(game.getUnit(tank)?.orders).toEqual([]);
    expect(game.getUnit(tank)?.target).toBe(0);
  });

  it('settles interpolation when a weaponless unit finishes its last order', () => {
    const game = passiveGame(7302, 128, 128);
    const worker = spawn(game).createUnit(
      0,
      'engineer',
      freeGroundCells(game, game.getCell(commander(game)), 6, 14)[0]!,
    );
    const goal = freeGroundCells(game, game.getCell(worker), 8, 18)[0]!;
    command(game, 0, { t: 'move', units: [worker], cell: goal });
    expect(
      advanceUntil(
        game,
        () => {
          const u = game.getUnit(worker);
          return !!u && u.orders.length === 0 && u.toCell < 0;
        },
        3000,
      ),
    ).toBe(true);
    for (let i = 0; i < 10; i++) game.step([]);
    const tr = game.getTransform(worker)!;
    expect(tr.px).toBe(tr.x);
    expect(tr.py).toBe(tr.y);
    expect(tr.pz).toBe(tr.z);
    expect(tr.pyaw).toBe(tr.yaw);
    expect(tr.pturretYaw).toBe(tr.turretYaw);
  });

  it('gives every unit an order in a large mixed air/ground group move', () => {
    const game = passiveGame(7308, 128, 128);
    const cells = freeGroundCells(game, game.getCell(commander(game)), 5, 32);
    const ground = cells.slice(0, 8).map((cell) => spawn(game).createUnit(0, 'infantry', cell));
    const air = spawn(game).createUnit(0, 'drone', cells[9]!);
    expect(ground.every((e) => e > 0)).toBe(true);
    expect(air).toBeGreaterThan(0);
    const goal = cells[cells.length - 1]!;
    command(game, 0, { t: 'move', units: [...ground, air], cell: goal });

    expect(game.getUnit(air)?.orders[0]?.kind).toBe('move');
    expect(ground.every((e) => game.getUnit(e)?.orders[0]?.kind === 'move')).toBe(true);
  });

  it('assigns distinct fallback goals when formation slots are exhausted', () => {
    const game = passiveGame(7310, 128, 128);
    const center = game.getCell(commander(game));
    const cells = freeGroundCells(game, center, 14, 24);
    const units = cells
      .slice(0, 4)
      .map((cell) => spawn(game).createUnit(0, 'infantry', cell));
    expect(units.every((e) => e > 0)).toBe(true);
    const blocked: number[] = [];
    for (let radius = 0; radius <= 12; radius++) {
      game.map.forEachInRingCells(center, radius, (cell) => blocked.push(cell));
    }
    game.map.setBlocked(blocked, 'land', true);

    const assign = (
      game as unknown as {
        slotsForGroup(units: number[], center: number): Map<number, number>;
      }
    ).slotsForGroup.bind(game);
    const slots = assign(units, center);
    expect(slots.size).toBe(units.length);
    expect(new Set([...slots.values()]).size).toBe(units.length);
    for (const [entity, slot] of slots) {
      expect(slot).not.toBe(game.getCell(entity));
    }
  });

  it('rejects out-of-bounds patrol destinations', () => {
    const game = passiveGame(7312, 128, 128);
    const unit = spawn(
      game,
    ).createUnit(0, 'infantry', freeGroundCells(game, game.getCell(commander(game)), 4, 18)[0]!);
    expect(unit).toBeGreaterThan(0);
    command(game, 0, { t: 'patrol', units: [unit], cell: -1 });
    expect(game.getUnit(unit)?.orders).toEqual([]);
  });

  it('rejects invalid match teams and local-player indexes', () => {
    const config = {
      seed: 1,
      localPlayer: 0,
      width: 64,
      height: 64,
      players: [
        { name: 'A', team: 0, isBot: false },
        { name: 'B', team: 32, isBot: false },
      ],
    };
    expect(() => new Game(config)).toThrow(/team/);
    expect(() => new Game({ ...config, localPlayer: 3 })).toThrow(/local player/);
  });

  it('returns an empty enemy summary for unknown teams', () => {
    const game = passiveGame(7321, 64, 64);
    expect(game.enemySummaryForTeam(99)).toEqual({
      armedUnits: [],
      air: 0,
      ground: 0,
      navy: 0,
      defense: 0,
      sawEnemy: false,
      sawUnits: false,
      sawBuildings: false,
    });
  });

  it('keeps path indexes valid when a move is retargeted mid-step', () => {
    const game = passiveGame(7313, 128, 128);
    const start = freeGroundCells(game, game.getCell(commander(game)), 6, 20)[0]!;
    const unit = spawn(game).createUnit(0, 'infantry', start);
    expect(unit).toBeGreaterThan(0);
    const goal = freeGroundCells(game, start, 20, 40)[0]!;
    command(game, 0, { t: 'move', units: [unit], cell: goal });
    expect(advanceUntil(game, () => (game.getUnit(unit)?.toCell ?? -1) >= 0, 1000)).toBe(true);
    const current = game.getCell(unit)!;
    command(game, 0, { t: 'move', units: [unit], cell: current });
    expect(advanceUntil(game, () => (game.getUnit(unit)?.toCell ?? -1) < 0, 1000)).toBe(true);
    const u = game.getUnit(unit)!;
    expect(u.pathIndex).toBeLessThanOrEqual(u.path.length);
    if (u.path.length === 0) expect(u.pathIndex).toBe(0);
  });

  it('does not replace a builder order when placement is rejected', () => {
    const game = passiveGame(7315, 128, 128);
    const rig = commander(game);
    const goal = freeGroundCells(game, game.getCell(rig), 10, 30)[0]!;
    command(game, 0, { t: 'move', units: [rig], cell: goal });
    const before = game.getUnit(rig)!.orders.slice();
    expect(before).toHaveLength(1);
    expect(before[0]?.kind).toBe('move');
    command(game, 0, { t: 'build', builders: [rig], defId: 'wall', cell: -1 });
    expect(game.getUnit(rig)!.orders).toEqual(before);
  });

  it('settles interpolation when an armed unit finishes its last order', () => {
    const game = passiveGame(7320, 128, 128);
    const tank = spawn(game).createUnit(
      0,
      'tank',
      freeGroundCells(game, game.getCell(commander(game)), 6, 14)[0]!,
    );
    const goal = freeGroundCells(game, game.getCell(tank), 8, 18)[0]!;
    command(game, 0, { t: 'move', units: [tank], cell: goal });
    expect(game.getUnit(tank)!.orders[0]?.kind).toBe('move');
    expect(
      advanceUntil(game, () => (game.getUnit(tank)?.toCell ?? -1) >= 0, 1000),
    ).toBe(true);
    expect(
      advanceUntil(
        game,
        () => {
          const u = game.getUnit(tank);
          return !!u && u.orders.length === 0 && u.toCell < 0;
        },
        3000,
      ),
    ).toBe(true);
    for (let i = 0; i < 4; i++) game.step([]);
    const tr = game.getTransform(tank)!;
    expect(tr.px).toBe(tr.x);
    expect(tr.py).toBe(tr.y);
    expect(tr.pz).toBe(tr.z);
    expect(tr.pyaw).toBe(tr.yaw);
    expect(tr.pturretYaw).toBe(tr.turretYaw);
  });

  it('creates a repair order for a damaged friendly unit', () => {
    const game = passiveGame(7309, 128, 128);
    const cells = freeGroundCells(game, game.getCell(commander(game)), 4, 20);
    const builder = spawn(game).createUnit(0, 'engineer', cells[0]!);
    const target = spawn(game).createUnit(0, 'tank', cells[1]!);
    expect(builder).toBeGreaterThan(0);
    expect(target).toBeGreaterThan(0);
    game.getHealth(target)!.hp = 10;

    command(game, 0, { t: 'repair', builders: [builder], target });

    expect(game.getUnit(builder)?.orders[0]?.kind).toBe('repair');
    expect(game.getUnit(builder)?.orders[0]?.target).toBe(target);
  });

  it('clears target locks when an explicitly targeted unit dies', () => {
    const game = passiveGame(7305, 128, 128);
    const rig = commander(game);
    const cells = freeGroundCells(game, game.getCell(rig), 5, 16);
    const tank = spawn(game).createUnit(0, 'tank', cells[0]!);
    const enemy = spawn(game).createUnit(1, 'tank', cells[1]!);
    expect(tank).toBeGreaterThan(0);
    expect(enemy).toBeGreaterThan(0);
    for (let i = 0; i < 10 && !game.isVisibleTo(0, enemy); i++) game.step([]);
    expect(game.isVisibleTo(0, enemy)).toBe(true);
    command(game, 0, { t: 'attack', units: [tank], target: enemy });
    game.step([]);
    expect(game.getUnit(tank)?.target).toBe(enemy);

    kill(game, enemy);
    game.step([]);

    expect(game.getUnit(tank)?.target).toBe(0);
    expect(game.getUnit(tank)?.orders).toEqual([]);
  });

  it('finishes a move when a friendly vehicle occupies the goal cell', () => {
    const game = passiveGame(7303, 128, 128);
    const center = game.getCell(commander(game));
    const goal = freeGroundCells(game, center, 5, 16)[0]!;
    const tank = spawn(game).createUnit(0, 'tank', goal);
    const start = freeGroundCells(game, center, 5, 16).find((cell) =>
      game.isCellFree(cell, 'ground'),
    )!;
    const infantry = spawn(game).createUnit(0, 'infantry', start);
    expect(tank).toBeGreaterThan(0);
    expect(infantry).toBeGreaterThan(0);
    command(game, 0, { t: 'move', units: [infantry], cell: goal });
    expect(game.getUnit(infantry)!.orders[0]?.kind).toBe('move');

    expect(
      advanceUntil(
        game,
        () => (game.getUnit(infantry)?.orders.length ?? 0) === 0,
        400,
      ),
    ).toBe(true);
    const end = game.getCell(infantry);
    expect(
      offsetDistance(
        game.map.colOf(end),
        game.map.rowOf(end),
        game.map.colOf(goal),
        game.map.rowOf(goal),
      ),
    ).toBe(1);
  });

  it('does not clear a host building block when an unstarted plan is removed', () => {
    const game = passiveGame(7307, 128, 128);
    const rig = commander(game);
    const cell = findAnchor(game, 'mex', game.getCell(rig), 18);
    expect(cell).toBeGreaterThanOrEqual(0);
    const host = spawn(game).createBuilding(0, 'mex', cell, true);
    const plan = spawn(game).createBuilding(0, 'mex2', cell, false);
    expect(host).toBeGreaterThan(0);
    expect(plan).toBeGreaterThan(0);
    expect(game.map.groundBlocked[cell]).toBe(1);

    command(game, 0, { t: 'selfDestruct', buildings: [plan] });
    game.step([]);

    expect(game.getBuilding(plan)).toBeUndefined();
    expect(game.map.groundBlocked[cell]).toBe(1);
    expect(game.getBuilding(host)).toBeDefined();
  });

  it('removes loaded cargo from command roles and selection', () => {
    const game = passiveGame(7306, 128, 128);
    const cells = freeGroundCells(game, game.getCell(commander(game)), 4, 28);
    const transport = spawn(game).createUnit(0, 'transport1', cells[0]!);
    const cargo = spawn(game).createUnit(0, 'infantry', cells[1]!);
    const selection = new SelectionModel(() => game, () => {});
    selection.select([transport, cargo], false);
    selection.assignGroup(0);
    expect(selection.controlGroupCounts()[0]).toBe(2);
    command(game, 0, { t: 'load', transports: [transport], units: [cargo] });
    expect(
      advanceUntil(game, () => (game.getUnit(transport)?.cargo.length ?? 0) === 1, 4000),
    ).toBe(true);

    const roles = selection.roles();
    expect(roles.units).toEqual([transport]);
    expect(roles.builders).toEqual([]);
    expect(roles.transports).toEqual([transport]);

    expect(selection.prune()).toBe(true);
    expect(selection.selection.has(cargo)).toBe(false);
    expect(selection.selection.has(transport)).toBe(true);
    expect(selection.controlGroupCounts()[0]).toBe(1);
    expect(selection.recallGroup(0)).toEqual([transport]);
  });

  it('clears a builder order immediately when its site is destroyed', () => {
    const game = passiveGame(7304, 128, 128);
    const rig = commander(game);
    const cell = findAnchor(game, 'factory', game.getCell(rig), 16);
    expect(cell).toBeGreaterThanOrEqual(0);
    const builder = spawn(game).createUnit(
      0,
      'engineer',
      freeGroundCells(game, game.getCell(rig), 4, 10)[0]!,
    );
    expect(builder).toBeGreaterThan(0);
    command(game, 0, { t: 'build', builders: [builder], defId: 'factory', cell });
    game.step([]);
    const site = game.buildings.find((e) => game.getBuilding(e)?.defId === 'factory');
    expect(site).toBeDefined();
    expect(game.getUnit(builder)?.orders[0]?.target).toBe(site);

    command(game, 0, { t: 'selfDestruct', buildings: [site!] });
    game.step([]);

    expect(game.getBuilding(site!)).toBeUndefined();
    expect(game.getUnit(builder)?.orders).toEqual([]);
  });

});
