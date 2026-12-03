import { PerspectiveCamera, Vector2, Vector3 } from 'three';
import { lerpAngle } from '../core/hex';
import { BattleMap, LEVEL_Y, WATER_Y } from '../sim/map';

const MIN_DISTANCE = 30;
const MAX_DISTANCE = 300;
const PITCH = 0.94;
const PICK_STEP = 0.08;
/**
 * Terrain tops plus intermediate heights. Sampling only the discrete top
 * planes misses a vertical cliff face when the ray crosses it entirely between
 * two planes; a denser vertical scan catches the face cell.
 */
const PICK_HEIGHTS = (() => {
  const heights = new Set<number>([WATER_Y, ...LEVEL_Y]);
  const min = Math.min(...LEVEL_Y);
  const max = Math.max(...LEVEL_Y);
  for (let y = min; y <= max + 1e-9; y += PICK_STEP) heights.add(+y.toFixed(4));
  return [...heights].sort((a, b) => a - b);
})();

/**
 * Perspective RTS camera with terrain-correct screen picking. Picking samples
 * vertical terrain heights so rays entering top surfaces or cliff faces resolve
 * to the nearest visible cell without raycasting the 200k-triangle terrain mesh.
 */
export class CameraRig {
  readonly camera: PerspectiveCamera;
  private map: BattleMap | null;
  private center = new Vector3();
  private desiredCenter = new Vector3();
  private targetDistance = 92;
  private distance = 92;
  private yaw = 0;
  private targetYaw = 0;
  private ndc = new Vector2();
  private dir = new Vector3();
  private temp = new Vector3();

  constructor(map: BattleMap | null, aspect: number) {
    this.map = map;
    this.camera = new PerspectiveCamera(49, aspect, 0.4, 3200);
    this.center.set(0, 2, 0);
    this.desiredCenter.set(0, 2, 0);
    this.applyCamera();
  }

  setMap(map: BattleMap): void {
    this.map = map;
    this.clampCenter();
  }

  get yawAngle(): number {
    return this.yaw;
  }

  get zoom(): number {
    return this.distance;
  }

  get centerX(): number {
    return this.center.x;
  }

  get centerZ(): number {
    return this.center.z;
  }

  configureForBase(startCell: number, enemyCell: number): void {
    if (!this.map) return;
    if (
      !Number.isInteger(startCell) ||
      startCell < 0 ||
      startCell >= this.map.cellCount
    ) {
      return;
    }
    const sx = this.map.centerX(startCell);
    const sz = this.map.centerZ(startCell);
    const validEnemy =
      Number.isInteger(enemyCell) && enemyCell >= 0 && enemyCell < this.map.cellCount;
    const ex = validEnemy ? this.map.centerX(enemyCell) : 0;
    const ez = validEnemy ? this.map.centerZ(enemyCell) : 0;
    this.targetYaw = Math.atan2(sx - ex, sz - ez);
    this.desiredCenter.set(sx + (ex - sx) * 0.04, 2, sz + (ez - sz) * 0.04);
    this.targetDistance = 92;
    this.yaw = this.targetYaw;
    this.center.copy(this.desiredCenter);
    this.distance = this.targetDistance;
    this.applyCamera();
  }

  focusCell(cell: number, instant = false): void {
    if (cell < 0 || !this.map) return;
    this.desiredCenter.x = this.map.centerX(cell);
    this.desiredCenter.z = this.map.centerZ(cell);
    this.clampCenter();
    if (instant) {
      this.center.x = this.desiredCenter.x;
      this.center.z = this.desiredCenter.z;
    }
  }

  focusWorld(x: number, z: number): void {
    if (!Number.isFinite(x) || !Number.isFinite(z)) return;
    this.desiredCenter.x = x;
    this.desiredCenter.z = z;
    this.clampCenter();
  }

  /** Move target by a screen-space drag (grab-the-map semantics). */
  panScreen(dx: number, dy: number, viewportHeight: number): void {
    if (
      viewportHeight <= 0 ||
      !Number.isFinite(viewportHeight) ||
      !Number.isFinite(dx) ||
      !Number.isFinite(dy)
    ) {
      return;
    }
    const scale = (2 * this.distance * Math.tan((this.camera.fov * Math.PI) / 360)) / viewportHeight;
    if (!Number.isFinite(scale)) return;
    const fx = -Math.sin(this.yaw);
    const fz = -Math.cos(this.yaw);
    const rx = Math.cos(this.yaw);
    const rz = -Math.sin(this.yaw);
    this.desiredCenter.x += rx * -dx * scale + fx * dy * scale;
    this.desiredCenter.z += rz * -dx * scale + fz * dy * scale;
    this.clampCenter();
  }

  /** Keyboard pan in screen-intuitive directions. */
  panKeys(dx: number, dy: number, dt: number): void {
    if (dx === 0 && dy === 0) return;
    const speed = (this.distance * 0.72 + 20) * dt;
    const fx = -Math.sin(this.yaw);
    const fz = -Math.cos(this.yaw);
    const rx = Math.cos(this.yaw);
    const rz = -Math.sin(this.yaw);
    this.desiredCenter.x += (rx * dx + fx * dy) * speed;
    this.desiredCenter.z += (rz * dx + fz * dy) * speed;
    this.clampCenter();
  }

  rotate(delta: number): void {
    if (!Number.isFinite(delta)) return;
    // Keep the target bounded; lerpAngle normalizes only the interpolated
    // delta, so an unbounded target eventually loses increment precision.
    let next = (this.targetYaw + delta) % (Math.PI * 2);
    if (next > Math.PI) next -= Math.PI * 2;
    else if (next < -Math.PI) next += Math.PI * 2;
    this.targetYaw = next;
  }

  zoomBy(wheelDelta: number): void {
    this.targetDistance = Math.min(
      MAX_DISTANCE,
      Math.max(MIN_DISTANCE, this.targetDistance * Math.exp(wheelDelta * 0.0012)),
    );
  }

  setDistance(value: number): void {
    this.targetDistance = Math.min(MAX_DISTANCE, Math.max(MIN_DISTANCE, value));
  }

  update(dt: number): void {
    const k = Math.min(1, dt * 10);
    this.center.x += (this.desiredCenter.x - this.center.x) * k;
    this.center.z += (this.desiredCenter.z - this.center.z) * k;
    this.distance += (this.targetDistance - this.distance) * Math.min(1, dt * 8);
    this.yaw = lerpAngle(this.yaw, this.targetYaw, Math.min(1, dt * 10));
    this.clampCenter();
    this.applyCamera();
  }

  private clampCenter(): void {
    if (!this.map) {
      this.desiredCenter.x = Math.min(300, Math.max(-300, this.desiredCenter.x));
      this.desiredCenter.z = Math.min(300, Math.max(-300, this.desiredCenter.z));
      return;
    }
    const b = this.map.bounds;
    this.desiredCenter.x = Math.min(b.maxX * 0.85, Math.max(b.minX * 0.85, this.desiredCenter.x));
    this.desiredCenter.z = Math.min(b.maxZ * 0.85, Math.max(b.minZ * 0.85, this.desiredCenter.z));
    this.desiredCenter.y = 2;
  }

  private applyCamera(): void {
    const horizontal = Math.cos(PITCH) * this.distance;
    const vertical = Math.sin(PITCH) * this.distance;
    this.camera.position.set(
      this.center.x + Math.sin(this.yaw) * horizontal,
      this.center.y + vertical,
      this.center.z + Math.cos(this.yaw) * horizontal,
    );
    this.camera.lookAt(this.center);
    this.camera.updateMatrixWorld();
  }

  setViewport(width: number, height: number): void {
    this.camera.aspect = Math.max(0.1, width / Math.max(1, height));
    this.camera.updateProjectionMatrix();
  }

  private setRay(clientX: number, clientY: number, width: number, height: number): boolean {
    this.ndc.set((clientX / width) * 2 - 1, -(clientY / height) * 2 + 1);
    this.dir.set(this.ndc.x, this.ndc.y, 0.5).unproject(this.camera).sub(this.camera.position);
    if (Math.abs(this.dir.y) < 0.00001) return false;
    this.dir.normalize();
    return true;
  }

  private intersectY(y: number): number {
    const t = (y - this.camera.position.y) / this.dir.y;
    if (t <= 0) return -1;
    this.temp.copy(this.camera.position).addScaledVector(this.dir, t);
    return t;
  }

  cellAtScreen(clientX: number, clientY: number, width: number, height: number): number {
    if (!this.map || width <= 0 || height <= 0) return -1;
    if (!this.setRay(clientX, clientY, width, height)) return -1;
    // PICK_HEIGHTS is ascending. A top-down camera (dir.y < 0) intersects
    // higher planes first, so walking heights backwards yields monotonically
    // increasing t and the first accepted hit is the nearest visible surface.
    const ascending = this.dir.y > 0;
    for (let i = 0; i < PICK_HEIGHTS.length; i++) {
      const height = PICK_HEIGHTS[ascending ? i : PICK_HEIGHTS.length - 1 - i]!;
      const t = this.intersectY(height);
      if (t < 0) continue;
      const cell = this.map.worldToCell(this.temp.x, this.temp.z);
      if (cell < 0) continue;
      const top = this.map.isWater(cell) ? WATER_Y : this.map.cellY(cell);
      // A plane hit below the local top means the ray entered this cell
      // through a cliff wall; the wall is the visible surface, so keep it.
      if (top < height - 0.01) continue;
      return cell;
    }
    return -1;
  }

  screenPointInto(
    x: number,
    y: number,
    z: number,
    width: number,
    height: number,
    out: { x: number; y: number; z: number },
  ): { x: number; y: number; z: number } {
    this.temp.set(x, y, z).project(this.camera);
    out.x = (this.temp.x * 0.5 + 0.5) * width;
    out.y = (-this.temp.y * 0.5 + 0.5) * height;
    out.z = this.temp.z;
    return out;
  }

  /** Approximate screen-space radius of a world-space sphere. */
  screenRadius(
    x: number,
    y: number,
    z: number,
    radius: number,
    height: number,
  ): number {
    const dist = this.camera.position.distanceTo(this.temp.set(x, y, z));
    const worldPerPixel =
      (2 * Math.tan((this.camera.fov * Math.PI) / 360) * dist) / Math.max(1, height);
    return radius / Math.max(0.001, worldPerPixel);
  }
}
