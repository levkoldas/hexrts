/**
 * Binary input-frame codec. Lobby traffic stays JSON; only the high-frequency
 * lockstep path is binary. The codec is deliberately strict and bounded: the
 * relay decodes, sanitizes and re-encodes once per tick, and every list has a
 * hard cap matching the command sanitizer.
 */
import type { Command } from '../sim/types';
import {
  MAX_COMMANDS_PER_TICK,
  MAX_INPUT_FRAME_BYTES,
  MAX_INPUT_SPAN,
  MAX_BUILDING_LIST,
  MAX_CARGO_LIST,
  MAX_ENTITY_LIST,
  MAX_TRANSPORT_LIST,
  PROTOCOL_VERSION,
  type ChecksumReport,
  type PlayerBatch,
} from './protocol';

const MAGIC = 0x56; // 'V'
const KIND_CLIENT_INPUT = 1;
const KIND_SERVER_INPUTS = 2;
const MAX_DEF_ID = 48;
const MAX_BATCHES = 24;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

class Writer {
  private buffer = new Uint8Array(256);
  private view = new DataView(this.buffer.buffer);
  private position = 0;

  private ensure(bytes: number): void {
    if (this.position + bytes <= this.buffer.length) return;
    let length = this.buffer.length;
    while (length < this.position + bytes) length *= 2;
    const next = new Uint8Array(length);
    next.set(this.buffer);
    this.buffer = next;
    this.view = new DataView(next.buffer);
  }

  u8(value: number): void {
    this.ensure(1);
    this.view.setUint8(this.position, value);
    this.position++;
  }

  u16(value: number): void {
    this.ensure(2);
    this.view.setUint16(this.position, value, true);
    this.position += 2;
  }

  u32(value: number): void {
    this.ensure(4);
    this.view.setUint32(this.position, value >>> 0, true);
    this.position += 4;
  }

  string(value: string): void {
    const bytes = encoder.encode(value);
    if (bytes.length > MAX_DEF_ID) throw new Error('definition id too long');
    this.u8(bytes.length);
    this.ensure(bytes.length);
    this.buffer.set(bytes, this.position);
    this.position += bytes.length;
  }

  finish(): Uint8Array {
    return this.buffer.slice(0, this.position);
  }
}

class Reader {
  private readonly view: DataView;
  private position = 0;

  constructor(private readonly bytes: Uint8Array) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  private need(bytes: number): void {
    if (this.position + bytes > this.bytes.length) throw new Error('truncated frame');
  }

  u8(): number {
    this.need(1);
    const value = this.view.getUint8(this.position);
    this.position++;
    return value;
  }

  u16(): number {
    this.need(2);
    const value = this.view.getUint16(this.position, true);
    this.position += 2;
    return value;
  }

  u32(): number {
    this.need(4);
    const value = this.view.getUint32(this.position, true);
    this.position += 4;
    return value;
  }

  string(): string {
    const length = this.u8();
    if (length > MAX_DEF_ID) throw new Error('definition id too long');
    this.need(length);
    const value = decoder.decode(this.bytes.subarray(this.position, this.position + length));
    this.position += length;
    return value;
  }

  list(max: number): number[] {
    const count = this.u16();
    if (count > max) throw new Error('list too long');
    this.need(count * 4);
    const out = new Array<number>(count);
    for (let i = 0; i < count; i++) out[i] = this.u32();
    return out;
  }

  skipList(max: number): void {
    const count = this.u16();
    if (count > max) throw new Error('list too long');
    this.need(count * 4);
    this.position += count * 4;
  }

  skipString(): void {
    const length = this.u8();
    if (length > MAX_DEF_ID) throw new Error('definition id too long');
    this.need(length);
    this.position += length;
  }

  remaining(): number {
    return this.bytes.length - this.position;
  }
}

const OP_MOVE = 0;
const OP_PATROL = 1;
const OP_ATTACK = 2;
const OP_STOP = 3;
const OP_BUILD = 4;
const OP_ASSIST = 5;
const OP_REPAIR = 6;
const OP_LOAD = 7;
const OP_UNLOAD = 8;
const OP_SELF_DESTRUCT = 9;
const OP_TOGGLE_WORK = 10;
const OP_PRODUCE = 11;
const OP_CANCEL_PRODUCTION = 12;
const OP_CLEAR_PRODUCTION = 13;
const OP_SET_REPEAT = 14;
const OP_RALLY = 15;

const FLAG_QUEUE = 1;
const FLAG_ATTACK_MOVE = 2;
const FLAG_IGNORE_UNITS = 4;
const FLAG_ENABLED = 8;

function writeList(writer: Writer, list: readonly number[], max: number): void {
  if (list.length > max) throw new RangeError('command list too long');
  writer.u16(list.length);
  for (const value of list) writer.u32(value);
}

function writeCommand(writer: Writer, cmd: Command): void {
  switch (cmd.t) {
    case 'move':
      writer.u8(OP_MOVE);
      writer.u8(
        (cmd.queue ? FLAG_QUEUE : 0) | (cmd.attackMove ? FLAG_ATTACK_MOVE : 0),
      );
      writeList(writer, cmd.units, MAX_ENTITY_LIST);
      writer.u32(cmd.cell);
      return;
    case 'patrol':
      writer.u8(OP_PATROL);
      writer.u8(cmd.queue ? FLAG_QUEUE : 0);
      writeList(writer, cmd.units, MAX_ENTITY_LIST);
      writer.u32(cmd.cell);
      return;
    case 'attack':
      writer.u8(OP_ATTACK);
      writer.u8(cmd.queue ? FLAG_QUEUE : 0);
      writeList(writer, cmd.units, MAX_ENTITY_LIST);
      writer.u32(cmd.target);
      return;
    case 'stop':
      writer.u8(OP_STOP);
      writeList(writer, cmd.units, MAX_ENTITY_LIST);
      return;
    case 'build':
      writer.u8(OP_BUILD);
      writer.u8(
        (cmd.queue ? FLAG_QUEUE : 0) | (cmd.ignoreUnits ? FLAG_IGNORE_UNITS : 0),
      );
      writeList(writer, cmd.builders, MAX_ENTITY_LIST);
      writer.string(cmd.defId);
      writer.u32(cmd.cell);
      return;
    case 'assist':
      writer.u8(OP_ASSIST);
      writer.u8(cmd.queue ? FLAG_QUEUE : 0);
      writeList(writer, cmd.builders, MAX_ENTITY_LIST);
      writer.u32(cmd.target);
      return;
    case 'repair':
      writer.u8(OP_REPAIR);
      writer.u8(cmd.queue ? FLAG_QUEUE : 0);
      writeList(writer, cmd.builders, MAX_ENTITY_LIST);
      writer.u32(cmd.target);
      return;
    case 'load':
      writer.u8(OP_LOAD);
      writer.u8(cmd.queue ? FLAG_QUEUE : 0);
      writeList(writer, cmd.transports, MAX_TRANSPORT_LIST);
      writeList(writer, cmd.units, MAX_CARGO_LIST);
      return;
    case 'unload':
      writer.u8(OP_UNLOAD);
      writer.u8(cmd.queue ? FLAG_QUEUE : 0);
      writeList(writer, cmd.transports, MAX_TRANSPORT_LIST);
      writer.u32(cmd.cell);
      return;
    case 'selfDestruct':
      writer.u8(OP_SELF_DESTRUCT);
      writeList(writer, cmd.buildings, MAX_BUILDING_LIST);
      return;
    case 'toggleWork': {
      writer.u8(OP_TOGGLE_WORK);
      const hasUnits = !!cmd.units?.length;
      const hasBuildings = !!cmd.buildings?.length;
      writer.u8((hasUnits ? 1 : 0) | (hasBuildings ? 2 : 0));
      if (hasUnits) writeList(writer, cmd.units!, MAX_ENTITY_LIST);
      if (hasBuildings) writeList(writer, cmd.buildings!, MAX_BUILDING_LIST);
      return;
    }
    case 'produce':
      writer.u8(OP_PRODUCE);
      writeList(writer, cmd.buildings, MAX_BUILDING_LIST);
      writer.string(cmd.defId);
      writer.u8(cmd.count ?? 1);
      return;
    case 'cancelProduction':
      writer.u8(OP_CANCEL_PRODUCTION);
      writer.u32(cmd.building);
      writer.u32(cmd.index);
      return;
    case 'clearProduction':
      writer.u8(OP_CLEAR_PRODUCTION);
      writeList(writer, cmd.buildings, MAX_BUILDING_LIST);
      return;
    case 'setRepeat':
      writer.u8(OP_SET_REPEAT);
      writer.u8(cmd.enabled ? FLAG_ENABLED : 0);
      writeList(writer, cmd.buildings, MAX_BUILDING_LIST);
      return;
    case 'rally':
      writer.u8(OP_RALLY);
      writeList(writer, cmd.buildings, MAX_BUILDING_LIST);
      writer.u32(cmd.cell);
      return;
    default:
      throw new Error(`unsupported command: ${(cmd as Command).t}`);
  }
}

function readCommand(reader: Reader): Command {
  const op = reader.u8();
  switch (op) {
    case OP_MOVE: {
      const flags = reader.u8();
      return {
        t: 'move',
        units: reader.list(MAX_ENTITY_LIST),
        cell: reader.u32(),
        ...(flags & FLAG_ATTACK_MOVE ? { attackMove: true } : {}),
        ...(flags & FLAG_QUEUE ? { queue: true } : {}),
      };
    }
    case OP_PATROL: {
      const flags = reader.u8();
      return {
        t: 'patrol',
        units: reader.list(MAX_ENTITY_LIST),
        cell: reader.u32(),
        ...(flags & FLAG_QUEUE ? { queue: true } : {}),
      };
    }
    case OP_ATTACK: {
      const flags = reader.u8();
      return {
        t: 'attack',
        units: reader.list(MAX_ENTITY_LIST),
        target: reader.u32(),
        ...(flags & FLAG_QUEUE ? { queue: true } : {}),
      };
    }
    case OP_STOP:
      return { t: 'stop', units: reader.list(MAX_ENTITY_LIST) };
    case OP_BUILD: {
      const flags = reader.u8();
      return {
        t: 'build',
        builders: reader.list(MAX_ENTITY_LIST),
        defId: reader.string(),
        cell: reader.u32(),
        ...(flags & FLAG_QUEUE ? { queue: true } : {}),
        ...(flags & FLAG_IGNORE_UNITS ? { ignoreUnits: true } : {}),
      };
    }
    case OP_ASSIST: {
      const flags = reader.u8();
      return {
        t: 'assist',
        builders: reader.list(MAX_ENTITY_LIST),
        target: reader.u32(),
        ...(flags & FLAG_QUEUE ? { queue: true } : {}),
      };
    }
    case OP_REPAIR: {
      const flags = reader.u8();
      return {
        t: 'repair',
        builders: reader.list(MAX_ENTITY_LIST),
        target: reader.u32(),
        ...(flags & FLAG_QUEUE ? { queue: true } : {}),
      };
    }
    case OP_LOAD: {
      const flags = reader.u8();
      return {
        t: 'load',
        transports: reader.list(MAX_TRANSPORT_LIST),
        units: reader.list(MAX_CARGO_LIST),
        ...(flags & FLAG_QUEUE ? { queue: true } : {}),
      };
    }
    case OP_UNLOAD: {
      const flags = reader.u8();
      return {
        t: 'unload',
        transports: reader.list(MAX_TRANSPORT_LIST),
        cell: reader.u32(),
        ...(flags & FLAG_QUEUE ? { queue: true } : {}),
      };
    }
    case OP_SELF_DESTRUCT:
      return { t: 'selfDestruct', buildings: reader.list(MAX_BUILDING_LIST) };
    case OP_TOGGLE_WORK: {
      const flags = reader.u8();
      if ((flags & 3) === 0) throw new Error('empty toggleWork');
      return {
        t: 'toggleWork',
        ...(flags & 1 ? { units: reader.list(MAX_ENTITY_LIST) } : {}),
        ...(flags & 2 ? { buildings: reader.list(MAX_BUILDING_LIST) } : {}),
      };
    }
    case OP_PRODUCE: {
      const buildings = reader.list(MAX_BUILDING_LIST);
      const defId = reader.string();
      const count = reader.u8();
      return {
        t: 'produce',
        buildings,
        defId,
        ...(count !== 1 ? { count } : {}),
      };
    }
    case OP_CANCEL_PRODUCTION:
      return {
        t: 'cancelProduction',
        building: reader.u32(),
        index: reader.u32(),
      };
    case OP_CLEAR_PRODUCTION:
      return { t: 'clearProduction', buildings: reader.list(MAX_BUILDING_LIST) };
    case OP_SET_REPEAT: {
      const flags = reader.u8();
      return {
        t: 'setRepeat',
        buildings: reader.list(MAX_BUILDING_LIST),
        enabled: (flags & FLAG_ENABLED) !== 0,
      };
    }
    case OP_RALLY:
      return {
        t: 'rally',
        buildings: reader.list(MAX_BUILDING_LIST),
        cell: reader.u32(),
      };
    default:
      throw new Error('unknown command opcode');
  }
}

/**
 * Validate and discard one command without allocating its lists. Decoders use
 * this once a frame has already produced every command the caller can consume,
 * so an oversized-but-legal frame still validates fully without expanding into
 * per-command arrays.
 */
function skipCommand(reader: Reader): void {
  const op = reader.u8();
  switch (op) {
    case OP_MOVE:
    case OP_PATROL:
    case OP_ATTACK:
    case OP_ASSIST:
    case OP_REPAIR:
      reader.u8();
      reader.skipList(MAX_ENTITY_LIST);
      reader.u32();
      return;
    case OP_STOP:
      reader.skipList(MAX_ENTITY_LIST);
      return;
    case OP_BUILD:
      reader.u8();
      reader.skipList(MAX_ENTITY_LIST);
      reader.skipString();
      reader.u32();
      return;
    case OP_LOAD:
      reader.u8();
      reader.skipList(MAX_TRANSPORT_LIST);
      reader.skipList(MAX_CARGO_LIST);
      return;
    case OP_UNLOAD:
      reader.u8();
      reader.skipList(MAX_TRANSPORT_LIST);
      reader.u32();
      return;
    case OP_SELF_DESTRUCT:
      reader.skipList(MAX_BUILDING_LIST);
      return;
    case OP_TOGGLE_WORK: {
      const flags = reader.u8();
      if ((flags & 3) === 0) throw new Error('empty toggleWork');
      if (flags & 1) reader.skipList(MAX_ENTITY_LIST);
      if (flags & 2) reader.skipList(MAX_BUILDING_LIST);
      return;
    }
    case OP_PRODUCE:
      reader.skipList(MAX_BUILDING_LIST);
      reader.skipString();
      reader.u8();
      return;
    case OP_CANCEL_PRODUCTION:
      reader.u32();
      reader.u32();
      return;
    case OP_CLEAR_PRODUCTION:
      reader.skipList(MAX_BUILDING_LIST);
      return;
    case OP_SET_REPEAT:
      reader.u8();
      reader.skipList(MAX_BUILDING_LIST);
      return;
    case OP_RALLY:
      reader.skipList(MAX_BUILDING_LIST);
      reader.u32();
      return;
    default:
      throw new Error('unknown command opcode');
  }
}

export interface ClientInputFrame {
  tick: number;
  span: number;
  cmds: Command[];
  checksum?: ChecksumReport;
}

interface ServerInputFrame {
  tick: number;
  batches: PlayerBatch[];
}

export function encodeClientInput(
  tick: number,
  span: number,
  cmds: readonly Command[],
  checksum?: ChecksumReport | null,
): Uint8Array {
  const writer = new Writer();
  writer.u8(MAGIC);
  writer.u8(KIND_CLIENT_INPUT);
  writer.u8(PROTOCOL_VERSION);
  writer.u32(tick);
  writer.u8(Math.max(0, Math.min(MAX_INPUT_SPAN, span)));
  writer.u8(checksum ? 1 : 0);
  if (checksum) {
    writer.u32(checksum.tick);
    writer.u32(checksum.hash);
  }
  const count = Math.min(cmds.length, MAX_COMMANDS_PER_TICK);
  writer.u16(count);
  for (let i = 0; i < count; i++) writeCommand(writer, cmds[i]!);
  return writer.finish();
}

/**
 * Decode one client input frame. `maxCommands` lets the relay reject batches
 * larger than the lockstep can consume before allocating per-command arrays;
 * the default keeps the generic wire-level cap for tests and tooling.
 */
export function decodeClientInput(
  bytes: Uint8Array,
  maxCommands = MAX_COMMANDS_PER_TICK,
): ClientInputFrame | null {
  try {
    const limit = Math.min(Math.max(0, maxCommands | 0), MAX_COMMANDS_PER_TICK);
    const reader = new Reader(bytes);
    if (reader.u8() !== MAGIC || reader.u8() !== KIND_CLIENT_INPUT) return null;
    if (reader.u8() !== PROTOCOL_VERSION) return null;
    const tick = reader.u32();
    const span = Math.min(MAX_INPUT_SPAN, reader.u8());
    const flags = reader.u8();
    if (tick > 10_000_000) return null;
    let checksum: ChecksumReport | undefined;
    if (flags & 1) checksum = { tick: reader.u32(), hash: reader.u32() };
    const count = reader.u16();
    if (count > MAX_COMMANDS_PER_TICK) return null;
    const keep = Math.min(count, limit);
    const cmds = new Array<Command>(keep);
    for (let i = 0; i < count; i++) {
      if (i < keep) cmds[i] = readCommand(reader);
      else skipCommand(reader);
    }
    if (reader.remaining() !== 0) return null;
    return { tick, span, cmds, ...(checksum ? { checksum } : {}) };
  } catch {
    return null;
  }
}

export function encodeServerInputs(tick: number, batches: readonly PlayerBatch[]): Uint8Array {
  if (batches.length > MAX_BATCHES) throw new RangeError('too many player batches');
  if (!Number.isInteger(tick) || tick < 0 || tick > 10_000_000) {
    throw new RangeError('invalid input tick');
  }
  for (const batch of batches) {
    if (!Number.isInteger(batch.player) || batch.player < 0 || batch.player > 0xff) {
      throw new RangeError('invalid player id');
    }
  }
  const writer = new Writer();
  writer.u8(MAGIC);
  writer.u8(KIND_SERVER_INPUTS);
  writer.u8(PROTOCOL_VERSION);
  writer.u32(tick);
  const count = batches.length;
  writer.u8(count);
  for (let b = 0; b < count; b++) {
    const batch = batches[b]!;
    writer.u8(batch.player);
    writer.u8(Math.max(0, Math.min(MAX_INPUT_SPAN, batch.span)));
    const cmds = Math.min(batch.cmds.length, MAX_COMMANDS_PER_TICK);
    writer.u16(cmds);
    for (let i = 0; i < cmds; i++) writeCommand(writer, batch.cmds[i]!);
  }
  return writer.finish();
}

/**
 * Encode one relay tick, or return null when the aggregate would exceed the
 * WebSocket frame cap. Callers must stop the room rather than trim commands:
 * every sender has already applied its own batch locally, so a one-sided trim
 * would deterministically diverge the match.
 */
export function encodeServerInputsBounded(
  tick: number,
  batches: readonly PlayerBatch[],
  maxBytes = MAX_INPUT_FRAME_BYTES,
): Uint8Array | null {
  const frame = encodeServerInputs(tick, batches);
  return frame.length <= maxBytes ? frame : null;
}

/**
 * Decode one relay aggregate. `maxCommands` bounds each batch so a 512 KiB
 * relay frame cannot expand into megabytes of arrays on the client; the
 * lockstep never consumes more than `MAX_LOCKSTEP_COMMANDS_PER_TICK`.
 */
export function decodeServerInputs(
  bytes: Uint8Array,
  maxCommands = MAX_COMMANDS_PER_TICK,
): ServerInputFrame | null {
  try {
    const limit = Math.min(Math.max(0, maxCommands | 0), MAX_COMMANDS_PER_TICK);
    const reader = new Reader(bytes);
    if (reader.u8() !== MAGIC || reader.u8() !== KIND_SERVER_INPUTS) return null;
    if (reader.u8() !== PROTOCOL_VERSION) return null;
    const tick = reader.u32();
    if (tick > 10_000_000) return null;
    const count = reader.u8();
    if (count > MAX_BATCHES) return null;
    const batches = new Array<PlayerBatch>(count);
    for (let b = 0; b < count; b++) {
      const player = reader.u8();
      const span = Math.min(MAX_INPUT_SPAN, reader.u8());
      const commandCount = reader.u16();
      if (commandCount > MAX_COMMANDS_PER_TICK) return null;
      const keep = Math.min(commandCount, limit);
      const cmds = new Array<Command>(keep);
      for (let i = 0; i < commandCount; i++) {
        if (i < keep) cmds[i] = readCommand(reader);
        else skipCommand(reader);
      }
      batches[b] = { player, span, cmds };
    }
    if (reader.remaining() !== 0) return null;
    return { tick, batches };
  } catch {
    return null;
  }
}
