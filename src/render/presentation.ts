import { lerp } from '../core/hex';
import type { Transform } from '../sim/components';
import type { Entity } from '../sim/ecs';

export interface PresentationPosition {
  x: number;
  y: number;
  z: number;
}

/**
 * The single source of truth for where a unit/building is drawn between fixed
 * simulation ticks. Renderer picking and Canvas2D overlays must use this too;
 * using the raw simulation transform makes clicks and bars disagree with the
 * interpolated 3D model while units are moving.
 */
export function presentationPosition(
  entity: Entity,
  transform: Transform,
  alpha: number,
  time: number,
  isAir: boolean,
  out: PresentationPosition,
): PresentationPosition {
  out.x = lerp(transform.px, transform.x, alpha);
  out.y = lerp(transform.py, transform.y, alpha);
  out.z = lerp(transform.pz, transform.z, alpha);
  if (isAir) out.y += Math.sin(time * 2.1 + (entity & 255) * 0.7) * 0.22;
  return out;
}
