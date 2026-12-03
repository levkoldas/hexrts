import { describe, expect, it } from 'vitest';
import { Game } from '../src/sim/game';
import type { Command, MatchConfig, PlayerCommand } from '../src/sim/types';
import { LockstepSession } from '../src/net/lockstep';
import { MAX_LOCKSTEP_COMMANDS_PER_TICK } from '../src/net/protocol';
import { decodeClientInput, type ClientInputFrame } from '../src/net/inputCodec';
import { freeGroundCells, passiveGame } from './helpers';

function gameWithChecksums(seed: number, checksums: boolean): Game {
  const config: MatchConfig = {
    seed,
    localPlayer: 0,
    width: 128,
    height: 128,
    players: [
      { name: 'ALPHA', team: 0, isBot: false },
      { name: 'BETA', team: 1, isBot: false },
    ],
    checksums,
  };
  return new Game(config);
}

function decodeFrame(frame: Uint8Array): ClientInputFrame {
  const decoded = decodeClientInput(frame);
  if (!decoded) throw new Error('invalid input frame');
  return decoded;
}

function relayPair(
  gameA: Game,
  gameB: Game,
  sent: ClientInputFrame[],
  inputDelay = 3,
): { a: LockstepSession; b: LockstepSession } {
  let sessionA!: LockstepSession;
  let sessionB!: LockstepSession;
  sessionA = new LockstepSession(
    gameA,
    0,
    [0, 1],
    (frame) => {
      const msg = decodeFrame(frame);
      sent.push(msg);
      sessionB.receiveInputs(0, msg.tick, msg.cmds, msg.span);
    },
    {},
    inputDelay,
  );
  sessionB = new LockstepSession(
    gameB,
    1,
    [0, 1],
    (frame) => {
      const msg = decodeFrame(frame);
      sent.push(msg);
      sessionA.receiveInputs(1, msg.tick, msg.cmds, msg.span);
    },
    {},
    inputDelay,
  );
  return { a: sessionA, b: sessionB };
}

function recordSteps(game: Game): Array<Array<{ player: number; cmd: unknown }>> {
  const steps: Array<Array<{ player: number; cmd: unknown }>> = [];
  const original = game.step.bind(game);
  game.step = (commands: PlayerCommand[] = []) => {
    steps.push(commands.map((entry) => ({ player: entry.player, cmd: entry.cmd })));
    original(commands);
  };
  return steps;
}

function stopUnits(entry: { cmd: unknown }): number[] {
  const command = entry.cmd as Command;
  return command.t === 'stop' ? command.units : [];
}

describe('deterministic lockstep', () => {
  it('canonicalizes queued commands before sending them to peers', () => {
    const game = passiveGame(24680, 128, 128);
    const sent: ClientInputFrame[] = [];
    const session = new LockstepSession(
      game,
      0,
      [0],
      (frame) => sent.push(decodeFrame(frame)),
      {},
      3,
    );
    const units = Array.from({ length: 300 }, (_, index) => index + 1);
    session.queueCommand({
      t: 'move',
      units,
      cell: game.startCellForPlayer[0]!,
    });

    for (let i = 0; i < 5; i++) session.update(1 / 30);

    const batch = sent.find((msg) => msg.cmds.length > 0);
    expect(batch).toBeDefined();
    if (!batch) return;
    const move = batch.cmds[0];
    expect(move?.t).toBe('move');
    if (move?.t === 'move') expect(move.units).toHaveLength(256);
  });

  it('advances two peers together over a synchronous fake relay', () => {
    const gameA = passiveGame(13579, 128, 128);
    const gameB = passiveGame(13579, 128, 128);
    const sent: ClientInputFrame[] = [];
    const { a: sessionA, b: sessionB } = relayPair(gameA, gameB, sent);
    const commanderA = gameA.units.find(
      (e) => gameA.getOwner(e) === 0 && gameA.getUnit(e)?.def.id === 'commander',
    )!;
    const commanderB = gameB.units.find(
      (e) => gameB.getOwner(e) === 1 && gameB.getUnit(e)?.def.id === 'commander',
    )!;
    const goalA = freeGroundCells(gameA, gameA.getCell(commanderA), 6, 25)[0]!;
    const goalB = freeGroundCells(gameB, gameB.getCell(commanderB), 6, 25)[0]!;
    sessionA.queueCommand({ t: 'move', units: [commanderA], cell: goalA });
    sessionB.queueCommand({ t: 'move', units: [commanderB], cell: goalB });

    for (let i = 0; i < 500; i++) {
      sessionA.update(1 / 30);
      sessionB.update(1 / 30);
    }

    expect(gameA.tick).toBeGreaterThan(30);
    expect(gameB.tick).toBeGreaterThan(30);
    expect(Math.abs(gameA.tick - gameB.tick)).toBeLessThanOrEqual(3);
    expect(sessionA.isStopped).toBe(false);
    expect(sessionB.isStopped).toBe(false);
    const commonTicks = gameA.checksumHistory
      .map((entry) => entry.tick)
      .filter((tick) => gameB.checksumHistory.some((entry) => entry.tick === tick));
    expect(commonTicks.length).toBeGreaterThanOrEqual(2);
    for (const tick of commonTicks) {
      const hashA = gameA.checksumHistory.find((entry) => entry.tick === tick)!.hash;
      const hashB = gameB.checksumHistory.find((entry) => entry.tick === tick)!.hash;
      expect(hashA).toBe(hashB);
    }
    expect(sent.some((msg) => msg.tick >= 3)).toBe(true);
    expect(sent.some((msg) => msg.cmds.length > 0)).toBe(true);
  });

  it('caps oversized batches before local apply so sender and peers stay in sync', () => {
    const gameA = passiveGame(97531, 128, 128);
    const gameB = passiveGame(97531, 128, 128);
    const sent: ClientInputFrame[] = [];
    const stepsA = recordSteps(gameA);
    const stepsB = recordSteps(gameB);
    const { a: sessionA, b: sessionB } = relayPair(gameA, gameB, sent, 3);

    for (let i = 0; i < MAX_LOCKSTEP_COMMANDS_PER_TICK + 100; i++) {
      sessionA.queueCommand({ t: 'stop', units: [i + 1] });
    }

    for (let i = 0; i < 200; i++) {
      sessionA.update(1 / 30);
      sessionB.update(1 / 30);
    }

    expect(sent.length).toBeGreaterThan(0);
    for (const frame of sent) {
      expect(frame.cmds.length).toBeLessThanOrEqual(MAX_LOCKSTEP_COMMANDS_PER_TICK);
    }
    expect(
      stepsA.some((cmds) => cmds.length === MAX_LOCKSTEP_COMMANDS_PER_TICK),
    ).toBe(true);
    expect(
      stepsA.flatMap((step) => step).flatMap(stopUnits),
    ).toHaveLength(MAX_LOCKSTEP_COMMANDS_PER_TICK + 100);
    expect(stepsA).toEqual(stepsB);
  });

  it('merges split frames for a tick without overwriting its first command batch', () => {
    const game = passiveGame(97532, 128, 128);
    const steps = recordSteps(game);
    const session = new LockstepSession(game, 0, [0, 1], () => {}, {}, 3);
    const tick = 3;
    session.receiveInputs(1, tick, [{ t: 'stop', units: [2] }], 0);
    session.receiveInputs(0, tick, [{ t: 'stop', units: [1] }], 0);
    // A duplicate late frame for the same player/tick must not replace the
    // commands already stored for that tick.
    session.receiveInputs(1, tick, [{ t: 'stop', units: [3] }], 0);
    for (let i = 0; i < 30; i++) session.update(1 / 30);
    const commands = steps.flatMap((step) => step).flatMap(stopUnits);
    expect(commands).toContain(1);
    expect(commands).toContain(2);
    expect(commands).not.toContain(3);
  });

  it('piggybacks checksums on input frames only when checksums are enabled', () => {
    const gameA = gameWithChecksums(111, true);
    const gameB = gameWithChecksums(111, false);
    const sentA: ClientInputFrame[] = [];
    const sentB: ClientInputFrame[] = [];
    let sessionA!: LockstepSession;
    let sessionB!: LockstepSession;
    sessionA = new LockstepSession(
      gameA,
      0,
      [0, 1],
      (frame) => {
        const msg = decodeFrame(frame);
        sentA.push(msg);
        sessionB.receiveInputs(0, msg.tick, msg.cmds, msg.span);
      },
      {},
      3,
    );
    sessionB = new LockstepSession(
      gameB,
      1,
      [0, 1],
      (frame) => {
        const msg = decodeFrame(frame);
        sentB.push(msg);
        sessionA.receiveInputs(1, msg.tick, msg.cmds, msg.span);
      },
      {},
      3,
    );

    for (let i = 0; i < 300; i++) {
      sessionA.update(1 / 30);
      sessionB.update(1 / 30);
    }

    expect(gameA.tick).toBeGreaterThan(60);
    const reports = sentA.filter((msg) => !!msg.checksum);
    expect(reports.length).toBeGreaterThan(0);
    for (const report of reports) expect(report.checksum!.tick % 30).toBe(0);
    expect(sentB.every((msg) => !msg.checksum)).toBe(true);
  });

  it('stops after the same wall-clock stall time at different refresh rates', () => {
    for (const hz of [30, 60, 120, 144]) {
      const game = passiveGame(8643, 128, 128);
      const reasons: string[] = [];
      const session = new LockstepSession(
        game,
        0,
        [0, 1],
        () => {},
        { onStopped: (reason) => reasons.push(reason) },
        3,
      );
      const dt = 1 / hz;
      for (let i = 0; i < Math.ceil((31 * hz)); i++) session.update(dt);
      expect(game.tick, `${hz} Hz`).toBe(3);
      expect(session.isStopped, `${hz} Hz`).toBe(true);
      expect(reasons, `${hz} Hz`).toEqual(['input timeout']);
    }
  });

  it('drains excess queued commands in order into later bounded frames', () => {
    const game = passiveGame(8644, 128, 128);
    const sent: ClientInputFrame[] = [];
    const session = new LockstepSession(
      game,
      0,
      [0],
      (frame) => sent.push(decodeFrame(frame)),
      {},
      3,
    );
    const queued: Command[] = Array.from({ length: 300 }, (_, i) => ({
      t: 'stop',
      units: [i + 1],
    }));
    for (const command of queued) session.queueCommand(command);
    for (let i = 0; i < 40; i++) session.update(0.034);
    expect(sent.length).toBeGreaterThan(1);
    for (const frame of sent) {
      expect(frame.cmds.length).toBeLessThanOrEqual(MAX_LOCKSTEP_COMMANDS_PER_TICK);
    }
    const drained = sent.flatMap((frame) => frame.cmds);
    expect(drained).toHaveLength(MAX_LOCKSTEP_COMMANDS_PER_TICK * 9);
    expect(drained).toEqual(queued.slice(0, drained.length));
  });

  it('recovers when a missing peer covers the blocking tick before timeout', () => {
    const game = passiveGame(8645, 128, 128);
    const waiting: boolean[] = [];
    const session = new LockstepSession(
      game,
      0,
      [0, 1],
      () => {},
      { onWaitingChange: (value) => waiting.push(value) },
      3,
    );
    for (let i = 0; i < 40 && !session.isWaiting; i++) session.update(0.01);
    expect(session.isWaiting).toBe(true);
    session.update(29);
    expect(session.isStopped).toBe(false);
    session.receiveInputs(1, game.tick, [], 3);
    session.update(2);
    expect(session.isStopped).toBe(false);
    expect(game.tick).toBeGreaterThan(3);
    const firstWait = waiting.indexOf(true);
    expect(firstWait).toBeGreaterThanOrEqual(0);
    expect(waiting.slice(firstWait + 1)).toContain(false);
  });

  it('keeps interpolation alpha at 1 while waiting for missing inputs', () => {
    const game = passiveGame(8643, 128, 128);
    const session = new LockstepSession(game, 0, [0, 1], () => {}, {}, 3);
    for (let i = 0; i < 40 && !session.isWaiting; i++) session.update(0.01);
    expect(session.isWaiting).toBe(true);
    const alphas: number[] = [];
    for (let i = 0; i < 8; i++) {
      session.update(0.01);
      alphas.push(session.alpha);
    }
    expect(session.isWaiting).toBe(true);
    expect(new Set(alphas)).toEqual(new Set([1]));
  });

  it('stops instead of waiting forever when coverage is permanently missing', () => {
    const game = passiveGame(8642, 128, 128);
    const reasons: string[] = [];
    const session = new LockstepSession(
      game,
      0,
      [0, 1],
      () => {},
      { onStopped: (reason) => reasons.push(reason) },
      3,
    );
    // Player 1 never sends anything, so tick 3 can never be covered.
    for (let i = 0; i < 1200; i++) session.update(1 / 30);
    expect(game.tick).toBe(3);
    expect(session.isWaiting).toBe(false);
    expect(session.isStopped).toBe(true);
    expect(reasons).toEqual(['input timeout']);
  });
});
