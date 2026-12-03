import { describe, expect, it } from 'vitest';
import { chargeInput, chargeJson, chargeOutput, resetBudgets, type ConnectionBudget, type OutputBudget } from '../server/budgets';

function budget(now = 1000): ConnectionBudget {
  const state: ConnectionBudget = {
    inputBudget: 0,
    inputByteBudget: 0,
    jsonBudget: 0,
    jsonByteBudget: 0,
    inputBudgetAt: now,
    jsonBudgetAt: now,
  };
  resetBudgets(state, now, 1000, 500);
  return state;
}

describe('relay connection budgets', () => {
  it('refills JSON independently while binary input keeps flowing', () => {
    const state = budget(1000);
    // Spend the JSON allowance, then keep touching only the input window.
    expect(chargeJson(state, 500, 1001, 500)).toBe(true);
    expect(chargeJson(state, 1, 1002, 500)).toBe(false);
    for (let t = 1500; t <= 2500; t += 100) {
      expect(chargeInput(state, 10, t, 1000)).toBe(true);
    }
    // More than one second after the JSON refill timestamp, chat is allowed
    // even though input traffic has refreshed its own timestamp continuously.
    expect(chargeJson(state, 500, 2010, 500)).toBe(true);
  });

  it('refills input independently while JSON traffic keeps flowing', () => {
    const state = budget(1000);
    for (let i = 0; i < 60; i++) expect(chargeInput(state, 1, 1001, 1000)).toBe(true);
    expect(chargeInput(state, 1, 1002, 1000)).toBe(false);
    for (let t = 1500; t <= 2500; t += 100) {
      expect(chargeJson(state, 10, t, 500)).toBe(true);
    }
    expect(chargeInput(state, 1000, 2010, 1000)).toBe(true);
    expect(chargeInput(state, 1, 2011, 1000)).toBe(false);
  });

  it('bounds zero-byte JSON frames even when the byte budget is untouched', () => {
    const state = budget(1000);
    for (let i = 0; i < 60; i++) expect(chargeJson(state, 0, 1001, 500)).toBe(true);
    expect(chargeJson(state, 0, 1002, 500)).toBe(false);
    expect(chargeJson(state, 0, 2102, 500)).toBe(true);
  });

  it('rejects negative and non-finite byte counts', () => {
    const state = budget();
    expect(chargeInput(state, -1, 1001, 1000)).toBe(false);
    expect(chargeJson(state, Number.NaN, 1001, 500)).toBe(false);
    expect(chargeOutput({ outputByteBudget: 100, outputBudgetAt: 1000 }, Number.NaN, 1001, 100)).toBe(false);
    expect(chargeOutput({ outputByteBudget: 100, outputBudgetAt: 1000 }, -1, 1001, 100)).toBe(false);
  });

  it('limits and refills outbound fan-out independently', () => {
    const state: OutputBudget = { outputByteBudget: 100, outputBudgetAt: 1000 };
    expect(chargeOutput(state, 60, 1001, 100)).toBe(true);
    expect(chargeOutput(state, 41, 1002, 100)).toBe(false);
    expect(chargeOutput(state, 40, 1003, 100)).toBe(true);
    expect(chargeOutput(state, 61, 2000, 100)).toBe(false);
    expect(chargeOutput(state, 100, 2001, 100)).toBe(true);
    expect(state.outputByteBudget).toBe(0);
  });
});
