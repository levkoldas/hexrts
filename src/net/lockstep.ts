import type { Game } from '../sim/game';
import type { Command, PlayerCommand } from '../sim/types';
import { TICK_DT } from '../sim/types';
import {
  DEFAULT_INPUT_DELAY,
  INPUT_BATCH_INTERVAL,
  MAX_INPUT_SPAN,
  MAX_LOCKSTEP_COMMANDS_PER_TICK,
  sanitizeCommand,
} from './protocol';
import { encodeClientInput } from './inputCodec';

const EMPTY_PLAYER_COMMANDS: PlayerCommand[] = [];
/**
 * Fixed ring of future ticks. `inputDelay` is clamped to 12 and the accepted
 * receive window is `game.tick + inputDelay * 4`, so 64 slots cover every
 * write without aliasing. Slots are reused instead of allocating a Map entry
 * per tick per player.
 */
const RING_SIZE = 64;
/** Bound the unsent command backlog so spam cannot grow without limit. */
const MAX_OVERFLOW_COMMANDS = MAX_LOCKSTEP_COMMANDS_PER_TICK * 8;
/**
 * Seconds of continuous waiting on one tick before the match is declared lost.
 * Long enough for a client that was briefly backgrounded (browsers throttle
 * timers) to resume, short enough that a broken relay cannot freeze the game
 * in WAITING forever.
 */
const STALL_TIMEOUT = 30;

interface InputSlot {
  tick: number;
  /** Bit per human column (not player id) that supplied coverage for `tick`. */
  coveredMask: number;
  /** Only non-empty batches need storage; coverage lives in `coveredMask`. */
  commands: (readonly Command[] | null)[];
}

interface LockstepCallbacks {
  onWaitingChange?: (waiting: boolean) => void;
  onStopped?: (reason: string) => void;
}

/**
 * Deterministic lockstep.
 *
 * Every client sends an input batch for tick T + inputDelay after simulating
 * tick T, covering `INPUT_BATCH_INTERVAL` ticks per batch (empty coverage for
 * the trailing ticks). Ticks 0..inputDelay-1 are implicitly empty. A tick only
 * executes once batches from every human player are present, so all peers
 * apply the same commands to the same tick. Bots and camera-driven effects
 * never need to be networked.
 *
 * A tick that is never fully covered would otherwise stall the match forever.
 * Rather than wait silently, the session stops after `STALL_TIMEOUT` seconds
 * of no progress on the blocking tick.
 */
export class LockstepSession {
  private readonly ring: InputSlot[] = [];
  private readonly requiredMask: number;
  /** Player id -> ring column, fixed for the match. */
  private readonly playerColumn = new Map<number, number>();
  private lastSentTick = -1;
  private pending: Command[] = [];
  /** Commands beyond the next frame's cap, drained in order on later frames. */
  private overflow: Command[] = [];
  private readonly collected: PlayerCommand[] = [];
  private readonly commandEnvelopes: PlayerCommand[] = [];
  private accumulator = 0;
  private stopped = false;
  private waiting = false;
  private waitTick = -1;
  private stallTimer = 0;
  private lastChecksumTick = -1;
  private pendingChecksum: { tick: number; hash: number } | null = null;
  alpha = 0;
  readonly humans: number[];
  readonly inputDelay: number;
  private readonly localColumn: number;

  constructor(
    private game: Game,
    localPlayer: number,
    humans: number[],
    private send: (frame: Uint8Array) => void,
    private callbacks: LockstepCallbacks = {},
    inputDelay = DEFAULT_INPUT_DELAY,
  ) {
    this.humans = [...new Set(humans)].sort((a, b) => a - b);
    if (this.humans.length === 0 || this.humans.length > 24) {
      throw new Error('lockstep requires 1 to 24 human players');
    }
    if (!this.humans.includes(localPlayer)) {
      throw new Error('local player must be in the lockstep roster');
    }
    this.inputDelay = Number.isFinite(inputDelay)
      ? Math.max(2, Math.min(12, Math.floor(inputDelay)))
      : DEFAULT_INPUT_DELAY;
    // Network matches never exceed 24 humans; a 32-bit mask covers the ring.
    this.requiredMask = (1 << this.humans.length) - 1;
    this.humans.forEach((player, column) => this.playerColumn.set(player, column));
    this.localColumn = this.playerColumn.get(localPlayer)!;
    for (let i = 0; i < RING_SIZE; i++) {
      this.ring.push({
        tick: -1,
        coveredMask: 0,
        commands: new Array<readonly Command[] | null>(this.humans.length).fill(null),
      });
    }
  }

  get isWaiting(): boolean {
    return this.waiting;
  }

  get isStopped(): boolean {
    return this.stopped;
  }

  queueCommand(cmd: Command): void {
    if (this.stopped) return;
    // Cap each outgoing frame; excess commands wait for a later batch instead
    // of being silently lost. The backlog stays bounded under spam.
    const command = sanitizeCommand(cmd);
    if (!command) return;
    if (this.overflow.length === 0 && this.pending.length < MAX_LOCKSTEP_COMMANDS_PER_TICK) {
      this.pending.push(command);
      return;
    }
    if (this.overflow.length < MAX_OVERFLOW_COMMANDS) this.overflow.push(command);
  }

  receiveInputs(
    player: number,
    tick: number,
    commands: readonly Command[],
    rawSpan = 0,
  ): void {
    if (this.stopped) return;
    const column = this.playerColumn.get(player);
    if (column === undefined) return;
    if (!Number.isInteger(tick) || tick < 0 || tick > 10_000_000) return;
    const span = Number.isInteger(rawSpan)
      ? Math.max(0, Math.min(MAX_INPUT_SPAN, rawSpan))
      : 0;
    if (tick < this.game.tick) return;
    if (tick + span >= this.game.tick + RING_SIZE) return;
    const bit = 1 << column;
    let advanced = false;
    for (let offset = 0; offset <= span; offset++) {
      const coveredTick = tick + offset;
      const slot = this.slotFor(coveredTick);
      if ((slot.coveredMask & bit) !== 0) continue;
      slot.coveredMask |= bit;
      advanced = true;
      if (offset === 0 && commands.length > 0) slot.commands[column] = commands;
    }
    if (advanced && this.waiting && tick === this.waitTick) this.stallTimer = 0;
  }

  stop(reason = 'stopped'): void {
    if (this.stopped) return;
    this.stopped = true;
    this.pending = [];
    this.overflow = [];
    this.pendingChecksum = null;
    this.setWaiting(false);
    this.callbacks.onStopped?.(reason);
  }

  update(dt: number): void {
    if (this.stopped || this.game.gameOver) {
      this.alpha = 1;
      return;
    }
    if (this.waiting) {
      // Count elapsed wall-clock time on the blocking tick, not one frame per
      // tick window: otherwise the 30 s timeout doubles at 60 Hz and worse at
      // higher refresh rates.
      this.stallTimer += dt;
      if (this.stallTimer >= STALL_TIMEOUT) {
        this.stop('input timeout');
        this.alpha = 1;
        return;
      }
    }
    this.accumulator = Math.min(0.25, this.accumulator + dt);
    while (this.accumulator >= TICK_DT) {
      const tick = this.game.tick;
      if (!this.hasAllInputs(tick)) {
        this.setWaiting(true);
        this.waitTick = tick;
        this.accumulator = 0;
        this.alpha = 1;
        return;
      }
      this.stallTimer = 0;
      this.waitTick = -1;
      this.setWaiting(false);
      const commands = this.collectInputs(tick);
      this.game.step(commands);
      this.accumulator -= TICK_DT;
      this.alpha = Math.min(1, this.accumulator / TICK_DT);
      this.trackChecksum();
      this.sendBatch(tick + this.inputDelay);
      // The send callback may have stopped the session on transport failure.
      if (this.stopped) return;
      if (this.game.gameOver) {
        // Frozen frames must show the authoritative endpoint; alpha 0 would
        // render the previous interpolation state under the results dialog.
        this.alpha = 1;
        return;
      }
    }
    this.alpha = this.waiting ? 1 : Math.min(1, this.accumulator / TICK_DT);
  }

  private slotFor(tick: number): InputSlot {
    const slot = this.ring[tick % RING_SIZE]!;
    if (slot.tick !== tick) {
      slot.tick = tick;
      slot.coveredMask = 0;
      slot.commands.fill(null);
    }
    return slot;
  }

  private slotAt(tick: number): InputSlot | null {
    const slot = this.ring[tick % RING_SIZE]!;
    return slot.tick === tick ? slot : null;
  }

  private hasAllInputs(tick: number): boolean {
    if (tick < this.inputDelay) return true;
    const slot = this.slotAt(tick);
    return slot !== null && (slot.coveredMask & this.requiredMask) === this.requiredMask;
  }

  private collectInputs(tick: number): PlayerCommand[] {
    if (tick < this.inputDelay) return EMPTY_PLAYER_COMMANDS;
    const slot = this.slotAt(tick);
    if (!slot) return EMPTY_PLAYER_COMMANDS;
    const out = this.collected;
    out.length = 0;
    let envelopeIndex = 0;
    for (let column = 0; column < this.humans.length; column++) {
      const cmds = slot.commands[column];
      if (!cmds?.length) continue;
      const player = this.humans[column]!;
      for (const cmd of cmds) {
        let envelope = this.commandEnvelopes[envelopeIndex];
        if (!envelope) {
          envelope = { player, cmd };
          this.commandEnvelopes.push(envelope);
        } else {
          envelope.player = player;
          envelope.cmd = cmd;
        }
        out.push(envelope);
        envelopeIndex++;
      }
    }
    return out;
  }

  private sendBatch(tick: number): void {
    // Send one frame every INPUT_BATCH_INTERVAL ticks. Commands accumulate
    // until the next slot, then the frame covers the following empty ticks.
    if ((tick - this.inputDelay) % INPUT_BATCH_INTERVAL !== 0) return;
    if (tick <= this.lastSentTick) return;
    const span = MAX_INPUT_SPAN;
    this.lastSentTick = tick + span;
    const cmds = this.pending;
    this.pending = this.overflow.splice(0, MAX_LOCKSTEP_COMMANDS_PER_TICK);
    const bit = 1 << this.localColumn;
    for (let offset = 0; offset <= span; offset++) {
      const slot = this.slotFor(tick + offset);
      slot.coveredMask |= bit;
      if (offset === 0 && cmds.length > 0) slot.commands[this.localColumn] = cmds;
    }
    const checksum = this.pendingChecksum;
    this.pendingChecksum = null;
    this.send(encodeClientInput(tick, span, cmds, checksum));
  }

  /**
   * Checksums ride the next input frame instead of a dedicated message. Skip
   * them entirely when the simulation does not compute them, or when there is
   * no peer to compare against.
   */
  private trackChecksum(): void {
    if (!this.game.checksumsEnabled || this.humans.length < 2) return;
    if (this.game.tick % 30 !== 0 || this.lastChecksumTick === this.game.tick) return;
    this.lastChecksumTick = this.game.tick;
    this.pendingChecksum = { tick: this.game.tick, hash: this.game.lastChecksum };
  }

  private setWaiting(waiting: boolean): void {
    if (waiting === this.waiting) return;
    this.waiting = waiting;
    this.callbacks.onWaitingChange?.(waiting);
  }
}
