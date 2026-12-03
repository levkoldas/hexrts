import { describe, expect, it } from 'vitest';
import { BUILDING_DEFS, UNIT_DEFS } from '../src/sim/defs';
import { BUILD_RANGE } from '../src/sim/types';
import { MANUAL_HTML } from '../src/ui/manual';

describe('field manual content', () => {
  it('keeps the documented control sections and current limits', () => {
    for (const heading of [
      'CAMERA & SELECTION',
      'ORDERS',
      'ECONOMY',
      'WARFARE',
      'NETWORK',
      'UI PERFORMANCE',
    ]) {
      expect(MANUAL_HTML).toContain(`<h3>${heading}</h3>`);
    }
    for (const key of ['WASD', 'Q', 'E', 'F1', 'T', 'P', 'L', 'U', 'H', 'DEL', 'ALT+KEY']) {
      expect(MANUAL_HTML).toContain(`<kbd>${key}</kbd>`);
    }
    expect(MANUAL_HTML).toContain('Factory queues hold up to 256 orders');
    expect(MANUAL_HTML).toContain('Port Tenders build T1 water structures');
  });

  it('matches live economy, combat and support values', () => {
    const commander = UNIT_DEFS['commander']!;
    const infantry = UNIT_DEFS['infantry']!;
    const tank = UNIT_DEFS['tank']!;
    const artillery = UNIT_DEFS['artillery']!;
    const heavyArtillery = BUILDING_DEFS['artillery2']!;
    const radar = BUILDING_DEFS['radar']!;
    const radar2 = BUILDING_DEFS['radar2']!;
    const sonar = BUILDING_DEFS['sonar']!;
    const sonar2 = BUILDING_DEFS['sonar2']!;
    const converter = BUILDING_DEFS['converter']!;
    const converter2 = BUILDING_DEFS['converter2']!;
    expect(MANUAL_HTML).toContain(
      `${commander.massIncome} mass/s and ${commander.energyIncome} energy/s`,
    );
    expect(MANUAL_HTML).toContain(
      `${BUILDING_DEFS['mex']!.massIncome} mass/s and T2 extractors ${BUILDING_DEFS['mex2']!.massIncome} mass/s`,
    );
    expect(MANUAL_HTML).toContain(
      `${BUILDING_DEFS['power']!.energyIncome} energy/s at T1 and ${BUILDING_DEFS['power2']!.energyIncome} energy/s at T2`,
    );
    expect(MANUAL_HTML).toContain(
      `${converter.energyToMass!.massPerSecond} mass per ${converter.energyToMass!.energyPerSecond} energy/s`,
    );
    expect(MANUAL_HTML).toContain(
      `${converter2.energyToMass!.massPerSecond} mass per ${converter2.energyToMass!.energyPerSecond} energy/s`,
    );
    expect(MANUAL_HTML).toContain(
      `rifle squads are the cheap ${infantry.cost.mass} M massed line and fight at ${infantry.weapons[0]!.range} m, tanks at ${tank.weapons[0]!.range} m, mobile artillery at ${artillery.weapons[0]!.range} m, and heavy static artillery at ${heavyArtillery.weapons[0]!.range} m`,
    );
    expect(MANUAL_HTML).toContain(
      `${radar.radar!.range}/${radar2.radar!.range} m`,
    );
    expect(MANUAL_HTML).toContain(
      `${sonar.radar!.range}/${sonar2.radar!.range} m`,
    );
    expect(MANUAL_HTML).toContain(`${BUILD_RANGE} hexes of support range`);
    expect(MANUAL_HTML).toContain(`${commander.hp.toLocaleString('en-US')} HP`);
    expect(MANUAL_HTML).toContain(
      BUILDING_DEFS['factory']!.cost.energy.toLocaleString('en-US'),
    );
    expect(MANUAL_HTML).toContain(
      BUILDING_DEFS['airpad']!.cost.energy.toLocaleString('en-US'),
    );
  });
});
