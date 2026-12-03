import {
  AdditiveBlending,
  Color,
  DynamicDrawUsage,
  InstancedMesh,
  MeshBasicMaterial,
  Object3D,
  Scene,
  StaticDrawUsage,
  Vector3,
} from 'three';
import type { Game, PlayerState } from '../sim/game';
import { ENTITY_INDEX_MASK } from '../sim/ecs';
import type { Entity } from '../sim/ecs';
import type { SimEvent } from '../sim/types';
import { DomainId, WATER_Y } from '../sim/map';
import { buildingModel, unitModel } from './models';
import type { GeomSet, MaterialSet } from './assets';
import { hideInstances, setInstanceCount } from './instancing';
import { presentationPosition, type PresentationPosition } from './presentation';

interface Tracer {
  x1: number;
  y1: number;
  z1: number;
  x2: number;
  y2: number;
  z2: number;
  age: number;
  life: number;
  width: number;
  color: number;
}

interface Burst {
  x: number;
  y: number;
  z: number;
  age: number;
  life: number;
  radius: number;
  color: number;
  water: boolean;
  ringOnly: boolean;
}

interface Wreck {
  x: number;
  y: number;
  z: number;
  scale: number;
}

/**
 * Beyond strategic zoom individual tracers, sparks and smoke puffs are
 * subpixel; drawing them costs instance work with no visible payoff. Large
 * flashes, shock rings, markers and wrecks stay.
 */
const FAR_EFFECTS_DISTANCE = 240;

const MAX_TRACERS = 512;
const MAX_BURSTS = 384;
const MAX_FIREBALLS = MAX_BURSTS * 2;
const MAX_SPARKS = 1024;
const MAX_SMOKE = 768;
const MAX_WRECKS = 320;
const MAX_ASSIST_BEAMS = 256;

/**
 * Render-only effects. Consumes simulation events and never mutates game state.
 * Tracers, assist beams, flashes, fireballs, sparks, smoke, rings, markers and
 * wrecks use nine fixed-capacity instanced pools, so draw calls stay constant
 * regardless of battle size.
 */
export class Effects {
  private tracers: Tracer[] = [];
  private bursts: Burst[] = [];
  /** Ring buffer of the most recent wrecks; additions are O(1). */
  private readonly wrecks: Wreck[] = Array.from({ length: MAX_WRECKS }, () => ({
    x: 0,
    y: 0,
    z: 0,
    scale: 0,
  }));
  private wreckCount = 0;
  private wreckHead = 0;
  private far = false;
  private tracerHead = 0;
  private burstHead = 0;
  private markerHead = 0;
  private tracerMesh: InstancedMesh;
  private assistMesh: InstancedMesh;
  private flashMesh: InstancedMesh;
  private fireballMesh: InstancedMesh;
  private sparkMesh: InstancedMesh;
  private smokeMesh: InstancedMesh;
  private ringMesh: InstancedMesh;
  private markerMesh: InstancedMesh;
  private wreckMesh: InstancedMesh;
  private readonly fireballMaterial: MeshBasicMaterial;
  private readonly smokeMaterial: MeshBasicMaterial;
  private readonly wreckMaterial: MeshBasicMaterial;
  private markers: Array<{ x: number; y: number; z: number; age: number; life: number; radius: number; color: number }> = [];
  private dummy = new Object3D();
  private color = new Color();
  private vec = new Vector3();
  private readonly builderPosition: PresentationPosition = { x: 0, y: 0, z: 0 };
  private readonly targetPosition: PresentationPosition = { x: 0, y: 0, z: 0 };
  private forward = new Vector3(0, 0, 1);
  private game: Game | null = null;
  private unsubscribe: (() => void) | null = null;
  private wreckDirty = true;
  private lastWreckCount = -1;

  constructor(
    private scene: Scene,
    mats: MaterialSet,
    geoms: GeomSet,
  ) {
    this.tracerMesh = new InstancedMesh(geoms.tracer, mats.tracer, MAX_TRACERS);
    this.tracerMesh.instanceMatrix.setUsage(DynamicDrawUsage);
    this.tracerMesh.frustumCulled = false;
    this.tracerMesh.renderOrder = 8;
    this.assistMesh = new InstancedMesh(geoms.tracer, mats.beam, MAX_ASSIST_BEAMS);
    this.assistMesh.instanceMatrix.setUsage(DynamicDrawUsage);
    this.assistMesh.frustumCulled = false;
    this.assistMesh.renderOrder = 8;
    this.flashMesh = new InstancedMesh(geoms.flare, mats.explosion, MAX_BURSTS);
    this.flashMesh.instanceMatrix.setUsage(DynamicDrawUsage);
    this.flashMesh.frustumCulled = false;
    this.flashMesh.renderOrder = 8;
    this.fireballMaterial = new MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.46,
      blending: AdditiveBlending,
      depthWrite: false,
    });
    this.fireballMesh = new InstancedMesh(geoms.flare, this.fireballMaterial, MAX_FIREBALLS);
    this.fireballMesh.instanceMatrix.setUsage(DynamicDrawUsage);
    this.fireballMesh.frustumCulled = false;
    this.fireballMesh.renderOrder = 7;
    this.sparkMesh = new InstancedMesh(geoms.tracer, mats.tracer, MAX_SPARKS);
    this.sparkMesh.instanceMatrix.setUsage(DynamicDrawUsage);
    this.sparkMesh.frustumCulled = false;
    this.sparkMesh.renderOrder = 9;
    this.smokeMaterial = new MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.3,
      depthWrite: false,
    });
    this.smokeMesh = new InstancedMesh(geoms.flare, this.smokeMaterial, MAX_SMOKE);
    this.smokeMesh.instanceMatrix.setUsage(DynamicDrawUsage);
    this.smokeMesh.frustumCulled = false;
    this.smokeMesh.renderOrder = 6;
    this.ringMesh = new InstancedMesh(geoms.shockRing, mats.shockwave, MAX_BURSTS);
    this.ringMesh.instanceMatrix.setUsage(DynamicDrawUsage);
    this.ringMesh.frustumCulled = false;
    this.ringMesh.renderOrder = 8;
    const wreckMat = new MeshBasicMaterial({
      color: 0x2a2a24,
      transparent: true,
      opacity: 0.55,
      depthWrite: false,
    });
    this.wreckMaterial = wreckMat;
    this.wreckMesh = new InstancedMesh(geoms.flare, wreckMat, MAX_WRECKS);
    this.wreckMesh.instanceMatrix.setUsage(StaticDrawUsage);
    this.wreckMesh.frustumCulled = false;
    this.wreckMesh.renderOrder = 5;
    this.markerMesh = new InstancedMesh(geoms.shockRing, mats.marker, 64);
    this.markerMesh.instanceMatrix.setUsage(DynamicDrawUsage);
    this.markerMesh.frustumCulled = false;
    this.markerMesh.renderOrder = 9;
    for (const mesh of [
      this.tracerMesh,
      this.assistMesh,
      this.flashMesh,
      this.fireballMesh,
      this.sparkMesh,
      this.smokeMesh,
      this.ringMesh,
      this.markerMesh,
      this.wreckMesh,
    ]) {
      hideInstances(mesh);
    }
    this.markers = [];
    this.scene.add(
      this.tracerMesh,
      this.assistMesh,
      this.flashMesh,
      this.fireballMesh,
      this.sparkMesh,
      this.smokeMesh,
      this.ringMesh,
      this.markerMesh,
      this.wreckMesh,
    );
  }

  attach(game: Game): void {
    this.unsubscribe?.();
    this.game = game;
    this.tracers.length = 0;
    this.bursts.length = 0;
    this.wreckCount = 0;
    this.wreckHead = 0;
    this.markers.length = 0;
    this.tracerHead = 0;
    this.burstHead = 0;
    this.markerHead = 0;
    this.wreckDirty = true;
    this.lastWreckCount = -1;
    this.unsubscribe = game.onEvent((event) => this.handle(event));
  }

  /** Strategic zoom drops subpixel decorative instances. */
  setLod(distance: number): void {
    this.far = distance > FAR_EFFECTS_DISTANCE;
  }

  private playerVisible(x: number, z: number): boolean {
    const game = this.game;
    if (!game) return false;
    const local = game.localPlayer;
    if (local < 0) return true;
    const p: PlayerState | undefined = game.players[local];
    if (!p) return true;
    const cell = game.map.worldToCell(x, z);
    return cell >= 0 && p.visible[cell] === 1;
  }

  private eventVisible(entity: Entity | undefined, x: number, z: number): boolean {
    const game = this.game;
    if (game && entity && entity > 0 && game.isVisibleTo(game.localPlayer, entity)) return true;
    return this.playerVisible(x, z);
  }

  private handle(event: SimEvent): void {
    if (event.type === 'shot') {
      if (!this.playerVisible(event.ex, event.ez) && !this.playerVisible(event.x, event.z)) return;
      const beam = event.kind === 'beam';
      const shell = event.kind === 'shell' || event.kind === 'missile';
      if (beam || event.kind === 'bullet') {
        this.tracers.push({
          x1: event.x,
          y1: event.y,
          z1: event.z,
          x2: event.ex,
          y2: event.ey,
          z2: event.ez,
          age: 0,
          life: beam ? 0.16 : 0.07,
          width: beam ? 2.4 : 0.7,
          color: beam ? 0x9ff8ff : 0xffd27a,
        });
        if (this.tracers.length - this.tracerHead > MAX_TRACERS) this.tracerHead++;
      }
      if (shell) {
        this.bursts.push({
          x: event.x,
          y: event.y,
          z: event.z,
          age: 0,
          life: 0.09,
          radius: 0.55,
          color: 0xffe0a0,
          water: false,
          ringOnly: false,
        });
        if (this.bursts.length - this.burstHead > MAX_BURSTS) this.burstHead++;
      }
      return;
    }
    if (event.type === 'impact') {
      if (!this.eventVisible(event.entity, event.x, event.z)) return;
      this.bursts.push({
        x: event.x,
        y: event.water ? WATER_Y + 0.15 : event.y,
        z: event.z,
        age: 0,
        life: event.water ? 1.1 : 0.75,
        radius: Math.max(2.5, event.radius * 1.15),
        color: event.water ? 0x6fe8ff : 0xffa54e,
        water: event.water,
        ringOnly: false,
      });
      if (this.bursts.length - this.burstHead > MAX_BURSTS) this.burstHead++;
      return;
    }
    if (event.type === 'death') {
      if (!this.eventVisible(event.entity, event.x, event.z)) return;
      const size = event.building ? 13 : 5.5;
      this.bursts.push({
        x: event.x,
        y: event.y,
        z: event.z,
        age: 0,
        life: event.building ? 1.5 : 0.85,
        radius: size,
        color: 0xff9a42,
        water: false,
        ringOnly: false,
      });
      if (this.bursts.length - this.burstHead > MAX_BURSTS) this.burstHead++;
      const wreck = this.wrecks[this.wreckHead]!;
      wreck.x = event.x;
      wreck.y = event.y + 0.05;
      wreck.z = event.z;
      wreck.scale = event.building ? 3.2 : 1.2;
      this.wreckHead = (this.wreckHead + 1) % MAX_WRECKS;
      if (this.wreckCount < MAX_WRECKS) this.wreckCount++;
      this.wreckDirty = true;
      return;
    }
    if (event.type === 'buildComplete') {
      if (!this.eventVisible(event.entity, event.x, event.z)) return;
      this.bursts.push({
        x: event.x,
        y: event.y + 0.3,
        z: event.z,
        age: 0,
        life: 1.0,
        radius: 8,
        color: 0x6fffc2,
        water: false,
        ringOnly: true,
      });
      if (this.bursts.length - this.burstHead > MAX_BURSTS) this.burstHead++;
      return;
    }
  }

  ping(x: number, z: number, color: number): void {
    const game = this.game;
    const cell = game ? game.map.worldToCell(x, z) : -1;
    const y = game && cell >= 0
      ? game.map.isWater(cell)
        ? WATER_Y + 0.2
        : game.map.cellY(cell) + 0.3
      : 0.5;
    this.markers.push({
      x,
      y,
      z,
      age: 0,
      life: 0.9,
      radius: 5,
      color,
    });
    if (this.markers.length - this.markerHead > 64) this.markerHead++;
  }

  update(dt: number): void {
    let write = 0;
    for (let i = this.tracerHead; i < this.tracers.length; i++) {
      const t = this.tracers[i]!;
      t.age += dt;
      if (t.age < t.life) this.tracers[write++] = t;
    }
    this.tracers.length = write;
    this.tracerHead = 0;

    write = 0;
    for (let i = this.burstHead; i < this.bursts.length; i++) {
      const b = this.bursts[i]!;
      b.age += dt;
      if (b.age < b.life) this.bursts[write++] = b;
    }
    this.bursts.length = write;
    this.burstHead = 0;

    write = 0;
    for (let i = this.markerHead; i < this.markers.length; i++) {
      const m = this.markers[i]!;
      m.age += dt;
      if (m.age < m.life) this.markers[write++] = m;
    }
    this.markers.length = write;
    this.markerHead = 0;
  }

  sync(time: number, alpha = 1): void {
    let tc = 0;
    for (let ti = this.tracerHead; !this.far && ti < this.tracers.length; ti++) {
      if (tc >= MAX_TRACERS) break;
      const t = this.tracers[ti]!;
      const dx = t.x2 - t.x1;
      const dy = t.y2 - t.y1;
      const dz = t.z2 - t.z1;
      const len = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (len < 0.01) continue;
      const t01 = t.age / t.life;
      this.vec.set(dx / len, dy / len, dz / len);
      this.dummy.position.set((t.x1 + t.x2) / 2, (t.y1 + t.y2) / 2, (t.z1 + t.z2) / 2);
      this.dummy.quaternion.setFromUnitVectors(this.forward, this.vec);
      this.dummy.scale.set(t.width, t.width, len * (1 - t01 * 0.25));
      this.dummy.updateMatrix();
      this.tracerMesh.setMatrixAt(tc, this.dummy.matrix);
      const fade = 1 - t01;
      this.color.setHex(t.color).multiplyScalar(0.35 + fade * 0.65);
      this.tracerMesh.setColorAt(tc, this.color);
      tc++;
    }
    setInstanceCount(this.tracerMesh, tc);

    // Persistent construction/repair links. The simulation already has the
    // builder order and target; this is render-only and never changes gameplay.
    const game = this.far ? null : this.game;
    let ac = 0;
    if (game) {
      const unitStore = game.unitComponents();
      const buildingStore = game.buildingComponents();
      const transformStore = game.transformComponents();
      for (const e of game.activeWorkerUnits()) {
        if (ac >= MAX_ASSIST_BEAMS) break;
        const builderIndex = e & ENTITY_INDEX_MASK;
        const u = unitStore[builderIndex];
        const tr = transformStore[builderIndex];
        const order = u?.orders[0];
        if (
          !u ||
          u.workPaused ||
          !tr ||
          !order ||
          (order.kind !== 'build' && order.kind !== 'assist' && order.kind !== 'repair')
        ) {
          continue;
        }
        const target = order.target;
        if (!target || !game.isAlive(target)) continue;
        // Follow-assist orders target a constructor, not a structure; only
        // actual construction/repair targets produce a link.
        const targetIndex = target & ENTITY_INDEX_MASK;
        const targetBuilding = buildingStore[targetIndex];
        const targetUnit = unitStore[targetIndex];
        if (!targetBuilding && !targetUnit) continue;
        if (order.kind === 'assist' && targetUnit?.canBuild) continue;
        const targetTr = transformStore[targetIndex];
        if (!targetTr) continue;
        const targetModel = targetBuilding
          ? buildingModel(targetBuilding.defId)
          : unitModel(targetUnit!.def.id);
        const builder = presentationPosition(
          e,
          tr,
          alpha,
          time,
          u.domain === DomainId.Air,
          this.builderPosition,
        );
        const targetPos = presentationPosition(
          target,
          targetTr,
          alpha,
          time,
          targetUnit?.domain === DomainId.Air,
          this.targetPosition,
        );
        const targetY =
          targetPos.y + Math.min(5.2, targetModel.height * targetModel.scale * 0.55);
        const dx = targetPos.x - builder.x;
        const dy = targetY - (builder.y + 1.6);
        const dz = targetPos.z - builder.z;
        const dist = Math.sqrt(dx * dx + dz * dz);
        // Six-hex support ranges can span more than 16 m between centers;
        // keep the beam visible across the full valid construction envelope.
        if (dist > 40) continue;
        if (
          !this.playerVisible(builder.x, builder.z) ||
          !this.playerVisible(targetPos.x, targetPos.z)
        ) {
          continue;
        }
        const len = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (len < 0.2) continue;
        const pulse = 0.75 + Math.sin(time * 7 + (e & 15)) * 0.25;
        this.vec.set(dx / len, dy / len, dz / len);
        this.dummy.position.set(
          (builder.x + targetPos.x) / 2,
          (builder.y + 1.6 + targetY) / 2,
          (builder.z + targetPos.z) / 2,
        );
        this.dummy.quaternion.setFromUnitVectors(this.forward, this.vec);
        this.dummy.scale.set(0.22, 0.22, len);
        this.dummy.updateMatrix();
        this.assistMesh.setMatrixAt(ac, this.dummy.matrix);
        this.color
          .setHex(order.kind === 'repair' ? 0xa8c0c9 : 0x6fb6cf)
          .multiplyScalar(pulse);
        this.assistMesh.setColorAt(ac, this.color);
        ac++;
      }
    }
    setInstanceCount(this.assistMesh, ac);

    let fc = 0;
    let bc = 0;
    let sc = 0;
    let smc = 0;
    let rc = 0;
    for (let bi = this.burstHead; bi < this.bursts.length; bi++) {
      const b = this.bursts[bi]!;
      const t = Math.min(1, b.age / b.life);
      if (!b.ringOnly && fc < MAX_BURSTS) {
        const s = b.radius * (0.12 + Math.sin(Math.min(1, t * 1.6) * Math.PI * 0.5) * 0.38);
        this.dummy.position.set(b.x, b.y + s * 0.25, b.z);
        this.dummy.rotation.set(0, 0, 0);
        this.dummy.scale.setScalar(s);
        this.dummy.updateMatrix();
        this.flashMesh.setMatrixAt(fc, this.dummy.matrix);
        const f = (1 - t) * (1 - t);
        this.color
          .setHex(b.color)
          .multiplyScalar(0.25 + f * 1.4);
        this.flashMesh.setColorAt(fc, this.color);
        fc++;
      }
      if (!b.ringOnly) {
        const ease = Math.min(1, t * 1.35);
        const s = b.radius * (0.16 + ease * 0.5);
        const f = Math.pow(1 - t, 1.35);
        const lobes = this.far ? 1 : b.radius >= 5 ? 2 : 1;
        for (let i = 0; i < lobes && bc < MAX_FIREBALLS; i++) {
          const angle = b.x * 0.17 + b.z * 0.11 + i * 2.55 + t * 0.8;
          const offset = i === 0 ? 0 : s * (0.24 + t * 0.16);
          this.dummy.position.set(
            b.x + Math.cos(angle) * offset,
            b.y + s * (0.18 + i * 0.1),
            b.z + Math.sin(angle) * offset,
          );
          this.dummy.rotation.set(t * 0.8 + i, t * 1.7 + i * 0.9, i * 0.4);
          this.dummy.scale.setScalar(s * (i === 0 ? 1 : 0.72));
          this.dummy.updateMatrix();
          this.fireballMesh.setMatrixAt(bc, this.dummy.matrix);
          this.color
            .setHex(b.water ? (i === 0 ? 0x68dcff : 0x2d83b5) : i === 0 ? b.color : 0xff6c32)
            .multiplyScalar(0.22 + f * (i === 0 ? 1.15 : 0.85));
          this.fireballMesh.setColorAt(bc, this.color);
          bc++;
        }
      }
      if (!this.far && !b.ringOnly && b.radius >= 2) {
        const sparkT = Math.min(1, t * 2.2);
        if (sparkT < 1) {
          const sparks = b.radius >= 8 ? 9 : b.radius >= 4 ? 6 : 3;
          for (let i = 0; i < sparks && sc < MAX_SPARKS; i++) {
            const angle = b.x * 0.37 + b.z * 0.61 + i * 2.399 + t * 0.5;
            const reach = b.radius * (0.55 + i * 0.09) * sparkT;
            const sx = b.x + Math.cos(angle) * reach;
            const sz = b.z + Math.sin(angle) * reach;
            const sy =
              b.y + 0.24 + Math.sin(sparkT * Math.PI) * b.radius * 0.3 -
              sparkT * sparkT * b.radius * 0.42;
            const dirX = Math.cos(angle);
            const dirZ = Math.sin(angle);
            const dirY = 0.35 - sparkT * 0.8;
            const len = b.radius * (0.2 * (1 - sparkT) + 0.05);
            this.vec.set(dirX, dirY, dirZ).normalize();
            this.dummy.position.set(sx, sy, sz);
            this.dummy.quaternion.setFromUnitVectors(this.forward, this.vec);
            this.dummy.scale.set(0.1, 0.1, len);
            this.dummy.updateMatrix();
            this.sparkMesh.setMatrixAt(sc, this.dummy.matrix);
            this.color
              .setHex(b.water ? 0x9ff8ff : 0xffcf7a)
              .multiplyScalar(0.25 + (1 - sparkT) * 1.5);
            this.sparkMesh.setColorAt(sc, this.color);
            sc++;
          }
        }
      }
      if (!this.far && !b.ringOnly && b.radius >= 4 && smc < MAX_SMOKE) {
        const puffs = b.radius >= 8 ? 4 : 2;
        for (let i = 0; i < puffs && smc < MAX_SMOKE; i++) {
          const angle = b.x * 0.19 + i * 2.7 + t * 0.25;
          const drift = t * b.radius * (0.5 + i * 0.06);
          const s = b.radius * (0.18 + t * 0.42) * (i === 0 ? 1 : 0.72);
          this.dummy.position.set(
            b.x + Math.cos(angle) * drift,
            b.y + 0.18 + t * b.radius * 0.42 + i * 0.35,
            b.z + Math.sin(angle) * drift,
          );
          this.dummy.rotation.set(t * 0.4, angle, 0);
          this.dummy.scale.setScalar(s);
          this.dummy.updateMatrix();
          this.smokeMesh.setMatrixAt(smc, this.dummy.matrix);
          this.color
            .setHex(b.water ? 0xb5e2e6 : 0x72573f)
            .multiplyScalar(0.6 + (1 - t) * 0.35);
          this.smokeMesh.setColorAt(smc, this.color);
          smc++;
        }
      }
      if (rc < MAX_BURSTS) {
        const s = b.radius * (0.15 + t * 1.15);
        this.dummy.position.set(b.x, b.y + 0.12, b.z);
        this.dummy.rotation.set(0, 0, 0);
        this.dummy.scale.set(s, 1, s);
        this.dummy.updateMatrix();
        this.ringMesh.setMatrixAt(rc, this.dummy.matrix);
        const f = 1 - t;
        this.color.setHex(b.water ? 0x4fd6ff : b.ringOnly ? b.color : 0xffb063).multiplyScalar(0.15 + f * 0.85);
        this.ringMesh.setColorAt(rc, this.color);
        rc++;
      }
    }
    setInstanceCount(this.flashMesh, fc);
    setInstanceCount(this.fireballMesh, bc);
    setInstanceCount(this.sparkMesh, sc);
    setInstanceCount(this.smokeMesh, smc);
    setInstanceCount(this.ringMesh, rc);

    let mc = 0;
    for (let mi = this.markerHead; mi < this.markers.length; mi++) {
      if (mc >= 64) break;
      const m = this.markers[mi]!;
      const t = Math.min(1, m.age / m.life);
      const s = m.radius * (0.2 + t * 1.15);
      this.dummy.position.set(m.x, m.y + 0.12, m.z);
      this.dummy.rotation.set(0, 0, 0);
      this.dummy.scale.set(s, 1, s);
      this.dummy.updateMatrix();
      this.markerMesh.setMatrixAt(mc, this.dummy.matrix);
      this.color.setHex(m.color).multiplyScalar(0.35 + (1 - t) * 0.65);
      this.markerMesh.setColorAt(mc, this.color);
      mc++;
    }
    setInstanceCount(this.markerMesh, mc);

    let wc = 0;
    if (this.wreckDirty || this.wreckCount !== this.lastWreckCount) {
      const oldest = (this.wreckHead - this.wreckCount + MAX_WRECKS) % MAX_WRECKS;
      for (let i = 0; i < this.wreckCount; i++) {
        const w = this.wrecks[(oldest + i) % MAX_WRECKS]!;
        this.dummy.position.set(w.x, w.y + 0.15, w.z);
        this.dummy.rotation.set(0, w.x * 0.7 + w.z * 0.3, 0);
        this.dummy.scale.set(w.scale * 1.3, w.scale * 0.3, w.scale * 1.1);
        this.dummy.updateMatrix();
        this.wreckMesh.setMatrixAt(wc, this.dummy.matrix);
        wc++;
      }
      this.wreckDirty = false;
      this.lastWreckCount = this.wreckCount;
      setInstanceCount(this.wreckMesh, wc);
    } else {
      wc = this.wreckCount;
      setInstanceCount(this.wreckMesh, wc, false);
    }
  }

  dispose(): void {
    this.unsubscribe?.();
    this.scene.remove(
      this.tracerMesh,
      this.assistMesh,
      this.flashMesh,
      this.fireballMesh,
      this.sparkMesh,
      this.smokeMesh,
      this.ringMesh,
      this.markerMesh,
      this.wreckMesh,
    );
    for (const mesh of [
      this.tracerMesh,
      this.assistMesh,
      this.flashMesh,
      this.fireballMesh,
      this.sparkMesh,
      this.smokeMesh,
      this.ringMesh,
      this.markerMesh,
      this.wreckMesh,
    ]) {
      mesh.dispose();
    }
    this.fireballMaterial.dispose();
    this.smokeMaterial.dispose();
    this.wreckMaterial.dispose();
  }
}
