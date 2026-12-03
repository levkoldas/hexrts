import { describe, expect, it } from 'vitest';
import { BotBrain, buildingValue } from '../src/sim/ai';
import { BUILDING_DEFS } from '../src/sim/defs';
import { Game } from '../src/sim/game';
import { DomainId } from '../src/sim/map';
import {
  advanceUntil,
  command,
  commander,
  findAnchor,
  freeGroundCells,
  passiveGame,
  spawn,
} from './helpers';

describe('bot player', () => {
  it('produces mobile artillery despite static artillery buildings', () => {
    const game = passiveGame(8181, 128, 128);
    game.tick = 231 * 30;
    const p = game.players[0]!;
    p.mass = 10000;
    p.energy = 10000;
    const start = game.startCellForPlayer[0];
    const factoryCell = findAnchor(game, 'factory2', start!, 40);
    expect(factoryCell).toBeGreaterThanOrEqual(0);
    expect(spawn(game).createBuilding(0, 'factory2', factoryCell, true)).toBeGreaterThan(0);
    const free = freeGroundCells(game, start!, 2, 30);
    for (let i = 0; i < 2; i++) {
      expect(spawn(game).createUnit(0, 'engineer2', free[i]!)).toBeGreaterThan(0);
    }
    const art1 = findAnchor(game, 'artillery', start!, 50);
    expect(art1).toBeGreaterThanOrEqual(0);
    expect(spawn(game).createBuilding(0, 'artillery', art1, true)).toBeGreaterThan(0);
    const art2 = findAnchor(game, 'artillery', start!, 50);
    expect(art2).toBeGreaterThanOrEqual(0);
    expect(spawn(game).createBuilding(0, 'artillery', art2, true)).toBeGreaterThan(0);

    const commands = new BotBrain(0, 'normal', 1).think(game);
    expect(
      commands.some((cmd) => cmd.t === 'produce' && cmd.defId === 'artillery'),
    ).toBe(true);
  });

  it('bootstraps the first naval yard from a shore land constructor', () => {
    const game = passiveGame(8181, 128, 128);
    game.tick = 7000;
    const p = game.players[0]!;
    p.mass = 50_000;
    p.energy = 50_000;
    const center = game.getCell(commander(game));
    const infrastructure = [
      'factory',
      'power',
      'power',
      'power',
      'power',
      'mex',
      'mex',
      'mex',
      'mex',
      'radar',
      'radar2',
      'airpad',
      'converter',
      'storage',
      'aa',
    ] as const;
    for (const defId of infrastructure) {
      const cell = findAnchor(game, defId, center, 60);
      expect(cell, defId).toBeGreaterThanOrEqual(0);
      expect(spawn(game).createBuilding(0, defId, cell, true)).toBeGreaterThan(0);
    }

    const commands = new BotBrain(0, 'normal', 1).think(game);
    const yard = commands.find(
      (cmd): cmd is Extract<(typeof commands)[number], { t: 'build' }> =>
        cmd.t === 'build' && cmd.defId === 'navalyard',
    );
    expect(yard).toBeDefined();
    expect(game.getUnit(yard!.builders[0]!)?.def.domain).toBe('ground');
    expect(game.map.isWater(yard!.cell)).toBe(true);
  });

  it('batches attacks so armies beyond the 256-unit command cap all receive orders', () => {
    const game = passiveGame(8191, 128, 128);
    game.tick = 120;
    const center = game.getCell(commander(game));
    const cells = freeGroundCells(game, center, 3, 60);
    const army: number[] = [];
    for (const cell of cells) {
      if (army.length >= 300) break;
      const entity = spawn(game).createUnit(0, 'infantry', cell);
      if (entity) army.push(entity);
    }
    expect(army).toHaveLength(300);
    const wallCell = findAnchor(game, 'wall', center, 24);
    expect(wallCell).toBeGreaterThanOrEqual(0);
    const wall = spawn(game).createBuilding(1, 'wall', wallCell, true);
    expect(wall).toBeGreaterThan(0);
    const player = game.players[0]!;
    player.visible.fill(0);
    player.visible[wallCell] = 1;
    (game as unknown as {
      rebuildEnemyLists(team: number, visible: Uint8Array): void;
    }).rebuildEnemyLists(player.team, player.visible);

    const commands = new BotBrain(0, 'normal', 1).think(game);
    const moves = commands.filter(
      (cmd): cmd is Extract<(typeof commands)[number], { t: 'move' }> =>
        cmd.t === 'move' && cmd.attackMove === true,
    );
    expect(moves.length).toBeGreaterThanOrEqual(2);
    const ordered = new Set(moves.flatMap((cmd) => cmd.units));
    expect(army.every((entity) => ordered.has(entity))).toBe(true);
    expect(ordered.size).toBeGreaterThan(256);
    expect(moves.every((cmd) => cmd.units.length <= 256)).toBe(true);
  });

  it('keeps remembered unit composition when only an enemy structure is visible', () => {
    const game = passiveGame(8192, 128, 128);
    game.tick = 120;
    const center = game.getCell(commander(game));
    const cells = freeGroundCells(game, center, 5, 20);
    const enemyAir = spawn(game).createUnit(1, 'strafer', cells[0]!);
    const enemyGround = spawn(game).createUnit(1, 'infantry', cells[1]!);
    expect(enemyAir).toBeGreaterThan(0);
    expect(enemyGround).toBeGreaterThan(0);
    const bot = new BotBrain(0, 'normal', 1);
    const player = game.players[0]!;
    player.visible.fill(0);
    player.visible[game.getCell(enemyAir)] = 1;
    player.visible[game.getCell(enemyGround)] = 1;
    (game as unknown as {
      rebuildEnemyLists(team: number, visible: Uint8Array): void;
    }).rebuildEnemyLists(player.team, player.visible);
    bot.think(game);
    const seams = bot as unknown as { enemyAir: number; enemyGround: number };
    expect(seams.enemyAir).toBeGreaterThan(0);
    expect(seams.enemyGround).toBeGreaterThan(0);

    const wallCell = findAnchor(game, 'wall', center, 24);
    const wall = spawn(game).createBuilding(1, 'wall', wallCell, true);
    expect(wall).toBeGreaterThan(0);
    player.visible.fill(0);
    player.visible[wallCell] = 1;
    (game as unknown as {
      rebuildEnemyLists(team: number, visible: Uint8Array): void;
    }).rebuildEnemyLists(player.team, player.visible);
    bot.think(game);
    expect(seams.enemyAir).toBeGreaterThan(0);
    expect(seams.enemyGround).toBeGreaterThan(0);
  });

  it('ranks advanced economy and intel structures above their T1 versions', () => {
    for (const [tier1, tier2] of [
      ['power', 'power2'],
      ['mex', 'mex2'],
      ['radar', 'radar2'],
      ['storage', 'storage2'],
      ['factory', 'factory2'],
    ] as const) {
      expect(buildingValue(BUILDING_DEFS[tier2]!)).toBeGreaterThan(
        buildingValue(BUILDING_DEFS[tier1]!),
      );
    }
    expect(buildingValue(BUILDING_DEFS['gantry']!)).toBeGreaterThan(
      buildingValue(BUILDING_DEFS['factory2']!),
    );
  });

  it('counts tidal generators as active power', () => {
    const game = passiveGame(8193, 128, 128);
    game.tick = 400;
    let waterCell = -1;
    for (let cell = 0; cell < game.map.cellCount; cell++) {
      if (game.map.isWater(cell) && game.isCellFree(cell, 'water')) {
        waterCell = cell;
        break;
      }
    }
    expect(waterCell).toBeGreaterThanOrEqual(0);
    const tidal = spawn(game).createBuilding(0, 'tidal', waterCell, true);
    expect(tidal).toBeGreaterThan(0);
    const bot = new BotBrain(0, 'normal', 1);
    bot.think(game);
    const view = (bot as unknown as { makeView(game: Game): { activePower: number } }).makeView(game);
    expect(view.activePower).toBeGreaterThan(0);
  });

  it('sweeps reachable sectors when no enemy structure is known', () => {
    const game = passiveGame(8184, 128, 128);
    game.tick = 200 * 30;
    const bot = new BotBrain(0, 'normal', 1);
    bot.think(game);
    const seams = bot as unknown as {
      chooseAttackTarget(game: Game): number;
      chooseScoutTarget(game: Game, player: unknown, domain: number): number;
    };
    const attacks = [
      seams.chooseAttackTarget(game),
      seams.chooseAttackTarget(game),
      seams.chooseAttackTarget(game),
    ];
    expect(new Set(attacks).size).toBe(3);
    for (const cell of attacks) {
      expect(cell).toBeGreaterThanOrEqual(0);
      expect(game.map.isGroundPassable(cell)).toBe(true);
    }

    game.players[0]!.explored.fill(1);
    const scouts = [
      seams.chooseScoutTarget(game, game.players[0], DomainId.Ground),
      seams.chooseScoutTarget(game, game.players[0], DomainId.Ground),
      seams.chooseScoutTarget(game, game.players[0], DomainId.Ground),
    ];
    expect(new Set(scouts).size).toBe(3);
    for (const cell of scouts) {
      expect(cell).toBeGreaterThanOrEqual(0);
      expect(game.map.isGroundPassable(cell)).toBe(true);
    }
    const airTargets = Array.from({ length: 80 }, () =>
      seams.chooseScoutTarget(game, game.players[0], DomainId.Air),
    );
    expect(
      airTargets.some(
        (cell) => cell >= 0 && game.map.isWater(cell),
      ),
    ).toBe(true);
  });

  it('orders qualifying fleets in every water component', () => {
    const game = new Game({
      seed: 7171,
      localPlayer: 0,
      checksums: false,
      width: 192,
      height: 192,
      players: [
        { name: 'A', team: 0, isBot: false },
        { name: 'B', team: 1, isBot: false },
      ],
    });
    const map = game.map;
    const spawn = game as unknown as {
      createUnit(player: number, defId: string, cell: number): number;
      createBuilding(
        player: number,
        defId: string,
        cell: number,
        complete: boolean,
        ignoreUnits: boolean,
      ): number;
    };
    const counts = new Map<number, number>();
    for (let cell = 0; cell < map.cellCount; cell++) {
      if (!map.isWater(cell)) continue;
      const component = map.componentOf(DomainId.Water, cell);
      counts.set(component, (counts.get(component) ?? 0) + 1);
    }
    const components = [...counts.entries()].sort((a, b) => b[1] - a[1]);
    const compA = components[0]![0];
    const compB = components[1]![0];
    const freeWater = (component: number): number[] => {
      const out: number[] = [];
      for (let cell = 0; cell < map.cellCount; cell++) {
        if (
          map.componentOf(DomainId.Water, cell) === component &&
          map.waterBlocked[cell] === 0 &&
          game.isCellFree(cell, 'water')
        ) {
          out.push(cell);
        }
      }
      return out;
    };
    const cellsB = freeWater(compB);
    game.tick = 6000;
    const bot = new BotBrain(0, 'normal', 5);
    bot.think(game);
    const intel = (bot as unknown as {
      intel: { nearestWaterCell(cell: number, component: number): number };
    }).intel;
    const enemyStart = game.startCellForPlayer[1]!;
    const stagingA = intel.nearestWaterCell(enemyStart, compA);
    expect(map.componentOf(DomainId.Water, stagingA)).toBe(compA);
    const neighbors: number[] = [];
    map.neighborsOf(stagingA, neighbors);
    const aCells = [
      stagingA,
      ...neighbors.filter(
        (cell) =>
          map.componentOf(DomainId.Water, cell) === compA &&
          game.isCellFree(cell, 'water'),
      ),
    ];
    const shipsA = aCells.slice(0, 3).map((cell) => spawn.createUnit(0, 'gunboat', cell));
    const bAnchor = cellsB.find(
      (cell) =>
        map.shoreAccess[cell] === 1 &&
        game.checkPlacement('navalyard', cell, 1, true).ok,
    )!;
    expect(bAnchor).toBeGreaterThanOrEqual(0);
    const bShipCells = cellsB
      .filter((cell) => {
        const dq = map.cellQ[cell]! - map.cellQ[bAnchor]!;
        const dr = map.cellRow[cell]! - map.cellRow[bAnchor]!;
        return (Math.abs(dq) + Math.abs(dr) + Math.abs(-dq - dr)) >> 1 > 30;
      })
      .slice(0, 2);
    const shipsB = bShipCells.map((cell) => spawn.createUnit(0, 'gunboat', cell));
    expect(shipsB.every((entity) => entity > 0)).toBe(true);
    spawn.createUnit(0, 'transport1', bAnchor);
    const enemy = spawn.createBuilding(1, 'navalyard', bAnchor, true, true);
    expect(enemy).toBeGreaterThan(0);
    for (let i = 0; i < 20; i++) game.step([]);

    const seams = bot as unknown as {
      nextNavalAttackTick: number;
      nextThinkTick: number;
    };
    seams.nextNavalAttackTick = 0;
    seams.nextThinkTick = 0;
    const commands = bot.think(game);
    const naval = commands.filter(
      (command) =>
        command.t === 'move' &&
        command.attackMove === true &&
        map.isWater(command.cell),
    );
    expect(
      naval.some(
        (command) =>
          command.t === 'move' &&
          command.cell === bAnchor &&
          command.units.some((entity) => shipsB.includes(entity)),
      ),
    ).toBe(true);
    for (const [ships, component] of [
      [shipsA, compA],
      [shipsB, compB],
    ] as const) {
      expect(ships.length).toBeGreaterThan(0);
      expect(
        naval.some(
          (command) =>
            command.t === 'move' &&
            ships.every((entity) => command.units.includes(entity)) &&
            map.componentOf(DomainId.Water, command.cell) === component,
        ),
      ).toBe(true);
    }
  });

  it('does not stall terminal search after every sector is explored', () => {
    const game = new Game({
      seed: 2106,
      localPlayer: 0,
      checksums: false,
      players: [
        { name: 'A', team: 0, isBot: true, difficulty: 'normal' },
        { name: 'B', team: 1, isBot: true, difficulty: 'normal' },
        { name: 'C', team: 0, isBot: true, difficulty: 'normal' },
        { name: 'D', team: 1, isBot: true, difficulty: 'normal' },
      ],
    });
    for (let tick = 0; tick < 120_000 && !game.gameOver; tick++) game.step([]);
    expect(game.gameOver).toBe(true);
  }, 120_000);

  it('does not let stranded sites block new construction', () => {
    const game = passiveGame(8183, 128, 128);
    game.tick = 400 * 30;
    const p = game.players[0]!;
    p.mass = 20000;
    p.energy = 20000;
    let placed = 0;
    for (let cell = 0; cell < game.map.cellCount && placed < 3; cell++) {
      if (!game.checkPlacement('navalyard2', cell, 0).ok) continue;
      if (spawn(game).createBuilding(0, 'navalyard2', cell, false) > 0) placed++;
    }
    expect(placed).toBe(3);
    const bot = new BotBrain(0, 'normal', 1);
    const commands = bot.think(game);
    expect(
      (bot as unknown as { view: { incomplete: unknown[] } }).view.incomplete,
    ).toHaveLength(0);
    expect(commands.some((cmd) => cmd.t === 'build')).toBe(true);
    const existing = new Set<number>();
    for (const entity of game.buildingsOf(0)) {
      const building = game.getBuilding(entity);
      if (building && !building.started) {
        for (const cell of building.cells) existing.add(cell);
      }
    }
    const emitted = new Set<number>();
    for (const command of commands) {
      if (command.t !== 'build') continue;
      const placement = game.checkPlacement(command.defId, command.cell, 0);
      expect(placement.ok).toBe(true);
      for (const cell of placement.cells) {
        expect(existing.has(cell), `overlaps unstarted plan at ${cell}`).toBe(false);
        expect(emitted.has(cell), `overlaps another emitted plan at ${cell}`).toBe(false);
        emitted.add(cell);
      }
    }
  });

  it('picks a free scout after its tracked scout is loaded', () => {
    const game = passiveGame(8182, 128, 128);
    const cells = freeGroundCells(game, game.getCell(commander(game)), 4, 24);
    const loadedScout = spawn(game).createUnit(0, 'scout', cells[0]!);
    const freeScout = spawn(game).createUnit(0, 'scout', cells[1]!);
    const transport = spawn(game).createUnit(0, 'transport1', cells[2]!);
    expect(loadedScout).toBeGreaterThan(0);
    expect(freeScout).toBeGreaterThan(0);
    expect(transport).toBeGreaterThan(0);
    command(game, 0, { t: 'load', transports: [transport], units: [loadedScout] });
    expect(
      advanceUntil(game, () => (game.getUnit(transport)?.cargo.length ?? 0) === 1, 4000),
    ).toBe(true);

    const bot = new BotBrain(0, 'normal', 1);
    (bot as unknown as { scoutEntity: number }).scoutEntity = loadedScout;
    game.tick = 1;
    bot.think(game);
    expect((bot as unknown as { scoutEntity: number }).scoutEntity).toBe(freeScout);
  });

  it('sends only ships in the threatened water component', () => {
    const game = new Game({
      seed: 7171,
      localPlayer: 0,
      width: 128,
      height: 128,
      players: [
        { name: 'A', team: 0, isBot: false },
        { name: 'B', team: 1, isBot: false },
      ],
    });
    const home = game.startCellForPlayer[0];
    const hc = game.map.colOf(home!);
    const hr = game.map.rowOf(home!);
    let threat = -1;
    let enemyCell = -1;
    for (let r = Math.max(0, hr - 30); r <= Math.min(game.map.height - 1, hr + 30) && threat < 0; r++) {
      for (let c = Math.max(0, hc - 30); c <= Math.min(game.map.width - 1, hc + 30); c++) {
        const cell = game.map.index(c, r);
        if (!game.map.isWaterPassableStatic(cell) || !game.isCellFree(cell, 'water')) continue;
        const dq = game.map.cellQ[cell]! - game.map.cellQ[home!]!;
        const dr = game.map.cellRow[cell]! - game.map.cellRow[home!]!;
        if (((Math.abs(dq) + Math.abs(dr) + Math.abs(-dq - dr)) >> 1) > 30) continue;
        const component = game.map.componentOf(DomainId.Water, cell);
        if (component < 0) continue;
        const neighbors: number[] = [];
        game.map.neighborsOf(cell, neighbors);
        for (const next of neighbors) {
          if (!game.map.isWaterPassableStatic(next) || !game.isCellFree(next, 'water')) continue;
          if (game.map.componentOf(DomainId.Water, next) !== component) continue;
          threat = cell;
          enemyCell = next;
          break;
        }
        if (threat >= 0) break;
      }
    }
    expect(threat).toBeGreaterThanOrEqual(0);
    const ship = spawn(game).createUnit(0, 'destroyer', threat);
    const enemy = spawn(game).createUnit(1, 'destroyer', enemyCell);
    let other = -1;
    for (let cell = 0; cell < game.map.cellCount; cell++) {
      if (!game.map.isWaterPassableStatic(cell) || !game.isCellFree(cell, 'water')) continue;
      if (game.map.componentOf(DomainId.Water, cell) === game.map.componentOf(DomainId.Water, threat)) continue;
      other = cell;
      break;
    }
    expect(other).toBeGreaterThanOrEqual(0);
    const farShip = spawn(game).createUnit(0, 'destroyer', other);
    expect(ship).toBeGreaterThan(0);
    expect(enemy).toBeGreaterThan(0);
    expect(farShip).toBeGreaterThan(0);
    game.step([]);
    expect(game.isVisibleTo(0, enemy)).toBe(true);

    const commands = new BotBrain(0, 'normal', 1).think(game);
    const move = commands.find((cmd) => cmd.t === 'move' && cmd.units.includes(ship));
    expect(move).toBeDefined();
    if (move?.t === 'move') expect(move.units).not.toContain(farShip);
  });

  it('places a naval yard on water near a water center', () => {
    const game = passiveGame(31337, 128, 128);
    game.tick = 300 * 30;
    const p = game.players[0]!;
    p.mass = 10000;
    p.energy = 10000;
    // Keep the converter task out of the way so the water task is planned.
    p.incomeMass = 25;
    p.incomeEnergy = 200;
    const start = game.startCellForPlayer[0];
    const seam = spawn(game);
    // Satisfy the higher-scored land tasks so the naval yard reaches the front.
    for (const defId of ['factory', 'airpad']) {
      const cell = findAnchor(game, defId, start!, 60);
      expect(cell).toBeGreaterThanOrEqual(0);
      expect(seam.createBuilding(0, defId, cell, true)).toBeGreaterThan(0);
    }
    for (let i = 0; i < 5; i++) {
      const power = findAnchor(game, 'power', start!, 60);
      expect(power).toBeGreaterThanOrEqual(0);
      expect(seam.createBuilding(0, 'power', power, true)).toBeGreaterThan(0);
      const mex = findAnchor(game, 'mex', start!, 70);
      expect(mex).toBeGreaterThanOrEqual(0);
      expect(seam.createBuilding(0, 'mex', mex, true)).toBeGreaterThan(0);
    }
    for (let i = 0; i < 3; i++) {
      const mex2 = findAnchor(game, 'mex2', start!, 70);
      expect(mex2).toBeGreaterThanOrEqual(0);
      expect(seam.createBuilding(0, 'mex2', mex2, true)).toBeGreaterThan(0);
    }
    const water = game.map.findFreeCellNear(start!, 80, () => false, 'water');
    const land = freeGroundCells(game, start!, 3, 20)[0];
    expect(water).toBeGreaterThanOrEqual(0);
    expect(land).toBeDefined();
    expect(seam.createUnit(0, 'navalEngineer', water)).toBeGreaterThan(0);
    expect(seam.createUnit(0, 'engineer', land!)).toBeGreaterThan(0);

    const commands = new BotBrain(0, 'normal', 1).think(game);
    const yard = commands.find(
      (cmd) => cmd.t === 'build' && cmd.defId === 'navalyard',
    );
    expect(yard).toBeDefined();
    if (yard?.t === 'build') {
      expect(game.map.isWater(yard.cell)).toBe(true);
      expect(game.checkPlacement('navalyard', yard.cell).ok).toBe(true);
    }
  });

  it('bootstraps an economy and army from normal resources', () => {
    const game = new Game({
      seed: 777,
      localPlayer: 0,
      width: 128,
      height: 128,
      players: [
        { name: 'A', team: 0, isBot: true, difficulty: 'normal' },
        { name: 'B', team: 1, isBot: true, difficulty: 'normal' },
      ],
    });

    for (let i = 0; i < 1800; i++) game.step([]);

    expect(game.gameOver).toBe(false);
    for (const player of game.players) {
      const units = game.unitsOf(player.id);
      const buildings = game.buildingsOf(player.id);
      expect(units.length).toBeGreaterThan(1);
      expect(buildings.length).toBeGreaterThanOrEqual(3);
      expect(
        buildings.some(
          (e) => game.getBuilding(e)?.defId === 'factory' && game.getBuilding(e)?.active,
        ),
      ).toBe(true);
      expect(units.some((e) => game.getUnit(e)?.canBuild)).toBe(true);
      expect(units.some((e) => !game.getUnit(e)?.canBuild && game.getUnit(e)!.def.weapons.length > 0)).toBe(
        true,
      );
      const startedBuildings = buildings.filter((e) => game.getBuilding(e)?.started).length;
      expect(player.assets).toBe(units.length + startedBuildings);
      expect(player.mass).toBeGreaterThanOrEqual(0);
      expect(player.mass).toBeLessThanOrEqual(player.massCap);
      expect(player.energy).toBeGreaterThanOrEqual(0);
      expect(player.energy).toBeLessThanOrEqual(player.energyCap);
    }
  });

  it('dispatches an idle warship to a reachable water objective', () => {
    const game = new Game({
      seed: 31337,
      localPlayer: 0,
      width: 128,
      height: 128,
      players: [
        { name: 'A', team: 0, isBot: false },
        { name: 'B', team: 1, isBot: false },
      ],
    });
    const map = game.map;
    let water = -1;
    let shore = -1;
    for (let cell = 0; cell < map.cellCount && water < 0; cell++) {
      if (!map.isWaterPassableStatic(cell)) continue;
      map.forEachInRange(cell, 2, (near) => {
        if (shore >= 0) return;
        if (
          map.isLand(near) &&
          map.isGroundPassableStatic(near) &&
          game.checkPlacement('factory', near).ok
        ) {
          shore = near;
        }
      });
      if (shore >= 0) water = cell;
    }
    expect(water).toBeGreaterThanOrEqual(0);
    expect(shore).toBeGreaterThanOrEqual(0);

    const seam = spawn(game);
    const ship = seam.createUnit(0, 'destroyer', water);
    const target = seam.createBuilding(1, 'factory', shore, true);
    expect(ship).toBeGreaterThan(0);
    expect(target).toBeGreaterThan(0);

    // Let team vision publish the shore structure before the bot perceives it.
    for (let i = 0; i < 10; i++) game.step([]);
    const commands = new BotBrain(0, 'normal', 99).think(game);
    const fleetOrder = commands.find(
      (cmd) => cmd.t === 'move' && cmd.units.includes(ship) && map.isWater(cmd.cell),
    );

    expect(fleetOrder).toBeDefined();
  });

  it('reaches T2 production without circular storage-cap gates', () => {
    const players = [
      { name: 'A', team: 0, isBot: true, difficulty: 'hard' as const },
      { name: 'B', team: 1, isBot: true, difficulty: 'hard' as const },
      { name: 'C', team: 1, isBot: true, difficulty: 'hard' as const },
      { name: 'D', team: 0, isBot: true, difficulty: 'hard' as const },
    ];
    const game = new Game({
      seed: 4242,
      localPlayer: 0,
      width: 192,
      height: 192,
      players,
    });
    for (let i = 0; i < 30000; i++) game.step([]);
    expect(
      game.buildings.some((entity) => {
        const building = game.getBuilding(entity);
        return building?.defId === 'factory2' && building.active;
      }),
    ).toBe(true);
  });
});
