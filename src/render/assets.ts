import {
  AdditiveBlending,
  BoxGeometry,
  BufferGeometry,
  CircleGeometry,
  ConeGeometry,
  CylinderGeometry,
  DoubleSide,
  Float32BufferAttribute,
  IcosahedronGeometry,
  LineBasicMaterial,
  Material,
  MeshBasicMaterial,
  MeshLambertMaterial,
  MeshStandardMaterial,
  RingGeometry,
  SphereGeometry,
  Texture,
  Vector2,
} from 'three';
import { hexCornerOffset } from '../core/hex';
import {
  metalDetailTexture,
  terrainDetailTexture,
  waterNormalTexture,
} from './textures';

interface UnitMaterials {
  base: MeshStandardMaterial;
  team: MeshStandardMaterial;
  emissive: MeshBasicMaterial;
}

export interface MaterialSet {
  unit: UnitMaterials;
  terrain: MeshLambertMaterial;
  water: MeshStandardMaterial;
  waterFar: MeshBasicMaterial;
  terrainBase: MeshBasicMaterial;
  grid: LineBasicMaterial;
  fogHidden: MeshBasicMaterial;
  fogSeen: MeshBasicMaterial;
  shadow: MeshBasicMaterial;
  selection: MeshBasicMaterial;
  hover: MeshBasicMaterial;
  ghostOk: MeshBasicMaterial;
  ghostBad: MeshBasicMaterial;
  foliage: MeshLambertMaterial;
  foliage2: MeshLambertMaterial;
  trunk: MeshLambertMaterial;
  rock: MeshLambertMaterial;
  crystal: MeshStandardMaterial;
  crystalGlow: MeshBasicMaterial;
  roadMark: MeshBasicMaterial;
  bridgeMetal: MeshLambertMaterial;
  tracer: MeshBasicMaterial;
  beam: MeshBasicMaterial;
  explosion: MeshBasicMaterial;
  shockwave: MeshBasicMaterial;
  marker: MeshBasicMaterial;
  shieldField: MeshBasicMaterial;
  shieldRing: MeshBasicMaterial;
}

export interface GeomSet {
  hexPlaneUnit: BufferGeometry;
  shadow: BufferGeometry;
  selectionRing: BufferGeometry;
  tracer: BufferGeometry;
  shell: BufferGeometry;
  missile: BufferGeometry;
  flare: BufferGeometry;
  shockRing: BufferGeometry;
  foliageCone: BufferGeometry;
  foliageRound: BufferGeometry;
  trunk: BufferGeometry;
  rock: BufferGeometry;
  crystal: BufferGeometry;
  roadDash: BufferGeometry;
  bridgeRail: BufferGeometry;
  shieldDome: BufferGeometry;
  shieldRing: BufferGeometry;
}

function hexPlaneGeometry(size: number): BufferGeometry {
  const positions: number[] = [];
  const uvs: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  const corners = [];
  for (let i = 0; i < 6; i++) {
    const c = hexCornerOffset(i, size);
    corners.push(c);
  }
  // Center.
  positions.push(0, 0, 0);
  uvs.push(0.5, 0.5);
  normals.push(0, 1, 0);
  for (let i = 0; i < 6; i++) {
    const c = corners[i];
    positions.push(c!.x, 0, c!.z);
    uvs.push(0.5 + c!.x / (size * 2), 0.5 + c!.z / (size * 2));
    normals.push(0, 1, 0);
  }
  for (let i = 0; i < 6; i++) {
    indices.push(0, 1 + ((i + 1) % 6), 1 + i);
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(positions, 3));
  g.setAttribute('normal', new Float32BufferAttribute(normals, 3));
  g.setAttribute('uv', new Float32BufferAttribute(uvs, 2));
  g.setIndex(indices);
  return g;
}

export function createMaterials(): MaterialSet {
  const metal = metalDetailTexture();
  const detail = terrainDetailTexture();
  const waterNormal = waterNormalTexture();

  const unit: UnitMaterials = {
    base: new MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true,
      map: metal,
      roughness: 0.82,
      metalness: 0.2,
      flatShading: true,
    }),
    team: new MeshStandardMaterial({ flatShading: true }),
    emissive: new MeshBasicMaterial({
      color: 0xffffff,
      vertexColors: true,
      toneMapped: false,
    }),
  };

  const water = {
    color: 0x1b7280,
    transparent: true,
    roughness: 0.48,
    metalness: 0.1,
    emissive: 0x062329,
    emissiveIntensity: 0.55,
    flatShading: true,
    depthWrite: false,
  };

  return {
    unit,
    // Top faces and cliff walls are wound outward, so back faces are never
    // visible; culling them halves the raster work of the terrain shell.
    // Terrain is the largest fragment surface; Lambert + flat shading keeps the
    // low-poly look without a full PBR evaluation per pixel.
    terrain: new MeshLambertMaterial({
      vertexColors: true,
      map: detail,
      flatShading: true,
    }),
    water: new MeshStandardMaterial({
      ...water,
      opacity: 0.8,
      normalMap: waterNormal,
      normalScale: new Vector2(0.28, 0.28),
    }),
    // At strategic zoom the normal map is subpixel and the sea covers most of
    // the screen; an unlit coloured surface is visually equivalent there.
    waterFar: new MeshBasicMaterial({
      color: 0x1b7280,
      transparent: true,
      opacity: 0.82,
      depthWrite: false,
    }),
    terrainBase: new MeshBasicMaterial({ color: 0x030608 }),
    grid: new LineBasicMaterial({
      color: 0x000000,
      transparent: true,
      opacity: 0.14,
      depthWrite: false,
    }),
    fogHidden: new MeshBasicMaterial({
      color: 0x03070c,
      transparent: true,
      opacity: 0.9,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    }),
    fogSeen: new MeshBasicMaterial({
      color: 0x03070c,
      transparent: true,
      opacity: 0.4,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    }),
    shadow: new MeshBasicMaterial({
      color: 0x000000,
      transparent: true,
      opacity: 0.3,
      depthWrite: false,
    }),
    selection: new MeshBasicMaterial({
      color: 0x6fb6cf,
      transparent: true,
      opacity: 0.95,
      blending: AdditiveBlending,
      depthWrite: false,
    }),
    hover: new MeshBasicMaterial({
      color: 0x6fb6cf,
      transparent: true,
      opacity: 0.5,
      depthWrite: false,
    }),
    ghostOk: new MeshBasicMaterial({
      color: 0x6fb6cf,
      transparent: true,
      opacity: 0.3,
      depthWrite: false,
    }),
    ghostBad: new MeshBasicMaterial({
      color: 0xe37383,
      transparent: true,
      opacity: 0.35,
      depthWrite: false,
    }),
    foliage: new MeshLambertMaterial({
      color: 0x2f4a2c,
      flatShading: true,
    }),
    foliage2: new MeshLambertMaterial({
      color: 0x3d5831,
      flatShading: true,
    }),
    trunk: new MeshLambertMaterial({
      color: 0x4a3524,
      flatShading: true,
    }),
    rock: new MeshLambertMaterial({
      color: 0x565854,
      flatShading: true,
    }),
    crystal: new MeshStandardMaterial({
      color: 0x5affb0,
      emissive: 0x21c87e,
      emissiveIntensity: 1.4,
      roughness: 0.3,
      metalness: 0.3,
      flatShading: true,
    }),
    crystalGlow: new MeshBasicMaterial({
      color: 0x63ffb8,
      transparent: true,
      opacity: 0.26,
      blending: AdditiveBlending,
      depthWrite: false,
    }),
    roadMark: new MeshBasicMaterial({
      color: 0xf0d99b,
      transparent: true,
      opacity: 0.7,
      depthWrite: false,
    }),
    bridgeMetal: new MeshLambertMaterial({
      color: 0x3a4246,
      flatShading: true,
    }),
    tracer: new MeshBasicMaterial({
      color: 0xffd27a,
      transparent: true,
      opacity: 0.95,
      blending: AdditiveBlending,
      depthWrite: false,
    }),
    beam: new MeshBasicMaterial({
      color: 0x8ff8ff,
      transparent: true,
      opacity: 0.85,
      blending: AdditiveBlending,
      depthWrite: false,
    }),
    explosion: new MeshBasicMaterial({
      color: 0xffb066,
      transparent: true,
      opacity: 0.8,
      blending: AdditiveBlending,
      depthWrite: false,
    }),
    shockwave: new MeshBasicMaterial({
      color: 0xff9a4e,
      transparent: true,
      opacity: 0.5,
      blending: AdditiveBlending,
      depthWrite: false,
    }),
    marker: new MeshBasicMaterial({
      color: 0x6fb6cf,
      transparent: true,
      opacity: 0.9,
      blending: AdditiveBlending,
      depthWrite: false,
    }),
    shieldField: new MeshBasicMaterial({
      color: 0x6fb6cf,
      wireframe: true,
      transparent: true,
      opacity: 0.12,
      blending: AdditiveBlending,
      depthWrite: false,
      side: DoubleSide,
    }),
    shieldRing: new MeshBasicMaterial({
      color: 0x6fb6cf,
      transparent: true,
      opacity: 0.32,
      blending: AdditiveBlending,
      depthWrite: false,
    }),
  };
}

export function createGeometries(): GeomSet {
  const hexPlaneUnit = hexPlaneGeometry(1);
  const shadow = new CircleGeometry(1, 8).rotateX(-Math.PI / 2);
  const selectionRing = new RingGeometry(0.93, 1, 32).rotateX(-Math.PI / 2);
  const tracer = new CylinderGeometry(0.09, 0.09, 1, 4);
  tracer.rotateX(Math.PI / 2);
  const shell = new CylinderGeometry(0.16, 0.22, 0.9, 5);
  shell.rotateX(Math.PI / 2);
  const missile = new CylinderGeometry(0.12, 0.16, 1.7, 5);
  missile.rotateX(Math.PI / 2);
  const flare = new IcosahedronGeometry(1, 1);
  const shockRing = new RingGeometry(0.88, 1, 32).rotateX(-Math.PI / 2);
  const foliageCone = new ConeGeometry(1, 2.6, 6);
  const foliageRound = new SphereGeometry(1, 5, 3);
  const trunk = new CylinderGeometry(0.14, 0.22, 1, 5);
  const rock = new IcosahedronGeometry(1, 0);
  const crystal = new IcosahedronGeometry(1, 0);
  const roadDash = new BoxGeometry(0.18, 0.03, 2.4);
  const bridgeRail = new BoxGeometry(0.22, 0.9, 1.8);
  const shieldDome = new SphereGeometry(1, 16, 6, 0, Math.PI * 2, 0, Math.PI / 2);
  const shieldRing = new RingGeometry(0.985, 1, 48).rotateX(-Math.PI / 2);

  return {
    hexPlaneUnit,
    shadow,
    selectionRing,
    tracer,
    shell,
    missile,
    flare,
    shockRing,
    foliageCone,
    foliageRound,
    trunk,
    rock,
    crystal,
    roadDash,
    bridgeRail,
    shieldDome,
    shieldRing,
  };
}

export function disposeMaterials(set: MaterialSet): void {
  const materials = new Set<Material>([...Object.values(set.unit)]);
  for (const [key, material] of Object.entries(set)) {
    if (key !== 'unit') materials.add(material as Material);
  }
  const textures = new Set<Texture>();
  for (const material of materials) {
    const textured = material as Material & { map?: Texture | null; normalMap?: Texture | null };
    if (textured.map) textures.add(textured.map);
    if (textured.normalMap) textures.add(textured.normalMap);
    material.dispose();
  }
  for (const texture of textures) texture.dispose();
}

export function disposeGeometries(set: GeomSet): void {
  for (const geometry of Object.values(set)) geometry.dispose();
}
