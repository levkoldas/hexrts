import {
  BufferGeometry,
  DynamicDrawUsage,
  Group,
  InstancedMesh,
  Material,
  Object3D,
  Scene,
  Sphere,
  Vector3,
} from 'three';
import { BattleMap, HEX_SIZE, WATER_Y } from '../sim/map';
import type { PlayerState } from '../sim/game';
import type { GeomSet, MaterialSet } from './assets';
import { setInstanceCount } from './instancing';

const FOG_CHUNK_SIZE = 64;

/**
 * One instanced layer (hidden or seen) for a chunk.
 *
 * Instance slot = cell index within the chunk. Slots are stable, so a single
 * visibility change uploads one 16-float matrix range instead of compacting the
 * whole layer. Inactive slots hold a zero matrix, which rasterizes nothing.
 */
interface FogLayer {
  mesh: InstancedMesh<BufferGeometry, Material>;
  matrices: Float32Array;
  active: Uint8Array;
  count: number;
  maxSlot: number;
  dirtyMin: number;
  dirtyMax: number;
}

interface FogChunk {
  cells: number[];
  /** Packed local-instance matrices, 16 floats per chunk cell. */
  matrices: Float32Array;
  /** 0 = unexplored/hidden, 1 = explored/seen, 2 = currently visible. */
  state: Uint8Array;
  hidden: FogLayer;
  seen: FogLayer;
}

/**
 * Fog of war: two instanced hex overlays (exact per-cell geometry) per chunk.
 *
 * The overlays are used at every zoom level. A previous strategic-zoom LOD
 * swapped them for a map-wide CanvasTexture decal, but its full repaint built a
 * Path2D with one hex per explored cell and stalled the frame for seconds once
 * exploration grew. Dropping the LOD removes that hitch and keeps the exact
 * per-cell fog shape at strategic range.
 *
 * Stable instance slots keep one visibility change to a single 16-float matrix
 * upload instead of compacting the whole layer.
 */
export function mergedInstanceUpdateRange(
  dirtyMin: number,
  dirtyMax: number,
  pending: ReadonlyArray<{ start: number; count: number }>,
): { start: number; count: number } | null {
  let start = Infinity;
  let end = -1;
  if (dirtyMax >= dirtyMin) {
    start = dirtyMin * 16;
    end = (dirtyMax + 1) * 16;
  }
  for (const range of pending) {
    if (range.count <= 0) continue;
    start = Math.min(start, range.start);
    end = Math.max(end, range.start + range.count);
  }
  return end > start ? { start, count: end - start } : null;
}

export class FogView {
  private readonly chunks: FogChunk[] = [];
  private readonly touchedChunks = new Set<FogChunk>();
  private readonly cellChunk: Int32Array;
  private readonly cellSlot: Int32Array;
  private dummy = new Object3D();
  private lastVisibilityRevision = -1;
  private needsFullSync = true;
  private map: BattleMap;
  private readonly prevVisible: Uint8Array;
  private readonly prevExplored: Uint8Array;
  private readonly changedBuf: number[] = [];
  private readonly wordViews = new WeakMap<Uint8Array, Uint32Array>();
  readonly group = new Group();

  constructor(scene: Scene, map: BattleMap, mats: MaterialSet, geoms: GeomSet) {
    this.map = map;
    this.prevVisible = new Uint8Array(map.cellCount);
    this.prevExplored = new Uint8Array(map.cellCount);
    this.cellChunk = new Int32Array(map.cellCount).fill(-1);
    this.cellSlot = new Int32Array(map.cellCount).fill(-1);
    this.group.name = 'fog';
    const chunkCols = Math.ceil(map.width / FOG_CHUNK_SIZE);
    for (let chunkRow = 0; chunkRow * FOG_CHUNK_SIZE < map.height; chunkRow++) {
      for (let chunkCol = 0; chunkCol < chunkCols; chunkCol++) {
        const cells: number[] = [];
        const rowEnd = Math.min(map.height, (chunkRow + 1) * FOG_CHUNK_SIZE);
        const colEnd = Math.min(map.width, (chunkCol + 1) * FOG_CHUNK_SIZE);
        for (let row = chunkRow * FOG_CHUNK_SIZE; row < rowEnd; row++) {
          for (let col = chunkCol * FOG_CHUNK_SIZE; col < colEnd; col++) {
            cells.push(row * map.width + col);
          }
        }
        const makeLayer = (material: Material, name: string): FogLayer => {
          const mesh = new InstancedMesh(geoms.hexPlaneUnit, material, cells.length);
          mesh.name = name;
          mesh.frustumCulled = true;
          mesh.instanceMatrix.setUsage(DynamicDrawUsage);
          mesh.matrixAutoUpdate = false;
          mesh.updateMatrix();
          mesh.renderOrder = 7;
          mesh.visible = false;
          mesh.count = 0;
          // Stable slots below the highest active one are drawn. Zero them up
          // front so never-activated slots collapse instead of drawing an
          // identity-matrix hex at the world origin.
          const matrices = mesh.instanceMatrix.array as Float32Array;
          matrices.fill(0);
          mesh.instanceMatrix.needsUpdate = true;
          return {
            mesh,
            matrices,
            active: new Uint8Array(cells.length),
            count: 0,
            maxSlot: -1,
            dirtyMin: Infinity,
            dirtyMax: -1,
          };
        };
        const hidden = makeLayer(mats.fogHidden, `fog-hidden-${this.chunks.length}`);
        const seen = makeLayer(mats.fogSeen, `fog-seen-${this.chunks.length}`);
        const matrices = new Float32Array(cells.length * 16);
        const H = HEX_SIZE * 1.015;
        let minX = Infinity;
        let maxX = -Infinity;
        let minY = Infinity;
        let maxY = -Infinity;
        let minZ = Infinity;
        let maxZ = -Infinity;
        for (let i = 0; i < cells.length; i++) {
          const cell = cells[i]!;
          const x = map.centerX(cell);
          const z = map.centerZ(cell);
          const y = map.isWater(cell) ? WATER_Y + 0.3 : map.cellY(cell) + 0.24;
          this.dummy.position.set(x, y, z);
          this.dummy.rotation.set(0, 0, 0);
          this.dummy.scale.set(H, 1, H);
          this.dummy.updateMatrix();
          matrices.set(this.dummy.matrix.elements, i * 16);
          minX = Math.min(minX, x);
          maxX = Math.max(maxX, x);
          minY = Math.min(minY, y);
          maxY = Math.max(maxY, y);
          minZ = Math.min(minZ, z);
          maxZ = Math.max(maxZ, z);
        }
        const bounds = new Sphere(
          new Vector3((minX + maxX) * 0.5, (minY + maxY) * 0.5, (minZ + maxZ) * 0.5),
          Math.hypot(maxX - minX, maxY - minY, maxZ - minZ) * 0.5 + H,
        );
        hidden.mesh.boundingSphere = bounds;
        seen.mesh.boundingSphere = bounds;
        const chunk: FogChunk = {
          cells,
          matrices,
          state: new Uint8Array(cells.length).fill(255),
          hidden,
          seen,
        };
        for (let i = 0; i < cells.length; i++) {
          const cell = cells[i]!;
          this.cellChunk[cell] = this.chunks.length;
          this.cellSlot[cell] = i;
        }
        this.chunks.push(chunk);
        this.group.add(hidden.mesh, seen.mesh);
      }
    }
    scene.add(this.group);
  }

  update(player: PlayerState | undefined, force = false): void {
    if (!player) {
      this.group.visible = false;
      return;
    }
    this.group.visible = true;
    this.updateNear(player, force);
  }

  private updateNear(player: PlayerState, force: boolean): void {
    if (force || this.needsFullSync || this.lastVisibilityRevision === -1) {
      this.needsFullSync = false;
      this.syncAllCells(player);
      this.lastVisibilityRevision = player.visVersion;
      return;
    }
    if (player.visVersion === this.lastVisibilityRevision) return;
    this.lastVisibilityRevision = player.visVersion;
    this.collectChanged(player);
    if (!this.changedBuf.length) return;
    this.syncChangedChunks(player);
    this.commitPrev(player);
  }

  private wordsFor(mask: Uint8Array): Uint32Array {
    let view = this.wordViews.get(mask);
    if (!view || view.length !== mask.length >> 2) {
      view = new Uint32Array(mask.buffer, mask.byteOffset, mask.length >> 2);
      this.wordViews.set(mask, view);
    }
    return view;
  }

  private setLayerSlot(chunk: FogChunk, layer: FogLayer, index: number, active: boolean): void {
    if (layer.active[index] === (active ? 1 : 0)) return;
    const offset = index * 16;
    if (active) {
      layer.active[index] = 1;
      layer.count++;
      if (index > layer.maxSlot) layer.maxSlot = index;
      const source = chunk.matrices;
      for (let i = 0; i < 16; i++) layer.matrices[offset + i] = source[offset + i]!;
    } else {
      layer.active[index] = 0;
      layer.count--;
      layer.matrices.fill(0, offset, offset + 16);
      if (index === layer.maxSlot) {
        let slot = index;
        while (slot >= 0 && !layer.active[slot]) slot--;
        layer.maxSlot = slot;
      }
    }
    if (index < layer.dirtyMin) layer.dirtyMin = index;
    if (index > layer.dirtyMax) layer.dirtyMax = index;
  }

  private syncCell(chunk: FogChunk, index: number, cell: number, player: PlayerState): void {
    const next = player.visible[cell] ? 2 : player.explored[cell] ? 1 : 0;
    const previous = chunk.state[index]!;
    if (previous === next) return;
    if (previous === 0) this.setLayerSlot(chunk, chunk.hidden, index, false);
    else if (previous === 1) this.setLayerSlot(chunk, chunk.seen, index, false);
    if (next === 0) this.setLayerSlot(chunk, chunk.hidden, index, true);
    else if (next === 1) this.setLayerSlot(chunk, chunk.seen, index, true);
    chunk.state[index] = next;
  }

  private uploadLayer(layer: FogLayer): void {
    const attributes = layer.mesh.instanceMatrix;
    const merged = mergedInstanceUpdateRange(
      layer.dirtyMin,
      layer.dirtyMax,
      attributes.updateRanges,
    );
    attributes.clearUpdateRanges();
    if (!merged) return;
    attributes.addUpdateRange(merged.start, merged.count);
    attributes.needsUpdate = true;
  }

  private finalizeLayer(layer: FogLayer): void {
    if (layer.count === 0) {
      setInstanceCount(layer.mesh, 0, false);
      // Keep the dirty range pending. If this layer is repopulated later,
      // uploadLayer must also flush the zeroed slots below the new active
      // slot; otherwise the GPU keeps their old visible hex matrices.
      return;
    }
    setInstanceCount(layer.mesh, layer.maxSlot + 1, false);
    this.uploadLayer(layer);
    layer.dirtyMin = Infinity;
    layer.dirtyMax = -1;
  }

  private finalizeChunk(chunk: FogChunk): void {
    this.finalizeLayer(chunk.hidden);
    this.finalizeLayer(chunk.seen);
  }

  private applyChunkVisibility(chunk: FogChunk): void {
    const showHidden = chunk.hidden.count > 0;
    const showSeen = chunk.seen.count > 0;
    if (chunk.hidden.mesh.visible !== showHidden) chunk.hidden.mesh.visible = showHidden;
    if (chunk.seen.mesh.visible !== showSeen) chunk.seen.mesh.visible = showSeen;
  }

  private syncAllCells(player: PlayerState): void {
    this.prevVisible.set(player.visible);
    this.prevExplored.set(player.explored);
    for (const chunk of this.chunks) {
      for (let i = 0; i < chunk.cells.length; i++) {
        this.syncCell(chunk, i, chunk.cells[i]!, player);
      }
      this.finalizeChunk(chunk);
      this.applyChunkVisibility(chunk);
    }
  }

  /** Diff the player masks against the last synced state. */
  private collectChanged(player: PlayerState): void {
    const changed = this.changedBuf;
    changed.length = 0;
    const count = this.map.cellCount;
    if ((count & 3) === 0) {
      const currentVisible = this.wordsFor(player.visible);
      const currentExplored = this.wordsFor(player.explored);
      const previousVisible = this.wordsFor(this.prevVisible);
      const previousExplored = this.wordsFor(this.prevExplored);
      for (let word = 0; word < currentVisible.length; word++) {
        const diff =
          (currentVisible[word]! ^ previousVisible[word]!) |
          (currentExplored[word]! ^ previousExplored[word]!);
        if (diff === 0) continue;
        const base = word * 4;
        for (let offset = 0; offset < 4; offset++) {
          const cell = base + offset;
          if (
            player.visible[cell] !== this.prevVisible[cell] ||
            player.explored[cell] !== this.prevExplored[cell]
          ) {
            changed.push(cell);
          }
        }
      }
    } else {
      for (let cell = 0; cell < count; cell++) {
        if (
          player.visible[cell] !== this.prevVisible[cell] ||
          player.explored[cell] !== this.prevExplored[cell]
        ) {
          changed.push(cell);
        }
      }
    }
  }

  private syncChangedChunks(player: PlayerState): void {
    this.touchedChunks.clear();
    for (const cell of this.changedBuf) {
      const chunk = this.cellChunk[cell]!;
      if (chunk >= 0) {
        const fogChunk = this.chunks[chunk]!;
        this.syncCell(fogChunk, this.cellSlot[cell]!, cell, player);
        this.touchedChunks.add(fogChunk);
      }
    }
    for (const chunk of this.touchedChunks) {
      this.finalizeChunk(chunk);
      this.applyChunkVisibility(chunk);
    }
    this.touchedChunks.clear();
  }

  private commitPrev(player: PlayerState): void {
    for (const cell of this.changedBuf) {
      this.prevVisible[cell] = player.visible[cell]!;
      this.prevExplored[cell] = player.explored[cell]!;
    }
  }

  dispose(scene: Scene): void {
    scene.remove(this.group);
    for (const chunk of this.chunks) {
      chunk.hidden.mesh.dispose();
      chunk.seen.mesh.dispose();
    }
    this.chunks.length = 0;
  }
}
