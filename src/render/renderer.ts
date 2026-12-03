import {
  DirectionalLight,
  FogExp2,
  HemisphereLight,
  InstancedMesh,
  Object3D,
  Scene,
  Texture,
  WebGLRenderer,
} from 'three';
import type { WebGPURenderer } from 'three/webgpu';
import type { Entity } from '../sim/ecs';
import type { Game } from '../sim/game';
import { HEX_SIZE, WATER_Y } from '../sim/map';
import { CameraRig } from './camera';
import { Effects } from './effects';
import { EntityViews } from './entities';
import { BuildGhost } from './buildGhost';
import { RendererBackend } from './rendererBackend';
import { ScenePicking } from './scenePicking';
import { FogView } from './fog';
import { createTerrain, type TerrainView } from './terrain';
import {
  createGeometries,
  createMaterials,
  disposeGeometries,
  disposeMaterials,
  type GeomSet,
  type MaterialSet,
} from './assets';
import { skyTexture } from './textures';
import { hideInstances, setInstanceCount } from './instancing';
import { EntityHandleSet } from '../core/entitySets';

export class SceneRenderer {
  readonly scene = new Scene();
  readonly cameraRig: CameraRig;
  readonly materials: MaterialSet;
  readonly geometries: GeomSet;
  game: Game | null = null;
  private readonly backend: RendererBackend;
  private terrain: TerrainView | null = null;
  private entities: EntityViews | null = null;
  private fog: FogView | null = null;
  private effects: Effects | null = null;
  private hoverCellMesh: InstancedMesh;
  private readonly buildGhost: BuildGhost;
  private ghostDummy = new Object3D();
  private readonly selectionMask = new EntityHandleSet();
  private presentationAlpha = 1;
  private presentationTime = 0;
  private readonly picking: ScenePicking;
  /** Set by App to surface GPU loss/restore without blocking simulation. */
  onFatalError: ((message: string) => void) | null = null;

  get renderer(): WebGPURenderer | WebGLRenderer {
    return this.backend.renderer;
  }

  get backendLabel(): string {
    return this.backend.backendLabel;
  }

  get width(): number {
    return this.backend.width;
  }

  get height(): number {
    return this.backend.height;
  }

  get resolutionScale(): number {
    return this.backend.resolutionScale;
  }

  /** Device-pixel ratio shared by the 3D pass and the Canvas2D overlay. */
  get baseDpr(): number {
    return this.backend.baseDpr;
  }

  constructor(container: HTMLElement) {
    this.materials = createMaterials();
    this.geometries = createGeometries();
    this.buildGhost = new BuildGhost(this.scene, this.materials);
    const width = Math.max(1, container.clientWidth);
    const height = Math.max(1, container.clientHeight);
    this.cameraRig = new CameraRig(null, width / height);
    this.backend = new RendererBackend(
      container,
      this.scene,
      this.cameraRig,
      width,
      height,
      (message) => this.onFatalError?.(message),
    );
    this.picking = new ScenePicking(
      this.cameraRig,
      () => this.width,
      () => this.height,
      () => this.game,
      () => this.presentationAlpha,
      () => this.presentationTime,
    );
    this.scene.background = skyTexture();
    this.scene.fog = new FogExp2(0x0a1118, 0.00115);

    const hemi = new HemisphereLight(0xd2edf5, 0x303622, 2.15);
    this.scene.add(hemi);
    const sun = new DirectionalLight(0xffd7a3, 2.45);
    sun.position.set(220, 360, 140);
    this.scene.add(sun);
    const fill = new DirectionalLight(0x5c9fe8, 0.55);
    fill.position.set(-180, 140, -160);
    this.scene.add(fill);

    this.hoverCellMesh = new InstancedMesh(
      this.geometries.hexPlaneUnit,
      this.materials.hover,
      1,
    );
    this.hoverCellMesh.frustumCulled = false;
    this.hoverCellMesh.renderOrder = 6;
    hideInstances(this.hoverCellMesh);
    this.scene.add(this.hoverCellMesh);
  }

  async init(): Promise<void> {
    await this.backend.init();
  }

  async prepareShaders(timeoutMs = 6_000): Promise<void> {
    await this.backend.prepareShaders(timeoutMs);
  }

  setGame(game: Game): void {
    this.clearGameView();
    this.game = game;
    this.backend.resetQuality();
    const map = game.map;
    this.terrain = createTerrain(map, this.materials, this.geometries);
    this.scene.add(this.terrain.group);
    this.entities = new EntityViews(this.scene, game, this.materials, this.geometries);
    this.fog = new FogView(this.scene, map, this.materials, this.geometries);
    this.effects = new Effects(this.scene, this.materials, this.geometries);
    this.effects.attach(game);
    this.cameraRig.setMap(map);
    this.cameraRig.setViewport(this.width, this.height);
    const local = game.localPlayer;
    const start = game.startCellForPlayer[Math.max(0, local)] ?? game.map.startSlots[0];
    let enemy = -1;
    if (local >= 0) {
      const myTeam = game.players[local]?.team;
      for (const p of game.players) {
        if (p.team !== myTeam) {
          enemy = game.startCellForPlayer[p.id]!;
          break;
        }
      }
    }
    this.cameraRig.configureForBase(start!, enemy);
    this.selectionMask.clear();
    this.entities?.setSelection(this.selectionMask);
    this.fog.update(game.getLocalPlayer(), true);
    // Every renderable object is stationary at the origin; unit/building
    // transforms live in instance buffers, and the camera updates itself. Freeze
    // the scene graph after the one authoritative matrix pass.
    this.scene.matrixWorldAutoUpdate = true;
    this.scene.updateMatrixWorld(true);
    this.scene.matrixWorldAutoUpdate = false;
  }

  setSelection(selection: ReadonlySet<Entity>): void {
    this.selectionMask.set(selection);
    this.entities?.setSelection(selection);
  }

  isSelected(e: Entity): boolean {
    return this.selectionMask.has(e);
  }

  /**
   * Show the actual model silhouette at the command hex. Occupied cells remain
   * simulation data; they are deliberately not drawn as a larger tile block.
   */
  showBuildGhost(defId: string, cells: number[], valid: boolean): void {
    const map = this.game?.map;
    if (!map) return;
    this.buildGhost.show(map, defId, cells, valid);
  }

  hideBuildGhost(): void {
    this.buildGhost.hide();
  }

  setHoverCell(cell: number): void {
    const map = this.game?.map;
    if (!map || cell < 0) {
      hideInstances(this.hoverCellMesh);
      return;
    }
    this.ghostDummy.position.set(
      map.centerX(cell),
      (map.isWater(cell) ? WATER_Y : map.cellY(cell)) + 0.04,
      map.centerZ(cell),
    );
    this.ghostDummy.rotation.set(0, 0, 0);
    this.ghostDummy.scale.set(HEX_SIZE * 0.93, 1, HEX_SIZE * 0.93);
    this.ghostDummy.updateMatrix();
    this.hoverCellMesh.setMatrixAt(0, this.ghostDummy.matrix);
    setInstanceCount(this.hoverCellMesh, 1);
  }

  ping(x: number, z: number, color: number): void {
    this.effects?.ping(x, z, color);
  }

  update(
    dt: number,
    alpha: number,
    time: number,
    beforeRender?: () => void,
    adaptQuality = true,
  ): void {
    if (!this.game) {
      if (this.backend.isRenderable) this.renderer.render(this.scene, this.cameraRig.camera);
      return;
    }
    this.cameraRig.update(dt);
    if (adaptQuality) this.backend.adaptResolution(dt);
    this.presentationAlpha = alpha;
    this.presentationTime = time;
    this.terrain?.setLod(this.cameraRig.zoom);
    this.entities?.update(alpha, time);
    this.fog?.update(this.game.getLocalPlayer());
    this.effects?.setLod(this.cameraRig.zoom);
    if (this.cameraRig.zoom < 230) this.terrain?.waterNormalOffset();
    this.effects?.update(dt);
    this.effects?.sync(time, alpha);
    beforeRender?.();
    if (this.backend.isRenderable) this.renderer.render(this.scene, this.cameraRig.camera);
  }

  resize(): void {
    this.backend.resize();
  }

  cellAtScreen(clientX: number, clientY: number): number {
    return this.picking.cellAtScreen(clientX, clientY);
  }

  entityAtScreen(
    clientX: number,
    clientY: number,
    includeEnemies = false,
  ): Entity {
    return this.picking.entityAtScreen(clientX, clientY, includeEnemies);
  }

  worldScreenPositionInto(
    x: number,
    y: number,
    z: number,
    out: { x: number; y: number; z: number },
  ): boolean {
    return this.picking.worldScreenPositionInto(x, y, z, out);
  }

  entityScreenPositionInto(
    e: Entity,
    out: { x: number; y: number; z: number },
  ): boolean {
    return this.picking.entityScreenPositionInto(e, out);
  }

  entityScreenPosition(e: Entity): { x: number; y: number; z: number } | null {
    return this.picking.entityScreenPosition(e);
  }

  applyCameraFocus(e: Entity): void {
    const game = this.game;
    if (!game) return;
    const cell = game.getCell(e);
    if (cell >= 0) this.cameraRig.focusCell(cell);
  }

  releaseGame(): void {
    this.clearGameView();
  }

  dispose(): void {
    this.clearGameView();
    this.buildGhost.dispose();
    this.scene.remove(this.hoverCellMesh);
    this.hoverCellMesh.dispose();
    const background = this.scene.background;
    if (background instanceof Texture) background.dispose();
    this.scene.background = null;
    disposeMaterials(this.materials);
    disposeGeometries(this.geometries);
    this.backend.dispose();
  }

  private clearGameView(): void {
    this.buildGhost.clear();
    if (this.terrain) {
      this.scene.remove(this.terrain.group);
      this.terrain.dispose();
      this.terrain = null;
    }
    this.entities?.dispose();
    this.entities = null;
    if (this.fog) {
      this.fog.dispose(this.scene);
      this.fog = null;
    }
    this.effects?.dispose();
    this.effects = null;
    this.game = null;
  }
}
