import { describe, expect, it } from 'vitest';
import { sanitizeServerMsg } from '../src/net/protocol';

const human = { clientId: 'c1', name: 'ALPHA', ready: false };
const room = {
  id: 'ABCDE',
  name: 'THEATER',
  seed: 12345,
  mode: '1v1',
  difficulty: 'normal',
  hostClientId: 'c1',
  status: 'lobby',
  humans: [human],
};

const players = [
  { name: 'ALPHA', team: 0, isBot: false },
  { name: 'BOT', team: 1, isBot: true, difficulty: 'normal' },
];

const validStart = {
  roomId: 'ABCDE',
  roomName: 'THEATER',
  seed: 12345,
  players,
  localPlayer: 0,
  humanPlayers: [0],
  inputDelay: 6,
  width: 192,
  height: 192,
};

describe('relay message validation', () => {
  it('accepts well-formed room, chat and start messages', () => {
    expect(sanitizeServerMsg({ t: 'room', room })).toEqual({ t: 'room', room });
    expect(sanitizeServerMsg({ t: 'chat', name: 'A', text: 'hello' })).toEqual({
      t: 'chat',
      name: 'A',
      text: 'hello',
    });
    expect(
      sanitizeServerMsg({
        t: 'start',
        start: validStart,
      }),
    ).toEqual({ t: 'start', start: validStart });
  });

  it('rejects malformed rooms, seeds and human lists', () => {
    expect(sanitizeServerMsg({ t: 'welcome', clientId: 'c', rooms: 'x' })).toBeNull();
    expect(sanitizeServerMsg({ t: 'room' })).toBeNull();
    expect(sanitizeServerMsg({ t: 'room', room: { ...room, seed: '<img src=x>' } })).toBeNull();
    expect(
      sanitizeServerMsg({ t: 'room', room: { ...room, humans: 'not-an-array' } }),
    ).toBeNull();
    expect(
      sanitizeServerMsg({ t: 'room', room: { ...room, humans: [{ ...human, name: 42 }] } }),
    ).toBeNull();
    expect(sanitizeServerMsg({ t: 'chat', name: 'A', text: null })).toBeNull();
    expect(sanitizeServerMsg({ t: 'chat', name: 'A', text: 'x'.repeat(181) })).toBeNull();
    expect(sanitizeServerMsg({ t: 'desync', tick: -1 })).toBeNull();
    expect(sanitizeServerMsg({ t: 'nope' })).toBeNull();
  });

  it('rejects hostile start dimensions and human-player indexes', () => {
    const base = {
      roomId: 'ABCDE',
      roomName: 'THEATER',
      seed: 1,
      players,
      localPlayer: 0,
      humanPlayers: [0],
      inputDelay: 6,
      width: 192,
      height: 192,
    };
    expect(sanitizeServerMsg({ t: 'start', start: { ...base, width: 1 } })).toBeNull();
    expect(sanitizeServerMsg({ t: 'start', start: { ...base, width: 4096, height: 4096 } })).toBeNull();
    expect(
      sanitizeServerMsg({ t: 'start', start: { ...base, width: 352, height: 56 } }),
    ).toBeNull();
    expect(sanitizeServerMsg({ t: 'start', start: { ...base, localPlayer: 9 } })).toBeNull();
    expect(sanitizeServerMsg({ t: 'start', start: { ...base, humanPlayers: [0, 0] } })).toBeNull();
    expect(sanitizeServerMsg({ t: 'start', start: { ...base, humanPlayers: [1] } })).toBeNull();
    expect(
      sanitizeServerMsg({
        t: 'start',
        start: { ...base, localPlayer: 1, humanPlayers: [1] },
      }),
    ).toBeNull();
    expect(
      sanitizeServerMsg({
        t: 'start',
        start: { ...base, humanPlayers: [0, 1] },
      }),
    ).toBeNull();
    expect(
      sanitizeServerMsg({
        t: 'start',
        start: { ...base, players: [{ name: 'A', team: 0, isBot: false }] },
      }),
    ).toBeNull();
    expect(
      sanitizeServerMsg({ t: 'start', start: { ...base, players: [{ name: 'A', team: 0, isBot: 'no' }] } }),
    ).toBeNull();
  });
});
