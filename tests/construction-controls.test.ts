import { describe, expect, it } from 'vitest';
import { offsetDistance } from '../src/core/hex';
import { UNIT_DEFS } from '../src/sim/defs';
import type { Entity } from '../src/sim/ecs';
import type { Command } from '../src/sim/types';
import {
  advanceUntil,
  command,
  commander,
  engineer,
  findAnchor,
  freeGroundCells,
  ownBuildings,
  silenceUnitVision,
  spawn,
  passiveGame,
} from './helpers';

function nearCell(game: ReturnType<typeof passiveGame>, center: number): number {
  const neighbors: number[] = [];
  game.map.neighborsOf(center, neighbors);
  for (const cell of neighbors) {
    if (game.checkPlacement('wall', cell, 0).ok) return cell;
  }
  return findAnchor(game, 'wall', center, 3);
}

function site(
  game: ReturnType<typeof passiveGame>,
  cell: number,
  player = 0,
): Entity {
  const entity = spawn(game).createBuilding(player, 'wall', cell, false);
  expect(entity).toBeGreaterThan(0);
  return entity;
}

describe('construction controls and work allocation', () => {
  it('rejects overlapping unstarted plans from different structures', () => {
    const game = passiveGame(4242, 96, 96);
    const center = game.getCell(commander(game));
    const cell = freeGroundCells(game, center, 3, 24).find(
      (candidate) =>
        game.checkPlacement('power', candidate, 0).ok &&
        game.checkPlacement('radar', candidate, 0).ok,
    );
    expect(cell).toBeGreaterThanOrEqual(0);
    expect(spawn(game).createBuilding(0, 'power', cell!, false)).toBeGreaterThan(0);
    expect(spawn(game).createBuilding(0, 'radar', cell!, false)).toBe(0);
  });

  it('rejects a single-cell plan on a compact plan non-anchor cell', () => {
    const game = passiveGame(4243, 96, 96);
    const center = game.getCell(commander(game));
    const anchor = findAnchor(game, 'factory', center, 40);
    expect(anchor).toBeGreaterThanOrEqual(0);
    const placement = game.checkPlacement('factory', anchor, 0);
    expect(placement.ok).toBe(true);
    const nonAnchor = placement.cells.find(
      (cell) => cell !== anchor && game.checkPlacement('wall', cell, 0).ok,
    );
    expect(nonAnchor).toBeDefined();
    expect(spawn(game).createBuilding(0, 'factory', anchor, false)).toBeGreaterThan(0);
    expect(spawn(game).createBuilding(0, 'wall', nonAnchor!, false)).toBe(0);
  });

  it('abandons an unstarted plan when an enemy blocks the footprint too long', () => {
    const game = passiveGame(4416, 128, 128);
    const rig = commander(game);
    const target = nearCell(game, game.getCell(rig));
    expect(target).toBeGreaterThanOrEqual(0);
    const plan = site(game, target);
    const blocker = spawn(game).createBuilding(1, 'wall', target, true);
    expect(blocker).toBeGreaterThan(0);
    silenceUnitVision(game);
    command(game, 0, { t: 'assist', builders: [rig], target: plan });
    for (let i = 0; i < 340; i++) game.step([]);

    expect(game.getBuilding(plan)).toBeUndefined();
    const order = game.getUnit(rig)?.orders.find((entry) => entry.target === plan);
    expect(order).toBeUndefined();
  });

  it('does not start a remote footprint before its builder arrives', () => {
    const game = passiveGame(4411, 128, 128);
    const rig = commander(game);
    const rigCell = game.getCell(rig);
    let target = -1;
    for (let cell = 0; cell < game.map.cellCount && target < 0; cell++) {
      const d = Math.hypot(
        game.map.centerX(cell) - game.map.centerX(rigCell),
        game.map.centerZ(cell) - game.map.centerZ(rigCell),
      );
      if (d > 120 && game.checkPlacement('wall', cell, 0).ok) target = cell;
    }
    expect(target).toBeGreaterThanOrEqual(0);
    const assetsBefore = game.players[0]!.assets;
    command(game, 0, { t: 'build', builders: [rig], defId: 'wall', cell: target });
    const built = ownBuildings(game).find((e) => game.getBuilding(e)?.defId === 'wall')!;
    expect(game.getBuilding(built)!.started).toBe(false);
    expect(game.players[0]!.assets).toBe(assetsBefore);
    expect(game.isCellFree(target, 'ground')).toBe(true);
    for (let i = 0; i < 90; i++) {
      game.players[0]!.mass = 30000;
      game.players[0]!.energy = 30000;
      game.step([]);
    }
    expect(game.getBuilding(built)!.started).toBe(false);
    expect(game.getBuilding(built)!.progress).toBe(0);
    expect(game.getBuilding(built)!.active).toBe(false);
    expect(game.players[0]!.assets).toBe(assetsBefore);
  });

  it('clears an unstarted plan when its builders abandon it', () => {
    const game = passiveGame(4415, 128, 128);
    const rig = commander(game);
    const rigCell = game.getCell(rig);
    let target = -1;
    for (let cell = 0; cell < game.map.cellCount && target < 0; cell++) {
      const d = Math.hypot(
        game.map.centerX(cell) - game.map.centerX(rigCell),
        game.map.centerZ(cell) - game.map.centerZ(rigCell),
      );
      if (d > 120 && game.checkPlacement('wall', cell, 0).ok) target = cell;
    }
    expect(target).toBeGreaterThanOrEqual(0);
    command(game, 0, { t: 'build', builders: [rig], defId: 'wall', cell: target });
    const built = ownBuildings(game).find((e) => game.getBuilding(e)?.defId === 'wall')!;
    expect(built).toBeGreaterThan(0);
    expect(game.getBuilding(built)!.started).toBe(false);

    command(game, 0, { t: 'stop', units: [rig] });
    expect(game.getBuilding(built)).toBeUndefined();
    expect(game.isCellFree(target, 'ground')).toBe(true);
    expect(game.checkPlacement('wall', target, 0).ok).toBe(true);
  });

  it('paths to and completes a site outside immediate build range', () => {
    const game = passiveGame(4422, 128, 128);
    const rig = commander(game);
    const center = game.getCell(rig);
    const candidates = freeGroundCells(game, center, 26, 44);
    const target = candidates.find((cell) => game.checkPlacement('wall', cell, 0).ok);
    expect(target).toBeDefined();
    command(game, 0, { t: 'build', builders: [rig], defId: 'wall', cell: target! });
    for (let i = 0; i < 600; i++) {
      game.players[0]!.mass = 30000;
      game.players[0]!.energy = 30000;
      game.step([]);
    }
    const built = ownBuildings(game).find((e) => game.getBuilding(e)?.defId === 'wall')!;
    expect(game.getBuilding(built)!.started).toBe(true);
    expect(game.getBuilding(built)!.active || game.getBuilding(built)!.progress > 0).toBe(true);
    expect(game.isCellFree(target!, 'ground')).toBe(false);
  });

  it('couples construction progress and health', () => {
    const game = passiveGame(4412, 128, 128);
    silenceUnitVision(game);
    const rig = commander(game);
    const cell = nearCell(game, game.getCell(rig));
    const built = site(game, cell);
    command(game, 0, { t: 'assist', builders: [rig], target: built });
    game.players[0]!.mass = 30000;
    game.players[0]!.energy = 30000;
    for (let i = 0; i < 30; i++) game.step([]);
    const b = game.getBuilding(built)!;
    const h = game.getHealth(built)!;
    expect(b.progress).toBeGreaterThan(0);
    expect(b.progress).toBeLessThan(1);
    expect(h.hp).toBeGreaterThan(h.maxHp * 0.12 + 1);
    expect(h.hp).toBeCloseTo(h.maxHp * (0.12 + 0.88 * b.progress), 0);
  });

  it('keeps an assigned builder and resumes after a resource stall', () => {
    const game = passiveGame(4413, 128, 128);
    const rig = commander(game);
    const cell = nearCell(game, game.getCell(rig));
    const built = site(game, cell);
    command(game, 0, { t: 'assist', builders: [rig], target: built });
    const stalledAt = game.getBuilding(built)!.progress;
    for (let i = 0; i < 20; i++) {
      game.players[0]!.mass = 0;
      game.players[0]!.energy = 0;
      game.step([]);
    }
    expect(game.getUnit(rig)!.orders[0]?.kind).toBe('assist');
    const scarce = game.getBuilding(built)!.progress;
    expect(scarce).toBeGreaterThanOrEqual(stalledAt);
    game.players[0]!.mass = 30000;
    game.players[0]!.energy = 30000;
    for (let i = 0; i < 10; i++) game.step([]);
    expect(game.getBuilding(built)!.progress).toBeGreaterThan(scarce);
  });

  it('shares scarce resources across multiple construction sites', () => {
    const game = passiveGame(4414, 128, 128);
    const rig = commander(game);
    const eng = engineer(game);
    expect(eng).toBeDefined();
    const a = site(game, nearCell(game, game.getCell(rig)));
    const occupiedByA = new Set(game.getBuilding(a)!.cells);
    let b = 0;
    const engCell = game.getCell(eng!);
    for (const cell of freeGroundCells(game, engCell, 1, 20)) {
      if (
        offsetDistance(
          game.map.colOf(engCell),
          game.map.rowOf(engCell),
          game.map.colOf(cell),
          game.map.rowOf(cell),
        ) > 6
      ) {
        continue;
      }
      const placement = game.checkPlacement('wall', cell, 0);
      if (!placement.ok) continue;
      if (placement.cells.some((other) => occupiedByA.has(other))) continue;
      if (placement.cells.some((other) => !game.isCellFree(other))) continue;
      b = spawn(game).createBuilding(0, 'wall', cell, false);
      if (b > 0) break;
    }
    expect(b).toBeGreaterThan(0);
    game.players[0]!.mass = 0.2;
    game.players[0]!.energy = 1;
    game.step([
      { player: 0, cmd: { t: 'assist', builders: [rig], target: a } as Command },
      { player: 0, cmd: { t: 'assist', builders: [eng!], target: b } as Command },
    ]);
    const pa = game.getBuilding(a)!.progress;
    const pb = game.getBuilding(b)!.progress;
    const powerA = game.getBuilding(a)!.assistPower;
    const powerB = game.getBuilding(b)!.assistPower;
    expect(pa).toBeGreaterThan(0);
    expect(pb).toBeGreaterThan(0);
    expect(pa / powerA).toBeCloseTo(pb / powerB, 6);
  });

  it('pauses and resumes construction with the work command', () => {
    const game = passiveGame(4415, 128, 128);
    const rig = commander(game);
    const cell = nearCell(game, game.getCell(rig));
    const built = site(game, cell);
    command(game, 0, { t: 'assist', builders: [rig], target: built });
    game.players[0]!.mass = 30000;
    game.players[0]!.energy = 30000;
    for (let i = 0; i < 10; i++) game.step([]);
    const before = game.getBuilding(built)!.progress;
    command(game, 0, { t: 'toggleWork', units: [rig] });
    for (let i = 0; i < 20; i++) game.step([]);
    const paused = game.getBuilding(built)!.progress;
    expect(paused).toBeCloseTo(before, 5);
    expect(game.getUnit(rig)!.workPaused).toBe(true);
    command(game, 0, { t: 'toggleWork', units: [rig] });
    for (let i = 0; i < 10; i++) game.step([]);
    expect(game.getBuilding(built)!.progress).toBeGreaterThan(paused);
  });

  it('ignores pause commands for operational non-production structures', () => {
    const game = passiveGame(4417, 128, 128);
    const anchor = findAnchor(game, 'turret', game.getCell(commander(game)), 20);
    expect(anchor).toBeGreaterThanOrEqual(0);
    const turret = spawn(game).createBuilding(0, 'turret', anchor, true);
    expect(turret).toBeGreaterThan(0);
    command(game, 0, { t: 'toggleWork', buildings: [turret] });
    expect(game.getBuilding(turret)!.paused).toBe(false);
  });

  it('pauses and resumes a construction site directly', () => {
    const game = passiveGame(4424, 128, 128);
    const rig = commander(game);
    const built = site(game, nearCell(game, game.getCell(rig)));
    command(game, 0, { t: 'assist', builders: [rig], target: built });
    game.players[0]!.mass = 30000;
    game.players[0]!.energy = 30000;
    for (let i = 0; i < 10; i++) game.step([]);
    const before = game.getBuilding(built)!.progress;
    command(game, 0, { t: 'toggleWork', buildings: [built] });
    for (let i = 0; i < 15; i++) game.step([]);
    expect(game.getBuilding(built)!.progress).toBeCloseTo(before, 6);
    expect(game.getBuilding(built)!.paused).toBe(true);
    command(game, 0, { t: 'toggleWork', buildings: [built] });
    for (let i = 0; i < 10; i++) game.step([]);
    expect(game.getBuilding(built)!.progress).toBeGreaterThan(before);
  });

  it('does not start a paused construction plan when a builder arrives', () => {
    const game = passiveGame(4425, 128, 128);
    const rig = commander(game);
    const target = nearCell(game, game.getCell(rig));
    expect(target).toBeGreaterThanOrEqual(0);
    const plan = site(game, target);
    command(game, 0, { t: 'toggleWork', buildings: [plan] });
    command(game, 0, { t: 'assist', builders: [rig], target: plan });
    for (let i = 0; i < 6; i++) game.step([]);
    const building = game.getBuilding(plan)!;
    expect(building.paused).toBe(true);
    expect(building.started).toBe(false);

    command(game, 0, { t: 'toggleWork', buildings: [plan] });
    for (let i = 0; i < 4; i++) game.step([]);
    expect(game.getBuilding(plan)!.started).toBe(true);
  });

  it('pauses and resumes production and refunds proportional progress on cancel', () => {
    const game = passiveGame(4416, 128, 128);
    const cell = findAnchor(game, 'factory', game.startCellForPlayer[0]!, 12);
    expect(cell).toBeGreaterThanOrEqual(0);
    const factory = spawn(game).createBuilding(0, 'factory', cell, true);
    expect(factory).toBeGreaterThan(0);
    game.players[0]!.mass = 30000;
    game.players[0]!.energy = 30000;
    command(game, 0, { t: 'produce', buildings: [factory], defId: 'infantry' });
    for (let i = 0; i < 12; i++) game.step([]);
    const queue = game.getBuilding(factory)!.queue;
    expect(queue[0]!.progress).toBeGreaterThan(0);
    command(game, 0, { t: 'toggleWork', buildings: [factory] });
    const pausedAt = queue[0]!.progress;
    for (let i = 0; i < 20; i++) game.step([]);
    expect(game.getBuilding(factory)!.queue[0]!.progress).toBeCloseTo(pausedAt, 5);
    command(game, 0, { t: 'toggleWork', buildings: [factory] });
    for (let i = 0; i < 8; i++) game.step([]);
    const progress = game.getBuilding(factory)!.queue[0]!.progress;
    expect(progress).toBeGreaterThan(pausedAt);
    game.players[0]!.mass = 0;
    game.players[0]!.energy = 0;
    command(game, 0, { t: 'cancelProduction', building: factory, index: 0 });
    expect(game.getBuilding(factory)!.queue).toHaveLength(0);
    expect(game.players[0]!.mass).toBeGreaterThan(UNIT_DEFS['infantry']!.cost.mass * progress * 0.8);
    expect(game.players[0]!.energy).toBeGreaterThan(
      UNIT_DEFS['infantry']!.cost.energy * progress * 0.8,
    );
  });

  it('clears multiple production queues with one command', () => {
    const game = passiveGame(4417, 128, 128);
    const start = game.startCellForPlayer[0];
    const factories: Entity[] = [];
    const search = (from: number): Entity => {
      const cell = findAnchor(game, 'factory', from, 28);
      expect(cell).toBeGreaterThanOrEqual(0);
      return spawn(game).createBuilding(0, 'factory', cell, true);
    };
    factories.push(search(start!), search(start! + 900));
    for (const factory of factories) {
      command(game, 0, { t: 'produce', buildings: [factory], defId: 'infantry', count: 5 });
    }
    expect(game.getBuilding(factories[0]!)!.queue).toHaveLength(5);
    expect(game.getBuilding(factories[1]!)!.queue).toHaveLength(5);

    command(game, 0, { t: 'clearProduction', buildings: factories });

    for (const factory of factories) {
      expect(game.getBuilding(factory)!.queue).toHaveLength(0);
    }
  });

  it('queues production orders up to the facility cap', () => {
    const game = passiveGame(4418, 128, 128);
    const cell = findAnchor(game, 'factory', game.startCellForPlayer[0]!, 12);
    expect(cell).toBeGreaterThanOrEqual(0);
    const factory = spawn(game).createBuilding(0, 'factory', cell, true);
    expect(factory).toBeGreaterThan(0);
    for (let i = 0; i < 30; i++) {
      command(game, 0, { t: 'produce', buildings: [factory], defId: 'infantry', count: 10 });
    }
    const queue = game.getBuilding(factory)!.queue;
    // 30 × 10 requests clamp to the documented 256-order facility cap.
    expect(queue.length).toBe(256);
  });

  it('keeps a builder assigned to a factory across empty production queues', () => {
    const game = passiveGame(4419, 128, 128);
    const rig = commander(game);
    const rigCell = game.getCell(rig);
    let anchor = -1;
    for (let cell = 0; cell < game.map.cellCount && anchor < 0; cell++) {
      const distance = offsetDistance(
        game.map.colOf(rigCell),
        game.map.rowOf(rigCell),
        game.map.colOf(cell),
        game.map.rowOf(cell),
      );
      if (distance > 5) continue;
      if (game.checkPlacement('factory', cell, 0).ok) anchor = cell;
    }
    expect(anchor).toBeGreaterThanOrEqual(0);
    const factory = spawn(game).createBuilding(0, 'factory', anchor, true);
    expect(factory).toBeGreaterThan(0);
    game.players[0]!.mass = 30000;
    game.players[0]!.energy = 30000;

    command(game, 0, { t: 'assist', builders: [rig], target: factory });
    expect(
      advanceUntil(game, () => (game.getBuilding(factory)?.assistPower ?? 0) > 0, 300),
    ).toBe(true);
    expect(game.getUnit(rig)!.orders[0]?.kind).toBe('assist');

    command(game, 0, { t: 'produce', buildings: [factory], defId: 'infantry' });
    expect(
      advanceUntil(game, () => game.getBuilding(factory)!.queue.length === 0, 1200),
    ).toBe(true);
    game.step([]);
    expect(game.getUnit(rig)!.orders[0]?.kind).toBe('assist');
    expect(game.getBuilding(factory)!.assistPower).toBeGreaterThan(0);

    command(game, 0, { t: 'produce', buildings: [factory], defId: 'infantry' });
    expect(
      advanceUntil(game, () => (game.getBuilding(factory)!.queue[0]?.progress ?? 0) > 0, 120),
    ).toBe(true);
    expect(game.getUnit(rig)!.orders[0]?.kind).toBe('assist');
  });

  it('redirects repair of an unfinished site into construction assistance', () => {
    const game = passiveGame(4417, 128, 128);
    const rig = commander(game);
    const built = site(game, nearCell(game, game.getCell(rig)));
    command(game, 0, { t: 'repair', builders: [rig], target: built });
    expect(game.getUnit(rig)!.orders[0]?.kind).toBe('assist');
    expect(game.getUnit(rig)!.orders[0]?.kind).not.toBe('repair');
  });

  it('continues a queued build after the current site is damaged', () => {
    const game = passiveGame(4420, 128, 128);
    silenceUnitVision(game);
    const rig = commander(game);
    const firstCell = nearCell(game, game.getCell(rig));
    command(game, 0, { t: 'build', builders: [rig], defId: 'wall', cell: firstCell });
    const first = ownBuildings(game).find((e) => game.getBuilding(e)?.defId === 'wall')!;
    const secondCell = findAnchor(game, 'wall', game.getCell(rig), 4);
    expect(secondCell).toBeGreaterThanOrEqual(0);
    command(game, 0, { t: 'build', builders: [rig], defId: 'wall', cell: secondCell, queue: true });
    const second = ownBuildings(game).find(
      (e) => e !== first && game.getBuilding(e)?.defId === 'wall',
    )!;
    expect(second).toBeGreaterThan(0);
    for (let i = 0; i < 8; i++) game.step([]);
    game.getHealth(first)!.hp = 2;
    game.players[0]!.mass = 30000;
    game.players[0]!.energy = 30000;
    for (let i = 0; i < 500; i++) game.step([]);
    expect(game.getBuilding(first)!.active).toBe(true);
    expect(game.getHealth(first)!.hp).toBe(game.getHealth(first)!.maxHp);
    expect(game.getBuilding(second)!.active || game.getBuilding(second)!.progress > 0).toBe(true);
  });

  it('uses one six-hex support range for the commander and engineers', () => {
    const game = passiveGame(4426, 128, 128);
    const builders = [commander(game), engineer(game)!];
    expect(builders.every((e) => e > 0)).toBe(true);
    const seam = game as unknown as {
      inBuildRange(u: NonNullable<ReturnType<typeof game.getUnit>>, target: Entity): boolean;
    };
    for (const builder of builders) {
      const start = game.getCell(builder);
      const startQ = game.map.cellQ[start];
      const startR = game.map.cellRow[start];
      const atDistance = new Map<number, number>();
      for (let cell = 0; cell < game.map.cellCount && atDistance.size < 3; cell++) {
        const distance = (() => {
          const dq = startQ! - game.map.cellQ[cell]!;
          const dr = startR! - game.map.cellRow[cell]!;
          return (Math.abs(dq) + Math.abs(dr) + Math.abs(-dq - dr)) >> 1;
        })();
        if (distance < 6 || distance > 8 || atDistance.has(distance)) continue;
        if (!game.checkPlacement('wall', cell, 0).ok) continue;
        atDistance.set(distance, cell);
      }
      expect(atDistance.size).toBe(3);
      const u = game.getUnit(builder)!;
      for (const distance of [6, 7, 8]) {
        const target = spawn(game).createBuilding(0, 'wall', atDistance.get(distance)!, false);
        expect(target).toBeGreaterThan(0);
        const footprint = game.getBuilding(target)!.cells;
        const supportDistance = Math.min(
          ...footprint.map((cell) =>
            offsetDistance(
              game.map.colOf(start),
              game.map.rowOf(start),
              game.map.colOf(cell),
              game.map.rowOf(cell),
            ),
          ),
        );
        expect(seam.inBuildRange(u, target)).toBe(supportDistance <= 6);
      }
    }
  });

  it('queues a remote build plan outside all team vision', () => {
    const game = passiveGame(4436, 128, 128);
    const rig = commander(game);
    const player = game.players[0]!;
    const start = game.getCell(rig);
    let target = -1;
    for (let cell = 0; cell < game.map.cellCount; cell++) {
      if (player.visible[cell] !== 0 || player.explored[cell] !== 0) continue;
      if (
        offsetDistance(
          game.map.colOf(start),
          game.map.rowOf(start),
          game.map.colOf(cell),
          game.map.rowOf(cell),
        ) < 20
      ) {
        continue;
      }
      if (!game.checkPlacement('wall', cell, 0).ok) continue;
      target = cell;
      break;
    }
    expect(target).toBeGreaterThanOrEqual(0);
    const before = new Set(game.buildings);
    command(game, 0, { t: 'build', builders: [rig], defId: 'wall', cell: target });
    const site = game.buildings.find((e) => !before.has(e));
    expect(site).toBeDefined();
    expect(game.getBuilding(site!)?.anchor).toBe(target);
    expect(game.getBuilding(site!)?.started).toBe(false);
    expect(game.unstartedSitesView().has(site!)).toBe(true);
  });

  it('resumes a queued build after an intervening move order', () => {
    const game = passiveGame(4425, 128, 128);
    const rig = commander(game);
    const start = game.getCell(rig);
    const firstCell = nearCell(game, start);
    command(game, 0, { t: 'build', builders: [rig], defId: 'wall', cell: firstCell });
    const first = ownBuildings(game).find((e) => game.getBuilding(e)?.defId === 'wall')!;
    expect(first).toBeGreaterThan(0);
    const candidates = freeGroundCells(game, start, 2, 12).filter(
      (cell) => cell !== firstCell && game.checkPlacement('wall', cell, 0).ok,
    );
    expect(candidates.length).toBeGreaterThanOrEqual(2);
    const [moveCell, secondCell] = candidates;
    command(game, 0, { t: 'move', units: [rig], cell: moveCell!, queue: true });
    command(game, 0, { t: 'build', builders: [rig], defId: 'wall', cell: secondCell!, queue: true });
    const second = ownBuildings(game).find(
      (e) => e !== first && game.getBuilding(e)?.defId === 'wall',
    )!;
    expect(second).toBeGreaterThan(0);
    for (let i = 0; i < 800; i++) {
      game.players[0]!.mass = 30000;
      game.players[0]!.energy = 30000;
      game.step([]);
    }
    expect(game.getBuilding(first)!.active).toBe(true);
    expect(game.getBuilding(second)!.active).toBe(true);
  });

  it('right-clicking a working builder resolves to its construction target', () => {
    const game = passiveGame(4418, 128, 128);
    const rig = commander(game);
    const eng = engineer(game)!;
    const cell = nearCell(game, game.getCell(rig));
    command(game, 0, { t: 'build', builders: [rig], defId: 'wall', cell });
    const built = ownBuildings(game).find((e) => game.getBuilding(e)?.defId === 'wall')!;
    command(game, 0, { t: 'assist', builders: [eng], target: rig });
    expect(game.getUnit(eng)!.orders[0]?.target).toBe(built);
    expect(game.getUnit(eng)!.orders[0]?.kind).toBe('assist');
    expect(game.getUnit(eng)!.orders[0]?.follow).toBe(rig);
  });

  it('follows a moving constructor and joins its next construction job', () => {
    const game = passiveGame(4427, 128, 128);
    const helper = commander(game);
    const leader = engineer(game)!;
    const target = freeGroundCells(game, game.getCell(leader), 8, 20)[0];
    expect(target).toBeDefined();
    command(game, 0, { t: 'move', units: [leader], cell: target! });
    command(game, 0, { t: 'assist', builders: [helper], target: leader });
    expect(game.getUnit(helper)!.orders[0]?.kind).toBe('assist');
    expect(game.getUnit(helper)!.orders[0]?.target).toBe(leader);
    expect(game.getUnit(helper)!.orders[0]?.follow).toBe(leader);

    const cell = findAnchor(game, 'wall', game.getCell(leader), 4);
    expect(cell).toBeGreaterThanOrEqual(0);
    command(game, 0, { t: 'build', builders: [leader], defId: 'wall', cell });
    const site = ownBuildings(game).find((e) => game.getBuilding(e)?.defId === 'wall')!;
    game.step([]);
    expect(game.getUnit(helper)!.orders[0]?.target).toBe(site);
    expect(game.getUnit(helper)!.orders[0]?.kind).toBe('assist');
    expect(game.getUnit(helper)!.orders[0]?.follow).toBe(leader);
  });

  it('blocks T1 land builders from assisting advanced structures', () => {
    const game = passiveGame(4437, 128, 128);
    const rig = commander(game);
    const eng = engineer(game);
    expect(eng).toBeDefined();
    const anchor = findAnchor(game, 'turret2', game.getCell(rig), 40);
    expect(anchor).toBeGreaterThanOrEqual(0);
    const site = spawn(game).createBuilding(0, 'turret2', anchor, false);
    expect(site).toBeGreaterThan(0);
    command(game, 0, { t: 'assist', builders: [eng!], target: site });
    expect(game.getUnit(eng!)!.orders).toHaveLength(0);
  });

  it('moves friendly units out of a footprint before construction starts', () => {
    const game = passiveGame(4429, 128, 128);
    const rig = commander(game);
    const cell = nearCell(game, game.getCell(rig));
    const built = spawn(game).createBuilding(0, 'wall', cell, false);
    expect(built).toBeGreaterThan(0);
    const blocker = spawn(game).createUnit(0, 'infantry', cell);
    expect(blocker).toBeGreaterThan(0);
    const before = game.getTransform(blocker)!;
    const beforeX = before.x;
    const beforeZ = before.z;
    const beforeRevision = game.getUnit(blocker)!.visualRevision;
    command(game, 0, { t: 'assist', builders: [rig], target: built });
    expect(game.getCell(blocker)).not.toBe(cell);
    expect(game.getBuilding(built)!.started).toBe(true);
    expect(game.getBuilding(built)!.cells.includes(game.getCell(blocker))).toBe(false);
    const after = game.getTransform(blocker)!;
    expect(after.x === beforeX && after.z === beforeZ).toBe(false);
    expect(game.getUnit(blocker)!.visualRevision).toBeGreaterThan(beforeRevision);
  });

  it('allows area build plans over units without reserving them', () => {
    const game = passiveGame(4435, 128, 128);
    const rig = commander(game);
    const target = freeGroundCells(game, game.getCell(rig), 15, 30).find(
      (cell) => game.checkPlacement('wall', cell, 0).ok,
    );
    expect(target).toBeDefined();
    const blocker = spawn(game).createUnit(0, 'infantry', target!);
    expect(blocker).toBeGreaterThan(0);
    expect(game.checkPlacement('wall', target!, 0).ok).toBe(false);
    expect(game.checkPlacement('wall', target!, 0, true).ok).toBe(true);

    command(game, 0, {
      t: 'build',
      builders: [rig],
      defId: 'wall',
      cell: target!,
      queue: true,
      ignoreUnits: true,
    });
    const plan = ownBuildings(game).find(
      (e) => game.getBuilding(e)?.defId === 'wall' && game.getBuilding(e)?.anchor === target,
    );
    expect(plan).toBeGreaterThan(0);
    expect(game.getBuilding(plan!)!.started).toBe(false);
    expect(game.getCell(blocker)).toBe(target);

    for (let i = 0; i < 800; i++) {
      game.players[0]!.mass = 30000;
      game.players[0]!.energy = 30000;
      game.step([]);
    }
    expect(game.getBuilding(plan!)!.started).toBe(true);
    expect(game.getCell(blocker)).not.toBe(target);
    expect(game.getBuilding(plan!)!.cells).not.toContain(game.getCell(blocker));
  });

  it('does not displace enemy units from a construction footprint', () => {
    const game = passiveGame(4434, 128, 128);
    const rig = commander(game);
    const cell = nearCell(game, game.getCell(rig));
    const built = spawn(game).createBuilding(0, 'wall', cell, false);
    expect(built).toBeGreaterThan(0);
    const blocker = spawn(game).createUnit(1, 'infantry', cell);
    expect(blocker).toBeGreaterThan(0);
    command(game, 0, { t: 'assist', builders: [rig], target: built });
    expect(game.getCell(blocker)).toBe(cell);
    expect(game.getBuilding(built)!.started).toBe(false);
  });

  it('right-clicking a repairing constructor resolves to its repair target', () => {
    const game = passiveGame(4428, 128, 128);
    const helper = commander(game);
    const leader = engineer(game)!;
    const cell = nearCell(game, game.getCell(leader));
    const built = spawn(game).createBuilding(0, 'wall', cell, true);
    expect(built).toBeGreaterThan(0);
    game.getHealth(built)!.hp = game.getHealth(built)!.maxHp * 0.5;
    command(game, 0, { t: 'repair', builders: [leader], target: built });
    command(game, 0, { t: 'assist', builders: [helper], target: leader });
    const order = game.getUnit(helper)!.orders[0]!;
    expect(order.kind).toBe('repair');
    expect(order.target).toBe(built);
    expect(order.follow).toBe(leader);

    game.getHealth(built)!.hp = game.getHealth(built)!.maxHp;
    game.step([]);
    const resumed = game.getUnit(helper)!.orders[0]!;
    expect(resumed.kind).toBe('assist');
    expect(resumed.target).toBe(leader);
    expect(resumed.follow).toBe(leader);
  });

  it('allows one friendly unit into a vacating or head-on-swapping cell', () => {
    const game = passiveGame(4421, 128, 128);
    const center = game.startCellForPlayer[0];
    const neighbors: number[] = [];
    game.map.neighborsOf(center!, neighbors);
    const aCell = neighbors.find((cell) => game.isCellFree(cell));
    expect(aCell).toBeDefined();
    const aNeighbors: number[] = [];
    game.map.neighborsOf(aCell!, aNeighbors);
    const bCell = aNeighbors.find(
      (cell) => cell !== center && game.map.isGroundPassable(cell) && game.isCellFree(cell),
    );
    expect(bCell).toBeDefined();
    const a = spawn(game).createUnit(0, 'infantry', aCell!);
    const b = spawn(game).createUnit(0, 'infantry', bCell!);
    expect(a).toBeGreaterThan(0);
    expect(b).toBeGreaterThan(0);
    const seam = game as unknown as {
      cellFreeForMove(
        cell: number,
        domain: number,
        self: Entity,
        allowPassing: boolean,
      ): boolean;
    };
    const ua = game.getUnit(a)!;
    const ub = game.getUnit(b)!;
    expect(seam.cellFreeForMove(bCell!, ua.domain, a, true)).toBe(false);
    ua.path = [bCell!];
    ua.pathIndex = 0;
    ub.path = [aCell!];
    ub.pathIndex = 0;
    expect(seam.cellFreeForMove(bCell!, ua.domain, a, true)).toBe(true);
  });

  it('swaps two friendly units through a one-cell corridor', () => {
    const game = passiveGame(4423, 128, 128);
    let a = -1;
    let b = -1;
    for (let cell = 0; cell < game.map.cellCount && a < 0; cell++) {
      if (!game.map.isGroundPassable(cell) || !game.isCellFree(cell)) continue;
      const neighbors: number[] = [];
      game.map.neighborsOf(cell, neighbors);
      for (const other of neighbors) {
        if (other <= cell || !game.map.isGroundPassable(other) || !game.isCellFree(other)) continue;
        const sideCells = new Set<number>();
        for (const endpoint of [cell, other]) {
          const ring: number[] = [];
          game.map.neighborsOf(endpoint, ring);
          for (const side of ring) {
            if (side === cell || side === other) continue;
            if (!game.map.isGroundPassable(side)) continue;
            sideCells.add(side);
          }
        }
        // Build the one-cell corridor from terrain blockers rather than wall
        // structures, whose own footprints surround and overlap the corridor.
        game.map.setBlocked([...sideCells], 'land', true);
        a = cell;
        b = other;
        break;
      }
    }
    expect(a).toBeGreaterThanOrEqual(0);
    const unitA = spawn(game).createUnit(0, 'infantry', a);
    const unitB = spawn(game).createUnit(0, 'infantry', b);
    expect(unitA).toBeGreaterThan(0);
    expect(unitB).toBeGreaterThan(0);
    game.step([
      { player: 0, cmd: { t: 'move', units: [unitA], cell: b } },
      { player: 0, cmd: { t: 'move', units: [unitB], cell: a } },
    ]);
    for (let i = 0; i < 90; i++) game.step([]);
    expect(game.getUnit(unitA)!.cell).toBe(b);
    expect(game.getUnit(unitB)!.cell).toBe(a);
    // The authoritative occupancy and target index must follow the swap; the
    // old implementation left the first mover's destination unclaimed.
    expect(game.isCellFree(a)).toBe(false);
    expect(game.isCellFree(b)).toBe(false);
    expect(game.checkPlacement('wall', a, 0).ok).toBe(false);
    expect(game.checkPlacement('wall', b, 0).ok).toBe(false);
  });

  it('keeps air units in unique cells and moves them into unique slots', () => {
    const game = passiveGame(4419, 128, 128);
    const a = spawn(game).createUnit(0, 'drone', game.startCellForPlayer[0]! + 20);
    const duplicate = spawn(game).createUnit(0, 'drone', game.startCellForPlayer[0]! + 20);
    expect(duplicate).toBe(0);
    const b = spawn(game).createUnit(0, 'drone', game.startCellForPlayer[0]! + 21);
    expect(b).toBeGreaterThan(0);
    const startA = game.getCell(a);
    const startB = game.getCell(b);
    const target = Math.min(game.map.cellCount - 1, game.getCell(a) + 18);
    command(game, 0, { t: 'move', units: [a, b], cell: target });
    for (let i = 0; i < 120; i++) game.step([]);
    expect(game.getUnit(a)!.cell).not.toBe(game.getUnit(b)!.cell);
    expect(game.getCell(a) !== startA || game.getCell(b) !== startB).toBe(true);
  });
});
