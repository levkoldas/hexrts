import { ENTITY_INDEX_MASK, type Entity } from '../sim/ecs';
import type { Game } from '../sim/game';
import { TerrainType } from '../sim/map';
import type { SceneRenderer } from '../render/renderer';

interface MinimapCallbacks {
  focusWorld(x: number, z: number): void;
  orderWorld(x: number, z: number): void;
}

type Rgb = readonly [number, number, number];

const TERRAIN_MINI: Record<number, Rgb> = {
  [TerrainType.DeepWater]: [32, 78, 96],
  [TerrainType.ShallowWater]: [54, 110, 128],
  [TerrainType.Sand]: [150, 142, 120],
  [TerrainType.Grass]: [96, 125, 113],
  [TerrainType.Highland]: [124, 140, 128],
  [TerrainType.Rock]: [114, 130, 133],
  [TerrainType.Road]: [78, 100, 110],
  [TerrainType.Bridge]: [112, 134, 142],
};

const FALLBACK_TERRAIN = TERRAIN_MINI[TerrainType.Grass]!;
const UNEXPLORED: Rgb = [14, 22, 28];
const EXPLORED: Rgb = [22, 35, 42];
const UNEXPLORED_ALPHA = Math.round(0.68 * 255);
const EXPLORED_ALPHA = Math.round(0.08 * 255);

interface Ping {
  x: number;
  z: number;
  born: number;
  color: string;
}

/**
 * Minimap canvas. Terrain and fog are baked once into map-resolution ImageData
 * (one pixel per cell) and scaled into the panel, so panel resizes only require
 * a composite blit. The composite (terrain + fog + grid) is cached separately
 * from dynamic blips, which redraw only while the simulation or camera moves.
 * Left click/drag steers the camera, right click issues context orders.
 */
export class Minimap {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private terrainImage: HTMLCanvasElement | null = null;
  private terrainData: ImageData | null = null;
  private fogImage: HTMLCanvasElement | null = null;
  private fogData: ImageData | null = null;
  private compositeLayer: HTMLCanvasElement;
  private compositeCtx: CanvasRenderingContext2D;
  private compositeDirty = true;
  private game: Game | null = null;
  private renderer: SceneRenderer | null = null;
  private callbacks: MinimapCallbacks;
  private fogVersion = -1;
  private terrainVersion = -1;
  private width = 1;
  private height = 1;
  private dpr = 1;
  private pads = 8;
  private pings: Ping[] = [];
  private readonly colorCache = new Map<number, string>();
  private dynamicKey = '';
  private resizeFrame = 0;
  private dragging = false;
  private canvasRect: DOMRect | null = null;

  constructor(canvas: HTMLCanvasElement, callbacks: MinimapCallbacks) {
    this.canvas = canvas;
    this.callbacks = callbacks;
    const ctx = canvas.getContext('2d', { alpha: true });
    if (!ctx) throw new Error('minimap 2D unavailable');
    this.ctx = ctx;
    this.compositeLayer = document.createElement('canvas');
    const compositeCtx = this.compositeLayer.getContext('2d', { alpha: true });
    if (!compositeCtx) throw new Error('minimap 2D unavailable');
    this.compositeCtx = compositeCtx;
    canvas.addEventListener('pointerenter', () => {
      this.canvasRect = null;
    });
    canvas.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      this.canvasRect = null;
      try {
        this.canvas.setPointerCapture(e.pointerId);
      } catch {
        // Synthetic or unsupported pointers still focus without capture.
      }
      this.dragging = true;
      const p = this.eventWorld(e);
      if (p) this.callbacks.focusWorld(p.x, p.z);
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!this.dragging) return;
      const p = this.eventWorld(e);
      if (p) this.callbacks.focusWorld(p.x, p.z);
    });
    canvas.addEventListener('pointerup', () => (this.dragging = false));
    canvas.addEventListener('pointercancel', () => (this.dragging = false));
    canvas.addEventListener('lostpointercapture', () => (this.dragging = false));
    canvas.addEventListener('pointerleave', () => (this.dragging = false));
    canvas.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const p = this.eventWorld(e);
      if (p) this.callbacks.orderWorld(p.x, p.z);
    });
    canvas.addEventListener('keydown', (event) => {
      const game = this.game;
      const renderer = this.renderer;
      if (!game || !renderer) return;
      const step = (game.map.bounds.maxX - game.map.bounds.minX) * 0.08;
      const cx = renderer.cameraRig.centerX;
      const cz = renderer.cameraRig.centerZ;
      let handled = true;
      switch (event.key) {
        case 'ArrowLeft':
          this.callbacks.focusWorld(cx - step, cz);
          break;
        case 'ArrowRight':
          this.callbacks.focusWorld(cx + step, cz);
          break;
        case 'ArrowUp':
          this.callbacks.focusWorld(cx, cz - step);
          break;
        case 'ArrowDown':
          this.callbacks.focusWorld(cx, cz + step);
          break;
        case 'Home': {
          const start = game.startCellForPlayer[game.localPlayer];
          if (start !== undefined && start >= 0) {
            this.callbacks.focusWorld(game.map.centerX(start), game.map.centerZ(start));
          }
          break;
        }
        default:
          handled = false;
      }
      if (!handled) return;
      // Keep the global WASD/arrow camera controller from applying a second,
      // conflicting pan for the same key.
      event.preventDefault();
      event.stopPropagation();
    });
    this.resize();
  }

  setGame(game: Game | null, renderer: SceneRenderer | null): void {
    this.game = game;
    this.renderer = renderer;
    this.fogVersion = -1;
    this.terrainVersion = -1;
    this.terrainImage = null;
    this.terrainData = null;
    this.fogImage = null;
    this.fogData = null;
    this.compositeDirty = true;
    this.dynamicKey = '';
    this.pings.length = 0;
    // A match boundary must not preserve a drag whose pointerup may never be
    // delivered to the now-hidden canvas.
    this.dragging = false;
    this.canvasRect = null;
    if (!game) {
      if (this.resizeFrame) {
        cancelAnimationFrame(this.resizeFrame);
        this.resizeFrame = 0;
      }
      this.ctx.setTransform(1, 0, 0, 1, 0, 0);
      this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
      return;
    }
    this.resize();
  }

  /** Coalesce layout-driven resizes into one frame. */
  scheduleResize(): void {
    if (this.resizeFrame) return;
    this.resizeFrame = requestAnimationFrame(() => {
      this.resizeFrame = 0;
      this.resize();
    });
  }

  resize(): void {
    const rect = this.canvas.getBoundingClientRect();
    const w = Math.max(80, Math.round(rect.width || 280));
    const h = Math.max(60, Math.round(rect.height || 190));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (w === this.width && h === this.height && dpr === this.dpr) return;
    this.width = w;
    this.height = h;
    this.dpr = dpr;
    this.canvas.width = Math.round(w * this.dpr);
    this.canvas.height = Math.round(h * this.dpr);
    this.compositeLayer.width = this.canvas.width;
    this.compositeLayer.height = this.canvas.height;
    this.canvasRect = null;
    this.compositeDirty = true;
    this.dynamicKey = '';
    if (this.game) this.render(new Set());
  }

  addPing(x: number, z: number, color = '#e37383'): void {
    this.pings.push({ x, z, born: performance.now(), color });
    if (this.pings.length > 12) this.pings.shift();
    this.dynamicKey = '';
  }

  private projectX(x: number): number {
    const b = this.game!.map.bounds;
    return this.pads + ((x - b.minX) / (b.maxX - b.minX)) * (this.width - this.pads * 2);
  }

  private projectY(z: number): number {
    const b = this.game!.map.bounds;
    return this.pads + ((z - b.minZ) / (b.maxZ - b.minZ)) * (this.height - this.pads * 2);
  }

  private project(x: number, z: number): { x: number; y: number } {
    return { x: this.projectX(x), y: this.projectY(z) };
  }

  private unproject(x: number, y: number): { x: number; z: number } {
    const game = this.game;
    if (!game) return { x: 0, z: 0 };
    const b = game.map.bounds;
    const innerW = this.width - this.pads * 2;
    const innerH = this.height - this.pads * 2;
    return {
      x: b.minX + ((x - this.pads) / innerW) * (b.maxX - b.minX),
      z: b.minZ + ((y - this.pads) / innerH) * (b.maxZ - b.minZ),
    };
  }

  private eventWorld(e: PointerEvent | MouseEvent): { x: number; z: number } | null {
    const rect = (this.canvasRect ??= this.canvas.getBoundingClientRect());
    const x = ((e.clientX - rect.left) / rect.width) * this.width;
    const y = ((e.clientY - rect.top) / rect.height) * this.height;
    if (x < this.pads || y < this.pads || x > this.width - this.pads || y > this.height - this.pads)
      return null;
    return this.unproject(x, y);
  }

  private ensureLayers(width: number, height: number): void {
    if (!this.terrainImage || this.terrainImage.width !== width || this.terrainImage.height !== height) {
      this.terrainImage = document.createElement('canvas');
      this.terrainImage.width = width;
      this.terrainImage.height = height;
      const ctx = this.terrainImage.getContext('2d');
      if (!ctx) throw new Error('minimap 2D unavailable');
      this.terrainData = ctx.createImageData(width, height);
    }
    if (!this.fogImage || this.fogImage.width !== width || this.fogImage.height !== height) {
      this.fogImage = document.createElement('canvas');
      this.fogImage.width = width;
      this.fogImage.height = height;
      const ctx = this.fogImage.getContext('2d');
      if (!ctx) throw new Error('minimap 2D unavailable');
      this.fogData = ctx.createImageData(width, height);
    }
  }

  private bakeTerrain(): void {
    const game = this.game;
    if (!game) return;
    const map = game.map;
    this.ensureLayers(map.width, map.height);
    const image = this.terrainImage!;
    const data = this.terrainData!;
    const pixels = data.data;
    const total = Math.min(map.cellCount, map.width * map.height);
    for (let cell = 0; cell < total; cell++) {
      const color = TERRAIN_MINI[map.terrain[cell]!] ?? FALLBACK_TERRAIN;
      const offset = cell * 4;
      pixels[offset] = color[0];
      pixels[offset + 1] = color[1];
      pixels[offset + 2] = color[2];
      pixels[offset + 3] = 255;
    }
    // Crystal fields are the one small map feature worth marking at this scale.
    for (const spot of map.massSpots) {
      if (spot < 0 || spot >= total) continue;
      const x = spot % map.width;
      const y = Math.floor(spot / map.width);
      for (let dy = 0; dy < 2; dy++) {
        const py = Math.min(map.height - 1, y + dy);
        for (let dx = 0; dx < 2; dx++) {
          const px = Math.min(map.width - 1, x + dx);
          const offset = (py * map.width + px) * 4;
          pixels[offset] = 0xd1;
          pixels[offset + 1] = 0x49;
          pixels[offset + 2] = 0x5b;
          pixels[offset + 3] = 255;
        }
      }
    }
    image.getContext('2d')!.putImageData(data, 0, 0);
    this.terrainVersion = map.seed;
    this.compositeDirty = true;
  }

  private bakeFog(): void {
    const game = this.game;
    if (!game) return;
    const p = game.getLocalPlayer();
    if (!p) return;
    const map = game.map;
    this.ensureLayers(map.width, map.height);
    const data = this.fogData!;
    const pixels = data.data;
    const visible = p.visible;
    const explored = p.explored;
    const total = Math.min(map.cellCount, map.width * map.height);
    for (let cell = 0; cell < total; cell++) {
      const offset = cell * 4;
      if (visible[cell]) {
        pixels[offset + 3] = 0;
        continue;
      }
      const exploredHere = explored[cell];
      const color = exploredHere ? EXPLORED : UNEXPLORED;
      pixels[offset] = color[0];
      pixels[offset + 1] = color[1];
      pixels[offset + 2] = color[2];
      pixels[offset + 3] = exploredHere ? EXPLORED_ALPHA : UNEXPLORED_ALPHA;
    }
    this.fogImage!.getContext('2d')!.putImageData(data, 0, 0);
    this.fogVersion = p.visVersion;
    this.compositeDirty = true;
  }

  private rebuildComposite(): void {
    const game = this.game;
    if (!game) return;
    const ctx = this.compositeCtx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.width, this.height);
    ctx.fillStyle = '#0b1116';
    ctx.fillRect(0, 0, this.width, this.height);
    const innerW = this.width - this.pads * 2;
    const innerH = this.height - this.pads * 2;
    ctx.imageSmoothingEnabled = false;
    if (this.terrainImage) {
      ctx.drawImage(this.terrainImage, this.pads, this.pads, innerW, innerH);
    }
    if (this.fogImage && game.getLocalPlayer()) {
      ctx.drawImage(this.fogImage, this.pads, this.pads, innerW, innerH);
    }
    this.drawGridOverlay(ctx);
    this.compositeDirty = false;
  }

  private playerColor(color: number): string {
    let css = this.colorCache.get(color);
    if (!css) {
      css = `#${color.toString(16).padStart(6, '0')}`;
      this.colorCache.set(color, css);
    }
    return css;
  }

  private drawGridOverlay(ctx: CanvasRenderingContext2D): void {
    const pad = this.pads;
    const w = this.width - pad * 2;
    const h = this.height - pad * 2;
    if (w <= 0 || h <= 0) return;
    ctx.save();
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(232, 238, 240, 0.1)';
    ctx.beginPath();
    for (let i = 1; i < 8; i++) {
      const x = Math.round(pad + (w * i) / 8) + 0.5;
      const y = Math.round(pad + (h * i) / 8) + 0.5;
      ctx.moveTo(x, pad);
      ctx.lineTo(x, pad + h);
      ctx.moveTo(pad, y);
      ctx.lineTo(pad + w, y);
    }
    ctx.stroke();
    const cx = Math.round(pad + w / 2) + 0.5;
    const cy = Math.round(pad + h / 2) + 0.5;
    ctx.strokeStyle = 'rgba(232, 238, 240, 0.18)';
    ctx.beginPath();
    ctx.moveTo(cx, pad);
    ctx.lineTo(cx, pad + h);
    ctx.moveTo(pad, cy);
    ctx.lineTo(pad + w, cy);
    ctx.stroke();
    ctx.fillStyle = 'rgba(232, 238, 240, 0.62)';
    ctx.font = '9px "SFMono-Regular", Consolas, monospace';
    ctx.textAlign = 'center';
    ctx.fillText('N', pad + w / 2, pad + 8);
    ctx.restore();
  }

  private selectionStamp(selection: ReadonlySet<Entity>): number {
    let stamp = selection.size;
    for (const e of selection) stamp = (stamp * 33 + (e | 0)) | 0;
    return stamp;
  }

  render(selection: ReadonlySet<Entity>): void {
    const game = this.game;
    if (!game) return;
    if (this.terrainVersion !== game.map.seed) this.bakeTerrain();
    const local = game.getLocalPlayer();
    if (local && this.fogVersion !== local.visVersion) this.bakeFog();
    const recomposited = this.compositeDirty;
    if (recomposited) this.rebuildComposite();
    const rig = this.renderer?.cameraRig;
    const key = `${game.timeSeconds}|${rig?.centerX ?? 0}|${rig?.centerZ ?? 0}|${
      rig?.yawAngle ?? 0
    }|${rig?.zoom ?? 0}|${this.selectionStamp(selection)}|${this.pings.length}|${this.width}x${
      this.height
    }`;
    // Static frame while paused: no time, camera, selection or ping change.
    if (!recomposited && key === this.dynamicKey && this.pings.length === 0) return;
    this.dynamicKey = key;

    const ctx = this.ctx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.width, this.height);
    ctx.drawImage(this.compositeLayer, 0, 0, this.width, this.height);
    ctx.strokeStyle = 'rgba(232,238,240,0.3)';
    ctx.lineWidth = 1;
    ctx.strokeRect(0.5, 0.5, this.width - 1, this.height - 1);

    const unitStore = game.unitComponents();
    const buildingStore = game.buildingComponents();
    const transformStore = game.transformComponents();
    const drawDots = (entities: Entity[], building: boolean): void => {
      for (const e of entities) {
        const index = e & ENTITY_INDEX_MASK;
        const unit = building ? undefined : unitStore[index];
        if (!building && unit?.transport) continue;
        const structure = building ? buildingStore[index] : undefined;
        if (building && structure && !structure.active && !structure.started) continue;
        const owner = unit?.player ?? structure?.player ?? -1;
        if (owner < 0) continue;
        if (local && owner !== local.id && !game.isVisibleTo(local.id, e)) continue;
        const tr = transformStore[index];
        if (!tr) continue;
        const px = this.projectX(tr.x);
        const py = this.projectY(tr.z);
        const color = this.playerColor(game.players[owner]!.color);
        ctx.fillStyle = color;
        if (selection.has(e)) {
          ctx.strokeStyle = '#e8eef0';
          ctx.lineWidth = 1;
        } else {
          ctx.strokeStyle = 'rgba(11,17,22,0.65)';
          ctx.lineWidth = 1;
        }
        if (building) {
          const s = selection.has(e) ? 6 : 4.5;
          ctx.fillRect(px - s / 2, py - s / 2, s, s);
          ctx.strokeRect(px - s / 2, py - s / 2, s, s);
        } else {
          const s = selection.has(e) ? 3.2 : 2.2;
          ctx.beginPath();
          ctx.arc(px, py, s, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
      }
    };
    drawDots(game.buildings, true);
    drawDots(game.units, false);

    if (local) {
      ctx.strokeStyle = 'rgba(227, 115, 131, 0.9)';
      ctx.fillStyle = 'rgba(227, 115, 131, 0.22)';
      ctx.lineWidth = 1;
      for (const contact of game.getRadarContacts(local.id)) {
        if (game.isVisibleTo(local.id, contact.entity)) continue;
        const px = this.projectX(contact.x);
        const py = this.projectY(contact.z);
        if (contact.building) {
          ctx.fillRect(px - 2.5, py - 2.5, 5, 5);
          ctx.strokeRect(px - 2.5, py - 2.5, 5, 5);
        } else {
          ctx.beginPath();
          ctx.arc(px, py, 2.2, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
      }
    }

    // Camera view cone.
    if (this.renderer) {
      const cx = this.projectX(this.renderer.cameraRig.centerX);
      const cy = this.projectY(this.renderer.cameraRig.centerZ);
      const yaw = this.renderer.cameraRig.yawAngle;
      const dist = this.renderer.cameraRig.zoom;
      const size = Math.max(10, (dist / 260) * 34);
      ctx.save();
      ctx.translate(cx, cy);
      const fx = -Math.sin(yaw);
      const fz = -Math.cos(yaw);
      const px = -fz;
      const pz = fx;
      ctx.beginPath();
      ctx.moveTo(fx * size, fz * size);
      ctx.lineTo(-fx * size * 0.4 + px * size * 0.6, -fz * size * 0.4 + pz * size * 0.6);
      ctx.lineTo(-fx * size * 0.4 - px * size * 0.6, -fz * size * 0.4 - pz * size * 0.6);
      ctx.closePath();
      ctx.fillStyle = 'rgba(111,182,207,0.14)';
      ctx.strokeStyle = 'rgba(111,182,207,0.8)';
      ctx.lineWidth = 1;
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    // Alert pings.
    const now = performance.now();
    let keep = 0;
    for (let i = 0; i < this.pings.length; i++) {
      const ping = this.pings[i]!;
      if (now - ping.born < 2200) this.pings[keep++] = ping;
    }
    this.pings.length = keep;
    for (const ping of this.pings) {
      const p = this.project(ping.x, ping.z);
      const t = (now - ping.born) / 2200;
      ctx.strokeStyle = ping.color;
      ctx.globalAlpha = 1 - t;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(p.x, p.y, 3 + t * 12, 0, Math.PI * 2);
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
  }
}
