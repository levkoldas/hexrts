import { describe, expect, it } from 'vitest';
import { BattleMap, DomainId, TerrainType } from '../src/sim/map';
import { mapDimensions } from '../src/sim/matchMeta';
import { Pathfinder } from '../src/sim/path';
import { offsetDistance } from '../src/core/hex';
import { Game } from '../src/sim/game';
import type { MatchConfig, PlayerSetup } from '../src/sim/types';

function mirrored(map: BattleMap, cell: number): number {
  return map.index(
    map.width - 1 - map.colOf(cell),
    map.height - 1 - map.rowOf(cell),
  );
}

function players(count: number): PlayerSetup[] {
  return Array.from({ length: count }, (_, id) => ({
    name: `COMMANDER ${id}`,
    team: id % 2,
    isBot: true,
    difficulty: 'normal',
  }));
}

describe('large procedural theaters', () => {
  it('sizes the battlefield for the full lobby', () => {
    expect(mapDimensions(2)).toEqual({ width: 192, height: 192 });
    expect(mapDimensions(8)).toEqual({ width: 288, height: 288 });
    expect(mapDimensions(24)).toEqual({ width: 352, height: 352 });
  });

  it('generates 24 mirrored start pods with fair expansion deposits', () => {
    const map = BattleMap.generate(987654, 24);
    expect(map.width).toBe(352);
    expect(map.height).toBe(352);
    expect(map.startSlots).toHaveLength(24);
    expect(new Set(map.startSlots).size).toBe(24);

    for (let i = 0; i < map.startSlots.length; i++) {
      const start = map.startSlots[i];
      expect(map.isLand(start!)).toBe(true);
      expect(map.level[start!]).toBe(2);
      expect(map.startSlots).toContain(mirrored(map, start!));
      let nearbyMass = 0;
      for (const spot of map.massSpots) {
        if (
          offsetDistance(
            map.colOf(start!),
            map.rowOf(start!),
            map.colOf(spot),
            map.rowOf(spot),
          ) <= 40
        ) {
          nearbyMass++;
        }
      }
      expect(nearbyMass).toBeGreaterThanOrEqual(3);
    }
    for (const spot of map.massSpots) {
      expect(map.mass[mirrored(map, spot)]).toBeGreaterThan(0);
    }
  });

  it('rasterizes range coverage identically to the generic iterator', () => {
    const map = BattleMap.generate(112233, 24);
    for (const radius of [0, 1, 5, 11]) {
      for (const center of [
        map.startSlots[0],
        map.index(0, 0),
        map.index(map.width - 1, map.height - 1),
      ]) {
        const expected = new Uint8Array(map.cellCount);
        map.forEachInRange(center!, radius, (cell) => {
          expected[cell] = 1;
        });
        const diff = new Int32Array(map.cellCount);
        map.addRangeSpans(center!, radius, diff);
        const actual = new Uint8Array(map.cellCount);
        map.resolveRangeMask(diff, actual);
        expect(actual).toEqual(expected);
      }
    }
  });

  it('resolves bounded dirty rows identically to a full row scan', () => {
    const map = BattleMap.generate(112234, 24);
    const boundedDiff = new Int32Array(map.cellCount);
    const fullDiff = new Int32Array(map.cellCount);
    const boundedVisible = new Uint8Array(map.cellCount);
    const boundedExplored = new Uint8Array(map.cellCount);
    const fullVisible = new Uint8Array(map.cellCount);
    const fullExplored = new Uint8Array(map.cellCount);
    const dirty = new Uint8Array(map.height).fill(1);
    const dirtyList = Array.from({ length: map.height }, (_, row) => row);
    const rowMax = new Int32Array(map.height).fill(-1);
    const rowMin = new Int32Array(map.height);
    const visibleMax = new Int32Array(map.height).fill(-1);
    const visibleMin = new Int32Array(map.height).fill(map.width);
    const centers = [map.startSlots[0], map.startSlots[1], map.index(0, 0)];
    for (const center of centers) {
      map.addRangeSpans(center!, 9, boundedDiff, 1, dirty, rowMax, dirtyList, rowMin);
      map.addRangeSpans(center!, 9, fullDiff);
    }
    map.resolveRangeDiff(
      boundedDiff,
      boundedVisible,
      boundedExplored,
      dirty,
      rowMax,
      visibleMax,
      dirtyList,
      rowMin,
      visibleMin,
    );
    map.resolveRangeDiff(fullDiff, fullVisible, fullExplored);
    expect(boundedVisible).toEqual(fullVisible);
    expect(boundedExplored).toEqual(fullExplored);

    map.addRangeSpans(centers[2]!, 9, boundedDiff, -1, dirty, rowMax, dirtyList, rowMin);
    map.addRangeSpans(centers[2]!, 9, fullDiff, -1);
    map.resolveRangeDiff(
      boundedDiff,
      boundedVisible,
      boundedExplored,
      dirty,
      rowMax,
      visibleMax,
      dirtyList,
      rowMin,
      visibleMin,
    );
    map.resolveRangeDiff(fullDiff, fullVisible, fullExplored);
    expect(boundedVisible).toEqual(fullVisible);
    expect(boundedExplored).toEqual(fullExplored);
  });

  it('precomputes conservative ground and water reachability components', () => {
    const map = BattleMap.generate(246814, 24);
    const neighbors: number[] = [];
    for (let cell = 0; cell < map.cellCount; cell++) {
      const ground = map.isGroundPassableStatic(cell);
      const water = map.isWaterPassableStatic(cell);
      expect(map.componentOf(DomainId.Ground, cell)).toBe(ground ? map.groundComponent[cell] : -1);
      expect(map.componentOf(DomainId.Water, cell)).toBe(water ? map.waterComponent[cell] : -1);
      if (!ground) continue;
      const component = map.groundComponent[cell];
      const count = map.neighborsOf(cell, neighbors);
      for (let i = 0; i < count; i++) {
        const next = neighbors[i]!;
        if (!map.isGroundPassableStatic(next)) continue;
        if (Math.abs(map.level[next]! - map.level[cell]!) > 1) continue;
        expect(map.groundComponent[next]).toBe(component);
      }
    }
    expect(map.componentOf(DomainId.Air, 0)).toBe(0);
  });

  it('connects every mirrored start pair over a bridge', () => {
    const map = BattleMap.generate(246813, 24);
    const pathfinder = new Pathfinder(map);
    for (let i = 0; i < map.startSlots.length / 2; i++) {
      const south = map.startSlots[i]!;
      const north = mirrored(map, south);
      expect(map.startSlots).toContain(north);
      const path = pathfinder.find(south, north, DomainId.Ground);
      expect(path).not.toBeNull();
      if (path) {
        expect(path.some((cell) => map.terrain[cell] === TerrainType.Bridge)).toBe(true);
      }
    }
    expect(map.roadCells.length).toBeGreaterThan(0);
    for (const cell of map.bridgeCells) {
      expect(map.terrain[cell]).toBe(TerrainType.Bridge);
    }
  });

  it('produces identical 24-player simulation histories', () => {
    const config: MatchConfig = {
      seed: 13579,
      localPlayer: 0,
      players: players(24),
    };
    const a = new Game(config);
    const b = new Game(config);
    expect(a.map.startSlots).toHaveLength(24);
    expect(new Set(a.startCellForPlayer).size).toBe(24);
    expect(a.players.filter((p) => p.team === 0)).toHaveLength(12);
    expect(a.players.filter((p) => p.team === 1)).toHaveLength(12);
    for (let tick = 0; tick < 600; tick++) {
      a.step([]);
      b.step([]);
    }
    expect(a.checksum()).toBe(b.checksum());
  });

  it('keeps every theater size fair, connected and wide enough at the crossing', () => {
    for (const count of [2, 4, 8, 24]) {
      const map = BattleMap.generate(5000 + count, count);
      const dims = mapDimensions(count);
      expect(map.width).toBe(dims.width);
      expect(map.height).toBe(dims.height);
      expect(map.startSlots).toHaveLength(count);
      expect(new Set(map.startSlots).size).toBe(count);

      for (let i = 0; i < map.startSlots.length; i++) {
        const start = map.startSlots[i];
        expect(map.startSlots).toContain(mirrored(map, start!));
        expect(map.isLand(start!)).toBe(true);
        expect(map.level[start!]).toBe(2);
      }
      for (const spot of map.massSpots) {
        expect(map.mass[mirrored(map, spot)]).toBeGreaterThan(0);
      }

      // Every start must have a valid bridge crossing and a ground path to its
      // mirrored opponent. At least two lanes (each two hexes wide) are kept.
      const bridgeColumns = [...new Set(map.bridgeCells.map((cell) => map.colOf(cell)))].sort(
        (a, b) => a - b,
      );
      expect(bridgeColumns.length).toBeGreaterThanOrEqual(4);
      let adjacentPairs = 0;
      for (const col of bridgeColumns) {
        if (bridgeColumns.includes(col + 1)) adjacentPairs++;
      }
      expect(adjacentPairs).toBeGreaterThanOrEqual(2);

      const pathfinder = new Pathfinder(map);
      const path = pathfinder.find(map.startSlots[0]!, map.startSlots[1]!, DomainId.Ground);
      expect(path).not.toBeNull();
      expect(path?.some((cell) => map.terrain[cell] === TerrainType.Bridge)).toBe(true);

      let elevated = 0;
      for (const level of map.level) if (level >= 3) elevated++;
      expect(elevated).toBeGreaterThan(map.cellCount * 0.02);
    }
  });
});
