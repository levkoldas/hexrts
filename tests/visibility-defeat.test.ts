import { describe, expect, it } from 'vitest';
import { Game } from '../src/sim/game';
import type { MatchConfig } from '../src/sim/types';
import {
  advanceUntil,
  command,
  freeGroundCells,
  kill,
  passiveGame,
  silenceUnitVision,
  spawn,
} from './helpers';

function coopGame(): Game {
  const config: MatchConfig = {
    seed: 24680,
    localPlayer: 0,
    width: 128,
    height: 128,
    players: [
      { name: 'A', team: 0, isBot: false },
      { name: 'B', team: 1, isBot: false },
      { name: 'C', team: 0, isBot: false },
      { name: 'D', team: 1, isBot: false },
    ],
  };
  return new Game(config);
}

describe('fog of war and teams', () => {
  it('shares vision with living teammates', () => {
    const game = coopGame();
    const ownStart = game.startCellForPlayer[0];
    const allyStart = game.startCellForPlayer[2];
    expect(game.players[0]!.visible[ownStart!]).toBe(1);
    expect(game.players[0]!.visible[allyStart!]).toBe(1);
    expect(game.players[2]!.visible[allyStart!]).toBe(1);
    expect(game.players[0]!.explored[allyStart!]).toBe(1);
  });

  it('moves and removes incremental unit vision with the unit', () => {
    const game = coopGame();
    const start = game.startCellForPlayer[0];
    const source = freeGroundCells(game, start!, 2, 6)[0];
    const scout = spawn(game).createUnit(0, 'scout', source!);
    expect(scout).toBeGreaterThan(0);
    const contributions = (game as unknown as {
      visionContributions: Map<number, { cell: number; radius: number }>;
    }).visionContributions;
    expect(contributions.get(scout)?.cell).toBe(source);

    const destination = freeGroundCells(game, start!, 9, 14).find((cell) => game.isCellFree(cell));
    expect(destination).toBeDefined();
    command(game, 0, { t: 'move', units: [scout], cell: destination! });
    advanceUntil(game, () => game.getCell(scout) === destination, 1200);
    expect(game.getCell(scout)).toBe(destination);
    expect(contributions.get(scout)?.cell).toBe(destination);

    kill(game, scout);
    game.step([]);
    expect(contributions.has(scout)).toBe(false);
  });

  it('publishes shared visible-enemy lists for team AI without friendly units', () => {
    const game = coopGame();
    const start = game.startCellForPlayer[0];
    const near = freeGroundCells(game, start!, 3, 8)[0];
    expect(near).toBeDefined();
    const enemy = spawn(game).createUnit(1, 'infantry', near!);
    expect(enemy).toBeGreaterThan(0);
    // The starting force can kill this observer before the AI vision snapshot
    // is published; survival is not what this test is measuring.
    game.getHealth(enemy)!.hp = 100000;
    for (let i = 0; i < 12; i++) game.step([]);
    const teamZero = game.visibleEnemyUnitsForTeam(0);
    expect(teamZero).toContain(enemy);
    const teamOneOwners = new Set(
      game.players.filter((player) => player.team === 1).map((player) => player.id),
    );
    for (const e of teamZero) expect(teamOneOwners.has(game.getOwner(e))).toBe(true);
    const teamZeroOwners = new Set(
      game.players.filter((player) => player.team === 0).map((player) => player.id),
    );
    expect(
      game.visibleEnemyUnitsForTeam(1).every((e) => teamZeroOwners.has(game.getOwner(e))),
    ).toBe(true);
  });

  it('reports radar blips without granting targeting line of sight', () => {
    const game = coopGame();
    const start = game.startCellForPlayer[0];
    const cells = freeGroundCells(game, start!, 10, 170);
    const sx = game.map.centerX(start!);
    const sz = game.map.centerZ(start!);
    const radarCell = cells.find((cell) => {
      const d = Math.hypot(game.map.centerX(cell) - sx, game.map.centerZ(cell) - sz);
      return d > 12 && d < 35 && game.checkPlacement('radar', cell, 0).ok;
    });
    const enemyCell = cells.find((cell) => {
      const d = Math.hypot(game.map.centerX(cell) - sx, game.map.centerZ(cell) - sz);
      return d > 20 && d < 70;
    });
    expect(radarCell).toBeDefined();
    expect(enemyCell).toBeDefined();
    const seam = spawn(game);
    const radar = seam.createBuilding(0, 'radar', radarCell!, true);
    const enemy = seam.createUnit(1, 'infantry', enemyCell!);
    expect(radar).toBeGreaterThan(0);
    expect(enemy).toBeGreaterThan(0);
    // Keep the radar's tiny local LOS as the only vision source; long-range
    // combat units would otherwise see this target directly.
    silenceUnitVision(game);
    for (let i = 0; i < 12; i++) game.step([]);
    expect(game.isVisibleTo(0, enemy)).toBe(false);
    const contacts = game.getRadarContacts(0);
    expect(contacts.some((contact) => contact.entity === enemy)).toBe(true);
    expect(contacts.some((contact) => contact.entity === enemy && !contact.building)).toBe(true);
  });

  it('stops long-range fire when the only spotter dies', () => {
    const game = passiveGame(91821, 128, 128);
    silenceUnitVision(game);
    const start = game.startCellForPlayer[0];
    const sx = game.map.centerX(start!);
    const sz = game.map.centerZ(start!);
    const cells = freeGroundCells(game, start!, 15, 80);
    const distance = (a: number, b: number): number =>
      Math.hypot(game.map.centerX(a) - game.map.centerX(b), game.map.centerZ(a) - game.map.centerZ(b));
    const enemyCell = cells.find((cell) => {
      const d = Math.hypot(game.map.centerX(cell) - sx, game.map.centerZ(cell) - sz);
      return d > 28 && d < 55;
    });
    expect(enemyCell).toBeDefined();
    const scoutCell = cells.find((cell) => {
      const d = distance(cell, enemyCell!);
      return d > 3 && d < 16;
    });
    const artilleryCell = cells.find((cell) => {
      const d = distance(cell, enemyCell!);
      return d > 38 && d < 55;
    });
    expect(scoutCell).toBeDefined();
    expect(artilleryCell).toBeDefined();
    const seam = spawn(game);
    const enemy = seam.createUnit(1, 'infantry', enemyCell!);
    const scout = seam.createUnit(0, 'scout', scoutCell!);
    const artillery = seam.createUnit(0, 'artillery', artilleryCell!);
    expect(enemy).toBeGreaterThan(0);
    expect(scout).toBeGreaterThan(0);
    expect(artillery).toBeGreaterThan(0);
    game.getHealth(enemy)!.hp = 100000;
    game.getHealth(scout)!.hp = 100000;

    let fired = false;
    for (let i = 0; i < 600 && !fired; i++) {
      game.step([]);
      fired = game.getHealth(enemy)!.hp < 100000;
    }
    expect(fired).toBe(true);

    kill(game, scout);
    game.step([]);
    for (let i = 0; i < 45; i++) game.step([]);
    const settledHp = game.getHealth(enemy)!.hp;
    for (let i = 0; i < 120; i++) game.step([]);
    expect(game.getHealth(enemy)!.hp).toBe(settledHp);
  });

  it('eliminates a player only after every asset is destroyed', () => {
    const game = coopGame();
    const erasePlayer = (player: number): void => {
      for (const e of [...game.units, ...game.buildings]) {
        if (game.getOwner(e) !== player) continue;
        kill(game, e);
      }
    };
    erasePlayer(1);
    game.step([]);
    expect(game.players[1]!.defeated).toBe(true);
    expect(game.gameOver).toBe(false);
    erasePlayer(3);
    game.step([]);
    expect(game.players[3]!.defeated).toBe(true);
    expect(game.gameOver).toBe(true);
    expect(game.winnerTeam).toBe(0);
  });
});
