/** Per-connection relay budgets. Input and JSON traffic refill independently. */
export interface ConnectionBudget {
  inputBudget: number;
  inputByteBudget: number;
  jsonBudget: number;
  jsonByteBudget: number;
  inputBudgetAt: number;
  jsonBudgetAt: number;
}

const INPUT_FRAMES_PER_SECOND = 60;

function refillInput(state: ConnectionBudget, now: number, bytesPerSecond: number): void {
  state.inputBudgetAt = now;
  state.inputBudget = INPUT_FRAMES_PER_SECOND;
  state.inputByteBudget = bytesPerSecond;
}

function refillJson(state: ConnectionBudget, now: number, bytesPerSecond: number): void {
  state.jsonBudgetAt = now;
  state.jsonBudget = INPUT_FRAMES_PER_SECOND;
  state.jsonByteBudget = bytesPerSecond;
}

export function chargeInput(
  state: ConnectionBudget,
  bytes: number,
  now: number,
  bytesPerSecond: number,
): boolean {
  if (!Number.isFinite(bytes) || bytes < 0) return false;
  if (now - state.inputBudgetAt > 1000) refillInput(state, now, bytesPerSecond);
  if (state.inputBudget <= 0 || state.inputByteBudget < bytes) return false;
  state.inputBudget--;
  state.inputByteBudget -= bytes;
  return true;
}

export function chargeJson(
  state: ConnectionBudget,
  bytes: number,
  now: number,
  bytesPerSecond: number,
): boolean {
  if (!Number.isFinite(bytes) || bytes < 0) return false;
  if (now - state.jsonBudgetAt > 1000) refillJson(state, now, bytesPerSecond);
  if (state.jsonBudget <= 0 || state.jsonByteBudget < bytes) return false;
  state.jsonBudget--;
  state.jsonByteBudget -= bytes;
  return true;
}

/** Per-connection outbound fan-out budget. */
export interface OutputBudget {
  outputByteBudget: number;
  outputBudgetAt: number;
}

export function chargeOutput(
  state: OutputBudget,
  bytes: number,
  now: number,
  bytesPerSecond: number,
): boolean {
  if (!Number.isFinite(bytes) || bytes < 0) return false;
  if (now - state.outputBudgetAt > 1000) {
    state.outputBudgetAt = now;
    state.outputByteBudget = bytesPerSecond;
  }
  if (state.outputByteBudget < bytes) return false;
  state.outputByteBudget -= bytes;
  return true;
}

export function resetBudgets(
  state: ConnectionBudget,
  now: number,
  inputBytesPerSecond: number,
  jsonBytesPerSecond: number,
): void {
  refillInput(state, now, inputBytesPerSecond);
  refillJson(state, now, jsonBytesPerSecond);
}
