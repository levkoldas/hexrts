import { describe, expect, it } from 'vitest';
import { angleDelta, axialToOffset, hexCenterXZ } from '../src/core/hex';
import {
  BUILDING_DEFS,
  BUILDING_YAW,
  UNIT_DEFS,
  UNIT_HEX_FOOTPRINTS,
} from '../src/sim/defs';
import { FOOTPRINTS, type FootprintKind } from '../src/sim/footprints';
import { Game } from '../src/sim/game';
import { DomainId, HEX_SIZE } from '../src/sim/map';
import { mapDimensions } from '../src/sim/matchMeta';
import {
  buildingModel,
  unitModel,
  unitVisualFit,
} from '../src/render/models';
import {
  advanceUntil,
  command,
  commander,
  findAnchor,
  freeGroundCells,
  passiveGame,
  spawn,
} from './helpers';

describe('half-size hex grid', () => {
  it('halves tile size while preserving theater world dimensions', () => {
    expect(HEX_SIZE).toBeCloseTo(1.6, 6);
    expect(HEX_SIZE * Math.sqrt(3)).toBeCloseTo(2.7713, 3);

    const oldWorldWidth = 96 * Math.sqrt(3) * 3.2;
    const dims = mapDimensions(2);
    expect(dims).toEqual({ width: 192, height: 192 });
    expect(dims.width * Math.sqrt(3) * HEX_SIZE).toBeCloseTo(oldWorldWidth, 6);
  });

  it('uses only centered 1/3/7-cell building plots', () => {
    expect(new Set(Object.keys(FOOTPRINTS))).toEqual(
      new Set(['single', 'triple', 'compact']),
    );
    expect(FOOTPRINTS.single).toHaveLength(1);
    expect(FOOTPRINTS.triple).toHaveLength(3);
    expect(FOOTPRINTS.compact).toHaveLength(7);
    for (const def of Object.values(BUILDING_DEFS)) {
      expect(['single', 'triple', 'compact']).toContain(def.footprint);
      const cells = FOOTPRINTS[def.footprint];
      expect([1, 3, 7]).toContain(cells.length);
      expect(cells[0]).toEqual({ q: 0, r: 0 });
      const x = cells.reduce((sum, cell) => {
        const offset = axialToOffset(cell.q, cell.r);
        return sum + hexCenterXZ(offset.col, offset.row, HEX_SIZE).x;
      }, 0);
      const z = cells.reduce((sum, cell) => {
        const offset = axialToOffset(cell.q, cell.r);
        return sum + hexCenterXZ(offset.col, offset.row, HEX_SIZE).z;
      }, 0);
      expect(Math.abs(x)).toBeLessThan(1e-9);
      expect(Math.abs(z)).toBeLessThan(1e-9);
    }
  });

  it('honors the explicit structure footprint policy', () => {
    const expected: Record<string, FootprintKind> = {
      mex: 'single',
      power: 'single',
      storage: 'single',
      converter: 'single',
      gantry: 'compact',
      factory: 'compact',
      airpad: 'compact',
      navalyard: 'compact',
      radar: 'single',
      shield: 'single',
      turret: 'single',
      aa: 'single',
      artillery: 'compact',
      wall: 'single',
      mex2: 'single',
      power2: 'compact',
      storage2: 'compact',
      converter2: 'compact',
      factory2: 'compact',
      airpad2: 'compact',
      navalyard2: 'compact',
      radar2: 'compact',
      shield2: 'compact',
      turret2: 'compact',
      aa2: 'compact',
      artillery2: 'compact',
      tidal: 'single',
      tidal2: 'compact',
      sonar: 'single',
      sonar2: 'compact',
      coastal: 'compact',
      coastal2: 'compact',
      repairBuoy: 'single',
      repairDock: 'compact',
      wall2: 'triple',
    };
    expect(Object.keys(expected).sort()).toEqual(Object.keys(BUILDING_DEFS).sort());
    for (const [id, footprint] of Object.entries(expected)) {
      expect(BUILDING_DEFS[id]!.footprint, id).toBe(footprint);
      expect(FOOTPRINTS[footprint].length, id).toBeLessThanOrEqual(7);
    }
    expect(FOOTPRINTS[BUILDING_DEFS['storage']!.footprint]).toHaveLength(1);
    expect(FOOTPRINTS[BUILDING_DEFS['radar']!.footprint]).toHaveLength(1);
    expect(FOOTPRINTS[BUILDING_DEFS['radar2']!.footprint]).toHaveLength(7);
    expect(FOOTPRINTS[BUILDING_DEFS['artillery']!.footprint]).toHaveLength(7);
    expect(FOOTPRINTS[BUILDING_DEFS['artillery2']!.footprint]).toHaveLength(7);
  });

  it('keeps every building model ground contact centered on its origin', () => {
    for (const def of Object.values(BUILDING_DEFS)) {
      const model = buildingModel(def.id);
      let bottom = Infinity;
      for (const geometry of Object.values(model.hull)) {
        if (!geometry) continue;
        const position = geometry.getAttribute('position');
        for (let i = 0; i < position.count; i++) bottom = Math.min(bottom, position.getY(i));
      }
      let minX = Infinity;
      let maxX = -Infinity;
      let minZ = Infinity;
      let maxZ = -Infinity;
      let contactVertices = 0;
      for (const geometry of Object.values(model.hull)) {
        if (!geometry) continue;
        const position = geometry.getAttribute('position');
        for (let i = 0; i < position.count; i++) {
          if (position.getY(i) > bottom + 0.15) continue;
          const x = position.getX(i);
          const z = position.getZ(i);
          minX = Math.min(minX, x);
          maxX = Math.max(maxX, x);
          minZ = Math.min(minZ, z);
          maxZ = Math.max(maxZ, z);
          contactVertices++;
        }
      }
      expect(contactVertices).toBeGreaterThan(0);
      expect(Math.abs((minX + maxX) / 2), def.id).toBeLessThan(0.15);
      expect(Math.abs((minZ + maxZ) / 2), def.id).toBeLessThan(0.15);
    }
  });

  it('faces every structure at a neighboring hex face', () => {
    const turn = Math.PI / 3;
    const axis = ((BUILDING_YAW % turn) + turn) % turn;
    expect(axis).toBeCloseTo(Math.PI / 6, 8);
  });

  it('places building models on their command hex center', () => {
    const game = passiveGame(99173, 128, 128);
    const anchor = findAnchor(game, 'factory', game.startCellForPlayer[0]!, 28);
    expect(anchor).toBeGreaterThanOrEqual(0);
    const building = spawn(game).createBuilding(1, 'factory', anchor, true);
    expect(building).toBeGreaterThan(0);
    const tr = game.getTransform(building)!;
    expect(tr.x).toBeCloseTo(game.map.centerX(anchor), 6);
    expect(tr.z).toBeCloseTo(game.map.centerZ(anchor), 6);
    expect(tr.yaw).toBeCloseTo(BUILDING_YAW, 8);
    expect(game.getBuilding(building)!.cells[0]).toBe(anchor);
  });

  it('fits every building model inside its scaled plot', () => {
    for (const def of Object.values(BUILDING_DEFS)) {
      const points = FOOTPRINTS[def.footprint].map((offset) => {
        const o = axialToOffset(offset.q, offset.r);
        return hexCenterXZ(o.col, o.row, HEX_SIZE);
      });
      const extent = Math.max(...points.map((p) => Math.hypot(p.x, p.z))) + HEX_SIZE;
      const model = buildingModel(def.id);
      expect(model.radius * model.scale).toBeLessThanOrEqual(extent + 0.01);
    }
  });

  it('fills the full envelope of every multi-hex building plot', () => {
    for (const def of Object.values(BUILDING_DEFS)) {
      const cells = FOOTPRINTS[def.footprint];
      if (cells.length === 1) continue;
      const envelope =
        Math.max(
          ...cells.map((offset) => {
            const o = axialToOffset(offset.q, offset.r);
            const point = hexCenterXZ(o.col, o.row, HEX_SIZE);
            return Math.hypot(point.x, point.z);
          }),
        ) + HEX_SIZE;
      const model = buildingModel(def.id);
      const radius = model.radius * model.scale;
      expect(radius / envelope, def.id).toBeGreaterThanOrEqual(0.98 - 1e-6);
      expect(radius, def.id).toBeLessThanOrEqual(envelope);
    }
  });

  it('gives every structure a hex-cell foundation matching its plot', () => {
    const envelope = (kind: FootprintKind): number =>
      Math.max(
        ...FOOTPRINTS[kind].map((offset) => {
          const o = axialToOffset(offset.q, offset.r);
          const point = hexCenterXZ(o.col, o.row, HEX_SIZE);
          return Math.hypot(point.x, point.z);
        }),
      ) + HEX_SIZE;
    const cos = Math.cos(BUILDING_YAW);
    const sin = Math.sin(BUILDING_YAW);
    for (const def of Object.values(BUILDING_DEFS)) {
      const model = buildingModel(def.id);
      expect(model.foundation).toBeDefined();
      const position = model.foundation!.getAttribute('position');
      let maxRadius = 0;
      for (let i = 0; i < position.count; i++) {
        const x = position.getX(i) * model.scale;
        const z = position.getZ(i) * model.scale;
        const worldX = x * cos + z * sin;
        const worldZ = -x * sin + z * cos;
        maxRadius = Math.max(maxRadius, Math.hypot(worldX, worldZ));
      }
      expect(maxRadius).toBeGreaterThan(HEX_SIZE * 0.9);
      expect(maxRadius).toBeLessThanOrEqual(envelope(def.footprint) + 0.02);
    }
  });

  it('gives the artillery a sim-aimed turret mesh', () => {
    const model = unitModel('artillery');
    expect(model.turret).toBeDefined();
    expect(model.turretOffset).toBeDefined();
    expect(Object.values(model.turret ?? {}).filter(Boolean).length).toBeGreaterThan(0);
  });

  it('fits every unit model inside its contiguous hex envelope', () => {
    const spacing = Math.sqrt(3) * HEX_SIZE;
    for (const def of Object.values(UNIT_DEFS)) {
      const cells = def.hexFootprint ?? 1;
      const maxRadius = HEX_SIZE + (cells - 1) * spacing;
      const model = unitModel(def.id);
      expect(model.radius * model.scale).toBeLessThanOrEqual(maxRadius + 0.01);
    }
  });

  it('stretches every unit hull to fill its footprint length', () => {
    const spacing = Math.sqrt(3) * HEX_SIZE;
    const hullLength = (model: ReturnType<typeof unitModel>): number => {
      let min = Infinity;
      let max = -Infinity;
      for (const geometry of Object.values(model.hull)) {
        if (!geometry) continue;
        const positions = geometry.getAttribute('position');
        for (let i = 0; i < positions.count; i++) {
          const z = positions.getZ(i);
          if (z < min) min = z;
          if (z > max) max = z;
        }
      }
      return max - min;
    };
    for (const def of Object.values(UNIT_DEFS)) {
      const cells = def.hexFootprint ?? 1;
      const model = unitModel(def.id);
      const fit = unitVisualFit(def.id);
      const footprintLength = cells * spacing;
      const visibleLength = hullLength(model) * model.scale * fit.lengthScale;
      expect(fit.cellCount, def.id).toBe(cells);
      expect(visibleLength, def.id).toBeGreaterThan(footprintLength * 0.9);
      expect(visibleLength, def.id).toBeLessThanOrEqual(footprintLength + 0.01);
      // The rendered hull centre must land on the footprint centre, not at the
      // model origin (asymmetric bows/sterns would otherwise overhang cells).
      let minZ = Infinity;
      let maxZ = -Infinity;
      let halfX = 0;
      for (const geometry of Object.values(model.hull)) {
        if (!geometry) continue;
        const positions = geometry.getAttribute('position');
        for (let i = 0; i < positions.count; i++) {
          const x = positions.getX(i);
          const z = positions.getZ(i);
          if (x < 0 ? -x > halfX : x > halfX) halfX = Math.abs(x);
          if (z < minZ) minZ = z;
          if (z > maxZ) maxZ = z;
        }
      }
      const renderedCenter =
        ((minZ + maxZ) / 2) * model.scale * fit.lengthScale + fit.centerOffsetZ;
      expect(renderedCenter, def.id).toBeCloseTo(-((cells - 1) * spacing) / 2, 5);
      // Hull-only metrics feed the per-axis shadow; keep them in sync with the
      // geometry rather than the combined turret/bore bounding box.
      expect(model.hullCenterZ, def.id).toBeCloseTo((minZ + maxZ) / 2, 6);
      expect(model.hullHalfX, def.id).toBeCloseTo(halfX, 6);
    }
  });

  it('aligns every multi-cell unit heading with its tail footprint', () => {
    for (const id of ['tank', 'titan', 'behemoth', 'fighter', 'bomber', 'cruiser']) {
      const game = passiveGame(5500 + id.length, 128, 128);
      const domain = UNIT_DEFS[id]!.domain;
      let entity = 0;
      for (let cell = 0; cell < game.map.cellCount; cell++) {
        if (!game.isCellFree(cell, domain)) continue;
        entity = spawn(game).createUnit(0, id, cell);
        if (entity > 0) break;
      }
      expect(entity, id).toBeGreaterThan(0);
      const unit = game.getUnit(entity)!;
      expect(unit.cells.length).toBeGreaterThan(1);
      const tr = game.getTransform(entity)!;
      const head = unit.cells[0]!;
      const tail = unit.cells[unit.cells.length - 1]!;
      const expected = Math.atan2(
        game.map.centerX(head) - game.map.centerX(tail),
        game.map.centerZ(head) - game.map.centerZ(tail),
      );
      expect(Math.abs(angleDelta(tr.yaw, expected))).toBeLessThan(1e-6);
    }
  });

  it('keeps every combat asset within the cheap-render vertex/group budget', () => {
    const ids = [
      ...Object.values(UNIT_DEFS)
        .filter((def) => def.weapons.length > 0 || def.id === 'commander')
        .map((def) => def.id),
      ...Object.values(BUILDING_DEFS)
        .filter((def) => def.category === 'defence')
        .map((def) => def.id),
    ];
    const groups: Record<string, true> = { base: true, team: true, emissive: true };
    for (const id of ids) {
      const model = UNIT_DEFS[id] ? unitModel(id) : buildingModel(id);
      let vertices = 0;
      for (const map of [model.hull, model.turret ?? {}]) {
        for (const [group, geometry] of Object.entries(map)) {
          expect(groups[group], `${id}:${group}`).toBe(true);
          if (geometry) vertices += geometry.getAttribute('position').count;
        }
      }
      expect(vertices, id).toBeLessThanOrEqual(4_500);
      expect(Object.keys(model.hull).length, id).toBeLessThanOrEqual(3);
      expect(Object.keys(model.turret ?? {}).length, id).toBeLessThanOrEqual(3);
    }
  });

  it('encloses every rendered model vertex within its declared envelope', () => {
    const measured = (model: ReturnType<typeof buildingModel>): { radius: number; height: number } => {
      const offset = model.turretOffset ?? { x: 0, y: 0, z: 0 };
      let radius = 0;
      let height = 0;
      const addParts = (
        map: ReturnType<typeof buildingModel>['hull'],
        shift?: { x: number; y: number; z: number },
      ): void => {
        for (const part of Object.values(map)) {
          if (!part) continue;
          const position = part.getAttribute('position');
          for (let i = 0; i < position.count; i++) {
            const x = position.getX(i) + (shift?.x ?? 0);
            const y = position.getY(i) + (shift?.y ?? 0);
            const z = position.getZ(i) + (shift?.z ?? 0);
            radius = Math.max(radius, Math.hypot(x, z));
            height = Math.max(height, y);
          }
        }
      };
      addParts(model.hull);
      addParts(model.turret ?? {}, offset);
      return { radius, height };
    };
    for (const model of [
      ...Object.values(BUILDING_DEFS).map((def) => buildingModel(def.id)),
      ...Object.values(UNIT_DEFS).map((def) => unitModel(def.id)),
    ]) {
      const actual = measured(model);
      expect(actual.radius).toBeLessThanOrEqual(model.radius + 0.0001);
      expect(model.height).toBeCloseTo(actual.height, 4);
    }
  });

  it('assigns unique start pods to unbalanced teams', () => {
    const game = new Game({
      seed: 424242,
      localPlayer: 0,
      players: [
        { name: 'A', team: 0, isBot: false },
        { name: 'B', team: 0, isBot: false },
        { name: 'C', team: 0, isBot: false },
        { name: 'D', team: 1, isBot: false },
      ],
    });
    expect(new Set(game.startCellForPlayer).size).toBe(4);
    for (const player of game.players) {
      expect(game.unitsOf(player.id).length).toBeGreaterThanOrEqual(3);
    }
  });

  it('gives units realistic contiguous hex footprints', () => {
    expect(UNIT_HEX_FOOTPRINTS).toMatchObject({
      infantry: 1,
      scout: 1,
      engineer: 1,
      commander: 2,
      tank: 2,
      apc: 2,
      artillery: 2,
      aa: 2,
      heavy: 2,
      titan: 3,
      behemoth: 4,
      destroyer: 3,
      cruiser: 4,
    });
    for (const def of Object.values(UNIT_DEFS)) {
      expect(def.hexFootprint).toBe(UNIT_HEX_FOOTPRINTS[def.id] ?? 1);
    }
  });

  it('claims every footprint cell and keeps the tail through movement', () => {
    const game = passiveGame(51577, 128, 128);
    const center = game.startCellForPlayer[0];
    const candidates = freeGroundCells(game, center!, 8, 28);
    const spawnCell = candidates.find((cell) => game.isCellFree(cell));
    expect(spawnCell).toBeDefined();
    const tank = spawn(game).createUnit(0, 'tank', spawnCell!);
    expect(tank).toBeGreaterThan(0);
    const unit = game.getUnit(tank)!;
    expect(unit.cells).toHaveLength(2);
    expect(new Set(unit.cells).size).toBe(2);
    expect(unit.cells[0]).toBe(unit.cell);
    const head = unit.cell;
    for (const tail of unit.cells.slice(1)) {
      expect(game.isCellFree(tail)).toBe(false);
    }

    const destination = candidates.find(
      (cell) => cell !== head && game.isCellFree(cell) && game.map.isGroundPassable(cell),
    );
    expect(destination).toBeDefined();
    command(game, 0, { t: 'move', units: [tank], cell: destination! });
    expect(advanceUntil(game, () => game.getCell(tank) === destination, 3000)).toBe(true);
    const moved = game.getUnit(tank)!;
    expect(moved.cells).toHaveLength(2);
    expect(new Set(moved.cells).size).toBe(2);
    expect(moved.cells[0]).toBe(destination);
    expect(moved.cells.some((cell) => cell !== destination && !game.isCellFree(cell))).toBe(true);
  });

  it('keeps group-moving multi-cell footprints disjoint', () => {
    const game = passiveGame(71777, 128, 128);
    const start = game.startCellForPlayer[0];
    const candidates = freeGroundCells(game, start!, 6, 30).filter(
      (cell) => game.isCellFree(cell) && game.map.isGroundPassable(cell),
    );
    const tanks: number[] = [];
    for (let i = 0; i < 8 && i * 2 < candidates.length; i++) {
      const tank = spawn(game).createUnit(0, 'tank', candidates[i * 2]!);
      if (tank > 0) tanks.push(tank);
    }
    expect(tanks).toHaveLength(8);
    const goal = candidates[candidates.length - 1]!;
    game.step([{ player: 0, cmd: { t: 'move', units: tanks, cell: goal } }]);
    const destinations = tanks
      .map((tank) => game.getUnit(tank)?.orders[0]?.cell ?? -1)
      .filter((cell) => cell >= 0);
    expect(destinations).toHaveLength(tanks.length);
    expect(new Set(destinations).size).toBe(tanks.length);
    for (let i = 0; i < 1800; i++) game.step([]);
    const occupied = new Set<number>();
    for (const tank of tanks) {
      const unit = game.getUnit(tank);
      expect(unit).toBeDefined();
      for (const cell of unit!.cells) {
        expect(occupied.has(cell)).toBe(false);
        occupied.add(cell);
      }
    }
  });

  it('keeps large aircraft footprints through movement', () => {
    const game = passiveGame(81888, 128, 128);
    const start = game.startCellForPlayer[0];
    const fighter = spawn(game).createUnit(0, 'fighter', start! + 40);
    const bomber = spawn(game).createUnit(0, 'bomber', start! + 90);
    expect(fighter).toBeGreaterThan(0);
    expect(bomber).toBeGreaterThan(0);
    const fighterUnit = game.getUnit(fighter)!;
    const bomberUnit = game.getUnit(bomber)!;
    expect(fighterUnit.cells).toHaveLength(2);
    expect(bomberUnit.cells).toHaveLength(3);
    for (const cell of fighterUnit.cells) expect(game.isCellFree(cell, 'air')).toBe(false);
    for (const cell of bomberUnit.cells) expect(game.isCellFree(cell, 'air')).toBe(false);

    let destination = -1;
    for (let cell = start! + 120; cell < game.map.cellCount && destination < 0; cell++) {
      if (game.isCellFree(cell, 'air')) destination = cell;
    }
    expect(destination).toBeGreaterThanOrEqual(0);
    command(game, 0, { t: 'move', units: [fighter], cell: destination });
    expect(advanceUntil(game, () => game.getCell(fighter) === destination, 3000)).toBe(true);
    const moved = game.getUnit(fighter)!;
    expect(moved.cells).toHaveLength(2);
    for (const cell of moved.cells) expect(game.isCellFree(cell, 'air')).toBe(false);
  });

  it('keeps a three-cell naval footprint through movement', () => {
    const game = passiveGame(82888, 128, 128);
    let spawnCell = -1;
    for (let cell = 0; cell < game.map.cellCount && spawnCell < 0; cell++) {
      if (game.map.isWaterPassable(cell) && game.isCellFree(cell, 'water')) spawnCell = cell;
    }
    expect(spawnCell).toBeGreaterThanOrEqual(0);
    const destroyer = spawn(game).createUnit(0, 'destroyer', spawnCell);
    expect(destroyer).toBeGreaterThan(0);
    const unit = game.getUnit(destroyer)!;
    expect(unit.cells).toHaveLength(3);
    for (const cell of unit.cells) expect(game.isCellFree(cell, 'water')).toBe(false);
    const component = game.map.waterComponent[unit.cell];
    let destination = -1;
    for (let cell = game.map.cellCount - 1; cell >= 0 && destination < 0; cell--) {
      if (cell === unit.cell || game.map.waterComponent[cell] !== component) continue;
      if (game.map.isWaterPassable(cell) && game.isCellFree(cell, 'water')) destination = cell;
    }
    expect(destination).toBeGreaterThanOrEqual(0);
    command(game, 0, { t: 'move', units: [destroyer], cell: destination });
    expect(advanceUntil(game, () => game.getCell(destroyer) === destination, 5000)).toBe(true);
    expect(game.getUnit(destroyer)!.cells).toHaveLength(3);
  });

  it('removes carried cargo from enemy vision and damage', () => {
    const game = passiveGame(71888, 128, 128);
    const center = game.getCell(commander(game));
    const cells = freeGroundCells(game, center, 5, 24);
    const transport = spawn(game).createUnit(0, 'transport1', cells[0]!);
    const cargo = spawn(game).createUnit(0, 'infantry', cells[1]!);
    expect(transport).toBeGreaterThan(0);
    expect(cargo).toBeGreaterThan(0);
    const cargoCell = game.getCell(cargo);
    const neighbors: number[] = [];
    game.map.neighborsOf(cargoCell, neighbors);
    const enemyCell = neighbors.find((cell) => game.isCellFree(cell));
    expect(enemyCell).toBeDefined();
    const enemy = spawn(game).createUnit(1, 'infantry', enemyCell!);
    expect(enemy).toBeGreaterThan(0);
    // Surviving the opening exchange is not what this test measures.
    game.getHealth(enemy)!.hp = 100_000;
    for (let i = 0; i < 12; i++) game.step([]);
    expect(game.isVisibleTo(1, cargo)).toBe(true);

    command(game, 0, { t: 'load', transports: [transport], units: [cargo] });
    expect(advanceUntil(game, () => game.getUnit(transport)?.cargo.length === 1, 4000)).toBe(true);
    for (let i = 0; i < 12; i++) game.step([]);
    expect(game.isVisibleTo(1, cargo)).toBe(false);
    expect(game.visibleEnemyUnitsForTeam(1)).not.toContain(cargo);
    const health = game.getHealth(cargo)!;
    const before = health.hp;
    (game as unknown as {
      applyDamage(target: number, amount: number, attacker: number): void;
    }).applyDamage(cargo, 100, 1);
    expect(health.hp).toBe(before);
  });

  it('damages a structure when a non-anchor footprint cell is hit', () => {
    const game = passiveGame(91888, 128, 128);
    let anchor = -1;
    for (let cell = 0; cell < game.map.cellCount && anchor < 0; cell++) {
      if (game.checkPlacement('wall2', cell, 1).ok) anchor = cell;
    }
    expect(anchor).toBeGreaterThanOrEqual(0);
    const building = spawn(game).createBuilding(1, 'wall2', anchor, true);
    expect(building).toBeGreaterThan(0);
    const b = game.getBuilding(building)!;
    const hitCell = b.cells.find((cell) => cell !== b.anchor)!;
    expect(hitCell).toBeDefined();
    const health = game.getHealth(building)!;
    const before = health.hp;
    (game as unknown as {
      applySplash(
        x: number,
        z: number,
        radius: number,
        damage: number,
        owner: number,
        targetMask: number,
      ): void;
    }).applySplash(
      game.map.centerX(hitCell),
      game.map.centerZ(hitCell),
      1,
      100,
      0,
      1 << DomainId.Ground,
    );
    expect(health.hp).toBeLessThan(before);
  });

  it('applies splash damage once to a multi-cell unit', () => {
    const game = passiveGame(61777, 128, 128);
    const start = game.startCellForPlayer[0];
    const targetCell = freeGroundCells(game, start!, 12, 26).find((cell) =>
      game.isCellFree(cell),
    );
    expect(targetCell).toBeDefined();
    const tank = spawn(game).createUnit(1, 'tank', targetCell!);
    expect(tank).toBeGreaterThan(0);
    const unit = game.getUnit(tank)!;
    expect(unit.cells).toHaveLength(2);
    const health = game.getHealth(tank)!;
    health.hp = 1000;
    health.maxHp = 1000;
    const tr = game.getTransform(tank)!;
    (game as unknown as {
      applySplash(
        x: number,
        z: number,
        radius: number,
        damage: number,
        owner: number,
        targetMask: number,
      ): void;
    }).applySplash(tr.x, tr.z, 12, 100, 0, 1 << DomainId.Ground);
    expect(health.hp).toBe(900);
  });
});
