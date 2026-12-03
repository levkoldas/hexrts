import { BUILDING_DEFS, type BuildingDef } from './defs';
import type { Entity } from './ecs';
import type { BuildingComp } from './components';
import type { BattleMap, PlacementResult } from './map';

interface PlacementContext {
  map: BattleMap;
  buildingAt: Uint32Array;
  groundAt: Uint32Array;
  waterAt: Uint32Array;
  reservedGround: Uint32Array;
  reservedWater: Uint32Array;
  getBuilding: (e: Entity) => BuildingComp | undefined;
  getOwner: (e: Entity) => number;
}

/** Structure placement rules and the reusable reason/result scratch. */
export class PlacementValidator {
  private readonly cells: number[] = [];
  private replace = 0;

  constructor(private readonly context: PlacementContext) {}

  canPlace(defId: string, anchor: number, player = -1, ignoreUnits = false): boolean {
    const def = BUILDING_DEFS[defId];
    return !!def && this.canPlaceDef(def, anchor, player, ignoreUnits);
  }

  /** Definition-keyed fast path used by the AI and spawn placement search. */
  canPlaceDef(
    def: BuildingDef,
    anchor: number,
    player = -1,
    ignoreUnits = false,
  ): boolean {
    return this.reasonFor(def, anchor, player, ignoreUnits) === '';
  }

  check(defId: string, anchor: number, player = -1, ignoreUnits = false): PlacementResult {
    this.cells.length = 0;
    this.replace = 0;
    const def = BUILDING_DEFS[defId];
    const reason = def ? this.reasonFor(def, anchor, player, ignoreUnits) : 'UNKNOWN STRUCTURE';
    return {
      ok: reason === '',
      reason,
      cells: this.cells.slice(),
      ...(this.replace ? { replace: this.replace } : {}),
    };
  }

  private reasonFor(
    def: BuildingDef,
    anchor: number,
    player: number,
    ignoreUnits: boolean,
  ): string {
    const context = this.context;
    const map = context.map;
    const cells = this.cells;
    const buildingAt = context.buildingAt;
    cells.length = 0;
    this.replace = 0;
    if (anchor < 0 || anchor >= map.cellCount) return 'OUT OF BOUNDS';
    let replace = 0;
    if (def.replaces) {
      const existing = buildingAt[anchor]!;
      const building = existing ? context.getBuilding(existing) : undefined;
      const owner = existing ? context.getOwner(existing) : -1;
      if (existing && building?.active && building.defId === def.replaces && owner === player) {
        replace = existing;
      } else if (!def.allowsDirectPlacement) {
        return `REQUIRES COMPLETED ${BUILDING_DEFS[def.replaces]?.name ?? def.replaces}`;
      }
    }
    const reason = map.canPlaceInto(
      anchor,
      def.footprint,
      def.terrain,
      def.extractor === true,
      replace !== 0,
      cells,
    );
    if (reason) return reason;

    for (let i = 0; i < cells.length; i++) {
      const cell = cells[i]!;
      if (!ignoreUnits) {
        if (context.groundAt[cell] !== 0 || context.waterAt[cell] !== 0) return 'UNIT IN THE WAY';
        if (context.reservedGround[cell] !== 0 || context.reservedWater[cell] !== 0) {
          return 'UNIT MOVING THROUGH';
        }
      }
      const occupant = buildingAt[cell]!;
      if (occupant !== 0 && occupant !== replace) return 'OBSTRUCTED';
    }
    if (def.terrain === 'water') {
      let hasLandAccess = false;
      for (let i = 0; i < cells.length; i++) {
        if (map.shoreAccess[cells[i]!] === 1) {
          hasLandAccess = true;
          break;
        }
      }
      if (!hasLandAccess) return 'NO SHORE ACCESS';
    }
    this.replace = replace;
    return '';
  }
}
