import type { Entity } from './sim/ecs';
import type { Game } from './sim/game';
import type { Command, PlayerCommand } from './sim/types';
import type { SceneRenderer } from './render/renderer';
import type { LockstepSession } from './net/lockstep';
import {
  MAX_BUILDING_LIST,
  MAX_CARGO_LIST,
  MAX_ENTITY_LIST,
  MAX_TRANSPORT_LIST,
  sanitizeCommand,
} from './net/protocol';
import type { SelectionModel } from './selection';

function chunks<T>(values: readonly T[], size: number): T[][] {
  if (values.length <= size) return [values.slice()];
  const out: T[][] = [];
  for (let index = 0; index < values.length; index += size) {
    out.push(values.slice(index, index + size));
  }
  return out;
}

/**
 * Preserve an arbitrarily large selection across protocol-sized commands.
 * Chunks are disjoint, so each part keeps the original queue/replace semantics.
 */
export function splitOrderCommand(cmd: Command): Command[] {
  switch (cmd.t) {
    case 'move':
    case 'patrol':
    case 'attack': {
      const parts = chunks(cmd.units, MAX_ENTITY_LIST);
      if (parts.length <= 1) return [cmd];
      return parts.map((units) => ({ ...cmd, units }));
    }
    case 'stop': {
      const parts = chunks(cmd.units, MAX_ENTITY_LIST);
      return parts.map((units) => ({ t: 'stop', units }));
    }
    case 'assist':
    case 'repair': {
      const parts = chunks(cmd.builders, MAX_ENTITY_LIST);
      return parts.map((builders) => ({ ...cmd, builders }));
    }
    case 'selfDestruct': {
      return chunks(cmd.buildings, MAX_BUILDING_LIST).map((buildings) => ({
        t: 'selfDestruct',
        buildings,
      }));
    }
    case 'build': {
      const parts = chunks(cmd.builders, MAX_ENTITY_LIST);
      if (parts.length <= 1) return [cmd];
      return parts.map((builders) => ({ ...cmd, builders }));
    }
    case 'produce': {
      return chunks(cmd.buildings, MAX_BUILDING_LIST).map((buildings) => ({
        ...cmd,
        buildings,
      }));
    }
    case 'load': {
      const transportParts = chunks(cmd.transports, MAX_TRANSPORT_LIST);
      const cargoParts = chunks(cmd.units, MAX_CARGO_LIST);
      if (transportParts.length <= 1 && cargoParts.length <= 1) return [cmd];
      const out: Command[] = [];
      for (const transports of transportParts) {
        for (let cargoIndex = 0; cargoIndex < cargoParts.length; cargoIndex++) {
          // The first cargo chunk replaces each transport's existing orders;
          // later chunks append additional loads to that same transport group.
          out.push({
            ...cmd,
            transports,
            units: cargoParts[cargoIndex]!,
            ...(cargoIndex > 0 || cmd.queue ? { queue: true } : {}),
          });
        }
      }
      return out;
    }
    case 'unload': {
      return chunks(cmd.transports, MAX_TRANSPORT_LIST).map((transports) => ({
        ...cmd,
        transports,
      }));
    }
    case 'rally': {
      return chunks(cmd.buildings, MAX_BUILDING_LIST).map((buildings) => ({
        ...cmd,
        buildings,
      }));
    }
    case 'clearProduction': {
      return chunks(cmd.buildings, MAX_BUILDING_LIST).map((buildings) => ({
        t: 'clearProduction',
        buildings,
      }));
    }
    case 'cancelProduction':
      return [cmd];
    case 'setRepeat': {
      return chunks(cmd.buildings, MAX_BUILDING_LIST).map((buildings) => ({
        t: 'setRepeat',
        buildings,
        enabled: cmd.enabled,
      }));
    }
    case 'toggleWork': {
      const units = cmd.units ? chunks(cmd.units, MAX_ENTITY_LIST) : [];
      const buildings = cmd.buildings ? chunks(cmd.buildings, MAX_BUILDING_LIST) : [];
      if (units.length <= 1 && buildings.length <= 1) return [cmd];
      const out: Command[] = [];
      for (const part of units) out.push({ t: 'toggleWork', units: part });
      for (const part of buildings) out.push({ t: 'toggleWork', buildings: part });
      return out;
    }
    default:
      return [cmd];
  }
}

export interface OrderHost {
  game: () => Game | null;
  renderer: () => SceneRenderer | null;
  lockstep: () => LockstepSession | null;
  active: () => boolean;
  paused: () => boolean;
}

/** Queues local commands and resolves context/right-click orders. */
export class OrderController {
  private pending: PlayerCommand[] = [];

  constructor(
    private readonly selection: SelectionModel,
    private readonly host: OrderHost,
  ) {}

  reset(): void {
    this.pending.length = 0;
  }

  takePending(): PlayerCommand[] {
    const commands = this.pending;
    this.pending = [];
    return commands;
  }

  issue(cmd: Command): void {
    const game = this.host.game();
    if (!game || !this.host.active() || this.host.paused() || game.gameOver) return;
    const lockstep = this.host.lockstep();
    for (const part of splitOrderCommand(cmd)) {
      if (lockstep) {
        lockstep.queueCommand(part);
        continue;
      }
      const command = sanitizeCommand(part);
      if (command) this.pending.push({ player: game.localPlayer, cmd: command });
    }
  }

  stopSelected(): void {
    const game = this.host.game();
    if (!game) return;
    const units = this.selection.roles().units;
    if (units.length) this.issue({ t: 'stop', units });
  }

  minimapOrder(x: number, z: number): void {
    const game = this.host.game();
    if (!game || this.host.paused() || game.gameOver) return;
    const cell = game.map.worldToCell(x, z);
    if (cell < 0) return;
    this.contextOrder(cell, 0, false);
  }

  contextOrder(cell: number, target: Entity, queue: boolean): void {
    const game = this.host.game();
    if (!game || !this.host.active() || this.host.paused() || game.gameOver) return;
    const local = game.localPlayer;
    const player = game.players[local];
    if (!player) return;
    const renderer = this.host.renderer();
    const roles = this.selection.roles();
    const { units, builders, factories } = roles;
    const targetOwner = target ? game.getOwner(target) : -1;
    const targetValid = target !== 0 && game.isAlive(target);

    if (targetValid && targetOwner >= 0 && targetOwner !== local && game.isEnemy(local, targetOwner)) {
      const attackers = units.filter((e) => {
        const u = game.getUnit(e);
        return u && u.def.weapons.length > 0;
      });
      if (attackers.length) {
        this.issue({ t: 'attack', units: attackers, target, queue });
        const tr = game.getTransform(target);
        if (tr) renderer?.ping(tr.x, tr.z, 0xe37383);
      }
      return;
    }

    if (targetValid && targetOwner === local) {
      const health = game.getHealth(target);
      const building = game.getBuilding(target);
      const targetUnit = game.getUnit(target);
      const transports = units.filter(
        (e) => (game.getUnit(e)?.def.transportCapacity ?? 0) > 0,
      );
      if (
        transports.length &&
        targetUnit &&
        !targetUnit.transport &&
        !targetUnit.def.transportCapacity &&
        targetUnit.def.domain === 'ground' &&
        targetUnit.def.transportable !== false
      ) {
        this.issue({ t: 'load', transports, units: [target], queue });
        const tr = game.getTransform(target);
        if (tr) renderer?.ping(tr.x, tr.z, 0x3f8aa3);
        return;
      }
      if (builders.length && targetUnit?.canBuild) {
        this.issue({ t: 'assist', builders, target, queue });
        const tr = game.getTransform(target);
        if (tr) renderer?.ping(tr.x, tr.z, 0x6fb6cf);
        return;
      }
      if (builders.length && (!building || building.active) && health && health.hp < health.maxHp) {
        this.issue({ t: 'repair', builders, target, queue });
        const tr = game.getTransform(target);
        if (tr) renderer?.ping(tr.x, tr.z, 0x6fb6cf);
        return;
      }
      if (
        builders.length &&
        building &&
        (!building.active || building.def?.production)
      ) {
        this.issue({ t: 'assist', builders, target, queue });
        const tr = game.getTransform(target);
        if (tr) renderer?.ping(tr.x, tr.z, 0x6fb6cf);
        return;
      }
    }

    let orderCell = cell;
    if (orderCell < 0 && targetValid) orderCell = game.getCell(target);
    if (orderCell < 0) return;

    const extractorGroups = builders.length
      ? game.extractorBuildGroups(builders, orderCell, local)
      : [];
    if (extractorGroups.length) {
      for (const group of extractorGroups) {
        this.issue({
          t: 'build',
          builders: group.builders,
          defId: group.defId,
          cell: orderCell,
          queue,
        });
      }
      renderer?.ping(
        game.map.centerX(orderCell),
        game.map.centerZ(orderCell),
        0x6fb6cf,
      );
      return;
    }

    if (units.length) {
      this.issue({ t: 'move', units, cell: orderCell, queue });
      renderer?.ping(game.map.centerX(orderCell), game.map.centerZ(orderCell), 0x6fb6cf);
      return;
    }
    if (factories.length) {
      this.issue({ t: 'rally', buildings: factories, cell: orderCell });
      renderer?.ping(game.map.centerX(orderCell), game.map.centerZ(orderCell), 0x6fb6cf);
    }
  }
}
