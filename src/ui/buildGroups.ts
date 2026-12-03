import { requiredBuilderTier, type BuildingDef } from '../sim/defs';

interface BuildTierGroup {
  tier: 1 | 2 | 3;
  defs: BuildingDef[];
}

/**
 * T2 factories remain tier-2 structures economically and technologically, but
 * T1 constructors can build them. The build palette therefore presents them in
 * the Tier 1 category alongside the rest of the T1-builder-accessible roster.
 */
function buildPaletteTier(def: BuildingDef): 1 | 2 | 3 {
  return def.tier === 2 && requiredBuilderTier(def) === 1 ? 1 : def.tier;
}

/** Group build-palette entries into stable T1/T2/T3 sections. */
export function groupBuildingsByTier(defs: readonly BuildingDef[]): BuildTierGroup[] {
  const groups: BuildTierGroup[] = [
    { tier: 1, defs: [] },
    { tier: 2, defs: [] },
    { tier: 3, defs: [] },
  ];
  for (const def of defs) {
    const target = groups[buildPaletteTier(def) - 1];
    if (target) target.defs.push(def);
  }
  return groups.filter((group) => group.defs.length > 0);
}
