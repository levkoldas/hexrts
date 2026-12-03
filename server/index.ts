import { createServer, IncomingMessage, ServerResponse } from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';
import { randomBytes, randomInt } from 'node:crypto';
import { existsSync, readFileSync, realpathSync, statSync, type Stats } from 'node:fs';
import { extname, join, normalize, resolve, sep } from 'node:path';
import {
  DEFAULT_INPUT_DELAY,
  INPUT_BATCH_INTERVAL,
  MATCH_MODES,
  MAX_CHAT_LENGTH,
  MAX_INPUT_FRAME_BYTES,
  MAX_INPUT_SPAN,
  MAX_LOCKSTEP_COMMANDS_PER_TICK,
  PROTOCOL_VERSION,
  isDifficulty,
  isMode,
  sanitizeCommands,
  type ChecksumReport,
  type ClientMsg,
  type Difficulty,
  type MatchMode,
  type NetworkStart,
  type PlayerBatch,
  type RoomSummary,
  type RoomView,
  type ServerMsg,
} from '../src/net/protocol';
import { TICK_RATE, type PlayerSetup } from '../src/sim/types';
import { BOT_CALLSIGNS, mapDimensions } from '../src/sim/matchMeta';
import { decodeClientInput } from '../src/net/inputCodec';
import { matchesEtag, selectEncoding } from './encoding';
import { chargeInput, chargeJson, chargeOutput, resetBudgets, type OutputBudget } from './budgets';
import { trimInputFanout } from './fanout';
import {
  clientRateLimitAddress,
  isAllowedRelayHost,
  rateLimitAddress,
  resolveBindHost,
  resolvePort,
} from './address';

const PORT = resolvePort(process.env['PORT']);
if (PORT === null) {
  console.error(`invalid PORT value: ${process.env['PORT'] ?? ''}`);
  process.exit(1);
}
// Loopback by default. LAN/public deployments opt in with HOST=0.0.0.0 (or a
// concrete interface) instead of exposing the relay accidentally.
const HOST = resolveBindHost(process.env['HOST']);
// Resolve next to the running bundle/file, not the shell's cwd: `node
// dist-server/index.js` and `tsx server/index.ts` both sit one level below the
// repository root. Tests and deployments may override the root explicitly.
const STATIC_DIR = process.env['HEXRTS_STATIC_DIR']
  ? resolve(process.env['HEXRTS_STATIC_DIR'])
  : join(import.meta.dirname, '..', 'dist');
let distAvailable = existsSync(join(STATIC_DIR, 'index.html'));

/** Per-connection inbound byte budget; keeps one peer from saturating relays. */
const MAX_INPUT_BYTES_PER_SECOND = MAX_INPUT_FRAME_BYTES * 4;
/** Minimum hold so same-tick batches from different peers coalesce. */
const INPUT_FLUSH_HOLD_MS = 16;
const MAX_ROOMS = 256;
const MAX_CLIENTS = 512;
const MAX_CLIENTS_PER_IP = 32;
const MAX_RAW_CONNECTIONS = 1024;
const MAX_RAW_CONNECTIONS_PER_IP = 64;
const CLIENT_IDLE_MS = 30 * 60 * 1000;
const MAX_JSON_FRAME_BYTES = 16 * 1024;
const MAX_JSON_BYTES_PER_SECOND = MAX_JSON_FRAME_BYTES * 4;
// One maximum aggregate frame per input-batch interval is the legal worst
// case; the budget must never disconnect a protocol-compliant room.
const MAX_INPUT_FANOUT_BYTES_PER_SECOND =
  MAX_INPUT_FRAME_BYTES * Math.ceil(TICK_RATE / INPUT_BATCH_INTERVAL);
/** Lobby/control fan-out budget; binary input has its own larger budget. */
const MAX_CONTROL_BYTES_PER_SECOND = 1024 * 1024;
const ROOM_BROADCAST_MS = 40;
const ROOM_OP_COOLDOWN_MS = 500;
const LOBBY_IDLE_MS = 30 * 60 * 1000;
const PLAYING_IDLE_MS = 15 * 60 * 1000;
const ROOM_SWEEP_INTERVAL_MS = 60_000;
const ROOMS_BROADCAST_MS = 100;
const CHECKSUM_TICK_CAP = 120;
const parsedHttpIdle = Number(process.env['HEXRTS_HTTP_IDLE_MS'] ?? 15_000);
const HTTP_IDLE_TIMEOUT_MS =
  Number.isFinite(parsedHttpIdle) && parsedHttpIdle > 0 ? parsedHttpIdle : 15_000;
const parsedHeadersTimeout = Number(process.env['HEXRTS_HTTP_HEADERS_MS'] ?? 10_000);
const HTTP_HEADERS_TIMEOUT_MS =
  Number.isFinite(parsedHeadersTimeout) && parsedHeadersTimeout > 0
    ? parsedHeadersTimeout
    : 10_000;
const TRUST_PROXY = process.env['HEXRTS_TRUST_PROXY'] === '1';
const ALLOWED_HOSTS = (process.env['HEXRTS_ALLOWED_HOSTS'] ?? '')
  .split(',')
  .map((host) => host.trim())
  .filter(Boolean);

function clientAddress(request: IncomingMessage): string {
  return clientRateLimitAddress(
    request.socket.remoteAddress,
    request.headers['x-forwarded-for'],
    TRUST_PROXY,
  );
}

/**
 * Browsers attach Origin to WebSocket handshakes but do not apply CORS to
 * them. Accept only same-origin browser pages; non-browser clients without an
 * Origin header remain supported for tooling and tests. Host is validated
 * against Origin so a page served for another host cannot open a relay socket.
 */
function sameOrigin(request: IncomingMessage): boolean {
  const origin = request.headers.origin;
  if (origin === undefined) return true;
  if (origin === 'null') return false;
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  const host = request.headers.host;
  if (!host || !isAllowedRelayHost(host, ALLOWED_HOSTS)) return false;
  return parsed.host.toLowerCase() === host.toLowerCase();
}

interface ClientConn {
  id: string;
  name: string;
  ws: WebSocket;
  roomId: string | null;
  ready: boolean;
  lastInputTick: number;
  lastSeenAt: number;
  inputBudget: number;
  inputByteBudget: number;
  jsonBudget: number;
  jsonByteBudget: number;
  inputBudgetAt: number;
  jsonBudgetAt: number;
  outputByteBudget: number;
  outputBudgetAt: number;
  control: OutputBudget;
  lastChatAt: number;
  lastRoomOpAt: number;
  lastLobbyAt: number;
  alive: boolean;
  helloTimeout: NodeJS.Timeout | null;
}

interface PendingTick {
  /** When the first batch for this tick arrived; drives the flush hold. */
  seenAt: number;
  batches: Map<number, PlayerBatch>;
}

interface Room {
  id: string;
  name: string;
  mode: MatchMode;
  difficulty: Difficulty;
  seed: number;
  hostId: string;
  status: 'lobby' | 'playing';
  startedAt: number;
  lastActivity: number;
  clients: string[];
  playerByClient: Map<string, number>;
  checksums: Map<number, Map<number, number>>;
  /** Batches received but not yet broadcast, keyed by target tick. */
  pending: Map<number, PendingTick>;
  /** Players whose batch has been broadcast for each recent tick. */
  coverage: Map<number, Set<number>>;
}

const clients = new Map<string, ClientConn>();
const rooms = new Map<string, Room>();
const connectionsByIp = new Map<string, number>();

function send(ws: WebSocket, message: ServerMsg): void {
  sendRaw(ws, JSON.stringify(message));
}

let roomsDirty = true;
let roomsCache: RoomSummary[] | null = null;
let roomsPayloadCache: string | null = null;
let roomsBroadcastTimer: NodeJS.Timeout | undefined;
const roomBroadcastTimers = new WeakMap<Room, NodeJS.Timeout>();

function invalidateRooms(): void {
  roomsDirty = true;
}

function roomSummaries(): RoomSummary[] {
  if (!roomsDirty && roomsCache) return roomsCache;
  roomsCache = [...rooms.values()].map((room) => ({
    id: room.id,
    name: room.name,
    mode: room.mode,
    difficulty: room.difficulty,
    humans: room.clients.length,
    status: room.status,
  }));
  roomsPayloadCache = JSON.stringify({ t: 'rooms', rooms: roomsCache } satisfies ServerMsg);
  roomsDirty = false;
  return roomsCache;
}

function roomsPayload(): string {
  roomSummaries();
  return roomsPayloadCache!;
}

function roomView(room: Room): RoomView {
  return {
    id: room.id,
    name: room.name,
    mode: room.mode,
    difficulty: room.difficulty,
    seed: room.seed,
    hostClientId: room.hostId,
    status: room.status,
    humans: room.clients
      .map((id) => clients.get(id))
      .filter((c): c is ClientConn => !!c)
      .map((c) => ({
        clientId: c.id,
        name: c.name,
        ready: c.ready,
      })),
  };
}

// Keep room for two maximum legal input frames. A single legal frame can be
// ~494 KiB; a 256 KiB cap would tear down a healthy recipient immediately.
const MAX_BUFFERED_BYTES = MAX_INPUT_FRAME_BYTES * 2;

function sendRaw(
  ws: WebSocket,
  payload: string | Uint8Array,
  knownBytes?: number,
  conn?: ClientConn,
): void {
  if (ws.readyState !== WebSocket.OPEN) return;
  const bytes =
    knownBytes ?? (typeof payload === 'string' ? Buffer.byteLength(payload) : payload.byteLength);
  if (
    conn &&
    !chargeOutput(conn.control, bytes, Date.now(), MAX_CONTROL_BYTES_PER_SECOND)
  ) {
    closeClient(ws, 1008, 'control output budget exceeded');
    return;
  }
  if (ws.bufferedAmount + bytes > MAX_BUFFERED_BYTES) {
    closeClient(ws, 1008, 'relay backlog');
    return;
  }
  try {
    ws.send(payload);
  } catch {
    ws.terminate();
  }
}

function broadcastRooms(): void {
  invalidateRooms();
  if (roomsBroadcastTimer) return;
  roomsBroadcastTimer = setTimeout(() => {
    roomsBroadcastTimer = undefined;
    const payload = roomsPayload();
    const bytes = Buffer.byteLength(payload);
    for (const conn of clients.values()) {
      if (conn.roomId !== null) continue;
      sendRaw(conn.ws, payload, bytes, conn);
    }
  }, ROOMS_BROADCAST_MS);
  roomsBroadcastTimer.unref?.();
}

function broadcastRoom(room: Room): void {
  if (roomBroadcastTimers.has(room)) return;
  const timer = setTimeout(() => {
    roomBroadcastTimers.delete(room);
    if (rooms.get(room.id) !== room) return;
    const payload = JSON.stringify({ t: 'room', room: roomView(room) } satisfies ServerMsg);
    const bytes = Buffer.byteLength(payload);
    for (const id of room.clients) {
      const conn = clients.get(id);
      if (conn) sendRaw(conn.ws, payload, bytes, conn);
    }
  }, ROOM_BROADCAST_MS);
  timer.unref?.();
  roomBroadcastTimers.set(room, timer);
}

function makeId(length = 5): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i++) out += chars[bytes[i]! % chars.length];
  return out;
}

function cleanName(value: unknown, fallback = 'OPERATOR'): string {
  if (typeof value !== 'string') return fallback;
  const clean = value.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 18);
  return clean || fallback;
}

function resetControlBudget(conn: ClientConn): void {
  conn.control.outputByteBudget = MAX_CONTROL_BYTES_PER_SECOND;
  conn.control.outputBudgetAt = Date.now();
}

function leaveRoom(conn: ClientConn): void {
  if (!conn.roomId) return;
  const room = rooms.get(conn.roomId);
  conn.roomId = null;
  conn.ready = false;
  // Input ticks are match-local. A client that leaves and joins another room
  // must not have its new match rejected as stale.
  conn.lastInputTick = -1;
  resetBudgets(conn, Date.now(), MAX_INPUT_BYTES_PER_SECOND, MAX_JSON_BYTES_PER_SECOND);
  resetControlBudget(conn);
  if (!room) return;
  const player = room.playerByClient.get(conn.id);
  room.clients = room.clients.filter((id) => id !== conn.id);
  room.playerByClient.delete(conn.id);
  room.lastActivity = Date.now();
  if (room.status === 'playing' && player !== undefined) {
    // Peer checksums and held batches refer to a roster that no longer exists.
    room.checksums.clear();
    room.pending.clear();
    room.coverage.clear();
    const payload = JSON.stringify({
      t: 'peerLeft',
      player,
      name: conn.name,
    } satisfies ServerMsg);
    for (const id of room.clients) {
      const peer = clients.get(id);
      if (peer) sendRaw(peer.ws, payload, undefined, peer);
    }
  }
  invalidateRooms();
  if (!room.clients.length) {
    rooms.delete(room.id);
    broadcastRooms();
    return;
  }
  if (room.hostId === conn.id) room.hostId = room.clients[0]!;
  if (room.status === 'lobby') broadcastRoom(room);
  broadcastRooms();
}

function closeRoom(room: Room, reason: string): void {
  rooms.delete(room.id);
  room.pending.clear();
  room.coverage.clear();
  room.checksums.clear();
  room.playerByClient.clear();
  const ids = room.clients;
  room.clients = [];
  for (const id of ids) {
    const conn = clients.get(id);
    if (!conn) continue;
    conn.roomId = null;
    conn.ready = false;
    send(conn.ws, { t: 'error', message: reason });
    send(conn.ws, { t: 'left' });
  }
  invalidateRooms();
  broadcastRooms();
}

function createRoom(
  conn: ClientConn,
  name: string,
  mode: MatchMode,
  difficulty: Difficulty,
  seed?: number,
): Room {
  let id = makeId();
  while (rooms.has(id)) id = makeId();
  const room: Room = {
    id,
    name: cleanName(name, `${conn.name}'S THEATER`),
    mode,
    difficulty,
    seed: Number.isInteger(seed) && seed! >= 0 ? (seed! >>> 0) : randomInt(0, 0xffffffff),
    hostId: conn.id,
    status: 'lobby',
    startedAt: 0,
    lastActivity: Date.now(),
    clients: [conn.id],
    playerByClient: new Map(),
    checksums: new Map(),
    pending: new Map(),
    coverage: new Map(),
  };
  rooms.set(id, room);
  conn.roomId = id;
  conn.ready = true;
  invalidateRooms();
  return room;
}

function buildStart(room: Room): { players: PlayerSetup[]; humanPlayers: number[] } {
  const spec = MATCH_MODES[room.mode];
  const humans = room.clients
    .map((id) => clients.get(id))
    .filter((c): c is ClientConn => !!c);
  const players: PlayerSetup[] = [];
  let botIndex = 0;
  const addBot = (team: number): void => {
    const name = BOT_CALLSIGNS[botIndex % BOT_CALLSIGNS.length] +
      (botIndex >= BOT_CALLSIGNS.length ? `-${Math.floor(botIndex / BOT_CALLSIGNS.length) + 1}` : '');
    players.push({
      name,
      team,
      isBot: true,
      difficulty: room.difficulty,
    });
    botIndex++;
  };

  if (spec.coop) {
    // Co-op humans share the southern team. Bots fill that team first, then
    // the entire northern opposition.
    humans.forEach((human) => {
      players.push({ name: human.name, team: 0, isBot: false });
    });
    const teamSize = spec.totalPlayers / 2;
    while (players.length < teamSize) addBot(0);
    while (players.length < spec.totalPlayers) addBot(1);
  } else {
    // Competitive lobbies distribute human joiners across both teams, then
    // synthesize bots into whichever side is short.
    humans.forEach((human, index) => {
      players.push({ name: human.name, team: index % 2, isBot: false });
    });
    const teamSize = spec.totalPlayers / 2;
    for (let team = 0; team < 2; team++) {
      let count = players.filter((p) => p.team === team).length;
      while (count < teamSize) {
        addBot(team);
        count++;
      }
    }
  }
  const humanPlayers = humans.map((_, index) => index);
  return { players, humanPlayers };
}

function startRoom(conn: ClientConn, room: Room): void {
  if (room.hostId !== conn.id) {
    send(conn.ws, { t: 'error', message: 'only the host can start the theater' });
    return;
  }
  if (room.status !== 'lobby') {
    send(conn.ws, { t: 'error', message: 'theater already running' });
    return;
  }
  const humans = room.clients
    .map((id) => clients.get(id))
    .filter((c): c is ClientConn => !!c);
  if (!humans.length) return;
  if (humans.some((human) => !human.ready)) {
    send(conn.ws, { t: 'error', message: 'all human operators must be ready' });
    return;
  }
  const { players, humanPlayers } = buildStart(room);
  room.status = 'playing';
  room.startedAt = Date.now();
  room.lastActivity = room.startedAt;
  invalidateRooms();
  room.playerByClient.clear();
  humans.forEach((human, index) => {
    human.lastInputTick = -1;
    resetBudgets(human, Date.now(), MAX_INPUT_BYTES_PER_SECOND, MAX_JSON_BYTES_PER_SECOND);
    resetControlBudget(human);
    human.outputByteBudget = MAX_INPUT_FANOUT_BYTES_PER_SECOND;
    human.outputBudgetAt = Date.now();
    room.playerByClient.set(human.id, index);
  });
  room.checksums.clear();
  room.pending.clear();
  room.coverage.clear();
  const dimensions = mapDimensions(players.length);
  humans.forEach((human, index) => {
    const start: NetworkStart = {
      roomId: room.id,
      roomName: room.name,
      seed: room.seed,
      players,
      localPlayer: index,
      humanPlayers,
      inputDelay: DEFAULT_INPUT_DELAY + Math.floor(humans.length / 8),
      width: dimensions.width,
      height: dimensions.height,
    };
    send(human.ws, { t: 'start', start });
  });
  broadcastRooms();
  console.log(`room ${room.id} (${room.mode}) started with ${humans.length} human(s), ${players.length} players`);
}

/** Lobby actions are rate-limited independently of room traffic. */
function allowLobbyOp(conn: ClientConn, interval = 250): boolean {
  const now = Date.now();
  if (now - conn.lastLobbyAt < interval) return false;
  conn.lastLobbyAt = now;
  return true;
}

function rawByteLength(data: string | ArrayBuffer | Buffer | Buffer[]): number {
  if (typeof data === 'string') return Buffer.byteLength(data);
  if (Array.isArray(data)) return data.reduce((sum, chunk) => sum + chunk.byteLength, 0);
  return data.byteLength;
}

/**
 * Buffers one player's sanitized batch for its target tick. Batches are
 * coalesced per room and flushed as a single frame per tick, so relay load
 * scales with ticks rather than ticks x players.
 */
function handleInput(
  conn: ClientConn,
  room: Room,
  tick: number,
  rawCmds: unknown,
  rawSpan: number,
  checksum: ChecksumReport | undefined,
): boolean {
  const now = Date.now();
  const player = room.playerByClient.get(conn.id);
  if (player === undefined) return false;
  if (!Number.isInteger(tick) || tick < 0 || tick > 10_000_000) return false;
  const elapsedTicks = Math.floor((now - room.startedAt) / (1000 / TICK_RATE));
  if (tick > elapsedTicks + 300) return false;
  const span = Number.isInteger(rawSpan)
    ? Math.max(0, Math.min(MAX_INPUT_SPAN, rawSpan))
    : 0;
  const endTick = tick + span;
  if (endTick <= conn.lastInputTick) return true;
  conn.lastInputTick = endTick;
  if (
    checksum &&
    Number.isInteger(checksum.tick) &&
    checksum.tick >= 0 &&
    checksum.tick <= tick &&
    (room.coverage.get(checksum.tick)?.size ?? 0) >= room.playerByClient.size
  ) {
    handleChecksum(room, player, checksum.tick, checksum.hash);
  }
  const cmds = sanitizeCommands(rawCmds, MAX_LOCKSTEP_COMMANDS_PER_TICK);
  room.lastActivity = now;
  let group = room.pending.get(tick);
  if (!group) {
    group = { seenAt: now, batches: new Map() };
    room.pending.set(tick, group);
  }
  group.batches.set(player, { player, span, cmds });
  if (group.batches.size >= room.playerByClient.size) flushInputTick(room, tick);
  else scheduleInputFlush();
  return true;
}

function closeClient(ws: WebSocket, code: number, reason: string): void {
  try {
    ws.close(code, reason);
  } catch {
    ws.terminate();
    return;
  }
  const timer = setTimeout(() => ws.terminate(), 1_000);
  timer.unref?.();
  ws.once('close', () => clearTimeout(timer));
}

function rejectPlayingClient(conn: ClientConn, reason: string): void {
  closeClient(conn.ws, 1008, reason);
}

function rejectFanoutSenders(
  room: Room,
  senders: ReadonlySet<number>,
  reason: string,
): void {
  for (const [clientId, player] of room.playerByClient) {
    if (!senders.has(player)) continue;
    const conn = clients.get(clientId);
    if (conn) rejectPlayingClient(conn, reason);
  }
}

function outputAvailable(now: number, peer: ClientConn): number {
  return now - peer.outputBudgetAt > 1000
    ? MAX_INPUT_FANOUT_BYTES_PER_SECOND
    : peer.outputByteBudget;
}

function flushInputTick(room: Room, tick: number): void {
  const group = room.pending.get(tick);
  if (!group) return;
  room.pending.delete(tick);
  for (const batch of group.batches.values()) {
    for (let coveredTick = tick; coveredTick <= tick + batch.span; coveredTick++) {
      let spanCovered = room.coverage.get(coveredTick);
      if (!spanCovered) {
        spanCovered = new Set();
        room.coverage.set(coveredTick, spanCovered);
      }
      spanCovered.add(batch.player);
    }
  }
  const cutoff = tick - CHECKSUM_TICK_CAP;
  for (const known of room.coverage.keys()) {
    if (known < cutoff) room.coverage.delete(known);
  }
  const players = [...group.batches.keys()].sort((a, b) => a - b);
  const batches: PlayerBatch[] = [];
  for (const player of players) {
    const batch = group.batches.get(player);
    if (batch) batches.push(batch);
  }
  const recipients = [...room.clients].flatMap((id) => {
    const peer = clients.get(id);
    return peer ? [peer] : [];
  });
  if (!recipients.length) return;
  const now = Date.now();
  const trimmed = trimInputFanout(tick, batches, (offenders) => {
    let available = Infinity;
    for (const peer of recipients) {
      const player = room.playerByClient.get(peer.id);
      if (player !== undefined && offenders.has(player)) continue;
      available = Math.min(available, outputAvailable(now, peer));
    }
    return available;
  });
  if (!trimmed.payload) {
    // No batch can fit the recipient budget. The relay cannot keep every peer
    // in sync, so stop the room instead of blaming an arbitrary subset of
    // senders (the bottleneck may be a slow recipient, not a flooder).
    closeRoom(
      room,
      trimmed.offenders.size
        ? 'input fanout budget exceeded'
        : 'input aggregate exceeds relay frame cap',
    );
    return;
  }
  if (trimmed.offenders.size) {
    rejectFanoutSenders(room, trimmed.offenders, 'input fanout budget exceeded');
  }
  const payload = trimmed.payload;
  const activeRecipients = recipients.filter((peer) => {
    const player = room.playerByClient.get(peer.id);
    return player === undefined || !trimmed.offenders.has(player);
  });
  for (const peer of activeRecipients) {
    if (!chargeOutput(peer, payload.byteLength, now, MAX_INPUT_FANOUT_BYTES_PER_SECOND)) {
      rejectFanoutSenders(
        room,
        new Set(trimmed.batches.map((batch) => batch.player)),
        'input fanout budget exceeded',
      );
      return;
    }
  }
  for (const peer of activeRecipients) {
    sendRaw(peer.ws, payload);
  }
}

function flushPendingInputs(now: number): void {
  for (const room of rooms.values()) {
    if (!room.pending.size) continue;
    let due: number[] | null = null;
    for (const [tick, group] of room.pending) {
      if (now - group.seenAt >= INPUT_FLUSH_HOLD_MS) (due ??= []).push(tick);
    }
    if (!due) continue;
    due.sort((a, b) => a - b);
    for (const tick of due) flushInputTick(room, tick);
  }
}

let flushTimer: NodeJS.Timeout | undefined;
let flushAt = 0;

/**
 * One wakeup per pending flush window instead of a fixed-rate timer, so an
 * idle relay does no periodic work. The earliest held batch decides when the
 * next pass runs; a pass re-arms itself while anything is still pending.
 */
function scheduleInputFlush(): void {
  let earliest = Infinity;
  for (const room of rooms.values()) {
    for (const group of room.pending.values()) {
      if (group.seenAt < earliest) earliest = group.seenAt;
    }
  }
  if (earliest === Infinity) return;
  const target = earliest + INPUT_FLUSH_HOLD_MS;
  if (flushTimer) {
    if (flushAt <= target) return;
    clearTimeout(flushTimer);
  }
  flushAt = target;
  flushTimer = setTimeout(runInputFlush, Math.max(0, target - Date.now()));
  flushTimer.unref?.();
}

function runInputFlush(): void {
  flushTimer = undefined;
  flushAt = 0;
  flushPendingInputs(Date.now());
  scheduleInputFlush();
}

function isConnectedPlayer(room: Room, player: number): boolean {
  for (const index of room.playerByClient.values()) {
    if (index === player) return true;
  }
  return false;
}

function handleChecksum(room: Room, player: number, tick: number, hash: number): void {
  if (!Number.isInteger(tick) || tick < 0 || !Number.isFinite(hash)) return;
  if (!isConnectedPlayer(room, player)) return;
  const expected = room.playerByClient.size;
  if (expected < 2) return;
  let tickMap = room.checksums.get(tick);
  if (!tickMap) {
    tickMap = new Map();
    room.checksums.set(tick, tickMap);
  }
  tickMap.set(player, hash >>> 0);
  // Drop hashes from players that are no longer connected before comparing.
  for (const pid of tickMap.keys()) {
    if (!isConnectedPlayer(room, pid)) tickMap.delete(pid);
  }
  if (tickMap.size < expected) {
    // Bounded insertion-ordered prune; no spread over map keys.
    while (room.checksums.size > CHECKSUM_TICK_CAP) {
      const oldest = room.checksums.keys().next().value;
      if (oldest === undefined) break;
      room.checksums.delete(oldest);
    }
    return;
  }
  let first: number | null = null;
  let mismatch = false;
  const hashes: Record<number, number> = {};
  for (const [pid, value] of tickMap) {
    hashes[pid] = value;
    if (first === null) first = value;
    else if (first !== value) mismatch = true;
  }
  if (mismatch) {
    const payload = JSON.stringify({ t: 'desync', tick } satisfies ServerMsg);
    for (const id of room.clients) {
      const peer = clients.get(id);
      if (peer) sendRaw(peer.ws, payload, undefined, peer);
    }
    console.warn(`desync detected in room ${room.id} at tick ${tick}`, hashes);
  } else if (process.env['DEBUG_NET']) {
    console.log(`room ${room.id} checksum matched tick ${tick}: ${first}`);
  }
  room.checksums.delete(tick);
}

function handleMessage(conn: ClientConn, message: ClientMsg): void {
  switch (message.t) {
    case 'hello': {
      if (conn.name) {
        send(conn.ws, { t: 'error', message: 'already registered' });
        return;
      }
      if (typeof message.version !== 'number' || message.version !== PROTOCOL_VERSION) {
        const version =
          typeof message.version === 'number' ? message.version : 'invalid';
        send(conn.ws, {
          t: 'error',
          message: `protocol mismatch: server ${PROTOCOL_VERSION}, client ${version}`,
        });
        closeClient(conn.ws, 1008, 'protocol mismatch');
        return;
      }
      conn.name = cleanName(message.name);
      if (conn.helloTimeout) {
        clearTimeout(conn.helloTimeout);
        conn.helloTimeout = null;
      }
      send(conn.ws, {
        t: 'welcome',
        clientId: conn.id,
        rooms: roomSummaries(),
      });
      return;
    }
    case 'list':
      if (!conn.name || !allowLobbyOp(conn)) return;
      sendRaw(conn.ws, roomsPayload(), undefined, conn);
      return;
    case 'create': {
      if (!conn.name) return;
      const now = Date.now();
      if (now - conn.lastRoomOpAt < ROOM_OP_COOLDOWN_MS) {
        send(conn.ws, { t: 'error', message: 'slow down' });
        return;
      }
      conn.lastRoomOpAt = now;
      // Leaving frees the current room only when this client was its last member.
      const current = conn.roomId ? rooms.get(conn.roomId) : undefined;
      const freesRoom = !!current && current.clients.length <= 1;
      if (rooms.size - (freesRoom ? 1 : 0) >= MAX_ROOMS) {
        send(conn.ws, { t: 'error', message: 'relay at capacity' });
        return;
      }
      if (conn.roomId) leaveRoom(conn);
      const mode = isMode(message.mode) ? message.mode : '1v1';
      const difficulty = isDifficulty(message.difficulty) ? message.difficulty : 'normal';
      const room = createRoom(conn, message.name, mode, difficulty, message.seed);
      resetControlBudget(conn);
      broadcastRoom(room);
      broadcastRooms();
      console.log(`room ${room.id} created by ${conn.name} (${mode}, ${difficulty})`);
      return;
    }
    case 'join': {
      if (!conn.name) return;
      const now = Date.now();
      if (now - conn.lastRoomOpAt < ROOM_OP_COOLDOWN_MS) {
        send(conn.ws, { t: 'error', message: 'slow down' });
        return;
      }
      conn.lastRoomOpAt = now;
      const target = rooms.get(message.roomId);
      if (!target) {
        send(conn.ws, { t: 'error', message: 'theater not found' });
        return;
      }
      if (target.status !== 'lobby') {
        send(conn.ws, { t: 'error', message: 'theater already started' });
        return;
      }
      if (conn.roomId === target.id) {
        // Re-joining the room you are already in must not leave/destroy it.
        resetControlBudget(conn);
        broadcastRoom(target);
        return;
      }
      const occupancy = target.clients.length - (target.clients.includes(conn.id) ? 1 : 0);
      if (occupancy >= MATCH_MODES[target.mode].maxHumans) {
        send(conn.ws, { t: 'error', message: 'theater is full' });
        return;
      }
      if (conn.roomId) leaveRoom(conn);
      const room = rooms.get(target.id);
      if (!room) {
        send(conn.ws, { t: 'error', message: 'theater not found' });
        return;
      }
      room.clients.push(conn.id);
      room.lastActivity = now;
      resetControlBudget(conn);
      conn.roomId = room.id;
      conn.ready = true;
      invalidateRooms();
      broadcastRoom(room);
      broadcastRooms();
      return;
    }
    case 'leave':
      if (conn.roomId) {
        leaveRoom(conn);
      } else {
        send(conn.ws, { t: 'left' });
      }
      return;
    case 'ready': {
      if (!conn.roomId) return;
      const ready = message.ready === true;
      if (conn.ready === ready || !allowLobbyOp(conn)) return;
      conn.ready = ready;
      const room = rooms.get(conn.roomId);
      if (room && room.status === 'lobby') {
        room.lastActivity = Date.now();
        broadcastRoom(room);
      }
      return;
    }
    case 'start': {
      if (!conn.roomId) return;
      const room = rooms.get(conn.roomId);
      if (room) startRoom(conn, room);
      return;
    }
    case 'chat': {
      if (!conn.roomId || !conn.name) return;
      const room = rooms.get(conn.roomId);
      if (!room) return;
      const now = Date.now();
      if (now - conn.lastChatAt < 250) return;
      const text =
        typeof message.text === 'string'
          ? message.text.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, MAX_CHAT_LENGTH)
          : '';
      if (!text) return;
      conn.lastChatAt = now;
      room.lastActivity = now;
      const payload = JSON.stringify({
        t: 'chat',
        name: conn.name,
        text,
      } satisfies ServerMsg);
      for (const id of room.clients) {
        const peer = clients.get(id);
        if (peer) sendRaw(peer.ws, payload, undefined, peer);
      }
      return;
    }
    default:
      return;
  }
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.json': 'application/json',
  '.map': 'application/json',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml',
  '.wasm': 'application/wasm',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

interface StaticCacheEntry {
  mtimeMs: number;
  ctimeMs: number;
  raw: Buffer;
  /** null means the sidecar was checked and does not exist. */
  brotli?: Buffer | null;
  gzip?: Buffer | null;
  /** Identity of the sidecar stat used for the cached value. */
  brotliStamp?: string;
  gzipStamp?: string;
}

const staticCache = new Map<string, StaticCacheEntry>();
let canonicalStaticRoot: string | null = null;

function isAssetUrl(urlPath: string): boolean {
  return urlPath === '/assets' || urlPath.startsWith('/assets/');
}

function canonicalStaticFile(filePath: string): string | null {
  try {
    const root = realpathSync(STATIC_DIR);
    if (root !== canonicalStaticRoot) {
      canonicalStaticRoot = root;
      staticCache.clear();
    }
    const canonical = realpathSync(filePath);
    return canonical === root || canonical.startsWith(root + sep) ? canonical : null;
  } catch {
    return null;
  }
}

function statSafe(path: string): Stats | undefined {
  try {
    return statSync(path, { throwIfNoEntry: false });
  } catch {
    return undefined;
  }
}

function readOptional(path: string): Buffer | undefined {
  try {
    return readFileSync(path);
  } catch {
    return undefined;
  }
}

function loadSidecar(
  filePath: string,
  extension: 'br' | 'gz',
  entry: StaticCacheEntry,
): Buffer | null {
  const sidecarPath = canonicalStaticFile(`${filePath}.${extension}`);
  if (!sidecarPath) return null;
  const stat = statSafe(sidecarPath);
  if (
    !stat ||
    !stat.isFile() ||
    stat.mtimeMs < entry.mtimeMs ||
    stat.ctimeMs < entry.ctimeMs
  ) {
    return null;
  }
  return readOptional(sidecarPath) ?? null;
}

/** Changes whenever the sidecar is created, replaced, or removed. */
function sidecarStamp(filePath: string, extension: 'br' | 'gz'): string {
  const stat = statSafe(`${filePath}.${extension}`);
  return stat ? `${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}` : '';
}

function serveStatic(req: IncomingMessage, res: ServerResponse): void {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    req.resume();
    res.writeHead(405, { allow: 'GET, HEAD' });
    res.end();
    return;
  }
  if (req.url === '/health') {
    const body = JSON.stringify({ ok: true, rooms: rooms.size, clients: clients.size });
    res.writeHead(200, {
      'content-type': 'application/json',
      'content-length': Buffer.byteLength(body),
    });
    res.end(req.method === 'HEAD' ? undefined : body);
    return;
  }
  if (!distAvailable) {
    // The dev relay may have started before `npm run build`.
    distAvailable = existsSync(join(STATIC_DIR, 'index.html'));
  }
  if (!distAvailable) {
    const body = JSON.stringify({
      ok: true,
      message: 'relay online; run `npm run dev` for the client or `npm run build` to serve dist',
      protocol: PROTOCOL_VERSION,
      rooms: rooms.size,
    });
    res.writeHead(200, {
      'content-type': 'application/json',
      'content-length': Buffer.byteLength(body),
    });
    res.end(req.method === 'HEAD' ? undefined : body);
    return;
  }
  let urlPath: string;
  try {
    urlPath = decodeURIComponent((req.url ?? '/').split('?')[0] ?? '/');
  } catch {
    res.writeHead(400);
    res.end('bad request');
    return;
  }
  if (urlPath.includes('\0') || urlPath.includes('\\')) {
    res.writeHead(400);
    res.end('bad request');
    return;
  }
  let filePath =
    urlPath === '/' ? join(STATIC_DIR, 'index.html') : normalize(join(STATIC_DIR, urlPath));
  if (filePath !== STATIC_DIR && !filePath.startsWith(STATIC_DIR + sep)) {
    res.writeHead(403);
    res.end('forbidden');
    return;
  }
  const requestedAsset = isAssetUrl(urlPath);
  let canonical = canonicalStaticFile(filePath);
  if (!canonical) {
    if (statSafe(filePath)) {
      res.writeHead(403);
      res.end('forbidden');
      return;
    }
    if (requestedAsset) {
      res.writeHead(404);
      res.end('not found');
      return;
    }
    filePath = join(STATIC_DIR, 'index.html');
    canonical = canonicalStaticFile(filePath);
    if (!canonical) {
      res.writeHead(404);
      res.end('not found');
      return;
    }
  }
  filePath = canonical;
  let entry = staticCache.get(filePath);
  const initialStat = statSafe(filePath);
  const rawChanged =
    !entry ||
    !initialStat ||
    entry.mtimeMs !== Number(initialStat.mtimeMs) ||
    entry.ctimeMs !== Number(initialStat.ctimeMs) ||
    entry.raw.length !== Number(initialStat.size);
  if (!requestedAsset || rawChanged) {
    let stat = initialStat;
    if (requestedAsset) {
      if (!stat || stat.isDirectory()) {
        res.writeHead(404);
        res.end('not found');
        return;
      }
    } else if (urlPath === '/' || !stat || stat.isDirectory()) {
      const index = canonicalStaticFile(join(STATIC_DIR, 'index.html'));
      if (!index) {
        res.writeHead(403);
        res.end('forbidden');
        return;
      }
      filePath = index;
      stat = statSafe(filePath);
      // The fallback resolves to a different file; look up its cache entry
      // instead of re-reading the shell for every distinct deep link.
      entry = staticCache.get(filePath);
    }
    if (!stat) {
      res.writeHead(404);
      res.end('not found');
      return;
    }
    const mtimeMs = Number(stat.mtimeMs);
    const ctimeMs = Number(stat.ctimeMs);
    const size = Number(stat.size);
    if (
      !entry ||
      entry.mtimeMs !== mtimeMs ||
      entry.ctimeMs !== ctimeMs ||
      entry.raw.length !== size
    ) {
      let raw: Buffer;
      try {
        raw = readFileSync(filePath);
      } catch {
        res.writeHead(404);
        res.end('not found');
        return;
      }
      entry = { mtimeMs, ctimeMs, raw };
      staticCache.set(filePath, entry);
    }
  }
  if (!entry) {
    res.writeHead(404);
    res.end('not found');
    return;
  }
  const cached: StaticCacheEntry = entry;
  const canonicalRoot = canonicalStaticRoot ?? STATIC_DIR;
  const canonicalAssets = join(canonicalRoot, 'assets');
  const hashedAsset =
    filePath === canonicalAssets || filePath.startsWith(canonicalAssets + sep);
  // The SPA fallback can serve index.html for arbitrary URLs; derive the
  // policy from the resolved file so a deep link never caches stale HTML.
  const isDocument =
    filePath === join(canonicalRoot, 'index.html') ||
    filePath === join(STATIC_DIR, 'index.html');
  const cacheControl = hashedAsset
    ? 'public, max-age=31536000, immutable'
    : isDocument
      ? 'no-cache'
      : 'public, max-age=300';

  const brotliStamp = sidecarStamp(filePath, 'br');
  if (cached.brotli === undefined || cached.brotliStamp !== brotliStamp) {
    cached.brotli = loadSidecar(filePath, 'br', cached);
    cached.brotliStamp = brotliStamp;
  }
  const gzipStamp = sidecarStamp(filePath, 'gz');
  if (cached.gzip === undefined || cached.gzipStamp !== gzipStamp) {
    cached.gzip = loadSidecar(filePath, 'gz', cached);
    cached.gzipStamp = gzipStamp;
  }
  const accept = String(req.headers['accept-encoding'] ?? '');
  const selected = selectEncoding(accept, {
    br: !!cached.brotli,
    gzip: !!cached.gzip,
    identity: true,
  });
  if (!selected) {
    res.writeHead(406, { vary: 'accept-encoding' });
    res.end('no acceptable content encoding');
    return;
  }
  let body = cached.raw;
  let encoding = '';
  if (selected === 'br' && cached.brotli) {
    body = cached.brotli;
    encoding = 'br';
  } else if (selected === 'gzip' && cached.gzip) {
    body = cached.gzip;
    encoding = 'gzip';
  }
  // A strong ETag must identify the selected representation, not just the raw
  // file: identity, Brotli and gzip are different bodies.
  const representationStamp =
    encoding === 'br'
      ? cached.brotliStamp
      : encoding === 'gzip'
        ? cached.gzipStamp
        : '';
  const etag = `"${Math.trunc(cached.mtimeMs).toString(36)}-${Math.trunc(cached.ctimeMs).toString(36)}-${body.length.toString(36)}-${encoding || 'id'}${representationStamp ? `-${representationStamp}` : ''}"`;
  if (matchesEtag(req.headers['if-none-match'], etag)) {
    res.writeHead(304, {
      etag,
      'cache-control': cacheControl,
      vary: 'accept-encoding',
    });
    res.end();
    return;
  }

  const headers: Record<string, string | number> = {
    'content-type': MIME[extname(filePath)] ?? 'application/octet-stream',
    'content-length': body.length,
    'cache-control': cacheControl,
    etag,
    vary: 'accept-encoding',
  };
  if (encoding) headers['content-encoding'] = encoding;
  res.writeHead(200, headers);
  res.end(req.method === 'HEAD' ? undefined : body);
}

const httpServer = createServer(serveStatic);
let rawConnections = 0;
const rawConnectionsByIp = new Map<string, number>();
httpServer.maxConnections = MAX_RAW_CONNECTIONS;
httpServer.headersTimeout = HTTP_HEADERS_TIMEOUT_MS;
httpServer.requestTimeout = 15_000;
(
  httpServer as unknown as { connectionsCheckingInterval: number }
).connectionsCheckingInterval = Math.min(1_000, HTTP_HEADERS_TIMEOUT_MS);
httpServer.keepAliveTimeout = 5_000;
httpServer.timeout = HTTP_IDLE_TIMEOUT_MS;
httpServer.on('connection', (socket) => {
  const ip = rateLimitAddress(socket.remoteAddress ?? 'unknown');
  const current = rawConnectionsByIp.get(ip) ?? 0;
  if (
    rawConnections >= MAX_RAW_CONNECTIONS ||
    (!TRUST_PROXY && current >= MAX_RAW_CONNECTIONS_PER_IP)
  ) {
    socket.destroy();
    return;
  }
  rawConnections++;
  rawConnectionsByIp.set(ip, current + 1);
  socket.once('close', () => {
    rawConnections = Math.max(0, rawConnections - 1);
    const remaining = (rawConnectionsByIp.get(ip) ?? 1) - 1;
    if (remaining > 0) rawConnectionsByIp.set(ip, remaining);
    else rawConnectionsByIp.delete(ip);
  });
});
const wss = new WebSocketServer({
  server: httpServer,
  path: '/ws',
  maxPayload: MAX_INPUT_FRAME_BYTES,
  verifyClient: (info, done) => {
    if (!sameOrigin(info.req)) {
      done(false, 403, 'Forbidden');
      return;
    }
    done(true);
  },
});
httpServer.on('error', (error) => {
  console.error('relay HTTP server failed', error);
  process.exit(1);
});
wss.on('error', (error) => {
  console.error('relay WebSocket server failed', error);
});

wss.on('connection', (ws, request) => {
  // A rejected socket must never emit an unhandled 'error' (which would exit
  // the relay), and it should not linger in CLOSING for the close timeout.
  ws.on('error', () => {});
  const ip = clientAddress(request);
  const ipConnections = connectionsByIp.get(ip) ?? 0;
  if (clients.size >= MAX_CLIENTS || ipConnections >= MAX_CLIENTS_PER_IP) {
    ws.terminate();
    return;
  }
  connectionsByIp.set(ip, ipConnections + 1);
  const conn: ClientConn = {
    id: makeId(8).toLowerCase(),
    name: '',
    ws,
    roomId: null,
    ready: false,
    lastInputTick: -1,
    lastSeenAt: Date.now(),
    inputBudget: 60,
    inputByteBudget: MAX_INPUT_BYTES_PER_SECOND,
    jsonBudget: 60,
    jsonByteBudget: MAX_JSON_BYTES_PER_SECOND,
    inputBudgetAt: Date.now(),
    jsonBudgetAt: Date.now(),
    outputByteBudget: MAX_INPUT_FANOUT_BYTES_PER_SECOND,
    outputBudgetAt: Date.now(),
    control: {
      outputByteBudget: MAX_CONTROL_BYTES_PER_SECOND,
      outputBudgetAt: Date.now(),
    },
    lastChatAt: 0,
    lastRoomOpAt: 0,
    lastLobbyAt: 0,
    alive: true,
    helloTimeout: null,
  };
  clients.set(conn.id, conn);
  // An unregistered socket auto-pongs forever otherwise, holding a descriptor
  // and a ClientConn without ever joining the lobby.
  conn.helloTimeout = setTimeout(() => {
    if (!conn.name) ws.terminate();
  }, 10_000);
  conn.helloTimeout.unref?.();
  ws.on('pong', () => {
    conn.alive = true;
  });
  ws.on('message', (data, isBinary) => {
    conn.lastSeenAt = Date.now();
    if (isBinary) {
      const bytes = Array.isArray(data)
        ? new Uint8Array(Buffer.concat(data))
        : data instanceof ArrayBuffer
          ? new Uint8Array(data)
          : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
      // Charge even for lobby/pre-room sockets so malformed or discarded
      // frames cannot bypass the per-connection budget.
      if (!chargeInput(conn, bytes.byteLength, Date.now(), MAX_INPUT_BYTES_PER_SECOND)) {
        rejectPlayingClient(conn, 'input rate exceeded');
        return;
      }
      if (!conn.name || !conn.roomId) return;
      const room = rooms.get(conn.roomId);
      if (!room || room.status !== 'playing') return;
      try {
        // Decode only as many commands as the lockstep can consume; a 512 KiB
        // frame then cannot expand into megabytes of per-command arrays.
        const frame = decodeClientInput(bytes, MAX_LOCKSTEP_COMMANDS_PER_TICK);
        if (!frame) {
          rejectPlayingClient(conn, 'malformed input frame');
          return;
        }
        if (!handleInput(conn, room, frame.tick, frame.cmds, frame.span, frame.checksum)) {
          rejectPlayingClient(conn, 'invalid input frame');
        }
      } catch (error) {
        console.error('input frame handler failed', error);
        rejectPlayingClient(conn, 'invalid input frame');
      }
      return;
    }
    const textBytes = rawByteLength(data);
    if (textBytes > MAX_JSON_FRAME_BYTES) {
      closeClient(ws, 1009, 'control frame too large');
      return;
    }
    if (!chargeJson(conn, textBytes, Date.now(), MAX_JSON_BYTES_PER_SECOND)) {
      closeClient(ws, 1008, 'message rate exceeded');
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(typeof data === 'string' ? data : data.toString());
    } catch {
      send(ws, { t: 'error', message: 'malformed relay frame' });
      return;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
    const msg = parsed as ClientMsg;
    if (typeof msg.t !== 'string') return;
    if (!conn.name && msg.t !== 'hello') {
      send(ws, { t: 'error', message: 'send hello before any room action' });
      return;
    }
    try {
      handleMessage(conn, msg);
    } catch (error) {
      console.error('message handler failed', error);
      send(ws, { t: 'error', message: 'relay rejected the command batch' });
    }
  });
  ws.on('close', () => {
    if (conn.helloTimeout) {
      clearTimeout(conn.helloTimeout);
      conn.helloTimeout = null;
    }
    clients.delete(conn.id);
    const remainingIpConnections = (connectionsByIp.get(ip) ?? 1) - 1;
    if (remainingIpConnections > 0) connectionsByIp.set(ip, remainingIpConnections);
    else connectionsByIp.delete(ip);
    leaveRoom(conn);
  });
});

const heartbeat = setInterval(() => {
  const now = Date.now();
  for (const conn of clients.values()) {
    if (now - conn.lastSeenAt > CLIENT_IDLE_MS) {
      conn.ws.terminate();
      continue;
    }
    if (conn.ws.readyState !== WebSocket.OPEN) {
      conn.ws.terminate();
      continue;
    }
    if (!conn.alive) {
      conn.ws.terminate();
      continue;
    }
    conn.alive = false;
    conn.ws.ping();
  }
}, 30_000);

const roomSweep = setInterval(() => {
  const now = Date.now();
  for (const room of [...rooms.values()]) {
    const ttl = room.status === 'playing' ? PLAYING_IDLE_MS : LOBBY_IDLE_MS;
    if (now - room.lastActivity < ttl) continue;
    closeRoom(room, 'theater closed after inactivity');
  }
}, ROOM_SWEEP_INTERVAL_MS);

httpServer.listen(PORT, HOST, () => {
  const address = httpServer.address();
  const port = address && typeof address === 'object' ? address.port : PORT;
  console.log(`VECTOR HEX relay listening on http://${HOST}:${port}  (websocket: /ws)`);
});

function shutdown(): void {
  clearInterval(heartbeat);
  clearInterval(roomSweep);
  clearTimeout(flushTimer);
  clearTimeout(roomsBroadcastTimer);
  for (const conn of clients.values()) {
    clearTimeout(conn.helloTimeout ?? undefined);
    try {
      conn.ws.close();
    } catch {
      // ignore
    }
  }
  wss.close();
  const forceExit = setTimeout(() => {
    for (const ws of wss.clients) ws.terminate();
    process.exit(0);
  }, 2000);
  forceExit.unref();
  httpServer.closeAllConnections?.();
  httpServer.close(() => process.exit(0));
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
