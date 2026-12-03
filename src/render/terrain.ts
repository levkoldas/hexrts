import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  Color,
  Uint8BufferAttribute,
  Group,
  InstancedMesh,
  LineSegments,
  Material,
  Mesh,
  Object3D,
} from 'three';
import { hexCornerOffset } from '../core/hex';
import { hash2, Rng } from '../core/rng';
import { BattleMap, HEX_SIZE, LEVEL_Y, TerrainType, WATER_Y } from '../sim/map';
import type { GeomSet, MaterialSet } from './assets';
import { setInstanceCount } from './instancing';

const COLORS: Record<number, number> = {
  [TerrainType.DeepWater]: 0x0f2c33,
  [TerrainType.ShallowWater]: 0x3a5a50,
  [TerrainType.Sand]: 0xa68d63,
  [TerrainType.Grass]: 0x657446,
  [TerrainType.Highland]: 0x82755d,
  [TerrainType.Rock]: 0x686a5f,
  [TerrainType.Road]: 0x3a4145,
  [TerrainType.Bridge]: 0x4a555b,
};

export interface TerrainView {
  group: Group;
  waterNormalOffset: () => void;
  setLod: (distance: number) => void;
  dispose: () => void;
}

const LINEAR_COLORS = new Map<number, readonly [number, number, number]>();
for (const [kind, hex] of Object.entries(COLORS)) {
  const color = new Color(hex);
  LINEAR_COLORS.set(Number(kind), [color.r, color.g, color.b]);
}
const FALLBACK_COLOR = LINEAR_COLORS.get(TerrainType.Grass)!;

const CHUNK_SIZE = 64;

/**
 * Terrain and water are flat planes, but three's node material still binds a
 * normal attribute. A normalized Uint8 (0,1,0) costs 3 B/vertex instead of
 * 12 B and avoids the "vertex attribute normal not found" pipeline warning.
 */
function setUpNormals(geometry: BufferGeometry): void {
  const count = geometry.getAttribute('position').count;
  const normals = new Uint8Array(count * 3);
  for (let i = 1; i < normals.length; i += 3) normals[i] = 255;
  geometry.setAttribute('normal', new Uint8BufferAttribute(normals, 3, true));
}

/**
 * Offset-coordinate displacement of the six neighbour slots in the order
 * returned by `BattleMap.neighborsOf`: E, NE, NW, W, SW, SE. The odd-r row
 * layout shifts the diagonal columns by half a row.
 */
const DIR_ROW = [0, -1, -1, 0, 1, 1] as const;
const DIR_COL_ODD = [1, 1, 0, -1, 0, 1] as const;
const DIR_COL_EVEN = [1, 0, -1, -1, -1, 0] as const;
/**
 * Neighbour slot across each hex edge. Edge `e` joins corner `e` and `e + 1`;
 * its midpoint points east at e=0 and advances counter-clockwise from there.
 */
const EDGE_DIR = [0, 5, 4, 3, 2, 1] as const;

const GRID_LOD_DISTANCE = 245;
const DETAIL_LOD_DISTANCE = 255;
const WATER_FAR_DISTANCE = 230;
/**
 * Beyond this distance walls are subpixel at strategic zoom, so only the top
 * fans stay in the index range.
 */
const TERRAIN_FLAT_DISTANCE = 260;

interface TerrainBuffers {
  positions: Float32Array;
  /** Normalized RGB bytes; terrain only needs 8-bit colour precision. */
  colors: Uint8Array;
  uvs: Float32Array;
  topIndices: Uint32Array;
  wallIndices: Uint32Array;
  vertexCount: number;
  topIndexCount: number;
  wallIndexCount: number;
}

interface WaterBuffers {
  positions: Float32Array;
  uvs: Float32Array;
  indices: Uint32Array;
  vertexCount: number;
  indexCount: number;
}

function growFloat(source: Float32Array, length: number): Float32Array {
  const next = new Float32Array(length);
  next.set(source);
  return next;
}

function growUint(source: Uint32Array, length: number): Uint32Array {
  const next = new Uint32Array(length);
  next.set(source);
  return next;
}

/** Exact allocation: 7 top vertices per land cell and 4 per cliff wall. */
function createTerrainBuffers(landCells: number, wallEdges: number): TerrainBuffers {
  const verts = Math.max(7, landCells * 7 + wallEdges * 4);
  return {
    positions: new Float32Array(verts * 3),
    colors: new Uint8Array(verts * 3),
    uvs: new Float32Array(verts * 2),
    topIndices: new Uint32Array(Math.max(18, landCells * 18)),
    // Two triangles per wall.
    wallIndices: new Uint32Array(Math.max(6, wallEdges * 6)),
    vertexCount: 0,
    topIndexCount: 0,
    wallIndexCount: 0,
  };
}

/** Writes one vertex; capacity comes from the exact counting pass. */
function pushTerrainVertex(
  buffers: TerrainBuffers,
  x: number,
  y: number,
  z: number,
  r: number,
  g: number,
  b: number,
): number {
  const index = buffers.vertexCount++;
  const i3 = index * 3;
  buffers.positions[i3] = x;
  buffers.positions[i3 + 1] = y;
  buffers.positions[i3 + 2] = z;
  buffers.colors[i3] = Math.max(0, Math.min(255, Math.round(r * 255)));
  buffers.colors[i3 + 1] = Math.max(0, Math.min(255, Math.round(g * 255)));
  buffers.colors[i3 + 2] = Math.max(0, Math.min(255, Math.round(b * 255)));
  const i2 = index * 2;
  buffers.uvs[i2] = x / 9;
  buffers.uvs[i2 + 1] = z / 9;
  return index;
}

function pushIndices(
  target: 'top' | 'wall',
  buffers: TerrainBuffers,
  a: number,
  b: number,
  c: number,
): void {
  const indices = target === 'top' ? buffers.topIndices : buffers.wallIndices;
  const count = target === 'top' ? buffers.topIndexCount : buffers.wallIndexCount;
  const grown =
    count + 3 > indices.length
      ? growUint(indices, Math.max(count + 3, indices.length * 2))
      : indices;
  grown[count] = a;
  grown[count + 1] = b;
  grown[count + 2] = c;
  if (target === 'top') {
    buffers.topIndices = grown;
    buffers.topIndexCount = count + 3;
  } else {
    buffers.wallIndices = grown;
    buffers.wallIndexCount = count + 3;
  }
}

function createWaterBuffers(cells: number): WaterBuffers {
  const verts = Math.max(7, cells * 7);
  return {
    positions: new Float32Array(verts * 3),
    uvs: new Float32Array(verts * 2),
    indices: new Uint32Array(Math.max(18, cells * 18)),
    vertexCount: 0,
    indexCount: 0,
  };
}

function pushWaterVertex(
  buffers: WaterBuffers,
  x: number,
  y: number,
  z: number,
): number {
  const index = buffers.vertexCount++;
  if (index * 3 >= buffers.positions.length) {
    let verts = buffers.positions.length / 3;
    while (verts <= index) verts *= 2;
    buffers.positions = growFloat(buffers.positions, verts * 3);
    buffers.uvs = growFloat(buffers.uvs, verts * 2);
  }
  const i3 = index * 3;
  buffers.positions[i3] = x;
  buffers.positions[i3 + 1] = y;
  buffers.positions[i3 + 2] = z;
  const i2 = index * 2;
  buffers.uvs[i2] = x / 13;
  buffers.uvs[i2 + 1] = z / 13;
  return index;
}

function pushWaterIndex(buffers: WaterBuffers, a: number, b: number, c: number): void {
  const count = buffers.indexCount;
  if (count + 3 > buffers.indices.length) {
    buffers.indices = growUint(buffers.indices, Math.max(count + 3, buffers.indices.length * 2));
  }
  buffers.indices[count] = a;
  buffers.indices[count + 1] = b;
  buffers.indices[count + 2] = c;
  buffers.indexCount = count + 3;
}

export function createTerrain(
  map: BattleMap,
  mats: MaterialSet,
  geoms: GeomSet,
): TerrainView {
  const group = new Group();
  group.name = 'terrain';

  const chunkColumns = Math.ceil(map.width / CHUNK_SIZE);
  const chunkKey = (row: number, col: number): number =>
    ((row / CHUNK_SIZE) | 0) * chunkColumns + ((col / CHUNK_SIZE) | 0);

  /** Bottom of the wall for `edge`, or NaN when the edge has no wall. */
  const wallBottomY = (row: number, col: number, cellLevel: number, edge: number): number => {
    const dir = EDGE_DIR[edge]!;
    const nc = col + ((row & 1) === 1 ? DIR_COL_ODD[dir]! : DIR_COL_EVEN[dir]!);
    const nr = row + DIR_ROW[dir]!;
    if (nc < 0 || nc >= map.width || nr < 0 || nr >= map.height) return LEVEL_Y[0]! - 2.5;
    const neighbourLevel = map.level[nr * map.width + nc];
    // LEVEL_Y is monotonic, so a lower neighbour always needs a wall below the
    // current top.
    return neighbourLevel! < cellLevel ? LEVEL_Y[neighbourLevel!]! : Number.NaN;
  };

  /** Whether edge `edge` of a land cell emits a grid line. */
  const gridEdgeVisible = (cell: number, row: number, col: number, edge: number): boolean => {
    const dir = EDGE_DIR[edge]!;
    const nc = col + ((row & 1) === 1 ? DIR_COL_ODD[dir]! : DIR_COL_EVEN[dir]!);
    const nr = row + DIR_ROW[dir]!;
    if (nc < 0 || nc >= map.width || nr < 0 || nr >= map.height) return true;
    const neighbour = nr * map.width + nc;
    // Shared land edges belong to the lower-indexed cell; a land/water edge is
    // therefore emitted once by its land side.
    return !(neighbour > cell && !map.isWater(neighbour));
  };

  // Counting pass: exact allocations avoid the append-and-grow number[] churn
  // that dominated terrain build time and peak memory.
  const chunkLandCells = new Map<number, { land: number; walls: number }>();
  const waterCellCounts = new Map<number, number>();
  let gridVertices = 0;
  for (let cell = 0; cell < map.cellCount; cell++) {
    const row = map.cellRow[cell]!;
    const col = map.cellCol[cell]!;
    if (map.isWater(cell)) {
      const waterChunk = chunkKey(row, col);
      waterCellCounts.set(waterChunk, (waterCellCounts.get(waterChunk) ?? 0) + 1);
      continue;
    }
    const key = chunkKey(row, col);
    let counts = chunkLandCells.get(key);
    if (!counts) {
      counts = { land: 0, walls: 0 };
      chunkLandCells.set(key, counts);
    }
    counts.land++;
    const level = map.level[cell];
    for (let edge = 0; edge < 6; edge++) {
      if (!Number.isNaN(wallBottomY(row, col, level!, edge))) counts.walls++;
      if (gridEdgeVisible(cell, row, col, edge)) gridVertices += 2;
    }
  }
  const chunkBuffers = new Map<number, TerrainBuffers>();
  for (const [key, counts] of chunkLandCells) {
    chunkBuffers.set(key, createTerrainBuffers(counts.land, counts.walls));
  }
  const buffersFor = (row: number, col: number): TerrainBuffers =>
    chunkBuffers.get(chunkKey(row, col))!;

  const corners = Array.from({ length: 6 }, (_, i) => hexCornerOffset(i, HEX_SIZE * 0.965));
  const top = new Array<number>(6);

  for (let cell = 0; cell < map.cellCount; cell++) {
    // Water cells are never drawn: the sea surface is the visible layer and a
    // seabed under an 80%-opaque plane only costs triangles and fill.
    if (map.isWater(cell)) continue;
    const row = map.cellRow[cell]!;
    const col = map.cellCol[cell]!;
    const buffers = buffersFor(row, col);
    const cellLevel = map.level[cell];
    const cx = map.centerX(cell);
    const cz = map.centerZ(cell);
    const cy = map.cellY(cell) + 0.015;
    const base = LINEAR_COLORS.get(map.terrain[cell] ?? TerrainType.Grass) ?? FALLBACK_COLOR;
    const variation =
      (0.9 + hash2(col, row, map.seed) * 0.2) * (cellLevel! >= 3 ? 1.03 : 1);
    const baseR = base[0] * variation;
    const baseG = base[1] * variation;
    const baseB = base[2] * variation;
    const center = pushTerrainVertex(buffers, cx, cy, cz, baseR, baseG, baseB);
    for (let i = 0; i < 6; i++) {
      const corner = corners[i];
      const shade = 0.92 + hash2(cell, i, map.seed + 3) * 0.16;
      top[i] = pushTerrainVertex(
        buffers,
        cx + corner!.x,
        cy,
        cz + corner!.z,
        baseR * shade,
        baseG * shade,
        baseB * shade,
      );
    }
    for (let i = 0; i < 6; i++) {
      pushIndices('top', buffers, center, top[(i + 1) % 6]!, top[i]!);
    }

    // Vertical faces toward lower neighbours, plus map-edge skirts. Edge -> dir
    // is a fixed table, so no per-cell neighbour search is needed.
    for (let edge = 0; edge < 6; edge++) {
      const bottomY = wallBottomY(row, col, cellLevel!, edge);
      if (Number.isNaN(bottomY)) continue;
      const midA = corners[edge];
      const midB = corners[(edge + 1) % 6];
      const ax = cx + midA!.x;
      const az = cz + midA!.z;
      const bx = cx + midB!.x;
      const bz = cz + midB!.z;
      const a0 = pushTerrainVertex(buffers, ax, cy, az, baseR * 0.62, baseG * 0.62, baseB * 0.62);
      const b0 = pushTerrainVertex(buffers, bx, cy, bz, baseR * 0.62, baseG * 0.62, baseB * 0.62);
      const a1 = pushTerrainVertex(
        buffers,
        ax,
        bottomY,
        az,
        baseR * 0.42,
        baseG * 0.42,
        baseB * 0.42,
      );
      const b1 = pushTerrainVertex(
        buffers,
        bx,
        bottomY,
        bz,
        baseR * 0.42,
        baseG * 0.42,
        baseB * 0.42,
      );
      pushIndices('wall', buffers, a0, b0, a1);
      pushIndices('wall', buffers, b0, b1, a1);
    }
  }

  // Chunk the terrain so the whole-map mesh is not submitted when much of it is
  // outside the camera frustum. Chunks share the same material.
  const terrainChunks: Array<{ mesh: Mesh<BufferGeometry, Material>; topIndexCount: number }> = [];
  for (const [chunk, buffers] of [...chunkBuffers.entries()].sort((a, b) => a[0] - b[0])) {
    const indexCount = buffers.topIndexCount + buffers.wallIndexCount;
    if (!indexCount) continue;
    // Top fans stay first so the far LOD can stop drawing before the walls.
    const indices = new Uint32Array(indexCount);
    indices.set(buffers.topIndices.subarray(0, buffers.topIndexCount), 0);
    indices.set(buffers.wallIndices.subarray(0, buffers.wallIndexCount), buffers.topIndexCount);
    const geometry = new BufferGeometry();
    geometry.setAttribute(
      'position',
      new BufferAttribute(buffers.positions.slice(0, buffers.vertexCount * 3), 3),
    );
    geometry.setAttribute(
      'color',
      new Uint8BufferAttribute(buffers.colors.slice(0, buffers.vertexCount * 3), 3, true),
    );
    geometry.setAttribute(
      'uv',
      new BufferAttribute(buffers.uvs.slice(0, buffers.vertexCount * 2), 2),
    );
    geometry.setIndex(new BufferAttribute(indices, 1));
    setUpNormals(geometry);
    geometry.computeBoundingSphere();
    const mesh: Mesh<BufferGeometry, Material> = new Mesh(geometry, mats.terrain);
    mesh.name = `hex-terrain-${chunk}`;
    group.add(mesh);
    terrainChunks.push({ mesh, topIndexCount: buffers.topIndexCount });
  }
  chunkBuffers.clear();

  // Dark slab under the tiles so the deliberate hex seams never reveal void.
  const b = map.bounds;
  const base = new Mesh(
    new BoxGeometry(b.maxX - b.minX + 8, 1.2, b.maxZ - b.minZ + 8),
    mats.terrainBase,
  );
  base.name = 'terrain-base';
  base.position.set(0, LEVEL_Y[0]! - 2.0, 0);
  group.add(base);

  // Sea: per-cell water surfaces (so land seams do not reveal a reflective
  // plane) plus four ocean strips outside the playable rectangle. The per-cell
  // surfaces are chunked so off-camera water is frustum-culled.
  const waterChunks = new Map<number, WaterBuffers>();
  const waterCorners = Array.from({ length: 6 }, (_, i) =>
    hexCornerOffset(i, HEX_SIZE * 0.995),
  );
  for (let cell = 0; cell < map.cellCount; cell++) {
    if (!map.isWater(cell)) continue;
    const row = map.cellRow[cell]!;
    const col = map.cellCol[cell]!;
    const chunk = chunkKey(row, col);
    let buffers = waterChunks.get(chunk);
    if (!buffers) {
      buffers = createWaterBuffers(waterCellCounts.get(chunk) ?? 0);
      waterChunks.set(chunk, buffers);
    }
    const cx = map.centerX(cell);
    const cz = map.centerZ(cell);
    const baseIndex = pushWaterVertex(buffers, cx, WATER_Y + 0.015, cz);
    for (let i = 0; i < 6; i++) {
      const c = waterCorners[i];
      pushWaterVertex(buffers, cx + c!.x, WATER_Y + 0.015, cz + c!.z);
    }
    for (let i = 0; i < 6; i++) {
      pushWaterIndex(buffers, baseIndex, baseIndex + 1 + ((i + 1) % 6), baseIndex + 1 + i);
    }
  }

  const water = new Group();
  water.name = 'water';
  const waterMeshes: Mesh<BufferGeometry, Material>[] = [];
  for (const [chunk, buffers] of [...waterChunks.entries()].sort((a, b) => a[0] - b[0])) {
    if (!buffers.indexCount) continue;
    const geometry = new BufferGeometry();
    geometry.setAttribute(
      'position',
      new BufferAttribute(buffers.positions.slice(0, buffers.vertexCount * 3), 3),
    );
    geometry.setAttribute(
      'uv',
      new BufferAttribute(buffers.uvs.slice(0, buffers.vertexCount * 2), 2),
    );
    geometry.setIndex(new BufferAttribute(buffers.indices.slice(0, buffers.indexCount), 1));
    setUpNormals(geometry);
    geometry.computeBoundingSphere();
    const mesh = new Mesh(geometry, mats.water);
    mesh.name = `water-${chunk}`;
    mesh.renderOrder = 2;
    water.add(mesh);
    waterMeshes.push(mesh);
  }
  waterChunks.clear();

  // The four ocean strips share the same material and plane as the playable
  // water. They cover the horizon and cannot be chunked.
  const B = map.bounds;
  const O = 900;
  const outerQuads: Array<[number, number, number, number]> = [
    [B.minX - 0.5, B.maxX + 0.5, -O, B.minZ],
    [B.minX - 0.5, B.maxX + 0.5, B.maxZ, O],
    [-O, B.minX - 0.5, B.minZ, B.maxZ],
    [B.maxX + 0.5, O, B.minZ, B.maxZ],
    // The four diagonal quadrants are outside all four edge strips; without
    // these the sea ends in a straight diagonal line at the map corners.
    [-O, B.minX - 0.5, -O, B.minZ],
    [B.maxX + 0.5, O, -O, B.minZ],
    [-O, B.minX - 0.5, B.maxZ, O],
    [B.maxX + 0.5, O, B.maxZ, O],
  ];
  const oceanPositions = new Float32Array(outerQuads.length * 4 * 3);
  const oceanUvs = new Float32Array(outerQuads.length * 4 * 2);
  const oceanIndices = new Uint32Array(outerQuads.length * 6);
  outerQuads.forEach(([x1, x2, z1, z2], q) => {
    const vertex = q * 4;
    const p = vertex * 3;
    oceanPositions.set(
      [x1, WATER_Y - 0.02, z1, x2, WATER_Y - 0.02, z1, x2, WATER_Y - 0.02, z2, x1, WATER_Y - 0.02, z2],
      p,
    );
    oceanUvs.set([x1 / 13, z1 / 13, x2 / 13, z1 / 13, x2 / 13, z2 / 13, x1 / 13, z2 / 13], vertex * 2);
    const i = q * 6;
    oceanIndices.set(
      [vertex, vertex + 2, vertex + 1, vertex, vertex + 3, vertex + 2],
      i,
    );
  });
  const oceanGeo = new BufferGeometry();
  oceanGeo.setAttribute('position', new BufferAttribute(oceanPositions, 3));
  oceanGeo.setAttribute('uv', new BufferAttribute(oceanUvs, 2));
  oceanGeo.setIndex(new BufferAttribute(oceanIndices, 1));
  setUpNormals(oceanGeo);
  oceanGeo.computeBoundingSphere();
  const ocean = new Mesh(oceanGeo, mats.water);
  ocean.name = 'water-ocean';
  ocean.renderOrder = 2;
  water.add(ocean);
  waterMeshes.push(ocean);

  // Pre-compile the far-water shader variant (no normal map) with the real
  // water geometry layout. It never renders at runtime.
  const farWaterWarmup = new Mesh(oceanGeo, mats.waterFar);
  farWaterWarmup.name = 'water-far-warmup';
  farWaterWarmup.visible = false;
  water.add(farWaterWarmup);

  group.add(water);

  // Subtle hex grid on land. Every land edge is emitted exactly once into a
  // single line batch instead of one draw per chunk.
  let gridPositions: Float32Array = new Float32Array(Math.max(6, gridVertices * 3));
  let gridVertexCount = 0;
  const pushGridVertex = (x: number, y: number, z: number): void => {
    const i3 = gridVertexCount * 3;
    if (i3 + 3 > gridPositions.length) {
      gridPositions = growFloat(gridPositions, Math.max(i3 + 3, gridPositions.length * 2));
    }
    gridPositions[i3] = x;
    gridPositions[i3 + 1] = y;
    gridPositions[i3 + 2] = z;
    gridVertexCount++;
  };
  for (let cell = 0; cell < map.cellCount; cell++) {
    if (map.isWater(cell)) continue;
    const row = map.cellRow[cell]!;
    const col = map.cellCol[cell]!;
    const cx = map.centerX(cell);
    const cz = map.centerZ(cell);
    const y = map.cellY(cell) + 0.045;
    for (let edge = 0; edge < 6; edge++) {
      if (!gridEdgeVisible(cell, row, col, edge)) continue;
      const a = corners[edge];
      const c = corners[(edge + 1) % 6];
      pushGridVertex(cx + a!.x, y, cz + a!.z);
      pushGridVertex(cx + c!.x, y, cz + c!.z);
    }
  }
  const gridGroup = new Group();
  gridGroup.name = 'terrain-grid';
  const gridGeometry = new BufferGeometry();
  gridGeometry.setAttribute(
    'position',
    new BufferAttribute(gridPositions.slice(0, gridVertexCount * 3), 3),
  );
  gridGeometry.computeBoundingSphere();
  const gridLines = new LineSegments(gridGeometry, mats.grid);
  gridLines.name = 'hex-grid';
  gridLines.renderOrder = 1;
  gridGroup.add(gridLines);
  group.add(gridGroup);

  // Vegetation.
  const dummy = new Object3D();
  const trees = map.decorations.filter((d) => d.kind !== 2);
  const rocks = map.decorations.filter((d) => d.kind === 2);
  const trunks = new InstancedMesh(geoms.trunk, mats.trunk, Math.max(1, trees.length));
  const conifers = new InstancedMesh(
    geoms.foliageCone,
    mats.foliage,
    Math.max(1, trees.filter((t) => t.kind === 0).length),
  );
  const broadleaf = new InstancedMesh(
    geoms.foliageRound,
    mats.foliage2,
    Math.max(1, trees.filter((t) => t.kind === 1).length),
  );
  let trunkI = 0;
  let coniferI = 0;
  let broadI = 0;
  for (const deco of trees) {
    const x = map.centerX(deco.cell);
    const z = map.centerZ(deco.cell);
    const y = map.cellY(deco.cell) + 0.02;
    const s = deco.scale;
    dummy.position.set(x, y + 0.75 * s, z);
    dummy.rotation.set(0, deco.yaw, 0);
    dummy.scale.set(0.7 * s, 1.5 * s, 0.7 * s);
    dummy.updateMatrix();
    trunks.setMatrixAt(trunkI++, dummy.matrix);
    if (deco.kind === 0) {
      dummy.position.set(x, y + 2.0 * s, z);
      dummy.rotation.set(0, deco.yaw, 0);
      dummy.scale.set(1.05 * s, 1.15 * s, 1.05 * s);
      dummy.updateMatrix();
      conifers.setMatrixAt(coniferI++, dummy.matrix);
    } else {
      dummy.position.set(x, y + 2.15 * s, z);
      dummy.rotation.set(0, deco.yaw, 0);
      dummy.scale.set(1.35 * s, 1.0 * s, 1.35 * s);
      dummy.updateMatrix();
      broadleaf.setMatrixAt(broadI++, dummy.matrix);
    }
  }
  trunks.name = 'terrain-trunks';
  conifers.name = 'terrain-conifers';
  broadleaf.name = 'terrain-broadleaf';
  setInstanceCount(trunks, trunkI);
  setInstanceCount(conifers, coniferI);
  setInstanceCount(broadleaf, broadI);
  group.add(trunks, conifers, broadleaf);

  const rockMesh = new InstancedMesh(geoms.rock, mats.rock, Math.max(1, rocks.length));
  rockMesh.name = 'terrain-rocks';
  rocks.forEach((deco, i) => {
    const s = deco.scale * 0.8;
    dummy.position.set(
      map.centerX(deco.cell),
      map.cellY(deco.cell) + 0.3 * s,
      map.centerZ(deco.cell),
    );
    dummy.rotation.set(deco.yaw * 0.4, deco.yaw, deco.yaw * 0.2);
    dummy.scale.set(1.3 * s, 0.9 * s, 1.1 * s);
    dummy.updateMatrix();
    rockMesh.setMatrixAt(i, dummy.matrix);
  });
  setInstanceCount(rockMesh, rocks.length);
  group.add(rockMesh);

  // Mass deposits: glowing crystal clusters.
  const crystalMesh = new InstancedMesh(
    geoms.crystal,
    mats.crystal,
    Math.max(1, map.massSpots.length * 3),
  );
  const glowMesh = new InstancedMesh(
    geoms.hexPlaneUnit,
    mats.crystalGlow,
    Math.max(1, map.massSpots.length),
  );
  let crystalI = 0;
  map.massSpots.forEach((cell, spotIndex) => {
    const rng = new Rng(map.seed ^ (cell * 2654435761));
    const x = map.centerX(cell);
    const z = map.centerZ(cell);
    const y = map.cellY(cell);
    dummy.position.set(x, y + 0.05, z);
    dummy.rotation.set(0, rng.range(0, Math.PI * 2), 0);
    dummy.scale.set(2.0, 1, 2.0);
    dummy.updateMatrix();
    glowMesh.setMatrixAt(spotIndex, dummy.matrix);
    for (let k = 0; k < 3; k++) {
      const a = rng.range(0, Math.PI * 2);
      const r = rng.range(0.3, 1.1);
      const h = rng.range(0.8, 2.0);
      dummy.position.set(x + Math.cos(a) * r, y + h * 0.45, z + Math.sin(a) * r);
      dummy.rotation.set(rng.range(-0.4, 0.4), a, rng.range(-0.35, 0.35));
      dummy.scale.set(rng.range(0.35, 0.7), h, rng.range(0.35, 0.7));
      dummy.updateMatrix();
      crystalMesh.setMatrixAt(crystalI++, dummy.matrix);
    }
  });
  setInstanceCount(crystalMesh, crystalI);
  setInstanceCount(glowMesh, map.massSpots.length);
  group.add(crystalMesh, glowMesh);

  // Road dashes.
  const dashes: Array<{ x: number; y: number; z: number; yaw: number }> = [];
  map.roadCells.forEach((cell) => {
    // Three-colour the hex grid via axial q-r modulo 3. Simple row/col parity
    // leaves adjacent dashes on half the diagonal steps (row/col changes by
    // 0 or 2), producing paired dashes and paired gaps.
    const row = map.cellRow[cell]!;
    const col = map.cellCol[cell]!;
    const q = col - ((row - (row & 1)) >> 1);
    if (((q - row) % 3 + 3) % 3 !== 0) return;
    const neighbors: number[] = [];
    map.neighborsOf(cell, neighbors);
    for (const other of neighbors) {
      if (map.terrain[other] !== TerrainType.Road && map.terrain[other] !== TerrainType.Bridge)
        continue;
      const dx = map.centerX(other) - map.centerX(cell);
      const dz = map.centerZ(other) - map.centerZ(cell);
      if (Math.sqrt(dx * dx + dz * dz) < 0.1) continue;
      dashes.push({
        x: map.centerX(cell),
        y: map.cellY(cell) + 0.06,
        z: map.centerZ(cell),
        yaw: Math.atan2(dx, dz),
      });
      break;
    }
  });
  if (dashes.length) {
    const dashMesh = new InstancedMesh(geoms.roadDash, mats.roadMark, dashes.length);
    dashMesh.name = 'terrain-road-dashes';
    dashes.forEach((d, i) => {
      dummy.position.set(d.x, d.y, d.z);
      dummy.rotation.set(0, d.yaw, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      dashMesh.setMatrixAt(i, dummy.matrix);
    });
    setInstanceCount(dashMesh, dashes.length);
    group.add(dashMesh);
  }

  // Bridge guard rails on water-facing edges.
  const rails: Array<{ x: number; y: number; z: number; yaw: number }> = [];
  for (const cell of map.bridgeCells) {
    const neighbors: number[] = [];
    map.neighborsOf(cell, neighbors);
    for (const other of neighbors) {
      if (!map.isWater(other)) continue;
      const dx = map.centerX(other) - map.centerX(cell);
      const dz = map.centerZ(other) - map.centerZ(cell);
      const len = Math.sqrt(dx * dx + dz * dz) || 1;
      const ux = dx / len;
      const uz = dz / len;
      rails.push({
        x: map.centerX(cell) + ux * HEX_SIZE * 0.82,
        y: map.cellY(cell) + 0.55,
        z: map.centerZ(cell) + uz * HEX_SIZE * 0.82,
        yaw: Math.atan2(-uz, ux),
      });
    }
  }
  if (rails.length) {
    const railMesh = new InstancedMesh(geoms.bridgeRail, mats.bridgeMetal, rails.length);
    railMesh.name = 'terrain-bridge-rails';
    rails.forEach((rail, i) => {
      dummy.position.set(rail.x, rail.y, rail.z);
      dummy.rotation.set(0, rail.yaw, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      railMesh.setMatrixAt(i, dummy.matrix);
    });
    setInstanceCount(railMesh, rails.length);
    group.add(railMesh);
  }

  // Subpixel scenery is dropped at strategic zoom levels. The terrain grid and
  // individual trees/rocks/road dashes are invisible at max zoom but still cost
  // vertices, raster samples and state. Mass crystals remain visible because they
  // are gameplay-critical.
  const detailGroup = new Group();
  detailGroup.name = 'terrain-detail';
  for (const name of [
    'terrain-trunks',
    'terrain-conifers',
    'terrain-broadleaf',
    'terrain-rocks',
    'terrain-road-dashes',
    'terrain-bridge-rails',
  ]) {
    const object = group.getObjectByName(name);
    if (object) detailGroup.add(object);
  }
  group.add(detailGroup);
  let gridVisible = true;
  let detailVisible = true;
  let flatTerrain = false;
  let farWater = false;
  const setLod = (distance: number): void => {
    const wantGrid = distance < GRID_LOD_DISTANCE;
    if (gridVisible !== wantGrid) {
      gridVisible = wantGrid;
      gridGroup.visible = wantGrid;
    }
    const wantDetail = distance < DETAIL_LOD_DISTANCE;
    if (detailVisible !== wantDetail) {
      detailVisible = wantDetail;
      detailGroup.visible = wantDetail;
    }
    // At strategic zoom cliff walls are ~1px tall; dropping them from the
    // index range removes their vertex work.
    const wantFlat = distance > TERRAIN_FLAT_DISTANCE;
    if (flatTerrain !== wantFlat) {
      flatTerrain = wantFlat;
      for (const chunk of terrainChunks) {
        const total = chunk.mesh.geometry.index?.count ?? 0;
        chunk.mesh.geometry.setDrawRange(
          0,
          wantFlat ? chunk.topIndexCount : total,
        );
      }
    }
    const wantFarWater = distance > WATER_FAR_DISTANCE;
    if (farWater !== wantFarWater) {
      farWater = wantFarWater;
      const material = wantFarWater ? mats.waterFar : mats.water;
      for (const mesh of waterMeshes) mesh.material = material;
    }
  };

  const normalMap = mats.water.normalMap;
  const waterNormalOffset = (): void => {
    if (normalMap) {
      normalMap.offset.x += 0.00035;
      normalMap.offset.y += 0.00022;
    }
  };

  const dispose = (): void => {
    for (const chunk of terrainChunks) chunk.mesh.geometry.dispose();
    for (const mesh of waterMeshes) mesh.geometry.dispose();
    gridGeometry.dispose();
    base.geometry.dispose();
    group.traverse((object) => {
      if (object instanceof InstancedMesh) object.dispose();
    });
  };

  return { group, waterNormalOffset, setLod, dispose };
}
