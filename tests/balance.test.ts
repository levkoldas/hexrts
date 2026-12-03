import { describe, expect, it } from 'vitest';
import {
  BUILDING_DEFS,
  BUILDING_WEAPON_RANGES,
  BUILDING_WEAPON_SPEEDS,
  COMBAT_UNIT_PRICES,
  DEFENCE_PRICES,
  SUPPORT_RANGE_SCALE,
  T2_STANDARD_ENERGY_RATIO,
  BUILDING_SIGHT,
  builderCanConstruct,
  SURFACE_SPEED_SCALE,
  UNIT_DEFS,
  UNIT_SIGHT,
  UNIT_WEAPON_RANGES,
  UNIT_WEAPON_SPEEDS,
  requiredBuilderTier,
} from '../src/sim/defs';
import { FOOTPRINTS } from '../src/sim/footprints';
import { MATCH_MODES } from '../src/net/protocol';
import { buildingModel } from '../src/render/models';
import { HEX_SIZE } from '../src/sim/map';
import { modelContentKey, passiveGame, spawn } from './helpers';

// Pricing is applied to the definitions at import time; the independent
// expected tables below are the real price contract.

const BUILDING_PAIRS = [
  ['mex', 'mex2'],
  ['power', 'power2'],
  ['storage', 'storage2'],
  ['converter', 'converter2'],
  ['factory', 'factory2'],
  ['airpad', 'airpad2'],
  ['navalyard', 'navalyard2'],
  ['radar', 'radar2'],
  ['shield', 'shield2'],
  ['turret', 'turret2'],
  ['aa', 'aa2'],
  ['artillery', 'artillery2'],
  ['wall', 'wall2'],
  ['tidal', 'tidal2'],
  ['sonar', 'sonar2'],
  ['coastal', 'coastal2'],
  ['repairBuoy', 'repairDock'],
] as const;

describe('balance and lobby contract', () => {
  it('supports modes up to 24 players with sensible human caps', () => {
    const modes = Object.values(MATCH_MODES);
    expect(MATCH_MODES['12v12'].totalPlayers).toBe(24);
    expect(MATCH_MODES['12v12'].maxHumans).toBe(24);
    expect(MATCH_MODES['4v4'].totalPlayers).toBe(8);
    for (const mode of modes) {
      expect(mode.totalPlayers).toBeGreaterThanOrEqual(2);
      expect(mode.totalPlayers).toBeLessThanOrEqual(24);
      expect(mode.maxHumans).toBeLessThanOrEqual(mode.totalPlayers);
      expect(mode.totalPlayers % 2).toBe(0);
    }
  });

  it('applies the final 30% surface slowdown while keeping aircraft quick', () => {
    expect(SURFACE_SPEED_SCALE).toBe(0.7);
    for (const def of Object.values(UNIT_DEFS)) {
      expect(def.speed).toBeGreaterThan(0);
      expect(def.speed).toBeLessThan(30);
    }
    expect(UNIT_DEFS['infantry']!.speed).toBe(3.3);
    expect(UNIT_DEFS['scout']!.speed).toBe(6.9);
    expect(UNIT_DEFS['tank']!.speed).toBe(3.9);
    expect(UNIT_DEFS['artillery']!.speed).toBe(2);
    expect(UNIT_DEFS['engineer']!.speed).toBe(3.9);
    expect(UNIT_DEFS['engineer2']!.speed).toBe(3.3);
    expect(UNIT_DEFS['drone']!.speed).toBe(12);
    expect(UNIT_DEFS['attackdrone']!.speed).toBe(10);
    expect(UNIT_DEFS['fighter']!.speed).toBe(16.4);
    expect(UNIT_DEFS['bomber']!.speed).toBe(12.5);
    expect(UNIT_DEFS['infantry']!.speed).toBeLessThan(UNIT_DEFS['tank']!.speed);
    expect(UNIT_DEFS['tank']!.speed).toBeLessThan(UNIT_DEFS['fighter']!.speed);
  });

  it('keeps every aircraft slower than the interceptor', () => {
    const interceptor = UNIT_DEFS['fighter']!.speed;
    for (const id of ['drone', 'attackdrone', 'strafer', 'bomber']) {
      expect(UNIT_DEFS[id]!.speed).toBeLessThan(interceptor);
    }
  });

  it('has a coherent tiered roster with T1 variety and T3 experimentals', () => {
    expect(BUILDING_DEFS['storage']!.tier).toBe(1);
    expect(BUILDING_DEFS['gantry']!.tier).toBe(3);
    expect(BUILDING_DEFS['mex2']!.replaces).toBe('mex');
    for (const [t1, t2] of [
      ['mex', 'mex2'],
      ['power', 'power2'],
      ['storage', 'storage2'],
      ['factory', 'factory2'],
      ['airpad', 'airpad2'],
      ['navalyard', 'navalyard2'],
      ['radar', 'radar2'],
      ['turret', 'turret2'],
      ['aa', 'aa2'],
      ['artillery', 'artillery2'],
      ['shield', 'shield2'],
      ['wall', 'wall2'],
    ] as const) {
      expect(BUILDING_DEFS[t1]!.tier).toBe(1);
      expect(BUILDING_DEFS[t2]!.tier).toBe(2);
    }
    expect(BUILDING_DEFS['factory']!.production?.units).toEqual(
      expect.arrayContaining(['buggy', 'mortar', 'engineer']),
    );
    expect(BUILDING_DEFS['factory']!.production?.units).not.toContain('engineer2');
    expect(BUILDING_DEFS['factory2']!.production?.units).toContain('engineer2');
    expect(BUILDING_DEFS['airpad']!.production?.units).toContain('strafer');
    expect(BUILDING_DEFS['navalyard']!.production?.units).toContain('frigate');
    expect(BUILDING_DEFS['navalyard']!.production?.units).toContain('navalEngineer');
    expect(BUILDING_DEFS['navalyard2']!.production?.units).toContain('navalEngineer2');
    expect(BUILDING_DEFS['airpad']!.production?.units).toContain('transport1');
    expect(BUILDING_DEFS['airpad2']!.production?.units).toContain('transport2');
    expect(BUILDING_DEFS['factory2']!.production?.units).toEqual(
      expect.arrayContaining(['tank', 'artillery', 'aa']),
    );
    expect(BUILDING_DEFS['gantry']!.production?.units).toEqual(
      expect.arrayContaining(['titan', 'behemoth']),
    );
  });

  it('funds the opening factory and generator from the starting bank', () => {
    const game = passiveGame(31415, 128, 128);
    const openingEnergy = BUILDING_DEFS['factory']!.cost.energy + BUILDING_DEFS['power']!.cost.energy;
    const openingMass = BUILDING_DEFS['factory']!.cost.mass + BUILDING_DEFS['power']!.cost.mass;
    for (const player of game.players) {
      expect(player.energy).toBeGreaterThanOrEqual(openingEnergy);
      expect(player.mass).toBeGreaterThanOrEqual(openingMass);
      expect(player.energyCap).toBeGreaterThanOrEqual(player.energy);
      expect(player.massCap).toBeGreaterThan(0);
    }
  });

  it('uses the 30%-increased range bands with role-based LOS', () => {
    expect(UNIT_DEFS['commander']!.weapons[0]!.range).toBe(10);
    expect(UNIT_DEFS['infantry']!.weapons[0]!.range).toBe(17);
    expect(UNIT_DEFS['scout']!.weapons[0]!.range).toBe(14);
    expect(UNIT_DEFS['tank']!.weapons[0]!.range).toBe(34);
    expect(UNIT_DEFS['artillery']!.weapons[0]!.range).toBe(78);
    expect(UNIT_DEFS['artillery']!.weapons[0]!.minRange).toBe(16);
    expect(UNIT_DEFS['fighter']!.weapons[0]!.range).toBe(68);
    expect(UNIT_DEFS['behemoth']!.weapons[0]!.range).toBe(60);
    expect(UNIT_DEFS['cruiser']!.weapons[0]!.range).toBe(88);
    expect(BUILDING_DEFS['artillery']!.weapons[0]!.range).toBe(73);
    expect(BUILDING_DEFS['artillery2']!.weapons[0]!.range).toBe(94);
    expect(BUILDING_DEFS['artillery2']!.weapons[0]!.minRange).toBe(23);

    expect(Object.keys(UNIT_SIGHT).sort()).toEqual(Object.keys(UNIT_DEFS).sort());
    expect(Object.keys(BUILDING_SIGHT).sort()).toEqual(Object.keys(BUILDING_DEFS).sort());
    for (const def of Object.values(UNIT_DEFS)) {
      expect(def.vision, def.id).toBe(UNIT_SIGHT[def.id]);
      if (def.weapons.length > 0) {
        expect(UNIT_WEAPON_RANGES[def.id]).toHaveLength(def.weapons.length);
        const maxRange = Math.max(...def.weapons.map((weapon) => weapon.range));
        expect(maxRange).toBeGreaterThan(0);
        if (def.id === 'artillery' || def.id === 'mortar' || def.id === 'aa' || def.id === 'fighter') {
          expect(def.vision, `${def.id} needs spotting`).toBeLessThan(maxRange);
        } else {
          expect(def.vision, def.id).toBeGreaterThanOrEqual(maxRange);
        }
      }
    }
    for (const def of Object.values(BUILDING_DEFS)) {
      expect(def.vision, def.id).toBe(BUILDING_SIGHT[def.id]);
      if (def.weapons.length > 0) {
        expect(BUILDING_WEAPON_RANGES[def.id]).toHaveLength(def.weapons.length);
        const maxRange = Math.max(...def.weapons.map((weapon) => weapon.range));
        if (def.id.startsWith('artillery') || def.id === 'aa' || def.id === 'aa2') {
          expect(def.vision, `${def.id} needs spotting`).toBeLessThan(maxRange);
        } else {
          expect(def.vision, def.id).toBeGreaterThanOrEqual(maxRange);
        }
      }
    }

    expect(UNIT_SIGHT['infantry']).toBe(22);
    expect(UNIT_SIGHT['scout']).toBe(34);
    expect(UNIT_SIGHT['tank']).toBe(43);
    expect(UNIT_SIGHT['artillery']).toBeLessThan(UNIT_DEFS['artillery']!.weapons[0]!.range);
    expect(UNIT_SIGHT['drone']).toBe(95);
    expect(UNIT_SIGHT['engineer']).toBe(19);
    expect(UNIT_SIGHT['engineer2']).toBe(24);
    expect(BUILDING_SIGHT['radar']).toBe(6);
    expect(BUILDING_SIGHT['radar2']).toBe(7);
    expect(BUILDING_DEFS['radar']!.radar?.range).toBe(135);
    expect(BUILDING_DEFS['radar2']!.radar?.range).toBe(169);
    expect(BUILDING_DEFS['sonar']!.radar?.range).toBe(118);
    expect(BUILDING_DEFS['sonar2']!.radar?.range).toBe(169);
    expect(UNIT_DEFS['drone']!.vision).toBeGreaterThan(UNIT_DEFS['fighter']!.vision);
  });

  it('keeps dedicated AA sight below radar coverage and its missile envelope', () => {
    const radarCoverage = Math.min(
      BUILDING_DEFS['radar']!.radar!.range,
      BUILDING_DEFS['radar2']!.radar!.range,
    );
    const dedicatedAa = [
      UNIT_DEFS['aa'],
      UNIT_DEFS['fighter'],
      BUILDING_DEFS['aa'],
      BUILDING_DEFS['aa2'],
    ];
    for (const def of dedicatedAa) {
      const maxRange = Math.max(...def!.weapons.map((weapon) => weapon.range));
      expect(def!.vision, def!.id).toBeLessThan(radarCoverage);
      expect(def!.vision, def!.id).toBeLessThan(maxRange);
    }
    for (const def of [
      ...Object.values(UNIT_DEFS),
      ...Object.values(BUILDING_DEFS),
    ]) {
      if (!def.weapons.some((weapon) => weapon.targets.includes('air'))) continue;
      expect(def.vision, `${def.id}: AA LOS must stay below radar`).toBeLessThan(
        radarCoverage,
      );
    }
    expect(UNIT_DEFS['aa']!.vision).toBe(48);
    expect(UNIT_DEFS['fighter']!.vision).toBe(64);
    expect(BUILDING_DEFS['aa']!.vision).toBe(42);
    expect(BUILDING_DEFS['aa2']!.vision).toBe(56);
  });

  it('keeps unit and building energy in the 8–12x mass band', () => {
    for (const def of Object.values(UNIT_DEFS)) {
      if (def.cost.mass === 0) continue;
      const ratio = def.cost.energy / def.cost.mass;
      expect(ratio).toBeGreaterThanOrEqual(8);
      expect(ratio).toBeLessThanOrEqual(12);
    }
    for (const def of Object.values(BUILDING_DEFS)) {
      const ratio = def.cost.energy / def.cost.mass;
      if (def.id === 'converter') {
        // The T1 fabricator is deliberately a 1 M entry point.
        expect(ratio).toBe(3000);
        continue;
      }
      if (def.category === 'production' && def.tier === 1) {
        expect(ratio).toBe(5);
        continue;
      }
      expect(ratio).toBeGreaterThanOrEqual(8);
      expect(ratio).toBeLessThanOrEqual(12);
    }
  });

  it('reduces command mech health by 25%', () => {
    expect(UNIT_DEFS['commander']!.hp).toBe(3150);
  });

  it('uses the revised commander income and T1 factory power prices', () => {
    expect(UNIT_DEFS['commander']!.massIncome).toBe(2);
    expect(UNIT_DEFS['commander']!.energyIncome).toBe(20);
    expect(BUILDING_DEFS['factory']!.cost).toEqual({ mass: 400, energy: 2000 });
    expect(BUILDING_DEFS['airpad']!.cost).toEqual({ mass: 430, energy: 2150 });
    expect(BUILDING_DEFS['navalyard']!.cost).toEqual({ mass: 430, energy: 2150 });
  });

  it('uses the final fixed economy targets', () => {
    expect(BUILDING_DEFS['mex']!.cost).toEqual({ mass: 100, energy: 900 });
    expect(BUILDING_DEFS['mex']!.massIncome).toBe(2);
    expect(BUILDING_DEFS['mex']!.footprint).toBe('single');
    expect(BUILDING_DEFS['mex2']!.cost).toEqual({ mass: 345, energy: 3105 });
    expect(BUILDING_DEFS['mex2']!.massIncome).toBe(8);
    expect(BUILDING_DEFS['power']!.cost).toEqual({ mass: 100, energy: 900 });
    expect(BUILDING_DEFS['power']!.energyIncome).toBe(20);
    expect(BUILDING_DEFS['power']!.footprint).toBe('single');
    expect(BUILDING_DEFS['power2']!.cost).toEqual({ mass: 1735, energy: 15615 });
    expect(BUILDING_DEFS['power2']!.energyIncome).toBe(750);
    expect(BUILDING_DEFS['power2']!.footprint).toBe('compact');
    expect(BUILDING_DEFS['storage2']!.cost).toEqual({ mass: 435, energy: 3480 });
    expect(BUILDING_DEFS['tidal2']!.cost).toEqual({ mass: 2255, energy: 20800 });
    expect(BUILDING_DEFS['converter']!.footprint).toBe('single');
    expect(BUILDING_DEFS['converter']!.cost).toEqual({ mass: 1, energy: 3000 });
    expect(BUILDING_DEFS['converter']!.energyToMass).toEqual({
      energyPerSecond: 70,
      massPerSecond: 1,
    });
    expect(BUILDING_DEFS['converter2']!.footprint).toBe('compact');
    expect(BUILDING_DEFS['converter2']!.energyToMass).toEqual({
      energyPerSecond: 600,
      massPerSecond: 10,
    });
  });

  it('retains economy and defence build-time premiums', () => {
    const economyBuildTimes: Record<string, number> = {
      mex: 18,
      power: 18,
      storage: 24,
      converter: 36,
      mex2: 54,
      power2: 180,
      storage2: 63,
      converter2: 72,
      tidal: 21,
      tidal2: 180,
    };
    for (const [id, buildTime] of Object.entries(economyBuildTimes)) {
      expect(BUILDING_DEFS[id]!.buildTime).toBe(buildTime);
    }
    expect(BUILDING_DEFS['factory']!.buildTime).toBe(32);
    expect(BUILDING_DEFS['turret']!.buildTime).toBe(35);
  });

  it('keeps extractor mass income flat on every deposit richness', () => {
    const game = passiveGame(31416, 128, 128);
    const findMassCell = (): number => {
      for (let cell = 0; cell < game.map.cellCount; cell++) {
        if (game.map.mass[cell]! >= 3 && game.checkPlacement('mex', cell, 0).ok) return cell;
      }
      return -1;
    };
    const cell = findMassCell();
    expect(cell).toBeGreaterThanOrEqual(0);
    game.step([]);
    const before = game.players[0]!.incomeMass;
    const mex = spawn(game).createBuilding(0, 'mex', cell, true);
    expect(mex).toBeGreaterThan(0);
    game.step([]);
    expect(game.players[0]!.incomeMass - before).toBe(2);

    const secondCell = findMassCell();
    expect(secondCell).toBeGreaterThanOrEqual(0);
    const beforeAdvanced = game.players[0]!.incomeMass;
    const advanced = spawn(game).createBuilding(0, 'mex2', secondCell, true);
    expect(advanced).toBeGreaterThan(0);
    game.step([]);
    expect(game.players[0]!.incomeMass - beforeAdvanced).toBe(8);
  });

  it('scales shield and repair support radii with combat range', () => {
    expect(SUPPORT_RANGE_SCALE).toBe(1.3);
    expect(BUILDING_DEFS['shield']!.shield?.radius).toBe(39);
    expect(BUILDING_DEFS['shield2']!.shield?.radius).toBe(44);
    expect(BUILDING_DEFS['repairBuoy']!.repairAura?.radius).toBe(29);
    expect(BUILDING_DEFS['repairDock']!.repairAura?.radius).toBe(57);
  });

  it('applies the requested T1/T2 economy output ratios', () => {
    expect(BUILDING_DEFS['mex2']!.massIncome! / BUILDING_DEFS['mex']!.massIncome!).toBe(4);
    expect(BUILDING_DEFS['power2']!.energyIncome! / BUILDING_DEFS['power']!.energyIncome!).toBe(
      37.5,
    );
    const t1 = BUILDING_DEFS['converter']!.energyToMass!;
    const t2 = BUILDING_DEFS['converter2']!.energyToMass!;
    expect(t1.energyPerSecond / t1.massPerSecond).toBe(70);
    expect(t2.energyPerSecond / t2.massPerSecond).toBe(60);
    expect(t2.massPerSecond / t1.massPerSecond).toBe(10);
  });

  it('keeps production card hotkeys unique inside every facility roster', () => {
    for (const building of Object.values(BUILDING_DEFS)) {
      if (!building.production) continue;
      const keys = building.production.units.map((id) => UNIT_DEFS[id]?.hotkey);
      expect(keys.every((key) => !!key), building.id).toBe(true);
      expect(new Set(keys).size, building.id).toBe(keys.length);
    }
  });

  it('keeps fabricator conversion efficiency distinct across tiers', () => {
    const t1Fabricator = BUILDING_DEFS['converter']!.energyToMass!;
    const t2Fabricator = BUILDING_DEFS['converter2']!.energyToMass!;
    const t1EnergyPerMass = t1Fabricator.energyPerSecond / t1Fabricator.massPerSecond;
    const t2EnergyPerMass = t2Fabricator.energyPerSecond / t2Fabricator.massPerSecond;
    expect(t1EnergyPerMass).toBe(70);
    expect(t2EnergyPerMass).toBe(60);
    expect(t1EnergyPerMass / t2EnergyPerMass).toBeCloseTo(1.1667, 3);
  });

  it('uses the authoritative combat and defence price tables', () => {
    const expected: Record<string, [number, number, number]> = {
      infantry: [35, 280, 6],
      scout: [65, 585, 7],
      buggy: [70, 630, 8],
      mortar: [105, 945, 12],
      attackdrone: [100, 1200, 9],
      strafer: [110, 1100, 10.5],
      gunboat: [135, 1215, 10.5],
      frigate: [200, 2000, 16],
      apc: [190, 1710, 12],
      tank: [290, 2610, 18],
      artillery: [350, 3150, 22],
      aa: [230, 2070, 14],
      fighter: [300, 2700, 17],
      destroyer: [420, 3780, 23],
      heavy: [1150, 10350, 31],
      titan: [2300, 20700, 46],
      behemoth: [5600, 50400, 72],
      bomber: [450, 4050, 21],
      cruiser: [900, 8100, 25],
    };
    const armed = Object.values(UNIT_DEFS)
      .filter((def) => def.id !== 'commander' && def.weapons.length > 0)
      .map((def) => def.id)
      .sort();
    expect(armed).toEqual(Object.keys(expected).sort());
    expect(Object.keys(COMBAT_UNIT_PRICES).sort()).toEqual(armed);
    for (const [id, [mass, energy, buildTime]] of Object.entries(expected)) {
      expect(UNIT_DEFS[id]!.cost.mass).toBe(mass);
      expect(UNIT_DEFS[id]!.cost.energy).toBe(energy);
      expect(UNIT_DEFS[id]!.buildTime).toBe(buildTime);
    }
    expect(UNIT_DEFS['engineer']!.cost).toEqual({ mass: 65, energy: 520 });
    expect(UNIT_DEFS['engineer']!.buildTime).toBe(9);
    expect(UNIT_DEFS['drone']!.cost).toEqual({ mass: 80, energy: 640 });
    expect(UNIT_DEFS['drone']!.buildTime).toBe(8);
    expect(UNIT_DEFS['transport2']!.cost).toEqual({ mass: 535, energy: 4815 });
    expect(UNIT_DEFS['commander']!.cost).toEqual({ mass: 0, energy: 0 });
    expect(UNIT_DEFS['commander']!.buildTime).toBe(1);

    const defences: Record<string, [number, number, number]> = {
      wall: [75, 600, 7],
      turret: [280, 2800, 35],
      coastal: [290, 2900, 31],
      aa: [320, 3200, 39],
      artillery: [520, 5720, 56],
      shield: [575, 6325, 35],
      wall2: [620, 5580, 35],
      coastal2: [1300, 11700, 56],
      turret2: [1200, 10800, 52],
      aa2: [1400, 12600, 60],
      shield2: [2050, 18450, 79],
      artillery2: [2150, 19350, 84],
    };
    const defenceDefs = Object.values(BUILDING_DEFS).filter(
      (def) => def.category === 'defence',
    );
    expect(defenceDefs.map((def) => def.id).sort()).toEqual(
      Object.keys(defences).sort(),
    );
    expect(Object.keys(DEFENCE_PRICES).sort()).toEqual(Object.keys(defences).sort());
    for (const [id, [mass, energy, buildTime]] of Object.entries(defences)) {
      expect(BUILDING_DEFS[id]!.cost.mass).toBe(mass);
      expect(BUILDING_DEFS[id]!.cost.energy).toBe(energy);
      expect(BUILDING_DEFS[id]!.buildTime).toBe(buildTime);
    }
  });

  it('retains cheap and expensive options within every combat tier', () => {
    expect(UNIT_DEFS['infantry']!.cost.mass).toBeLessThan(UNIT_DEFS['mortar']!.cost.mass * 0.6);
    expect(UNIT_DEFS['frigate']!.cost.mass).toBeGreaterThan(UNIT_DEFS['gunboat']!.cost.mass * 1.4);
    expect(UNIT_DEFS['apc']!.cost.mass).toBeLessThan(UNIT_DEFS['destroyer']!.cost.mass * 0.6);
    expect(UNIT_DEFS['bomber']!.cost.mass).toBeLessThan(UNIT_DEFS['heavy']!.cost.mass);
    expect(UNIT_DEFS['heavy']!.cost.mass).toBeLessThan(UNIT_DEFS['titan']!.cost.mass);
    expect(UNIT_DEFS['titan']!.cost.mass).toBeLessThan(UNIT_DEFS['behemoth']!.cost.mass);
    expect(BUILDING_DEFS['wall']!.cost.mass).toBeLessThan(BUILDING_DEFS['shield']!.cost.mass * 0.25);
    expect(BUILDING_DEFS['wall2']!.cost.mass).toBeLessThan(
      BUILDING_DEFS['artillery2']!.cost.mass * 0.5,
    );
  });

  it('uses readable gameplay projectile velocities for every weapon', () => {
    const checkTable = (
      defs: Record<
        string,
        {
          id: string;
          weapons: {
            projectile: string;
            speed: number;
            range: number;
            minRange?: number;
          }[];
        }
      >,
      table: Record<string, readonly number[]>,
    ): void => {
      const armed = Object.values(defs)
        .filter((def) => def.weapons.length > 0)
        .map((def) => def.id)
        .sort();
      expect(armed).toEqual(Object.keys(table).sort());
      for (const def of Object.values(defs)) {
        if (def.weapons.length === 0) continue;
        const speeds = table[def.id]!;
        expect(speeds, def.id).toHaveLength(def.weapons.length);
        for (let i = 0; i < speeds.length; i++) {
          const weapon = def.weapons[i]!;
          expect(weapon.speed, `${def.id}[${i}]`).toBe(speeds[i]);
          const speed = speeds[i]!;
          if (weapon.projectile === 'beam') {
            expect(speed).toBe(0);
            continue;
          }
          const indirect = (weapon.minRange ?? 0) > 0;
          if (weapon.projectile === 'missile') {
            expect(speed).toBeGreaterThanOrEqual(200);
            expect(speed).toBeLessThanOrEqual(320);
          } else if (weapon.projectile === 'bullet') {
            expect(speed).toBeGreaterThanOrEqual(260);
            expect(speed).toBeLessThanOrEqual(340);
          } else if (indirect) {
            // Indirect fire is deliberately slow so moving units can leave the
            // impact point during the flight.
            expect(speed).toBeGreaterThanOrEqual(40);
            expect(speed).toBeLessThanOrEqual(60);
          } else {
            expect(speed).toBeGreaterThanOrEqual(80);
            expect(speed).toBeLessThanOrEqual(380);
          }
          const flightTime = weapon.range / speed;
          if (indirect) {
            expect(flightTime, `${def.id}[${i}] flight time`).toBeGreaterThanOrEqual(1.1);
            expect(flightTime, `${def.id}[${i}] flight time`).toBeLessThanOrEqual(2);
          } else {
            expect(flightTime, `${def.id}[${i}] flight time`).toBeGreaterThanOrEqual(0.04);
            expect(flightTime, `${def.id}[${i}] flight time`).toBeLessThanOrEqual(1);
          }
        }
      }
    };
    checkTable(UNIT_DEFS, UNIT_WEAPON_SPEEDS);
    checkTable(BUILDING_DEFS, BUILDING_WEAPON_SPEEDS);

    expect(UNIT_WEAPON_SPEEDS['infantry']).toEqual([300]);
    expect(UNIT_WEAPON_SPEEDS['apc']).toEqual([280]);
    expect(UNIT_WEAPON_SPEEDS['tank']).toEqual([260, 300]);
    expect(UNIT_WEAPON_SPEEDS['artillery']).toEqual([48]);
    expect(UNIT_WEAPON_SPEEDS['mortar']).toEqual([42]);
    expect(UNIT_WEAPON_SPEEDS['fighter']).toEqual([280]);
    expect(BUILDING_WEAPON_SPEEDS['artillery']).toEqual([45]);
    expect(BUILDING_WEAPON_SPEEDS['artillery2']).toEqual([50]);
  });

  it('keeps artillery slow, low-splash and weaker in sustained DPS than direct fire', () => {
    const cycle = (weapon: { cooldown: number; burst: number; burstInterval: number }): number =>
      weapon.burst > 1
        ? weapon.cooldown + (weapon.burst - 1) * weapon.burstInterval
        : weapon.cooldown;
    const dps = (def: { weapons: { damage: number; cooldown: number; burst: number; burstInterval: number }[] }): number =>
      def.weapons.reduce((sum, w) => sum + (w.damage * w.burst) / cycle(w), 0);
    const family = [
      ['mortar', UNIT_DEFS['mortar']],
      ['longbow', UNIT_DEFS['artillery']],
      ['bastion', BUILDING_DEFS['artillery']],
      ['heavy', BUILDING_DEFS['artillery2']],
    ] as const;
    for (const [id, def] of family) {
      const weapon = def!.weapons[0]!;
      expect(weapon.projectile, id).toBe('shell');
      expect(weapon.minRange ?? 0, `${id}: needs counterplay inside minimum range`).toBeGreaterThan(0);
      expect(weapon.splash ?? 0, `${id}: splash is capped`).toBeLessThanOrEqual(9);
      const flightTime = weapon.range / weapon.speed;
      expect(flightTime, `${id}: slow shell`).toBeGreaterThanOrEqual(1.1);
      // A tank moving during the flight must leave the centre of the blast,
      // but the slower units still take partial damage from the same shot.
      const tankDodge = UNIT_DEFS['tank']!.speed * flightTime;
      expect(tankDodge, `${id}: tank leaves the centre`).toBeGreaterThan(weapon.splash! * 0.5);
      expect(tankDodge, `${id}: tank stays inside the blast`).toBeLessThan(weapon.splash!);
      // A scout at full speed should move beyond the blast radius.
      expect(UNIT_DEFS['scout']!.speed * flightTime, `${id}: scout dodges`).toBeGreaterThan(
        weapon.splash!,
      );
    }
    expect(dps(UNIT_DEFS['mortar']!)).toBeLessThan(dps(UNIT_DEFS['scout']!));
    expect(dps(UNIT_DEFS['artillery']!)).toBeLessThan(dps(UNIT_DEFS['tank']!));
    expect(dps(BUILDING_DEFS['artillery']!)).toBeLessThan(dps(BUILDING_DEFS['turret']!));
    expect(dps(BUILDING_DEFS['artillery2']!)).toBeLessThan(dps(BUILDING_DEFS['turret2']!));

    expect(UNIT_DEFS['mortar']!.weapons[0]).toMatchObject({
      damage: 55,
      cooldown: 5.5,
      splash: 5.5,
      speed: 42,
    });
    expect(UNIT_DEFS['artillery']!.weapons[0]).toMatchObject({
      damage: 90,
      cooldown: 7,
      splash: 6.5,
      speed: 48,
    });
    expect(BUILDING_DEFS['artillery']!.weapons[0]).toMatchObject({
      damage: 120,
      cooldown: 9,
      splash: 7,
      speed: 45,
    });
    expect(BUILDING_DEFS['artillery2']!.weapons[0]).toMatchObject({
      damage: 180,
      cooldown: 7.5,
      splash: 9,
      speed: 50,
    });
  });

  it('scales each T2 constructor’s build power with its full resource cost', () => {
    const pairs = [
      ['engineer', 'engineer2', 5.7],
      ['navalEngineer', 'navalEngineer2', 5.04],
    ] as const;
    for (const [t1Id, t2Id, expected] of pairs) {
      const t1 = UNIT_DEFS[t1Id]!;
      const t2 = UNIT_DEFS[t2Id]!;
      const t1Cost = t1.cost.mass + t1.cost.energy;
      const t2Cost = t2.cost.mass + t2.cost.energy;
      expect(t2.buildPower).toBe(expected);
      expect(t2.buildPower).toBeGreaterThan(t1.buildPower!);
      expect(t2.buildPower).toBeCloseTo(t1.buildPower! * (t2Cost / t1Cost), 2);
    }
    expect(UNIT_DEFS['engineer2']!.buildPower).toBeGreaterThan(UNIT_DEFS['commander']!.buildPower!);
    expect(UNIT_DEFS['navalEngineer2']!.buildPower).toBeGreaterThan(UNIT_DEFS['navalEngineer']!.buildPower!);
  });

  it('leaves no strictly dominated same-domain armed unit', () => {
    const cycle = (weapon: { cooldown: number; burst: number; burstInterval: number }): number =>
      weapon.burst > 1
        ? weapon.cooldown + (weapon.burst - 1) * weapon.burstInterval
        : weapon.cooldown;
    const armed = Object.values(UNIT_DEFS).filter(
      (def) => def.id !== 'commander' && def.weapons.length > 0,
    );
    const profile = (def: (typeof armed)[number]) => ({
      cost: def.cost.mass + def.cost.energy,
      mass: def.cost.mass,
      energy: def.cost.energy,
      time: def.buildTime,
      hp: def.hp,
      dps: def.weapons.reduce((sum, w) => sum + (w.damage * w.burst) / cycle(w), 0),
      range: Math.max(...def.weapons.map((w) => w.range)),
      speed: def.speed,
      vision: def.vision,
      targets: new Set(def.weapons.flatMap((w) => w.targets)),
    });
    for (const a of armed) {
      for (const b of armed) {
        if (a === b || a.domain !== b.domain) continue;
        const pa = profile(a);
        const pb = profile(b);
        if (![...pb.targets].every((target) => pa.targets.has(target))) continue;
        const noWorse =
          pa.mass <= pb.mass &&
          pa.energy <= pb.energy &&
          pa.cost <= pb.cost &&
          pa.time <= pb.time &&
          pa.hp >= pb.hp &&
          pa.dps >= pb.dps &&
          pa.range >= pb.range &&
          pa.speed >= pb.speed &&
          pa.vision >= pb.vision;
        const strict =
          pa.mass < pb.mass ||
          pa.energy < pb.energy ||
          pa.cost < pb.cost ||
          pa.time < pb.time ||
          pa.hp > pb.hp ||
          pa.dps > pb.dps ||
          pa.range > pb.range ||
          pa.speed > pb.speed ||
          pa.vision > pb.vision;
        expect(noWorse && strict, `${a.id} strictly dominates ${b.id}`).toBe(false);
      }
    }
  });

  it('keeps T2 energy ratios within the intended baseline contract', () => {
    expect(T2_STANDARD_ENERGY_RATIO).toBe(9);
    const economyRatios: Record<string, number> = {
      mex2: 9,
      power2: 9,
      storage2: 8,
      converter2: 10,
      tidal2: 9.2239,
    };
    for (const def of [...Object.values(UNIT_DEFS), ...Object.values(BUILDING_DEFS)]) {
      if (def.tier !== 2) continue;
      if ('category' in def && def.category === 'economy') {
        expect(def.cost.energy / def.cost.mass).toBeCloseTo(economyRatios[def.id]!, 3);
        continue;
      }
      expect(def.cost.energy / def.cost.mass).toBe(T2_STANDARD_ENERGY_RATIO);
    }
    expect(BUILDING_DEFS['storage2']!.energyIncome).toBe(4);
  });

  it('gives every T1 and T2 structure a unique model', () => {
    for (const tier of [1, 2] as const) {
      const defs = Object.values(BUILDING_DEFS).filter((def) => def.tier === tier);
      const signatures = defs.map((def) => modelContentKey(buildingModel(def.id)));
      expect(new Set(signatures).size).toBe(defs.length);
    }
  });

  it('gives every T1/T2 pair a distinct model on a centered plot', () => {
    for (const [t1, t2] of BUILDING_PAIRS) {
      const a = BUILDING_DEFS[t1];
      const b = BUILDING_DEFS[t2];
      const ma = buildingModel(t1);
      const mb = buildingModel(t2);
      const ra = ma.radius * ma.scale;
      const rb = mb.radius * mb.scale;
      expect(modelContentKey(ma)).not.toBe(modelContentKey(mb));
      expect(ra).toBeGreaterThan(0);
      expect(rb).toBeGreaterThan(0);
      expect(FOOTPRINTS[a!.footprint].length).toBeLessThanOrEqual(7);
      expect(FOOTPRINTS[b!.footprint].length).toBeLessThanOrEqual(7);
      if (t1 === 'mex') {
        expect(a!.footprint).toBe('single');
        expect(b!.footprint).toBe('single');
        expect(FOOTPRINTS[a!.footprint]).toHaveLength(1);
        expect(FOOTPRINTS[b!.footprint]).toHaveLength(1);
        expect(rb).toBeLessThanOrEqual(HEX_SIZE);
      }
    }
  });

  it('fills economy model plots at the requested one-tile and multi-cell sizes', () => {
    const effectiveRadius = (id: string): number => {
      const model = buildingModel(id);
      return model.radius * model.scale;
    };
    // Single-cell models use a shrink-only fit, so the reported radius is the
    // true bounding-sphere radius of the authored hull, not its AABB corner.
    expect(effectiveRadius('mex')).toBeCloseTo(1.02, 1);
    expect(effectiveRadius('power')).toBeCloseTo(1.02, 1);
    expect(effectiveRadius('converter')).toBeCloseTo(1.02, 1);
    expect(effectiveRadius('storage')).toBeCloseTo(1.5, 2);
    expect(effectiveRadius('power2')).toBeCloseTo(4.28, 1);
    expect(effectiveRadius('converter2')).toBeCloseTo(4.28, 1);
    expect(effectiveRadius('converter2')).toBeCloseTo(effectiveRadius('power2'), 2);
    expect(effectiveRadius('storage2')).toBeCloseTo(4.28, 1);
    expect(BUILDING_DEFS['mex']!.footprint).toBe('single');
    expect(BUILDING_DEFS['mex2']!.footprint).toBe('single');
    expect(BUILDING_DEFS['storage']!.footprint).toBe('single');
    expect(BUILDING_DEFS['factory']!.footprint).toBe('compact');
    expect(BUILDING_DEFS['factory2']!.footprint).toBe('compact');
    expect(BUILDING_DEFS['storage2']!.footprint).toBe('compact');
    expect(BUILDING_DEFS['gantry']!.footprint).toBe('compact');
    for (const id of ['radar', 'turret', 'aa', 'wall', 'shield', 'tidal', 'sonar', 'repairBuoy']) {
      expect(BUILDING_DEFS[id]!.footprint).toBe('single');
    }
    for (const id of ['artillery', 'coastal']) {
      expect(BUILDING_DEFS[id]!.footprint).toBe('compact');
    }
    for (const id of ['radar2', 'turret2', 'aa2', 'artillery2', 'shield2', 'coastal2']) {
      expect(BUILDING_DEFS[id]!.footprint).toBe('compact');
    }
    expect(BUILDING_DEFS['wall2']!.footprint).toBe('triple');
  });

  it('gates naval economy and repair structures to water', () => {
    expect(BUILDING_DEFS['tidal']!.requiredBuilderDomain).toBe('water');
    expect(BUILDING_DEFS['tidal2']!.requiredBuilderDomain).toBe('water');
    expect(BUILDING_DEFS['repairBuoy']!.repairAura?.hpPerSecond).toBeGreaterThan(0);
    expect(BUILDING_DEFS['repairDock']!.repairAura!.hpPerSecond).toBeGreaterThan(
      BUILDING_DEFS['repairBuoy']!.repairAura!.hpPerSecond,
    );
    expect(builderCanConstruct(BUILDING_DEFS['tidal']!, 1, 'water')).toBe(true);
    expect(builderCanConstruct(BUILDING_DEFS['tidal2']!, 1, 'water')).toBe(false);
    expect(builderCanConstruct(BUILDING_DEFS['tidal2']!, 2, 'water')).toBe(true);
    expect(builderCanConstruct(BUILDING_DEFS['tidal2']!, 2, 'ground')).toBe(false);
    expect(builderCanConstruct(BUILDING_DEFS['navalyard']!, 1, 'ground')).toBe(true);
    expect(builderCanConstruct(BUILDING_DEFS['navalyard2']!, 1, 'ground')).toBe(false);
    expect(builderCanConstruct(BUILDING_DEFS['navalyard2']!, 1, 'water')).toBe(true);
  });

  it('makes the T2 factory a strong T1-economy gate', () => {
    const t1 = BUILDING_DEFS['factory'];
    const t2 = BUILDING_DEFS['factory2'];
    expect(t2!.cost.mass).toBeGreaterThanOrEqual(t1!.cost.mass * 5);
    expect(t2!.cost.energy).toBeGreaterThanOrEqual(t1!.cost.energy * 5);
    expect(t2!.buildTime).toBeGreaterThanOrEqual(t1!.buildTime * 2.5);
    expect(t1!.buildTime).toBeGreaterThan(BUILDING_DEFS['power']!.buildTime);
    expect(BUILDING_DEFS['airpad']!.buildTime).toBe(BUILDING_DEFS['navalyard']!.buildTime);
  });

  it('opens only T2 factories to T1 engineers', () => {
    expect(requiredBuilderTier(BUILDING_DEFS['turret']!)).toBe(1);
    expect(requiredBuilderTier(BUILDING_DEFS['factory2']!)).toBe(1);
    expect(requiredBuilderTier(BUILDING_DEFS['airpad2']!)).toBe(1);
    expect(requiredBuilderTier(BUILDING_DEFS['navalyard2']!)).toBe(1);
    expect(requiredBuilderTier(BUILDING_DEFS['radar2']!)).toBe(2);
    expect(requiredBuilderTier(BUILDING_DEFS['turret2']!)).toBe(2);
    expect(requiredBuilderTier(BUILDING_DEFS['gantry']!)).toBe(2);
  });

  it('separates dedicated anti-air from ground vehicles', () => {
    const apc = UNIT_DEFS['apc']!.weapons.every((w) => !w.targets.includes('air'));
    const gunboat = UNIT_DEFS['gunboat']!.weapons.some((w) => w.targets.includes('air'));
    const aa = UNIT_DEFS['aa']!.weapons.every((w) => w.targets.length === 1 && w.targets[0] === 'air');
    const fighter = UNIT_DEFS['fighter']!.weapons.every((w) => w.targets.includes('air'));
    expect(apc).toBe(true);
    expect(gunboat).toBe(true);
    expect(aa).toBe(true);
    expect(fighter).toBe(true);
  });
});
