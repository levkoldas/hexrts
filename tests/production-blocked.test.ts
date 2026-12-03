import { describe, expect, it } from 'vitest';
import type { BuildingComp } from '../src/sim/components';
import { command, findAnchor, passiveGame, spawn } from './helpers';

describe('blocked production exits', () => {
  it('does not charge or lose a completed unit while the exit is blocked', () => {
    const game = passiveGame(9917, 128, 128);
    const anchor = findAnchor(game, 'factory', game.startCellForPlayer[0]!, 40);
    expect(anchor).toBeGreaterThanOrEqual(0);
    const factory = spawn(game).createBuilding(0, 'factory', anchor, true);
    expect(factory).toBeGreaterThan(0);
    game.players[0]!.mass = 5000;
    game.players[0]!.energy = 5000;

    command(game, 0, { t: 'produce', buildings: [factory], defId: 'infantry' });
    const building = game.getBuilding(factory)!;
    const item = building.queue[0];
    expect(item).toBeDefined();
    if (!item) return;
    item.progress = 1;
    game.players[0]!.mass = 777;
    game.players[0]!.energy = 888;
    const seam = game as unknown as {
      findSpawnCell: (b: BuildingComp) => number;
    };
    const original = seam.findSpawnCell.bind(game);
    seam.findSpawnCell = () => -1;

    game.step([]);
    expect(game.players[0]!.massSpentTick).toBe(0);
    expect(game.players[0]!.energySpentTick).toBe(0);
    expect(game.players[0]!.mass).toBeGreaterThanOrEqual(777);
    expect(building.queue[0]).toBe(item);
    expect(item.progress).toBe(1);

    seam.findSpawnCell = original;
    game.step([]);
    expect(building.queue).toHaveLength(0);
    expect(game.players[0]!.stats.unitsBuilt).toBeGreaterThan(0);
  });

  it('bounds a factory queue against repeated network production commands', () => {
    const game = passiveGame(9918, 128, 128);
    const anchor = findAnchor(game, 'factory', game.startCellForPlayer[0]!, 40);
    expect(anchor).toBeGreaterThanOrEqual(0);
    const factory = spawn(game).createBuilding(0, 'factory', anchor, true);
    game.players[0]!.mass = 30000;
    game.players[0]!.energy = 30000;
    game.step(
      Array.from({ length: 30 }, () => ({
        player: 0,
        cmd: { t: 'produce' as const, buildings: [factory], defId: 'infantry', count: 10 },
      })),
    );
    const queue = game.getBuilding(factory)!.queue;
    // The last command is partially accepted, filling the facility cap instead
    // of being dropped whole.
    expect(queue).toHaveLength(256);
  });

  it('bounds repeat-cycle history while a factory queue stays active', () => {
    const game = passiveGame(9919, 128, 128);
    const anchor = findAnchor(game, 'factory', game.startCellForPlayer[0]!, 40);
    expect(anchor).toBeGreaterThanOrEqual(0);
    const factory = spawn(game).createBuilding(0, 'factory', anchor, true);
    game.players[0]!.mass = 30000;
    game.players[0]!.energy = 30000;
    command(game, 0, { t: 'setRepeat', buildings: [factory], enabled: true });
    command(game, 0, { t: 'produce', buildings: [factory], defId: 'infantry' });

    for (let i = 0; i < 70; i++) {
      const building = game.getBuilding(factory)!;
      if (building.queue.length === 0) {
        command(game, 0, { t: 'produce', buildings: [factory], defId: 'infantry' });
      } else {
        building.queue[0]!.progress = 1;
      }
      command(game, 0, { t: 'produce', buildings: [factory], defId: 'infantry' });
      game.players[0]!.mass = 30000;
      game.players[0]!.energy = 30000;
      game.step([]);
    }
    expect(game.getBuilding(factory)!.repeatCycle.length).toBeGreaterThan(0);
    expect(game.getBuilding(factory)!.repeatCycle.length).toBeLessThanOrEqual(64);
  });
});