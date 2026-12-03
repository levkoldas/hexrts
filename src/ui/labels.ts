import type { Domain } from '../sim/defs';

export function domainLabel(domain: Domain): string {
  return domain === 'air' ? 'AIR' : domain === 'water' ? 'SEA' : 'LAND';
}
