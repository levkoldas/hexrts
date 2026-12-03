import { offsetDistance } from '../src/core/hex';
import type { BufferGeometry } from 'three';
import type { Entity } from '../src/sim/ecs';
import { Game } from '../src/sim/game';
import { BUILDING_DEFS } from '../src/sim/defs';
import type { Command, MatchConfig, PlayerCommand } from '../src/sim/types';
import type { ModelDef } from '../src/render/models';

/** Stable, compact content fingerprint for model uniqueness assertions. */
export function modelContentKey(model: ModelDef): string {
  const geometryKey = (geometry: BufferGeometry | undefined): string => {
    if (!geometry) return '';
    let hash = 0x811c9dc5;
    const mix = (value: number): void => {
      hash = Math.imul(hash ^ (value >>> 0), 16777619);
    };
    const position = geometry.getAttribute('position');
    for (let i = 0; i < position.count; i++) {
      mix(Math.round(position.getX(i) * 4096));
      mix(Math.round(position.getY(i) * 4096));
      mix(Math.round(position.getZ(i) * 4096));
    }
    const index = geometry.getIndex();
    if (index) for (let i = 0; i < index.count; i++) mix(index.getX(i));
    return `${position.count}:${index?.count ?? 0}:${hash >>> 0}`;
  };
  return [
    model.scale,
    model.turretOffset ? `${model.turretOffset.x},${model.turretOffset.y},${model.turretOffset.z}` : '',
    ...Object.entries(model.hull).map(([part, geometry]) => `${part}:${geometryKey(geometry)}`),
    ...Object.entries(model.turret ?? {}).map(
      ([part, geometry]) => `turret-${part}:${geometryKey(geometry)}`,
    ),
    `foundation:${geometryKey(model.foundation)}`,
  ].join('|');
}

export function passiveGame(seed = 4242, width = 128, height = 128): Game {
  const config: MatchConfig = {
    seed,
    localPlayer: 0,
    width,
    height,
    players: [
      { name: 'ALPHA', team: 0, isBot: false },
      { name: 'BETA', team: 1, isBot: false },
    ],
  };
  return new Game(config);
}

export function command(game: Game, player: number, cmd: Command): void {
  game.step([{ player, cmd } as PlayerCommand]);
}

export function ownUnits(game: Game, player = 0): Entity[] {
  return game.units.filter((e) => game.getOwner(e) === player);
}

export function ownBuildings(game: Game, player = 0): Entity[] {
  return game.buildings.filter((e) => game.getOwner(e) === player);
}

export function commander(game: Game, player = 0): Entity {
  const unit = ownUnits(game, player).find((e) => game.getUnit(e)?.def.id === 'commander');
  if (!unit) throw new Error(`no commander for player ${player}`);
  return unit;
}

export function engineer(game: Game, player = 0): Entity | undefined {
  return ownUnits(game, player).find((e) => game.getUnit(e)?.def.id === 'engineer');
}

interface BuilderSpawnSeam {
  createUnit(player: number, defId: string, cell: number): Entity;
  createBuilding(player: number, defId: string, anchor: number, complete: boolean): Entity;
}

/** Test-only access to deterministic spawn primitives, used to set up combat. */
export function spawn(game: Game): BuilderSpawnSeam {
  return game as unknown as BuilderSpawnSeam;
}

/** Kill an entity through the simulation damage path. */
export function kill(game: Game, entity: Entity, attacker = -1): void {
  (game as unknown as {
    applyDamage(target: Entity, amount: number, attacker: number): void;
  }).applyDamage(entity, 1e9, attacker);
}

/** Remove unit sight so isolated construction/economy tests do not auto-fight. */
export function silenceUnitVision(game: Game): void {
  const seam = game as unknown as {
    refreshVision(e: Entity): void;
    updateVisibility(): void;
  };
  for (const e of game.units) {
    const u = game.getUnit(e);
    if (!u) continue;
    u.vision = 0;
    seam.refreshVision(e);
  }
  seam.updateVisibility();
}

export function findAnchor(
  game: Game,
  defId: string,
  center: number,
  maxRadius = 28,
): number {
  const def = BUILDING_DEFS[defId];
  if (!def) return -1;
  const col = game.map.colOf(center);
  const row = game.map.rowOf(center);
  let best = -1;
  let bestDistance = Infinity;
  for (let cell = 0; cell < game.map.cellCount; cell++) {
    const distance = offsetDistance(
      col,
      row,
      game.map.colOf(cell),
      game.map.rowOf(cell),
    );
    if (distance < 1 || distance > maxRadius) continue;
    if (
      distance > bestDistance ||
      (distance === bestDistance && best >= 0 && cell > best)
    ) {
      continue;
    }
    if (def.id === 'mex' && game.map.mass[cell]! <= 0) continue;
    if (!game.checkPlacement(defId, cell).ok) continue;
    bestDistance = distance;
    best = cell;
  }
  return best;
}

export function freeGroundCells(
  game: Game,
  center: number,
  minDist = 6,
  maxDist = 40,
): number[] {
  const cx = game.map.centerX(center);
  const cz = game.map.centerZ(center);
  const cells: number[] = [];
  for (let cell = 0; cell < game.map.cellCount; cell++) {
    const d = Math.hypot(game.map.centerX(cell) - cx, game.map.centerZ(cell) - cz);
    if (d < minDist || d > maxDist) continue;
    if (game.isCellFree(cell)) cells.push(cell);
  }
  return cells.sort((a, b) => a - b);
}

export function advanceUntil(
  game: Game,
  predicate: () => boolean,
  maxTicks: number,
): boolean {
  for (let i = 0; i < maxTicks; i++) {
    if (predicate()) return true;
    game.step([]);
  }
  return predicate();
}
