import { describe, expect, it, vi } from 'vitest';
import type { Order, UnitComp } from '../src/sim/components';
import { BattleMap, DomainId } from '../src/sim/map';
import { PathPlanner } from '../src/sim/pathPlanner';
import type { Pathfinder } from '../src/sim/path';

describe('path planner tick budget', () => {
  it('retries a shared-budget-capped route alone with the full allowance', () => {
    const map = BattleMap.generate(6001, 2, 64, 64);
    const start = map.startSlots[0]!;
    const goal = map.startSlots[1]!;
    const limits: number[] = [];
    const fullLimit = 0x20000;
    const pathfinder = {
      budgetExhausted: false,
      lastExpansions: 0,
      expansionLimit: fullLimit,
      find(_start: number, _goal: number, _domain: DomainId, _extra: unknown, limit: number) {
        limits.push(limit);
        this.lastExpansions = limit;
        if (limit < fullLimit) {
          this.budgetExhausted = true;
          return null;
        }
        this.budgetExhausted = false;
        return [goal];
      },
    };
    const order: Order = {
      kind: 'move',
      cell: goal,
      target: 0,
      origin: start,
    };
    const unit = {
      cell: start,
      cells: [start],
      domain: DomainId.Ground,
      orders: [order],
      awaitingPath: false,
      pathRequest: 0,
      pathFailures: 0,
      path: [],
      pathIndex: 0,
      toCell: -1,
    } as unknown as UnitComp;
    const planner = new PathPlanner(map, pathfinder as unknown as Pathfinder, {
      tick: () => 0,
      getUnit: () => unit,
      isAlive: () => true,
      goalsFor: () => [],
      onFailed: vi.fn(),
      cellValue: () => 1,
    });
    planner.request(7, unit, order);
    planner.process();
    expect(unit.awaitingPath).toBe(true);
    expect(limits).toEqual([49_152]);
    planner.process();
    expect(limits).toEqual([49_152, fullLimit]);
    expect(unit.awaitingPath).toBe(false);
    expect(unit.path).toEqual([goal]);
  });
});
