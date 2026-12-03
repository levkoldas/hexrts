import { BattleMap, TerrainType, type BattleMapSnapshot } from '../sim/map';
import { hasPreviewMap, rememberPreviewMap } from '../sim/mapCache';
import { rememberLandmarks } from '../sim/landmarkCache';
import {
  cancelMapPreview,
  previewWorkerKey,
  releasePreviewWorker,
  setPreviewWorker,
  setPreviewWorkerCancel,
} from './mapPreviewLifecycle';

interface MapPreviewResult {
  seed: number;
  width: number;
  height: number;
  landPercent: number;
  deposits: number;
}

type Rgb = readonly [number, number, number];

const TERRAIN_RGB: Record<number, Rgb> = {
  [TerrainType.DeepWater]: [32, 78, 96],
  [TerrainType.ShallowWater]: [54, 110, 128],
  [TerrainType.Sand]: [150, 142, 120],
  [TerrainType.Grass]: [96, 125, 113],
  [TerrainType.Highland]: [124, 140, 128],
  [TerrainType.Rock]: [114, 130, 133],
  [TerrainType.Road]: [78, 100, 110],
  [TerrainType.Bridge]: [112, 134, 142],
};

const START_COLORS = ['#6fb6cf', '#e37383', '#7a9aa6', '#e8eef0'];
const PREVIEW_PX = 480;
// 480 CSS px at up to 2× DPR is ~3.5 MiB per cached scan; four entries keep
// repeated seed navigation cheap without retaining tens of megabytes.
const PREVIEW_CACHE_LIMIT = 4;

interface CachedPreview {
  canvas: HTMLCanvasElement;
  result: MapPreviewResult;
}

// Seed + player count fully determines the generated map. Menu revisions
// rebuild their DOM, so keep the rendered scan around and blit it instead of
// re-running the generator and terrain fill.
const previewCache = new Map<string, CachedPreview>();
const pendingPreviews = new Map<string, Promise<BattleMap>>();

function cancelStalePreviewWorker(key: string): void {
  const active = previewWorkerKey();
  if (!active || active === key) return;
  cancelMapPreview();
}

function shade(value: number, level: number): number {
  const lift = 0.78 + level * 0.055;
  return Math.max(0, Math.min(255, Math.round(value * lift)));
}

/** Generate off the menu thread, falling back synchronously where workers fail. */
async function generatePreviewMap(seed: number, players: number): Promise<BattleMap> {
  if (typeof Worker === 'undefined') return BattleMap.generate(seed, players);
  const key = `${seed}|${players}`;
  cancelStalePreviewWorker(key);
  let worker: Worker;
  try {
    worker = new Worker(new URL('./mapPreview.worker.ts', import.meta.url), {
      type: 'module',
    });
  } catch {
    // CSP or a browser without module-worker support can reject worker
    // construction synchronously; keep the documented map fallback available.
    return BattleMap.generate(seed, players);
  }
  setPreviewWorker(key, worker, null);
  let previewMap: BattleMap | undefined;
  let pendingLandmarks: Float32Array[] | undefined;
  let snapshotSettled = false;
  let finished = false;
  let cancelRequested = false;
  let timedOut = false;
  let rejectPending: ((error: Error) => void) | null = null;
  let cancelSelf: (() => void) | null = null;
  const finish = (): void => {
    if (finished) return;
    finished = true;
    clearTimeout(timeout);
    worker.terminate();
    releasePreviewWorker(worker);
  };
  const timeout = setTimeout(() => {
    timedOut = true;
    rejectPending?.(new Error('map preview worker timed out'));
    finish();
  }, 60_000);
  cancelSelf = (): void => {
    if (finished) return;
    cancelRequested = true;
    finished = true;
    clearTimeout(timeout);
    worker.terminate();
    releasePreviewWorker(worker);
    rejectPending?.(new Error('preview superseded'));
  };
  setPreviewWorkerCancel(worker, cancelSelf);
  try {
    const snapshot = await new Promise<BattleMapSnapshot>((resolve, reject) => {
      rejectPending = reject;
      worker.onmessage = (
        event: MessageEvent<{ snapshot?: BattleMapSnapshot; landmarks?: Float32Array[]; error?: string }>,
      ): void => {
        const data = event.data;
        if (data.snapshot && !snapshotSettled) {
          snapshotSettled = true;
          resolve(data.snapshot);
          return;
        }
        if (data.landmarks) {
          if (previewMap) rememberLandmarks(previewMap, data.landmarks);
          else pendingLandmarks = data.landmarks;
          finish();
          return;
        }
        if (data.error) {
          if (!snapshotSettled) reject(new Error(data.error));
          else finish();
        }
      };
      worker.onerror = (): void => {
        if (!snapshotSettled) reject(new Error('map preview worker failed'));
        else finish();
      };
      worker.postMessage({ seed, players });
    });
    previewMap = BattleMap.fromSnapshot(snapshot);
    if (pendingLandmarks) {
      rememberLandmarks(previewMap, pendingLandmarks);
      finish();
    }
    return previewMap;
  } catch (error) {
    finish();
    // A stalled worker must not turn into a synchronous generator stall on the
    // render thread; only real worker unavailability falls back inline.
    if (cancelRequested || timedOut) throw error;
    return BattleMap.generate(seed, players);
  }
}

/**
 * Generate the actual battle map for the selected seed/lobby size, then paint
 * a compact topographic scan. Terrain comes from the same generator the match
 * uses, so the preview is an honest look at the sector rather than decoration.
 */
export async function drawMapPreview(
  canvas: HTMLCanvasElement,
  seed: number,
  players: number,
): Promise<MapPreviewResult> {
  const dpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
  const mapKey = `${seed}|${players}`;
  const key = `${mapKey}|${dpr}`;
  cancelStalePreviewWorker(mapKey);
  const cached = previewCache.get(key);
  if (cached) {
    // A cached scan is only as good as its map. If the pristine map was
    // claimed by an earlier match (and is now being mutated), regenerate the
    // preview instead of painting a scan the next match cannot reuse.
    if (hasPreviewMap(seed, players, cached.result.width, cached.result.height)) {
      canvas.width = cached.canvas.width;
      canvas.height = cached.canvas.height;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('2D context unavailable');
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(cached.canvas, 0, 0);
      return cached.result;
    }
    previewCache.delete(key);
  }
  let pending = pendingPreviews.get(mapKey);
  if (!pending) {
    pending = generatePreviewMap(seed, players).finally(() => {
      pendingPreviews.delete(mapKey);
    });
    pendingPreviews.set(mapKey, pending);
  }
  const map = await pending;
  rememberPreviewMap(map);
  const sample = document.createElement('canvas');
  sample.width = map.width;
  sample.height = map.height;
  const sampleCtx = sample.getContext('2d');
  if (!sampleCtx) throw new Error('2D context unavailable');
  const image = sampleCtx.createImageData(map.width, map.height);
  const data = image.data;
  let land = 0;
  for (let cell = 0; cell < map.cellCount; cell++) {
    const water =
      map.terrain[cell] === TerrainType.DeepWater ||
      map.terrain[cell] === TerrainType.ShallowWater;
    if (!water) land++;
    const color = TERRAIN_RGB[map.terrain[cell] ?? TerrainType.Rock] ?? TERRAIN_RGB[TerrainType.Rock]!;
    const level = map.level[cell] ?? 0;
    const offset = cell * 4;
    data[offset] = shade(color[0], level);
    data[offset + 1] = shade(color[1], level);
    data[offset + 2] = shade(color[2], level);
    data[offset + 3] = 255;
  }
  sampleCtx.putImageData(image, 0, 0);

  const px = Math.round(PREVIEW_PX * dpr);
  canvas.width = px;
  canvas.height = px;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2D context unavailable');
  ctx.imageSmoothingEnabled = true;
  ctx.clearRect(0, 0, px, px);
  ctx.drawImage(sample, 0, 0, px, px);

  const cellW = px / map.width;
  const cellH = px / map.height;
  const projectX = (cell: number): number => (map.colOf(cell) + 0.5) * cellW;
  const projectY = (cell: number): number => (map.rowOf(cell) + 0.5) * cellH;

  // Deposits read as a sparse signal-red constellation at menu scale.
  ctx.fillStyle = 'rgba(227, 115, 131, 0.95)';
  for (const cell of map.massSpots) {
    const x = projectX(cell);
    const y = projectY(cell);
    ctx.beginPath();
    ctx.arc(x, y, Math.max(1.4, cellW * 0.72), 0, Math.PI * 2);
    ctx.fill();
  }

  // Spawn points use the faction palette and a small outer bracket.
  map.startSlots.forEach((cell, index) => {
    const x = projectX(cell);
    const y = projectY(cell);
    const color = START_COLORS[index % START_COLORS.length]!;
    const radius = Math.max(7, cellW * 3.6);
    ctx.strokeStyle = color;
    ctx.fillStyle = 'rgba(11, 17, 22, 0.86)';
    ctx.lineWidth = Math.max(1.2, dpr);
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x, y, Math.max(2, radius * 0.32), 0, Math.PI * 2);
    ctx.fill();
  });

  // Subtle edge vignette keeps the scan feeling like a projection surface.
  const vignette = ctx.createRadialGradient(px / 2, px / 2, px * 0.28, px / 2, px / 2, px * 0.72);
  vignette.addColorStop(0, 'rgba(11, 17, 22, 0)');
  vignette.addColorStop(1, 'rgba(11, 17, 22, 0.38)');
  ctx.fillStyle = vignette;
  ctx.fillRect(0, 0, px, px);

  const result: MapPreviewResult = {
    seed,
    width: map.width,
    height: map.height,
    landPercent: Math.round((land / map.cellCount) * 100),
    deposits: map.massSpots.length,
  };
  const snapshot = document.createElement('canvas');
  snapshot.width = px;
  snapshot.height = px;
  const snapshotCtx = snapshot.getContext('2d');
  if (snapshotCtx) {
    snapshotCtx.drawImage(canvas, 0, 0);
    previewCache.set(key, { canvas: snapshot, result });
    if (previewCache.size > PREVIEW_CACHE_LIMIT) {
      const oldest = previewCache.keys().next().value;
      if (oldest !== undefined) previewCache.delete(oldest);
    }
  }
  return result;
}
