import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  connectTransport,
  defaultRelayUrl,
  normalizeRelayUrl,
} from '../src/net/transport';
import { MAX_INPUT_FRAME_BYTES } from '../src/net/protocol';

class FakeSocket {
  static readonly OPEN = 1;
  static readonly last: FakeSocket[] = [];
  static reset(): void {
    FakeSocket.last.length = 0;
  }

  readyState = 0;
  bufferedAmount = 0;
  binaryType = 'blob';
  readonly sent: Array<string | ArrayBuffer> = [];
  readonly closed = vi.fn();
  private readonly listeners = new Map<string, Set<(event: Event) => void>>();

  constructor(readonly url: string) {
    FakeSocket.last.push(this);
  }

  addEventListener(type: string, listener: (event: Event) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: (event: Event) => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  listenerCount(type: string): number {
    return this.listeners.get(type)?.size ?? 0;
  }

  emit(type: string): void {
    for (const listener of [...(this.listeners.get(type) ?? [])]) {
      listener(new Event(type));
    }
  }

  emitMessage(data: unknown): void {
    const event = new Event('message');
    Object.defineProperty(event, 'data', { value: data });
    for (const listener of [...(this.listeners.get('message') ?? [])]) {
      listener(event);
    }
  }

  open(): void {
    this.readyState = FakeSocket.OPEN;
    this.emit('open');
  }

  send(data: string | ArrayBuffer): void {
    this.sent.push(data);
  }

  close(): void {
    this.closed();
    this.readyState = 3;
  }
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  FakeSocket.reset();
});

describe('websocket transport', () => {
  it('times out a handshake, closes the socket and removes connect listeners', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('window', globalThis);
    vi.stubGlobal('WebSocket', FakeSocket);
    const connecting = connectTransport('ws://relay.invalid');
    const assertion = expect(connecting).rejects.toThrow(/timed out/);
    await vi.advanceTimersByTimeAsync(10_000);
    await assertion;

    const socket = FakeSocket.last[0]!;
    expect(socket.closed).toHaveBeenCalledTimes(1);
    expect(socket.listenerCount('open')).toBe(0);
    expect(socket.listenerCount('error')).toBe(1);
    expect(socket.listenerCount('close')).toBe(1);
  });

  it('rejects sends while the socket backlog exceeds the budget', async () => {
    vi.stubGlobal('window', globalThis);
    vi.stubGlobal('WebSocket', FakeSocket);
    const connecting = connectTransport('ws://relay.invalid');
    const socket = FakeSocket.last[0]!;
    socket.open();
    const transport = await connecting;

    expect(transport.send({ t: 'hello', name: 'A', version: 1 })).toBe(true);
    socket.bufferedAmount = MAX_INPUT_FRAME_BYTES * 2 + 1;
    expect(transport.send({ t: 'hello', name: 'A', version: 1 })).toBe(false);
    expect(transport.sendBinary(new Uint8Array([1, 2, 3]))).toBe(false);
    expect(socket.sent).toHaveLength(1);
  });

  it('rejects oversized relay frames before parsing them', async () => {
    vi.stubGlobal('window', globalThis);
    vi.stubGlobal('WebSocket', FakeSocket);
    const connecting = connectTransport('ws://relay.invalid');
    const socket = FakeSocket.last[0]!;
    socket.open();
    const transport = await connecting;
    const closed = vi.fn();
    transport.onClose(closed);

    socket.emitMessage('x'.repeat(64 * 1024 + 1));
    expect(closed).toHaveBeenCalledWith('relay frame too large');
  });

  it('normalizes bare origins and derives the current-origin relay URL', () => {
    expect(normalizeRelayUrl('ws://relay.example')).toBe('ws://relay.example/ws');
    expect(normalizeRelayUrl('ws://relay.example/custom')).toBe(
      'ws://relay.example/custom',
    );
    expect(normalizeRelayUrl('http://relay.example')).toBe('ws://relay.example/ws');
    expect(normalizeRelayUrl('https://relay.example/deploy')).toBe(
      'wss://relay.example/ws',
    );
    expect(normalizeRelayUrl('relay.example:8787')).toBe(
      'ws://relay.example:8787/ws',
    );
    expect(normalizeRelayUrl('//relay.example:8787')).toBe(
      'ws://relay.example:8787/ws',
    );
    expect(normalizeRelayUrl('  relay.example  ')).toBe('ws://relay.example/ws');
    expect(normalizeRelayUrl('not a url')).toBe('not a url');
    expect(defaultRelayUrl()).toBe('ws://127.0.0.1:8787/ws');

    vi.stubGlobal('location', { protocol: 'https:', host: 'relay.example:443' });
    expect(normalizeRelayUrl('//relay.example')).toBe('wss://relay.example/ws');
    expect(normalizeRelayUrl('ws://relay.example:8787')).toBe(
      'wss://relay.example:8787/ws',
    );
    expect(normalizeRelayUrl('http://relay.example')).toBe('wss://relay.example/ws');
    expect(defaultRelayUrl()).toBe('wss://relay.example:443/ws');
    vi.stubGlobal('location', { protocol: 'http:', host: '127.0.0.1:5173' });
    expect(defaultRelayUrl()).toBe('ws://127.0.0.1:5173/ws');
  });
});
