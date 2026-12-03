import {
  MAX_INPUT_FRAME_BYTES,
  sanitizeServerMsg,
  type ClientMsg,
  type ServerMsg,
} from './protocol';

export interface Transport {
  /** Returns false when the frame could not be queued on the socket. */
  send(message: ClientMsg): boolean;
  sendBinary(frame: Uint8Array): boolean;
  onMessage(cb: (message: ServerMsg) => void): void;
  onBinary(cb: (frame: Uint8Array) => void): void;
  onClose(cb: (reason: string) => void): void;
  close(): void;
}

/** Keep room for two maximum legal input frames before declaring failure. */
const MAX_SEND_BACKLOG = MAX_INPUT_FRAME_BYTES * 2;
const CONNECT_TIMEOUT_MS = 10_000;
/** Largest legal lobby payload is far below this; reject before JSON.parse. */
const MAX_SERVER_TEXT_LENGTH = 64 * 1024;

class WebSocketTransport implements Transport {
  private socket: WebSocket;
  private messageCb: ((message: ServerMsg) => void) | null = null;
  private binaryCb: ((frame: Uint8Array) => void) | null = null;
  private closeCb: ((reason: string) => void) | null = null;
  /** `error` is followed by `close`; notify once so callers see one terminal event. */
  private notifiedClose = false;

  private constructor(socket: WebSocket) {
    this.socket = socket;
    socket.binaryType = 'arraybuffer';
    socket.addEventListener('message', (event) => {
      if (typeof event.data === 'string') {
        if (event.data.length > MAX_SERVER_TEXT_LENGTH) {
          this.notifyClose('relay frame too large');
          return;
        }
        let parsed: unknown;
        try {
          parsed = JSON.parse(event.data);
        } catch {
          return;
        }
        const message = sanitizeServerMsg(parsed);
        if (!message) return;
        try {
          this.messageCb?.(message);
        } catch (error) {
          console.error('relay message handler failed', error);
          this.notifyClose('relay handler failed');
        }
        return;
      }
      if (event.data instanceof ArrayBuffer) {
        if (event.data.byteLength > MAX_INPUT_FRAME_BYTES) {
          this.notifyClose('relay frame too large');
          return;
        }
        try {
          this.binaryCb?.(new Uint8Array(event.data));
        } catch (error) {
          console.error('relay binary handler failed', error);
          this.notifyClose('relay handler failed');
        }
      }
    });
    socket.addEventListener('close', () => this.notifyClose('relay closed'));
    socket.addEventListener('error', () => this.notifyClose('relay socket error'));
  }

  static connect(url: string): Promise<WebSocketTransport> {
    const { promise, resolve, reject } = Promise.withResolvers<WebSocketTransport>();
    let socket: WebSocket;
    try {
      socket = new WebSocket(url);
    } catch (error) {
      reject(error);
      return promise;
    }
    const transport = new WebSocketTransport(socket);
    let settled = false;
    let timer = 0;
    const cleanup = (): void => {
      window.clearTimeout(timer);
      socket.removeEventListener('open', onOpen);
      socket.removeEventListener('error', onError);
      socket.removeEventListener('close', onClose);
    };
    const onOpen = (): void => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(transport);
    };
    const onError = (): void => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error('could not reach relay'));
    };
    const onClose = (): void => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error('relay connection closed during handshake'));
    };
    timer = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      socket.close();
      reject(new Error('relay connection timed out'));
    }, CONNECT_TIMEOUT_MS);
    socket.addEventListener('open', onOpen);
    socket.addEventListener('error', onError);
    socket.addEventListener('close', onClose);
    return promise;
  }

  send(message: ClientMsg): boolean {
    if (this.notifiedClose) return false;
    if (this.socket.readyState !== WebSocket.OPEN) return false;
    if (this.socket.bufferedAmount > MAX_SEND_BACKLOG) return false;
    try {
      this.socket.send(JSON.stringify(message));
      return true;
    } catch {
      return false;
    }
  }

  sendBinary(frame: Uint8Array): boolean {
    if (this.notifiedClose) return false;
    if (this.socket.readyState !== WebSocket.OPEN) return false;
    if (this.socket.bufferedAmount > MAX_SEND_BACKLOG) return false;
    try {
      // WebSocket.send accepts BufferSource. Sending the exact view avoids a
      // copy when the codec already returned a standalone buffer.
      const payload =
        frame.byteOffset === 0 && frame.byteLength === frame.buffer.byteLength
          ? frame.buffer
          : frame.slice().buffer;
      this.socket.send(payload as ArrayBuffer);
      return true;
    } catch {
      return false;
    }
  }

  onMessage(cb: (message: ServerMsg) => void): void {
    this.messageCb = cb;
  }

  onBinary(cb: (frame: Uint8Array) => void): void {
    this.binaryCb = cb;
  }

  onClose(cb: (reason: string) => void): void {
    this.closeCb = cb;
  }

  close(): void {
    this.socket.close();
  }

  private notifyClose(reason: string): void {
    if (this.notifiedClose) return;
    this.notifiedClose = true;
    this.closeCb?.(reason);
  }
}

export async function connectTransport(url: string): Promise<Transport> {
  return WebSocketTransport.connect(normalizeRelayUrl(url));
}

/** A bare relay origin means its `/ws` endpoint. */
export function normalizeRelayUrl(url: string): string {
  const raw = url.trim();
  if (!raw) return raw;
  // Accept `host:port`, `host/path` and protocol-relative `//host` shorthand.
  const protocolRelativeScheme =
    typeof location !== 'undefined' && location.protocol === 'https:' ? 'wss' : 'ws';
  const candidate = raw.startsWith('//')
    ? `${protocolRelativeScheme}:${raw}`
    : /^[a-z][a-z0-9+.-]*:\/\//i.test(raw)
      ? raw
      : `ws://${raw}`;
  try {
    const parsed = new URL(candidate);
    // A user copying the relay's served page URL should reach the same origin's
    // WebSocket endpoint instead of failing on the http(s) scheme or a page path.
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      parsed.protocol = parsed.protocol === 'http:' ? 'ws:' : 'wss:';
      parsed.pathname = '/ws';
      parsed.search = '';
      parsed.hash = '';
    } else if (parsed.pathname === '/' || parsed.pathname === '') {
      parsed.pathname = '/ws';
    }
    // Browsers block mixed-content WebSockets; a secure page can only reach
    // a secure relay, even when the operator pasted an http/ws endpoint.
    if (
      typeof location !== 'undefined' &&
      location.protocol === 'https:' &&
      parsed.protocol === 'ws:'
    ) {
      parsed.protocol = 'wss:';
    }
    return parsed.toString();
  } catch {
    return raw;
  }
}

export function defaultRelayUrl(): string {
  if (typeof location === 'undefined') return 'ws://127.0.0.1:8787/ws';
  // Vite dev/preview proxies /ws to the relay, and the production relay serves
  // the SPA itself. Both use the current origin.
  const secure = location.protocol === 'https:';
  return `${secure ? 'wss' : 'ws'}://${location.host}/ws`;
}
