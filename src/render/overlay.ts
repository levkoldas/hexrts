import { ENTITY_INDEX_MASK, type Entity } from '../sim/ecs';
import type { OrderKind } from '../sim/components';
import type { Game } from '../sim/game';
import type { RadarContact } from '../sim/types';
import { buildingModel, unitModel } from './models';
import type { SceneRenderer } from './renderer';
import { getPreferences } from '../ui/preferences';

export interface DragRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface AlertMarker {
  x: number;
  z: number;
  born: number;
  color: string;
}

const ORDER_TRAIL_COLORS: Record<OrderKind, string> = {
  move: 'rgba(111, 182, 207, 0.58)',
  attackMove: 'rgba(227, 115, 131, 0.68)',
  attack: 'rgba(227, 115, 131, 0.8)',
  patrol: 'rgba(63, 138, 163, 0.62)',
  build: 'rgba(168, 192, 201, 0.58)',
  repair: 'rgba(122, 154, 166, 0.62)',
  assist: 'rgba(111, 182, 207, 0.55)',
  load: 'rgba(157, 176, 185, 0.62)',
  unload: 'rgba(157, 176, 185, 0.62)',
};

/**
 * Canvas2D HUD layer for healthbars, construction progress and marquee
 * selection. DOM is deliberately not used for these: projected bars follow the
 * interpolated models and the smoothly moving camera on every display frame,
 * while persistent damage/construction overlays are discovered by a 10 Hz scan.
 * One canvas is far cheaper than hundreds of styled elements.
 */
export class Overlay2D {
  readonly canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private dpr = 1;
  private baseDpr = 1;
  private cssWidth = 1;
  private cssHeight = 1;
  private renderScale = 1;
  private readonly screenPos = { x: 0, y: 0, z: 0 };
  private readonly contactPos = { x: 0, y: 0, z: 0 };
  private readonly rallyFrom = { x: 0, y: 0, z: 0 };
  private readonly rallyTo = { x: 0, y: 0, z: 0 };
  private readonly orderFrom = { x: 0, y: 0, z: 0 };
  private readonly orderTo = { x: 0, y: 0, z: 0 };
  private readonly threatPos = { x: 0, y: 0, z: 0 };
  private alerts: AlertMarker[] = [];
  private fontScale = 1;
  private readonly refreshFontScale = (): void => {
    const scale = Number.parseFloat(
      getComputedStyle(document.documentElement).getPropertyValue('--ui-font-scale'),
    );
    this.fontScale = Number.isFinite(scale) && scale > 0 ? scale : 1;
  };
  private readonly borderColors = new Map<number, string>();
  private readonly persistentBars: Entity[] = [];
  private alwaysBars = false;
  private readonly repeatBuildings: Entity[] = [];
  private readonly radarContacts: RadarContact[] = [];
  private nextScanAt = 0;
  private lastGame: Game | null = null;
  private hidden = false;
  private chromeDirty = true;
  private chromeObserver: ResizeObserver | null = null;
  private chromeRefs: HTMLElement[] = [];
  private safeLeft = 24;
  private safeRight = 0;
  private safeTop = 84;
  private safeBottom = 0;
  private readonly invalidateChrome = (): void => {
    this.chromeDirty = true;
  };

  constructor(container: HTMLElement) {
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'overlay-canvas';
    container.appendChild(this.canvas);
    const ctx = this.canvas.getContext('2d', { alpha: true });
    if (!ctx) throw new Error('2D overlay unavailable');
    this.ctx = ctx;
    this.refreshFontScale();
    window.addEventListener('hexrts:preferences', this.refreshFontScale);
    window.addEventListener('hexrts:preferences', this.invalidateChrome);
    window.addEventListener('resize', this.invalidateChrome);
    this.resize(container);
  }

  resize(container: HTMLElement, baseDprOverride?: number): void {
    const width = Math.max(1, container.clientWidth);
    const height = Math.max(1, container.clientHeight);
    const baseDpr =
      baseDprOverride !== undefined && Number.isFinite(baseDprOverride) && baseDprOverride > 0
        ? baseDprOverride
        : Math.min(window.devicePixelRatio || 1, 1.25);
    if (width === this.cssWidth && height === this.cssHeight && baseDpr === this.baseDpr) {
      return;
    }
    this.cssWidth = width;
    this.cssHeight = height;
    this.baseDpr = baseDpr;
    this.canvas.style.width = `${this.cssWidth}px`;
    this.canvas.style.height = `${this.cssHeight}px`;
    this.applyBackingScale();
  }

  private applyBackingScale(): void {
    this.dpr = this.baseDpr * this.renderScale;
    this.canvas.width = Math.floor(this.cssWidth * this.dpr);
    this.canvas.height = Math.floor(this.cssHeight * this.dpr);
    this.chromeDirty = true;
  }

  private measureChrome(): void {
    const selectors = ['.left-column', '.right-column', '.topbar', '.bottom-dock'];
    const refs = selectors.map((selector) => document.querySelector<HTMLElement>(selector));
    const elements = refs.filter((element): element is HTMLElement => !!element);
    if (
      this.chromeObserver &&
      (this.chromeRefs.length !== elements.length ||
        elements.some((element, index) => this.chromeRefs[index] !== element))
    ) {
      this.chromeObserver.disconnect();
      this.chromeObserver = null;
    }
    if (!this.chromeObserver && typeof ResizeObserver !== 'undefined') {
      this.chromeObserver = new ResizeObserver(this.invalidateChrome);
      for (const element of elements) this.chromeObserver.observe(element);
    }
    this.chromeRefs = elements;
    const w = this.canvas.width / this.dpr;
    const h = this.canvas.height / this.dpr;
    const leftRail = refs[0]?.getBoundingClientRect();
    const rightRail = refs[1]?.getBoundingClientRect();
    const topbar = refs[2]?.getBoundingClientRect();
    const dock = refs[3]?.getBoundingClientRect();
    this.safeLeft = Math.max(24, (leftRail?.right ?? 0) + 12);
    // Keep the safe rect non-empty even when rails overlap or are hidden;
    // an inverted rect mirrors off-screen alert bearings.
    this.safeRight = Math.max(this.safeLeft + 48, Math.min(w - 24, (rightRail?.left ?? w) - 12));
    this.safeTop = Math.max(84, (topbar?.bottom ?? 0) + 12);
    this.safeBottom = Math.max(this.safeTop + 48, Math.min(h - 24, (dock?.top ?? h) - 12));
    this.chromeDirty = false;
  }

  alert(x: number, z: number, color = '#e37383'): void {
    const now = performance.now();
    for (const active of this.alerts) {
      if (now - active.born < 900 && Math.hypot(active.x - x, active.z - z) < 9) return;
    }
    this.alerts.push({ x, z, born: now, color });
    if (this.alerts.length > 12) this.alerts.shift();
  }

  /** Projected health/shield/construction bar for one entity. */
  private drawBar(
    game: Game,
    renderer: SceneRenderer,
    hovered: Entity,
    e: Entity,
    tr: { x: number; y: number; z: number },
    w: number,
    h: number,
  ): void {
    const hcomp = game.getHealth(e);
    if (!hcomp) return;
    const u = game.getUnit(e);
    const b = game.getBuilding(e);
    if (!u && !b) return;
    const owner = u?.player ?? b!.player;
    const highlighted = renderer.isSelected(e) || hovered === e;
    const constructing = !!b && !b.active;
    const damaged = hcomp.hp < hcomp.maxHp - 0.01 || hcomp.shield > 0.01;
    if (!highlighted && !damaged && !constructing && !(this.alwaysBars && !!u)) return;
    const model = u ? unitModel(u.def.id) : buildingModel(b!.defId);
    const width = Math.max(34, Math.min(110, model.radius * model.scale * 13));
    const x = tr.x - width / 2;
    const y = tr.y - 7;
    if (x > w || x + width < 0 || y > h || y < -20) return;
    const team = game.players[owner];
    let border = '#9db0b9';
    if (team) {
      border = this.borderColors.get(team.color) ?? '';
      if (!border) {
        border = `#${team.color.toString(16).padStart(6, '0')}`;
        this.borderColors.set(team.color, border);
      }
    }
    const ctx = this.ctx;
    ctx.fillStyle = 'rgba(11,17,22,0.82)';
    ctx.fillRect(x - 1, y - 1, width + 2, 6);
    const ratio = Math.max(0, Math.min(1, hcomp.hp / Math.max(1, hcomp.maxHp)));
    const barColor =
      ratio < 0.28 ? '#e37383' : ratio < 0.55 ? '#a8c0c9' : '#7a9aa6';
    ctx.fillStyle = barColor;
    ctx.fillRect(x, y, width * ratio, 4);
    ctx.strokeStyle = border;
    ctx.lineWidth = 1;
    ctx.strokeRect(x - 0.5, y - 0.5, width + 1, 5);
    let shieldY = y - 4;
    if (hcomp.maxShield > 0) {
      const sr = Math.max(0, Math.min(1, hcomp.shield / hcomp.maxShield));
      ctx.fillStyle = 'rgba(11,17,22,0.8)';
      ctx.fillRect(x, shieldY, width, 3);
      ctx.fillStyle = '#6fb6cf';
      ctx.fillRect(x, shieldY, width * sr, 3);
      shieldY -= 4;
    }
    if (constructing && b) {
      const py = y + 7;
      ctx.fillStyle = 'rgba(11,17,22,0.82)';
      ctx.fillRect(x, py, width, 5);
      ctx.fillStyle = '#6fb6cf';
      ctx.fillRect(x, py, width * Math.max(0, Math.min(1, b.progress)), 3);
      ctx.fillStyle = '#e8eef0';
      ctx.font = `${8 * this.fontScale}px ui-monospace, monospace`;
      ctx.textAlign = 'center';
      ctx.fillText(`${Math.floor(b.progress * 100)}%`, x + width / 2, py - 5);
      ctx.textAlign = 'left';
    }
    if (highlighted) {
      ctx.strokeStyle = 'rgba(111,182,207,0.9)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(x - 6, y + 6);
      ctx.lineTo(x - 2, y + 6);
      ctx.moveTo(x + width + 6, y + 6);
      ctx.lineTo(x + width + 2, y + 6);
      ctx.stroke();
    }
  }

  render(
    game: Game,
    renderer: SceneRenderer,
    hovered: Entity,
    selected: ReadonlySet<Entity>,
    drag: DragRect | null,
  ): void {
    const now = performance.now();
    // Projected bars must be redrawn in the same display frame as the 3D pass:
    // the camera eases every frame and units interpolate between fixed ticks.
    // A lower redraw rate leaves bars visibly stepped behind the models while
    // panning, zooming or rotating.
    //
    // Match the 3D pass's adaptive resolution: at a downscaled frame the
    // world-space bars do not need a full-DPR transparent canvas. DOM HUD stays
    // at native resolution.
    const scale = Math.max(0.5, Math.min(1, renderer.resolutionScale));
    const baseDpr = renderer.baseDpr;
    if (
      Math.abs(scale - this.renderScale) > 0.01 ||
      Math.abs(baseDpr - this.baseDpr) > 0.001
    ) {
      this.renderScale = scale;
      this.baseDpr = baseDpr;
      this.applyBackingScale();
    }

    const ctx = this.ctx;
    const w = this.canvas.width / this.dpr;
    const h = this.canvas.height / this.dpr;
    const local = game.localPlayer;

    ctx.font = `${9 * this.fontScale}px ui-monospace, monospace`;
    ctx.textBaseline = 'middle';

    if (game !== this.lastGame) {
      this.lastGame = game;
      this.nextScanAt = 0;
      this.persistentBars.length = 0;
      this.repeatBuildings.length = 0;
      this.radarContacts.length = 0;
      this.alerts.length = 0;
    }
    if (this.alerts.length) {
      let keep = 0;
      for (const alert of this.alerts) {
        if (now - alert.born < 8000) this.alerts[keep++] = alert;
      }
      this.alerts.length = keep;
    }
    if (now >= this.nextScanAt) {
      this.nextScanAt = now + 100;
      this.persistentBars.length = 0;
      this.repeatBuildings.length = 0;
      const units = game.unitComponents();
      const buildings = game.buildingComponents();
      const healths = game.healthComponents();
      const alwaysBars = getPreferences().alwaysHealthBars;
      this.alwaysBars = alwaysBars;
      for (const e of game.units) {
        const index = e & ENTITY_INDEX_MASK;
        const health = healths[index];
        const u = units[index];
        if (!health || !u || u.transport) continue;
        if (local >= 0 && u.player !== local && !game.isVisibleTo(local, e)) continue;
        if (alwaysBars || health.hp < health.maxHp - 0.01 || health.shield > 0.01) {
          this.persistentBars.push(e);
        }
      }
      for (const e of game.buildings) {
        const index = e & ENTITY_INDEX_MASK;
        const health = healths[index];
        const b = buildings[index];
        if (!health || !b || (!b.active && !b.started)) continue;
        if (local >= 0 && b.player !== local && !game.isVisibleTo(local, e)) continue;
        if (health.hp < health.maxHp - 0.01 || health.shield > 0.01 || !b.active) {
          this.persistentBars.push(e);
        }
        if (b.repeat) this.repeatBuildings.push(e);
      }
      const contacts = game.getRadarContacts(local);
      this.radarContacts.length = 0;
      for (const contact of contacts) this.radarContacts.push(contact);
    }

    const hasContent =
      selected.size > 0 ||
      hovered !== 0 ||
      this.persistentBars.length > 0 ||
      this.repeatBuildings.length > 0 ||
      this.radarContacts.length > 0 ||
      this.alerts.length > 0 ||
      (drag !== null && (Math.abs(drag.w) > 3 || Math.abs(drag.h) > 3));
    if (!hasContent) {
      if (!this.hidden) {
        this.hidden = true;
        ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
        ctx.clearRect(0, 0, w, h);
        this.canvas.style.display = 'none';
      }
      return;
    }
    if (this.hidden) {
      this.hidden = false;
      this.canvas.style.display = '';
    }
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    // Selected and hovered bars track the camera every frame; all other
    // damaged/constructing bars come from the 10 Hz persistent scan.
    for (const e of selected) {
      if (
        game.getHealth(e) &&
        renderer.entityScreenPositionInto(e, this.screenPos)
      ) {
        this.drawBar(game, renderer, hovered, e, this.screenPos, w, h);
      }
    }
    if (hovered && !selected.has(hovered)) {
      const visible = local < 0 || game.getOwner(hovered) === local || game.isVisibleTo(local, hovered);
      if (
        visible &&
        game.getHealth(hovered) &&
        renderer.entityScreenPositionInto(hovered, this.screenPos)
      ) {
        this.drawBar(game, renderer, hovered, hovered, this.screenPos, w, h);
      }
    }
    // The 10 Hz scan already filtered these lists by ownership/visibility.
    for (const e of this.persistentBars) {
      if (selected.has(e) || e === hovered) continue;
      if (renderer.entityScreenPositionInto(e, this.screenPos)) {
        this.drawBar(game, renderer, hovered, e, this.screenPos, w, h);
      }
    }
    for (const e of this.repeatBuildings) {
      if (!renderer.entityScreenPositionInto(e, this.screenPos)) continue;
      const pos = this.screenPos;
      const x = pos.x;
      const y = pos.y - 28;
      if (x > w || x < 0 || y > h || y < -20) continue;
      ctx.fillStyle = 'rgba(11,17,22,0.82)';
      ctx.fillRect(x - 9, y - 5, 18, 10);
      ctx.strokeStyle = 'rgba(111,182,207,0.85)';
      ctx.lineWidth = 1;
      ctx.strokeRect(x - 8.5, y - 4.5, 17, 9);
      ctx.strokeStyle = '#6fb6cf';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.arc(x - 3.2, y, 2.8, 0, Math.PI * 2);
      ctx.arc(x + 3.2, y, 2.8, 0, Math.PI * 2);
      ctx.stroke();
    }

    if (local >= 0) {
      const pulse = 0.65 + 0.25 * Math.sin(game.tick * 0.22);
      for (const contact of this.radarContacts) {
        if (!game.isAlive(contact.entity) || game.isVisibleTo(local, contact.entity)) continue;
        if (
          !renderer.worldScreenPositionInto(
            contact.x,
            contact.y + 1.2,
            contact.z,
            this.contactPos,
          )
        ) {
          continue;
        }
        const pos = this.contactPos;
        if (pos.x < -8 || pos.x > w + 8 || pos.y < -8 || pos.y > h + 8) continue;
        ctx.strokeStyle = `rgba(227, 115, 131, ${pulse})`;
        ctx.fillStyle = 'rgba(227, 115, 131, 0.13)';
        ctx.lineWidth = 1.25;
        if (contact.building) {
          ctx.fillRect(pos.x - 4, pos.y - 4, 8, 8);
          ctx.strokeRect(pos.x - 4, pos.y - 4, 8, 8);
        } else {
          ctx.beginPath();
          ctx.arc(pos.x, pos.y, 4, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
      }
    }

    // Selected factories with a rally point draw a dashed deployment spine.
    if (selected.size) {
      const map = game.map;
      ctx.save();
      ctx.setLineDash([5, 4]);
      ctx.lineWidth = 1.25;
      for (const e of selected) {
        const b = game.getBuilding(e);
        if (!b || b.rally < 0) continue;
        const fromY = map.cellY(b.anchor) + 1.8;
        const toY = map.cellY(b.rally) + 0.45;
        if (
          !renderer.worldScreenPositionInto(
            map.centerX(b.anchor),
            fromY,
            map.centerZ(b.anchor),
            this.rallyFrom,
          ) ||
          !renderer.worldScreenPositionInto(
            map.centerX(b.rally),
            toY,
            map.centerZ(b.rally),
            this.rallyTo,
          )
        ) {
          continue;
        }
        const from = this.rallyFrom;
        const to = this.rallyTo;
        ctx.strokeStyle = 'rgba(11,17,22,0.42)';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(from.x, from.y);
        ctx.lineTo(to.x, to.y);
        ctx.stroke();
        ctx.strokeStyle = 'rgba(111,182,207,0.68)';
        ctx.lineWidth = 1.25;
        ctx.beginPath();
        ctx.moveTo(from.x, from.y);
        ctx.lineTo(to.x, to.y);
        ctx.stroke();
        const dx = to.x - from.x;
        const dy = to.y - from.y;
        const length = Math.hypot(dx, dy);
        if (length > 22) {
          const ux = dx / length;
          const uy = dy / length;
          ctx.setLineDash([]);
          ctx.strokeStyle = 'rgba(111,182,207,0.8)';
          ctx.beginPath();
          ctx.moveTo(to.x - ux * 8, to.y - uy * 8);
          ctx.lineTo(to.x, to.y);
          ctx.stroke();
          ctx.setLineDash([5, 4]);
        }
        ctx.fillStyle = 'rgba(11,17,22,0.86)';
        ctx.strokeStyle = 'rgba(111,182,207,0.9)';
        ctx.setLineDash([]);
        ctx.beginPath();
        ctx.arc(to.x, to.y, 4.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = 'rgba(111,182,207,0.9)';
        ctx.beginPath();
        ctx.arc(to.x, to.y, 1.8, 0, Math.PI * 2);
        ctx.fill();
        ctx.font = `${8 * this.fontScale}px ui-monospace, monospace`;
        ctx.textAlign = 'left';
        ctx.fillStyle = 'rgba(232,238,240,0.72)';
        ctx.fillText('RALLY', to.x + 8, to.y - 2);
        ctx.setLineDash([5, 4]);
      }
      ctx.restore();
    }

    // Selected units expose their queued command spine. The active order is
    // included, so shift-queued routes remain readable after the order ping
    // has faded. Limit the number of traced units to keep large selections
    // legible and cheap.
    if (selected.size && local >= 0) {
      const map = game.map;
      let traced = 0;
      ctx.save();
      ctx.lineWidth = 1.2;
      ctx.setLineDash([4, 5]);
      for (const e of selected) {
        const u = game.getUnit(e);
        if (!u || u.player !== local || !u.orders.length) continue;
        if (++traced > 10) break;
        let from = this.orderFrom;
        let to = this.orderTo;
        const startCell = u.cell;
        if (
          startCell < 0 ||
          startCell >= map.cellCount ||
          !renderer.worldScreenPositionInto(
            map.centerX(startCell),
            map.cellY(startCell) + 0.55,
            map.centerZ(startCell),
            from,
          )
        ) {
          continue;
        }
        let lastCell = startCell;
        for (const order of u.orders) {
          const cell = order.cell;
          if (cell < 0 || cell >= map.cellCount || cell === lastCell) continue;
          if (
            !renderer.worldScreenPositionInto(
              map.centerX(cell),
              map.cellY(cell) + 0.55,
              map.centerZ(cell),
              to,
            )
          ) {
            continue;
          }
          ctx.strokeStyle = 'rgba(11, 17, 22, 0.48)';
          ctx.lineWidth = 3;
          ctx.beginPath();
          ctx.moveTo(from.x, from.y);
          ctx.lineTo(to.x, to.y);
          ctx.stroke();
          const color = ORDER_TRAIL_COLORS[order.kind] ?? ORDER_TRAIL_COLORS.move;
          ctx.strokeStyle = color;
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.moveTo(from.x, from.y);
          ctx.lineTo(to.x, to.y);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.fillStyle = 'rgba(11, 17, 22, 0.82)';
          ctx.strokeStyle = color;
          ctx.beginPath();
          ctx.arc(to.x, to.y, 3, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
          ctx.setLineDash([4, 5]);
          lastCell = cell;
          const swap = from;
          from = to;
          to = swap;
        }
      }
      ctx.restore();
    }

    // Threat bearings: on-screen alerts pulse at the attack location, while
    // off-screen alerts pin a directional chevron to the playfield edge. The
    // safe rectangle excludes the command rails so indicators are never hidden
    // beneath the HUD chrome. Layout is cached and invalidated by a
    // ResizeObserver instead of forcing style/layout on every frame.
    if (this.alerts.length) {
      if (this.chromeDirty) this.measureChrome();
      const safeLeft = this.safeLeft;
      const safeRight = this.safeRight;
      const safeTop = this.safeTop;
      const safeBottom = this.safeBottom;
      const safeCx = (safeLeft + safeRight) / 2;
      const safeCy = (safeTop + safeBottom) / 2;
      for (const alert of this.alerts) {
      const age = (now - alert.born) / 8000;
      if (age >= 1) continue;
      const cell = game.map.worldToCell(alert.x, alert.z);
      const y = (cell >= 0 ? game.map.cellY(cell) : 0) + 1.2;
      if (!renderer.worldScreenPositionInto(alert.x, y, alert.z, this.threatPos)) continue;
      const pos = this.threatPos;
      const fade = 1 - age;
      const pulse = 0.7 + 0.3 * Math.sin(now / 150);
      ctx.save();
      ctx.globalAlpha = fade;
      if (
        pos.x >= safeLeft &&
        pos.x <= safeRight &&
        pos.y >= safeTop &&
        pos.y <= safeBottom
      ) {
        ctx.strokeStyle = alert.color;
        ctx.fillStyle = 'rgba(227,115,131,0.16)';
        ctx.lineWidth = 1.5;
        const radius = 8 + pulse * 3;
        ctx.beginPath();
        ctx.arc(pos.x, pos.y, radius, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(pos.x - 4, pos.y);
        ctx.lineTo(pos.x + 4, pos.y);
        ctx.moveTo(pos.x, pos.y - 4);
        ctx.lineTo(pos.x, pos.y + 4);
        ctx.stroke();
      } else {
        const dx = pos.x - safeCx;
        const dy = pos.y - safeCy;
        if (Math.abs(dx) < 1 && Math.abs(dy) < 1) {
          ctx.restore();
          continue;
        }
        const spanX = Math.max(24, (safeRight - safeLeft) / 2 - 26);
        const spanY = Math.max(24, (safeBottom - safeTop) / 2 - 26);
        const scale = Math.min(
          spanX / Math.max(1, Math.abs(dx)),
          spanY / Math.max(1, Math.abs(dy)),
        );
        const ex = safeCx + dx * scale;
        const ey = safeCy + dy * scale;
        const angle = Math.atan2(dy, dx);
        ctx.translate(ex, ey);
        ctx.rotate(angle);
        ctx.fillStyle = alert.color;
        ctx.strokeStyle = 'rgba(11,17,22,0.9)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(12, 0);
        ctx.lineTo(-7, -7);
        ctx.lineTo(-3, 0);
        ctx.lineTo(-7, 7);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        }
        ctx.restore();
      }
    }

    if (drag && (Math.abs(drag.w) > 3 || Math.abs(drag.h) > 3)) {
      ctx.fillStyle = 'rgba(111,182,207,0.08)';
      ctx.strokeStyle = '#6fb6cf';
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 3]);
      ctx.fillRect(drag.x, drag.y, drag.w, drag.h);
      ctx.strokeRect(drag.x + 0.5, drag.y + 0.5, drag.w, drag.h);
      ctx.setLineDash([]);
    }
  }
}
