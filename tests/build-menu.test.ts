import { describe, expect, it } from 'vitest';
import { BUILDABLE_BUILDINGS, BUILDING_DEFS, type BuildingDef } from '../src/sim/defs';
import { groupBuildingsByTier } from '../src/ui/buildGroups';

describe('constructor build palette tiers', () => {
  it('splits every buildable structure into one tier group', () => {
    const defs = BUILDABLE_BUILDINGS.map((id) => BUILDING_DEFS[id]).filter(
      (def): def is BuildingDef => !!def,
    );
    const groups = groupBuildingsByTier(defs);
    expect(groups.map((group) => group.tier)).toEqual([1, 2, 3]);
    expect(groups.flatMap((group) => group.defs).map((def) => def.id).sort()).toEqual(
      Object.keys(BUILDING_DEFS).sort(),
    );
    const tier1 = groups.find((group) => group.tier === 1)!.defs.map((def) => def.id);
    const tier2 = groups.find((group) => group.tier === 2)!.defs.map((def) => def.id);
    expect(tier1).toContain('factory');
    expect(tier1).toEqual(
      expect.arrayContaining(['factory2', 'airpad2', 'navalyard2']),
    );
    expect(tier2).toEqual(expect.arrayContaining(['mex2', 'shield2']));
    expect(groups.find((group) => group.tier === 3)!.defs.map((def) => def.id)).toEqual([
      'gantry',
    ]);
  });
});
