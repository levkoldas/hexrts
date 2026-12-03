import { describe, expect, it } from 'vitest';
import { Game } from '../src/sim/game';
import { sanitizeCommand, sanitizeCommands } from '../src/net/protocol';
import { decodeClientInput, encodeClientInput } from '../src/net/inputCodec';
import type { Command, MatchConfig } from '../src/sim/types';

function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

describe('network command boundary fuzz', () => {
  it.each([11, 29, 47, 83, 131, 257, 401, 613, 787, 991, 1217, 1451, 1613, 1789, 1979, 2137])('keeps a match coherent under arbitrary sanitized commands (seed %i)', (seed) => {
    const random = seeded(seed);
    const int = (max: number): number => Math.floor(random() * max);
    const config: MatchConfig = {
      seed,
      localPlayer: 0,
      width: 96,
      height: 96,
      players: [
        { name: 'A', team: 0, isBot: false },
        { name: 'B', team: 1, isBot: false },
      ],
    };
    const game = new Game(config);
    const peer = new Game(config);
    let acceptedCommands = 0;
    const entity = (): number => {
      const pool = random() < 0.65 ? game.units : game.buildings;
      if (pool.length) return pool[int(pool.length)]!;
      return 1 + int(500);
    };
    const list = (max: number): number[] =>
      Array.from({ length: 1 + int(max) }, entity);
    const defs = ['engineer', 'infantry', 'tank', 'factory', 'navalyard', 'repairBuoy'];
    const cell = (): number =>
      random() < 0.85 ? int(game.map.cellCount) : int(game.map.cellCount * 3) - game.map.cellCount;

    const randomCommand = (): Command => {
      const units = list(8);
      const builders = list(5);
      const buildings = list(5);
      const transports = list(3);
      switch (int(16)) {
        case 0: return { t: 'move', units, cell: cell() };
        case 1: return { t: 'patrol', units, cell: cell(), queue: random() < 0.5 };
        case 2: return { t: 'attack', units, target: entity() };
        case 3: return { t: 'stop', units };
        case 4: return { t: 'build', builders, defId: defs[int(defs.length)]!, cell: cell(), ignoreUnits: random() < 0.5 };
        case 5: return { t: 'assist', builders, target: entity() };
        case 6: return { t: 'repair', builders, target: entity() };
        case 7: return { t: 'load', transports, units };
        case 8: return { t: 'unload', transports, cell: cell() };
        case 9: return { t: 'selfDestruct', buildings };
        case 10: return { t: 'toggleWork', units, buildings };
        case 11: return { t: 'produce', buildings, defId: defs[int(defs.length)]!, count: 1 + int(10) };
        case 12: return { t: 'cancelProduction', building: entity(), index: int(8) };
        case 13: return { t: 'clearProduction', buildings };
        case 14: return { t: 'setRepeat', buildings, enabled: random() < 0.5 };
        default: return { t: 'rally', buildings, cell: cell() };
      }
    };

    const generatedTypes = new Set<Command['t']>();
    const acceptedTypes = new Set<Command['t']>();
    for (let tick = 0; tick < 1200; tick++) {
      const commands: Array<{ player: number; cmd: Command }> = [];
      for (let i = 0; i < 4; i++) {
        const raw = randomCommand();
        generatedTypes.add(raw.t);
        const cmd = sanitizeCommand(raw);
        if (cmd) {
          acceptedCommands++;
          acceptedTypes.add(cmd.t);
          commands.push({ player: random() < 0.5 ? 0 : 1, cmd });
        }
      }
      const wire = commands.flatMap(({ player, cmd }) => {
        const frame = encodeClientInput(tick, 0, [cmd]);
        const decoded = decodeClientInput(frame);
        expect(decoded).not.toBeNull();
        return sanitizeCommands(decoded!.cmds).map((wired) => ({ player, cmd: wired }));
      });
      expect(wire).toEqual(commands);
      game.step(commands);
      peer.step(wire);
      if (tick % 10 === 0) expect(game.checksum()).toBe(peer.checksum());
      for (const p of game.players) {
        expect(Number.isFinite(p.mass)).toBe(true);
        expect(Number.isFinite(p.energy)).toBe(true);
        expect(p.mass).toBeGreaterThanOrEqual(0);
        expect(p.energy).toBeGreaterThanOrEqual(0);
      }
      for (const e of game.units) {
        const u = game.getUnit(e)!;
        const h = game.getHealth(e)!;
        const tr = game.getTransform(e)!;
        expect(Number.isFinite(tr.x) && Number.isFinite(tr.z)).toBe(true);
        expect(h.hp).toBeGreaterThan(0);
        expect(u.pathIndex).toBeLessThanOrEqual(u.path.length);
      }
      for (const e of game.buildings) {
        const h = game.getHealth(e)!;
        const b = game.getBuilding(e)!;
        expect(h.hp).toBeGreaterThan(0);
        expect(b.progress).toBeGreaterThanOrEqual(0);
        expect(b.progress).toBeLessThanOrEqual(1);
      }
    }
    expect(game.checksum()).toBe(peer.checksum());
    expect(acceptedCommands).toBeGreaterThan(0);
    expect(acceptedTypes).toEqual(generatedTypes);
  });
});
