import type { BattleMap } from './map';

interface CachedMap {
  map: BattleMap;
  seed: number;
  players: number;
  width: number;
  height: number;
}

/**
 * A menu/lobby preview already generates the exact map the match will use.
 * Keep one read-only preview map until a match claims it so deployment does
 * not repeat terrain, road, decoration and component generation.
 *
 * Previews never mutate the map. Claiming it removes the cache entry before
 * the simulation starts mutating dynamic occupancy state.
 */
let cached: CachedMap | null = null;
const claimed = new WeakSet<BattleMap>();

function matches(
  entry: CachedMap | null,
  seed: number,
  players: number,
  width: number,
  height: number,
): entry is CachedMap {
  return (
    !!entry &&
    entry.seed === seed &&
    entry.players === players &&
    entry.width === width &&
    entry.height === height
  );
}

export function rememberPreviewMap(map: BattleMap): void {
  // A menu render may finish after a match has already claimed this exact
  // instance. Re-caching it would let the next match reuse a mutating map.
  if (claimed.has(map)) return;
  cached = {
    map,
    seed: map.seed,
    players: map.playerCount,
    width: map.width,
    height: map.height,
  };
}

/** True while the pristine preview map is still available to claim. */
export function hasPreviewMap(
  seed: number,
  players: number,
  width: number,
  height: number,
): boolean {
  return matches(cached, seed, players, width, height);
}

export function takePreviewMap(
  seed: number,
  players: number,
  width: number,
  height: number,
): BattleMap | undefined {
  const entry = cached;
  if (!matches(entry, seed, players, width, height)) return undefined;
  cached = null;
  claimed.add(entry.map);
  return entry.map;
}

export function clearPreviewMap(): void {
  cached = null;
}
