import { describe, expect, it } from 'vitest';
import { BattleMap, DomainId } from '../src/sim/map';
import { Pathfinder } from '../src/sim/path';
import { rememberLandmarks } from '../src/sim/landmarkCache';

describe('map snapshots', () => {
  it('keeps generated starts off bridge and water cells', () => {
    const map = BattleMap.generate(4041294243, 19, 339, 63);
    for (const start of map.startSlots) {
      expect(map.isBridge(start)).toBe(false);
      expect(map.isWater(start)).toBe(false);
    }
    expect(map.bridgeCells.every((cell) => map.isBridge(cell))).toBe(true);
  });

  it('round-trips a generated map through structured clone', () => {
    const map = BattleMap.generate(7319, 4);
    const terrain = map.terrain.slice();
    const starts = [...map.startSlots];
    const neighbors = map.neighborCells.slice();
    const costs = map.groundCostTable.slice();
    const waterCosts = map.waterCostTable.slice();
    const levels = map.level.slice();
    const components = map.groundComponent.slice();
    const waterComponents = map.waterComponent.slice();
    const stepMasks = map.groundStepMask.slice();
    const waterMasks = map.waterStepMask.slice();
    const shoreline = map.shoreAccess.slice();
    const counts = map.neighborCount.slice();
    const mass = map.mass.slice();
    const groundBlocked = map.groundBlocked.slice();
    const waterBlocked = map.waterBlocked.slice();
    const cellRow = map.cellRow.slice();
    const cellCol = map.cellCol.slice();

    const snapshot = structuredClone(map.snapshot());
    const restored = BattleMap.fromSnapshot(snapshot);

    expect(restored.width).toBe(map.width);
    expect(restored.height).toBe(map.height);
    expect(restored.seed).toBe(map.seed);
    expect(restored.playerCount).toBe(map.playerCount);
    expect(restored.level).toEqual(levels);
    expect(restored.terrain).toEqual(terrain);
    expect(restored.startSlots).toEqual(starts);
    expect(restored.neighborCells).toEqual(neighbors);
    expect(restored.neighborCount).toEqual(counts);
    expect(restored.groundStepMask).toEqual(stepMasks);
    expect(restored.waterStepMask).toEqual(waterMasks);
    expect(restored.groundComponent).toEqual(components);
    expect(restored.waterComponent).toEqual(waterComponents);
    expect(restored.shoreAccess).toEqual(shoreline);
    expect(restored.groundCostTable).toEqual(costs);
    expect(restored.waterCostTable).toEqual(waterCosts);
    expect(restored.bounds).toEqual(map.bounds);
    expect(restored.originX).toBe(map.originX);
    expect(restored.originZ).toBe(map.originZ);
    expect(restored.size).toBe(map.size);
    expect(restored.cellX).toEqual(map.cellX);
    expect(restored.cellZ).toEqual(map.cellZ);
    expect(restored.cellQ).toEqual(map.cellQ);
    expect(restored.bridgeCells).toEqual(map.bridgeCells);
    expect(restored.roadCells).toEqual(map.roadCells);
    expect(restored.decorations).toEqual(map.decorations);
    expect(restored.massSpots).toEqual(map.massSpots);
    expect(restored.mass).toEqual(mass);
    expect(restored.groundBlocked).toEqual(groundBlocked);
    expect(restored.waterBlocked).toEqual(waterBlocked);
    expect(restored.blockedVersion).toBe(map.blockedVersion);
    expect(snapshot.mass).toEqual(mass);
    expect(snapshot.groundBlocked).toEqual(groundBlocked);
    expect(snapshot.waterBlocked).toEqual(waterBlocked);
    expect(snapshot.cellRow).toEqual(cellRow);
    expect(snapshot.cellCol).toEqual(cellCol);
    expect(restored.snapshot().rowQBase).toEqual(snapshot.rowQBase);
    expect(snapshot.rowQBase).toHaveLength(map.height);
    const sample = starts[0]!;
    expect(restored.worldToCell(restored.centerX(sample), restored.centerZ(sample))).toBe(sample);
    const originalNeighbors: number[] = [];
    const restoredNeighbors: number[] = [];
    expect(restored.neighborsOf(snapshot.startSlots[0]!, restoredNeighbors)).toBe(
      map.neighborsOf(snapshot.startSlots[0]!, originalNeighbors),
    );
    expect(restoredNeighbors).toEqual(originalNeighbors);
    const pathfinder = new Pathfinder(restored);
    expect(
      pathfinder.find(
        restored.startSlots[0]!,
        restored.startSlots[1]!,
        DomainId.Ground,
      ),
    ).not.toBeNull();
  });

  it('does not alias live map arrays into a snapshot', () => {
    const map = BattleMap.generate(8124, 2);
    const snapshot = map.snapshot();
    const cell = map.startSlots[0]!;
    map.setBlocked([cell], 'land', true);
    const restored = BattleMap.fromSnapshot(snapshot);

    expect(map.groundBlocked[cell]).toBe(1);
    expect(restored.groundBlocked[cell]).toBe(0);
    expect(restored.blockedVersion).toBe(snapshot.blockedVersion);
  });

  it('rejects malformed snapshots instead of restoring partial maps', () => {
    const map = BattleMap.generate(8125, 4);
    const snapshot = map.snapshot();
    expect(() => BattleMap.fromSnapshot({ ...snapshot, width: 0 })).toThrow(/dimensions/);
    expect(() =>
      BattleMap.fromSnapshot({ ...snapshot, level: new Uint8Array(1) }),
    ).toThrow(/arrays/);
    expect(() =>
      BattleMap.fromSnapshot({ ...snapshot, mass: new Uint8Array(1) }),
    ).toThrow(/arrays/);
    expect(() =>
      BattleMap.fromSnapshot({
        ...snapshot,
        mass: new Float64Array(snapshot.mass.length) as unknown as Uint8Array,
      }),
    ).toThrow(/arrays/);
    expect(() =>
      BattleMap.fromSnapshot({
        ...snapshot,
        level: new Float64Array(snapshot.level.length) as unknown as Uint8Array,
      }),
    ).toThrow(/arrays/);
    expect(() =>
      BattleMap.fromSnapshot({ ...snapshot, startSlots: Array(4).fill(snapshot.startSlots[0]!) }),
    ).toThrow(/contents/);
    const brokenNeighbors = snapshot.neighborCells.slice();
    brokenNeighbors.fill(0);
    expect(() =>
      BattleMap.fromSnapshot({ ...snapshot, neighborCells: brokenNeighbors }),
    ).toThrow(/neighbors/);
    expect(() =>
      BattleMap.fromSnapshot({
        ...snapshot,
        neighborCount: new Uint8Array(snapshot.neighborCount.length),
      }),
    ).toThrow(/neighbors/);
    const asymmetric = snapshot.neighborCells.slice();
    asymmetric[0] = -1;
    expect(() =>
      BattleMap.fromSnapshot({ ...snapshot, neighborCells: asymmetric }),
    ).toThrow(/neighbors/);
    const wrongCoordinates = snapshot.cellCol.slice();
    wrongCoordinates[0] = (wrongCoordinates[0]! + 1) % snapshot.width;
    expect(() =>
      BattleMap.fromSnapshot({ ...snapshot, cellCol: wrongCoordinates }),
    ).toThrow(/coordinates/);
    const badMask = snapshot.groundStepMask.slice();
    badMask[0] = badMask[0]! | (1 << 6);
    expect(() =>
      BattleMap.fromSnapshot({ ...snapshot, groundStepMask: badMask }),
    ).toThrow(/step masks/);
    expect(() =>
      BattleMap.fromSnapshot({ ...snapshot, decorations: [null] as never[] }),
    ).toThrow(/contents/);
    expect(() =>
      BattleMap.fromSnapshot({
        ...snapshot,
        decorations: [{ cell: snapshot.width * snapshot.height, kind: 0, scale: 1, yaw: 0 }],
      }),
    ).toThrow(/contents/);
    expect(() =>
      BattleMap.fromSnapshot({
        ...snapshot,
        decorations: [{ cell: 0, kind: 3, scale: 1, yaw: 0 }],
      } as never),
    ).toThrow(/contents/);
    expect(() =>
      BattleMap.fromSnapshot({
        ...snapshot,
        decorations: [{ cell: 0, kind: 0, scale: 0, yaw: 0 }],
      }),
    ).toThrow(/contents/);
    const waterTerrain = snapshot.terrain.slice();
    const waterLevel = snapshot.level.slice();
    waterTerrain[snapshot.startSlots[0]!] = 1;
    waterLevel[snapshot.startSlots[0]!] = 1;
    expect(() =>
      BattleMap.fromSnapshot({
        ...snapshot,
        terrain: waterTerrain,
        level: waterLevel,
      }),
    ).toThrow(/contents/);
    if (snapshot.startSlots.length >= 4) {
      const nonMirrored = snapshot.startSlots.slice();
      [nonMirrored[1], nonMirrored[3]] = [nonMirrored[3]!, nonMirrored[1]!];
      expect(() =>
        BattleMap.fromSnapshot({ ...snapshot, startSlots: nonMirrored }),
      ).toThrow(/contents/);
    }
    expect(() =>
      BattleMap.fromSnapshot({ ...snapshot, seed: Number.NaN }),
    ).toThrow(/metadata/);
    expect(() =>
      BattleMap.fromSnapshot({
        ...snapshot,
        startSlots: [...snapshot.startSlots, snapshot.startSlots[0]!],
      }),
    ).toThrow(/contents/);
    expect(() =>
      BattleMap.fromSnapshot({
        ...snapshot,
        massSpots: [snapshot.width * snapshot.height],
      }),
    ).toThrow(/contents/);
    expect(() => BattleMap.fromSnapshot({ ...snapshot, bridgeCells: [-1] })).toThrow(
      /contents/,
    );
    expect(() =>
      BattleMap.fromSnapshot({
        ...snapshot,
        roadCells: [snapshot.width * snapshot.height],
      }),
    ).toThrow(/contents/);
    expect(() =>
      BattleMap.fromSnapshot({
        ...snapshot,
        decorations: null as unknown as typeof snapshot.decorations,
      }),
    ).toThrow(/contents/);
    expect(() =>
      BattleMap.fromSnapshot({ ...snapshot, rowQBase: new Int16Array(1) }),
    ).toThrow(/arrays/);
  });

  it('hands precomputed pathfinder landmarks to the next map instance', () => {
    const map = BattleMap.generate(8123, 2);
    const fields = new Pathfinder(map).snapshotLandmarks();
    rememberLandmarks(map, fields);
    const restored = BattleMap.fromSnapshot(map.snapshot());
    const next = new Pathfinder(restored);

    expect(next.snapshotLandmarks()).toHaveLength(6);
    expect(next.snapshotLandmarks()[0]).toEqual(fields[0]);
    expect(next.snapshotLandmarks()[5]).toEqual(fields[5]);
    expect(next.snapshotLandmarks()[0]).not.toBe(fields[0]);
    expect(
      next.find(map.startSlots[0]!, map.startSlots[1]!, DomainId.Ground),
    ).not.toBeNull();
  });

  it('does not share landmarks with a snapshot whose path cost table differs', () => {
    const map = BattleMap.generate(8124, 2);
    const fields = new Pathfinder(map).snapshotLandmarks();
    rememberLandmarks(map, fields);
    const snapshot = map.snapshot();
    snapshot.groundCostTable.fill(5);
    const restored = BattleMap.fromSnapshot(snapshot);
    const next = new Pathfinder(restored);
    expect(next.snapshotLandmarks()).toHaveLength(6);
    expect(next.snapshotLandmarks()[0]).not.toEqual(fields[0]);
  });

  it('does not share landmarks with a snapshot whose terrain differs', () => {
    const map = BattleMap.generate(8124, 2);
    const fields = new Pathfinder(map).snapshotLandmarks();
    rememberLandmarks(map, fields);
    const restored = BattleMap.fromSnapshot(map.snapshot());
    restored.terrain[0] = restored.terrain[0] === 0 ? 1 : 0;
    const next = new Pathfinder(restored);
    expect(next.snapshotLandmarks()).toHaveLength(6);
    expect(next.snapshotLandmarks()[0]).not.toEqual(fields[0]);
  });
});
