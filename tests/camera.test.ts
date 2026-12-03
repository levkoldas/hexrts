import { describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { CameraRig } from '../src/render/camera';
import { BattleMap, WATER_Y } from '../src/sim/map';
import { offsetDistance } from '../src/core/hex';

const WIDTH = 640;
const HEIGHT = 480;

function cliffCell(map: BattleMap): number {
  const neighbors: number[] = [];
  for (let cell = 0; cell < map.cellCount; cell++) {
    const count = map.neighborsOf(cell, neighbors);
    for (let i = 0; i < count; i++) {
      if (map.level[neighbors[i]!] !== map.level[cell]) return cell;
    }
  }
  return map.startSlots[0]!;
}

/**
 * Ground truth for the screen-space picker: march the camera ray until it
 * enters a cell column at or below that column's visible surface. This catches
 * both ray-through-terrain errors and the dead bands produced when a ray enters
 * a cell through a vertical cliff or shoreline face.
 */
function firstVisibleCell(
  rig: CameraRig,
  map: BattleMap,
  x: number,
  y: number,
  width: number,
  height: number,
): number {
  const direction = new Vector3()
    .set((x / width) * 2 - 1, -(y / height) * 2 + 1, 0.5)
    .unproject(rig.camera)
    .sub(rig.camera.position)
    .normalize();
  const point = new Vector3();
  for (let t = 0.2; t < 3200; t += 0.05) {
    point.copy(rig.camera.position).addScaledVector(direction, t);
    const cell = map.worldToCell(point.x, point.z);
    if (cell < 0) continue;
    const top = map.isWater(cell) ? WATER_Y : map.cellY(cell);
    if (point.y <= top + 0.005) return cell;
  }
  return -1;
}

describe('CameraRig', () => {
  it('picks the first solid cell, including vertical terrain faces', () => {
    const map = BattleMap.generate(1234, 4, 128, 128);
    const rig = new CameraRig(map, WIDTH / HEIGHT);
    rig.setViewport(WIDTH, HEIGHT);
    rig.focusCell(cliffCell(map), true);
    rig.update(1 / 30);

    let picks = 0;
    let exact = 0;
    for (let y = 20; y < HEIGHT - 20; y += 24) {
      for (let x = 20; x < WIDTH - 20; x += 24) {
        const got = rig.cellAtScreen(x, y, WIDTH, HEIGHT);
        const expected = firstVisibleCell(rig, map, x, y, WIDTH, HEIGHT);
        if (expected < 0) {
          expect(got).toBe(-1);
          continue;
        }
        expect(got).toBeGreaterThanOrEqual(0);
        picks++;
        if (got === expected) {
          exact++;
          continue;
        }
        // Rays that land exactly on a shared edge may resolve to the other
        // same-height neighbour; they must never pick through terrain.
        expect(map.level[got]).toBe(map.level[expected]);
        expect(
          offsetDistance(
            map.colOf(got),
            map.rowOf(got),
            map.colOf(expected),
            map.rowOf(expected),
          ),
        ).toBe(1);
      }
    }
    expect(picks).toBeGreaterThan(20);
    expect(exact).toBeGreaterThan(picks * 0.9);
  });

  it('picks the high cell when the ray enters its vertical cliff face', () => {
    const width = 1280;
    const height = 720;
    const map = BattleMap.generate(1234, 4, 128, 128);
    const rig = new CameraRig(map, width / height);
    rig.setViewport(width, height);
    const high = 873;
    const low = 1001;
    expect(map.level[high]).toBeGreaterThan(map.level[low]!);
    rig.focusCell(high, true);
    rig.update(1 / 30);
    const point = {
      x: (map.centerX(high) + map.centerX(low)) / 2,
      y: (map.cellY(high) + map.cellY(low)) / 2,
      z: (map.centerZ(high) + map.centerZ(low)) / 2,
    };
    const screen = rig.screenPointInto(point.x, point.y, point.z, width, height, {
      x: 0,
      y: 0,
      z: 0,
    });
    expect(firstVisibleCell(rig, map, screen.x, screen.y, width, height)).toBe(high);
    expect(rig.cellAtScreen(screen.x, screen.y, width, height)).toBe(high);
    const offsetX = screen.x + 4;
    expect(firstVisibleCell(rig, map, offsetX, screen.y, width, height)).toBe(high);
    expect(rig.cellAtScreen(offsetX, screen.y, width, height)).toBe(high);
  });

  it('picks a cliff face crossed entirely between two terrain planes', () => {
    const width = 1280;
    const height = 720;
    const map = BattleMap.generate(1234, 4, 128, 128);
    const rig = new CameraRig(map, width / height);
    rig.setViewport(width, height);
    rig.focusCell(5354, true);
    rig.setDistance(30);
    rig.update(4);
    const expected = firstVisibleCell(rig, map, 576, 246, width, height);
    expect(expected).toBe(4970);
    expect(rig.cellAtScreen(576, 246, width, height)).toBe(expected);
  });

  it('picks water at its surface rather than the seabed level', () => {
    const map = BattleMap.generate(1234, 4, 128, 128);
    const rig = new CameraRig(map, WIDTH / HEIGHT);
    rig.setViewport(WIDTH, HEIGHT);
    const focus = 3528;
    expect(map.isWater(focus)).toBe(true);
    rig.focusCell(focus, true);
    rig.setDistance(30);
    rig.update(4);
    const expected = firstVisibleCell(rig, map, 294, 206, WIDTH, HEIGHT);
    expect(expected).toBeGreaterThanOrEqual(0);
    expect(map.isWater(expected)).toBe(true);
    expect(rig.cellAtScreen(294, 206, WIDTH, HEIGHT)).toBe(expected);
  });

  it('pans the camera at a real viewport height', () => {
    const map = BattleMap.generate(1234, 2, 128, 128);
    const rig = new CameraRig(map, WIDTH / HEIGHT);
    rig.update(1 / 30);
    const beforeX = rig.centerX;
    const beforeZ = rig.centerZ;
    rig.panScreen(100, 0, HEIGHT);
    rig.update(1);
    expect(Number.isFinite(rig.centerX)).toBe(true);
    expect(Number.isFinite(rig.centerZ)).toBe(true);
    expect(rig.centerX !== beforeX || rig.centerZ !== beforeZ).toBe(true);
  });

  it('does not poison camera state with a zero-height pan', () => {
    const map = BattleMap.generate(1234, 2, 64, 64);
    const rig = new CameraRig(map, WIDTH / HEIGHT);
    rig.update(1 / 30);
    const x = rig.centerX;
    const z = rig.centerZ;
    rig.panScreen(20, 20, 0);
    rig.update(1);
    expect(rig.centerX).toBe(x);
    expect(rig.centerZ).toBe(z);
    expect(Number.isFinite(rig.centerX)).toBe(true);
    expect(Number.isFinite(rig.centerZ)).toBe(true);
  });

  it('clamps zoom to the configured range', () => {
    const map = BattleMap.generate(1234, 2, 64, 64);
    const rig = new CameraRig(map, WIDTH / HEIGHT);
    rig.setDistance(-1000);
    rig.update(1);
    expect(rig.zoom).toBe(30);
    rig.setDistance(10_000);
    rig.update(1);
    expect(rig.zoom).toBe(300);
  });
});
