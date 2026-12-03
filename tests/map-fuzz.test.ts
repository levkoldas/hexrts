import { describe, expect, it } from 'vitest';
import { BattleMap, DomainId } from '../src/sim/map';
import { mapDimensions } from '../src/sim/matchMeta';

function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

describe('map generation invariant fuzz', () => {
  it('accepts only maps with unique, connected, deposit-backed start pairs', () => {
    const random = seeded(0x51f15e);
    const int = (min: number, max: number): number =>
      min + Math.floor(random() * (max - min + 1));
    let accepted = 0;
    const acceptedPlayers = new Set<number>();
    const featuredPlayers = [2, 8, 24, 12, 4];
    for (const [players, width, height] of [
      [2, 64, 64],
      [4, 96, 96],
      [8, 128, 128],
      [12, 160, 160],
    ] as const) {
      const map = BattleMap.generate(0x51f15e, players, width, height);
      expect(map.startSlots).toHaveLength(players);
      accepted++;
      acceptedPlayers.add(players);
    }
    for (let trial = 0; trial < 20; trial++) {
      const players = trial < featuredPlayers.length ? featuredPlayers[trial]! : int(2, 16);
      const recommended = mapDimensions(players);
      const width = trial < featuredPlayers.length ? recommended.width : int(32, 160);
      const height = trial < featuredPlayers.length ? recommended.height : int(32, 160);
      const seed = int(0, 0xffffffff);
      let map: BattleMap;
      try {
        map = BattleMap.generate(seed, players, width, height);
      } catch (error) {
        if (trial < featuredPlayers.length) throw error;
        const message = error instanceof Error ? error.message : '';
        if (!/^map dimensions are too small/.test(message)) throw error;
        continue;
      }
      accepted++;
      acceptedPlayers.add(players);
      expect(new Set(map.startSlots).size).toBe(map.startSlots.length);
      const massComponents = new Set(
        map.massSpots.map((spot) => map.groundComponent[spot]!),
      );
      for (let index = 0; index < map.startSlots.length; index += 2) {
        const a = map.startSlots[index]!;
        const b = map.startSlots[index + 1]!;
        const component = map.groundComponent[a]!;
        expect(map.groundComponent[b]).toBe(component);
        expect(massComponents.has(component)).toBe(true);
        expect(map.componentOf(DomainId.Ground, a)).toBe(
          map.componentOf(DomainId.Ground, b),
        );
      }
      const restored = BattleMap.fromSnapshot(map.snapshot(false));
      expect(restored.cellCount).toBe(map.cellCount);
      expect(restored.startSlots).toEqual(map.startSlots);
      expect(restored.massSpots).toEqual(map.massSpots);
    }
    expect(accepted).toBeGreaterThan(0);
    for (const players of featuredPlayers) expect(acceptedPlayers.has(players)).toBe(true);
  });
});
