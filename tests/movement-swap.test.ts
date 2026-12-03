import { describe, expect, it } from 'vitest';
import { offsetDistance } from '../src/core/hex';
import type { Transform, UnitComp } from '../src/sim/components';
import { Game } from '../src/sim/game';
import { DomainId } from '../src/sim/map';
import { advanceUntil, command, commander, findAnchor, freeGroundCells, passiveGame, spawn } from './helpers';

describe('corridor head-on pass', () => {
  it('settles a near-complete step through the public stop command', () => {
    const game = passiveGame(7202, 64, 64);
    const center = game.getCell(commander(game));
    const [start, target] = freeGroundCells(game, center, 6, 24);
    const unit = spawn(game).createUnit(0, 'infantry', start!);
    command(game, 0, { t: 'move', units: [unit], cell: target! });
    const advanced = advanceUntil(
      game,
      () => {
        const u = game.getUnit(unit);
        return !!u && u.toCell >= 0 && u.moveT >= 0.5;
      },
      4000,
    );
    expect(advanced).toBe(true);
    const component = game.getUnit(unit)!;
    const destination = component.toCell;
    const seams = game as unknown as { reservedGround: Uint32Array };
    command(game, 0, { t: 'stop', units: [unit] });
    expect(component.toCell).toBe(-1);
    expect(game.getCell(unit)).toBe(destination);
    expect(seams.reservedGround[destination!]).toBe(0);
    const transform = game.getTransform(unit)!;
    expect(transform.px).toBe(transform.x);
    expect(transform.py).toBe(transform.y);
    expect(transform.pz).toBe(transform.z);
    expect(transform.pyaw).toBe(transform.yaw);
    expect(transform.pturretYaw).toBe(transform.turretYaw);
  });

  it('snaps back a step stopped near its start instead of teleporting', () => {
    const game = passiveGame(7201, 128, 128);
    const center = game.getCell(commander(game));
    const [origin, target] = freeGroundCells(game, center, 8, 30);
    const unit = spawn(game).createUnit(0, 'infantry', origin!);
    const component = game.getUnit(unit)!;
    const seams = game as unknown as {
      settleActiveStep(
        entity: number,
        unit: NonNullable<UnitComp>,
      ): void;
      reservedGround: Uint32Array;
    };
    component.toCell = target!;
    component.moveT = 0.1;
    seams.reservedGround[target!] = unit;
    seams.settleActiveStep(unit, component);
    expect(game.getCell(unit)).toBe(origin);
    expect(component.toCell).toBe(-1);
    expect(seams.reservedGround[target!]).toBe(0);
  });

  it('restores origin occupancy when a held step aborts', () => {
    const game = passiveGame(7200, 128, 128);
    const center = game.getCell(commander(game));
    const cells = freeGroundCells(game, center, 8, 30);
    const blocked = cells[0]!;
    const neighbor = cells[1]!;
    const unit = spawn(game).createUnit(0, 'infantry', blocked);
    const seams = game as unknown as {
      holdBlockedStep(
        entity: number,
        unit: NonNullable<UnitComp>,
        transform: NonNullable<Transform>,
        dt: number,
      ): void;
      groundAt: Uint32Array;
    };
    const component = game.getUnit(unit)!;
    const transform = game.getTransform(unit)!;
    seams.groundAt[blocked] = 0;
    component.toCell = neighbor;
    component.moveT = 1;
    component.stuckTime = 1.1;
    seams.holdBlockedStep(unit, component, transform, 1 / 30);
    expect(seams.groundAt[blocked]).toBe(unit);
    expect(component.toCell).toBe(-1);
  });

  it('relocates a held mover when its origin is stolen and the target is blocked', () => {
    const game = passiveGame(7200, 128, 128);
    const center = game.getCell(commander(game));
    const cells = freeGroundCells(game, center, 8, 30);
    const origin = cells[0]!;
    const target = cells[1]!;
    const mover = spawn(game).createUnit(0, 'infantry', origin);
    const opponent = spawn(game).createUnit(1, 'infantry', target);
    const thief = spawn(game).createUnit(0, 'infantry', cells[2]!);
    const seams = game as unknown as {
      holdBlockedStep(
        entity: number,
        unit: NonNullable<UnitComp>,
        transform: NonNullable<Transform>,
        dt: number,
      ): void;
      groundAt: Uint32Array;
      reservedGround: Uint32Array;
    };
    const unit = game.getUnit(mover)!;
    const thiefUnit = game.getUnit(thief)!;
    // Model the post-pass state: a third unit already owns the origin and the
    // destination is held by a stationary opponent.
    seams.groundAt[origin] = thief;
    seams.groundAt[cells[2]!] = 0;
    thiefUnit.cell = origin;
    thiefUnit.cells = [origin];
    seams.reservedGround[target] = mover;
    unit.toCell = target;
    unit.moveT = 1;
    unit.stuckTime = 2.1;
    seams.holdBlockedStep(mover, unit, game.getTransform(mover)!, 1 / 30);
    expect(unit.toCell).toBe(-1);
    expect(game.getCell(mover)).not.toBe(origin);
    expect(game.getCell(opponent)).toBe(target);
    expect(game.getCell(thief)).toBe(origin);
  });

  it('does not settle two stopping units into one cell', () => {
    const game = passiveGame(7201, 128, 128);
    const center = game.getCell(commander(game));
    const cells = freeGroundCells(game, center, 8, 30);
    let x = -1;
    let y = -1;
    let z = -1;
    for (const candidate of cells) {
      const neighbors: number[] = [];
      game.map.neighborsOf(candidate, neighbors);
      for (const neighbor of neighbors) {
        if (!game.isCellFree(neighbor, 'ground')) continue;
        const next: number[] = [];
        game.map.neighborsOf(neighbor, next);
        const exit = next.find(
          (cell) => cell !== candidate && game.isCellFree(cell, 'ground'),
        );
        if (exit !== undefined) {
          x = candidate;
          y = neighbor;
          z = exit;
          break;
        }
      }
      if (x >= 0) break;
    }
    expect(x).toBeGreaterThanOrEqual(0);
    const a = spawn(game).createUnit(0, 'infantry', x);
    const b = spawn(game).createUnit(0, 'infantry', y);
    const c = spawn(game).createUnit(0, 'infantry', z);
    expect(a).toBeGreaterThan(0);
    expect(b).toBeGreaterThan(0);
    expect(c).toBeGreaterThan(0);
    const seams = game as unknown as {
      groundAt: Uint32Array;
      reservedGround: Uint32Array;
    };
    const aUnit = game.getUnit(a)!;
    const bUnit = game.getUnit(b)!;
    aUnit.toCell = y;
    aUnit.moveT = 0.5;
    bUnit.toCell = z;
    bUnit.moveT = 0.5;
    seams.reservedGround[y] = a;
    seams.reservedGround[z] = b;

    command(game, 0, { t: 'stop', units: [a, b] });

    expect(game.getCell(a)).not.toBe(game.getCell(b));
    expect(seams.groundAt[game.getCell(a)!]).toBe(a);
    expect(seams.groundAt[game.getCell(b)!]).toBe(b);
    expect(aUnit.toCell).toBe(-1);
    expect(bUnit.toCell).toBe(-1);
    expect(game.getCell(c)).toBe(z);
  });

  it('rejects passing held movers or an origin with a third reservation', () => {
    const game = passiveGame(7200, 128, 128);
    const center = game.getCell(commander(game));
    const cells = freeGroundCells(game, center, 8, 30);
    const a = cells[0]!;
    const b = cells[1]!;
    const other = cells[2]!;
    const unitA = spawn(game).createUnit(0, 'infantry', a);
    const unitB = spawn(game).createUnit(0, 'infantry', b);
    const unitC = spawn(game).createUnit(0, 'infantry', cells[3]!);
    const seams = game as unknown as {
      canPassFriendly(
        blocker: number,
        domain: number,
        self: number,
        blockedCell: number,
      ): boolean;
      reservedGround: Uint32Array;
    };
    const aUnit = game.getUnit(unitA)!;
    const bUnit = game.getUnit(unitB)!;

    bUnit.toCell = other;
    bUnit.moveT = 1;
    expect(seams.canPassFriendly(unitB, 0, unitA, b)).toBe(false);
    bUnit.moveT = 0;
    expect(seams.canPassFriendly(unitB, 0, unitA, b)).toBe(true);

    bUnit.toCell = -1;
    bUnit.path = [a];
    bUnit.pathIndex = 0;
    seams.reservedGround[a] = unitC;
    expect(seams.canPassFriendly(unitB, 0, unitA, b)).toBe(false);
    seams.reservedGround[a] = 0;
    expect(seams.canPassFriendly(unitB, 0, unitA, b)).toBe(true);
    expect(aUnit.cell).toBe(a);
  });

  it('claims the sidestep assigned by auto-push', () => {
    const game = passiveGame(7200, 128, 128);
    const center = game.getCell(commander(game));
    const cells = freeGroundCells(game, center, 8, 30);
    const blockerCell = cells[0]!;
    let pusherCell = -1;
    let sidestep = -1;
    const neighbors: number[] = [];
    game.map.neighborsOf(blockerCell, neighbors);
    for (const cell of neighbors) {
      if (!game.map.isGroundPassable(cell) || !game.isCellFree(cell, 'ground')) continue;
      if (pusherCell < 0) pusherCell = cell;
      else {
        sidestep = cell;
        break;
      }
    }
    expect(pusherCell).toBeGreaterThanOrEqual(0);
    expect(sidestep).toBeGreaterThanOrEqual(0);
    const pusher = spawn(game).createUnit(0, 'infantry', pusherCell);
    const blocker = spawn(game).createUnit(0, 'infantry', blockerCell);
    const seams = game as unknown as {
      tryPushBlocker(pusher: number, unit: NonNullable<UnitComp>, blocked: number): void;
      formationCells: Map<number, number>[];
    };
    const pusherUnit = game.getUnit(pusher)!;
    seams.tryPushBlocker(pusher, pusherUnit, blockerCell);
    const order = game.getUnit(blocker)?.orders[0];
    expect(order?.kind).toBe('move');
    expect(order?.cell).not.toBe(blockerCell);
    expect(seams.formationCells[DomainId.Ground]!.get(order!.cell * 32)).toBe(blocker);
  });

  it('does not treat a queued move as an immediate departure for swaps', () => {
    const game = passiveGame(7200, 128, 128);
    const center = game.getCell(commander(game));
    const cells = freeGroundCells(game, center, 8, 30);
    let target = -1;
    let moverCell = -1;
    for (const candidate of cells) {
      const neighbors: number[] = [];
      game.map.neighborsOf(candidate, neighbors);
      const neighbor = neighbors.find(
        (cell) => game.map.isGroundPassable(cell) && game.isCellFree(cell, 'ground'),
      );
      if (neighbor !== undefined) {
        target = candidate;
        moverCell = neighbor;
        break;
      }
    }
    expect(target).toBeGreaterThanOrEqual(0);
    const stationary = spawn(game).createUnit(0, 'infantry', target);
    const mover = spawn(game).createUnit(0, 'infantry', moverCell);
    expect(stationary).toBeGreaterThan(0);
    expect(mover).toBeGreaterThan(0);
    const far = freeGroundCells(game, center, 20, 40)[0]!;
    const stationaryUnit = game.getUnit(stationary)!;
    stationaryUnit.orders = [
      { kind: 'move', cell: target, target: 0, origin: target },
    ];
    game.step([
      { player: 0, cmd: { t: 'move', units: [mover], cell: target } },
      { player: 0, cmd: { t: 'move', units: [stationary], cell: far, queue: true } },
    ]);
    const destination = game.getUnit(mover)?.orders[0]?.cell;
    expect(destination).not.toBe(target);
    expect(destination).toBeDefined();
  });

  it('does not treat a rejected command as a departure', () => {
    const game = passiveGame(7200, 128, 128);
    const center = game.getCell(commander(game));
    const cells = freeGroundCells(game, center, 8, 30);
    let target = -1;
    let moverCell = -1;
    for (const candidate of cells) {
      const neighbors: number[] = [];
      game.map.neighborsOf(candidate, neighbors);
      const neighbor = neighbors.find(
        (cell) => game.map.isGroundPassable(cell) && game.isCellFree(cell, 'ground'),
      );
      if (neighbor !== undefined) {
        target = candidate;
        moverCell = neighbor;
        break;
      }
    }
    expect(target).toBeGreaterThanOrEqual(0);
    const stationary = spawn(game).createUnit(0, 'infantry', target);
    const mover = spawn(game).createUnit(0, 'infantry', moverCell);
    expect(stationary).toBeGreaterThan(0);
    expect(mover).toBeGreaterThan(0);
    game.step([
      { player: 0, cmd: { t: 'patrol', units: [stationary], cell: 999999 } },
      { player: 0, cmd: { t: 'move', units: [mover], cell: target } },
    ]);
    expect(game.getUnit(stationary)?.orders).toHaveLength(0);
    const destination = game.getUnit(mover)?.orders[0]?.cell;
    expect(destination).not.toBe(target);
    expect(destination).toBeDefined();
  });

  it('does not mark a unit departing when a later stop cancels its move', () => {
    const game = passiveGame(7200, 128, 128);
    const center = game.getCell(commander(game));
    const cells = freeGroundCells(game, center, 8, 30);
    let target = -1;
    let moverCell = -1;
    for (const candidate of cells) {
      const neighbors: number[] = [];
      game.map.neighborsOf(candidate, neighbors);
      const neighbor = neighbors.find(
        (cell) => game.map.isGroundPassable(cell) && game.isCellFree(cell, 'ground'),
      );
      if (neighbor !== undefined) {
        target = candidate;
        moverCell = neighbor;
        break;
      }
    }
    expect(target).toBeGreaterThanOrEqual(0);
    const stationary = spawn(game).createUnit(0, 'infantry', target);
    const mover = spawn(game).createUnit(0, 'infantry', moverCell);
    const far = freeGroundCells(game, center, 20, 40)[0]!;
    game.step([
      { player: 0, cmd: { t: 'move', units: [stationary], cell: far } },
      { player: 0, cmd: { t: 'stop', units: [stationary] } },
      { player: 0, cmd: { t: 'move', units: [mover], cell: target } },
    ]);
    expect(game.getUnit(stationary)?.orders).toHaveLength(0);
    expect(game.getUnit(mover)?.orders[0]?.cell).not.toBe(target);
  });

  it('does not treat a move overwritten by a later same-cell move as a departure', () => {
    const game = passiveGame(7200, 128, 128);
    const center = game.getCell(commander(game));
    const cells = freeGroundCells(game, center, 8, 30);
    let target = -1;
    let moverCell = -1;
    for (const candidate of cells) {
      const neighbors: number[] = [];
      game.map.neighborsOf(candidate, neighbors);
      const neighbor = neighbors.find(
        (cell) => game.map.isGroundPassable(cell) && game.isCellFree(cell, 'ground'),
      );
      if (neighbor !== undefined) {
        target = candidate;
        moverCell = neighbor;
        break;
      }
    }
    expect(target).toBeGreaterThanOrEqual(0);
    const stationary = spawn(game).createUnit(0, 'infantry', target);
    const mover = spawn(game).createUnit(0, 'infantry', moverCell);
    const far = freeGroundCells(game, center, 20, 40)[0]!;
    game.step([
      { player: 0, cmd: { t: 'move', units: [stationary], cell: far } },
      { player: 0, cmd: { t: 'move', units: [stationary], cell: target } },
      { player: 0, cmd: { t: 'move', units: [mover], cell: target } },
    ]);
    expect(game.getCell(stationary)).toBe(target);
    expect(game.getUnit(stationary)?.orders).toEqual([]);
    expect(game.getUnit(mover)?.orders[0]?.cell).not.toBe(target);
  });

  it('shares departure marks across same-team player buckets', () => {
    const game = new Game({
      seed: 7233,
      localPlayer: 0,
      width: 128,
      height: 128,
      players: [
        { name: 'ALPHA', team: 0, isBot: false },
        { name: 'BETA', team: 0, isBot: false },
      ],
    });
    let target = -1;
    let adjacent = -1;
    for (let candidate = 0; candidate < game.map.cellCount; candidate++) {
      if (!game.map.isGroundPassable(candidate) || !game.isCellFree(candidate, 'ground')) {
        continue;
      }
      const neighbors: number[] = [];
      game.map.neighborsOf(candidate, neighbors);
      const neighbor = neighbors.find(
        (cell) => game.map.isGroundPassable(cell) && game.isCellFree(cell, 'ground'),
      );
      if (neighbor !== undefined) {
        target = candidate;
        adjacent = neighbor;
        break;
      }
    }
    expect(target).toBeGreaterThanOrEqual(0);
    const departing = spawn(game).createUnit(0, 'infantry', target);
    const teammate = spawn(game).createUnit(1, 'infantry', adjacent);
    const far = freeGroundCells(game, target, 20, 40)[0]!;
    game.step([
      { player: 0, cmd: { t: 'move', units: [departing], cell: far } },
      { player: 1, cmd: { t: 'move', units: [teammate], cell: target } },
    ]);
    expect(game.getUnit(teammate)?.orders[0]?.cell).toBe(target);
  });

  it('does not reuse a cell claimed by another unit through the departure exception', () => {
    const game = passiveGame(7200, 128, 128);
    const center = game.getCell(commander(game));
    const cells = freeGroundCells(game, center, 8, 30);
    let target = -1;
    let adjacent = -1;
    for (const candidate of cells) {
      const neighbors: number[] = [];
      game.map.neighborsOf(candidate, neighbors);
      const neighbor = neighbors.find(
        (cell) => game.map.isGroundPassable(cell) && game.isCellFree(cell, 'ground'),
      );
      if (neighbor !== undefined) {
        target = candidate;
        adjacent = neighbor;
        break;
      }
    }
    expect(target).toBeGreaterThanOrEqual(0);
    const applicant = spawn(game).createUnit(0, 'infantry', adjacent);
    const occupant = spawn(game).createUnit(0, 'infantry', target);
    const claimantCell = cells.find((cell) => cell !== target && cell !== adjacent);
    expect(claimantCell).toBeDefined();
    const claimant = spawn(game).createUnit(0, 'infantry', claimantCell!);
    expect(applicant).toBeGreaterThan(0);
    expect(occupant).toBeGreaterThan(0);
    expect(claimant).toBeGreaterThan(0);
    const seams = game as unknown as {
      departingUnits: Set<number>;
      formationCells: Map<number, number>[];
      claimFormationCell(domain: DomainId, cell: number, entity: number): void;
      sanitizedMoveGoal(entity: number, unit: NonNullable<UnitComp>, goal: number): number;
    };
    seams.claimFormationCell(DomainId.Ground, target, claimant);
    expect(seams.formationCells[DomainId.Ground]!.get(target * 32)).toBe(claimant);
    seams.departingUnits.add(occupant);
    const goal = seams.sanitizedMoveGoal(applicant, game.getUnit(applicant)!, target);
    expect(goal).not.toBe(target);
    expect(seams.formationCells[DomainId.Ground]!.get(target * 32)).toBe(claimant);
  });

  it('does not treat a move overridden by a later build as a departure', () => {
    const game = passiveGame(7200, 128, 128);
    const center = game.getCell(commander(game));
    const cells = freeGroundCells(game, center, 8, 30);
    let target = -1;
    let moverCell = -1;
    for (const candidate of cells) {
      const neighbors: number[] = [];
      game.map.neighborsOf(candidate, neighbors);
      const neighbor = neighbors.find(
        (cell) => game.map.isGroundPassable(cell) && game.isCellFree(cell, 'ground'),
      );
      if (neighbor !== undefined) {
        target = candidate;
        moverCell = neighbor;
        break;
      }
    }
    expect(target).toBeGreaterThanOrEqual(0);
    const stationary = spawn(game).createUnit(0, 'engineer', target);
    const mover = spawn(game).createUnit(0, 'infantry', moverCell);
    const far = freeGroundCells(game, center, 20, 40)[0]!;
    const site = findAnchor(game, 'wall', target, 12);
    expect(site).toBeGreaterThanOrEqual(0);
    game.step([
      { player: 0, cmd: { t: 'move', units: [stationary], cell: far } },
      { player: 0, cmd: { t: 'build', builders: [stationary], defId: 'wall', cell: site } },
      { player: 0, cmd: { t: 'move', units: [mover], cell: target } },
    ]);
    expect(game.getUnit(stationary)?.orders[0]?.kind).toBe('build');
    expect(game.getUnit(mover)?.orders[0]?.cell).not.toBe(target);
  });

  it('does not push an idle blocker onto a cell claimed by the waiting unit', () => {
    const game = passiveGame(7200, 128, 128);
    const center = game.getCell(commander(game));
    const cells = freeGroundCells(game, center, 8, 30);
    let blockerCell = -1;
    let claimedCell = -1;
    let alternativeCell = -1;
    let waitingCell = -1;
    for (const candidate of cells) {
      const neighbors: number[] = [];
      game.map.neighborsOf(candidate, neighbors);
      const free = neighbors
        .filter((cell) => game.map.isGroundPassable(cell) && game.isCellFree(cell, 'ground'))
        .sort((a, b) => a - b);
      if (free.length < 2) continue;
      blockerCell = candidate;
      claimedCell = free[0]!;
      alternativeCell = free[1]!;
      waitingCell = cells.find(
        (cell) => cell !== candidate && !neighbors.includes(cell),
      )!;
      break;
    }
    expect(blockerCell).toBeGreaterThanOrEqual(0);
    const blocker = spawn(game).createUnit(0, 'infantry', blockerCell);
    const waiting = spawn(game).createUnit(0, 'infantry', waitingCell);
    expect(blocker).toBeGreaterThan(0);
    expect(waiting).toBeGreaterThan(0);
    const seams = game as unknown as {
      formationCells: Map<number, number>[];
      claimFormationCell(domain: DomainId, cell: number, entity: number): void;
      tryPushBlocker(entity: number, unit: NonNullable<UnitComp>, cell: number): void;
    };
    const neighbors: number[] = [];
    game.map.neighborsOf(blockerCell, neighbors);
    game.map.setBlocked(
      neighbors.filter((cell) => cell !== claimedCell && cell !== alternativeCell),
      'land',
      true,
    );
    seams.claimFormationCell(DomainId.Ground, claimedCell, waiting);
    seams.tryPushBlocker(waiting, game.getUnit(waiting)!, blockerCell);
    expect(game.getUnit(blocker)?.orders[0]?.cell).toBe(alternativeCell);
    expect(seams.formationCells[DomainId.Ground]!.get(claimedCell * 32)).toBe(waiting);
  });

  it('does not finish an infantry order on a departing friendly vehicle', () => {
    const game = passiveGame(7200, 128, 128);
    const center = game.getCell(commander(game));
    const cells = freeGroundCells(game, center, 8, 30);
    let target = -1;
    let moverCell = -1;
    for (const candidate of cells) {
      const neighbors: number[] = [];
      game.map.neighborsOf(candidate, neighbors);
      const neighbor = neighbors.find(
        (cell) => game.map.isGroundPassable(cell) && game.isCellFree(cell, 'ground'),
      );
      if (neighbor !== undefined) {
        target = candidate;
        moverCell = neighbor;
        break;
      }
    }
    expect(target).toBeGreaterThanOrEqual(0);
    const vehicle = spawn(game).createUnit(0, 'buggy', target);
    const mover = spawn(game).createUnit(0, 'infantry', moverCell);
    expect(vehicle).toBeGreaterThan(0);
    expect(mover).toBeGreaterThan(0);
    const far = freeGroundCells(game, center, 20, 40)[0]!;
    game.step([
      { player: 0, cmd: { t: 'move', units: [mover], cell: target } },
      { player: 0, cmd: { t: 'move', units: [vehicle], cell: far } },
    ]);
    const order = game.getUnit(mover)?.orders[0];
    expect(order).toBeDefined();
    expect(order?.cell).not.toBe(target);
  });

  it('lets a blocked unit follow a claimed sidestep out of a corridor', () => {
    const game = passiveGame(7200, 128, 128);
    const line = [11197, 11198, 11199, 11200];
    for (let i = 1; i < line.length; i++) {
      expect(
        offsetDistance(
          game.map.colOf(line[i - 1]!),
          game.map.rowOf(line[i - 1]!),
          game.map.colOf(line[i]!),
          game.map.rowOf(line[i]!),
        ),
      ).toBe(1);
    }
    for (const cell of line) expect(game.map.isGroundPassable(cell)).toBe(true);
    const corridor = new Set(line);
    const blocked: number[] = [];
    for (const cell of line) {
      const neighbors: number[] = [];
      game.map.neighborsOf(cell, neighbors);
      for (const neighbor of neighbors) {
        if (!corridor.has(neighbor) && game.map.isGroundPassable(neighbor)) {
          blocked.push(neighbor);
        }
      }
    }
    game.map.setBlocked(blocked, 'land', true);
    const blocker = spawn(game).createUnit(0, 'engineer', line[1]!);
    const mover = spawn(game).createUnit(0, 'engineer', line[0]!);
    command(game, 0, { t: 'move', units: [mover], cell: line[2]! });
    expect(advanceUntil(game, () => game.getUnit(mover)?.orders.length === 0, 600)).toBe(true);
    expect(game.getCell(mover)).toBe(line[2]);
    expect(game.getCell(blocker)).not.toBe(line[1]);
  });

  it('lets two units pass each other in a one-cell-wide corridor', () => {
    const game = passiveGame(7200, 128, 128);
    const center = game.getCell(commander(game));

    // Grow a chain through free ground with a free continuation at every step.
    const free = new Set(freeGroundCells(game, center, 6, 30));
    let line: number[] = [];
    outer: for (const start of free) {
      const cells = [start];
      let current = start;
      while (cells.length < 8) {
        const neighbors: number[] = [];
        game.map.neighborsOf(current, neighbors);
        const candidates = neighbors.filter(
          (cell) => free.has(cell) && !cells.includes(cell) && game.map.isGroundPassable(cell),
        );
        let chosen = -1;
        for (const cell of candidates) {
          const next: number[] = [];
          game.map.neighborsOf(cell, next);
          if (next.some((neighbor) => free.has(neighbor) && !cells.includes(neighbor))) {
            chosen = cell;
            break;
          }
        }
        if (chosen < 0) continue outer;
        cells.push(chosen);
        current = chosen;
      }
      line = cells;
      break;
    }
    expect(line).toHaveLength(8);

    const corridor = new Set(line);
    const blocked: number[] = [];
    for (const cell of line) {
      const neighbors: number[] = [];
      game.map.neighborsOf(cell, neighbors);
      for (const neighbor of neighbors) {
        if (!corridor.has(neighbor) && game.map.isGroundPassable(neighbor)) {
          blocked.push(neighbor);
        }
      }
    }
    game.map.setBlocked(blocked, 'land', true);

    const a = spawn(game).createUnit(0, 'infantry', line[0]!);
    const b = spawn(game).createUnit(0, 'infantry', line[7]!);
    expect(a).toBeGreaterThan(0);
    expect(b).toBeGreaterThan(0);

    game.step([
      { player: 0, cmd: { t: 'move', units: [a], cell: line[5]! } },
      { player: 0, cmd: { t: 'move', units: [b], cell: line[2]! } },
    ]);

    const finished = advanceUntil(
      game,
      () => game.getUnit(a)!.orders.length === 0 && game.getUnit(b)!.orders.length === 0,
      600,
    );
    expect(finished).toBe(true);
    expect(game.getCell(a)).toBe(line[5]);
    expect(game.getCell(b)).toBe(line[2]);
    expect(game.getUnit(a)!.orders).toHaveLength(0);
    expect(game.getUnit(b)!.orders).toHaveLength(0);

    const seams = game as unknown as { groundAt: Uint32Array };
    expect(seams.groundAt[line[5]!]).toBe(a);
    expect(seams.groundAt[line[2]!]).toBe(b);
  });
});
