import type { Entity } from './ecs';
import type { ProjectileKind } from './defs';

export const TICK_RATE = 30;
export const TICK_DT = 1 / TICK_RATE;
/** Constructor support range in hexes for build, repair and assist work. */
export const BUILD_RANGE = 6;

export type Difficulty = 'easy' | 'normal' | 'hard';

export interface PlayerSetup {
  name: string;
  team: number;
  isBot: boolean;
  difficulty?: Difficulty;
}

export interface MatchConfig {
  seed: number;
  players: PlayerSetup[];
  localPlayer: number;
  width?: number;
  height?: number;
  /** Periodic desync checksums. Disable for local single-player matches. */
  checksums?: boolean;
}

export interface PlayerCommand {
  player: number;
  cmd: Command;
}

export type Command =
  | { t: 'move'; units: Entity[]; cell: number; attackMove?: boolean; queue?: boolean }
  | { t: 'patrol'; units: Entity[]; cell: number; queue?: boolean }
  | { t: 'attack'; units: Entity[]; target: Entity; queue?: boolean }
  | { t: 'stop'; units: Entity[] }
  | {
      t: 'build';
      builders: Entity[];
      defId: string;
      cell: number;
      queue?: boolean;
      /** Area queuing: allow unstarted plans over unit-occupied cells. */
      ignoreUnits?: boolean;
    }
  | { t: 'assist'; builders: Entity[]; target: Entity; queue?: boolean }
  | { t: 'repair'; builders: Entity[]; target: Entity; queue?: boolean }
  | { t: 'load'; transports: Entity[]; units: Entity[]; queue?: boolean }
  | { t: 'unload'; transports: Entity[]; cell: number; queue?: boolean }
  | { t: 'selfDestruct'; buildings: Entity[] }
  | { t: 'toggleWork'; units?: Entity[]; buildings?: Entity[] }
  | { t: 'produce'; buildings: Entity[]; defId: string; count?: number }
  | { t: 'cancelProduction'; building: Entity; index: number }
  | { t: 'clearProduction'; buildings: Entity[] }
  | { t: 'setRepeat'; buildings: Entity[]; enabled: boolean }
  | { t: 'rally'; buildings: Entity[]; cell: number };

export type SimEvent =
  | {
      type: 'shot';
      kind: ProjectileKind;
      player: number;
      x: number;
      y: number;
      z: number;
      ex: number;
      ey: number;
      ez: number;
    }
  | {
      type: 'impact';
      x: number;
      y: number;
      z: number;
      radius: number;
      water: boolean;
      player: number;
      entity?: Entity;
    }
  | {
      type: 'death';
      x: number;
      y: number;
      z: number;
      defId: string;
      building: boolean;
      player: number;
      killer: number;
      /** Entity handle while the event is emitted synchronously. */
      entity?: Entity;
    }
  | { type: 'underAttack'; player: number; x: number; z: number }
  | {
      type: 'buildComplete';
      x: number;
      y: number;
      z: number;
      defId: string;
      player: number;
      entity?: Entity;
    }
  | { type: 'playerDefeated'; player: number }
  | { type: 'gameOver'; winnerTeam: number };

export interface PlayerStats {
  kills: number;
  unitsBuilt: number;
  buildingsBuilt: number;
  massGathered: number;
}

/** Last-known enemy position from radar; not a targeting-visible entity. */
export interface RadarContact {
  entity: Entity;
  x: number;
  y: number;
  z: number;
  building: boolean;
  lastSeen: number;
}
