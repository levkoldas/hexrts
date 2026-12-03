import { describe, expect, it, vi } from 'vitest';
import { App } from '../src/app';
import type { Game } from '../src/sim/game';

describe('app match lifecycle', () => {
  it('stops the loop and releases partial presentation on start failure', () => {
    vi.stubGlobal('document', {
      body: { classList: { add: vi.fn(), remove: vi.fn() } },
    });
    const app = Object.create(App.prototype) as App;
    const seam = app as unknown as {
      abortMatchStart(): void;
      active: boolean;
      game: Game | null;
      frameLoop: { stop: () => void };
      input: { detach: () => void; resetPlacementHover: () => void } | null;
      hud: {
        hide: () => void;
        refresh?: () => void;
        setPlacementInfo: () => void;
      } | null;
      overlay: { canvas: { style: { display: string } } } | null;
      modalRoot: { classList: { remove: (name: string) => void }; innerHTML: string };
      orders: { reset: () => void };
      selectionModel: { reset: () => void };
      renderer: {
        releaseGame: () => void;
        hideBuildGhost: () => void;
        setHoverCell: (cell: number) => void;
      } | null;
      setHovered: (entity: number) => void;
      setDragRect: (rect: null) => void;
    };
    seam.active = true;
    seam.game = { gameOver: false } as Game;
    const stop = vi.fn();
    const detach = vi.fn();
    const hide = vi.fn();
    const resetOrders = vi.fn();
    const resetSelection = vi.fn();
    const releaseGame = vi.fn();
    const removeClass = vi.fn();
    const hideBuildGhost = vi.fn();
    const setHoverCell = vi.fn();
    seam.frameLoop = { stop };
    seam.input = { detach, resetPlacementHover: vi.fn() };
    seam.hud = { hide, refresh: vi.fn(), setPlacementInfo: vi.fn() };
    seam.overlay = null;
    seam.modalRoot = { classList: { remove: removeClass }, innerHTML: 'MODAL' };
    seam.orders = { reset: resetOrders };
    seam.selectionModel = { reset: resetSelection };
    seam.renderer = { releaseGame, hideBuildGhost, setHoverCell };
    seam.setHovered = vi.fn();
    seam.setDragRect = vi.fn();

    seam.abortMatchStart();

    expect(seam.active).toBe(false);
    expect(stop).toHaveBeenCalledTimes(1);
    expect(detach).toHaveBeenCalledTimes(1);
    expect(hide).toHaveBeenCalledTimes(1);
    expect(resetOrders).toHaveBeenCalledTimes(1);
    expect(resetSelection).toHaveBeenCalledTimes(1);
    expect(releaseGame).toHaveBeenCalledTimes(1);
    expect(removeClass).toHaveBeenCalledWith('open');
    expect(seam.modalRoot.innerHTML).toBe('');
    expect(seam.game).toBeNull();
    vi.unstubAllGlobals();
  });
});
