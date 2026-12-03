import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const close = vi.fn();
  return {
    close,
    transport: {
      send: vi.fn(),
      sendBinary: vi.fn(),
      onMessage: vi.fn(),
      onBinary: vi.fn(),
      onClose: vi.fn(),
      close,
    },
  };
});

vi.mock('../src/net/transport', () => ({
  connectTransport: vi.fn(async () => mocks.transport),
}));

import { NetClient } from '../src/net/client';
import { connectTransport } from '../src/net/transport';
import { LockstepSession } from '../src/net/lockstep';
import type { ServerMsg } from '../src/net/protocol';
import { MAX_INPUT_FRAME_BYTES } from '../src/net/protocol';
import { encodeServerInputs } from '../src/net/inputCodec';
import type { Transport } from '../src/net/transport';
import type { PlayerCommand } from '../src/sim/types';
import { passiveGame } from './helpers';

async function connectedClient(): Promise<NetClient> {
  const client = new NetClient('TEST');
  await client.connect('ws://relay.invalid');
  return client;
}

function messageHandler(): (message: ServerMsg) => void {
  const handler = mocks.transport.onMessage.mock.calls.at(-1)?.[0] as
    | ((message: ServerMsg) => void)
    | undefined;
  if (!handler) throw new Error('transport message handler not registered');
  return handler;
}

function binaryHandler(): (frame: Uint8Array) => void {
  const handler = mocks.transport.onBinary.mock.calls.at(-1)?.[0] as
    | ((frame: Uint8Array) => void)
    | undefined;
  if (!handler) throw new Error('transport binary handler not registered');
  return handler;
}

function deliverInputs(tick: number, batches: Array<{ player: number; span: number }>): void {
  binaryHandler()(
    encodeServerInputs(
      tick,
      batches.map((batch) => ({ ...batch, cmds: [] })),
    ),
  );
}

describe('network client lifecycle', () => {
  beforeEach(() => {
    mocks.transport.send.mockReturnValue(true);
    mocks.transport.sendBinary.mockReturnValue(true);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('closes a transport that resolves after the client was disconnected', async () => {
    let resolveTransport!: (transport: Transport) => void;
    vi.mocked(connectTransport).mockImplementationOnce(
      () =>
        new Promise<Transport>((resolve) => {
          resolveTransport = resolve;
        }),
    );
    const client = new NetClient('TEST');
    const pending = client.connect('ws://relay.invalid');
    await Promise.resolve();
    client.disconnect();
    resolveTransport(mocks.transport);
    await pending;
    expect(mocks.close).toHaveBeenCalledTimes(1);
    expect(client.snapshot().status).toBe('offline');
  });

  it('closes the transport when the handshake times out', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('window', globalThis);
    const client = new NetClient('TEST');
    const closed = vi.fn();
    client.onClose = closed;
    await client.connect('ws://relay.invalid');

    vi.advanceTimersByTime(6000);

    expect(mocks.close).toHaveBeenCalledTimes(1);
    expect(closed).toHaveBeenCalledWith('relay handshake timed out');
    expect(client.snapshot().status).toBe('offline');
    expect(client.snapshot().error).toContain('handshake');
    const closeHandler = mocks.transport.onClose.mock.calls.at(-1)?.[0] as
      | ((reason: string) => void)
      | undefined;
    if (!closeHandler) throw new Error('transport close handler not registered');
    closeHandler('relay closed');
    expect(closed).toHaveBeenCalledTimes(1);
    expect(client.snapshot().status).toBe('offline');
    expect(client.snapshot().error).toContain('handshake');
    messageHandler()({ t: 'welcome', clientId: 'late', rooms: [] });
    expect(client.snapshot().status).toBe('offline');
    expect(client.snapshot().error).toContain('handshake');
  });

  it('cancels the handshake timeout after a valid welcome', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('window', globalThis);
    const client = new NetClient('TEST');
    const closed = vi.fn();
    client.onClose = closed;
    await client.connect('ws://relay.invalid');
    messageHandler()({ t: 'welcome', clientId: 'client-1', rooms: [] });
    vi.advanceTimersByTime(6000);

    expect(mocks.close).not.toHaveBeenCalled();
    expect(closed).not.toHaveBeenCalled();
    expect(client.snapshot()).toMatchObject({ status: 'online', clientId: 'client-1' });
  });

  it('preserves a relay error when the transport closes', async () => {
    vi.stubGlobal('window', globalThis);
    const client = await connectedClient();
    messageHandler()({ t: 'error', message: 'theater is full' });
    expect(client.snapshot().error).toBe('theater is full');
    const closeHandler = mocks.transport.onClose.mock.calls.at(-1)?.[0] as
      | ((reason: string) => void)
      | undefined;
    if (!closeHandler) throw new Error('transport close handler not registered');
    closeHandler('relay closed');
    expect(client.snapshot().status).toBe('offline');
    expect(client.snapshot().error).toBe('theater is full');
  });

  it('surfaces a transport close reason when no relay error exists', async () => {
    vi.stubGlobal('window', globalThis);
    const client = await connectedClient();
    const closeHandler = mocks.transport.onClose.mock.calls.at(-1)?.[0] as
      | ((reason: string) => void)
      | undefined;
    if (!closeHandler) throw new Error('transport close handler not registered');
    closeHandler('relay closed');
    expect(client.snapshot().status).toBe('offline');
    expect(client.snapshot().error).toBe('relay closed');
  });

  it('closes the transport and relay membership when a send fails', async () => {
    vi.stubGlobal('window', globalThis);
    const client = await connectedClient();
    mocks.transport.sendBinary.mockReturnValue(false);
    client.sendInputFrame(new Uint8Array([1]));

    expect(mocks.close).toHaveBeenCalledTimes(1);
    expect(client.snapshot().status).toBe('offline');
  });

  it('returns lobby snapshots that cannot mutate client state', async () => {
    vi.stubGlobal('window', globalThis);
    const client = await connectedClient();
    messageHandler()({
      t: 'room',
      room: {
        id: 'room-1',
        name: 'TEST ROOM',
        mode: '1v1',
        difficulty: 'normal',
        seed: 7,
        hostClientId: 'client-1',
        status: 'lobby',
        humans: [{ clientId: 'client-1', name: 'HOST', ready: false }],
      },
    });

    const snapshot = client.snapshot();
    snapshot.room!.name = 'MUTATED';
    snapshot.room!.humans[0]!.name = 'MUTATED';
    expect(client.snapshot().room?.name).toBe('TEST ROOM');
    expect(client.snapshot().room?.humans[0]!.name).toBe('HOST');
    client.disconnect();
  });

  it('fans an aggregated input frame out to every buffered player batch', async () => {
    vi.stubGlobal('window', globalThis);
    const client = await connectedClient();
    const game = passiveGame(2468, 128, 128);
    const sent: unknown[] = [];
    const lockstep = new LockstepSession(game, 0, [0, 1], (msg) => sent.push(msg), {}, 3);
    client.attachLockstep(lockstep);

    deliverInputs(3, [
      { player: 0, span: 3 },
      { player: 1, span: 3 },
    ]);

    for (let i = 0; i < 4; i++) lockstep.update(1 / 30);
    expect(game.tick).toBe(4);
    expect(lockstep.isWaiting).toBe(false);
    client.disconnect();
  });

  it('drops pre-lockstep frames that exceed the buffered byte cap', async () => {
    vi.stubGlobal('window', globalThis);
    const client = await connectedClient();
    const seams = client as unknown as {
      playing: boolean;
      bufferedBytes: number;
      bufferedCount: number;
    };
    seams.playing = true;
    seams.bufferedBytes = MAX_INPUT_FRAME_BYTES * 4 - 1;
    deliverInputs(3, [{ player: 0, span: 3 }]);
    expect(seams.bufferedCount).toBe(0);

    seams.bufferedBytes = 0;
    deliverInputs(3, [{ player: 0, span: 3 }]);
    expect(seams.bufferedCount).toBe(1);
    expect(seams.bufferedBytes).toBe(
      encodeServerInputs(3, [{ player: 0, span: 3, cmds: [] }]).byteLength,
    );
    client.disconnect();
  });

  it('replays buffered command arrays when lockstep attaches', async () => {
    vi.stubGlobal('window', globalThis);
    const client = await connectedClient();
    const seams = client as unknown as { playing: boolean };
    seams.playing = true;
    const game = passiveGame(2470, 128, 128);
    const steps: PlayerCommand[][] = [];
    const original = game.step.bind(game);
    game.step = (commands: PlayerCommand[] = []) => {
      steps.push(commands.map((entry) => ({ player: entry.player, cmd: entry.cmd })));
      original(commands);
    };
    const session = new LockstepSession(game, 0, [0, 1], () => {}, {}, 3);
    binaryHandler()(
      encodeServerInputs(3, [
        { player: 0, span: 3, cmds: [{ t: 'stop', units: [1] }] },
        { player: 1, span: 3, cmds: [] },
      ]),
    );
    client.attachLockstep(session);
    for (let i = 0; i < 30; i++) session.update(1 / 30);
    expect(
      steps.some((commands) =>
        commands.some(
          (entry) =>
            entry.cmd.t === 'stop' && entry.cmd.units.includes(1),
        ),
      ),
    ).toBe(true);
    client.disconnect();
  });

  it('keeps the earliest ticks on pre-lockstep overflow and never stalls forever', async () => {
    vi.stubGlobal('window', globalThis);
    const client = await connectedClient();
    // Binary frames are match-local: simulate a match that has started but
    // has not attached its LockstepSession yet.
    (client as unknown as { playing: boolean }).playing = true;
    // 5000 ticks x 2 players is well past the 4096-entry buffer cap.
    for (let tick = 3; tick < 5003; tick++) {
      deliverInputs(tick, [
        { player: 0, span: 3 },
        { player: 1, span: 3 },
      ]);
    }

    const game = passiveGame(1357, 128, 128);
    const reasons: string[] = [];
    const lockstep = new LockstepSession(
      game,
      0,
      [0, 1],
      () => {},
      { onStopped: (reason) => reasons.push(reason) },
      3,
    );
    client.attachLockstep(lockstep);

    // The earliest coverage survived the overflow: the match starts, then runs
    // out of pre-buffered coverage and stops instead of waiting forever.
    for (let i = 0; i < 4000; i++) lockstep.update(1 / 30);

    expect(game.tick).toBeGreaterThan(30);
    expect(lockstep.isWaiting).toBe(false);
    expect(lockstep.isStopped).toBe(true);
    expect(reasons).toEqual(['input timeout']);
    client.disconnect();
  });

  it('ignores binary input received before a match starts', async () => {
    vi.stubGlobal('window', globalThis);
    const client = await connectedClient();
    for (let tick = 3; tick < 30; tick++) {
      deliverInputs(tick, [
        { player: 0, span: 3 },
        { player: 1, span: 3 },
      ]);
    }
    const game = passiveGame(1358, 128, 128);
    const lockstep = new LockstepSession(game, 0, [0, 1], () => {}, {}, 3);
    client.attachLockstep(lockstep);
    for (let i = 0; i < 60; i++) lockstep.update(1 / 30);
    expect(game.tick).toBe(3);
    expect(lockstep.isWaiting).toBe(true);
    client.disconnect();
  });

  it('drops a backpressured control message without ending the match', async () => {
    vi.stubGlobal('window', globalThis);
    const client = await connectedClient();
    messageHandler()({ t: 'welcome', clientId: 'client', rooms: [] });
    const closed = vi.fn();
    client.onClose = closed;
    const game = passiveGame(42, 128, 128);
    const lockstep = new LockstepSession(game, 0, [0, 1], () => {}, {}, 3);
    client.attachLockstep(lockstep);

    // Backpressure means the socket backlog is full, not that the relay died;
    // the close event owns terminal teardown.
    mocks.transport.send.mockReturnValue(false);
    client.requestList();

    expect(lockstep.isStopped).toBe(false);
    expect(client.snapshot().status).toBe('online');
    expect(closed).not.toHaveBeenCalled();
    client.disconnect();
  });

  it('closes the relay when a state-bearing control message is dropped', async () => {
    vi.stubGlobal('window', globalThis);
    const client = await connectedClient();
    messageHandler()({ t: 'welcome', clientId: 'client', rooms: [] });
    const closed = vi.fn();
    client.onClose = closed;

    mocks.transport.send.mockReturnValue(false);
    client.leaveRoom();

    expect(client.snapshot().status).toBe('offline');
    expect(closed).toHaveBeenCalledWith('relay send failed');
    expect(mocks.transport.send).toHaveBeenCalled();
  });

  it('stops lockstep when an input frame cannot be sent', async () => {
    vi.stubGlobal('window', globalThis);
    const client = await connectedClient();
    const closed = vi.fn();
    client.onClose = closed;
    const game = passiveGame(43, 128, 128);
    const lockstep = new LockstepSession(game, 0, [0, 1], () => {}, {}, 3);
    client.attachLockstep(lockstep);

    mocks.transport.sendBinary.mockReturnValue(false);
    client.sendInputFrame(new Uint8Array([1, 2, 3]));

    expect(lockstep.isStopped).toBe(true);
    expect(client.snapshot().status).toBe('offline');
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it('stops lockstep when the transport disappears', async () => {
    vi.stubGlobal('window', globalThis);
    const client = await connectedClient();
    const game = passiveGame(44, 128, 128);
    const lockstep = new LockstepSession(game, 0, [0, 1], () => {}, {}, 3);
    client.attachLockstep(lockstep);
    client.disconnect();
    expect(lockstep.isStopped).toBe(true);
  });

  it('stops lockstep when the server confirms the client left the room', async () => {
    vi.stubGlobal('window', globalThis);
    const client = await connectedClient();
    const game = passiveGame(43, 128, 128);
    const lockstep = new LockstepSession(game, 0, [0, 1], () => {}, {}, 3);
    client.attachLockstep(lockstep);

    messageHandler()({ t: 'left' });
    expect(lockstep.isStopped).toBe(true);
    expect(client.isPlaying).toBe(false);
    client.disconnect();
  });

  it('applies a peer-left event that arrives while the match is loading', async () => {
    vi.stubGlobal('window', globalThis);
    const client = await connectedClient();
    const started = vi.fn();
    client.onStart = started;
    messageHandler()(ROOM_MESSAGE);
    messageHandler()(START_MESSAGE);
    expect(started).toHaveBeenCalledTimes(1);
    messageHandler()({ t: 'peerLeft', player: 1, name: 'B' });

    const game = passiveGame(45, 128, 128);
    const lockstep = new LockstepSession(game, 0, [0, 1], () => {}, {}, 3);
    client.attachLockstep(lockstep);

    expect(lockstep.isStopped).toBe(true);
    client.disconnect();
  });

  it('ignores a queued start after the local client leaves the room', async () => {
    vi.stubGlobal('window', globalThis);
    const client = await connectedClient();
    const started = vi.fn();
    client.onStart = started;
    messageHandler()(ROOM_MESSAGE);
    client.leaveRoom();
    messageHandler()(START_MESSAGE);

    expect(started).not.toHaveBeenCalled();
    expect(client.isPlaying).toBe(false);
    client.disconnect();
  });
});

const ROOM_MESSAGE: ServerMsg = {
  t: 'room',
  room: {
    id: 'room-1',
    name: 'TEST',
    mode: '1v1',
    difficulty: 'normal',
    seed: 7,
    hostClientId: 'host',
    status: 'lobby',
    humans: [{ clientId: 'client-1', name: 'A', ready: true }],
  },
};

const START_MESSAGE: ServerMsg = {
  t: 'start',
  start: {
    roomId: 'room-1',
    roomName: 'TEST',
    seed: 7,
    players: [
      { name: 'A', team: 0, isBot: false },
      { name: 'B', team: 1, isBot: false },
    ],
    localPlayer: 0,
    humanPlayers: [0, 1],
    inputDelay: 6,
    width: 128,
    height: 128,
  },
};

class FakeWebSocket {
  static readonly OPEN = 1;
  static last: FakeWebSocket | null = null;
  readyState = 0;
  bufferedAmount = 0;
  binaryType: BinaryType = 'blob';
  readonly sent: Array<string | Uint8Array | ArrayBuffer> = [];
  private readonly listeners = new Map<string, Array<(event: unknown) => void>>();

  constructor(readonly url: string) {
    FakeWebSocket.last = this;
  }

  addEventListener(type: string, cb: (event: unknown) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(cb);
    this.listeners.set(type, list);
  }

  removeEventListener(type: string, cb: (event: unknown) => void): void {
    const list = this.listeners.get(type);
    if (!list) return;
    const index = list.indexOf(cb);
    if (index >= 0) list.splice(index, 1);
  }

  dispatch(type: string, event: unknown): void {
    for (const cb of [...(this.listeners.get(type) ?? [])]) cb(event);
  }

  listenerCount(type: string): number {
    return this.listeners.get(type)?.length ?? 0;
  }

  send(payload: string | Uint8Array | ArrayBuffer): void {
    this.sent.push(payload);
  }

  close(): void {
    this.readyState = 3;
    this.dispatch('close', {});
  }
}

describe('websocket transport', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    FakeWebSocket.last = null;
  });

  async function openTransport(): Promise<{ transport: Transport; socket: FakeWebSocket }> {
    vi.stubGlobal('window', globalThis);
    vi.stubGlobal('WebSocket', FakeWebSocket);
    const { connectTransport } = await vi.importActual<{
      connectTransport: (url: string) => Promise<Transport>;
    }>('../src/net/transport');
    const pending = connectTransport('ws://relay.invalid');
    const socket = FakeWebSocket.last!;
    socket.readyState = FakeWebSocket.OPEN;
    socket.dispatch('open', {});
    return { transport: await pending, socket };
  }

  it('rejects a socket that closes before opening', async () => {
    vi.stubGlobal('window', globalThis);
    vi.stubGlobal('WebSocket', FakeWebSocket);
    const { connectTransport } = await vi.importActual<{
      connectTransport: (url: string) => Promise<Transport>;
    }>('../src/net/transport');
    const pending = connectTransport('ws://relay.invalid');
    const socket = FakeWebSocket.last!;
    socket.dispatch('close', {});
    await expect(pending).rejects.toThrow(/closed during handshake/);
  });

  it('notifies close exactly once when an error is followed by close', async () => {
    const { transport, socket } = await openTransport();
    const closed = vi.fn();
    transport.onClose(closed);

    socket.dispatch('error', {});
    socket.dispatch('close', {});

    expect(closed).toHaveBeenCalledTimes(1);
    expect(closed).toHaveBeenCalledWith('relay socket error');
    // The connect-time error listener is gone; only the transport's own remain.
    expect(socket.listenerCount('open')).toBe(0);
  });

  it('reports send failure instead of dropping frames silently', async () => {
    const { transport, socket } = await openTransport();
    expect(transport.send({ t: 'list' })).toBe(true);
    expect(socket.sent).toHaveLength(1);
    expect(JSON.parse(String(socket.sent[0]))).toEqual({ t: 'list' });
    const frame = new Uint8Array([1, 2, 3]);
    expect(transport.sendBinary(frame)).toBe(true);
    expect(socket.sent).toHaveLength(2);
    expect(Array.from(new Uint8Array(socket.sent[1] as ArrayBuffer))).toEqual([1, 2, 3]);

    socket.readyState = 0;
    expect(transport.send({ t: 'list' })).toBe(false);
    expect(transport.sendBinary(frame)).toBe(false);
    expect(socket.sent).toHaveLength(2);
  });

  it('sanitizes inbound messages and closes on a handler failure', async () => {
    const { transport, socket } = await openTransport();
    const received: ServerMsg[] = [];
    const closed = vi.fn();
    transport.onMessage((message) => received.push(message));
    transport.onClose(closed);

    socket.dispatch('message', { data: 'not json' });
    socket.dispatch('message', { data: JSON.stringify({ t: 'bogus' }) });
    socket.dispatch('message', { data: JSON.stringify({ t: 'left', extra: 1 }) });
    expect(received).toEqual([{ t: 'left' }]);

    transport.onMessage(() => {
      throw new Error('handler exploded');
    });
    socket.dispatch('message', { data: JSON.stringify({ t: 'left' }) });
    expect(closed).toHaveBeenCalledTimes(1);
    expect(closed).toHaveBeenCalledWith('relay handler failed');
    expect(transport.send({ t: 'list' })).toBe(false);
  });

  it('closes when a binary handler throws', async () => {
    const { transport, socket } = await openTransport();
    const closed = vi.fn();
    transport.onClose(closed);
    transport.onBinary(() => {
      throw new Error('binary handler exploded');
    });
    socket.dispatch('message', { data: new Uint8Array([1, 2, 3]).buffer });
    expect(closed).toHaveBeenCalledTimes(1);
    expect(closed).toHaveBeenCalledWith('relay handler failed');
    expect(transport.send({ t: 'list' })).toBe(false);
  });
});