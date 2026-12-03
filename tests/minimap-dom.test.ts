// @vitest-environment happy-dom
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { passiveGame } from './helpers';
import { Minimap } from '../src/ui/minimap';
import type { SceneRenderer } from '../src/render/renderer';

function context(): CanvasRenderingContext2D {
  const base: Record<string, unknown> = {
    createImageData: (width: number, height: number) => ({
      width,
      height,
      data: new Uint8ClampedArray(width * height * 4),
    }),
    setTransform: vi.fn(),
    clearRect: vi.fn(),
    fillRect: vi.fn(),
    drawImage: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    translate: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    closePath: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    arc: vi.fn(),
    strokeRect: vi.fn(),
    putImageData: vi.fn(),
    fillText: vi.fn(),
    globalAlpha: 1,
    imageSmoothingEnabled: true,
    lineWidth: 1,
    fillStyle: '',
    strokeStyle: '',
    font: '',
    textAlign: 'center',
  };
  return new Proxy(base, {
    get(target, key: string) {
      if (key in target) return target[key];
      const fn = vi.fn();
      target[key] = fn;
      return fn;
    },
    set(target, key: string, value) {
      target[key] = value;
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
}

let drawCtx: CanvasRenderingContext2D;

beforeAll(() => {
  const ctx = context();
  drawCtx = ctx;
  HTMLCanvasElement.prototype.getContext = vi.fn(() => ctx) as never;
});

beforeEach(() => {
  document.body.innerHTML = '<canvas id="minimap"></canvas>';
});

describe('minimap DOM surface', () => {
  it('renders game state and routes left/right pointer actions', () => {
    const game = passiveGame(9001, 96, 96);
    const focusWorld = vi.fn();
    const orderWorld = vi.fn();
    const canvas = document.getElementById('minimap') as HTMLCanvasElement;
    canvas.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 280, height: 190, right: 280, bottom: 190 }) as DOMRect;
    const minimap = new Minimap(canvas, { focusWorld, orderWorld });
    const renderer = {
      cameraRig: { centerX: 10, centerZ: 10, yawAngle: 0, zoom: 100 },
    } as unknown as SceneRenderer;
    minimap.setGame(game, renderer);
    expect(() => minimap.render(new Set())).not.toThrow();
    expect(drawCtx.drawImage).toHaveBeenCalled();
    expect(drawCtx.fillRect).toHaveBeenCalled();
    expect(drawCtx.arc).toHaveBeenCalled();
    minimap.addPing(game.map.centerX(0), game.map.centerZ(0));
    expect(() => minimap.render(new Set())).not.toThrow();

    canvas.dispatchEvent(
      new MouseEvent('pointerdown', { bubbles: true, clientX: 120, clientY: 90, button: 0 }),
    );
    const bounds = game.map.bounds;
    expect(focusWorld).toHaveBeenCalledWith(
      bounds.minX + ((112 / 264) * (bounds.maxX - bounds.minX)),
      bounds.minZ + ((82 / 174) * (bounds.maxZ - bounds.minZ)),
    );
    const contextMenu = new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      clientX: 120,
      clientY: 90,
      button: 2,
    });
    expect(canvas.dispatchEvent(contextMenu)).toBe(false);
    expect(orderWorld).toHaveBeenCalledWith(
      bounds.minX + ((112 / 264) * (bounds.maxX - bounds.minX)),
      bounds.minZ + ((82 / 174) * (bounds.maxZ - bounds.minZ)),
    );

    minimap.setGame(null, null);
    expect(drawCtx.clearRect).toHaveBeenCalled();
    expect(canvas.width).toBeGreaterThan(0);
  });

  it('pans with the keyboard and focuses the local start', () => {
    const game = passiveGame(9003, 96, 96);
    const focusWorld = vi.fn();
    const canvas = document.getElementById('minimap') as HTMLCanvasElement;
    canvas.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 280, height: 190, right: 280, bottom: 190 }) as DOMRect;
    const minimap = new Minimap(canvas, { focusWorld, orderWorld: vi.fn() });
    const renderer = {
      cameraRig: { centerX: 10, centerZ: 10, yawAngle: 0, zoom: 100 },
    } as unknown as SceneRenderer;
    minimap.setGame(game, renderer);

    const stepX = (game.map.bounds.maxX - game.map.bounds.minX) * 0.08;
    const right = new KeyboardEvent('keydown', {
      key: 'ArrowRight',
      bubbles: true,
      cancelable: true,
    });
    expect(canvas.dispatchEvent(right)).toBe(false);
    expect(focusWorld).toHaveBeenCalledWith(10 + stepX, 10);

    focusWorld.mockClear();
    canvas.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
    const start = game.startCellForPlayer[game.localPlayer];
    expect(start).toBeDefined();
    expect(focusWorld).toHaveBeenCalledWith(
      game.map.centerX(start!),
      game.map.centerZ(start!),
    );
  });

  it('scales the backing canvas for high-DPI layouts', () => {
    Object.defineProperty(window, 'devicePixelRatio', {
      configurable: true,
      value: 2,
    });
    const canvas = document.getElementById('minimap') as HTMLCanvasElement;
    canvas.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 300, height: 200, right: 300, bottom: 200 }) as DOMRect;
    const minimap = new Minimap(canvas, { focusWorld: vi.fn(), orderWorld: vi.fn() });
    expect(canvas.width).toBe(600);
    expect(canvas.height).toBe(400);
    minimap.setGame(passiveGame(9002, 96, 96), null);
    expect(() => minimap.render(new Set())).not.toThrow();
  });
});