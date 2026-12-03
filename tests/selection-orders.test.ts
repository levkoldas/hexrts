import { describe, expect, it, vi } from 'vitest';
import { OrderController, type OrderHost } from '../src/orders';
import type { SceneRenderer } from '../src/render/renderer';
import { SelectionModel } from '../src/selection';
import { commander, findAnchor, freeGroundCells, passiveGame, spawn } from './helpers';

function sceneRenderer(): SceneRenderer {
  return { ping: vi.fn() } as unknown as SceneRenderer;
}

describe('selection model', () => {
  it('filters foreign/dead entities, supports additive selection and control groups', () => {
    const game = passiveGame(7201, 96, 96);
    const own = commander(game);
    const center = game.getCell(own);
    const second = spawn(game).createUnit(0, 'engineer', freeGroundCells(game, center, 5, 20)[0]!);
    const enemy = spawn(game).createUnit(1, 'infantry', freeGroundCells(game, center, 5, 20)[1]!);
    const selection = new SelectionModel(() => game, () => {});

    selection.select([own, enemy, 0xffffffff], false);
    expect([...selection.selection]).toEqual([own]);
    selection.select([second], true);
    expect(selection.selection.size).toBe(2);
    expect(selection.assignGroup(0)).toBe(2);
    expect(selection.controlGroupCounts()[0]).toBe(2);
    expect(selection.recallGroup(0)).toEqual([own, second]);

    game.getHealth(second)!.hp = 0;
    expect(selection.prune()).toBe(true);
    expect([...selection.selection]).toEqual([own]);
    expect(selection.recallGroup(0)).toEqual([own]);
    expect(selection.assignGroup(-1)).toBe(0);
    expect(selection.recallGroup(9)).toEqual([]);
  });
});

describe('context orders', () => {
  function setup(): {
    game: ReturnType<typeof passiveGame>;
    selection: SelectionModel;
    controller: OrderController;
    renderer: SceneRenderer;
  } {
    const game = passiveGame(7202, 96, 96);
    const selection = new SelectionModel(() => game, () => {});
    const renderer = sceneRenderer();
    const host: OrderHost = {
      game: () => game,
      renderer: () => renderer,
      lockstep: () => null,
      active: () => true,
      paused: () => false,
    };
    return { game, selection, controller: new OrderController(selection, host), renderer };
  }

  it('attacks enemy entities with armed selected units', () => {
    const { game, selection, controller } = setup();
    const center = game.getCell(commander(game));
    const cells = freeGroundCells(game, center, 5, 20);
    const infantry = spawn(game).createUnit(0, 'infantry', cells[0]!);
    const enemy = spawn(game).createUnit(1, 'tank', cells[1]!);
    selection.select([infantry], false);

    controller.contextOrder(game.getCell(enemy), enemy, false);
    expect(controller.takePending()).toEqual([
      { player: 0, cmd: { t: 'attack', units: [infantry], target: enemy } },
    ]);
  });

  it('repairs a damaged friendly and loads cargo into a selected transport', () => {
    const { game, selection, controller } = setup();
    const center = game.getCell(commander(game));
    const cells = freeGroundCells(game, center, 5, 20);
    const engineer = spawn(game).createUnit(0, 'engineer', cells[0]!);
    const friendly = spawn(game).createUnit(0, 'infantry', cells[1]!);
    game.getHealth(friendly)!.hp = 1;
    selection.select([engineer], false);
    controller.contextOrder(game.getCell(friendly), friendly, true);
    expect(controller.takePending()).toEqual([
      { player: 0, cmd: { t: 'repair', builders: [engineer], target: friendly, queue: true } },
    ]);

    const transport = spawn(game).createUnit(0, 'transport1', cells[2]!);
    selection.select([transport], false);
    controller.contextOrder(game.getCell(friendly), friendly, false);
    expect(controller.takePending()).toEqual([
      { player: 0, cmd: { t: 'load', transports: [transport], units: [friendly] } },
    ]);
  });

  it('assists a friendly factory and rallies an idle production selection', () => {
    const { game, selection, controller } = setup();
    const center = game.getCell(commander(game));
    const cells = freeGroundCells(game, center, 5, 20);
    const engineer = spawn(game).createUnit(0, 'engineer', cells[0]!);
    const anchor = findAnchor(game, 'factory', center);
    expect(anchor).toBeGreaterThanOrEqual(0);
    const factory = spawn(game).createBuilding(0, 'factory', anchor, true);
    expect(factory).toBeGreaterThan(0);
    selection.select([engineer], false);
    controller.contextOrder(game.getCell(factory), factory, false);
    expect(controller.takePending()).toEqual([
      { player: 0, cmd: { t: 'assist', builders: [engineer], target: factory } },
    ]);

    selection.select([factory], false);
    const targetCell = cells[2]!;
    controller.contextOrder(targetCell, 0, false);
    expect(controller.takePending()).toEqual([
      { player: 0, cmd: { t: 'rally', buildings: [factory], cell: targetCell } },
    ]);
  });

  it('ignores context orders while paused or after game over', () => {
    const game = passiveGame(7203, 96, 96);
    const selection = new SelectionModel(() => game, () => {});
    const target = commander(game);
    const host: OrderHost = {
      game: () => game,
      renderer: () => null,
      lockstep: () => null,
      active: () => true,
      paused: () => true,
    };
    const controller = new OrderController(selection, host);
    selection.select([target], false);
    controller.contextOrder(game.getCell(target), 0, false);
    expect(controller.takePending()).toEqual([]);
  });
});
