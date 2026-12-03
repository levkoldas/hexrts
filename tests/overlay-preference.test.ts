// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Overlay2D } from '../src/render/overlay';
import type { SceneRenderer } from '../src/render/renderer';
import { loadPreferences } from '../src/ui/preferences';
import { commander, passiveGame } from './helpers';

const fillRect = vi.fn();

beforeEach(() => {
  fillRect.mockClear();
  const base: Record<string, unknown> = {
    clearRect: vi.fn(),
    setTransform: vi.fn(),
    fillRect,
    strokeRect: vi.fn(),
    fillText: vi.fn(),
    measureText: () => ({ width: 10 }),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    stroke: vi.fn(),
    arc: vi.fn(),
    setLineDash: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
  };
  const context = new Proxy(base, {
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
  HTMLCanvasElement.prototype.getContext = vi.fn(() => context) as never;
});

afterEach(() => {
  localStorage.clear();
});

function renderWithPreference(enabled: boolean, seed: number): number {
  fillRect.mockClear();
  localStorage.setItem(
    'hexrts.preferences',
    JSON.stringify({ alwaysHealthBars: enabled }),
  );
  loadPreferences();
  const game = passiveGame(seed, 96, 96);
  const unit = commander(game);
  const overlay = new Overlay2D(document.body);
  const renderer = {
    resolutionScale: 1,
    baseDpr: 1,
    isSelected: () => false,
    entityScreenPositionInto: (entity: number, out: { x: number; y: number; z: number }) => {
      if (entity !== unit) return false;
      out.x = 100;
      out.y = 100;
      out.z = 0;
      return true;
    },
  } as unknown as SceneRenderer;
  overlay.render(game, renderer, 0, new Set(), null);
  return fillRect.mock.calls.length;
}

describe('overlay health-bar preference', () => {
  it('draws full-health unit bars only when the preference is enabled', () => {
    expect(renderWithPreference(true, 9301)).toBeGreaterThan(0);
    expect(renderWithPreference(false, 9302)).toBe(0);
  });
});
