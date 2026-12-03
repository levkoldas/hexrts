import { describe, expect, it } from 'vitest';
import type { BufferGeometry } from 'three';
import { BUILDING_DEFS, UNIT_DEFS } from '../src/sim/defs';
import { buildingModel, unitModel, type ModelDef } from '../src/render/models';

function layout(geometry: BufferGeometry): string {
  return Object.entries(geometry.attributes)
    .map(([name, attribute]) => `${name}:${attribute.itemSize}:${attribute.normalized ? 1 : 0}`)
    .sort()
    .join('|');
}

function geometries(model: ModelDef): BufferGeometry[] {
  const out: BufferGeometry[] = [];
  for (const geo of Object.values(model.hull)) if (geo) out.push(geo);
  for (const geo of Object.values(model.turret ?? {})) if (geo) out.push(geo);
  if (model.foundation) out.push(model.foundation);
  return out;
}

describe('batched model geometry layouts', () => {
  it('keeps every building part compatible with the plan-ghost batch', () => {
    for (const def of Object.values(BUILDING_DEFS)) {
      const all = geometries(buildingModel(def.id));
      expect(all.length, def.id).toBeGreaterThan(0);
      const expected = layout(all[0]!);
      for (const geometry of all) {
        expect(layout(geometry), def.id).toBe(expected);
      }
    }
  });

  it('keeps unit parts compatible within their material batches', () => {
    for (const def of Object.values(UNIT_DEFS)) {
      const all = geometries(unitModel(def.id));
      const expected = layout(all[0]!);
      for (const geometry of all) {
        expect(layout(geometry), def.id).toBe(expected);
      }
    }
  });
});
