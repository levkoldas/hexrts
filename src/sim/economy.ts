import { CONVERTER_MIN_POWER_FRACTION } from './defs';
import type { PlayerState } from './game';

export const BASE_MASS_CAP = 2500;
export const BASE_ENERGY_CAP = 5000;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/**
 * Incrementally maintained income/storage/converter totals plus the per-tick
 * steady-state pass and shared work-budget allocation.
 */
export class Economy {
  private readonly massIncome: Float64Array;
  private readonly energyIncome: Float64Array;
  private readonly energyUse: Float64Array;
  private readonly massCap: Float64Array;
  private readonly energyCap: Float64Array;
  private readonly converterEnergy: Float64Array;
  private readonly converterMass: Float64Array;
  private readonly demandMass: Float64Array;
  private readonly demandEnergy: Float64Array;
  private readonly fractions: Float64Array;

  constructor(playerCount: number) {
    this.massIncome = new Float64Array(playerCount);
    this.energyIncome = new Float64Array(playerCount);
    this.energyUse = new Float64Array(playerCount);
    this.massCap = new Float64Array(playerCount).fill(BASE_MASS_CAP);
    this.energyCap = new Float64Array(playerCount).fill(BASE_ENERGY_CAP);
    this.converterEnergy = new Float64Array(playerCount);
    this.converterMass = new Float64Array(playerCount);
    this.demandMass = new Float64Array(playerCount);
    this.demandEnergy = new Float64Array(playerCount);
    this.fractions = new Float64Array(playerCount);
  }

  update(
    players: readonly PlayerState[],
    dt: number,
    onLowPowerChange?: (player: PlayerState) => void,
  ): void {
    // Income, storage and upkeep aggregates are maintained incrementally on
    // entity create/activate/remove. The steady-state pass is player-only.
    for (const p of players) {
      if (p.defeated) continue;
      const id = p.id;
      const ei = this.energyIncome[id]!;
      const baseUse = this.energyUse[id]!;
      const convEnergy = this.converterEnergy[id]!;
      const convMass = this.converterMass[id]!;

      // Fabricators run only from net income above the base economy's power
      // draw. Stored energy is never spent on conversion, so they cannot cause
      // a brownout or keep running after the grid goes into deficit. They also
      // shut off completely when stored power reaches the 10% reserve floor.
      let conversionFraction = 0;
      if (
        convEnergy > 0 &&
        dt > 0 &&
        p.energy > this.energyCap[id]! * CONVERTER_MIN_POWER_FRACTION
      ) {
        const surplus = ei * dt - baseUse * dt;
        conversionFraction = surplus > 0 ? clamp(surplus / (convEnergy * dt), 0, 1) : 0;
      }
      const convertedMass = convMass * conversionFraction;
      const usedEnergy = baseUse + convEnergy * conversionFraction;
      const mi = this.massIncome[id]! + convertedMass;
      p.incomeMass = mi;
      p.incomeEnergy = ei;
      p.upkeepEnergy = usedEnergy;
      p.massCap = this.massCap[id]!;
      p.energyCap = this.energyCap[id]!;
      if (dt > 0) {
        p.mass = Math.min(p.massCap, p.mass + mi * dt);
        p.stats.massGathered += mi * dt;
        const wasLowPower = p.lowPower;
        // Net the income and draw in one pass. Subtracting after capping the
        // income would spend stored power whenever the reserve was full, even
        // when net income alone covered the converter's draw.
        const nextEnergy = p.energy + ei * dt - usedEnergy * dt;
        if (nextEnergy < 0) {
          p.energy = 0;
          p.lowPower = true;
        } else {
          p.energy = Math.min(p.energyCap, nextEnergy);
          p.lowPower = false;
        }
        if (p.lowPower !== wasLowPower) onLowPowerChange?.(p);
        p.mass = clamp(p.mass, 0, p.massCap);
        p.energy = clamp(p.energy, 0, p.energyCap);
      }
    }
  }

  adjustUnit(owner: number, def: { massIncome?: number; energyIncome?: number }, sign: 1 | -1): void {
    if (owner < 0 || owner >= this.massIncome.length) return;
    if (def.massIncome) this.massIncome[owner]! += def.massIncome * sign;
    if (def.energyIncome) this.energyIncome[owner]! += def.energyIncome * sign;
  }

  adjustBuilding(
    owner: number,
    def: {
      massIncome?: number;
      energyIncome?: number;
      energyUse?: number;
      storage?: number;
      energyToMass?: { energyPerSecond: number; massPerSecond: number };
    },
    sign: 1 | -1,
  ): void {
    if (owner < 0 || owner >= this.massIncome.length) return;
    // Mass income is a flat per-structure rate. Deposit richness is map
    // metadata/path-cost information, not a second income multiplier: a T1
    // extractor must stay at its stated 2 M/s on every deposit.
    if (def.massIncome) this.massIncome[owner]! += def.massIncome * sign;
    if (def.energyIncome) this.energyIncome[owner]! += def.energyIncome * sign;
    if (def.energyUse) this.energyUse[owner]! += def.energyUse * sign;
    if (def.storage) {
      this.massCap[owner]! += def.storage * sign;
      this.energyCap[owner]! += def.storage * sign;
    }
    if (def.energyToMass) {
      this.converterEnergy[owner]! += def.energyToMass.energyPerSecond * sign;
      this.converterMass[owner]! += def.energyToMass.massPerSecond * sign;
    }
  }

  resetWorkDemand(): void {
    this.demandMass.fill(0);
    this.demandEnergy.fill(0);
  }

  addWorkDemand(owner: number, mass: number, energy: number): void {
    if (owner < 0 || owner >= this.demandMass.length) return;
    this.demandMass[owner]! += mass;
    this.demandEnergy[owner]! += energy;
  }

  removeWorkDemand(owner: number, mass: number, energy: number): void {
    if (owner < 0 || owner >= this.demandMass.length) return;
    this.demandMass[owner] = Math.max(0, this.demandMass[owner]! - mass);
    this.demandEnergy[owner] = Math.max(0, this.demandEnergy[owner]! - energy);
  }

  resetWorkFractions(players: readonly PlayerState[]): void {
    for (const p of players) {
      if (!p.defeated) p.workFraction = 1;
    }
  }

  allocateWork(players: readonly PlayerState[]): void {
    this.fractions.fill(0);
    for (const p of players) {
      const id = p.id;
      let affordable = 1;
      if (this.demandMass[id]! > 0) affordable = Math.min(affordable, p.mass / this.demandMass[id]!);
      if (this.demandEnergy[id]! > 0) {
        affordable = Math.min(affordable, p.energy / this.demandEnergy[id]!);
      }
      this.fractions[id] = clamp(affordable, 0, 1);
      p.workFraction = this.fractions[id]!;
    }
  }

  fractionAt(owner: number): number {
    return this.fractions[owner] ?? 0;
  }

  demandMassAt(owner: number): number {
    return this.demandMass[owner] ?? 0;
  }

  demandEnergyAt(owner: number): number {
    return this.demandEnergy[owner] ?? 0;
  }
}
