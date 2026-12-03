import {
  AdditiveBlending,
  BatchedMesh,
  BufferGeometry,
  Color,
  DoubleSide,
  DynamicDrawUsage,
  InstancedMesh,
  Matrix4,
  MeshBasicMaterial,
  MeshStandardMaterial,
  Object3D,
  Scene,
  StaticDrawUsage,
} from 'three';
import { lerp, lerpAngle } from '../core/hex';
import { ENTITY_INDEX_MASK, type Entity } from '../sim/ecs';
import type { Game } from '../sim/game';
import { BUILDING_DEFS, TEAM_COLORS, UNIT_DEFS } from '../sim/defs';
import {
  buildingModel,
  unitModel,
  unitVisualFit,
  type ModelDef,
  type RenderPart,
  type UnitVisualFit,
} from './models';
import { DomainId, HEX_SIZE, WATER_Y } from '../sim/map';
import type { GeomSet, MaterialSet } from './assets';
import { hideInstances, setInstanceCount } from './instancing';
import { EntityHandleSet, EntityMap, EntityStampSet } from '../core/entitySets';
import { presentationPosition, type PresentationPosition } from './presentation';

interface BatchInstance {
  mesh: BatchedMesh;
  id: number;
}

const TEAM_COLORS_WHITE = new Color(0xffffff);

function anyCellVisible(cells: readonly number[], visible: Uint8Array | undefined): boolean {
  if (!visible) return false;
  for (let i = 0; i < cells.length; i++) {
    if (visible[cells[i]!] === 1) return true;
  }
  return false;
}

/** World-space turret origin for a hull yaw and authored local mount offset. */
function turretMountPosition(
  out: { x: number; y: number; z: number },
  x: number,
  y: number,
  z: number,
  cos: number,
  sin: number,
  scale: number,
  offset: { x: number; y: number; z: number },
  lengthScale = 1,
  verticalScale = 1,
): void {
  const stretchedZ = offset.z * lengthScale;
  out.x = x + (offset.x * cos + stretchedZ * sin) * scale;
  out.z = z + (-offset.x * sin + stretchedZ * cos) * scale;
  out.y = y + offset.y * verticalScale * scale;
}

function anyCellClaimed(cells: readonly number[], claimed: ReadonlySet<number>): boolean {
  for (let i = 0; i < cells.length; i++) {
    if (claimed.has(cells[i]!)) return true;
  }
  return false;
}

interface BuildingBatchView {
  model: ModelDef;
  fit: UnitVisualFit | undefined;
  hull: BatchInstance[];
  turret: BatchInstance[];
  needsMatrix: boolean;
  visible: boolean;
  lastProgress: number;
  lastTurretYaw: number;
  lastVisualRevision: number;
  /** Last frame interpolated between two ticks; finishes at the tick boundary. */
  interpolating: boolean;
  readonly shadowMatrix: Matrix4;
  shadowValid: boolean;
  readonly ringMatrix: Matrix4;
  ringValid: boolean;
  /** Cached per-cell selection rings for multi-cell unit footprints. */
  readonly ringMatrices: Matrix4[];
  readonly shieldDomeMatrix: Matrix4;
  readonly shieldRingMatrix: Matrix4;
  shieldValid: boolean;
  shieldActive: boolean;
}

/**
 * Static buildings share one BatchedMesh per material across all model
 * definitions. Team-colored geometry has one material-colored batch per team,
 * avoiding per-instance batching colors and their backend-specific state.
 */
class BatchedViews {
  private readonly base: BatchedMesh;
  private readonly emissive: BatchedMesh;
  /** One team batch with per-instance colors; no per-team geometry copies. */
  private readonly team: BatchedMesh;
  private readonly teamColors: ReadonlyMap<number, Color>;
  private readonly geometryIds = new WeakMap<BatchedMesh, WeakMap<BufferGeometry, number>>();
  private readonly unitViews = new EntityMap<BuildingBatchView>();
  private readonly buildingViews = new EntityMap<BuildingBatchView>();
  private readonly materials: Array<{ dispose(): void }> = [];
  private capacityWarned = false;

  constructor(
    private readonly scene: Scene,
    mats: MaterialSet,
    teamMaterial: MeshStandardMaterial,
    capacity: number,
    teamColors: ReadonlyMap<number, Color>,
    models: readonly ModelDef[],
  ) {
    // Team and emissive batches receive only their own geometry subsets. Size
    // each BatchedMesh from that subset instead of the global hull union; the
    // old design paid for the full vertex set and a global 7-part instance
    // capacity in every per-team batch.
    this.teamColors = teamColors;
    const baseGeometries = new Set<BufferGeometry>();
    const emissiveGeometries = new Set<BufferGeometry>();
    const teamGeometries = new Set<BufferGeometry>();
    let baseVertices = 0;
    let emissiveVertices = 0;
    let teamVertices = 0;
    let baseIndices = 0;
    let emissiveIndices = 0;
    let teamIndices = 0;
    let baseParts = 1;
    let emissiveParts = 1;
    let teamParts = 1;
    for (const model of models) {
      let modelBaseParts = model.foundation ? 1 : 0;
      let modelEmissiveParts = 0;
      let modelTeamParts = 0;
      for (const part of [model.hull, model.turret ?? {}]) {
        for (const [renderPart, geo] of Object.entries(part)) {
          if (!geo) continue;
          const typed = renderPart as RenderPart;
          if (typed === 'base') {
            modelBaseParts++;
            if (!baseGeometries.has(geo)) {
              baseGeometries.add(geo);
              baseVertices += geo.getAttribute('position').count;
              baseIndices += geo.index?.count ?? 0;
            }
          } else if (typed === 'team') {
            modelTeamParts++;
            if (!teamGeometries.has(geo)) {
              teamGeometries.add(geo);
              teamVertices += geo.getAttribute('position').count;
              teamIndices += geo.index?.count ?? 0;
            }
          } else {
            modelEmissiveParts++;
            if (!emissiveGeometries.has(geo)) {
              emissiveGeometries.add(geo);
              emissiveVertices += geo.getAttribute('position').count;
              emissiveIndices += geo.index?.count ?? 0;
            }
          }
        }
      }
      if (model.foundation && !baseGeometries.has(model.foundation)) {
        baseGeometries.add(model.foundation);
        baseVertices += model.foundation.getAttribute('position').count;
        baseIndices += model.foundation.index?.count ?? 0;
      }
      if (modelBaseParts > baseParts) baseParts = modelBaseParts;
      if (modelEmissiveParts > emissiveParts) emissiveParts = modelEmissiveParts;
      if (modelTeamParts > teamParts) teamParts = modelTeamParts;
    }
    const make = (
      material: MeshStandardMaterial | MeshBasicMaterial,
      vertexCount: number,
      indexCount: number,
      partsPerEntity: number,
    ): BatchedMesh => {
      this.materials.push(material);
      const mesh = new BatchedMesh(
        // Dynamic matches can exceed the nominal renderer capacity (the
        // 24-player stress scene reached 565 units + 500 structures), so keep
        // a generous per-batch floor while still avoiding the old global
        // seven-part capacity in every team/emissive batch.
        Math.max(4096, capacity * partsPerEntity + 1),
        Math.max(1024, vertexCount + 1024),
        Math.max(1024, indexCount + 1024),
        material,
      );
      // The batch spans the whole map, so its own bounds never cull. Individual
      // instances are culled instead: at tactical zoom most units are offscreen
      // and their vertices/raster work is skipped.
      mesh.frustumCulled = false;
      mesh.sortObjects = false;
      mesh.perObjectFrustumCulled = true;
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      this.scene.add(mesh);
      return mesh;
    };
    this.base = make(mats.unit.base.clone(), baseVertices, baseIndices, baseParts);
    this.emissive = make(mats.unit.emissive.clone(), emissiveVertices, emissiveIndices, emissiveParts);
    const teamMaterialForBatch = teamMaterial.clone();
    teamMaterialForBatch.vertexColors = true;
    teamMaterialForBatch.color.setHex(0xffffff);
    this.team = make(
      teamMaterialForBatch,
      teamVertices,
      teamIndices,
      teamParts,
    );
    for (const model of models) {
      for (const part of [model.hull, model.turret ?? {}]) {
        for (const [renderPart, geo] of Object.entries(part)) {
          if (!geo) continue;
          const typed = renderPart as RenderPart;
          if (typed === 'team') this.addGeometry(this.team, geo);
          else this.addGeometry(typed === 'base' ? this.base : this.emissive, geo);
        }
      }
      if (model.foundation) this.addGeometry(this.base, model.foundation);
    }
    // Empty batches have no attribute layout to compile and would warn during
    // warmup; keep them out of the scene entirely.
    if (teamGeometries.size === 0) this.scene.remove(this.team);
    if (emissiveGeometries.size === 0) this.scene.remove(this.emissive);
    // Initialize the per-instance color texture before shader warmup; otherwise
    // the first team-coloured unit compiles a second program during play.
    const firstTeamGeometry = teamGeometries.values().next().value;
    if (firstTeamGeometry) {
      const placeholder = this.add(this.team, firstTeamGeometry);
      if (placeholder) {
        this.team.setColorAt(placeholder.id, TEAM_COLORS_WHITE);
        this.team.setVisibleAt(placeholder.id, false);
      }
    }
  }

  private addGeometry(mesh: BatchedMesh, geo: BufferGeometry): number {
    let ids = this.geometryIds.get(mesh);
    if (!ids) {
      ids = new WeakMap();
      this.geometryIds.set(mesh, ids);
    }
    let id = ids.get(geo);
    if (id === undefined) {
      id = mesh.addGeometry(geo);
      ids.set(geo, id);
    }
    return id;
  }

  private add(mesh: BatchedMesh, geo: BufferGeometry): BatchInstance | null {
    const geometryId = this.addGeometry(mesh, geo);
    if (mesh.instanceCount >= mesh.maxInstanceCount) {
      if (!this.capacityWarned) {
        this.capacityWarned = true;
        console.warn(
          `render batch instance capacity exhausted (${mesh.maxInstanceCount}); some entity parts are hidden`,
        );
      }
      return null;
    }
    const id = mesh.addInstance(geometryId);
    mesh.setVisibleAt(id, false);
    return { mesh, id };
  }

  private addTeam(geo: BufferGeometry, team: number): BatchInstance | null {
    const instance = this.add(this.team, geo);
    if (instance) {
      this.team.setColorAt(instance.id, this.teamColors.get(team) ?? TEAM_COLORS_WHITE);
    }
    return instance;
  }

  getUnitView(e: Entity): BuildingBatchView | undefined {
    return this.unitViews.get(e);
  }

  getBuildingView(e: Entity): BuildingBatchView | undefined {
    return this.buildingViews.get(e);
  }

  viewForUnit(
    e: Entity,
    model: ModelDef,
    team: number,
    fit?: UnitVisualFit,
  ): BuildingBatchView {
    return this.viewForIn(this.unitViews, e, model, team, fit);
  }

  viewForBuilding(e: Entity, model: ModelDef, team: number): BuildingBatchView {
    return this.viewForIn(this.buildingViews, e, model, team);
  }

  private viewForIn(
    groupViews: EntityMap<BuildingBatchView>,
    e: Entity,
    model: ModelDef,
    team: number,
    fit?: UnitVisualFit,
  ): BuildingBatchView {
    const existing = groupViews.get(e);
    if (existing) return existing;
    const view: BuildingBatchView = {
      model,
      fit,
      hull: [],
      turret: [],
      needsMatrix: true,
      visible: false,
      lastProgress: Number.NaN,
      lastTurretYaw: Number.NaN,
      lastVisualRevision: -1,
      interpolating: false,
      shadowMatrix: new Matrix4(),
      shadowValid: false,
      ringMatrix: new Matrix4(),
      ringValid: false,
      ringMatrices: [],
      shieldDomeMatrix: new Matrix4(),
      shieldRingMatrix: new Matrix4(),
      shieldValid: false,
      shieldActive: false,
    };
    for (const [part, geo] of Object.entries(model.hull)) {
      if (!geo) continue;
      const instance =
        part === 'team'
          ? this.addTeam(geo, team)
          : this.add(part === 'base' ? this.base : this.emissive, geo);
      if (instance) view.hull.push(instance);
    }
    if (model.foundation) {
      const instance = this.add(this.base, model.foundation);
      if (instance) view.hull.push(instance);
    }
    for (const [part, geo] of Object.entries(model.turret ?? {})) {
      if (!geo) continue;
      const instance =
        part === 'team'
          ? this.addTeam(geo, team)
          : this.add(part === 'base' ? this.base : this.emissive, geo);
      if (instance) view.turret.push(instance);
    }
    const displaced = groupViews.set(e, view);
    if (displaced) {
      for (const instance of displaced.hull) instance.mesh.deleteInstance(instance.id);
      for (const instance of displaced.turret) instance.mesh.deleteInstance(instance.id);
    }
    return view;
  }

  show(view: BuildingBatchView, hull: Matrix4 | null, turret: Matrix4 | null): void {
    if (hull) {
      for (const instance of view.hull) {
        instance.mesh.setMatrixAt(instance.id, hull);
      }
      if (turret) {
        for (const instance of view.turret) {
          instance.mesh.setMatrixAt(instance.id, turret);
        }
      }
      view.needsMatrix = false;
    }
    if (!view.visible) {
      for (const instance of view.hull) instance.mesh.setVisibleAt(instance.id, true);
      view.visible = true;
    }
    // Turret visibility is only meaningful when this call is actually
    // applying a new hull/dirty frame. Unchanged frames pass (null, null) and
    // must leave the last visible turret state alone.
    if (hull) {
      for (const instance of view.turret) {
        instance.mesh.setVisibleAt(instance.id, turret !== null);
      }
    }
  }

  hideUnit(e: Entity): boolean {
    return this.hideIn(this.unitViews, e);
  }

  hideBuilding(e: Entity): boolean {
    return this.hideIn(this.buildingViews, e);
  }

  private hideIn(views: EntityMap<BuildingBatchView>, e: Entity): boolean {
    const view = views.get(e);
    if (!view || !view.visible) return false;
    for (const instance of view.hull) instance.mesh.setVisibleAt(instance.id, false);
    for (const instance of view.turret) instance.mesh.setVisibleAt(instance.id, false);
    view.visible = false;
    view.needsMatrix = true;
    return true;
  }

  invalidateSelectionRings(): void {
    for (const e of this.unitViews.all()) this.unitViews.get(e)!.ringValid = false;
    for (const e of this.buildingViews.all()) this.buildingViews.get(e)!.ringValid = false;
  }

  finishUnits(present: EntityStampSet): void {
    this.finishIn(this.unitViews, present);
  }

  finishBuildings(present: EntityStampSet): boolean {
    return this.finishIn(this.buildingViews, present);
  }

  private finishIn(views: EntityMap<BuildingBatchView>, present: EntityStampSet): boolean {
    let changed = false;
    const keys = views.all();
    for (let i = keys.length - 1; i >= 0; i--) {
      const e = keys[i]!;
      if (present.has(e)) continue;
      const view = views.get(e);
      if (!view) continue;
      for (const instance of view.hull) instance.mesh.deleteInstance(instance.id);
      for (const instance of view.turret) instance.mesh.deleteInstance(instance.id);
      views.delete(e);
      changed = true;
    }
    return changed;
  }

  dispose(): void {
    for (const mesh of [this.base, this.emissive, this.team]) {
      this.scene.remove(mesh);
      mesh.dispose();
    }
    for (const material of this.materials) material.dispose();
  }
}

interface ProjectileSet {
  mesh: InstancedMesh;
  count: number;
}

export class EntityViews {
  private readonly batch: BatchedViews;
  private teamColors = new Map<number, Color>();
  private ownerTeam = new Int16Array(0);
  private teamMaterial: MeshStandardMaterial;
  private unitShadowMesh: InstancedMesh;
  private unitRingMesh: InstancedMesh;
  private buildingShadowMesh: InstancedMesh;
  private buildingRingMesh: InstancedMesh;
  private shieldDomeMesh: InstancedMesh;
  private shieldRingMesh: InstancedMesh;
  private lastBuildingUpdate = -Infinity;
  private readonly buildingUpdateInterval = 0.05;
  private lastUnitShadowCount = -1;
  private lastUnitRingCount = -1;
  private lastBuildingShadowCount = -1;
  private lastBuildingRingCount = -1;
  private lastShieldCount = -1;
  private lastVisibilityVersion = -1;
  private lastUnitListLength = -1;
  private lastUnitTail: Entity = 0;
  private lastTick = -1;
  private unitRingUploadDirty = true;
  private readonly presentation: PresentationPosition = { x: 0, y: 0, z: 0 };
  private readonly projectiles: { shell: ProjectileSet; missile: ProjectileSet };
  private projectileMaterials: MeshBasicMaterial[] = [];
  private unitCap = 256;
  private buildingCap = 96;
  private readonly selection = new EntityHandleSet();
  private readonly presentedUnits = new EntityStampSet();
  private readonly presentedBuildings = new EntityStampSet();
  private readonly planGhosts = new EntityMap<BatchInstance[]>();
  private readonly planGhostSeen = new EntityStampSet();
  private readonly claimedPlanCells = new Set<number>();
  private readonly planGhostMaterial: MeshBasicMaterial;
  private readonly planGhostMesh: BatchedMesh;
  private readonly planGhostGeometryIds = new WeakMap<BufferGeometry, number>();
  private planCapacityWarned = false;
  private dummy = new Object3D();
  private hullMatrix = new Matrix4();
  private turretMatrix = new Matrix4();
  private readonly turretMount = { x: 0, y: 0, z: 0 };

  constructor(
    private scene: Scene,
    private game: Game,
    mats: MaterialSet,
    geoms: GeomSet,
  ) {
    const playerCount = this.game.players.length;
    this.unitCap = Math.max(256, Math.ceil(playerCount / 2) * 48);
    this.buildingCap = Math.max(96, Math.ceil(playerCount / 2) * 24);
    const teams = [...new Set(this.game.players.map((p) => p.team))].sort((a, b) => a - b);
    const teamMat = mats.unit.team.clone();
    teamMat.color.setHex(0xffffff);
    teamMat.map = null;
    teamMat.roughness = 0.62;
    teamMat.metalness = 0.08;
    this.teamMaterial = teamMat;
    this.ownerTeam = new Int16Array(playerCount).fill(-1);
    for (const player of this.game.players) this.ownerTeam[player.id] = player.team;
    for (const team of teams) {
      this.teamColors.set(
        team,
        new Color(
          TEAM_COLORS[((team % TEAM_COLORS.length) + TEAM_COLORS.length) % TEAM_COLORS.length],
        ),
      );
    }
    this.planGhostMaterial = new MeshBasicMaterial({
      color: 0x6fb6cf,
      transparent: true,
      opacity: 0.22,
      blending: AdditiveBlending,
      depthWrite: false,
      side: DoubleSide,
    });
    const buildingModels = Object.values(BUILDING_DEFS).map((def) => buildingModel(def.id));
    const unitModels = Object.values(UNIT_DEFS).map((def) => unitModel(def.id));
    let planVertices = 0;
    let planIndices = 0;
    const planGeometries = new Set<BufferGeometry>();
    for (const model of buildingModels) {
      for (const geo of [
        ...Object.values(model.hull),
        ...Object.values(model.turret ?? {}),
        model.foundation,
      ]) {
        if (geo && !planGeometries.has(geo)) {
          planGeometries.add(geo);
          planVertices += geo.getAttribute('position').count;
          planIndices += geo.index?.count ?? 0;
        }
      }
    }
    this.planGhostMesh = new BatchedMesh(
      Math.max(4096, this.buildingCap * 7),
      Math.max(1024, planVertices + 1024),
      Math.max(1024, planIndices + 1024),
      this.planGhostMaterial,
    );
    this.planGhostMesh.name = 'plan-ghost-batch';
    this.planGhostMesh.frustumCulled = false;
    this.planGhostMesh.sortObjects = false;
    this.planGhostMesh.perObjectFrustumCulled = true;
    this.planGhostMesh.matrixAutoUpdate = false;
    this.planGhostMesh.updateMatrix();
    this.planGhostMesh.renderOrder = 8;
    this.planGhostMesh.visible = false;
    // A BatchedMesh only has shader attributes after at least one geometry is
    // registered. Register a representative one now so pipeline warmup and
    // first-use compile see a valid vertex layout; no instance is created, so
    // nothing draws until a real plan is queued.
    const placeholderGeometry = planGeometries.values().next().value;
    if (placeholderGeometry) {
      const geometryId = this.planGhostMesh.addGeometry(placeholderGeometry);
      this.planGhostGeometryIds.set(placeholderGeometry, geometryId);
    }
    this.scene.add(this.planGhostMesh);
    this.batch = new BatchedViews(
      this.scene,
      mats,
      this.teamMaterial,
      this.unitCap + this.buildingCap,
      this.teamColors,
      [...unitModels, ...buildingModels],
    );
    const shadowCap = Math.max(2048, playerCount * 128);
    const ringCap = Math.max(2048, playerCount * 128);
    this.unitShadowMesh = new InstancedMesh(geoms.shadow, mats.shadow, shadowCap);
    this.unitShadowMesh.instanceMatrix.setUsage(DynamicDrawUsage);
    this.unitShadowMesh.frustumCulled = false;
    this.unitShadowMesh.renderOrder = 3;
    hideInstances(this.unitShadowMesh);
    this.buildingShadowMesh = new InstancedMesh(geoms.shadow, mats.shadow, shadowCap);
    this.buildingShadowMesh.instanceMatrix.setUsage(StaticDrawUsage);
    this.buildingShadowMesh.frustumCulled = false;
    this.buildingShadowMesh.renderOrder = 3;
    hideInstances(this.buildingShadowMesh);

    this.unitRingMesh = new InstancedMesh(geoms.selectionRing, mats.selection, ringCap);
    this.unitRingMesh.instanceMatrix.setUsage(DynamicDrawUsage);
    this.unitRingMesh.frustumCulled = false;
    this.unitRingMesh.renderOrder = 4;
    hideInstances(this.unitRingMesh);
    this.buildingRingMesh = new InstancedMesh(geoms.selectionRing, mats.selection, ringCap);
    this.buildingRingMesh.instanceMatrix.setUsage(StaticDrawUsage);
    this.buildingRingMesh.frustumCulled = false;
    this.buildingRingMesh.renderOrder = 4;
    hideInstances(this.buildingRingMesh);
    this.scene.add(
      this.unitShadowMesh,
      this.buildingShadowMesh,
      this.unitRingMesh,
      this.buildingRingMesh,
    );

    this.shieldDomeMesh = new InstancedMesh(
      geoms.shieldDome,
      mats.shieldField,
      this.buildingCap,
    );
    this.shieldDomeMesh.instanceMatrix.setUsage(StaticDrawUsage);
    this.shieldDomeMesh.frustumCulled = false;
    this.shieldDomeMesh.renderOrder = 5;
    hideInstances(this.shieldDomeMesh);
    this.shieldRingMesh = new InstancedMesh(
      geoms.shieldRing,
      mats.shieldRing,
      this.buildingCap,
    );
    this.shieldRingMesh.instanceMatrix.setUsage(StaticDrawUsage);
    this.shieldRingMesh.frustumCulled = false;
    this.shieldRingMesh.renderOrder = 5;
    hideInstances(this.shieldRingMesh);
    this.scene.add(this.shieldDomeMesh, this.shieldRingMesh);

    const shellMat = new MeshBasicMaterial({
      color: 0xffd08a,
      transparent: true,
      opacity: 0.95,
      blending: AdditiveBlending,
      depthWrite: false,
    });
    const projectileCap = Math.max(512, playerCount * 32);
    const shell = new InstancedMesh(geoms.shell, shellMat, projectileCap);
    shell.instanceMatrix.setUsage(DynamicDrawUsage);
    shell.frustumCulled = false;
    const missileMat = new MeshBasicMaterial({
      color: 0xa9f7ff,
      transparent: true,
      opacity: 0.95,
      blending: AdditiveBlending,
      depthWrite: false,
    });
    this.projectileMaterials.push(shellMat, missileMat);
    const missile = new InstancedMesh(geoms.missile, missileMat, projectileCap);
    missile.instanceMatrix.setUsage(DynamicDrawUsage);
    missile.frustumCulled = false;
    this.projectiles = {
      shell: { mesh: shell, count: 0 },
      missile: { mesh: missile, count: 0 },
    };
    hideInstances(shell);
    hideInstances(missile);
    this.scene.add(shell, missile);
  }

  setSelection(ids: Iterable<Entity>): void {
    this.selection.set(ids);
    this.unitRingUploadDirty = true;
    this.lastBuildingUpdate = -Infinity;
    // Rings are cached while an entity is unselected. A unit can move during
    // that time, so selecting it later must rebuild the ring at its new place.
    this.batch.invalidateSelectionRings();
  }

  update(alpha: number, time: number): void {
    const projectileSets = this.projectiles;
    projectileSets.shell.count = 0;
    projectileSets.missile.count = 0;
    this.presentedUnits.begin();
    let shadowCount = 0;
    let ringCount = 0;
    const unitStore = this.game.unitComponents();
    const transformStore = this.game.transformComponents();
    const healthStore = this.game.healthComponents();
    const buildingStore = this.game.buildingComponents();
    const projectileStore = this.game.projectileComponents();
    const local = this.game.localPlayer;
    const restrictVision = local >= 0;
    const localPlayer = local >= 0 ? this.game.players[local] : undefined;
    const localVisible = localPlayer?.visible;
    const visibilityVersion = localPlayer?.visVersion ?? -1;
    const visibilityChanged = visibilityVersion !== this.lastVisibilityVersion;
    this.lastVisibilityVersion = visibilityVersion;
    const tickAdvanced = this.game.tick !== this.lastTick;
    this.lastTick = this.game.tick;
    let unitMatrixDirty = false;
    let unitRingDirty = false;
    // Compact shadow/ring slots only need rewriting when the visible order
    // changes (units created, removed, hidden or revealed), not every frame.
    const units = this.game.units;
    const unitTail = units[units.length - 1] ?? 0;
    let unitSlotLayoutChanged =
      visibilityChanged ||
      units.length !== this.lastUnitListLength ||
      // A death and a spawn between two frames can preserve the length while
      // shifting every later compact slot. The changed tail catches that.
      unitTail !== this.lastUnitTail;
    this.lastUnitListLength = units.length;
    this.lastUnitTail = unitTail;

    for (const e of this.game.units) {
      const index = e & ENTITY_INDEX_MASK;
      const u = unitStore[index];
      const tr = transformStore[index];
      const h = healthStore[index];
      if (!u || !tr || !h || h.hp <= 0) {
        if (h && h.hp <= 0 && this.batch.hideUnit(e)) {
          unitMatrixDirty = true;
          unitSlotLayoutChanged = true;
        }
        continue;
      }
      const owner = u.player;
      if (u.transport !== 0) {
        if (this.batch.hideUnit(e)) {
          unitMatrixDirty = true;
          unitSlotLayoutChanged = true;
        }
        continue;
      }
      this.presentedUnits.add(e);
      if (
        restrictVision &&
        owner !== local &&
        !anyCellVisible(u.cells, localVisible)
      ) {
        if (this.batch.hideUnit(e)) {
          unitMatrixDirty = true;
          unitSlotLayoutChanged = true;
        }
        continue;
      }
      const team = this.ownerTeam[owner] ?? 0;
      let view = this.batch.getUnitView(e);
      let model: ModelDef;
      let fit: UnitVisualFit;
      if (view) {
        model = view.model;
        fit = view.fit!;
      } else {
        model = unitModel(u.def.id);
        fit = unitVisualFit(u.def.id);
        view = this.batch.viewForUnit(e, model, team, fit);
      }
      const isAir = u.domain === DomainId.Air;
      const revisionChanged = u.visualRevision !== view.lastVisualRevision;
      const interpolating =
        tr.x !== tr.px ||
        tr.y !== tr.py ||
        tr.z !== tr.pz ||
        tr.yaw !== tr.pyaw ||
        tr.turretYaw !== tr.pturretYaw;
      // A unit that stops exactly on a tick would otherwise keep the last
      // partial interpolation forever; render the final position once when the
      // tick wraps.
      const finishInterpolation = tickAdvanced && view.interpolating;
      view.interpolating = interpolating;
      if (view.needsMatrix) unitSlotLayoutChanged = true;
      const dirty =
        view.needsMatrix ||
        isAir ||
        u.toCell >= 0 ||
        interpolating ||
        revisionChanged ||
        finishInterpolation;
      const selected = this.selection.has(e);
      if (!dirty && !selected && view.shadowValid) {
        this.batch.show(view, null, null);
        if (shadowCount < this.unitShadowMesh.instanceMatrix.count) {
          if (unitSlotLayoutChanged) {
            this.unitShadowMesh.setMatrixAt(shadowCount, view.shadowMatrix);
          }
          shadowCount++;
        }
        continue;
      }
      const pos = presentationPosition(e, tr, alpha, time, isAir, this.presentation);
      const x = pos.x;
      const y = pos.y;
      const z = pos.z;
      const yaw = lerpAngle(tr.pyaw, tr.yaw, alpha);
      const turretYaw = lerpAngle(tr.pturretYaw, tr.turretYaw, alpha);
      const sinYaw = Math.sin(yaw);
      const cosYaw = Math.cos(yaw);
      const centerX = x + sinYaw * fit.centerOffsetZ;
      const centerZ = z + cosYaw * fit.centerOffsetZ;
      const moving = u.toCell >= 0 || Math.abs(tr.x - tr.px) > 0.001;
      let turretMatrix: Matrix4 | null = null;
      if (dirty) {
        const scale = model.scale;
        this.dummy.position.set(centerX, y, centerZ);
        this.dummy.rotation.set(0, yaw, isAir && moving ? -0.12 : 0, 'YXZ');
        this.dummy.scale.set(scale, scale, scale * fit.lengthScale);
        this.dummy.updateMatrix();
        this.hullMatrix.copy(this.dummy.matrix);
        turretMatrix = null;
        if (model.turret && model.turretOffset && view.turret.length) {
          turretMountPosition(
            this.turretMount,
            centerX,
            y,
            centerZ,
            cosYaw,
            sinYaw,
            scale,
            model.turretOffset,
            fit.lengthScale,
          );
          this.dummy.position.set(this.turretMount.x, this.turretMount.y, this.turretMount.z);
          this.dummy.rotation.set(0, yaw + turretYaw, 0);
          this.dummy.scale.setScalar(scale);
          this.dummy.updateMatrix();
          turretMatrix = this.turretMatrix.copy(this.dummy.matrix);
        }
      }
      const needsMatrix = view.needsMatrix;
      this.batch.show(
        view,
        dirty ? this.hullMatrix : null,
        dirty ? turretMatrix : null,
      );

      const groundY = isAir ? this.groundY(centerX, centerZ) : y;
      // Air bob changes the model Y but not its ground shadow. Only rebuild
      // and re-upload the shadow when its horizontal transform, yaw or scale
      // can actually have changed.
      const shadowDirty =
        needsMatrix ||
        u.toCell >= 0 ||
        tr.x !== tr.px ||
        tr.z !== tr.pz ||
        tr.yaw !== tr.pyaw ||
        revisionChanged ||
        finishInterpolation;
      if (dirty) view.lastVisualRevision = u.visualRevision;
      const shadowWrite = shadowDirty || !view.shadowValid || unitSlotLayoutChanged;
      if (shadowDirty || !view.shadowValid) {
        this.dummy.position.set(centerX, groundY + 0.035, centerZ);
        this.dummy.rotation.set(0, yaw, 0);
        const shadowScale = model.scale * (isAir ? 0.7 : 1) * 1.15;
        this.dummy.scale.set(
          model.hullHalfX * shadowScale,
          1,
          (model.sizeZ / 2) * shadowScale * fit.lengthScale,
        );
        this.dummy.updateMatrix();
        view.shadowMatrix.copy(this.dummy.matrix);
        view.shadowValid = true;
      }
      if (shadowDirty) unitMatrixDirty = true;
      if (shadowCount < this.unitShadowMesh.instanceMatrix.count) {
        if (shadowWrite) this.unitShadowMesh.setMatrixAt(shadowCount, view.shadowMatrix);
        shadowCount++;
      }
      if (selected) {
        if (u.cells.length > 1) {
          const ringWrite =
            dirty || !view.ringValid || unitSlotLayoutChanged || this.unitRingUploadDirty;
          if (dirty || !view.ringValid) {
            unitRingDirty = true;
            const radius = Math.max(0.65, HEX_SIZE * 0.46);
            while (view.ringMatrices.length < u.cells.length) {
              view.ringMatrices.push(new Matrix4());
            }
            for (let i = 0; i < u.cells.length; i++) {
              const cell = u.cells[i]!;
              const cx = this.game.map.centerX(cell);
              const cz = this.game.map.centerZ(cell);
              this.dummy.position.set(cx, this.groundY(cx, cz) + 0.09, cz);
              this.dummy.rotation.set(0, 0, 0);
              this.dummy.scale.set(radius, 1, radius);
              this.dummy.updateMatrix();
              view.ringMatrices[i]!.copy(this.dummy.matrix);
            }
            view.ringValid = true;
          }
          // Show every occupied hex so a tank's two-cell body and heavier
          // vehicles' footprints are legible without overlaying the model.
          for (let i = 0; i < u.cells.length; i++) {
            if (ringCount >= this.unitRingMesh.instanceMatrix.count) break;
            if (ringWrite) {
              this.unitRingMesh.setMatrixAt(ringCount, view.ringMatrices[i]!);
            }
            ringCount++;
          }
        } else if (ringCount < this.unitRingMesh.instanceMatrix.count) {
          const ringWrite =
            dirty || !view.ringValid || unitSlotLayoutChanged || this.unitRingUploadDirty;
          if (dirty || !view.ringValid) {
            unitRingDirty = true;
            const radius = Math.max(0.7, model.radius * model.scale * 0.72);
            this.dummy.position.set(x, groundY + 0.09, z);
            this.dummy.rotation.set(0, 0, 0);
            this.dummy.scale.set(radius, 1, radius);
            this.dummy.updateMatrix();
            view.ringMatrix.copy(this.dummy.matrix);
            view.ringValid = true;
          }
          if (ringWrite) this.unitRingMesh.setMatrixAt(ringCount, view.ringMatrix);
          ringCount++;
        }
      }
    }

    if (time - this.lastBuildingUpdate >= this.buildingUpdateInterval) {
      this.lastBuildingUpdate = time;
      this.presentedBuildings.begin();
      let buildingShadowCount = 0;
      let buildingRingCount = 0;
      let shieldCount = 0;
      let buildingShadowUpload = false;
      let buildingRingUpload = false;
      let shieldUpload = false;
      let buildingLayoutChanged = false;
      for (const e of this.game.buildings) {
        const index = e & ENTITY_INDEX_MASK;
        const b = buildingStore[index];
        const tr = transformStore[index];
        const h = healthStore[index];
        if (!b || !tr || !h || h.hp <= 0) continue;
        const owner = b.player;
        if (!b.active && !b.started) continue;
        this.presentedBuildings.add(e);
        if (
          restrictVision &&
          owner !== local &&
          !anyCellVisible(b.cells, localVisible)
        ) {
          if (this.batch.hideBuilding(e)) buildingLayoutChanged = true;
          continue;
        }
        const team = this.ownerTeam[owner] ?? 0;
        let view = this.batch.getBuildingView(e);
        let model: ModelDef;
        if (view) {
          model = view.model;
        } else {
          model = buildingModel(b.defId);
          view = this.batch.viewForBuilding(e, model, team);
        }
        const x = tr.x;
        const z = tr.z;
        const y = tr.y;
        const grow = b.active ? 1 : 0.18 + 0.82 * b.progress;
        const geometryDirty = view.needsMatrix || b.progress !== view.lastProgress;
        const dirty = geometryDirty || tr.turretYaw !== view.lastTurretYaw;
        let turretMatrix: Matrix4 | null = null;
        if (dirty) {
          const yaw = tr.yaw;
          this.dummy.position.set(x, y, z);
          this.dummy.rotation.set(0, yaw, 0);
          this.dummy.scale.set(model.scale, model.scale * grow, model.scale);
          this.dummy.updateMatrix();
          this.hullMatrix.copy(this.dummy.matrix);
          turretMatrix = null;
          if (model.turret && model.turretOffset && view.turret.length) {
            const cos = Math.cos(yaw);
            const sin = Math.sin(yaw);
            turretMountPosition(
              this.turretMount,
              x,
              y,
              z,
              cos,
              sin,
              model.scale,
              model.turretOffset,
              1,
              grow,
            );
            this.dummy.position.set(this.turretMount.x, this.turretMount.y, this.turretMount.z);
            this.dummy.rotation.set(0, yaw + tr.turretYaw, 0);
            this.dummy.scale.set(model.scale, model.scale * grow, model.scale);
            this.dummy.updateMatrix();
            turretMatrix = this.turretMatrix.copy(this.dummy.matrix);
          }
          view.lastProgress = b.progress;
          view.lastTurretYaw = tr.turretYaw;
          if (geometryDirty) view.shadowValid = false;
        }
        const wasVisible = view.visible;
        this.batch.show(
          view,
          dirty ? this.hullMatrix : null,
          dirty ? turretMatrix : null,
        );
        if (!wasVisible) buildingLayoutChanged = true;
        const shield = b.active ? b.def?.shield : undefined;
        const hasShield = !!shield;
        if (view.shieldActive !== hasShield) {
          view.shieldActive = hasShield;
          view.shieldValid = false;
          shieldUpload = true;
        }
        if (shield) {
          if (!view.shieldValid) {
            const radius = shield.radius;
            this.dummy.position.set(x, y + 0.06, z);
            this.dummy.rotation.set(0, 0, 0);
            this.dummy.scale.set(radius, radius, radius);
            this.dummy.updateMatrix();
            view.shieldDomeMatrix.copy(this.dummy.matrix);
            this.dummy.position.y += 0.02;
            this.dummy.updateMatrix();
            view.shieldRingMatrix.copy(this.dummy.matrix);
            view.shieldValid = true;
            shieldUpload = true;
          }
          if (shieldCount < this.shieldDomeMesh.instanceMatrix.count) {
            this.shieldDomeMesh.setMatrixAt(shieldCount, view.shieldDomeMatrix);
            this.shieldRingMesh.setMatrixAt(shieldCount, view.shieldRingMatrix);
            shieldCount++;
          }
        }
        if (buildingShadowCount < this.buildingShadowMesh.instanceMatrix.count) {
          if (!view.shadowValid) {
            this.dummy.position.set(
              x,
              y + (model.foundationHeight ?? 0) * grow + 0.02,
              z,
            );
            this.dummy.rotation.set(0, 0, 0);
            const sh = model.shadowRadius * model.scale * 0.85;
            this.dummy.scale.set(sh, 1, sh);
            this.dummy.updateMatrix();
            view.shadowMatrix.copy(this.dummy.matrix);
            view.shadowValid = true;
            buildingShadowUpload = true;
          }
          this.buildingShadowMesh.setMatrixAt(buildingShadowCount++, view.shadowMatrix);
        }
        if (this.selection.has(e) && buildingRingCount < this.buildingRingMesh.instanceMatrix.count) {
          if (geometryDirty || !view.ringValid) {
            const radius = Math.max(1.4, model.radius * model.scale * 0.8);
            // The foundation top rises with construction progress. Keep the
            // ring above it instead of burying it inside the opaque pad.
            const ringY = y + (model.foundationHeight ?? 0) * grow + 0.03;
            this.dummy.position.set(x, ringY, z);
            this.dummy.rotation.set(0, 0, 0);
            this.dummy.scale.set(radius, 1, radius);
            this.dummy.updateMatrix();
            view.ringMatrix.copy(this.dummy.matrix);
            view.ringValid = true;
            buildingRingUpload = true;
          }
          this.buildingRingMesh.setMatrixAt(buildingRingCount++, view.ringMatrix);
        }
      }

      if (this.batch.finishBuildings(this.presentedBuildings)) {
        buildingLayoutChanged = true;
      }
      this.syncPlanGhosts();
      buildingShadowUpload ||= buildingShadowCount !== this.lastBuildingShadowCount;
      buildingRingUpload ||= buildingRingCount !== this.lastBuildingRingCount;
      shieldUpload ||= shieldCount !== this.lastShieldCount;
      buildingShadowUpload ||= buildingLayoutChanged;
      buildingRingUpload ||= buildingLayoutChanged;
      shieldUpload ||= buildingLayoutChanged;
      this.lastBuildingShadowCount = buildingShadowCount;
      this.lastBuildingRingCount = buildingRingCount;
      this.lastShieldCount = shieldCount;
      setInstanceCount(this.shieldDomeMesh, shieldCount, shieldUpload);
      setInstanceCount(this.shieldRingMesh, shieldCount, shieldUpload);
      setInstanceCount(this.buildingShadowMesh, buildingShadowCount, buildingShadowUpload);
      setInstanceCount(this.buildingRingMesh, buildingRingCount, buildingRingUpload);
    }

    this.batch.finishUnits(this.presentedUnits);
    const shadowUpload =
      unitMatrixDirty ||
      unitSlotLayoutChanged ||
      shadowCount !== this.lastUnitShadowCount;
    const ringUpload =
      this.unitRingUploadDirty ||
      unitRingDirty ||
      unitSlotLayoutChanged ||
      ringCount !== this.lastUnitRingCount;
    this.lastUnitShadowCount = shadowCount;
    this.lastUnitRingCount = ringCount;
    this.unitRingUploadDirty = false;
    setInstanceCount(this.unitShadowMesh, shadowCount, shadowUpload);
    setInstanceCount(this.unitRingMesh, ringCount, ringUpload);

    // Projectiles.
    for (const e of this.game.projectiles) {
      const index = e & ENTITY_INDEX_MASK;
      const p = projectileStore[index];
      const tr = transformStore[index];
      if (!p || !tr) continue;
      // Bullets are represented by the instant tracer event; their simulated
      // projectile still carries the real travel time and impact.
      if (p.kind === 'bullet') continue;
      const cell = this.game.map.worldToCell(tr.x, tr.z);
      if (cell >= 0 && local >= 0) {
        const me = this.game.players[local];
        const owner = this.game.players[p.owner];
        const sameTeam = owner && me && owner.team === me.team;
        if (!sameTeam && !me?.visible[cell]) continue;
      }
      const set = p.kind === 'missile' ? projectileSets.missile : projectileSets.shell;
      if (set.count >= set.mesh.instanceMatrix.count) continue;
      const x = lerp(tr.px, tr.x, alpha);
      const y = lerp(tr.py, tr.y, alpha);
      const z = lerp(tr.pz, tr.z, alpha);
      const dx = tr.x - tr.px;
      const dy = tr.y - tr.py;
      const dz = tr.z - tr.pz;
      const yaw = Math.atan2(dx, dz);
      const pitch = -Math.atan2(dy, Math.sqrt(dx * dx + dz * dz));
      this.dummy.position.set(x, y, z);
      this.dummy.rotation.set(pitch, yaw, 0, 'YXZ');
      const scale = p.kind === 'missile' ? 1.0 : 0.9;
      this.dummy.scale.setScalar(scale);
      this.dummy.updateMatrix();
      set.mesh.setMatrixAt(set.count, this.dummy.matrix);
      set.count++;
    }
    setInstanceCount(projectileSets.shell.mesh, projectileSets.shell.count);
    setInstanceCount(projectileSets.missile.mesh, projectileSets.missile.count);
  }

  private addPlanInstance(geo: BufferGeometry, matrix: Matrix4): BatchInstance | null {
    let id = this.planGhostGeometryIds.get(geo);
    if (id === undefined) {
      id = this.planGhostMesh.addGeometry(geo);
      this.planGhostGeometryIds.set(geo, id);
    }
    if (this.planGhostMesh.instanceCount >= this.planGhostMesh.maxInstanceCount) {
      if (!this.planCapacityWarned) {
        this.planCapacityWarned = true;
        console.warn('plan ghost instance capacity exhausted; some plans are hidden');
      }
      return null;
    }
    const instanceId = this.planGhostMesh.addInstance(id);
    this.planGhostMesh.setMatrixAt(instanceId, matrix);
    this.planGhostMesh.setVisibleAt(instanceId, true);
    return { mesh: this.planGhostMesh, id: instanceId };
  }

  private syncPlanGhosts(): void {
    if (this.planGhosts.size === 0 && this.game.unstartedSitesView().size === 0) {
      this.planGhostMesh.visible = false;
      return;
    }
    const local = this.game.localPlayer;
    const localTeam = local >= 0 ? this.game.players[local]?.team : undefined;
    const claimedPlanCells = this.claimedPlanCells;
    claimedPlanCells.clear();
    this.planGhostSeen.begin();
    for (const e of this.game.unstartedSitesView()) {
      const b = this.game.getBuilding(e);
      const tr = this.game.getTransform(e);
      if (!b || !tr || b.started || b.active) continue;
      const owner = this.game.getOwner(e);
      if (localTeam === undefined || this.game.players[owner]?.team !== localTeam) continue;
      // Local-team plans stay visible outside current vision so remote queuing
      // and placement have immediate feedback. Only the first plan occupying a
      // footprint is shown; teammates may queue the same site.
      if (anyCellClaimed(b.cells, claimedPlanCells)) continue;
      for (const cell of b.cells) claimedPlanCells.add(cell);
      this.planGhostSeen.add(e);
      if (!this.planGhosts.has(e)) {
        const model = buildingModel(b.defId);
        const instances: BatchInstance[] = [];
        const groupMatrix = new Matrix4();
        const partMatrix = new Matrix4();
        this.dummy.position.set(tr.x, tr.y, tr.z);
        this.dummy.rotation.set(0, tr.yaw, 0);
        this.dummy.scale.setScalar(model.scale);
        this.dummy.updateMatrix();
        groupMatrix.copy(this.dummy.matrix);
        const add = (geo: BufferGeometry, x = 0, y = 0, z = 0): void => {
          this.dummy.position.set(x, y, z);
          this.dummy.rotation.set(0, 0, 0);
          this.dummy.scale.setScalar(1);
          this.dummy.updateMatrix();
          partMatrix.multiplyMatrices(groupMatrix, this.dummy.matrix);
          const instance = this.addPlanInstance(geo, partMatrix);
          if (instance) instances.push(instance);
        };
        for (const geo of Object.values(model.hull)) if (geo) add(geo);
        if (model.foundation) add(model.foundation);
        if (model.turretOffset) {
          for (const geo of Object.values(model.turret ?? {})) {
            if (geo) add(geo, model.turretOffset.x, model.turretOffset.y, model.turretOffset.z);
          }
        }
        const displaced = this.planGhosts.set(e, instances);
        if (displaced) {
          for (const instance of displaced) instance.mesh.deleteInstance(instance.id);
        }
      }
    }
    const ghostKeys = this.planGhosts.all();
    for (let i = ghostKeys.length - 1; i >= 0; i--) {
      const e = ghostKeys[i]!;
      if (this.planGhostSeen.has(e)) continue;
      const instances = this.planGhosts.get(e);
      if (instances) {
        for (const instance of instances) instance.mesh.deleteInstance(instance.id);
      }
      this.planGhosts.delete(e);
    }
    this.planGhostMesh.visible = this.planGhosts.size > 0;
  }

  private groundY(x: number, z: number): number {
    const cell = this.game.map.worldToCell(x, z);
    if (cell < 0) return 0.3;
    if (this.game.map.isWater(cell)) return WATER_Y;
    return this.game.map.cellY(cell);
  }

  dispose(): void {
    this.planGhosts.clear();
    this.scene.remove(this.planGhostMesh);
    this.planGhostMesh.dispose();
    this.planGhostMaterial.dispose();
    this.batch.dispose();
    this.teamMaterial.dispose();
    for (const mat of this.projectileMaterials) mat.dispose();
    this.scene.remove(this.projectiles.shell.mesh, this.projectiles.missile.mesh);
    this.projectiles.shell.mesh.dispose();
    this.projectiles.missile.mesh.dispose();
    this.scene.remove(
      this.unitShadowMesh,
      this.unitRingMesh,
      this.buildingShadowMesh,
      this.buildingRingMesh,
      this.shieldDomeMesh,
      this.shieldRingMesh,
    );
    this.unitShadowMesh.dispose();
    this.unitRingMesh.dispose();
    this.buildingShadowMesh.dispose();
    this.buildingRingMesh.dispose();
    this.shieldDomeMesh.dispose();
    this.shieldRingMesh.dispose();
  }
}
