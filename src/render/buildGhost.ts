import { Group, Mesh, type Scene } from 'three';
import { BUILDING_DEFS, BUILDING_YAW } from '../sim/defs';
import { WATER_Y, type BattleMap } from '../sim/map';
import { buildingModel } from './models';
import type { MaterialSet } from './assets';

/** Owns the temporary building silhouette shown while placing a structure. */
export class BuildGhost {
  private group: Group | null = null;
  private defId = '';
  private readonly warmups: Mesh[] = [];

  constructor(
    private readonly scene: Scene,
    private readonly materials: MaterialSet,
  ) {
    // The placement materials only appear after the first build-menu preview.
    // Warm their pipelines with the real hull attribute layout during the
    // renderer's shader-compile pass; these proxies never render.
    const firstDef = Object.values(BUILDING_DEFS)[0];
    if (!firstDef) return;
    const model = buildingModel(firstDef.id);
    const geometry = model.foundation ?? Object.values(model.hull)[0];
    if (!geometry) return;
    for (const material of [this.materials.ghostOk, this.materials.ghostBad]) {
      const mesh = new Mesh(geometry, material);
      mesh.name = 'build-ghost-warmup';
      mesh.visible = false;
      this.scene.add(mesh);
      this.warmups.push(mesh);
    }
  }

  show(map: BattleMap, defId: string, cells: number[], valid: boolean): void {
    const anchor = cells[0];
    if (!defId || anchor === undefined) return;
    const ghost = this.ensure(defId);
    const material = valid ? this.materials.ghostOk : this.materials.ghostBad;
    for (const child of ghost.children) (child as Mesh).material = material;
    ghost.position.set(
      map.centerX(anchor),
      (map.isWater(anchor) ? WATER_Y : map.cellY(anchor)) + 0.04,
      map.centerZ(anchor),
    );
    ghost.rotation.set(0, BUILDING_YAW, 0);
    ghost.visible = true;
    // The scene graph is frozen after setup, so moving ghosts must update
    // their world matrices explicitly.
    ghost.updateMatrixWorld(true);
  }

  hide(): void {
    if (this.group) this.group.visible = false;
  }

  clear(): void {
    if (this.group) this.scene.remove(this.group);
    this.group = null;
    this.defId = '';
  }

  dispose(): void {
    this.clear();
    for (const mesh of this.warmups) this.scene.remove(mesh);
    this.warmups.length = 0;
  }

  private ensure(defId: string): Group {
    if (this.group && this.defId === defId) return this.group;
    this.clear();
    const model = buildingModel(defId);
    const group = new Group();
    group.name = 'build-ghost';
    group.scale.setScalar(model.scale);
    for (const geo of Object.values(model.hull)) {
      if (!geo) continue;
      const mesh = new Mesh(geo, this.materials.ghostOk);
      mesh.renderOrder = 9;
      group.add(mesh);
    }
    if (model.foundation) {
      const mesh = new Mesh(model.foundation, this.materials.ghostOk);
      mesh.renderOrder = 9;
      group.add(mesh);
    }
    const off = model.turretOffset ?? { x: 0, y: 0, z: 0 };
    for (const geo of Object.values(model.turret ?? {})) {
      if (!geo) continue;
      const mesh = new Mesh(geo, this.materials.ghostOk);
      mesh.position.set(off.x, off.y, off.z);
      mesh.renderOrder = 9;
      group.add(mesh);
    }
    group.visible = false;
    this.scene.add(group);
    this.group = group;
    this.defId = defId;
    return group;
  }
}
