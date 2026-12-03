import {
  Box3,
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  Color,
  ConeGeometry,
  CylinderGeometry,
  IcosahedronGeometry,
  Euler,
  Matrix4,
  TorusGeometry,
  Uint8BufferAttribute,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { axialToOffset, hexCenterXZ, SQRT3 } from '../core/hex';
import { BUILDING_DEFS, BUILDING_YAW, UNIT_DEFS } from '../sim/defs';
import { FOOTPRINTS } from '../sim/footprints';
import { HEX_SIZE } from '../sim/map';

type PartMat = 'body' | 'team' | 'dark' | 'accent' | 'glass' | 'glow';
export type RenderPart = 'base' | 'team' | 'emissive';

/** Source colors shared by model vertex tinting and the base materials. */
const PART_COLORS: Record<PartMat, number> = {
  body: 0x59634f,
  team: 0xffffff,
  dark: 0x242b2d,
  accent: 0xd29a45,
  glass: 0x6ee7ff,
  glow: 0xffd08a,
};

type PartGeometryMap = Partial<Record<RenderPart, BufferGeometry | undefined>>;

export interface ModelDef {
  hull: PartGeometryMap;
  turret?: PartGeometryMap;
  turretOffset?: { x: number; y: number; z: number };
  /** Grid-aligned hex-cell platform for structures; rendered with the hull. */
  foundation?: BufferGeometry;
  /** World-space height of the finished foundation top above the ground. */
  foundationHeight?: number;
  scale: number;
  radius: number;
  shadowRadius: number;
  height: number;
  /** Hull-only local Z extent, used to fit unit footprints. */
  sizeZ: number;
  /** Hull-only local centre and breadth; shadows must not inherit turret barrels. */
  hullCenterZ: number;
  hullHalfX: number;
}

class Builder {
  parts: Record<PartMat, BufferGeometry[]> = {
    body: [],
    team: [],
    dark: [],
    accent: [],
    glass: [],
    glow: [],
  };

  add(
    geo: BufferGeometry,
    mat: PartMat,
    x = 0,
    y = 0,
    z = 0,
    rx = 0,
    ry = 0,
    rz = 0,
  ): this {
    const m = new Matrix4()
      .makeTranslation(x, y, z)
      .multiply(new Matrix4().makeRotationFromEuler(new Euler(rx, ry, rz)));
    geo.applyMatrix4(m);
    // Keep primitives indexed: merging indexed geometry avoids expanding boxes
    // and cylinders into duplicated vertices, and BatchedMesh can share an
    // index buffer when given a non-zero maxIndexCount.
    if (!geo.index) {
      const count = geo.getAttribute('position').count;
      const index = count > 65535 ? new Uint32Array(count) : new Uint16Array(count);
      for (let i = 0; i < count; i++) index[i] = i;
      geo.setIndex(new BufferAttribute(index, 1));
    }
    this.parts[mat].push(geo);
    return this;
  }

  build(): PartGeometryMap {
    const tint = (geo: BufferGeometry, mat: PartMat): BufferGeometry => {
      const color = new Color(PART_COLORS[mat]);
      const count = geo.getAttribute('position').count;
      // Normalized bytes are enough for authored part tints and save 9 B per
      // vertex versus float RGB.
      const colors = new Uint8Array(count * 3);
      const r = Math.round(color.r * 255);
      const g = Math.round(color.g * 255);
      const b = Math.round(color.b * 255);
      for (let i = 0; i < count; i++) {
        colors[i * 3] = r;
        colors[i * 3 + 1] = g;
        colors[i * 3 + 2] = b;
      }
      geo.setAttribute('color', new Uint8BufferAttribute(colors, 3, true));
      return geo;
    };
    const mergeColored = (mats: PartMat[]): BufferGeometry | undefined => {
      const list: BufferGeometry[] = [];
      for (const mat of mats) for (const geo of this.parts[mat]) list.push(tint(geo, mat));
      return list.length ? mergeGeometries(list, false) ?? undefined : undefined;
    };
    const out: PartGeometryMap = {};
    const base = mergeColored(['body', 'dark', 'accent']);
    if (base) out.base = base;
    if (this.parts.team.length) {
      const team = mergeGeometries(this.parts.team, false);
      if (team) {
        // Keep the UV layout: plan ghosts batch team/emissive parts together
        // with base geometry, and BatchedMesh requires identical attributes.
        out.team = tint(team, 'team');
      }
    }
    const emissive = mergeColored(['glass', 'glow']);
    if (emissive) {
      out.emissive = emissive;
    }
    return out;
  }
}

function box(w: number, h: number, d: number): BufferGeometry {
  return new BoxGeometry(w, h, d);
}
function cyl(rTop: number, rBottom: number, h: number, seg = 6): BufferGeometry {
  // A six-sided cylinder is authored flat-top; BUILDING_YAW turns structures
  // (and their foundations) back into the terrain's pointy-top orientation.
  return new CylinderGeometry(rTop, rBottom, h, seg, 1, false, seg === 6 ? Math.PI / 6 : 0);
}
function cone(r: number, h: number, seg = 6): BufferGeometry {
  return new ConeGeometry(r, h, seg, 1, false, seg === 6 ? Math.PI / 6 : 0);
}
function ico(r: number, detail = 0): BufferGeometry {
  return new IcosahedronGeometry(r, detail);
}
function torus(r: number, tube: number): BufferGeometry {
  return new TorusGeometry(r, tube, 4, 12);
}
function wheel(r: number, width: number): BufferGeometry {
  const g = new CylinderGeometry(r, r, width, 8);
  g.rotateZ(Math.PI / 2);
  return g;
}

/**
 * A tapered box: full-width at the base, narrower/shorter at the top. One
 * indexed box with recomputed normals adds sloped armour without extra draw
 * calls or a second material.
 */
function wedge(
  w: number,
  h: number,
  d: number,
  topW = w * 0.68,
  topD = d * 0.82,
  topShiftZ = 0,
): BufferGeometry {
  const g = new BoxGeometry(w, h, d);
  const position = g.getAttribute('position');
  const sx = topW / w;
  const sz = topD / d;
  for (let i = 0; i < position.count; i++) {
    if (position.getY(i) <= 0) continue;
    position.setX(i, position.getX(i) * sx);
    position.setZ(i, position.getZ(i) * sz + topShiftZ);
  }
  position.needsUpdate = true;
  g.translate(0, h / 2, 0);
  g.computeVertexNormals();
  return g;
}

/** Side track run with road wheels and a bright top guide. */
function track(
  b: Builder,
  x: number,
  z: number,
  length: number,
  wheelR: number,
  wheels: number,
  y = 0.5,
): void {
  b.add(box(0.5, 0.32, length), 'dark', x, y + 0.3, z);
  b.add(box(0.42, 0.12, length * 0.94), 'accent', x, y + 0.58, z);
  for (let i = 0; i < wheels; i++) {
    const t = wheels === 1 ? 0.5 : i / (wheels - 1);
    b.add(wheel(wheelR, 0.3), 'dark', x, y, z - length / 2 + t * length);
    b.add(wheel(wheelR * 0.45, 0.32), 'body', x, y, z - length / 2 + t * length);
  }
}

/** A compact sensor/antenna cluster used to break up vehicle silhouettes. */
function sensorMast(
  b: Builder,
  x: number,
  y: number,
  z: number,
  height = 1.1,
  glow = true,
): void {
  b.add(box(0.08, height, 0.08), 'dark', x, y + height / 2, z);
  b.add(box(0.28, 0.16, 0.28), 'team', x, y + height, z);
  if (glow) b.add(ico(0.1, 0), 'glow', x, y + height + 0.14, z);
}

/** Stacked rectangular missile cells, low-poly and merged into the hull. */
function missileCells(
  b: Builder,
  x: number,
  y: number,
  z: number,
  cols: number,
  rows: number,
  spacing = 0.34,
  mat: PartMat = 'dark',
): void {
  const w = cols * spacing;
  const h = rows * spacing;
  b.add(box(w, h, 0.32), mat, x, y + h / 2, z);
  for (let ix = 0; ix < cols; ix++) {
    for (let iy = 0; iy < rows; iy++) {
      b.add(
        box(spacing * 0.58, spacing * 0.58, 0.1),
        'accent',
        x - w / 2 + spacing * (ix + 0.5),
        y + spacing * (iy + 0.5),
        z + 0.2,
      );
    }
  }
}

function make(
  fn: (b: Builder, t: Builder) => void,
  opts: {
    turret?: boolean;
    turretOffset?: { x: number; y: number; z: number };
    scale?: number;
    /** Shift the model along local +Z so its ground contact is plot-centered. */
    offsetZ?: number;
  },
): ModelDef {
  const hull = new Builder();
  const turret = new Builder();
  fn(hull, turret);
  if (opts.offsetZ) {
    for (const parts of [hull.parts, turret.parts]) {
      for (const list of Object.values(parts)) {
        for (const geometry of list) geometry.translate(0, 0, opts.offsetZ);
      }
    }
  }
  const hullMap = hull.build();
  const turretMap = opts.turret ? turret.build() : undefined;
  const box = new Box3();
  const hullBox = new Box3();
  const partBox = new Box3();
  for (const part of Object.values(hullMap)) {
    if (!part) continue;
    part.computeBoundingBox();
    if (!part.boundingBox) continue;
    box.union(part.boundingBox);
    hullBox.union(part.boundingBox);
  }
  const offset = opts.turretOffset;
  for (const part of Object.values(turretMap ?? {})) {
    if (!part) continue;
    part.computeBoundingBox();
    if (!part.boundingBox) continue;
    partBox.copy(part.boundingBox);
    if (offset) {
      partBox.min.x += offset.x;
      partBox.min.y += offset.y;
      partBox.min.z += offset.z;
      partBox.max.x += offset.x;
      partBox.max.y += offset.y;
      partBox.max.z += offset.z;
    }
    box.union(partBox);
  }
  const halfX = Math.max(Math.abs(box.min.x), Math.abs(box.max.x));
  // A true bounding-sphere radius, not the AABB corner: fitting the diagonal
  // overshrinks elongated or diagonally authored models well inside their plot.
  let radius = 0;
  const addRadius = (part: BufferGeometry, ox = 0, oz = 0): void => {
    const positions = part.getAttribute('position');
    for (let i = 0; i < positions.count; i++) {
      const x = positions.getX(i) + ox;
      const z = positions.getZ(i) + oz;
      const distance = x * x + z * z;
      if (distance > radius) radius = distance;
    }
  };
  for (const part of Object.values(hullMap)) if (part) addRadius(part);
  for (const part of Object.values(turretMap ?? {})) {
    if (part) addRadius(part, offset?.x ?? 0, offset?.z ?? 0);
  }
  radius = Math.sqrt(radius);
  const height = Math.max(0.01, box.max.y);
  const hullEmpty = hullBox.isEmpty();
  const sizeZ = hullEmpty ? radius * 2 : hullBox.max.z - hullBox.min.z;
  const hullCenterZ = hullEmpty ? 0 : (hullBox.min.z + hullBox.max.z) / 2;
  const hullHalfX = hullEmpty
    ? halfX
    : Math.max(Math.abs(hullBox.min.x), Math.abs(hullBox.max.x));
  return {
    hull: hullMap,
    ...(turretMap ? { turret: turretMap } : {}),
    ...(opts.turretOffset ? { turretOffset: opts.turretOffset } : {}),
    scale: opts.scale ?? 1,
    radius,
    shadowRadius: radius * 1.15,
    height,
    sizeZ,
    hullCenterZ,
    hullHalfX,
  };
}

// ── Ground units ────────────────────────────────────────────────────────────

const commander = make(
  (b) => {
    b.add(cyl(1.8, 2.1, 0.5, 6), 'dark', 0, 0.3, 0);
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
      const leg = box(0.4, 2.2, 0.65);
      leg.translate(0, -0.4, 0);
      b.add(leg, 'dark', Math.sin(a) * 1.45, 1.45, Math.cos(a) * 1.45, 0.3, a, 0.25);
      b.add(box(0.7, 0.3, 0.9), 'body', Math.sin(a) * 1.9, 0.45, Math.cos(a) * 1.9, 0, a, 0);
    }
    b.add(cyl(1.35, 1.6, 1.7, 6), 'body', 0, 2.4, 0);
    b.add(box(1.5, 0.9, 0.35), 'team', 0, 2.6, 1.15);
    b.add(box(0.3, 0.5, 0.3), 'accent', 0.8, 3.4, 0.2);
    b.add(ico(0.45, 1), 'glass', 0, 3.5, 0.2);
    b.add(cyl(0.08, 0.08, 1.6, 4), 'dark', 0.9, 3.9, -0.5);
    b.add(ico(0.22, 0), 'glow', 0.9, 4.7, -0.5);
    b.add(torus(1.5, 0.08), 'team', 0, 0.6, 0, Math.PI / 2, 0, 0);
    // Layered cockpit armour and command sensors.
    b.add(wedge(2.0, 0.55, 1.5, 1.55, 1.15), 'team', 0, 2.9, 0.55);
    b.add(box(0.9, 0.12, 0.55), 'dark', 0, 3.35, 0.95);
    b.add(box(0.55, 0.06, 0.36), 'glass', 0, 3.42, 0.98);
    for (const side of [-1, 1]) {
      b.add(wedge(0.8, 0.5, 1.0, 0.65, 0.8), 'body', side * 1.15, 2.8, -0.15);
      b.add(cyl(0.1, 0.1, 0.7, 6), 'accent', side * 1.45, 3.15, 0.25);
      b.add(ico(0.12, 0), 'glow', side * 1.45, 3.55, 0.25);
      b.add(box(0.55, 0.25, 0.9), 'team', side * 1.5, 0.75, 0.9);
    }
    b.add(box(1.35, 0.18, 0.5), 'accent', 0, 3.7, -0.55);
    b.add(box(0.22, 0.22, 0.8), 'dark', -0.55, 4.05, -0.6);
    b.add(ico(0.11, 0), 'glow', -0.55, 4.22, -0.95);
  },
  { scale: 1 },
);

const engineer = make(
  (b) => {
    b.add(box(1.7, 0.55, 2.4), 'body', 0, 0.75, 0);
    b.add(box(1.25, 0.8, 0.9), 'team', 0, 1.2, 0.7);
    b.add(box(1.0, 0.45, 0.6), 'dark', 0, 1.1, 1.4);
    for (const [x, z] of [
      [-0.9, 0.75],
      [0.9, 0.75],
      [-0.9, -0.7],
      [0.9, -0.7],
    ]) {
      b.add(wheel(0.42, 0.34), 'dark', x, 0.42, z);
    }
    b.add(box(0.18, 0.18, 1.4), 'accent', 0, 1.55, -1.2, 0.35, 0, 0);
    b.add(box(0.5, 0.18, 0.18), 'accent', 0.25, 1.9, -1.8, 0, 0, 0);
    b.add(ico(0.16, 0), 'glow', 0, 1.75, 0.3);
  },
  {},
);

const engineer2 = make(
  (b) => {
    b.add(box(2.3, 0.7, 3.2), 'body', 0, 0.85, 0);
    b.add(box(1.5, 0.9, 1.1), 'team', 0, 1.45, 0.9);
    b.add(box(1.15, 0.55, 0.7), 'glass', 0, 1.55, 1.7);
    for (const [x, z] of [
      [-1.15, 1.05],
      [1.15, 1.05],
      [-1.15, -1.05],
      [1.15, -1.05],
    ]) {
      b.add(wheel(0.5, 0.4), 'dark', x, 0.52, z);
    }
    b.add(box(0.3, 0.3, 2.1), 'accent', -0.85, 1.6, -1.7, 0.45, 0, 0);
    b.add(box(0.3, 0.3, 2.1), 'accent', 0.85, 1.6, -1.7, 0.45, 0, 0);
    b.add(box(1.8, 0.3, 0.4), 'dark', 0, 2.45, -1.9);
    b.add(ico(0.18, 0), 'glow', 0, 1.95, 0.5);
    b.add(box(0.55, 0.55, 0.55), 'team', -1.1, 1.9, -1.2);
    b.add(box(0.55, 0.55, 0.55), 'team', 1.1, 1.9, -1.2);
  },
  {},
);

const infantry = make(
  (b) => {
    b.add(box(0.28, 0.75, 0.32), 'dark', -0.24, 0.4, 0);
    b.add(box(0.28, 0.75, 0.32), 'dark', 0.24, 0.4, 0);
    b.add(box(0.75, 0.75, 0.45), 'team', 0, 1.15, 0);
    b.add(box(0.38, 0.34, 0.36), 'body', 0, 1.75, 0);
    b.add(box(0.2, 0.22, 0.55), 'dark', 0.42, 1.2, 0.42);
    b.add(box(0.1, 0.1, 0.7), 'dark', 0.42, 1.25, 0.95);
    b.add(box(0.5, 0.45, 0.25), 'dark', 0, 1.2, -0.32);
    // Helmet, visor, webbing and a readable rifle silhouette.
    b.add(cyl(0.24, 0.28, 0.2, 8), 'body', 0, 1.92, 0);
    b.add(box(0.3, 0.08, 0.1), 'glass', 0, 1.86, 0.2);
    b.add(box(0.5, 0.14, 0.3), 'team', 0, 1.5, 0.02);
    b.add(box(0.32, 0.34, 0.22), 'body', 0, 1.06, 0.3);
    b.add(box(0.2, 0.12, 0.18), 'dark', 0.37, 1.06, 0.5);
    b.add(box(0.12, 0.14, 0.14), 'dark', 0.42, 1.08, 0.75);
    b.add(box(0.12, 0.12, 0.25), 'dark', 0.42, 1.24, 0.38);
    b.add(box(0.45, 0.28, 0.2), 'dark', 0, 1.32, -0.3);
    b.add(box(0.1, 0.26, 0.14), 'accent', 0.25, 1.38, -0.38);
  },
  {},
);

const scout = make(
  (b, t) => {
    b.add(box(1.6, 0.45, 2.5), 'body', 0, 0.65, 0);
    b.add(box(1.35, 0.2, 1.4), 'dark', 0, 1.0, -0.3);
    b.add(box(0.75, 0.55, 0.6), 'team', 0, 1.05, 0.55);
    for (const [x, z] of [
      [-0.92, 0.8],
      [0.92, 0.8],
      [-0.92, -0.8],
      [0.92, -0.8],
    ])
      b.add(wheel(0.42, 0.3), 'dark', x, 0.42, z);
    b.add(box(0.14, 0.14, 0.8), 'accent', 0, 0.5, 1.35);
    // Sloped scout nose, wheel hubs, side stowage and a recon mast.
    b.add(wedge(1.5, 0.35, 1.0, 1.2, 0.72, 0.08), 'body', 0, 0.5, 1.05);
    for (const side of [-1, 1]) {
      b.add(box(0.16, 0.28, 2.1), 'dark', side * 0.86, 0.58, 0);
      b.add(box(0.24, 0.22, 1.0), 'team', side * 0.92, 0.85, -0.55);
      for (const z of [0.8, -0.8]) {
        b.add(wheel(0.18, 0.34), 'body', side * 0.98, 0.42, z);
      }
      b.add(box(0.08, 0.18, 0.18), 'glow', side * 0.68, 0.78, 1.28);
    }
    b.add(box(0.3, 0.08, 0.3), 'accent', 0, 1.18, 0.68);
    b.add(box(0.08, 0.9, 0.08), 'dark', -0.45, 1.55, -0.65);
    b.add(box(0.42, 0.1, 0.24), 'team', -0.45, 2.0, -0.65, 0, 0.35, 0);
    t.add(cyl(0.5, 0.6, 0.4, 6), 'team', 0, 0.3, 0);
    t.add(box(0.13, 0.13, 1.2), 'dark', 0, 0.35, 0.65);
    t.add(cyl(0.16, 0.16, 0.42, 6), 'dark', 0, 0.4, 1.35, Math.PI / 2, 0, 0);
    t.add(box(0.26, 0.9, 0.26), 'dark', 0, 0.75, -0.55);
    t.add(ico(0.13, 0), 'glow', 0, 1.24, -0.55);
    t.add(box(0.48, 0.12, 0.64), 'accent', 0, 0.92, -0.75);
  },
  { turret: true, turretOffset: { x: 0, y: 1.1, z: -0.1 } },
);

const apc = make(
  (b, t) => {
    b.add(wedge(2.2, 0.85, 3.4, 1.9, 2.9), 'body', 0, 0.48, 0);
    b.add(box(1.9, 0.4, 2.0), 'dark', 0, 1.45, -0.3);
    b.add(box(1.1, 0.5, 0.45), 'team', 0, 1.2, 1.7);
    for (const [x, z] of [
      [-1.0, 1.1],
      [1.0, 1.1],
      [-1.0, 0],
      [1.0, 0],
      [-1.0, -1.1],
      [1.0, -1.1],
    ]) {
      b.add(wheel(0.5, 0.36), 'dark', x, 0.5, z);
      b.add(wheel(0.22, 0.4), 'accent', x, 0.5, z);
    }
    // Sloped applique, skirts, rear ramp, roof hatches and optics.
    b.add(wedge(1.9, 0.3, 0.8, 1.6, 0.6), 'body', 0, 1.28, 1.3);
    b.add(box(0.42, 0.16, 0.5), 'team', -0.5, 1.55, 1.1);
    b.add(box(0.42, 0.16, 0.5), 'team', 0.5, 1.55, 1.1);
    b.add(box(1.7, 0.65, 0.16), 'dark', 0, 0.85, -1.76);
    b.add(box(1.6, 0.1, 0.1), 'accent', 0, 1.2, -1.84);
    for (const side of [-1, 1]) {
      b.add(box(0.12, 0.42, 2.7), 'dark', side * 1.18, 0.52, 0);
      b.add(box(0.2, 0.12, 1.4), 'team', side * 1.18, 1.0, -0.35);
      b.add(box(0.1, 0.2, 0.2), 'glow', side * 1.02, 1.2, 1.75);
    }
    b.add(box(0.25, 0.3, 0.3), 'glow', 0, 1.3, 1.8);
    b.add(box(0.08, 1.1, 0.08), 'dark', 0.72, 1.7, -1.2);
    b.add(ico(0.1, 0), 'glow', 0.72, 2.3, -1.2);
    t.add(cyl(0.45, 0.55, 0.35, 6), 'team', 0, 0.25, 0);
    t.add(box(0.12, 0.12, 0.9), 'dark', 0, 0.35, 0.5);
    t.add(box(0.26, 0.18, 0.32), 'glass', 0.2, 0.42, -0.25);
  },
  { turret: true, turretOffset: { x: 0, y: 1.65, z: -0.2 } },
);

const tank = make(
  (b, t) => {
    b.add(wedge(2.3, 0.65, 3.5, 1.95, 3.0), 'body', 0, 0.52, 0);
    b.add(box(0.55, 0.8, 3.7), 'dark', -1.25, 0.65, 0);
    b.add(box(0.55, 0.8, 3.7), 'dark', 1.25, 0.65, 0);
    b.add(box(1.7, 0.18, 2.2), 'team', 0, 1.22, -0.2);
    b.add(box(1.3, 0.45, 0.4), 'dark', 0, 0.9, 1.75);
    // Sloped glacis, side skirts, road wheels and engine deck.
    b.add(wedge(2.05, 0.5, 0.9, 1.7, 0.65), 'body', 0, 0.82, 1.45);
    for (const side of [-1, 1]) {
      track(b, side * 1.25, 0, 3.65, 0.3, 5, 0.45);
      b.add(box(0.14, 0.42, 2.5), 'body', side * 1.5, 0.8, -0.25);
      b.add(box(0.1, 0.14, 0.9), 'team', side * 1.55, 0.96, -0.85);
      b.add(box(0.16, 0.18, 0.2), 'glow', side * 0.72, 0.9, 1.72);
    }
    b.add(box(1.8, 0.12, 1.0), 'dark', 0, 1.1, -1.55);
    for (const x of [-0.65, -0.22, 0.22, 0.65]) {
      b.add(box(0.08, 0.08, 0.8), 'accent', x, 1.18, -1.55);
    }
    t.add(cyl(0.9, 1.1, 0.55, 6), 'body', 0, 0.3, 0);
    t.add(wedge(1.5, 0.42, 1.45, 1.05, 0.95, -0.08), 'team', 0, 0.48, 0.05);
    t.add(box(0.22, 0.22, 2.7), 'dark', 0, 0.4, 1.65);
    t.add(box(0.3, 0.3, 0.6), 'accent', 0, 0.4, 3.1);
    t.add(box(0.4, 0.12, 0.4), 'dark', 0, 0.4, 3.45);
    t.add(cyl(0.26, 0.26, 0.3, 6), 'dark', 0, 0.4, 2.35, Math.PI / 2, 0, 0);
    for (const side of [-1, 1]) {
      for (let i = 0; i < 3; i++) {
        t.add(cyl(0.08, 0.08, 0.42, 5), 'accent', side * 0.9, 0.72, -0.15 + i * 0.18);
      }
      t.add(box(0.22, 0.22, 0.7), 'dark', side * 0.62, 0.8, -0.75);
    }
    t.add(box(0.3, 0.15, 0.3), 'glow', 0, 0.7, -0.3);
    sensorMast(t, -0.72, 0.72, -0.45, 1.0);
  },
  { turret: true, turretOffset: { x: 0, y: 1.25, z: 0.1 } },
);

const artillery = make(
  (b, t) => {
    b.add(wedge(2.0, 0.55, 3.6, 1.75, 3.1), 'body', 0, 0.52, 0);
    b.add(box(1.2, 0.7, 0.9), 'team', 0, 1.25, 0.9);
    for (const [x, z] of [
      [-1.0, 1.3],
      [1.0, 1.3],
      [-1.0, 0.2],
      [1.0, 0.2],
      [-1.0, -1.0],
      [1.0, -1.0],
      [-1.0, -1.9],
      [1.0, -1.9],
    ]) {
      b.add(wheel(0.44, 0.3), 'dark', x, 0.44, z);
      b.add(wheel(0.18, 0.32), 'accent', x, 0.44, z);
    }
    b.add(box(1.5, 0.3, 1.2), 'dark', 0, 1.1, -0.8);
    b.add(box(0.2, 1.2, 0.2), 'accent', -0.7, 1.5, -1.4);
    b.add(box(0.2, 1.2, 0.2), 'accent', 0.7, 1.5, -1.4);
    // Armoured cab, recoil spades, barrel sleeve and fire-control optic.
    b.add(wedge(1.25, 0.7, 0.85, 0.95, 0.6), 'team', 0, 1.18, 1.45);
    b.add(box(0.62, 0.22, 0.08), 'glass', 0, 1.62, 1.72);
    for (const side of [-1, 1]) {
      b.add(box(0.16, 0.42, 3.0), 'dark', side * 1.1, 0.55, -0.15);
      b.add(box(0.65, 0.18, 0.7), 'accent', side * 0.95, 0.18, -2.25);
      b.add(box(0.25, 0.35, 0.5), 'dark', side * 0.8, 0.9, -1.9);
    }
    t.add(cyl(0.55, 0.7, 0.5, 6), 'team', 0, 0.25, 0);
    const barrel = box(0.18, 0.18, 4.2);
    barrel.rotateX(-0.28);
    t.add(barrel, 'dark', 0, 0.8, -1.1);
    t.add(cyl(0.28, 0.28, 1.2, 6), 'body', 0, 0.82, 0.1, Math.PI / 2 - 0.28, 0, 0);
    t.add(box(0.34, 0.2, 0.36), 'accent', 0, 0.37, 0.85);
    t.add(box(0.5, 0.35, 0.9), 'body', 0, 0.5, 0);
    t.add(box(0.32, 0.18, 0.32), 'glass', 0, 0.72, -0.45);
    sensorMast(t, 0.34, 0.45, -0.55, 0.7);
  },
  { turret: true, turretOffset: { x: 0, y: 1.1, z: 0 } },
);

const aa = make(
  (b, t) => {
    b.add(wedge(1.9, 0.6, 3.0, 1.65, 2.55), 'body', 0, 0.5, 0);
    b.add(box(1.2, 0.75, 0.8), 'team', 0, 1.3, 1.0);
    for (const [x, z] of [
      [-0.95, 1.0],
      [0.95, 1.0],
      [-0.95, -0.9],
      [0.95, -0.9],
    ]) {
      b.add(wheel(0.44, 0.32), 'dark', x, 0.45, z);
      b.add(wheel(0.17, 0.34), 'accent', x, 0.45, z);
    }
    b.add(box(0.3, 0.3, 0.7), 'glow', 0, 1.3, -0.9);
    for (const side of [-1, 1]) {
      b.add(box(0.15, 0.38, 2.3), 'dark', side * 1.05, 0.52, 0);
      b.add(box(0.38, 0.6, 0.7), 'body', side * 0.9, 1.15, -1.1);
      b.add(box(0.2, 0.1, 0.2), 'glow', side * 0.9, 1.48, -1.1);
    }
    b.add(wedge(1.1, 0.45, 0.7, 0.85, 0.5), 'team', 0, 1.15, 1.42);
    t.add(cyl(0.4, 0.5, 0.35, 6), 'team', 0, 0.25, 0);
    t.add(box(1.5, 0.5, 1.3), 'dark', 0, 0.65, 0);
    missileCells(t, 0, 0.8, -0.15, 3, 2, 0.25, 'body');
    t.add(box(0.5, 0.18, 0.5), 'glass', 0, 0.95, -0.4);
    t.add(box(0.08, 0.95, 0.08), 'dark', -0.62, 1.2, -0.55);
    t.add(box(0.8, 0.06, 0.34), 'team', -0.62, 1.7, -0.55, 0, 0.55, 0);
    t.add(ico(0.1, 0), 'glow', -0.62, 1.72, -0.7);
  },
  { turret: true, turretOffset: { x: 0, y: 1.55, z: -0.4 } },
);

const heavy = make(
  (b, t) => {
    b.add(box(2.4, 1.1, 2.8), 'body', 0, 1.8, 0);
    b.add(box(1.4, 0.8, 0.5), 'team', 0, 2.0, 1.5);
    for (const side of [-1, 1]) {
      const hipX = side * 1.45;
      b.add(box(0.5, 2.2, 0.6), 'dark', hipX, 1.15, 0.8, 0.4, 0, side * 0.2);
      b.add(box(0.5, 2.2, 0.6), 'dark', hipX, 1.15, -0.8, -0.4, 0, side * 0.2);
      b.add(box(0.9, 0.3, 1.1), 'accent', hipX + side * 0.15, 0.2, 0.9);
      b.add(box(0.9, 0.3, 1.1), 'accent', hipX + side * 0.15, 0.2, -0.9);
    }
    b.add(box(1.1, 0.6, 1.1), 'dark', 0, 2.7, 0);
    b.add(ico(0.3, 1), 'glow', 0, 2.9, 0.6);
    // Layered leg armour, hip actuators and shoulder missile boxes.
    for (const side of [-1, 1]) {
      b.add(wedge(0.85, 0.7, 1.1, 0.6, 0.9), 'team', side * 1.05, 2.9, 0.35);
      b.add(cyl(0.24, 0.24, 0.5, 8), 'accent', side * 1.45, 2.05, 0.8, 0, 0, Math.PI / 2);
      b.add(box(0.8, 0.22, 0.55), 'team', side * 1.4, 2.4, -0.9);
      b.add(box(0.55, 0.32, 0.8), 'dark', side * 1.55, 2.9, -0.9);
      b.add(ico(0.09, 0), 'glow', side * 1.55, 3.08, -1.2);
      for (let i = 0; i < 3; i++) {
        b.add(box(0.18, 0.16, 0.18), 'accent', side * (1.25 + i * 0.12), 0.5, 1.45);
      }
    }
    t.add(cyl(1.1, 1.3, 0.6, 6), 'team', 0, 0.4, 0);
    t.add(box(0.2, 0.2, 2.8), 'dark', -0.5, 0.4, 1.3);
    t.add(box(0.2, 0.2, 2.8), 'dark', 0.5, 0.4, 1.3);
    t.add(box(1.4, 0.4, 1.0), 'body', 0, 0.65, 0);
    t.add(box(0.26, 0.26, 0.55), 'accent', -0.5, 0.4, 3.0);
    t.add(box(0.26, 0.26, 0.55), 'accent', 0.5, 0.4, 3.0);
    missileCells(t, 0, 0.62, -1.1, 3, 2, 0.24);
    sensorMast(t, 0.55, 0.65, -0.9, 0.85);
  },
  { turret: true, turretOffset: { x: 0, y: 3.0, z: 0 } },
);

const titan = make(
  (b, t) => {
    b.add(box(2.2, 1.3, 3.2), 'body', 0, 3.4, 0);
    b.add(box(1.5, 0.8, 1.4), 'team', 0, 4.2, 1.1);
    for (const side of [-1, 1]) {
      for (const z of [-1.3, 1.3]) {
        b.add(box(0.6, 2.6, 0.7), 'dark', side * 1.55, 1.8, z, 0, 0, side * 0.18);
        b.add(box(1.0, 0.35, 1.3), 'accent', side * 1.85, 0.25, z);
      }
      b.add(box(0.55, 0.55, 2.2), 'dark', side * 1.4, 4.0, -0.2);
      b.add(ico(0.18, 0), 'glow', side * 1.4, 4.4, 0.8);
    }
    b.add(ico(0.32, 1), 'glass', 0, 4.35, 0.2);
    t.add(cyl(1.3, 1.55, 0.8, 8), 'team', 0, 0.4, 0);
    t.add(box(1.8, 0.65, 2.1), 'body', 0, 1.0, -0.1);
    t.add(box(0.28, 0.28, 4.6), 'dark', 0, 1.1, 1.7);
    t.add(cyl(0.4, 0.4, 0.5, 8), 'accent', 0, 1.1, 3.9, Math.PI / 2, 0, 0);
    t.add(box(0.9, 0.5, 0.8), 'team', -0.65, 1.35, -0.7);
    t.add(box(0.9, 0.5, 0.8), 'team', 0.65, 1.35, -0.7);
    t.add(ico(0.2, 0), 'glow', 0, 1.6, -0.8);
    // Reinforced shoulders, barrel sleeve, missile racks and warning lights.
    t.add(wedge(2.2, 0.45, 1.0, 1.7, 0.75), 'body', 0, 1.45, -0.35);
    t.add(wedge(1.35, 0.35, 1.85, 0.9, 1.4), 'team', 0, 1.35, 0.85);
    t.add(cyl(0.34, 0.34, 1.1, 8), 'body', 0, 1.1, 2.35, Math.PI / 2, 0, 0);
    t.add(box(0.55, 0.22, 0.45), 'accent', 0, 1.1, 3.1);
    for (const side of [-1, 1]) {
      t.add(box(0.45, 0.45, 0.9), 'dark', side * 0.72, 1.65, -1.15);
      for (let i = 0; i < 2; i++) {
        t.add(box(0.24, 0.24, 0.12), 'accent', side * 0.72, 1.53 + i * 0.22, -1.6);
      }
      t.add(box(0.18, 0.18, 0.6), 'glow', side * 0.9, 0.85, 1.1);
    }
    sensorMast(t, 0.85, 1.5, -0.65, 1.2);
    b.add(box(0.12, 0.5, 0.12), 'accent', 0, 0.55, 1.25);
  },
  { turret: true, turretOffset: { x: 0, y: 4.2, z: 0 } },
);

const behemoth = make(
  (b, t) => {
    b.add(box(3.6, 1.1, 5.4), 'body', 0, 1.5, 0);
    b.add(box(2.6, 0.45, 4.2), 'team', 0, 2.2, -0.2);
    for (const side of [-1, 1]) {
      b.add(box(0.8, 1.2, 5.8), 'dark', side * 2.05, 0.95, 0);
      for (const z of [-2.2, -0.7, 0.8, 2.3]) {
        b.add(wheel(0.52, 0.42), 'accent', side * 2.05, 0.55, z);
      }
      b.add(box(0.6, 0.5, 1.5), 'dark', side * 1.3, 2.5, 1.7);
    }
    b.add(box(1.0, 0.7, 0.9), 'glass', 0, 2.65, 2.25);
    b.add(ico(0.2, 0), 'glow', 0, 2.0, -2.6);
    t.add(cyl(1.8, 2.0, 0.9, 8), 'team', 0, 0.45, 0);
    t.add(box(2.4, 0.8, 2.8), 'body', 0, 1.2, -0.2);
    t.add(box(0.55, 0.55, 5.2), 'dark', -0.6, 1.4, 1.8);
    t.add(box(0.55, 0.55, 5.2), 'dark', 0.6, 1.4, 1.8);
    t.add(box(1.2, 0.7, 1.4), 'dark', 0, 1.5, -1.4);
    for (const x of [-1.2, 0, 1.2]) {
      t.add(box(0.3, 0.3, 0.3), 'glow', x, 1.8, -1.4);
    }
    // Fortress superstructure, side VLS banks and layered engine armour.
    t.add(wedge(2.8, 0.6, 2.0, 2.2, 1.5), 'team', 0, 1.65, -0.35);
    t.add(wedge(1.7, 0.5, 1.2, 1.2, 0.8), 'body', 0, 1.3, 1.75);
    for (const side of [-1, 1]) {
      t.add(box(0.75, 0.65, 2.2), 'dark', side * 1.35, 1.7, -0.25);
      missileCells(t, side * 1.35, 1.4, -1.05, 2, 2, 0.26, 'accent');
      b.add(box(0.9, 0.35, 1.8), 'team', side * 2.05, 1.85, -1.5);
      b.add(box(0.35, 0.25, 0.35), 'glow', side * 2.1, 1.55, -2.5);
    }
    t.add(cyl(0.42, 0.5, 0.8, 8), 'team', 0, 1.8, -1.0);
    t.add(box(0.35, 0.7, 0.35), 'dark', 0, 2.25, -1.55);
    t.add(ico(0.17, 0), 'glow', 0, 2.7, -1.55);
    sensorMast(t, -1.0, 1.7, -0.7, 1.4);
  },
  { turret: true, turretOffset: { x: 0, y: 2.7, z: 0 } },
);

// ── Air units ───────────────────────────────────────────────────────────────

const drone = make(
  (b) => {
    b.add(ico(0.65, 1), 'body', 0, 0, 0);
    b.add(box(0.8, 0.18, 0.8), 'team', 0, 0.28, 0);
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
      const arm = box(0.12, 0.12, 1.4);
      b.add(arm, 'dark', Math.sin(a) * 0.8, 0, Math.cos(a) * 0.8, 0, a, 0);
      b.add(cyl(0.42, 0.42, 0.08, 8), 'glass', Math.sin(a) * 1.5, 0.12, Math.cos(a) * 1.5);
      b.add(cyl(0.06, 0.06, 0.25, 4), 'dark', Math.sin(a) * 1.5, 0, Math.cos(a) * 1.5);
    }
    b.add(ico(0.18, 0), 'glow', 0, -0.2, 0.55);
  },
  { scale: 1.2 },
);

const attackdrone = make(
  (b) => {
    b.add(box(0.9, 0.4, 2.4), 'body', 0, 0, 0);
    b.add(box(2.6, 0.12, 0.8), 'team', 0, 0.05, -0.2);
    b.add(box(0.55, 0.2, 0.5), 'glass', 0, 0.28, 0.55);
    b.add(box(0.18, 0.15, 0.8), 'dark', -1.45, -0.12, -0.3);
    b.add(box(0.18, 0.15, 0.8), 'dark', 1.45, -0.12, -0.3);
    b.add(cyl(0.2, 0.25, 0.8, 6), 'dark', -0.7, -0.25, 0.7);
    b.add(cyl(0.2, 0.25, 0.8, 6), 'dark', 0.7, -0.25, 0.7);
    b.add(box(0.16, 0.12, 0.4), 'glow', 0, -0.05, -1.25);
    // Sensor ball, missile rails, fins and navigation lights.
    b.add(ico(0.22, 1), 'glass', 0, -0.28, 0.9);
    b.add(box(0.08, 0.3, 0.55), 'team', 0, 0.28, -0.95, 0.2, 0, 0);
    for (const side of [-1, 1]) {
      b.add(box(0.12, 0.12, 1.25), 'dark', side * 0.55, -0.22, 0.4);
      b.add(cyl(0.08, 0.08, 0.6, 6), 'accent', side * 0.55, -0.3, 0.9, Math.PI / 2, 0, 0);
      b.add(box(0.08, 0.22, 0.4), 'team', side * 0.42, 0.05, -1.0, 0, 0, side * 0.25);
      b.add(ico(0.07, 0), 'glow', side * 0.48, -0.02, -1.28);
    }
    b.add(box(0.5, 0.08, 0.2), 'accent', 0, -0.26, -0.85);
  },
  {},
);

const fighter = make(
  (b) => {
    b.add(cone(0.55, 3.6, 5), 'body', 0, 0, 0.2, Math.PI / 2, 0, 0);
    b.add(box(3.2, 0.1, 1.4), 'team', 0, -0.05, -0.4, 0, 0.18, 0);
    b.add(box(3.5, 0.1, 1.0), 'team', 0, -0.05, -0.9, 0, -0.18, 0);
    b.add(box(0.55, 0.25, 0.9), 'glass', 0, 0.32, 0.7);
    b.add(box(0.12, 0.5, 0.7), 'dark', -1.0, 0.2, -1.2);
    b.add(box(0.12, 0.5, 0.7), 'dark', 1.0, 0.2, -1.2);
    b.add(cyl(0.24, 0.3, 0.9, 6), 'dark', -0.45, -0.05, -1.3);
    b.add(cyl(0.24, 0.3, 0.9, 6), 'dark', 0.45, -0.05, -1.3);
    b.add(ico(0.12, 0), 'glow', -0.45, -0.05, -1.8);
    b.add(ico(0.12, 0), 'glow', 0.45, -0.05, -1.8);
    // Twin canted tails, intakes, wing pylons and missiles.
    for (const side of [-1, 1]) {
      b.add(box(0.1, 0.65, 0.75), 'team', side * 0.55, 0.32, -1.0, 0, 0, side * 0.25);
      b.add(box(0.32, 0.22, 0.8), 'dark', side * 0.48, -0.05, 0.35);
      b.add(box(0.12, 0.12, 1.1), 'dark', side * 1.15, -0.08, -0.2);
      b.add(cyl(0.08, 0.08, 0.85, 6), 'accent', side * 1.15, -0.08, 0.35, Math.PI / 2, 0, 0);
      b.add(ico(0.06, 0), 'glow', side * 1.55, 0.3, -0.95);
      b.add(box(0.5, 0.05, 0.2), 'accent', side * 0.55, 0.12, 0.1);
    }
    b.add(box(0.35, 0.08, 0.5), 'body', 0, 0.42, 0.65);
  },
  { scale: 1.0 },
);

const bomber = make(
  (b) => {
    b.add(box(1.0, 0.45, 4.2), 'body', 0, 0, 0);
    b.add(box(7.2, 0.12, 1.8), 'team', 0, 0, -0.3, 0, 0.06, 0);
    b.add(box(2.4, 0.2, 1.0), 'dark', 0, 0.15, -1.6);
    b.add(box(0.6, 0.3, 1.0), 'glass', 0, 0.3, 1.2);
    for (const x of [-2.1, -1.0, 1.0, 2.1]) {
      b.add(cyl(0.28, 0.32, 0.9, 6), 'dark', x, -0.05, -0.4);
      b.add(ico(0.1, 0), 'glow', x, -0.05, -0.9);
    }
    b.add(box(0.8, 0.2, 0.4), 'accent', 0, -0.25, -0.5);
    // Bomb-bay doors, tail surfaces, wing pylons and a defensive turret.
    b.add(box(1.4, 0.22, 1.6), 'dark', 0, -0.34, -0.4);
    for (const z of [-0.9, -0.4, 0.1]) {
      b.add(box(0.7, 0.1, 0.12), 'accent', 0, -0.46, z);
    }
    b.add(box(2.6, 0.1, 0.65), 'team', 0, 0.12, -2.0, 0, 0.12, 0);
    b.add(box(0.8, 0.55, 0.12), 'team', 0, 0.38, -2.0);
    for (const side of [-1, 1]) {
      b.add(box(1.0, 0.1, 0.22), 'dark', side * 2.7, -0.05, -0.3);
      b.add(box(0.16, 0.16, 0.55), 'accent', side * 2.7, -0.08, 0.0);
      b.add(box(0.08, 0.35, 0.55), 'team', side * 0.7, 0.25, -1.7, 0, 0, side * 0.3);
    }
    b.add(box(0.55, 0.3, 0.5), 'dark', 0, 0.35, -1.95);
    b.add(cyl(0.08, 0.08, 0.7, 6), 'accent', 0, 0.35, -2.45, Math.PI / 2, 0, 0);
  },
  {},
);

// ── Naval units ─────────────────────────────────────────────────────────────

const gunboat = make(
  (b, t) => {
    b.add(cyl(1.1, 1.5, 0.6, 6), 'dark', 0, -0.15, 0);
    b.add(box(2.0, 0.7, 4.4), 'body', 0, 0.45, 0);
    b.add(cone(0.9, 1.6, 4), 'body', 0, 0.5, 2.6, Math.PI / 2, 0, 0);
    b.add(box(1.1, 0.8, 1.1), 'team', 0, 1.0, -0.5);
    b.add(box(0.1, 1.2, 0.1), 'dark', 0, 1.8, -0.5);
    b.add(ico(0.14, 0), 'glow', 0, 2.5, -0.5);
    b.add(box(0.35, 0.2, 0.5), 'accent', 0, 0.9, 1.4);
    // Deck rails, bridge wings, life raft and a compact missile locker.
    for (const side of [-1, 1]) {
      b.add(box(0.08, 0.35, 3.2), 'dark', side * 1.05, 0.82, 0.2);
      b.add(box(0.42, 0.16, 0.9), 'team', side * 1.05, 1.02, 0.4);
      b.add(box(0.28, 0.24, 0.5), 'accent', side * 0.82, 1.34, -0.6);
    }
    b.add(box(0.55, 0.32, 0.9), 'team', -0.55, 1.4, -1.35);
    b.add(box(0.42, 0.12, 0.7), 'glass', -0.55, 1.57, -1.35);
    b.add(box(0.55, 0.18, 0.4), 'dark', 0.55, 1.12, -1.75);
    t.add(cyl(0.45, 0.55, 0.4, 6), 'team', 0, 0.2, 0);
    t.add(box(0.13, 0.13, 1.1), 'dark', 0, 0.32, 0.6);
    t.add(box(0.32, 0.16, 0.35), 'glass', 0, 0.48, -0.25);
    sensorMast(t, -0.32, 0.4, -0.3, 0.45, false);
  },
  { turret: true, turretOffset: { x: 0, y: 0.9, z: 0.9 } },
);

const destroyer = make(
  (b, t) => {
    b.add(cyl(1.5, 2.0, 0.7, 6), 'dark', 0, -0.15, 0);
    b.add(box(2.8, 0.9, 6.4), 'body', 0, 0.5, 0);
    b.add(cone(1.2, 2.4, 4), 'body', 0, 0.55, 3.8, Math.PI / 2, 0, 0);
    b.add(box(1.7, 1.2, 2.0), 'team', 0, 1.4, -0.6);
    b.add(box(1.1, 0.6, 1.2), 'body', 0, 2.2, -1.2);
    b.add(box(0.15, 2.1, 0.15), 'dark', 0, 3.0, -1.4);
    b.add(ico(0.16, 0), 'glow', 0, 4.05, -1.4);
    b.add(box(0.8, 0.3, 0.8), 'accent', 0, 1.0, 1.4);
    b.add(box(1.0, 0.4, 0.9), 'dark', 0, 1.15, -2.2);
    // VLS field, torpedo tubes, deck rails and secondary CIWS.
    for (const side of [-1, 1]) {
      b.add(box(0.08, 0.4, 4.4), 'dark', side * 1.45, 0.88, 0);
      b.add(box(0.55, 0.14, 1.5), 'team', side * 1.38, 1.08, 0.4);
      b.add(box(0.32, 0.3, 0.65), 'dark', side * 1.16, 1.3, -1.2);
      b.add(cyl(0.24, 0.24, 0.8, 6), 'accent', side * 1.16, 1.3, -1.65, Math.PI / 2, 0, 0);
    }
    missileCells(b, 0, 0.88, -1.95, 4, 2, 0.25, 'body');
    b.add(box(1.45, 0.16, 0.18), 'accent', 0, 1.38, -1.3);
    b.add(box(0.5, 0.25, 0.8), 'team', 0.9, 1.35, 1.85);
    b.add(box(0.38, 0.12, 0.6), 'glass', 0.9, 1.52, 1.85);
    t.add(cyl(0.65, 0.8, 0.45, 6), 'team', 0, 0.25, 0);
    t.add(box(0.16, 0.16, 2.0), 'dark', 0, 0.4, 1.0);
    t.add(box(0.16, 0.16, 2.0), 'accent', -0.3, 0.4, 0.9);
    t.add(box(0.16, 0.16, 2.0), 'accent', 0.3, 0.4, 0.9);
    t.add(box(0.42, 0.18, 0.55), 'glass', 0, 0.56, -0.45);
    t.add(box(0.5, 0.2, 0.7), 'dark', 0.75, 0.5, -0.65);
    sensorMast(t, -0.72, 0.5, -0.7, 0.65);
  },
  { turret: true, turretOffset: { x: 0, y: 1.0, z: 2.0 } },
);

const cruiser = make(
  (b, t) => {
    b.add(cyl(2.0, 2.6, 0.8, 6), 'dark', 0, -0.2, 0);
    b.add(box(3.8, 1.1, 8.2), 'body', 0, 0.6, 0);
    b.add(cone(1.6, 2.6, 4), 'body', 0, 0.65, 5.0, Math.PI / 2, 0, 0);
    b.add(box(2.5, 1.6, 3.0), 'team', 0, 1.8, -0.8);
    b.add(box(1.6, 0.9, 1.4), 'body', 0, 3.0, -1.5);
    b.add(box(0.2, 2.8, 0.2), 'dark', 0, 4.2, -1.7);
    b.add(ico(0.22, 0), 'glow', 0, 5.7, -1.7);
    b.add(box(1.4, 0.35, 1.2), 'accent', 0, 0.8, 2.0);
    for (const x of [-0.7, 0, 0.7]) {
      b.add(box(0.4, 0.3, 1.2), 'glass', x, 2.6, 0.2);
    }
    // Armoured superstructure belts, CIWS, VLS banks and boat bays.
    b.add(wedge(2.9, 0.45, 3.2, 2.1, 2.5), 'body', 0, 2.6, -0.7);
    b.add(box(2.4, 0.16, 0.7), 'accent', 0, 3.15, -0.8);
    for (const side of [-1, 1]) {
      b.add(box(0.08, 0.45, 6.8), 'dark', side * 1.95, 0.9, 0.4);
      b.add(box(0.65, 0.18, 2.6), 'team', side * 1.9, 1.18, 0.4);
      b.add(box(0.6, 0.38, 1.0), 'dark', side * 1.6, 1.36, -1.6);
      b.add(cyl(0.22, 0.22, 1.0, 6), 'accent', side * 1.6, 1.38, -2.25, Math.PI / 2, 0, 0);
      b.add(box(0.5, 0.3, 0.9), 'team', side * 1.62, 1.0, 2.3);
      b.add(box(0.38, 0.16, 0.75), 'accent', side * 1.62, 1.2, 2.3);
    }
    missileCells(b, 0, 1.0, -2.55, 5, 2, 0.24, 'body');
    b.add(box(1.6, 0.16, 0.18), 'accent', 0, 1.52, -1.85);
    b.add(box(0.22, 1.2, 0.22), 'dark', 1.1, 3.2, -0.5);
    b.add(box(1.0, 0.08, 0.35), 'team', 1.1, 3.8, -0.5, 0, 0.45, 0);
    t.add(cyl(0.95, 1.2, 0.6, 6), 'team', 0, 0.4, 0);
    t.add(box(0.22, 0.22, 3.2), 'dark', 0, 0.6, 1.6);
    t.add(box(0.22, 0.22, 3.2), 'accent', -0.5, 0.6, 1.5);
    t.add(box(0.22, 0.22, 3.2), 'accent', 0.5, 0.6, 1.5);
    t.add(box(0.7, 0.22, 0.5), 'glass', 0, 0.82, -0.35);
  },
  { turret: true, turretOffset: { x: 0, y: 1.2, z: 2.7 } },
);

// ── Buildings ───────────────────────────────────────────────────────────────

const factory = make(
  (b) => {
    b.add(box(10.0, 0.5, 8.0), 'dark', 0, 0.25, 0);
    b.add(box(8.8, 3.8, 7.0), 'body', 0, 2.3, 0);
    b.add(box(9.2, 0.5, 7.4), 'team', 0, 4.3, 0);
    b.add(box(5.4, 2.6, 0.4), 'dark', 0, 1.7, 3.65);
    b.add(box(5.6, 0.18, 0.5), 'accent', 0, 2.7, 3.7);
    b.add(box(0.9, 2.0, 0.9), 'dark', -3.4, 5.0, -2.3);
    b.add(box(0.9, 1.2, 0.9), 'dark', 3.4, 4.6, -2.3);
    for (const x of [-2.0, 0, 2.0]) {
      b.add(box(0.25, 1.5, 0.2), 'glass', x, 2.1, 3.68);
    }
    b.add(box(1.3, 0.5, 1.3), 'team', 0, 4.8, 1.8);
    b.add(ico(0.22, 0), 'glow', 0, 5.2, 1.8);
    for (const x of [-4.2, 4.2]) {
      b.add(box(0.7, 1.4, 0.3), 'dark', x, 1.0, 3.9);
    }
  },
  {},
);

const airpad = make(
  (b) => {
    b.add(cyl(6.2, 6.5, 0.6, 6), 'dark', 0, 0.3, 0);
    b.add(cyl(5.4, 5.6, 0.35, 6), 'body', 0, 0.75, 0);
    b.add(torus(3.4, 0.18), 'team', 0, 0.98, 0, Math.PI / 2, 0, 0);
    b.add(box(0.25, 3.4, 0.25), 'dark', 4.4, 2.2, -3.7);
    b.add(box(2.0, 1.3, 1.8), 'team', 4.4, 4.1, -3.7);
    b.add(box(2.4, 0.16, 2.2), 'glass', 4.4, 4.8, -3.7);
    b.add(box(1.2, 0.4, 1.2), 'body', -3.8, 1.0, 3.2);
    b.add(ico(0.16, 0), 'glow', -3.8, 1.3, 3.2);
    for (const a of [0, 1, 2, 3]) {
      const ang = (a / 4) * Math.PI * 2;
      b.add(box(0.35, 0.18, 0.35), 'glow', Math.sin(ang) * 4.8, 0.95, Math.cos(ang) * 4.8);
    }
  },
  {},
);

const navalyard = make(
  (b) => {
    b.add(box(11.0, 0.7, 8.0), 'dark', 0, 0.15, 0);
    b.add(box(9.6, 0.4, 6.8), 'body', 0, 0.6, 0);
    b.add(box(8.0, 2.8, 1.0), 'body', 0, 2.2, -2.8);
    b.add(box(1.0, 2.4, 5.6), 'body', -4.0, 2.0, 0);
    b.add(box(1.0, 2.4, 5.6), 'body', 4.0, 2.0, 0);
    b.add(box(8.8, 0.4, 0.7), 'team', 0, 3.8, -2.8);
    b.add(box(0.3, 4.2, 0.3), 'dark', -4.0, 4.4, -2.8);
    b.add(box(4.4, 0.3, 0.3), 'accent', -1.9, 6.3, -2.8);
    b.add(ico(0.18, 0), 'glow', 0.3, 6.3, -2.8);
    b.add(box(2.0, 1.4, 2.0), 'team', 3.6, 1.8, 2.0);
    b.add(box(1.3, 0.4, 1.3), 'glass', 3.6, 2.7, 2.0);
    for (const x of [-3.6, 3.6]) {
      for (const z of [-1.2, 2.4]) {
        b.add(cyl(0.32, 0.32, 0.9, 6), 'accent', x, 0.9, z);
      }
    }
  },
  {},
);

const powerPlant = make(
  (b) => {
    b.add(cyl(5.0, 5.4, 0.6, 6), 'dark', 0, 0.3, 0);
    b.add(box(4.0, 1.4, 3.0), 'body', -0.6, 1.4, 0.6);
    b.add(box(2.6, 2.8, 2.2), 'team', 1.6, 2.4, -0.8);
    for (const x of [-1.8, 0.8]) {
      b.add(cyl(1.2, 1.6, 4.2, 8), 'body', x, 3.6, 0.1);
      b.add(cyl(1.35, 1.35, 0.2, 8), 'accent', x, 5.75, 0.1);
      b.add(cyl(1.3, 1.3, 0.16, 8), 'glow', x, 5.55, 0.1);
    }
    b.add(ico(0.35, 1), 'glow', 1.6, 3.2, 0.5);
    b.add(box(0.25, 1.8, 0.25), 'dark', 2.2, 4.0, -1.0);
    b.add(box(1.2, 0.25, 1.2), 'team', -1.8, 0.95, -1.4);
  },
  {},
);

const power = make(
  (b) => {
    b.add(cyl(2.7, 2.9, 0.35, 6), 'dark', 0, 0.2, 0);
    b.add(box(2.1, 1.1, 1.7), 'body', -0.35, 1.05, 0.2);
    b.add(box(0.9, 1.8, 1.2), 'team', 1.45, 1.45, -0.25);
    b.add(cyl(0.75, 1.02, 2.6, 8), 'body', -0.45, 2.4, 0.15);
    b.add(cyl(0.78, 0.78, 0.22, 8), 'accent', -0.45, 3.72, 0.15);
    b.add(cyl(0.7, 0.7, 0.14, 8), 'glow', -0.45, 3.5, 0.15);
    b.add(box(0.18, 1.3, 0.18), 'accent', 0.95, 2.5, 0.75);
    b.add(ico(0.24, 0), 'glow', 0.95, 3.2, 0.75);
  },
  {},
);

const mexCrystal = make(
  (b) => {
    b.add(cyl(3.4, 3.8, 0.5, 6), 'dark', 0, 0.3, 0);
    b.add(box(3.0, 0.5, 2.4), 'body', 0, 0.8, 0);
    b.add(box(0.6, 2.8, 0.6), 'dark', -0.9, 2.2, 0);
    b.add(box(0.6, 2.8, 0.6), 'dark', 0.9, 2.2, 0);
    b.add(box(2.2, 0.4, 0.5), 'accent', 0, 3.4, 0);
    b.add(box(0.25, 1.4, 0.25), 'accent', 0, 3.9, 0.4);
    b.add(box(1.8, 1.2, 1.8), 'team', 0, 1.4, -1.1);
    b.add(ico(0.5, 0), 'glow', 0, 2.2, 0.6);
    b.add(cone(0.35, 1.2, 5), 'glow', 0, 2.0, 1.3);
  },
  {},
);

const storage = make(
  (b) => {
    b.add(cyl(4.6, 5.0, 0.6, 6), 'dark', 0, 0.3, 0);
    b.add(box(6.6, 0.4, 5.6), 'body', 0, 0.8, 0);
    for (const [x, z] of [
      [-2.0, 1.1],
      [1.8, 1.1],
      [-0.2, -1.7],
    ]) {
      b.add(cyl(1.35, 1.35, 2.6, 10), 'body', x, 2.1, z);
      b.add(cyl(1.38, 1.38, 0.2, 10), 'team', x, 3.4, z);
      b.add(cyl(0.25, 0.25, 0.3, 6), 'dark', x, 3.6, z);
    }
    b.add(box(0.25, 0.25, 4.5), 'accent', 0, 1.3, 0);
    b.add(ico(0.16, 0), 'glow', 0, 1.6, 2.3);
  },
  {},
);

const radar = make(
  (b, t) => {
    b.add(cyl(3.0, 3.4, 0.5, 6), 'dark', 0, 0.3, 0);
    b.add(box(2.3, 1.5, 2.0), 'body', 0, 1.2, 0);
    b.add(box(0.5, 5.8, 0.5), 'dark', 0, 4.3, 0);
    b.add(box(0.9, 0.5, 0.9), 'team', 0, 1.8, 0);
    t.add(cyl(0.25, 0.45, 0.4, 6), 'team', 0, 0.2, 0);
    t.add(box(0.3, 0.3, 1.0), 'dark', 0, 0.7, -0.2);
    t.add(cyl(1.7, 0.35, 0.45, 10), 'body', 0, 1.2, 0, Math.PI / 2.8, 0, 0);
    t.add(ico(0.16, 0), 'glow', 0, 1.5, -0.7);
  },
  { turret: true, turretOffset: { x: 0, y: 7.2, z: 0 } },
);

const shield = make(
  (b) => {
    b.add(cyl(4.2, 4.6, 0.5, 6), 'dark', 0, 0.3, 0);
    b.add(cyl(1.4, 2.0, 1.2, 6), 'body', 0, 1.2, 0);
    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * Math.PI * 2;
      const px = Math.sin(a) * 3.0;
      const pz = Math.cos(a) * 3.0;
      b.add(box(0.45, 3.0, 0.45), 'team', px, 2.0, pz, 0, a, 0);
      b.add(ico(0.2, 0), 'glow', px, 3.6, pz);
    }
    b.add(torus(1.5, 0.12), 'team', 0, 2.6, 0, Math.PI / 2, 0, 0);
    b.add(ico(0.7, 1), 'glow', 0, 2.6, 0);
    b.add(cyl(0.2, 0.5, 2.8, 6), 'glass', 0, 3.7, 0);
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      const px = Math.sin(a) * 3.35;
      const pz = Math.cos(a) * 3.35;
      b.add(wedge(0.75, 0.5, 0.7, 0.5, 0.5), 'body', px, 0.35, pz, 0, a, 0);
      b.add(box(0.5, 0.06, 0.28), 'team', px, 0.86, pz, 0, a, 0);
      if (i % 2 === 0) b.add(ico(0.08, 0), 'glow', px, 0.96, pz);
    }
    b.add(cyl(1.05, 1.25, 0.35, 6), 'dark', 0, 1.95, 0);
  },
  {},
);

const turret = make(
  (b, t) => {
    b.add(cyl(2.3, 2.7, 0.6, 6), 'dark', 0, 0.3, 0);
    b.add(cyl(1.7, 2.0, 0.7, 6), 'body', 0, 0.95, 0);
    b.add(box(0.5, 0.8, 0.5), 'team', 0, 1.5, -0.8);
    t.add(cyl(1.1, 1.3, 0.6, 6), 'team', 0, 0.3, 0);
    t.add(wedge(1.3, 0.55, 1.35, 0.95, 0.95), 'body', 0, 0.55, -0.1);
    t.add(box(0.13, 0.13, 2.2), 'dark', -0.28, 0.8, 1.1);
    t.add(box(0.13, 0.13, 2.2), 'dark', 0.28, 0.8, 1.1);
    t.add(cyl(0.2, 0.2, 0.45, 6), 'accent', -0.28, 0.8, 2.2, Math.PI / 2, 0, 0);
    t.add(cyl(0.2, 0.2, 0.45, 6), 'accent', 0.28, 0.8, 2.2, Math.PI / 2, 0, 0);
    t.add(box(0.4, 0.22, 0.35), 'glass', 0.38, 1.0, -0.55);
    t.add(ico(0.13, 0), 'glow', 0, 1.15, -0.4);
    t.add(box(0.8, 0.09, 0.55), 'accent', 0, 1.12, 0.45);
  },
  { turret: true, turretOffset: { x: 0, y: 1.3, z: 0 } },
);

const aaBuilding = make(
  (b, t) => {
    b.add(cyl(2.2, 2.6, 0.6, 6), 'dark', 0, 0.3, 0);
    b.add(box(2.2, 0.8, 2.0), 'body', 0, 1.0, 0);
    b.add(box(0.5, 2.4, 0.5), 'dark', -1.4, 2.2, -1.0);
    b.add(ico(0.16, 0), 'glow', -1.4, 3.5, -1.0);
    t.add(cyl(0.9, 1.1, 0.4, 6), 'team', 0, 0.2, 0);
    t.add(box(1.8, 0.8, 1.6), 'dark', 0, 0.65, 0);
    for (const x of [-0.5, 0.5]) {
      t.add(cyl(0.2, 0.2, 1.4, 6), 'accent', x, 0.9, 0.5, Math.PI / 2, 0, 0);
    }
    t.add(box(0.6, 0.25, 0.6), 'glass', 0, 1.1, -0.3);
    missileCells(t, 0, 0.35, -0.75, 3, 2, 0.28, 'body');
    t.add(box(0.16, 1.1, 0.16), 'dark', -0.68, 1.15, -0.2);
    t.add(box(0.9, 0.08, 0.5), 'team', -0.68, 1.7, -0.2, 0, 0.45, 0);
    t.add(box(1.4, 0.1, 0.45), 'accent', 0, 1.1, 0.45);
  },
  { turret: true, turretOffset: { x: 0, y: 1.5, z: 0 } },
);

const artilleryBuilding = make(
  (b, t) => {
    b.add(cyl(3.0, 3.4, 0.7, 6), 'dark', 0, 0.35, 0);
    b.add(box(3.2, 0.8, 3.2), 'body', 0, 1.1, 0);
    b.add(box(1.0, 1.0, 1.0), 'team', 0, 1.9, -1.0);
    b.add(box(0.15, 1.5, 0.15), 'dark', 1.5, 2.4, -1.0);
    t.add(cyl(1.2, 1.4, 0.5, 6), 'team', 0, 0.3, 0);
    t.add(wedge(1.7, 0.55, 2.0, 1.2, 1.4), 'body', 0, 0.55, 0);
    const barrel = box(0.22, 0.22, 5.4);
    barrel.rotateX(-0.22);
    t.add(barrel, 'dark', 0, 1.2, 1.4);
    t.add(cyl(0.3, 0.3, 1.2, 6), 'body', 0, 1.23, 0.55, Math.PI / 2 - 0.22, 0, 0);
    t.add(box(0.5, 0.2, 0.5), 'accent', 0, 1.4, 3.9);
    t.add(box(0.7, 0.2, 0.55), 'glass', 0.65, 1.1, -0.5);
    t.add(box(0.18, 1.4, 0.18), 'dark', -0.55, 1.5, -0.8);
    t.add(box(0.7, 0.08, 0.35), 'team', -0.55, 2.2, -0.8, 0, 0.4, 0);
    for (const side of [-1, 1]) {
      t.add(box(0.5, 0.14, 1.7), 'accent', side * 0.62, 0.96, 0.7);
      b.add(box(0.45, 0.2, 1.1), 'accent', side * 1.55, 0.22, -0.9);
    }
  },
  { turret: true, turretOffset: { x: 0, y: 1.6, z: 0 } },
);

const converter = make(
  (b) => {
    b.add(cyl(5.2, 5.8, 0.6, 6), 'dark', 0, 0.3, 0);
    b.add(box(3.6, 1.8, 3.8), 'body', 0, 1.4, 0);
    b.add(box(2.4, 0.8, 2.6), 'team', 0, 2.7, 0);
    for (const [x, z] of [
      [-2.0, 1.5],
      [2.0, 1.5],
      [-2.0, -1.5],
      [2.0, -1.5],
    ]) {
      b.add(cyl(0.55, 0.7, 2.6, 6), 'body', x, 2.1, z);
      b.add(ico(0.16, 0), 'glow', x, 3.5, z);
    }
    b.add(torus(2.3, 0.12), 'accent', 0, 3.8, 0, Math.PI / 2, 0, 0);
    b.add(torus(1.4, 0.1), 'team', 0, 4.2, 0, Math.PI / 2, 0, 0);
    b.add(cyl(0.18, 0.5, 2.2, 6), 'glass', 0, 5.3, 0);
    b.add(ico(0.3, 1), 'glow', 0, 6.6, 0);
    b.add(box(1.2, 1.2, 1.2), 'dark', 2.7, 1.1, -2.3);
  },
  {},
);

const gantry = make(
  (b) => {
    b.add(box(12.0, 0.5, 9.5), 'dark', 0, 0.25, 0);
    b.add(box(10.6, 0.35, 8.2), 'team', 0, 0.62, 0);
    for (const x of [-4.9, 4.9]) {
      b.add(box(0.9, 7.8, 0.9), 'body', x, 4.1, -3.4);
      b.add(box(0.9, 7.8, 0.9), 'body', x, 4.1, 3.0);
      b.add(box(1.0, 0.5, 3.8), 'team', x, 8.0, -2.1);
    }
    b.add(box(10.8, 0.8, 0.8), 'body', 0, 8.3, -2.1);
    b.add(box(2.2, 0.45, 2.2), 'dark', 0, 8.9, -2.1);
    b.add(box(0.25, 2.2, 0.25), 'accent', 0, 7.2, 0.8);
    b.add(box(0.25, 2.2, 0.25), 'accent', 0, 7.2, -2.1);
    b.add(box(3.8, 0.3, 0.3), 'accent', 0, 6.2, 0.8);
    for (const z of [-2.0, 0, 2.0]) {
      b.add(box(5.4, 0.22, 0.28), 'glass', 0, 0.9, z);
    }
    b.add(box(1.8, 1.2, 1.4), 'body', 3.6, 1.4, 2.2);
    b.add(ico(0.2, 0), 'glow', 3.6, 2.1, 2.9);
    b.add(ico(0.25, 0), 'glow', 0, 9.1, -2.1);
  },
  {},
);

const wall = make(
  (b) => {
    b.add(cyl(3.2, 3.4, 0.5, 6), 'dark', 0, 0.25, 0);
    b.add(cyl(2.8, 3.0, 1.9, 6), 'body', 0, 1.25, 0);
    b.add(cyl(2.2, 2.6, 0.55, 6), 'team', 0, 2.45, 0);
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      const px = Math.sin(a) * 2.8;
      const pz = Math.cos(a) * 2.8;
      b.add(wedge(0.9, 0.55, 0.55, 0.65, 0.4), 'dark', px, 1.0, pz, 0, a, 0);
      b.add(box(0.7, 0.35, 0.4), 'accent', px, 2.7, pz, 0, a, 0);
      if (i % 2 === 0) b.add(ico(0.09, 0), 'glow', px, 2.95, pz);
    }
    b.add(box(1.2, 0.7, 1.2), 'dark', 0, 2.95, 0);
    b.add(box(0.8, 0.25, 0.8), 'team', 0, 3.4, 0);
    b.add(ico(0.15, 0), 'glow', 0, 3.58, 0);
  },
  {},
);

const generic = make(
  (b) => {
    b.add(box(2.0, 1.0, 2.0), 'body', 0, 0.5, 0);
    b.add(box(1.0, 0.4, 1.0), 'team', 0, 1.2, 0);
    b.add(ico(0.2, 0), 'glow', 0, 1.6, 0);
  },
  {},
);

// ── Transports, naval constructors and naval structures ─────────────────────

const transport1 = make(
  (b) => {
    b.add(box(1.2, 0.65, 3.0), 'body', 0, 0, 0);
    b.add(box(0.9, 0.3, 0.85), 'glass', 0, 0.35, 1.0);
    b.add(box(1.7, 0.12, 0.8), 'team', 0, 0.2, -0.2);
    b.add(box(0.7, 0.5, 1.2), 'dark', 0, -0.55, -0.4);
    b.add(box(0.14, 0.9, 0.8), 'dark', 0, 0.5, -1.25);
    for (const x of [-1.8, 1.8]) {
      b.add(box(0.7, 0.15, 0.9), 'team', x, 0.05, -0.1);
      b.add(cyl(0.18, 0.24, 0.5, 6), 'dark', x, 0.05, -0.1);
      b.add(cyl(1.15, 1.15, 0.05, 12), 'dark', x, 0.35, -0.1);
      b.add(ico(0.08, 0), 'glow', x, 0.38, -0.1);
    }
    b.add(ico(0.1, 0), 'glow', 0, -0.9, -0.4);
  },
  {},
);

const transport2 = make(
  (b) => {
    b.add(box(1.7, 0.9, 4.0), 'body', 0, 0, 0);
    b.add(box(1.2, 0.35, 1.1), 'glass', 0, 0.55, 1.4);
    b.add(box(2.4, 0.15, 1.1), 'team', 0, 0.35, -0.4);
    b.add(box(1.1, 0.8, 1.8), 'dark', 0, -0.8, -0.5);
    b.add(box(0.25, 1.0, 0.9), 'dark', 0, 0.7, -1.7);
    for (const [x, z] of [
      [-1.9, 1.2],
      [1.9, 1.2],
      [-1.9, -1.0],
      [1.9, -1.0],
    ]) {
      b.add(box(1.2, 0.16, 0.45), 'team', x! * 0.72, 0.1, z);
      b.add(cyl(0.24, 0.32, 0.55, 6), 'dark', x, 0.1, z);
      b.add(cyl(1.35, 1.35, 0.06, 12), 'dark', x, 0.48, z);
      b.add(ico(0.09, 0), 'glow', x, 0.51, z);
    }
    b.add(ico(0.15, 0), 'glow', 0, -1.2, -0.5);
    b.add(box(0.2, 0.35, 0.2), 'accent', -1.1, 0.65, 0.8);
    b.add(box(0.2, 0.35, 0.2), 'accent', 1.1, 0.65, 0.8);
  },
  {},
);

const navalEngineer = make(
  (b, t) => {
    b.add(cyl(1.15, 1.55, 0.45, 6), 'dark', 0, -0.2, 0);
    b.add(box(2.1, 0.65, 3.6), 'body', 0, 0.35, 0);
    b.add(cone(0.75, 1.4, 4), 'body', 0, 0.4, 2.0, Math.PI / 2, 0, 0);
    b.add(box(1.25, 0.9, 1.1), 'team', 0, 1.0, -0.8);
    b.add(box(0.75, 0.45, 0.7), 'glass', 0, 1.55, -0.8);
    b.add(box(0.18, 2.2, 0.18), 'dark', -0.75, 1.65, 0.55);
    b.add(box(1.8, 0.16, 0.16), 'accent', 0.05, 2.75, 0.55);
    b.add(ico(0.14, 0), 'glow', 0.9, 2.45, 0.55);
    b.add(box(0.5, 0.25, 0.5), 'accent', 0.6, 0.68, 0.5);
    t.add(cyl(0.5, 0.6, 0.35, 6), 'team', 0, 0.15, -1.0);
    t.add(box(0.12, 0.12, 1.0), 'dark', 0, 0.3, -0.7);
  },
  { turret: true, turretOffset: { x: 0, y: 0.9, z: -0.8 } },
);

const navalEngineer2 = make(
  (b, t) => {
    b.add(cyl(1.6, 2.1, 0.6, 6), 'dark', 0, -0.2, 0);
    b.add(box(2.9, 0.85, 5.2), 'body', 0, 0.45, 0);
    b.add(cone(1.0, 1.8, 4), 'body', 0, 0.5, 2.9, Math.PI / 2, 0, 0);
    b.add(box(1.7, 1.1, 1.6), 'team', 0, 1.35, -0.9);
    b.add(box(1.0, 0.5, 0.9), 'glass', 0, 2.05, -0.9);
    for (const x of [-1.0, 1.0]) {
      b.add(box(0.2, 2.8, 0.2), 'dark', x, 2.1, 0.8);
      b.add(box(1.4, 0.16, 0.16), 'accent', x * 0.4, 3.5, 0.8);
      b.add(ico(0.14, 0), 'glow', x * 0.4 + 0.55, 3.2, 0.8);
    }
    b.add(box(1.3, 0.3, 1.0), 'accent', 0.35, 1.05, 0.9);
    b.add(box(0.7, 1.0, 0.7), 'dark', -0.9, 1.2, -1.7);
    t.add(cyl(0.8, 0.9, 0.4, 6), 'team', 0, 0.15, -1.1);
    t.add(box(0.14, 0.14, 1.5), 'dark', 0, 0.35, -0.8);
  },
  { turret: true, turretOffset: { x: 0, y: 1.2, z: -1.1 } },
);

const tidalGenerator = make(
  (b) => {
    b.add(cyl(2.8, 3.1, 0.45, 6), 'dark', 0, -0.1, 0);
    b.add(box(2.8, 0.5, 2.4), 'body', 0, 0.3, 0);
    b.add(box(1.1, 1.0, 1.0), 'team', 0.8, 1.0, 0.6);
    b.add(cyl(0.2, 0.3, 3.2, 6), 'body', -0.8, 2.0, 0);
    b.add(cyl(0.9, 0.9, 0.25, 10), 'accent', -0.8, 3.5, 0);
    b.add(torus(1.2, 0.1), 'accent', -0.8, 2.9, 0, Math.PI / 2, 0, 0);
    b.add(ico(0.18, 0), 'glow', -0.8, 3.7, 0);
    for (const z of [-0.8, 0.8]) {
      b.add(cyl(0.1, 0.12, 1.2, 5), 'dark', 1.3, 1.3, z);
      b.add(ico(0.1, 0), 'glow', 1.3, 1.95, z);
    }
  },
  {},
);

const tidalArray = make(
  (b) => {
    b.add(cyl(4.9, 5.3, 0.6, 6), 'dark', 0, -0.15, 0);
    b.add(box(8.0, 0.45, 6.6), 'body', 0, 0.5, 0);
    for (const [x, z] of [
      [-2.3, -1.8],
      [2.3, -1.8],
      [-2.3, 1.8],
      [2.3, 1.8],
    ]) {
      b.add(cyl(0.25, 0.35, 4.0, 6), 'body', x, 2.5, z);
      b.add(cyl(1.0, 1.0, 0.25, 10), 'accent', x, 4.6, z);
      b.add(torus(1.35, 0.1), 'accent', x, 3.8, z, Math.PI / 2, 0, 0);
      b.add(ico(0.2, 0), 'glow', x, 4.85, z);
    }
    b.add(box(3.0, 1.0, 2.0), 'team', 0, 1.35, 0);
    b.add(box(1.2, 0.5, 1.2), 'glass', 0, 2.0, 0);
    b.add(torus(2.0, 0.12), 'team', 0, 0.9, 0, Math.PI / 2, 0, 0);
  },
  {},
);

const sonarBuoy = make(
  (b, t) => {
    b.add(cyl(2.4, 2.7, 0.45, 6), 'dark', 0, -0.1, 0);
    b.add(cyl(1.1, 1.4, 0.8, 8), 'body', 0, 0.5, 0);
    b.add(box(0.35, 2.8, 0.35), 'dark', 0, 2.0, 0);
    b.add(ico(0.3, 1), 'team', 0, 3.5, 0);
    t.add(cyl(0.2, 0.3, 0.3, 6), 'team', 0, 0.2, 0);
    t.add(torus(1.15, 0.08), 'accent', 0, 0.8, 0, Math.PI / 3, 0, 0);
    t.add(ico(0.13, 0), 'glow', 0, 1.1, -0.8);
  },
  { turret: true, turretOffset: { x: 0, y: 3.2, z: 0 } },
);

const sonarArray = make(
  (b, t) => {
    b.add(cyl(4.2, 4.6, 0.55, 6), 'dark', 0, -0.15, 0);
    b.add(box(6.8, 0.45, 5.4), 'body', 0, 0.4, 0);
    b.add(box(2.0, 1.4, 2.0), 'team', 0, 1.25, 0);
    b.add(box(0.45, 4.8, 0.45), 'dark', 0, 3.6, 0);
    b.add(ico(0.35, 1), 'team', 0, 6.0, 0);
    t.add(cyl(0.3, 0.4, 0.4, 6), 'team', 0, 0.2, 0);
    t.add(torus(2.1, 0.12), 'accent', 0, 1.1, 0, Math.PI / 2.4, 0, 0);
    t.add(torus(1.45, 0.1), 'team', 0, 1.45, 0, Math.PI / 2.4, 0, 0);
    t.add(ico(0.18, 0), 'glow', 0, 1.6, -1.1);
  },
  { turret: true, turretOffset: { x: 0, y: 5.5, z: 0 } },
);

const coastalBattery = make(
  (b, t) => {
    b.add(cyl(2.6, 2.9, 0.5, 6), 'dark', 0, -0.1, 0);
    b.add(wedge(2.7, 0.8, 2.7, 2.15, 2.1), 'body', 0, 0.15, 0);
    b.add(wedge(1.2, 0.8, 1.2, 0.9, 0.9), 'team', -0.7, 0.9, 0.4);
    b.add(box(0.3, 1.5, 0.3), 'dark', 1.0, 1.4, -0.8);
    b.add(box(0.9, 0.08, 0.4), 'team', 1.0, 2.1, -0.8, 0, 0.45, 0);
    for (const side of [-1, 1]) {
      b.add(box(0.42, 0.3, 1.0), 'dark', side * 1.25, 0.8, -0.45);
      b.add(box(0.48, 0.12, 0.65), 'accent', side * 1.25, 0.98, -0.45);
      b.add(box(0.25, 0.16, 0.28), 'glow', side * 1.05, 0.92, 1.05);
    }
    t.add(cyl(1.15, 1.35, 0.55, 6), 'team', 0, 0.25, 0);
    t.add(wedge(1.7, 0.55, 1.65, 1.2, 1.15), 'body', 0, 0.55, 0);
    t.add(box(0.18, 0.18, 2.8), 'dark', 0, 1.0, 1.0);
    t.add(cyl(0.28, 0.28, 0.8, 6), 'body', 0, 1.0, 0.55, Math.PI / 2, 0, 0);
    t.add(box(0.42, 0.18, 0.4), 'accent', 0, 1.0, 2.3);
    t.add(box(0.55, 0.18, 0.4), 'glass', 0.48, 1.1, -0.45);
    t.add(ico(0.15, 0), 'glow', 0, 1.3, -0.5);
  },
  { turret: true, turretOffset: { x: 0, y: 1.4, z: 0 } },
);

const coastalCannon = make(
  (b, t) => {
    b.add(cyl(4.2, 4.6, 0.6, 6), 'dark', 0, -0.15, 0);
    b.add(box(7.4, 0.6, 5.0), 'body', 0, 0.45, 0);
    b.add(wedge(2.4, 1.0, 1.8, 1.7, 1.2), 'team', -1.5, 0.8, 0.4);
    b.add(box(0.45, 2.4, 0.45), 'dark', 2.0, 1.8, -1.2);
    b.add(box(1.4, 0.18, 1.4), 'team', 2.0, 3.0, -1.2);
    for (const side of [-1, 1]) {
      b.add(box(0.5, 0.35, 1.5), 'dark', side * 3.2, 0.95, -0.4);
      b.add(box(0.55, 0.14, 0.8), 'accent', side * 3.2, 1.16, -0.4);
      b.add(box(0.35, 0.2, 0.5), 'glow', side * 2.7, 1.15, 1.7);
    }
    t.add(cyl(1.7, 1.9, 0.65, 8), 'team', 0, 0.35, 0);
    t.add(wedge(2.7, 0.75, 2.3, 1.9, 1.8), 'body', 0, 0.65, 0);
    for (const x of [-0.55, 0.55]) {
      t.add(box(0.25, 0.25, 4.2), 'dark', x, 1.25, 1.7);
      t.add(cyl(0.35, 0.35, 0.9, 6), 'body', x, 1.25, 0.85, Math.PI / 2, 0, 0);
      t.add(ico(0.12, 0), 'glow', x, 1.45, 3.7);
    }
    t.add(box(0.6, 0.3, 0.6), 'accent', 0, 1.7, -0.8);
    t.add(box(0.7, 0.18, 0.45), 'glass', 0.75, 1.35, -0.8);
  },
  { turret: true, turretOffset: { x: 0, y: 1.8, z: 0 } },
);

const repairBuoy = make(
  (b, t) => {
    b.add(cyl(2.6, 2.8, 0.45, 6), 'dark', 0, -0.1, 0);
    b.add(box(2.5, 0.55, 2.2), 'body', 0, 0.4, 0);
    b.add(box(1.2, 1.0, 1.1), 'team', -0.5, 1.2, -0.3);
    b.add(box(0.2, 2.6, 0.2), 'dark', 0.8, 1.8, 0.5);
    b.add(box(1.6, 0.18, 0.18), 'accent', 0.1, 3.0, 0.5);
    b.add(ico(0.14, 0), 'glow', -0.6, 2.6, 0.5);
    t.add(cyl(0.55, 0.7, 0.35, 6), 'team', 0, 0.2, -0.6);
    t.add(box(0.12, 0.12, 1.2), 'accent', 0, 0.35, 0.1);
  },
  { turret: true, turretOffset: { x: 0, y: 2.6, z: 0.1 } },
);

const fleetDrydock = make(
  (b, t) => {
    b.add(box(9.5, 0.55, 6.8), 'dark', 0, -0.15, 0);
    b.add(box(8.6, 0.35, 5.8), 'body', 0, 0.35, 0);
    for (const x of [-3.4, 3.4]) {
      b.add(box(0.7, 4.4, 0.7), 'body', x, 2.5, -2.1);
      b.add(box(0.7, 4.4, 0.7), 'body', x, 2.5, 2.0);
      b.add(box(1.0, 0.4, 2.3), 'team', x, 4.7, 0);
      b.add(ico(0.15, 0), 'glow', x, 4.9, 0);
    }
    b.add(box(7.8, 0.35, 0.5), 'accent', 0, 4.9, -2.05);
    b.add(box(2.0, 1.2, 1.6), 'team', 2.5, 1.2, 1.8);
    b.add(box(1.0, 0.4, 0.8), 'glass', 2.5, 1.9, 1.8);
    t.add(cyl(0.9, 1.1, 0.4, 6), 'team', 0, 0.2, 0);
    t.add(box(0.3, 0.3, 4.0), 'accent', -1.6, 0.6, 0);
    t.add(box(0.3, 0.3, 4.0), 'accent', 1.6, 0.6, 0);
    t.add(ico(0.18, 0), 'glow', 0, 0.7, -1.8);
  },
  { turret: true, turretOffset: { x: 0, y: 4.6, z: 0 } },
);

const factory1 = make(
  (b) => {
    // Rear assembly hall and two forward production wings form a U around an
    // open courtyard. The matching `u` plot removes the front-centre hex.
    b.add(box(6.6, 2.8, 2.4), 'body', 0, 1.7, -2.5);
    b.add(box(6.9, 0.3, 2.5), 'team', 0, 3.15, -2.5);
    b.add(box(3.2, 1.7, 0.2), 'dark', 0, 1.35, -1.25);
    b.add(box(3.3, 0.16, 0.24), 'accent', 0, 2.25, -1.25);
    for (const x of [-1.1, 0, 1.1]) {
      b.add(box(0.2, 1.15, 0.18), 'glass', x, 1.45, -1.12);
    }
    b.add(box(0.8, 0.45, 0.8), 'team', -2.4, 3.5, -2.5);
    b.add(box(0.8, 0.8, 0.8), 'dark', 2.4, 3.6, -2.5);
    b.add(ico(0.16, 0), 'glow', 2.4, 4.1, -2.5);

    for (const side of [-1, 1]) {
      const x = side * 2.6;
      b.add(box(2.1, 2.6, 4.6), 'body', x, 1.55, 0.7);
      b.add(box(2.25, 0.28, 4.7), 'team', x, 2.98, 0.7);
      b.add(box(1.2, 1.3, 0.18), 'glass', x, 1.55, 3.02);
      b.add(box(1.35, 0.18, 0.22), 'accent', x, 2.35, 3.05);
      b.add(box(0.25, 1.9, 0.25), 'dark', side * 3.55, 2.4, -1.3);
      b.add(box(0.28, 0.35, 0.28), 'glow', side * 3.55, 3.45, -1.3);
      for (const z of [0.1, 1.2, 2.3]) {
        b.add(box(0.12, 0.08, 0.32), 'glow', side * 1.5, 2.84, z);
      }
    }
  },
  { offsetZ: 0.35 },
);

const airpad1 = make(
  (b) => {
    b.add(cyl(4.0, 4.2, 0.5, 6), 'dark', 0, 0.25, 0);
    b.add(cyl(3.4, 3.55, 0.3, 6), 'body', 0, 0.65, 0);
    b.add(torus(2.25, 0.16), 'team', 0, 0.86, 0, Math.PI / 2, 0, 0);
    b.add(box(0.22, 3.0, 0.22), 'dark', 3.1, 1.9, -2.7);
    b.add(box(1.5, 1.0, 1.4), 'team', 3.1, 3.4, -2.7);
    b.add(box(1.7, 0.14, 1.6), 'glass', 3.1, 4.0, -2.7);
    b.add(box(0.9, 0.3, 0.9), 'body', -2.8, 0.9, 2.3);
    for (const a of [0, 1, 2, 3]) {
      const ang = (a / 4) * Math.PI * 2;
      b.add(box(0.3, 0.14, 0.3), 'glow', Math.sin(ang) * 3.0, 0.84, Math.cos(ang) * 3.0);
    }
  },
  {},
);

const navalyard1 = make(
  (b) => {
    b.add(box(8.0, 0.55, 5.8), 'dark', 0, 0.15, 0);
    b.add(box(7.0, 0.35, 4.8), 'body', 0, 0.5, 0);
    b.add(box(5.8, 2.2, 0.8), 'body', 0, 1.7, -2.1);
    b.add(box(0.8, 1.9, 4.2), 'body', -3.0, 1.55, 0);
    b.add(box(0.8, 1.9, 4.2), 'body', 3.0, 1.55, 0);
    b.add(box(6.4, 0.3, 0.6), 'team', 0, 2.9, -2.1);
    b.add(box(0.22, 3.2, 0.22), 'dark', -2.9, 3.2, -2.1);
    b.add(box(2.8, 0.22, 0.22), 'accent', -1.2, 4.6, -2.1);
    b.add(ico(0.14, 0), 'glow', 0.2, 4.6, -2.1);
    b.add(box(1.5, 1.1, 1.5), 'team', 2.7, 1.4, 1.4);
    b.add(box(1.0, 0.3, 1.0), 'glass', 2.7, 2.1, 1.4);
    for (const x of [-2.7, 2.7]) {
      for (const z of [-0.8, 1.6]) b.add(cyl(0.25, 0.25, 0.7, 6), 'accent', x, 0.8, z);
    }
  },
  {},
);

const converter1 = make(
  (b) => {
    b.add(cyl(2.6, 2.8, 0.4, 6), 'dark', 0, 0.2, 0);
    b.add(box(2.2, 0.9, 1.8), 'body', -0.2, 0.95, 0);
    b.add(box(0.9, 1.3, 1.0), 'team', 1.2, 1.4, -0.3);
    b.add(torus(1.05, 0.1), 'accent', -0.5, 2.0, 0, Math.PI / 2, 0, 0);
    b.add(cyl(0.16, 0.3, 2.2, 6), 'body', -0.5, 2.1, 0);
    b.add(ico(0.18, 1), 'glow', -0.5, 3.3, 0);
    b.add(box(0.18, 1.1, 0.18), 'accent', 0.8, 2.2, 0.6);
    b.add(ico(0.1, 0), 'glow', 0.8, 2.8, 0.6);
  },
  {},
);

const radar1 = make(
  (b, t) => {
    b.add(cyl(2.5, 2.7, 0.45, 6), 'dark', 0, 0.25, 0);
    b.add(box(1.7, 1.0, 1.7), 'body', 0, 0.9, 0);
    b.add(box(0.32, 3.6, 0.32), 'dark', 0, 3.0, 0);
    t.add(cyl(0.2, 0.32, 0.3, 6), 'team', 0, 0.2, 0);
    t.add(cyl(1.1, 0.25, 0.35, 10), 'body', 0, 0.8, 0, Math.PI / 2.8, 0, 0);
    t.add(ico(0.12, 0), 'glow', 0, 1.0, -0.5);
  },
  { turret: true, turretOffset: { x: 0, y: 4.8, z: 0 } },
);

const mex2Model = make(
  (b) => {
    b.add(cyl(2.6, 2.9, 0.5, 6), 'dark', 0, 0.2, 0);
    b.add(box(2.9, 0.4, 2.6), 'body', 0, 0.65, 0);
    b.add(cyl(0.45, 0.75, 4.2, 8), 'body', 0, 2.8, 0);
    b.add(torus(1.2, 0.1), 'accent', 0, 3.4, 0, Math.PI / 2, 0, 0);
    b.add(ico(0.24, 1), 'glow', 0, 4.55, 0);
    for (const [x, z] of [
      [-1.25, 0.9],
      [1.25, 0.9],
      [-1.25, -0.9],
      [1.25, -0.9],
    ]) {
      b.add(box(0.4, 1.2, 0.4), 'dark', x, 1.1, z);
      b.add(box(0.28, 0.28, 0.28), 'team', x, 1.8, z);
      b.add(ico(0.08, 0), 'glow', x, 1.95, z);
    }
    b.add(box(0.8, 0.55, 0.75), 'team', 0.9, 1.05, -0.6);
  },
  {},
);

const storage2Model = make(
  (b) => {
    b.add(box(8.6, 0.6, 7.0), 'dark', 0, 0.3, 0);
    b.add(box(7.4, 0.4, 5.8), 'body', 0, 0.8, 0);
    for (const [x, z] of [
      [-2.2, 1.4],
      [2.2, 1.4],
      [-2.2, -1.6],
      [2.2, -1.6],
    ]) {
      b.add(cyl(1.25, 1.25, 3.0, 10), 'body', x, 2.3, z);
      b.add(cyl(1.28, 1.28, 0.2, 10), 'team', x, 3.9, z);
      b.add(cyl(0.22, 0.22, 0.3, 6), 'dark', x, 4.1, z);
    }
    b.add(cyl(1.5, 1.5, 1.2, 8), 'team', 0, 1.4, 0);
    b.add(box(0.3, 0.3, 5.0), 'accent', 0, 1.2, 0);
  },
  {},
);

const shield2Model = make(
  (b) => {
    b.add(cyl(4.8, 5.2, 0.6, 6), 'dark', 0, 0.3, 0);
    b.add(cyl(2.0, 2.5, 1.4, 8), 'body', 0, 1.2, 0);
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2;
      const px = Math.sin(a) * 3.6;
      const pz = Math.cos(a) * 3.6;
      b.add(box(0.55, 4.2, 0.55), 'team', px, 2.7, pz, 0, a, 0);
      b.add(ico(0.24, 0), 'glow', px, 4.9, pz);
    }
    b.add(torus(2.3, 0.14), 'team', 0, 3.0, 0, Math.PI / 2, 0, 0);
    b.add(ico(1.0, 1), 'glow', 0, 3.8, 0);
    b.add(cyl(0.25, 0.6, 4.2, 6), 'glass', 0, 5.0, 0);
  },
  {},
);

const turret2Model = make(
  (b, t) => {
    b.add(cyl(2.8, 3.2, 0.7, 6), 'dark', 0, 0.35, 0);
    b.add(cyl(2.1, 2.4, 0.8, 6), 'body', 0, 1.1, 0);
    b.add(box(0.65, 1.1, 0.65), 'team', 0, 1.8, -1.1);
    t.add(cyl(1.4, 1.65, 0.7, 6), 'team', 0, 0.35, 0);
    t.add(wedge(1.8, 0.7, 1.8, 1.3, 1.25), 'body', 0, 0.65, -0.1);
    for (const x of [-0.4, 0.4]) {
      t.add(box(0.17, 0.17, 3.0), 'dark', x, 1.0, 1.5);
      t.add(cyl(0.24, 0.24, 0.55, 6), 'accent', x, 1.0, 3.05, Math.PI / 2, 0, 0);
      t.add(ico(0.1, 0), 'glow', x, 1.25, 2.9);
    }
    t.add(box(0.7, 0.35, 0.7), 'glass', 0, 1.3, -0.7);
    t.add(box(1.1, 0.1, 0.45), 'team', 0, 1.36, 0.2);
    t.add(box(0.7, 0.45, 0.65), 'dark', -0.95, 1.15, -0.8);
    t.add(box(0.12, 0.9, 0.12), 'dark', 1.0, 1.5, -0.9);
    t.add(ico(0.1, 0), 'glow', 1.0, 1.98, -0.9);
  },
  { turret: true, turretOffset: { x: 0, y: 1.6, z: 0 } },
);

const aa2Model = make(
  (b, t) => {
    b.add(cyl(3.0, 3.35, 0.65, 6), 'dark', 0, 0.35, 0);
    b.add(box(2.8, 0.9, 2.6), 'body', 0, 1.0, 0);
    b.add(box(0.65, 2.6, 0.65), 'dark', -1.8, 2.3, -1.2);
    b.add(ico(0.18, 0), 'glow', -1.8, 3.7, -1.2);
    t.add(cyl(1.1, 1.35, 0.5, 6), 'team', 0, 0.25, 0);
    t.add(wedge(2.4, 0.6, 2.0, 1.8, 1.5), 'dark', 0, 0.65, 0);
    missileCells(t, 0, 0.9, -0.2, 4, 2, 0.3, 'body');
    for (const x of [-0.65, 0, 0.65]) {
      t.add(cyl(0.22, 0.22, 1.8, 6), 'accent', x, 1.1, 0.6, Math.PI / 2 - 0.3, 0, 0);
    }
    t.add(box(0.75, 0.3, 0.75), 'glass', 0, 1.25, -0.5);
    t.add(box(0.16, 1.3, 0.16), 'dark', 0.9, 1.5, -0.8);
    t.add(box(1.0, 0.1, 0.55), 'team', 0.9, 2.1, -0.8, 0, 0.4, 0);
    t.add(box(0.55, 0.6, 0.6), 'dark', -1.0, 1.35, -0.8);
    t.add(ico(0.13, 0), 'glow', -1.0, 1.72, -0.8);
  },
  { turret: true, turretOffset: { x: 0, y: 1.8, z: 0 } },
);

const artillery2Model = make(
  (b, t) => {
    b.add(cyl(4.2, 4.6, 0.75, 6), 'dark', 0, 0.35, 0);
    b.add(box(4.2, 1.0, 3.8), 'body', 0, 1.15, 0);
    b.add(box(1.5, 1.2, 1.5), 'team', -1.4, 1.9, 0.6);
    b.add(box(0.2, 2.2, 0.2), 'dark', 2.0, 2.7, -1.2);
    t.add(cyl(1.7, 1.9, 0.6, 8), 'team', 0, 0.3, 0);
    t.add(wedge(2.5, 0.8, 2.7, 1.8, 2.0), 'body', 0, 0.7, 0);
    for (const x of [-0.55, 0.55]) {
      const barrel = box(0.25, 0.25, 5.2);
      barrel.rotateX(-0.2);
      t.add(barrel, 'dark', x, 1.4, 1.6);
      t.add(cyl(0.34, 0.34, 1.3, 6), 'body', x, 1.43, 0.7, Math.PI / 2 - 0.2, 0, 0);
      t.add(box(0.44, 0.2, 0.5), 'accent', x, 1.62, 3.9);
    }
    t.add(box(0.7, 0.25, 0.7), 'accent', 0, 1.4, 0.8);
    t.add(box(0.9, 0.25, 0.65), 'glass', 0.9, 1.2, -0.65);
    t.add(box(0.18, 1.4, 0.18), 'dark', -0.9, 1.7, -0.9);
    t.add(box(0.9, 0.08, 0.45), 'team', -0.9, 2.4, -0.9, 0, 0.45, 0);
    for (const side of [-1, 1]) {
      b.add(box(0.65, 0.35, 1.7), 'dark', side * 2.2, 0.35, -0.5);
      b.add(box(0.8, 0.18, 0.6), 'accent', side * 2.2, 0.58, 0.25);
      b.add(box(0.45, 0.18, 1.2), 'accent', side * 1.5, 0.75, -1.4);
    }
  },
  { turret: true, turretOffset: { x: 0, y: 2.0, z: 0 } },
);

const wall2Model = make(
  (b) => {
    // Triple plots run diagonally in model space. Build one continuous
    // curtain wall with a bastion on each of the three occupied hex centres.
    const run = Math.PI / 3;
    b.add(box(2.0, 0.45, 9.0), 'dark', 0, 0.22, 0, 0, run, 0);
    b.add(box(1.55, 1.9, 8.7), 'body', 0, 1.35, 0, 0, run, 0);
    b.add(box(1.8, 0.22, 8.85), 'team', 0, 2.3, 0, 0, run, 0);
    // Authored beyond the cell centres so the plot fit shrinks them back onto
    // the three occupied hexes (the fit is applied after authoring).
    const towers: [number, number][] = [
      [0, 0],
      [-2.90, -1.675],
      [2.90, 1.675],
    ];
    for (const [x, z] of towers) {
      b.add(cyl(1.45, 1.7, 0.5, 6), 'dark', x, 0.25, z);
      b.add(cyl(1.25, 1.45, 2.25, 6), 'body', x, 1.5, z);
      b.add(cyl(1.0, 1.2, 0.35, 6), 'team', x, 2.75, z);
      b.add(box(0.55, 0.45, 0.55), 'accent', x, 3.05, z);
      b.add(ico(0.12, 0), 'glow', x, 3.35, z);
      for (let i = 0; i < 3; i++) {
        const a = (i / 3) * Math.PI * 2 + run;
        b.add(box(0.42, 0.45, 0.55), 'dark', x + Math.sin(a) * 1.55, 2.55, z + Math.cos(a) * 1.55, 0, a, 0);
      }
    }
    for (const t of [-0.28, 0, 0.28]) {
      b.add(box(1.9, 0.45, 0.55), 'accent', Math.sin(run) * t * 9, 2.55, Math.cos(run) * t * 9, 0, run, 0);
    }
  },
  {},
);

const UNIT_MODELS: Record<string, ModelDef> = {
  commander,
  engineer2,
  infantry,
  apc,
  tank,
  artillery,
  aa,
  heavy,
  titan,
  behemoth,
  fighter,
  bomber,
  gunboat,
  destroyer,
  cruiser,
  transport1,
  transport2,
  navalEngineer,
  navalEngineer2,
  engineer: { ...engineer, scale: 0.691 },
  scout: { ...scout, scale: 0.732 },
  buggy: { ...scout, scale: 0.733 },
  mortar: { ...artillery, scale: 0.94 },
  drone: { ...drone, scale: 0.717 },
  attackdrone: { ...attackdrone, scale: 0.709 },
  strafer: { ...attackdrone, scale: 0.708 },
  frigate: { ...gunboat, scale: 1.06 },
};

const BUILDING_MODELS: Record<string, ModelDef> = {
  factory: factory1,
  airpad: airpad1,
  navalyard: navalyard1,
  // The T1 economy trio occupies exactly one hex; each visual radius is 1.35 m
  // so the complete silhouette fits inside the 2.77 m flat-to-flat tile.
  power: { ...power, scale: 0.352 },
  mex: { ...mexCrystal, scale: 0.269 },
  storage,
  radar: { ...radar1, scale: 0.91 },
  shield,
  turret: { ...turret, scale: 0.91 },
  aa: aaBuilding,
  artillery: artilleryBuilding,
  converter: { ...converter1, scale: 0.364 },
  gantry,
  wall: { ...wall, scale: 0.722 },
  factory2: factory,
  airpad2: { ...airpad, scale: 0.93 },
  navalyard2: navalyard,
  // T2 power is one hex radius smaller; the T2 fabricator is smaller still.
  power2: { ...powerPlant, scale: 0.504 },
  mex2: { ...mex2Model, scale: 0.821 },
  storage2: storage2Model,
  radar2: radar,
  shield2: shield2Model,
  turret2: turret2Model,
  aa2: aa2Model,
  artillery2: artillery2Model,
  converter2: { ...converter, scale: 0.391 },
  wall2: wall2Model,
  tidal: { ...tidalGenerator, scale: 0.793 },
  tidal2: tidalArray,
  sonar: { ...sonarBuoy, scale: 0.91 },
  sonar2: sonarArray,
  coastal: { ...coastalBattery, scale: 0.846 },
  coastal2: coastalCannon,
  repairBuoy: { ...repairBuoy, scale: 0.878 },
  repairDock: fleetDrydock,
};

const buildingModelCache = new Map<string, ModelDef>();

/** Full envelope radius of a plot including the outer cell. */
function plotEnvelopeRadius(footprint: (typeof BUILDING_DEFS)[string]['footprint']): number {
  let radius = 0;
  for (const offset of FOOTPRINTS[footprint]) {
    const o = axialToOffset(offset.q, offset.r);
    const center = hexCenterXZ(o.col, o.row, HEX_SIZE);
    radius = Math.max(radius, Math.sqrt(center.x * center.x + center.z * center.z));
  }
  return radius + HEX_SIZE;
}

/**
 * Multi-cell structures are fitted to 98% of their full plot envelope in both
 * directions, including scaling smaller models up. Single-cell structures keep
 * the conservative 94% shrink-only fit.
 */
function fitModelToPlot(model: ModelDef, defId: string): ModelDef {
  const def = BUILDING_DEFS[defId];
  if (!def) return model;
  const multi = FOOTPRINTS[def.footprint].length > 1;
  const target = plotEnvelopeRadius(def.footprint) * (multi ? 0.98 : 0.94);
  const current = model.radius * model.scale;
  if (current <= 0 || (!multi && current <= target)) return model;
  return { ...model, scale: (model.scale * target) / current };
}

/**
 * Merge low, category-specific service modules onto every outer cell of a
 * multi-hex plot. The geometry is generated in post-fit local space so the
 * modules land on the actual occupied hexes and merge into the existing three
 * material groups: no extra meshes, materials or draw calls.
 */
function plinthHeightFor(model: ModelDef): number {
  return Math.min(0.52, Math.max(0.26, model.height * model.scale * 0.22));
}

const BUILDING_COS = Math.cos(BUILDING_YAW);
const BUILDING_SIN = Math.sin(BUILDING_YAW);

/** Cell centre in post-fit local model space, counter-rotated for the instance. */
function plotCellCenter(
  offset: { q: number; r: number },
  scale: number,
  out: { x: number; z: number },
): void {
  const o = axialToOffset(offset.q, offset.r);
  const center = hexCenterXZ(o.col, o.row, HEX_SIZE);
  const inv = 1 / scale;
  out.x = (center.x * BUILDING_COS - center.z * BUILDING_SIN) * inv;
  out.z = (center.x * BUILDING_SIN + center.z * BUILDING_COS) * inv;
}

function plotPeripherals(
  def: (typeof BUILDING_DEFS)[string],
  scale: number,
): PartGeometryMap {
  const footprint = FOOTPRINTS[def.footprint];
  const linear = footprint.every((cell) => cell.r === 0);
  if (footprint.length === 1 || linear) return {};
  const b = new Builder();
  const s = 1 / scale;
  const center = { x: 0, z: 0 };
  for (const offset of FOOTPRINTS[def.footprint]) {
    if (offset.q === 0 && offset.r === 0) continue;
    plotCellCenter(offset, scale, center);
    const x = center.x;
    const z = center.z;
    b.add(cyl(1.3 * s, 1.42 * s, 0.1 * s, 6), 'dark', x, 0.05 * s, z);
    switch (def.category) {
      case 'production':
        b.add(box(1.05 * s, 0.34 * s, 0.82 * s), 'body', x, 0.27 * s, z);
        b.add(box(1.08 * s, 0.06 * s, 0.22 * s), 'team', x, 0.46 * s, z);
        b.add(box(0.3 * s, 0.2 * s, 0.25 * s), 'accent', x + 0.34 * s, 0.53 * s, z);
        b.add(ico(0.06 * s, 0), 'glow', x - 0.35 * s, 0.48 * s, z);
        break;
      case 'defence':
        b.add(wedge(1.0 * s, 0.36 * s, 1.0 * s, 0.7 * s, 0.7 * s), 'body', x, 0.16 * s, z);
        b.add(box(0.58 * s, 0.2 * s, 0.58 * s), 'dark', x, 0.52 * s, z);
        b.add(box(0.78 * s, 0.05 * s, 0.18 * s), 'team', x, 0.5 * s, z + 0.34 * s);
        b.add(ico(0.055 * s, 0), 'glow', x, 0.66 * s, z);
        break;
      case 'economy':
        b.add(cyl(0.46 * s, 0.56 * s, 0.72 * s, 6), 'body', x, 0.42 * s, z);
        b.add(cyl(0.5 * s, 0.5 * s, 0.08 * s, 6), 'team', x, 0.79 * s, z);
        b.add(box(0.22 * s, 0.18 * s, 0.22 * s), 'dark', x, 0.9 * s, z);
        b.add(ico(0.05 * s, 0), 'glow', x, 1.02 * s, z);
        break;
      case 'intel':
        b.add(box(1.0 * s, 0.16 * s, 1.0 * s), 'dark', x, 0.12 * s, z);
        b.add(box(0.12 * s, 0.9 * s, 0.12 * s), 'dark', x, 0.62 * s, z);
        b.add(box(0.54 * s, 0.08 * s, 0.28 * s), 'team', x, 1.02 * s, z, 0, Math.PI / 4, 0);
        b.add(ico(0.06 * s, 0), 'glow', x, 1.08 * s, z);
        break;
      case 'utility':
      default:
        b.add(box(1.1 * s, 0.18 * s, 0.82 * s), 'body', x, 0.18 * s, z);
        b.add(box(0.28 * s, 0.35 * s, 0.28 * s), 'dark', x - 0.3 * s, 0.42 * s, z);
        b.add(box(0.7 * s, 0.05 * s, 0.18 * s), 'team', x, 0.35 * s, z + 0.23 * s);
        b.add(ico(0.05 * s, 0), 'glow', x + 0.35 * s, 0.4 * s, z);
    }
  }
  return b.build();
}

function mergePart(
  base: BufferGeometry | undefined,
  extra: BufferGeometry | undefined,
): BufferGeometry | undefined {
  if (!base) return extra;
  if (!extra) return base;
  return mergeGeometries([base, extra], false) ?? base;
}

/**
 * Build a platform from the structure's exact occupied cell mask. Cell centers
 * are counter-rotated here because the instance itself receives BUILDING_YAW;
 * the default six-sided cylinder then lands pointy-top on the world grid.
 */
function foundationFor(
  defId: string,
  model: ModelDef,
  plinthHeight: number,
): BufferGeometry | undefined {
  const def = BUILDING_DEFS[defId];
  if (!def) return undefined;
  const scale = model.scale;
  const radius = (HEX_SIZE * 0.965) / scale;
  const lowerHeight = (plinthHeight * 0.72) / scale;
  const topHeight = (plinthHeight * 0.28) / scale;
  const pads = new Builder();
  const center = { x: 0, z: 0 };
  for (const offset of FOOTPRINTS[def.footprint]) {
    plotCellCenter(offset, scale, center);
    const x = center.x;
    const z = center.z;
    pads.add(cyl(radius, radius, lowerHeight, 6), 'dark', x, lowerHeight / 2, z);
    pads.add(
      cyl(radius * 0.82, radius * 0.82, topHeight, 6),
      'body',
      x,
      lowerHeight + topHeight / 2,
      z,
    );
  }
  return pads.build().base;
}

export const UNIT_MODEL_IDS = Object.freeze(Object.keys(UNIT_MODELS));
export const BUILDING_MODEL_IDS = Object.freeze(Object.keys(BUILDING_MODELS));

export function unitModel(defId: string): ModelDef {
  return UNIT_MODELS[defId] ?? generic;
}

export interface UnitVisualFit {
  cellCount: number;
  /** World-space longitudinal scale needed to fill the footprint. */
  lengthScale: number;
  /** World-space backward shift from the head cell to the model centre. */
  centerOffsetZ: number;
  targetLength: number;
}

const UNIT_CELL_SPACING = SQRT3 * HEX_SIZE;
const unitFitCache = new Map<string, UnitVisualFit>();

/**
 * Fit a unit hull to its contiguous head/tail footprint. Multi-cell models are
 * centred over the chain (backward along local -Z) and stretched lengthwise;
 * one-cell models are stretched to fill the hex without changing width.
 */
export function unitVisualFit(defId: string): UnitVisualFit {
  const cached = unitFitCache.get(defId);
  if (cached) return cached;
  const model = unitModel(defId);
  const cellCount = Math.max(1, UNIT_DEFS[defId]?.hexFootprint ?? 1);
  const targetLength = cellCount * UNIT_CELL_SPACING * 0.94;
  const currentLength = Math.max(0.01, model.sizeZ * model.scale);
  const lengthScale = targetLength / currentLength;
  const fit: UnitVisualFit = {
    cellCount,
    lengthScale,
    // The hull is scaled about the model origin, so offset by its scaled local
    // centre as well as the chain centre; otherwise asymmetric bows/sterns
    // overhang the cells the unit actually occupies.
    centerOffsetZ:
      -((cellCount - 1) * UNIT_CELL_SPACING) / 2 -
      model.hullCenterZ * model.scale * lengthScale,
    targetLength,
  };
  unitFitCache.set(defId, fit);
  return fit;
}

export function buildingModel(defId: string): ModelDef {
  const cached = buildingModelCache.get(defId);
  if (cached) return cached;
  const base = BUILDING_MODELS[defId] ?? generic;
  const fitted = fitModelToPlot(base, defId);
  const def = BUILDING_DEFS[defId];
  let hull = fitted.hull;
  const plinthHeight = plinthHeightFor(fitted);
  let lift = 0;
  if (def) {
    // The plotted hull is mutated below; clone authored parts so repeated
    // aliases/cache rebuilds can never lift shared module geometry twice.
    hull = {
      base: hull.base?.clone(),
      team: hull.team?.clone(),
      emissive: hull.emissive?.clone(),
    };
    const extra = plotPeripherals(def, fitted.scale);
    hull = {
      base: mergePart(hull.base, extra.base),
      team: mergePart(hull.team, extra.team),
      emissive: mergePart(hull.emissive, extra.emissive),
    };
    // Service modules are authored on the pad top; raise the main hull by the
    // same amount so its base does not sink through the foundation rim.
    lift = plinthHeight / fitted.scale;
    for (const part of Object.values(hull)) part?.translate(0, lift, 0);
  }
  // Turrets mount on the hull, so they rise with it too.
  let turretOffset = fitted.turretOffset;
  if (lift > 0 && fitted.turret) {
    turretOffset = {
      x: turretOffset?.x ?? 0,
      y: (turretOffset?.y ?? 0) + lift,
      z: turretOffset?.z ?? 0,
    };
  }
  const decorated = {
    ...fitted,
    hull,
    height: fitted.height + lift,
    ...(turretOffset ? { turretOffset } : {}),
  };
  const foundation = foundationFor(defId, decorated, plinthHeight);
  const model = foundation
    ? { ...decorated, foundation, foundationHeight: plinthHeight }
    : decorated;
  buildingModelCache.set(defId, model);
  return model;
}
