import { fnv1a } from '../core/rng';
import type { BattleMap } from './map';

const LANDMARK_CACHE = new Map<string, Float32Array[]>();
const MAX_CACHED_LANDMARKS = 2;

/**
 * Landmark fields depend on the static passability graph, which a snapshot can
 * reconstruct with terrain that does not match the local generator for the
 * same seed. Include a content hash so a hand-built or modified snapshot can
 * never consume fields computed for another terrain.
 */
function landmarkKey(map: BattleMap): string {
  let hash = 0x811c9dc5;
  // ALT is a shortest-path field over this exact static ground graph. Hash
  // every graph-affecting field conservatively: a snapshot may carry custom
  // terrain/step tables, so even a visually different terrain must not reuse
  // fields computed for another map object.
  for (let cell = 0; cell < map.cellCount; cell++) {
    hash = fnv1a(hash, map.level[cell]!);
    hash = fnv1a(hash, map.terrain[cell]!);
    hash = fnv1a(hash, map.groundBlocked[cell]!);
    hash = fnv1a(hash, map.waterBlocked[cell]!);
    hash = fnv1a(hash, map.groundStepMask[cell]!);
    hash = fnv1a(hash, Math.round(map.groundCostTable[cell]! * 1000));
    hash = fnv1a(hash, map.neighborCount[cell]!);
  }
  for (let i = 0; i < map.neighborCells.length; i++) {
    hash = fnv1a(hash, map.neighborCells[i]!);
  }
  return `${map.seed}|${map.playerCount}|${map.width}|${map.height}|${hash.toString(36)}`;
}

/** Hand precomputed ALT fields to the next Pathfinder built for this map. */
export function rememberLandmarks(map: BattleMap, landmarks: readonly Float32Array[]): void {
  if (landmarks.length !== 6) return;
  for (const field of landmarks) {
    if (field.length !== map.cellCount) return;
  }
  const key = landmarkKey(map);
  LANDMARK_CACHE.delete(key);
  LANDMARK_CACHE.set(key, landmarks.map((field) => field));
  while (LANDMARK_CACHE.size > MAX_CACHED_LANDMARKS) {
    const oldest = LANDMARK_CACHE.keys().next().value;
    if (oldest === undefined) break;
    LANDMARK_CACHE.delete(oldest);
  }
}

export function takeLandmarks(map: BattleMap): Float32Array[] | undefined {
  const key = landmarkKey(map);
  const landmarks = LANDMARK_CACHE.get(key);
  if (!landmarks) return undefined;
  LANDMARK_CACHE.delete(key);
  return landmarks;
}
