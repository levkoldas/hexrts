import { describe, expect, it } from 'vitest';
import { DomainId } from '../src/sim/map';
import type { Order } from '../src/sim/components';
import { offsetDistance } from '../src/core/hex';
import { splitOrderCommand } from '../src/orders';
import { command, commander, freeGroundCells, passiveGame, spawn } from './helpers';

interface FormationSeams {
  slotsForGroup(units: number[], center: number): Map<number, number>;
  claimFormationCell(domain: DomainId, cell: number, e: number): void;
  finishOrder(unit: { orders: Order[] }): void;
  completeMoveOrder(unit: { orders: Order[] }, order: Order): void;
  formationCells: Map<number, number>[];
  formationOwners: Map<number, Set<number>>[];
}

describe('multi-unit formation orders', () => {
  it('does not reuse formation cells across protocol-sized command chunks', () => {
    const game = passiveGame(7313, 128, 128);
    const center = game.getCell(commander(game));
    const units: number[] = [];
    for (const cell of freeGroundCells(game, center, 1, 40)) {
      if (units.length >= 300) break;
      const unit = spawn(game).createUnit(0, 'infantry', cell);
      if (unit) units.push(unit);
    }
    expect(units).toHaveLength(300);
    const seams = game as unknown as FormationSeams;
    for (const claims of seams.formationCells) claims.clear();
    for (const owners of seams.formationOwners) owners.clear();
    const first = seams.slotsForGroup(units.slice(0, 256), center);
    for (const [e, cell] of first) seams.claimFormationCell(DomainId.Ground, cell, e);
    const second = seams.slotsForGroup(units.slice(256), center);
    for (const [e, cell] of second) seams.claimFormationCell(DomainId.Ground, cell, e);
    const destinations = [...first.values(), ...second.values()];
    expect(first.size).toBe(256);
    expect(second.size).toBe(44);
    expect(new Set(destinations).size).toBe(units.length);
  });

  it('applies protocol-sized split move chunks with unique live destinations', () => {
    const game = passiveGame(7314, 128, 128);
    const center = game.getCell(commander(game));
    const units: number[] = [];
    for (const cell of freeGroundCells(game, center, 1, 50)) {
      if (units.length >= 512) break;
      const unit = spawn(game).createUnit(0, 'infantry', cell);
      if (unit) units.push(unit);
    }
    expect(units).toHaveLength(512);
    const goal = freeGroundCells(game, center, 55, 64)[0]!;
    const parts = splitOrderCommand({ t: 'move', units, cell: goal });
    expect(parts.length).toBeGreaterThan(1);
    game.step(parts.map((cmd) => ({ player: 0, cmd })));
    const destinations = units
      .map((e) => game.getUnit(e)?.orders[0]?.cell)
      .filter((cell): cell is number => cell !== undefined);
    expect(destinations.length).toBeGreaterThan(256);
    expect(new Set(destinations).size).toBe(destinations.length);
    for (const part of parts) {
      if (part.t !== 'move') throw new Error('split command must be a move');
      const live = part.units.filter((e) => game.getUnit(e)?.orders.length).length;
      expect(live).toBeGreaterThan(160);
    }
  });

  it('releases a stopped unit claim for a later same-tick command', () => {
    const game = passiveGame(7319, 128, 128);
    const center = game.getCell(commander(game));
    const cells = freeGroundCells(game, center, 8, 30);
    const a = spawn(game).createUnit(0, 'infantry', cells[0]!);
    const b = spawn(game).createUnit(0, 'infantry', cells[1]!);
    const goal = freeGroundCells(game, center, 14, 30)[0]!;
    game.step([
      { player: 0, cmd: { t: 'move', units: [a], cell: goal } },
      { player: 0, cmd: { t: 'stop', units: [a] } },
      { player: 0, cmd: { t: 'move', units: [b], cell: goal } },
    ]);
    expect(game.getUnit(b)?.orders[0]?.cell).toBe(goal);
  });

  it('redirects later same-tick commands away from patrol and queued claims', () => {
    const patrolGame = passiveGame(7320, 128, 128);
    const patrolCenter = patrolGame.getCell(commander(patrolGame));
    const patrolCells = freeGroundCells(patrolGame, patrolCenter, 8, 30);
    const patroller = spawn(patrolGame).createUnit(0, 'infantry', patrolCells[0]!);
    const mover = spawn(patrolGame).createUnit(0, 'infantry', patrolCells[1]!);
    const claimed = freeGroundCells(patrolGame, patrolCenter, 14, 30)[0]!;
    patrolGame.step([
      { player: 0, cmd: { t: 'patrol', units: [patroller], cell: claimed } },
      { player: 0, cmd: { t: 'move', units: [mover], cell: claimed } },
    ]);
    const patrolRedirect = patrolGame.getUnit(mover)?.orders[0];
    expect(patrolRedirect?.kind).toBe('move');
    expect(patrolRedirect?.cell).toBeDefined();
    expect(patrolRedirect?.cell).not.toBe(claimed);
    expect(patrolRedirect?.cell).not.toBe(patrolCells[1]);

    const queueGame = passiveGame(7321, 128, 128);
    const queueCenter = queueGame.getCell(commander(queueGame));
    const queueCells = freeGroundCells(queueGame, queueCenter, 8, 30);
    const first = spawn(queueGame).createUnit(0, 'infantry', queueCells[0]!);
    const second = spawn(queueGame).createUnit(0, 'infantry', queueCells[1]!);
    const contested = freeGroundCells(queueGame, queueCenter, 14, 30)[0]!;
    queueGame.step([
      { player: 0, cmd: { t: 'move', units: [first], cell: contested } },
      { player: 0, cmd: { t: 'move', units: [second], cell: contested, queue: true } },
    ]);
    const queueRedirect = queueGame.getUnit(second)?.orders[0];
    expect(queueRedirect?.kind).toBe('move');
    expect(queueRedirect?.cell).toBeDefined();
    expect(queueRedirect?.cell).not.toBe(contested);
    expect(queueRedirect?.cell).not.toBe(queueCells[1]);
  });

  it('drops a formation claim retained only by a non-formation order', () => {
    const game = passiveGame(7322, 128, 128);
    const center = game.getCell(commander(game));
    const cells = freeGroundCells(game, center, 8, 30);
    const unit = spawn(game).createUnit(0, 'infantry', cells[0]!);
    const held = cells[1]!;
    const u = game.getUnit(unit)!;
    const seams = game as unknown as FormationSeams;
    seams.claimFormationCell(DomainId.Ground, held, unit);
    u.orders = [
      { kind: 'move', cell: held, target: 0, origin: u.cell },
      { kind: 'attack', cell: held, target: 1234, origin: u.cell },
    ];
    seams.finishOrder(u);
    expect(seams.formationCells[DomainId.Ground]!.has(held * 32)).toBe(false);
    expect(u.orders.map((order) => order.kind)).toEqual(['attack']);
  });

  it('keeps a patrol claim needed by a queued formation order', () => {
    const game = passiveGame(7323, 128, 128);
    const center = game.getCell(commander(game));
    const cells = freeGroundCells(game, center, 8, 30);
    const unit = spawn(game).createUnit(0, 'infantry', cells[0]!);
    const held = cells[1]!;
    const origin = cells[2]!;
    const u = game.getUnit(unit)!;
    const seams = game as unknown as FormationSeams;
    seams.claimFormationCell(DomainId.Ground, held, unit);
    const patrol: Order = { kind: 'patrol', cell: held, target: 0, origin };
    u.cell = held;
    u.orders = [patrol, { kind: 'move', cell: held, target: 0, origin: held }];
    seams.completeMoveOrder(u, patrol);
    expect(seams.formationCells[DomainId.Ground]!.get(held * 32)).toBe(unit);
    expect(u.orders[0]!.cell).toBe(origin);
  });

  it('scans past its own cell when the requested destination is blocked', () => {
    const game = passiveGame(7324, 128, 128);
    const center = game.getCell(commander(game));
    const goal = freeGroundCells(game, center, 10, 24)[0]!;
    const neighbors: number[] = [];
    game.map.neighborsOf(goal, neighbors);
    const own = neighbors.find((cell) => game.map.isGroundPassable(cell))!;
    const blocked = neighbors.filter((cell) => cell !== own && game.map.isGroundPassable(cell));
    game.map.setBlocked(blocked, 'land', true);
    const blocker = spawn(game).createUnit(1, 'infantry', goal);
    const mover = spawn(game).createUnit(0, 'infantry', own);
    expect(blocker).toBeGreaterThan(0);
    expect(mover).toBeGreaterThan(0);
    command(game, 0, { t: 'move', units: [mover], cell: goal });
    const destination = game.getUnit(mover)?.orders[0]?.cell;
    expect(destination).not.toBe(goal);
    expect(destination).toBeGreaterThanOrEqual(0);
    expect(game.map.isGroundPassable(destination!)).toBe(true);
    expect(game.isCellFree(destination!, 'ground')).toBe(true);
  });

  it('redirects a move onto an adjacent idle friendly unit', () => {
    const game = passiveGame(7325, 128, 128);
    const center = game.getCell(commander(game));
    const cells = freeGroundCells(game, center, 8, 30);
    let goal = -1;
    let moverCell = -1;
    for (const candidate of cells) {
      const neighbors: number[] = [];
      game.map.neighborsOf(candidate, neighbors);
      const neighbor = neighbors.find(
        (cell) => game.map.isGroundPassable(cell) && game.isCellFree(cell, 'ground'),
      );
      if (neighbor !== undefined) {
        goal = candidate;
        moverCell = neighbor;
        break;
      }
    }
    expect(goal).toBeGreaterThanOrEqual(0);
    const idle = spawn(game).createUnit(0, 'infantry', goal);
    const mover = spawn(game).createUnit(0, 'infantry', moverCell);
    expect(idle).toBeGreaterThan(0);
    expect(mover).toBeGreaterThan(0);
    command(game, 0, { t: 'move', units: [mover], cell: goal });
    const destination = game.getUnit(mover)?.orders[0]?.cell;
    expect(destination).not.toBe(goal);
    expect(destination).not.toBeUndefined();
    expect(game.isCellFree(destination!, 'ground')).toBe(true);
  });

  it('does not let enemy formation claims redirect allied commands', () => {
    const game = passiveGame(7326, 128, 128);
    const center = game.getCell(commander(game));
    const cells = freeGroundCells(game, center, 8, 30);
    const mover = spawn(game).createUnit(0, 'infantry', cells[0]!);
    const enemy = spawn(game).createUnit(1, 'infantry', cells[1]!);
    const goal = cells[2]!;
    const seams = game as unknown as FormationSeams;
    seams.claimFormationCell(DomainId.Ground, goal, enemy);
    command(game, 0, { t: 'move', units: [mover], cell: goal });
    expect(game.getUnit(mover)?.orders[0]?.cell).toBe(goal);
  });

  it('keeps split formation destinations unique across ticks', () => {
    const game = passiveGame(7316, 128, 128);
    const center = game.getCell(commander(game));
    const units: number[] = [];
    for (const cell of freeGroundCells(game, center, 1, 50)) {
      if (units.length >= 300) break;
      const unit = spawn(game).createUnit(0, 'infantry', cell);
      if (unit) units.push(unit);
    }
    expect(units).toHaveLength(300);
    const goal = freeGroundCells(game, center, 14, 30)[0]!;
    const parts = splitOrderCommand({ t: 'move', units, cell: goal });
    expect(parts.length).toBe(2);
    game.step([{ player: 0, cmd: parts[0]! }]);
    const firstLive = units.filter((e) => game.getUnit(e)?.orders.length).length;
    game.step([{ player: 0, cmd: parts[1]! }]);
    const destinations = units
      .map((e) => game.getUnit(e)?.orders[0]?.cell)
      .filter((cell): cell is number => cell !== undefined);
    expect(destinations.length).toBeGreaterThan(firstLive);
    expect(new Set(destinations).size).toBe(destinations.length);
  });

  it('uses the destination from a same-tick replacement command', () => {
    const game = passiveGame(7315, 128, 128);
    const center = game.getCell(commander(game));
    const units: number[] = [];
    for (const cell of freeGroundCells(game, center, 8, 30)) {
      if (units.length >= 12) break;
      const unit = spawn(game).createUnit(0, 'infantry', cell);
      if (unit) units.push(unit);
    }
    const candidates = freeGroundCells(game, center, 10, 24);
    const firstGoal = candidates[0]!;
    const secondGoal = freeGroundCells(game, center, 30, 50)[0]!;
    game.step([
      { player: 0, cmd: { t: 'move', units, cell: firstGoal } },
      { player: 0, cmd: { t: 'move', units, cell: secondGoal } },
    ]);
    const destinations = units
      .map((e) => game.getUnit(e)?.orders[0]?.cell)
      .filter((cell): cell is number => cell !== undefined);
    expect(destinations.length).toBeGreaterThan(0);
    for (const cell of destinations) {
      expect(cell).not.toBe(firstGoal);
      expect(
        offsetDistance(
          game.map.colOf(cell),
          game.map.rowOf(cell),
          game.map.colOf(secondGoal),
          game.map.rowOf(secondGoal),
        ),
      ).toBeLessThanOrEqual(16);
    }
  });

  it('keeps a self-move on its cell after another unit is redirected away from it', () => {
    const game = passiveGame(7316, 128, 128);
    const center = game.getCell(commander(game));
    const occupied = freeGroundCells(game, center, 8, 24)[0]!;
    const mover = spawn(game).createUnit(0, 'infantry', occupied);
    const far = freeGroundCells(game, center, 20, 40)[0]!;
    const other = spawn(game).createUnit(0, 'infantry', far);
    expect(mover).toBeGreaterThan(0);
    expect(other).toBeGreaterThan(0);
    game.step([
      { player: 0, cmd: { t: 'move', units: [other], cell: occupied } },
      { player: 0, cmd: { t: 'move', units: [mover], cell: occupied } },
    ]);
    expect(game.getCell(mover)).toBe(occupied);
    const moverUnit = game.getUnit(mover)!;
    expect(moverUnit.orders).toHaveLength(0);
    expect(moverUnit.toCell).toBe(-1);
    expect(game.getUnit(other)?.orders[0]?.cell).not.toBe(occupied);
  });

  it('does not leave a patrol stuck on a multi-cell unit middle body cell', () => {
    const game = passiveGame(8201, 128, 128);
    const start = freeGroundCells(game, game.getCell(commander(game)), 20, 40)[0]!;
    const titan = spawn(game).createUnit(0, 'titan', start);
    const unit = game.getUnit(titan)!;
    const expectedCells = [...unit.cells];
    const middle = unit.cells[1]!;
    command(game, 0, { t: 'patrol', units: [titan], cell: middle });

    const moved = (() => {
      for (let i = 0; i < 600; i++) {
        game.step([]);
        if (game.getCell(titan) !== start) return true;
      }
      return false;
    })();
    expect(moved).toBe(true);
    const after = game.getUnit(titan)!;
    expect(after.cells).toHaveLength(expectedCells.length);
    for (let i = 1; i < after.cells.length; i++) {
      expect(
        offsetDistance(
          game.map.colOf(after.cells[i - 1]!),
          game.map.rowOf(after.cells[i - 1]!),
          game.map.colOf(after.cells[i]!),
          game.map.rowOf(after.cells[i]!),
        ),
      ).toBe(1);
    }
  });

  it('keeps patrolling after the generated reversal would hit its own body', () => {
    const game = passiveGame(8202, 128, 128);
    const start = freeGroundCells(game, game.getCell(commander(game)), 20, 40)[0]!;
    const titan = spawn(game).createUnit(0, 'titan', start);
    const unit = game.getUnit(titan)!;
    const body = new Set(unit.cells);
    const neighbors: number[] = [];
    game.map.neighborsOf(unit.cell, neighbors);
    const goal = neighbors.find((cell) => !body.has(cell) && game.isCellFree(cell));
    expect(goal).toBeDefined();
    command(game, 0, { t: 'patrol', units: [titan], cell: goal! });

    const moved = (() => {
      for (let i = 0; i < 600; i++) {
        game.step([]);
        if (game.getCell(titan) !== start) return true;
      }
      return false;
    })();
    expect(moved).toBe(true);
    for (let i = 0; i < 180; i++) game.step([]);
    const after = game.getUnit(titan)!;
    expect(after.orders[0]?.kind).toBe('patrol');
    expect(after.cells).toHaveLength(3);
  });

  it('retires a multi-cell move that would route through its own body', () => {
    const game = passiveGame(7318, 128, 128);
    const start = freeGroundCells(game, game.getCell(commander(game)), 30, 60)[0]!;
    const titan = spawn(game).createUnit(0, 'titan', start);
    const unit = game.getUnit(titan)!;
    const neighbors: number[] = [];
    game.map.neighborsOf(unit.cells[2]!, neighbors);
    const goal = neighbors.find(
      (cell) => !unit.cells.includes(cell) && game.map.isGroundPassable(cell),
    );
    expect(goal).toBeDefined();
    const blocked = new Set<number>();
    for (const body of [...unit.cells, goal!]) {
      const around: number[] = [];
      game.map.neighborsOf(body, around);
      for (const cell of around) {
        if (!unit.cells.includes(cell) && cell !== goal) blocked.add(cell);
      }
    }
    game.map.setBlocked([...blocked], 'land', true);
    command(game, 0, { t: 'move', units: [titan], cell: goal! });
    expect(game.getUnit(titan)!.orders[0]?.kind).toBe('move');

    for (let i = 0; i < 600 && game.getUnit(titan)!.orders.length > 0; i++) {
      game.step([]);
    }
    expect(game.getUnit(titan)!.orders).toHaveLength(0);
    expect(game.getUnit(titan)!.cells.length).toBe(3);
  });
});
