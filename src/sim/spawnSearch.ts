import { DomainId, type BattleMap } from './map';

interface SpawnOccupancy {
  ground: Uint32Array;
  water: Uint32Array;
  reservedGround: Uint32Array;
  reservedWater: Uint32Array;
  buildings: Uint32Array;
}

/**
 * Find the lowest-index free cell around a production structure. Ground and
 * water spawns share the same occupancy rules; air and fallback searches are
 * handled by the caller because they use different movement reservations.
 */
export function findSpawnCellNear(
  map: BattleMap,
  anchor: number,
  domain: DomainId,
  occupancy: SpawnOccupancy,
): number {
  let best = -1;
  const component = map.componentOf(domain, anchor);
  const visit = (cell: number): void => {
    if (map.componentOf(domain, cell) !== component) return;
    if (domain === DomainId.Ground) {
      if (!map.isGroundPassable(cell)) return;
      if (occupancy.ground[cell] !== 0 || occupancy.reservedGround[cell] !== 0) return;
    } else {
      if (!map.isWaterPassable(cell)) return;
      if (occupancy.water[cell] !== 0 || occupancy.reservedWater[cell] !== 0) return;
    }
    if (occupancy.buildings[cell] !== 0) return;
    if (best < 0 || cell < best) best = cell;
  };
  for (let radius = 1; radius <= 14; radius++) {
    best = -1;
    map.forEachInRingCells(anchor, radius, visit);
    if (best >= 0) return best;
  }
  return -1;
}
