import { afterEach, describe, expect, it, vi } from 'vitest';
import { FrameLoop, type FrameLoopHost } from '../src/frameLoop';
import type { Game } from '../src/sim/game';
import type { SceneRenderer } from '../src/render/renderer';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('frame loop cadence', () => {
  it('reports display RAF cadence while paused instead of idle render cadence', () => {
    vi.stubGlobal('requestAnimationFrame', () => 1);
    vi.stubGlobal('cancelAnimationFrame', () => {});
    const step = vi.fn();
    const game = { gameOver: false, step } as unknown as Game;
    const renderer = { update: vi.fn() } as unknown as SceneRenderer;
    const host: FrameLoopHost = {
      active: () => true,
      game: () => game,
      renderer: () => renderer,
      input: () => null,
      lockstep: () => null,
      paused: () => true,
      hud: () => null,
      overlay: () => null,
      selection: () => new Set(),
      hovered: () => 0,
      dragRect: () => null,
      takeCommands: () => [],
      networkTerminal: () => true,
      setNetworkStatus: () => {},
      pruneSelection: () => {},
      refreshHover: () => {},
    };
    const loop = new FrameLoop(host);
    const seam = loop as unknown as { frame: (now: number) => void };
    for (let frame = 1; frame <= 60; frame++) seam.frame(frame * (1000 / 60));

    expect(loop.fps).toBeGreaterThan(55);
    expect(loop.fps).toBeLessThan(65);
    expect(renderer.update).toHaveBeenCalledTimes(1);
    expect(step).not.toHaveBeenCalled();
  });

  it('holds the frozen endpoint on the first frame after a clock reset', () => {
    vi.stubGlobal('requestAnimationFrame', () => 1);
    vi.stubGlobal('cancelAnimationFrame', () => {});
    const step = vi.fn();
    const game = { gameOver: false, step } as unknown as Game;
    const update = vi.fn();
    const renderer = { update } as unknown as SceneRenderer;
    const host: FrameLoopHost = {
      active: () => true,
      game: () => game,
      renderer: () => renderer,
      input: () => null,
      lockstep: () => null,
      paused: () => false,
      hud: () => null,
      overlay: () => null,
      selection: () => new Set(),
      hovered: () => 0,
      dragRect: () => null,
      takeCommands: () => [],
      networkTerminal: () => true,
      setNetworkStatus: () => {},
      pruneSelection: () => {},
      refreshHover: () => {},
    };
    const loop = new FrameLoop(host);
    const seam = loop as unknown as { frame: (now: number) => void };
    loop.resetClock();
    seam.frame(performance.now() + 5);
    expect(update).toHaveBeenCalledTimes(1);
    expect(update.mock.calls[0]![1]).toBe(1);
    expect(step).not.toHaveBeenCalled();
  });

  it('renders the authoritative endpoint when a local step ends the match', () => {
    vi.stubGlobal('requestAnimationFrame', () => 1);
    vi.stubGlobal('cancelAnimationFrame', () => {});
    const game = {
      gameOver: false,
      step: () => {
        game.gameOver = true;
      },
    } as unknown as Game;
    const update = vi.fn();
    const renderer = { update } as unknown as SceneRenderer;
    const host: FrameLoopHost = {
      active: () => true,
      game: () => game,
      renderer: () => renderer,
      input: () => null,
      lockstep: () => null,
      paused: () => false,
      hud: () => null,
      overlay: () => null,
      selection: () => new Set(),
      hovered: () => 0,
      dragRect: () => null,
      takeCommands: () => [],
      networkTerminal: () => false,
      setNetworkStatus: () => {},
      pruneSelection: () => {},
      refreshHover: () => {},
    };
    const loop = new FrameLoop(host);
    const seam = loop as unknown as { frame: (now: number) => void };
    loop.resetClock();
    const base = performance.now();
    for (let i = 1; i <= 4; i++) seam.frame(base + i * 16);
    expect(update.mock.calls.at(-1)?.[1]).toBe(1);
  });

  it('steps the simulation on accumulated display time and updates every frame', () => {
    vi.stubGlobal('requestAnimationFrame', () => 1);
    vi.stubGlobal('cancelAnimationFrame', () => {});
    const step = vi.fn();
    const game = { gameOver: false, step } as unknown as Game;
    const renderer = { update: vi.fn() } as unknown as SceneRenderer;
    const input = { update: vi.fn() } as unknown as NonNullable<
      ReturnType<FrameLoopHost['input']>
    >;
    const host: FrameLoopHost = {
      active: () => true,
      game: () => game,
      renderer: () => renderer,
      input: () => input,
      lockstep: () => null,
      paused: () => false,
      hud: () => null,
      overlay: () => null,
      selection: () => new Set(),
      hovered: () => 0,
      dragRect: () => null,
      takeCommands: () => [],
      networkTerminal: () => true,
      setNetworkStatus: () => {},
      pruneSelection: () => {},
      refreshHover: () => {},
    };
    const loop = new FrameLoop(host);
    const seam = loop as unknown as { frame: (now: number) => void };
    for (let frame = 1; frame <= 40; frame++) seam.frame(frame * 16);
    expect(input.update).toHaveBeenCalledTimes(40);
    expect(renderer.update).toHaveBeenCalledTimes(40);
    expect(step.mock.calls.length).toBeGreaterThan(10);
  });
});