import { ENTITY_INDEX_MASK, type Entity } from '../sim/ecs';
import type { Game } from '../sim/game';
import type { Transform } from '../sim/components';
import { lerpAngle } from '../core/hex';
import { DomainId } from '../sim/map';
import { buildingModel, unitModel, unitVisualFit } from './models';
import { presentationPosition, type PresentationPosition } from './presentation';
import type { CameraRig } from './camera';

/** Screen-space picking and projection against the current camera and game. */
export class ScenePicking {
  private readonly presentation: PresentationPosition = { x: 0, y: 0, z: 0 };
  private readonly screenScratch = { x: 0, y: 0, z: 0 };
  private pickGame: Game | null = null;
  private pickBest = 0;
  private pickBestScore = Infinity;
  private pickX = 0;
  private pickY = 0;
  private pickWidth = 0;
  private pickHeight = 0;
  private pickAlpha = 0;
  private pickTime = 0;
  private pickLocal = -1;
  private pickIncludeEnemies = false;

  constructor(
    private readonly cameraRig: CameraRig,
    private readonly width: () => number,
    private readonly height: () => number,
    private readonly game: () => Game | null,
    private readonly alpha: () => number,
    private readonly time: () => number,
  ) {}

  cellAtScreen(clientX: number, clientY: number): number {
    return this.cameraRig.cellAtScreen(clientX, clientY, this.width(), this.height());
  }

  entityAtScreen(clientX: number, clientY: number, includeEnemies = false): Entity {
    const game = this.game();
    if (!game) return 0;
    this.pickGame = game;
    this.pickX = clientX;
    this.pickY = clientY;
    this.pickWidth = this.width();
    this.pickHeight = this.height();
    this.pickAlpha = this.alpha();
    this.pickTime = this.time();
    this.pickLocal = game.localPlayer;
    this.pickIncludeEnemies = includeEnemies;
    this.pickBest = 0;
    this.pickBestScore = Infinity;

    const local = this.pickLocal;
    const unitStore = game.unitComponents();
    const buildingStore = game.buildingComponents();
    const transformStore = game.transformComponents();
    for (const e of game.units) {
      const index = e & ENTITY_INDEX_MASK;
      const u = unitStore[index];
      const tr = transformStore[index];
      if (!u || u.transport !== 0 || !tr) continue;
      if (!includeEnemies && local >= 0 && u.player !== local) continue;
      const model = unitModel(u.def.id);
      const fit = unitVisualFit(u.def.id);
      this.consider(
        e,
        u.player,
        tr,
        u.domain === DomainId.Air,
        false,
        // The footprint length is the authoritative longitudinal bound; the
        // model's full AABB diagonal would make empty ground clickable.
        Math.max(model.hullHalfX * model.scale, fit.targetLength * 0.5),
        model.height * model.scale,
        fit.centerOffsetZ,
      );
    }
    for (const e of game.buildings) {
      const index = e & ENTITY_INDEX_MASK;
      const b = buildingStore[index];
      const tr = transformStore[index];
      if (!b || !tr || (!b.active && !b.started)) continue;
      if (!includeEnemies && local >= 0 && b.player !== local) continue;
      const model = buildingModel(b.defId);
      const grow = b.active ? 1 : 0.18 + 0.82 * b.progress;
      this.consider(
        e,
        b.player,
        tr,
        false,
        true,
        model.radius * model.scale * 0.8,
        model.height * model.scale * grow,
      );
    }
    this.pickGame = null;
    return this.pickBest;
  }

  /**
   * Score one candidate against the pick ray's screen point. Shared per call
   * state lives on the instance so pointer events do not allocate a closure.
   */
  private consider(
    e: Entity,
    owner: number,
    tr: Transform,
    isAir: boolean,
    isBuilding: boolean,
    worldRadius: number,
    height: number,
    centerOffsetZ = 0,
  ): void {
    const game = this.pickGame;
    if (!game) return;
    if (owner < 0) return;
    const includeEnemies = this.pickIncludeEnemies;
    const local = this.pickLocal;
    if (!includeEnemies && owner !== local) return;
    if (local >= 0 && owner !== local && !game.isVisibleTo(local, e)) return;
    const alpha = this.pickAlpha;
    const pos = presentationPosition(
      e,
      tr,
      alpha,
      this.pickTime,
      isAir,
      this.presentation,
    );
    const yaw = lerpAngle(tr.pyaw, tr.yaw, alpha);
    const px = pos.x + Math.sin(yaw) * centerOffsetZ;
    const pz = pos.z + Math.cos(yaw) * centerOffsetZ;
    const y = pos.y + Math.min(4.5, height * 0.45);
    const p = this.cameraRig.screenPointInto(
      px,
      y,
      pz,
      this.pickWidth,
      this.pickHeight,
      this.screenScratch,
    );
    if (p.z < -1 || p.z > 1) return;
    const r = this.cameraRig.screenRadius(
      px,
      y,
      pz,
      Math.max(1.1, worldRadius),
      this.pickHeight,
    );
    const dx = this.pickX - p.x;
    const dy = this.pickY - p.y;
    const d = Math.sqrt(dx * dx + dy * dy);
    if (d > r + 10) return;
    const score = d - r * 0.35 + (isBuilding ? 6 : 0);
    if (score < this.pickBestScore) {
      this.pickBestScore = score;
      this.pickBest = e;
    }
  }

  worldScreenPositionInto(
    x: number,
    y: number,
    z: number,
    out: { x: number; y: number; z: number },
  ): boolean {
    const p = this.cameraRig.screenPointInto(x, y, z, this.width(), this.height(), out);
    return p.z >= -1 && p.z <= 1;
  }

  entityScreenPositionInto(
    e: Entity,
    out: { x: number; y: number; z: number },
  ): boolean {
    const game = this.game();
    if (!game) return false;
    const tr = game.getTransform(e);
    if (!tr) return false;
    const u = game.getUnit(e);
    if (u?.transport) return false;
    const b = game.getBuilding(e);
    const model = u ? unitModel(u.def.id) : b ? buildingModel(b.defId) : null;
    const height = model ? model.height * model.scale : 2;
    const alpha = this.alpha();
    const pos = presentationPosition(
      e,
      tr,
      alpha,
      this.time(),
      u?.domain === DomainId.Air,
      this.presentation,
    );
    let px = pos.x;
    let pz = pos.z;
    if (u) {
      const fit = unitVisualFit(u.def.id);
      const yaw = lerpAngle(tr.pyaw, tr.yaw, alpha);
      px += Math.sin(yaw) * fit.centerOffsetZ;
      pz += Math.cos(yaw) * fit.centerOffsetZ;
    }
    const p = this.cameraRig.screenPointInto(
      px,
      pos.y + Math.min(4.5, height * 0.45),
      pz,
      this.width(),
      this.height(),
      out,
    );
    return p.z >= -1 && p.z <= 1;
  }

  entityScreenPosition(e: Entity): { x: number; y: number; z: number } | null {
    const out = { x: 0, y: 0, z: 0 };
    return this.entityScreenPositionInto(e, out) ? out : null;
  }
}
