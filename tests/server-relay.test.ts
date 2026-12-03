import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { once } from 'node:events';
import { request, type IncomingHttpHeaders } from 'node:http';
import { createConnection, type Socket } from 'node:net';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { brotliCompressSync, gzipSync } from 'node:zlib';
import WebSocket from 'ws';
import { MAX_CHAT_LENGTH, PROTOCOL_VERSION, type ClientMsg, type ServerMsg } from '../src/net/protocol';
import { decodeServerInputs, encodeClientInput } from '../src/net/inputCodec';
import { startRelayProcess, type RelayProcess } from './relay-process';

let port: number;
let URL_BASE: string;
let WS_URL: string;

class Peer {
  readonly messages: ServerMsg[] = [];
  private readonly binaries: Uint8Array[] = [];
  private binaryWaiter: {
    resolve: (frame: Uint8Array) => void;
    reject: (error: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  } | null = null;
  private readonly waiters: Array<{
    predicate: (message: ServerMsg) => boolean;
    resolve: (message: ServerMsg) => void;
    reject: (error: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }> = [];
  readonly closed: Promise<void>;

  constructor(readonly ws: WebSocket) {
    this.closed = new Promise((resolve) => ws.once('close', () => resolve()));
    ws.on('message', (data, isBinary) => {
      if (isBinary) {
        const bytes = Array.isArray(data)
          ? new Uint8Array(Buffer.concat(data))
          : data instanceof ArrayBuffer
            ? new Uint8Array(data)
            : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
        if (this.binaryWaiter) {
          const waiter = this.binaryWaiter;
          this.binaryWaiter = null;
          clearTimeout(waiter.timer);
          waiter.resolve(bytes);
        } else {
          this.binaries.push(bytes);
        }
        return;
      }
      let message: ServerMsg;
      try {
        message = JSON.parse(data.toString()) as ServerMsg;
      } catch {
        return;
      }
      const index = this.waiters.findIndex((waiter) => waiter.predicate(message));
      if (index >= 0) {
        const waiter = this.waiters.splice(index, 1)[0]!;
        clearTimeout(waiter.timer);
        waiter.resolve(message);
      } else {
        this.messages.push(message);
      }
    });
  }

  static async open(): Promise<Peer> {
    const ws = new WebSocket(WS_URL);
    await once(ws, 'open');
    return new Peer(ws);
  }

  send(message: ClientMsg): void {
    this.ws.send(JSON.stringify(message));
  }

  sendBinary(frame: Uint8Array): void {
    this.ws.send(frame);
  }

  nextBinary(timeout = 3000): Promise<Uint8Array> {
    const queued = this.binaries.shift();
    if (queued) return Promise.resolve(queued);
    if (this.binaryWaiter) this.binaryWaiter.reject(new Error('binary waiter already pending'));
    return new Promise((resolve, reject) => {
      const waiter = {
        resolve,
        reject,
        timer: setTimeout(() => {
          if (this.binaryWaiter === waiter) this.binaryWaiter = null;
          reject(new Error('timed out waiting for relay binary frame'));
        }, timeout),
      };
      this.binaryWaiter = waiter;
    });
  }

  next(predicate: (message: ServerMsg) => boolean, timeout = 3000): Promise<ServerMsg> {
    const index = this.messages.findIndex(predicate);
    if (index >= 0) return Promise.resolve(this.messages.splice(index, 1)[0]!);
    return new Promise((resolve, reject) => {
      const waiter = {
        predicate,
        resolve,
        reject,
        timer: setTimeout(() => {
          const at = this.waiters.indexOf(waiter);
          if (at >= 0) this.waiters.splice(at, 1);
          reject(new Error('timed out waiting for relay message'));
        }, timeout),
      };
      this.waiters.push(waiter);
    });
  }

  close(): void {
    this.ws.close();
  }
}

async function startTestMatch(): Promise<{
  alpha: Peer;
  beta: Peer;
  tick: number;
}> {
  const alpha = await Peer.open();
  const beta = await Peer.open();
  alpha.send({ t: 'hello', name: 'ALPHA', version: PROTOCOL_VERSION });
  beta.send({ t: 'hello', name: 'BETA', version: PROTOCOL_VERSION });
  await alpha.next((message) => message.t === 'welcome');
  await beta.next((message) => message.t === 'welcome');
  alpha.send({ t: 'create', name: 'TEST MATCH', mode: '1v1', difficulty: 'normal' });
  const created = await alpha.next((message) => message.t === 'room');
  if (created.t !== 'room') throw new Error('room was not created');
  beta.send({ t: 'join', roomId: created.room.id });
  await beta.next((message) => message.t === 'room');
  alpha.send({ t: 'start' });
  const started = await alpha.next((message) => message.t === 'start');
  await beta.next((message) => message.t === 'start');
  if (started.t !== 'start') throw new Error('match did not start');
  return { alpha, beta, tick: started.start.inputDelay };
}

let relay: RelayProcess | undefined;
let staticDir = '';

function writeCompressed(path: string, raw: Buffer): void {
  writeFileSync(path, raw);
  const brotli = brotliCompressSync(raw);
  if (brotli.length < raw.length) writeFileSync(`${path}.br`, brotli);
  const gzip = gzipSync(raw);
  if (gzip.length < raw.length) writeFileSync(`${path}.gz`, gzip);
}

function rawStatus(path: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: '127.0.0.1', port, path, method: 'GET' },
      (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode ?? 0));
      },
    );
    req.on('error', reject);
    req.end();
  });
}

function rawGet(
  path: string,
  headers: Record<string, string> = {},
): Promise<{ status: number; headers: IncomingHttpHeaders; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: '127.0.0.1', port, path, method: 'GET', headers },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks),
          }),
        );
      },
    );
    req.on('error', reject);
    req.end();
  });
}

function buildStaticFixture(): string {
  const root = mkdtempSync(join(tmpdir(), 'hexrts-relay-static-'));
  mkdirSync(join(root, 'assets'));
  writeCompressed(
    join(root, 'index.html'),
    Buffer.from(
      '<!doctype html><html><head><title>VECTOR HEX</title></head><body>VECTOR HEX TEST SHELL</body></html>',
    ),
  );
  writeCompressed(
    join(root, 'assets/index-test.js'),
    Buffer.from('export const testValue = 42;\n'.repeat(80)),
  );
  return root;
}

async function startRelay(): Promise<void> {
  staticDir = buildStaticFixture();
  relay = await startRelayProcess(staticDir, {
    HEXRTS_HTTP_IDLE_MS: '700',
    HEXRTS_HTTP_HEADERS_MS: '1500',
  });
  port = relay.port;
  URL_BASE = `127.0.0.1:${port}`;
  WS_URL = `ws://${URL_BASE}/ws`;
}

describe('relay server', () => {
  beforeAll(startRelay, 20_000);

  afterAll(async () => {
    try {
      if (relay) expect(await relay.stop()).toBe(0);
    } finally {
      if (staticDir) rmSync(staticDir, { recursive: true, force: true });
    }
  });

  it('broadcasts coalesced lobby room lists as text frames', async () => {
    const observer = await Peer.open();
    observer.send({ t: 'hello', name: 'WATCHER', version: PROTOCOL_VERSION });
    await observer.next((message) => message.t === 'welcome');
    const host = await Peer.open();
    host.send({ t: 'hello', name: 'HOST', version: PROTOCOL_VERSION });
    await host.next((message) => message.t === 'welcome');
    host.send({ t: 'create', name: 'BROADCAST TEST', mode: '1v1', difficulty: 'normal' });
    await host.next((message) => message.t === 'room');
    const rooms = await observer.next((message) => message.t === 'rooms', 1000);
    expect(rooms.t).toBe('rooms');
    if (rooms.t === 'rooms') {
      const created = rooms.rooms.find((room) => room.name === 'BROADCAST TEST');
      expect(created).toBeDefined();
      expect(created?.mode).toBe('1v1');
      expect(created?.status).toBe('lobby');
    }
    host.close();
    observer.close();
    await Promise.all([host.closed, observer.closed]);
  });

  it('runs hello, create, join, ready and start end to end', async () => {
    const alpha = await Peer.open();
    const beta = await Peer.open();
    alpha.send({ t: 'hello', name: 'ALPHA', version: PROTOCOL_VERSION });
    beta.send({ t: 'hello', name: 'BETA', version: PROTOCOL_VERSION });
    const alphaWelcome = await alpha.next((message) => message.t === 'welcome');
    const betaWelcome = await beta.next((message) => message.t === 'welcome');
    expect(alphaWelcome.t === 'welcome' ? alphaWelcome.clientId : '').not.toBe(
      betaWelcome.t === 'welcome' ? betaWelcome.clientId : '',
    );

    alpha.send({ t: 'create', name: 'RELAY TEST', mode: '1v1', difficulty: 'normal' });
    const created = await alpha.next((message) => message.t === 'room');
    expect(created.t).toBe('room');
    if (created.t !== 'room') throw new Error('unreachable');
    expect(created.room.hostClientId).toBe(
      alphaWelcome.t === 'welcome' ? alphaWelcome.clientId : '',
    );
    expect(created.room.status).toBe('lobby');
    expect(created.room.humans).toHaveLength(1);

    beta.send({ t: 'join', roomId: created.room.id });
    const joinedBeta = await beta.next((message) => message.t === 'room');
    expect(joinedBeta.t === 'room' ? joinedBeta.room.humans.length : 0).toBe(2);
    const joinedAlpha = await alpha.next(
      (message) => message.t === 'room' && message.room.humans.length === 2,
    );
    expect(joinedAlpha.t).toBe('room');
    if (joinedAlpha.t !== 'room') throw new Error('unreachable');
    expect(joinedAlpha.room.humans.every((human) => human.ready)).toBe(true);

    // Joining auto-readies a client. Toggle BETA off/on to exercise the ready
    // path; the relay rate-limits lobby actions to 250 ms.
    await new Promise((resolve) => setTimeout(resolve, 300));
    beta.send({ t: 'ready', ready: false });
    const unready = await beta.next(
      (message) =>
        message.t === 'room' && message.room.humans.some((human) => !human.ready),
    );
    expect(unready.t).toBe('room');
    await new Promise((resolve) => setTimeout(resolve, 300));
    beta.send({ t: 'ready', ready: true });
    await alpha.next(
      (message) =>
        message.t === 'room' && message.room.humans.every((human) => human.ready),
    );
    alpha.send({ t: 'start' });
    const startAlpha = await alpha.next((message) => message.t === 'start');
    const startBeta = await beta.next((message) => message.t === 'start');
    expect(startAlpha.t).toBe('start');
    expect(startBeta.t).toBe('start');
    if (startAlpha.t !== 'start' || startBeta.t !== 'start') throw new Error('unreachable');
    expect(startAlpha.start.roomId).toBe(created.room.id);
    expect(startAlpha.start.players).toHaveLength(2);
    expect(startAlpha.start.humanPlayers).toEqual([0, 1]);
    expect(startBeta.start.localPlayer).toBe(1);
    expect(startAlpha.start.seed).toBe(startBeta.start.seed);
    expect(startAlpha.start.width).toBeGreaterThan(0);
    expect(startAlpha.start.height).toBeGreaterThan(0);

    const inputTick = startAlpha.start.inputDelay;
    const alphaCommand = { t: 'move' as const, units: [1], cell: 2 };
    const betaCommand = { t: 'stop' as const, units: [3] };
    const expected = new Map<number, unknown>([
      [0, alphaCommand],
      [1, betaCommand],
    ]);
    alpha.sendBinary(encodeClientInput(inputTick, 3, [alphaCommand]));
    beta.sendBinary(encodeClientInput(inputTick, 3, [betaCommand]));
    for (const peer of [alpha, beta]) {
      const seen = new Set<number>();
      while (seen.size < 2) {
        const decoded = decodeServerInputs(await peer.nextBinary());
        if (!decoded || decoded.tick !== inputTick) continue;
        for (const batch of decoded.batches) {
          expect(batch.span).toBe(3);
          expect(batch.cmds).toEqual([expected.get(batch.player)]);
          seen.add(batch.player);
        }
      }
    }

    const manyCommands = Array.from({ length: 20 }, (_, index) => ({
      t: 'stop' as const,
      units: [index + 1],
    }));
    alpha.sendBinary(encodeClientInput(inputTick + 12, 3, manyCommands));
    beta.sendBinary(encodeClientInput(inputTick + 12, 3, []));
    const capped = decodeServerInputs(await alpha.nextBinary());
    expect(capped).not.toBeNull();
    const cappedBatch = capped?.batches.find((batch) => batch.player === 0);
    expect(cappedBatch?.cmds).toHaveLength(16);

    // A fabricated checksum for a future tick must be ignored until the relay
    // has actually covered that tick. Otherwise one peer can preseed a bogus
    // hash and force a desync when the honest peer reports the real one.
    const futureTick = inputTick + 36;
    alpha.sendBinary(
      encodeClientInput(futureTick, 3, [], { tick: futureTick, hash: 0x11111111 }),
    );
    beta.sendBinary(encodeClientInput(futureTick, 3, []));
    await new Promise((resolve) => setTimeout(resolve, 100));
    beta.sendBinary(
      encodeClientInput(futureTick + 6, 3, [], { tick: futureTick, hash: 0x22222222 }),
    );
    const desync = await alpha.next((message) => message.t === 'desync', 300).catch(() => null);
    expect(desync).toBeNull();
    expect(alpha.ws.readyState).toBe(WebSocket.OPEN);
    expect(beta.ws.readyState).toBe(WebSocket.OPEN);

    alpha.close();
    beta.close();
    await Promise.all([alpha.closed, beta.closed]);
  });

  it('accepts checksums for ticks covered by a batch span', async () => {
    const { alpha, beta } = await startTestMatch();
    const covered = 60;
    alpha.sendBinary(encodeClientInput(covered - 2, 3, []));
    beta.sendBinary(encodeClientInput(covered - 2, 3, []));
    await new Promise((resolve) => setTimeout(resolve, 50));

    alpha.sendBinary(
      encodeClientInput(covered + 6, 3, [], { tick: covered, hash: 0x11111111 }),
    );
    beta.sendBinary(
      encodeClientInput(covered + 6, 3, [], { tick: covered, hash: 0x22222222 }),
    );
    const desync = await alpha.next((message) => message.t === 'desync', 1500);
    expect(desync.t === 'desync' ? desync.tick : -1).toBe(covered);
    alpha.close();
    beta.close();
    await Promise.all([alpha.closed, beta.closed]);
  });

  it('rejects a checksum primed with a lone future frame', async () => {
    const { alpha, beta, tick } = await startTestMatch();
    const future = tick + 30;
    alpha.sendBinary(encodeClientInput(future, 0, []));
    await new Promise((resolve) => setTimeout(resolve, 120));
    alpha.sendBinary(
      encodeClientInput(future + 1, 0, [], { tick: future, hash: 0x11111111 }),
    );
    beta.sendBinary(
      encodeClientInput(future + 1, 0, [], { tick: future, hash: 0x22222222 }),
    );
    await new Promise((resolve) => setTimeout(resolve, 200));
    const desync = await alpha.next((message) => message.t === 'desync', 300).catch(() => null);
    expect(desync).toBeNull();
    expect(alpha.ws.readyState).toBe(WebSocket.OPEN);
    expect(beta.ws.readyState).toBe(WebSocket.OPEN);
    alpha.close();
    beta.close();
    await Promise.all([alpha.closed, beta.closed]);
  });

  it('closes a hello with a non-numeric version and keeps the relay usable', async () => {
    const host = await Peer.open();
    host.ws.send(
      JSON.stringify({ t: 'hello', name: 'HOST', version: { toString: 'x' } }),
    );
    const rejected = await host.next((message) => message.t === 'error');
    expect(rejected).toEqual({
      t: 'error',
      message: `protocol mismatch: server ${PROTOCOL_VERSION}, client invalid`,
    });
    await host.closed;
    expect(host.ws.readyState).not.toBe(WebSocket.OPEN);

    const healthy = await Peer.open();
    healthy.send({ t: 'hello', name: 'HEALTHY', version: PROTOCOL_VERSION });
    const welcome = await healthy.next((message) => message.t === 'welcome');
    expect(welcome.t).toBe('welcome');
    healthy.close();
    await healthy.closed;
  });

  it('does not accept checksums attached to stale input frames', async () => {
    const { alpha, beta, tick } = await startTestMatch();
    alpha.sendBinary(encodeClientInput(tick, 3, []));
    await new Promise((resolve) => setTimeout(resolve, 50));
    beta.sendBinary(encodeClientInput(tick, 3, []));
    await new Promise((resolve) => setTimeout(resolve, 50));

    // Stale for alpha: its previous frame already covered [tick, tick+3].
    alpha.sendBinary(
      encodeClientInput(tick, 3, [], { tick, hash: 0x11111111 }),
    );
    beta.sendBinary(
      encodeClientInput(tick + 12, 3, [], { tick, hash: 0x22222222 }),
    );
    const desync = await alpha.next((message) => message.t === 'desync', 300).catch(() => null);
    expect(desync).toBeNull();
    expect(alpha.ws.readyState).toBe(WebSocket.OPEN);
    expect(beta.ws.readyState).toBe(WebSocket.OPEN);
    alpha.close();
    beta.close();
    await Promise.all([alpha.closed, beta.closed]);
  });

  it('notifies survivors when a playing peer leaves', async () => {
    const { alpha, beta } = await startTestMatch();
    beta.send({ t: 'leave' });
    const left = await alpha.next((message) => message.t === 'peerLeft');
    expect(left.t).toBe('peerLeft');
    if (left.t === 'peerLeft') {
      expect(left.player).toBe(1);
      expect(left.name).toBe('BETA');
    }
    expect(alpha.ws.readyState).toBe(WebSocket.OPEN);
    alpha.close();
    beta.close();
    await Promise.all([alpha.closed, beta.closed]);
  });

  it('notifies survivors when a playing peer socket closes abruptly', async () => {
    const { alpha, beta } = await startTestMatch();
    beta.ws.close();
    const left = await alpha.next((message) => message.t === 'peerLeft');
    expect(left.t).toBe('peerLeft');
    if (left.t === 'peerLeft') {
      expect(left.player).toBe(1);
      expect(left.name).toBe('BETA');
    }
    expect(alpha.ws.readyState).toBe(WebSocket.OPEN);
    alpha.close();
    await Promise.all([alpha.closed, beta.closed]);
  });

  it('closes only the sender when the input byte budget is exhausted', async () => {
    const { alpha, beta, tick } = await startTestMatch();
    const units = Array.from({ length: 256 }, (_, index) => index + 1);
    const commands = Array.from({ length: 384 }, () => ({
      t: 'stop' as const,
      units,
    }));
    const frame = encodeClientInput(tick, 3, commands);
    expect(frame.byteLength).toBeLessThan(512 * 1024);
    for (let i = 0; i < 6; i++) alpha.ws.send(frame);
    await alpha.closed;
    expect(alpha.ws.readyState).not.toBe(WebSocket.OPEN);
    expect(beta.ws.readyState).toBe(WebSocket.OPEN);
    beta.close();
    await beta.closed;
  });

  it('closes a lobby client that floods binary frames', async () => {
    const peer = await Peer.open();
    peer.send({ t: 'hello', name: 'FLOOD', version: PROTOCOL_VERSION });
    await peer.next((message) => message.t === 'welcome');
    const frame = encodeClientInput(0, 0, []);
    for (let i = 0; i < 61; i++) peer.sendBinary(frame);
    await peer.closed;
    expect(peer.ws.readyState).not.toBe(WebSocket.OPEN);
  });

  it('closes a playing client when the input frame budget is exhausted', async () => {
    const { alpha, beta, tick } = await startTestMatch();
    const frame = encodeClientInput(tick, 3, []);
    for (let i = 0; i < 61; i++) alpha.ws.send(frame);
    await alpha.closed;
    expect(alpha.ws.readyState).not.toBe(WebSocket.OPEN);
    beta.close();
    await beta.closed;
  });

  it('closes clients that send oversized or over-budget JSON', async () => {
    const oversized = await Peer.open();
    oversized.ws.send('x'.repeat(17_000));
    await oversized.closed;
    expect(oversized.ws.readyState).not.toBe(WebSocket.OPEN);

    const chatty = await Peer.open();
    for (let i = 0; i < 61; i++) chatty.send({ t: 'list' });
    await chatty.closed;
    expect(chatty.ws.readyState).not.toBe(WebSocket.OPEN);
  });

  it('compares checksums when a tick is split across flush windows', async () => {
    const alpha = await Peer.open();
    const beta = await Peer.open();
    alpha.send({ t: 'hello', name: 'ALPHA', version: PROTOCOL_VERSION });
    beta.send({ t: 'hello', name: 'BETA', version: PROTOCOL_VERSION });
    await alpha.next((message) => message.t === 'welcome');
    await beta.next((message) => message.t === 'welcome');
    alpha.send({ t: 'create', name: 'CHECKSUM TEST', mode: '1v1', difficulty: 'normal' });
    const created = await alpha.next((message) => message.t === 'room');
    if (created.t !== 'room') throw new Error('room was not created');
    beta.send({ t: 'join', roomId: created.room.id });
    await beta.next((message) => message.t === 'room');
    alpha.send({ t: 'start' });
    const startAlpha = await alpha.next((message) => message.t === 'start');
    await beta.next((message) => message.t === 'start');
    if (startAlpha.t !== 'start') throw new Error('match did not start');
    const tick = startAlpha.start.inputDelay;

    // Force the relay's 16 ms hold to flush each player's batch separately.
    alpha.sendBinary(encodeClientInput(tick, 3, []));
    await new Promise((resolve) => setTimeout(resolve, 50));
    beta.sendBinary(encodeClientInput(tick, 3, []));
    await new Promise((resolve) => setTimeout(resolve, 50));

    alpha.sendBinary(
      encodeClientInput(tick + 12, 3, [], { tick, hash: 0x11111111 }),
    );
    beta.sendBinary(
      encodeClientInput(tick + 12, 3, [], { tick, hash: 0x22222222 }),
    );
    const desync = await alpha.next((message) => message.t === 'desync', 1500);
    expect(desync.t === 'desync' ? desync.tick : -1).toBe(tick);
    alpha.close();
    beta.close();
    await Promise.all([alpha.closed, beta.closed]);
  });

  it('enforces host authority, readiness and lobby capacity', async () => {
    const host = await Peer.open();
    const guest = await Peer.open();
    const third = await Peer.open();
    host.send({ t: 'hello', name: 'HOST', version: PROTOCOL_VERSION });
    guest.send({ t: 'hello', name: 'GUEST', version: PROTOCOL_VERSION });
    third.send({ t: 'hello', name: 'THIRD', version: PROTOCOL_VERSION });
    await host.next((message) => message.t === 'welcome');
    await guest.next((message) => message.t === 'welcome');
    await third.next((message) => message.t === 'welcome');

    host.send({ t: 'create', name: 'AUTH LOBBY', mode: '1v1', difficulty: 'normal' });
    const created = await host.next((message) => message.t === 'room');
    if (created.t !== 'room') throw new Error('room was not created');
    guest.send({ t: 'join', roomId: created.room.id });
    await guest.next((message) => message.t === 'room');

    third.send({ t: 'join', roomId: created.room.id });
    const full = await third.next((message) => message.t === 'error');
    expect(full).toEqual({ t: 'error', message: 'theater is full' });

    guest.send({ t: 'start' });
    const unauthorized = await guest.next((message) => message.t === 'error');
    expect(unauthorized).toEqual({
      t: 'error',
      message: 'only the host can start the theater',
    });

    await new Promise((resolve) => setTimeout(resolve, 550));
    guest.send({ t: 'ready', ready: false });
    await host.next(
      (message) =>
        message.t === 'room' && message.room.humans.some((human) => !human.ready),
    );
    host.send({ t: 'start' });
    const unready = await host.next((message) => message.t === 'error');
    expect(unready).toEqual({
      t: 'error',
      message: 'all human operators must be ready',
    });

    await new Promise((resolve) => setTimeout(resolve, 550));
    guest.send({ t: 'ready', ready: true });
    await host.next(
      (message) =>
        message.t === 'room' && message.room.humans.every((human) => human.ready),
    );
    host.send({ t: 'start' });
    await host.next((message) => message.t === 'start');
    await guest.next((message) => message.t === 'start');

    host.close();
    guest.close();
    third.close();
    await Promise.all([host.closed, guest.closed, third.closed]);
  });

  it('migrates lobby host ownership and lets the survivor start', async () => {
    const host = await Peer.open();
    const guest = await Peer.open();
    host.send({ t: 'hello', name: 'HOST', version: PROTOCOL_VERSION });
    guest.send({ t: 'hello', name: 'GUEST', version: PROTOCOL_VERSION });
    const hostWelcome = await host.next((message) => message.t === 'welcome');
    await guest.next((message) => message.t === 'welcome');
    if (hostWelcome.t !== 'welcome') throw new Error('welcome missing');
    host.send({ t: 'create', name: 'MIGRATION', mode: '1v1', difficulty: 'normal' });
    const created = await host.next((message) => message.t === 'room');
    if (created.t !== 'room') throw new Error('room was not created');
    guest.send({ t: 'join', roomId: created.room.id });
    await guest.next((message) => message.t === 'room');

    host.send({ t: 'leave' });
    const migrated = await guest.next(
      (message) =>
        message.t === 'room' &&
        message.room.hostClientId !== created.room.hostClientId,
    );
    expect(migrated.t).toBe('room');
    guest.send({ t: 'start' });
    const started = await guest.next((message) => message.t === 'start');
    expect(started.t).toBe('start');

    host.close();
    guest.close();
    await Promise.all([host.closed, guest.closed]);
  });

  it('sanitizes, truncates, rate-limits and room-scopes chat', async () => {
    const host = await Peer.open();
    const guest = await Peer.open();
    const outside = await Peer.open();
    host.send({ t: 'hello', name: 'HOST', version: PROTOCOL_VERSION });
    guest.send({ t: 'hello', name: 'GUEST', version: PROTOCOL_VERSION });
    outside.send({ t: 'hello', name: 'OUTSIDE', version: PROTOCOL_VERSION });
    await host.next((message) => message.t === 'welcome');
    await guest.next((message) => message.t === 'welcome');
    await outside.next((message) => message.t === 'welcome');

    host.send({ t: 'create', name: 'CHAT ROOM', mode: '1v1', difficulty: 'normal' });
    const created = await host.next((message) => message.t === 'room');
    if (created.t !== 'room') throw new Error('room was not created');
    guest.send({ t: 'join', roomId: created.room.id });
    await guest.next((message) => message.t === 'room');
    outside.send({ t: 'create', name: 'OTHER ROOM', mode: '1v1', difficulty: 'normal' });
    await outside.next((message) => message.t === 'room');

    host.send({ t: 'chat', text: '\u0000HELLO\nWORLD\u007f'.repeat(40) });
    host.send({ t: 'chat', text: 'rate limited' });
    const first = await guest.next((message) => message.t === 'chat');
    expect(first.t).toBe('chat');
    if (first.t !== 'chat') throw new Error('chat missing');
    expect(first.name).toBe('HOST');
    expect(first.text.length).toBe(MAX_CHAT_LENGTH);
    expect(first.text.startsWith('HELLO WORLD')).toBe(true);
    expect(/[\u0000-\u001f\u007f]/.test(first.text)).toBe(false);

    await expect(guest.next((message) => message.t === 'chat', 150)).rejects.toThrow(
      /timed out/,
    );
    await expect(outside.next((message) => message.t === 'chat', 50)).rejects.toThrow(
      /timed out/,
    );
    await new Promise((resolve) => setTimeout(resolve, 300));
    host.send({ t: 'chat', text: 'after cooldown' });
    const later = await guest.next((message) => message.t === 'chat');
    expect(later).toMatchObject({ t: 'chat', text: 'after cooldown' });

    host.close();
    guest.close();
    outside.close();
    await Promise.all([host.closed, guest.closed, outside.closed]);
  });

  it('treats joining your own lobby as a no-op', async () => {
    const host = await Peer.open();
    host.send({ t: 'hello', name: 'SOLO', version: PROTOCOL_VERSION });
    await host.next((message) => message.t === 'welcome');
    host.send({ t: 'create', name: 'SOLO ROOM', mode: '1v1', difficulty: 'normal' });
    const created = await host.next((message) => message.t === 'room');
    if (created.t !== 'room') throw new Error('room was not created');
    await new Promise((resolve) => setTimeout(resolve, 500));
    host.send({ t: 'join', roomId: created.room.id });
    const again = await host.next((message) => message.t === 'room');
    expect(again.t).toBe('room');
    if (again.t !== 'room') throw new Error('unreachable');
    expect(again.room.id).toBe(created.room.id);
    expect(again.room.humans).toHaveLength(1);
    host.close();
    await host.closed;
  });

  it('closes a playing client that sends a malformed binary input frame', async () => {
    const host = await Peer.open();
    const guest = await Peer.open();
    host.send({ t: 'hello', name: 'HOST', version: PROTOCOL_VERSION });
    guest.send({ t: 'hello', name: 'GUEST', version: PROTOCOL_VERSION });
    await host.next((message) => message.t === 'welcome');
    await guest.next((message) => message.t === 'welcome');
    host.send({ t: 'create', name: 'BINARY TEST', mode: '1v1', difficulty: 'normal' });
    const created = await host.next((message) => message.t === 'room');
    if (created.t !== 'room') throw new Error('room was not created');
    guest.send({ t: 'join', roomId: created.room.id });
    await guest.next((message) => message.t === 'room');
    host.send({ t: 'start' });
    await host.next((message) => message.t === 'start');
    await guest.next((message) => message.t === 'start');

    guest.ws.send(new Uint8Array([1, 2, 3, 4]));
    await guest.closed;
    expect(guest.ws.readyState).not.toBe(WebSocket.OPEN);
    host.close();
    await host.closed;
  });

  it('serves the fixture shell with negotiated compression and health', async () => {
      const health = await fetch(`http://${URL_BASE}/health`);
      expect(health.status).toBe(200);
      expect(await health.json()).toMatchObject({ ok: true });
      const headResponse = await fetch(`http://${URL_BASE}/health`, { method: 'HEAD' });
      expect(headResponse.status).toBe(200);
      expect(headResponse.headers.get('content-length')).not.toBeNull();
      expect(await headResponse.text()).toBe('');
      const rejectedMethod = await fetch(`http://${URL_BASE}/health`, { method: 'POST' });
      expect(rejectedMethod.status).toBe(405);
      expect(rejectedMethod.headers.get('allow')).toBe('GET, HEAD');

      const shell = await fetch(`http://${URL_BASE}/`, {
        headers: { 'accept-encoding': 'br;q=1, identity;q=0' },
      });
      expect(shell.status).toBe(200);
      expect(shell.headers.get('content-encoding')).toBe('br');
      expect(shell.headers.get('cache-control')).toBe('no-cache');
      expect(shell.headers.get('vary')).toBe('accept-encoding');
      const etag = shell.headers.get('etag');
      expect(etag).toBeTruthy();
      expect(await shell.text()).toContain('VECTOR HEX');

      const notModified = await fetch(`http://${URL_BASE}/`, {
        headers: { 'accept-encoding': 'br', 'if-none-match': etag! },
      });
      expect(notModified.status).toBe(304);
      expect(await notModified.text()).toBe('');

      const gzip = await fetch(`http://${URL_BASE}/`, {
        headers: { 'accept-encoding': 'gzip, identity;q=0' },
      });
      expect(gzip.status).toBe(200);
      expect(gzip.headers.get('content-encoding')).toBe('gzip');
      expect(await gzip.text()).toContain('VECTOR HEX');

      const head = await fetch(`http://${URL_BASE}/`, {
        method: 'HEAD',
        headers: { 'accept-encoding': 'br' },
      });
      expect(head.status).toBe(200);
      expect(head.headers.get('content-encoding')).toBe('br');
      expect(Number(head.headers.get('content-length'))).toBeGreaterThan(0);
      expect(await head.text()).toBe('');

      const identity = await fetch(`http://${URL_BASE}/`, {
        headers: { 'accept-encoding': 'identity', 'if-none-match': etag! },
      });
      expect(identity.status).toBe(200);
      expect(identity.headers.get('content-encoding')).toBeNull();
      expect(identity.headers.get('etag')).not.toBe(etag);

      const refused = await fetch(`http://${URL_BASE}/`, {
        headers: { 'accept-encoding': 'gzip;q=0, br;q=0, identity;q=1' },
      });
      expect(refused.status).toBe(200);
      expect(refused.headers.get('content-encoding')).toBeNull();
      expect(await refused.text()).toContain('VECTOR HEX');

      const asset = await fetch(`http://${URL_BASE}/assets/index-test.js`, {
        headers: { 'accept-encoding': 'br;q=1, identity;q=0' },
      });
      expect(asset.status).toBe(200);
      expect(asset.headers.get('content-encoding')).toBe('br');
      expect(asset.headers.get('cache-control')).toContain('immutable');

      const shellPath = join(staticDir, 'index.html');
      const originalShell = readFileSync(shellPath);
      try {
        writeFileSync(
          shellPath,
          Buffer.from('<!doctype html><html><body>UPDATED SHELL</body></html>'),
        );
        const updated = await fetch(`http://${URL_BASE}/deep/link`, {
          headers: { 'accept-encoding': 'identity' },
        });
        expect(updated.status).toBe(200);
        expect(await updated.text()).toContain('UPDATED SHELL');
      } finally {
        writeCompressed(shellPath, originalShell);
      }
  });

  it('reloads replaced asset bodies and sidecars', async () => {
    const assetPath = join(staticDir, 'assets/index-test.js');
    const original = readFileSync(assetPath);
    const updated = Buffer.from('export const testValue = 99;\n'.repeat(80));
    try {
      writeCompressed(assetPath, updated);

      const identity = await fetch(`http://${URL_BASE}/assets/index-test.js`, {
        headers: { 'accept-encoding': 'identity' },
      });
      expect(identity.status).toBe(200);
      expect(await identity.text()).toContain('testValue = 99');

      const compressed = await fetch(`http://${URL_BASE}/assets/index-test.js`, {
        headers: { 'accept-encoding': 'br, identity;q=0' },
      });
      expect(compressed.status).toBe(200);
      expect(await compressed.text()).toContain('testValue = 99');
    } finally {
      writeCompressed(assetPath, original);
    }
  });

  it('reloads sidecars and rejects an unavailable encoding', async () => {
    const shellPath = join(staticDir, 'index.html');
    const sidecarPath = `${shellPath}.br`;
    const raw = readFileSync(shellPath);

    try {
      const refused = await fetch(`http://${URL_BASE}/`, {
        headers: { 'accept-encoding': 'br;q=0, gzip;q=0, identity;q=0' },
      });
      expect(refused.status).toBe(406);

      unlinkSync(sidecarPath);
      const missing = await fetch(`http://${URL_BASE}/`, {
        headers: { 'accept-encoding': 'br, identity;q=0' },
      });
      expect(missing.status).toBe(406);

      writeFileSync(sidecarPath, brotliCompressSync(raw));
      const recreated = await fetch(`http://${URL_BASE}/`, {
        headers: { 'accept-encoding': 'br, identity;q=0' },
      });
      expect(recreated.status).toBe(200);
      expect(recreated.headers.get('content-encoding')).toBe('br');

      const past = new Date(Date.now() - 60_000);
      utimesSync(sidecarPath, past, past);
      const stale = await fetch(`http://${URL_BASE}/`, {
        headers: { 'accept-encoding': 'br, identity;q=0' },
      });
      expect(stale.status).toBe(406);
    } finally {
      writeCompressed(shellPath, raw);
    }
  });

  it('changes the strong ETag when a sidecar is replaced with same-size bytes', async () => {
    const shellPath = join(staticDir, 'index.html');
    const sidecarPath = `${shellPath}.br`;
    const raw = readFileSync(shellPath);
    try {
      writeCompressed(shellPath, raw);
      const first = await rawGet('/', { 'accept-encoding': 'br, identity;q=0' });
      const firstEtag = first.headers.etag;
      expect(firstEtag).toBeTruthy();
      const firstBody = first.body;

      const changed = readFileSync(sidecarPath);
      changed[0] = changed[0]! ^ 0xff;
      writeFileSync(sidecarPath, changed);
      const fresh = new Date(Date.now() + 10);
      utimesSync(sidecarPath, fresh, fresh);

      const revalidated = await rawGet('/', {
        'accept-encoding': 'br, identity;q=0',
        'if-none-match': firstEtag!,
      });
      expect(revalidated.status).toBe(200);
      expect(revalidated.headers.etag).not.toBe(firstEtag);
      const revalidatedBody = revalidated.body;
      expect(revalidatedBody.equals(firstBody)).toBe(false);
      expect(revalidatedBody[0]).toBe(changed[0]);
    } finally {
      writeCompressed(shellPath, raw);
    }
  });

  it('closes idle pre-upgrade sockets and recovers the IP budget', async () => {
    const socket = createConnection({ host: '127.0.0.1', port });
    socket.on('error', () => {});
    await once(socket, 'connect');
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('idle socket was not closed')), 1500);
      socket.once('close', () => {
        clearTimeout(timer);
        resolve();
      });
    });
    expect(socket.destroyed).toBe(true);
    const health = await fetch(`http://${URL_BASE}/health`);
    expect(health.status).toBe(200);
  });

  it('closes a trickling partial header at the header deadline', async () => {
    const socket = createConnection({ host: '127.0.0.1', port });
    socket.on('error', () => {});
    await once(socket, 'connect');
    socket.write('GET / HTTP/1.1\r\nHost: x\r\nX-Test: ');
    const trickle = setInterval(() => {
      if (!socket.destroyed) socket.write('a');
    }, 300);
    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('trickling socket survived the header deadline')), 4000);
        socket.once('close', () => {
          clearTimeout(timer);
          resolve();
        });
      });
    } finally {
      clearInterval(trickle);
      socket.destroy();
    }
    expect(socket.destroyed).toBe(true);
    const health = await fetch(`http://${URL_BASE}/health`);
    expect(health.status).toBe(200);
  });

  it('caps pre-upgrade HTTP sockets and recovers after they close', async () => {
    const sockets: Socket[] = [];
    for (let i = 0; i < 70; i++) {
      const socket = createConnection({ host: '127.0.0.1', port });
      sockets.push(socket);
      socket.on('error', () => {});
      await Promise.race([
        once(socket, 'connect').then(() => undefined),
        once(socket, 'close').then(() => undefined),
      ]);
      // Keep idle sockets alive while the rest of the burst connects.
      if (!socket.destroyed) socket.write('G');
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
    const open = sockets.filter((socket) => !socket.destroyed);
    const openCount = open.length;
    for (const socket of sockets) socket.destroy();
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(openCount).toBeGreaterThanOrEqual(48);
    expect(openCount).toBeLessThanOrEqual(64);
    const health = await fetch(`http://${URL_BASE}/health`);
    expect(health.status).toBe(200);
  });

  it('accepts same-origin browser upgrades and rejects cross-origin ones', async () => {
    const same = new WebSocket(WS_URL, {
      headers: { origin: `http://${URL_BASE}` },
    });
    await once(same, 'open');
    same.close();
    await once(same, 'close');

    for (const origin of [
      'http://evil.example',
      'null',
      'ftp://127.0.0.1',
      `http://127.0.0.1:${port === 8787 ? 8788 : 8787}`,
    ]) {
      const rejected = new WebSocket(WS_URL, { headers: { origin } });
      rejected.on('error', () => {});
      const [, response] = await once(rejected, 'unexpected-response');
      expect(response.statusCode).toBe(403);
      response.resume();
    }
  });

  it('returns 404 for missing assets and 200 for SPA fallback routes', async () => {
    expect(await rawStatus('/assets/does-not-exist.js')).toBe(404);
    expect(await rawStatus('/assets')).toBe(404);
    expect(await rawStatus('/deep/missing/route')).toBe(200);
    const traversed = await rawGet('/assets/../index.html', {
      'accept-encoding': 'identity',
    });
    expect(traversed.status).toBe(200);
    expect(traversed.headers['cache-control']).toBe('no-cache');
  });

  it('does not serve symlinks that escape the static root', async () => {
    const outsideDir = mkdtempSync(join(tmpdir(), 'hexrts-relay-outside-'));
    const secret = join(outsideDir, 'secret.txt');
    const link = join(staticDir, 'assets', 'escape.txt');
    writeFileSync(secret, 'SECRET');
    symlinkSync(secret, link);
    try {
      expect(await rawStatus('/assets/escape.txt')).toBe(403);
    } finally {
      rmSync(link, { force: true });
      rmSync(outsideDir, { recursive: true, force: true });
    }
  });

  it('does not follow a symlinked shell through directory fallback', async () => {
    const outsideDir = mkdtempSync(join(tmpdir(), 'hexrts-shell-outside-'));
    const secret = join(outsideDir, 'secret.txt');
    const shellPath = join(staticDir, 'index.html');
    const nested = join(staticDir, 'nested');
    const original = readFileSync(shellPath);
    writeFileSync(secret, 'OUTSIDE SECRET');
    mkdirSync(nested);
    unlinkSync(shellPath);
    symlinkSync(secret, shellPath);
    try {
      const response = await fetch(`http://${URL_BASE}/nested/`, {
        headers: { 'accept-encoding': 'identity' },
      });
      expect(response.status).toBe(403);
      expect(await response.text()).not.toContain('OUTSIDE SECRET');
    } finally {
      unlinkSync(shellPath);
      writeCompressed(shellPath, original);
      rmSync(nested, { recursive: true, force: true });
      rmSync(outsideDir, { recursive: true, force: true });
    }
  });

  it('does not serve compression sidecars that escape the static root', async () => {
    const outsideDir = mkdtempSync(join(tmpdir(), 'hexrts-sidecar-outside-'));
    const secret = join(outsideDir, 'secret.txt');
    const asset = join(staticDir, 'assets', 'sidecar-escape.js');
    const sidecar = `${asset}.br`;
    writeFileSync(secret, 'OUTSIDE COMPRESSED SECRET');
    writeFileSync(asset, 'export const sidecarEscape = 1;\n'.repeat(80));
    symlinkSync(secret, sidecar);
    try {
      const response = await fetch(`http://${URL_BASE}/assets/sidecar-escape.js`, {
        headers: { 'accept-encoding': 'br, identity;q=0' },
      });
      expect(response.status).toBe(406);
      expect(await response.text()).not.toContain('SECRET');
    } finally {
      unlinkSync(sidecar);
      rmSync(asset, { force: true });
      rmSync(outsideDir, { recursive: true, force: true });
    }
  });

  it('rejects encoded static path traversal', async () => {
    expect(await rawStatus('/%2e%2e/%2e%2e/server/index.ts')).toBe(403);
    expect(await rawStatus('/..%2f..%2fserver/index.ts')).toBe(403);
    expect(await rawStatus('/assets%5c..%5cserver%5cindex.ts')).toBe(400);
  });

  it('rejects excess per-IP sockets without dropping the relay', async () => {
    const sockets: WebSocket[] = [];
    for (let i = 0; i < 33; i++) {
      const ws = new WebSocket(WS_URL);
      sockets.push(ws);
      await Promise.race([
        once(ws, 'open').then(() => undefined),
        once(ws, 'close').then(() => undefined),
        once(ws, 'error').then(() => undefined),
      ]);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
    const open = sockets.filter((ws) => ws.readyState === WebSocket.OPEN);
    expect(open).toHaveLength(32);
    const health = await fetch(`http://${URL_BASE}/health`);
    expect(health.status).toBe(200);
    await Promise.all(
      sockets.map(
        (ws) =>
          new Promise<void>((resolve) => {
            if (ws.readyState === WebSocket.CLOSED) {
              resolve();
              return;
            }
            ws.once('close', () => resolve());
            ws.close();
          }),
      ),
    );
    await new Promise((resolve) => setTimeout(resolve, 100));
    const recovered = new WebSocket(WS_URL);
    await once(recovered, 'open');
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(recovered.readyState).toBe(WebSocket.OPEN);
    recovered.close();
    await once(recovered, 'close');
  });
});
