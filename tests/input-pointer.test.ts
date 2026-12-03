// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../src/app';
import { InputController } from '../src/input';
import { BUILDING_DEFS } from '../src/sim/defs';
import { commander, findAnchor, freeGroundCells, passiveGame, spawn } from './helpers';

function pointerEvent(
  type: string,
  x: number,
  y: number,
  button = 0,
  pointerId = 1,
): PointerEvent {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: x,
    clientY: y,
    button,
  });
  Object.defineProperty(event, 'pointerId', { value: pointerId });
  Object.defineProperty(event, 'pointerType', { value: 'mouse' });
  return event as PointerEvent;
}

function fakeApp(): {
  app: App;
  selectGroup: ReturnType<typeof vi.fn>;
  removeFromSelection: ReturnType<typeof vi.fn>;
  setDragRect: ReturnType<typeof vi.fn>;
} {
  const selectGroup = vi.fn();
  const removeFromSelection = vi.fn();
  const setDragRect = vi.fn();
  const app = {
    game: { gameOver: false },
    renderer: {
      entityAtScreen: vi.fn(() => 0),
      cellAtScreen: vi.fn(() => 0),
      height: 800,
      setHoverCell: vi.fn(),
      hideBuildGhost: vi.fn(),
      cameraRig: { zoomBy: vi.fn(), panScreen: vi.fn() },
    },
    selection: new Set<number>(),
    mode: 'none',
    isPaused: false,
    hud: null,
    selectGroup,
    removeFromSelection,
    setDragRect,
    setHovered: vi.fn(),
    cancelMode: vi.fn(),
  } as unknown as App;
  return { app, selectGroup, removeFromSelection, setDragRect };
}

beforeEach(() => {
  document.body.innerHTML = '<div id="viewport"></div><div id="hud">HUD</div>';
});

describe('input pointer hit testing', () => {
  it('does not commit a marquee released over HUD chrome', () => {
    const viewport = document.getElementById('viewport')!;
    const hud = document.getElementById('hud')!;
    viewport.getBoundingClientRect = () =>
      ({ left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800 }) as DOMRect;
    const { app, selectGroup, removeFromSelection } = fakeApp();
    const input = new InputController(app, viewport);
    input.attach();
    vi.spyOn(document, 'elementFromPoint').mockImplementation((_x, y) =>
      y >= 700 ? hud : viewport,
    );

    viewport.dispatchEvent(pointerEvent('pointerdown', 400, 400));
    window.dispatchEvent(pointerEvent('pointermove', 600, 750));
    window.dispatchEvent(pointerEvent('pointerup', 600, 750));
    expect(selectGroup).not.toHaveBeenCalled();
    expect(removeFromSelection).not.toHaveBeenCalled();
    input.detach();
  });

  it('commits normal map clicks when the topmost element is the viewport', () => {
    const viewport = document.getElementById('viewport')!;
    viewport.getBoundingClientRect = () =>
      ({ left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800 }) as DOMRect;
    const { app, selectGroup } = fakeApp();
    const input = new InputController(app, viewport);
    input.attach();
    vi.spyOn(document, 'elementFromPoint').mockReturnValue(viewport);

    viewport.dispatchEvent(pointerEvent('pointerdown', 400, 400));
    window.dispatchEvent(pointerEvent('pointerup', 400, 400));
    expect(selectGroup).toHaveBeenCalledWith([], false);
    input.detach();
  });

  it('leaves Tab, Space and Enter to focused HUD controls', () => {
    const viewport = document.getElementById('viewport')!;
    const { app } = fakeApp();
    const hud = {
      cycleBuildCategory: vi.fn(),
      focusBase: vi.fn(),
      focusChat: vi.fn(),
    };
    Object.assign(app, { active: true, hud });
    const input = new InputController(app, viewport);
    input.attach();
    const button = document.createElement('button');
    button.textContent = 'DEPLOY';
    document.body.appendChild(button);
    button.focus();

    const press = (key: string): KeyboardEvent => {
      const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
      button.dispatchEvent(event);
      return event;
    };
    expect(press('Tab').defaultPrevented).toBe(false);
    expect(press(' ').defaultPrevented).toBe(false);
    expect(press('Enter').defaultPrevented).toBe(false);
    expect(hud.cycleBuildCategory).not.toHaveBeenCalled();
    expect(hud.focusBase).not.toHaveBeenCalled();
    expect(hud.focusChat).not.toHaveBeenCalled();
    input.detach();
  });

  it('does not route AltGr through gameplay hotkeys', () => {
    const viewport = document.getElementById('viewport')!;
    const { app } = fakeApp();
    const toggleWork = vi.fn();
    Object.assign(app, { active: true, toggleWorkSelected: toggleWork, hud: null });
    const input = new InputController(app, viewport);
    input.attach();
    const event = new KeyboardEvent('keydown', {
      key: 'h',
      altKey: true,
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(event, 'getModifierState', { value: () => true });
    window.dispatchEvent(event);
    expect(toggleWork).not.toHaveBeenCalled();
    input.detach();
  });

  it('routes the repeat hotkey through the visible HUD production scope', () => {
    const viewport = document.getElementById('viewport')!;
    const { app } = fakeApp();
    const toggleRepeat = vi.fn();
    Object.assign(app, {
      active: true,
      hud: { toggleRepeatSelected: toggleRepeat, focusChat: vi.fn(), focusBase: vi.fn() },
    });
    const input = new InputController(app, viewport);
    input.attach();
    const event = new KeyboardEvent('keydown', {
      key: 'z',
      bubbles: true,
      cancelable: true,
    });
    window.dispatchEvent(event);
    expect(toggleRepeat).toHaveBeenCalledTimes(1);
    input.detach();
  });

  it('prioritizes a selected builder over an overlapping factory card hotkey', () => {
    const viewport = document.getElementById('viewport')!;
    const game = passiveGame(9111, 96, 96);
    const center = game.getCell(commander(game));
    const factoryCell = findAnchor(game, 'factory', center, 30);
    expect(factoryCell).toBeGreaterThanOrEqual(0);
    const factory = spawn(game).createBuilding(0, 'factory', factoryCell, true);
    expect(factory).toBeGreaterThan(0);
    const builderCell = freeGroundCells(game, center, 2, 20)[0]!;
    const builder = spawn(game).createUnit(0, 'engineer', builderCell);
    expect(builder).toBeGreaterThan(0);
    const startPlacement = vi.fn();
    const issue = vi.fn();
    const app = {
      game,
      selection: new Set([factory, builder]),
      active: true,
      isPaused: false,
      mode: 'none',
      placementDefId: null,
      hud: null,
      startPlacement,
      issue,
      setDragRect: vi.fn(),
      setHovered: vi.fn(),
      cancelMode: vi.fn(),
    } as unknown as App;
    const input = new InputController(app, viewport);
    input.attach();
    const hotkey = vi.spyOn(
      input as unknown as { handleCardHotkey(key: string): void },
      'handleCardHotkey',
    );
    const event = new KeyboardEvent('keydown', {
      key: 'w',
      altKey: true,
      bubbles: true,
      cancelable: true,
    });
    expect(event.altKey).toBe(true);
    // happy-dom reports AltGraph for every Alt-modified event; simulate a
    // normal Alt chord from a real browser.
    Object.defineProperty(event, 'getModifierState', { value: () => false });
    expect((app as unknown as { active: boolean }).active).toBe(true);
    window.dispatchEvent(event);
    expect(hotkey).toHaveBeenCalledWith('w');
    expect(startPlacement).toHaveBeenCalledTimes(1);
    expect(startPlacement.mock.calls[0]![0]).toBe(
      Object.values(BUILDING_DEFS).find((def) => def.hotkey === 'W')?.id,
    );
    expect(issue).not.toHaveBeenCalled();
    input.detach();
  });

  it('pans with the middle button and zooms with the wheel', () => {
    const viewport = document.getElementById('viewport')!;
    viewport.getBoundingClientRect = () =>
      ({ left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800 }) as DOMRect;
    const { app } = fakeApp();
    const renderer = (app as unknown as {
      renderer: {
        cameraRig: { panScreen: ReturnType<typeof vi.fn>; zoomBy: ReturnType<typeof vi.fn> };
      };
    }).renderer;
    const input = new InputController(app, viewport);
    input.attach();
    vi.spyOn(document, 'elementFromPoint').mockReturnValue(viewport);

    viewport.dispatchEvent(pointerEvent('pointerdown', 400, 400, 1));
    window.dispatchEvent(pointerEvent('pointermove', 430, 415, 1));
    window.dispatchEvent(pointerEvent('pointerup', 430, 415, 1));
    expect(renderer.cameraRig.panScreen).toHaveBeenCalledWith(30, 15, 800);

    viewport.dispatchEvent(
      new WheelEvent('wheel', { deltaY: -120, bubbles: true, cancelable: true }),
    );
    expect(renderer.cameraRig.zoomBy).toHaveBeenCalledWith(-120);
    input.detach();
  });
});