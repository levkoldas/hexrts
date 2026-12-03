/**
 * Pointy-top hex grid, odd-r offset storage.
 * Offset (col,row) is used for storage and UI. Axial/cube math is used for
 * distance, rings and line drawing (Red Blob Games convention).
 */
export const SQRT3 = Math.sqrt(3);
const TWO_PI = Math.PI * 2;

/** Axial neighbor deltas (pointy-top). */
export const AXIAL_DIRS: readonly { q: number; r: number }[] = [
  { q: 1, r: 0 },
  { q: 1, r: -1 },
  { q: 0, r: -1 },
  { q: -1, r: 0 },
  { q: -1, r: 1 },
  { q: 0, r: 1 },
];



interface OffsetHex {
  col: number;
  row: number;
}
interface AxialHex {
  q: number;
  r: number;
}
export function offsetToAxial(col: number, row: number): AxialHex {
  return { q: col - ((row - (row & 1)) >> 1), r: row };
}

export function axialToOffset(q: number, r: number): OffsetHex {
  return { col: q + ((r - (r & 1)) >> 1), row: r };
}

/** Allocation-free offset→axial Q conversion for hot grid loops. */
export function offsetToAxialQ(col: number, row: number): number {
  return col - ((row - (row & 1)) >> 1);
}

/** Allocation-free axial→offset column conversion for hot grid loops. */
export function axialToOffsetCol(q: number, r: number): number {
  return q + ((r - (r & 1)) >> 1);
}

export function axialDistance(aq: number, ar: number, bq: number, br: number): number {
  const dq = aq - bq;
  const dr = ar - br;
  const ds = -dq - dr;
  return (Math.abs(dq) + Math.abs(dr) + Math.abs(ds)) >> 1;
}

export function offsetDistance(
  ac: number,
  ar: number,
  bc: number,
  br: number,
): number {
  // Inlined axial conversion. This is called in group slot matching, approach
  // searches and failed-path invalidation; avoid two short-lived objects per
  // distance check.
  const aq = ac - ((ar - (ar & 1)) >> 1);
  const bq = bc - ((br - (br & 1)) >> 1);
  const dq = aq - bq;
  const dr = ar - br;
  const ds = -dq - dr;
  return (Math.abs(dq) + Math.abs(dr) + Math.abs(ds)) >> 1;
}

export function hexCenterXZ(
  col: number,
  row: number,
  size: number,
): { x: number; z: number } {
  const { q, r } = offsetToAxial(col, row);
  return {
    x: size * SQRT3 * (q + r / 2),
    z: size * 1.5 * r,
  };
}

/** Hex ring at `radius` around an axial center. */
export function axialRing(cq: number, cr: number, radius: number): AxialHex[] {
  if (radius <= 0) return [{ q: cq, r: cr }];
  const out: AxialHex[] = [];
  let q = cq + AXIAL_DIRS[4]!.q * radius;
  let r = cr + AXIAL_DIRS[4]!.r * radius;
  for (let dir = 0; dir < 6; dir++) {
    for (let step = 0; step < radius; step++) {
      out.push({ q, r });
      q += AXIAL_DIRS[dir]!.q;
      r += AXIAL_DIRS[dir]!.r;
    }
  }
  return out;
}

/** Corner position for a pointy-top hex. */
export function hexCornerOffset(i: number, size: number): { x: number; z: number } {
  const angle = (Math.PI / 180) * (60 * i - 30);
  return { x: Math.cos(angle) * size, z: Math.sin(angle) * size };
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** Shortest-arc angle interpolation. */
export function lerpAngle(a: number, b: number, t: number): number {
  return a + angleDelta(a, b) * t;
}

export function angleDelta(from: number, to: number): number {
  let d = to - from;
  if (d > Math.PI || d < -Math.PI) {
    d %= TWO_PI;
    if (d > Math.PI) d -= TWO_PI;
    else if (d < -Math.PI) d += TWO_PI;
  }
  return d;
}
