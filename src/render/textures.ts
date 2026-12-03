import { CanvasTexture, NoColorSpace, RepeatWrapping, SRGBColorSpace } from 'three';

function canvas(size: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  if (!ctx) throw new Error('2D canvas unavailable');
  return [c, ctx];
}

/** Seamless periodic value field, 0..1. */
function periodic(x: number, y: number, seed: number): number {
  const f = Math.PI * 2;
  const n =
    Math.sin(x * f * 2 + seed) * Math.sin(y * f * 3 - seed * 0.7) * 0.32 +
    Math.sin(x * f * 5 - seed * 1.3) * Math.sin(y * f * 4 + seed) * 0.18 +
    Math.sin(x * f * 11 + y * f * 7 + seed) * 0.08;
  return 0.5 + n;
}

export function terrainDetailTexture(): CanvasTexture {
  const size = 128;
  const [c, ctx] = canvas(size);
  const img = ctx.createImageData(size, size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const v = y / size;
      const n = periodic(u, v, 3.1);
      // Keep every term period-1 in both axes so RepeatWrapping tiles without
      // a visible seam. A pixel-index hash would break at the wrap edge.
      const grit =
        Math.sin(u * Math.PI * 2 * 17) * Math.sin(v * Math.PI * 2 * 19 + 1.7) * 0.5;
      const val = Math.max(0, Math.min(255, 205 + n * 38 + grit * 14));
      const i = (y * size + x) * 4;
      img.data[i] = val;
      img.data[i + 1] = val;
      img.data[i + 2] = val;
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new CanvasTexture(c);
  tex.wrapS = RepeatWrapping;
  tex.wrapT = RepeatWrapping;
  tex.repeat.set(1, 1);
  tex.colorSpace = SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

export function metalDetailTexture(): CanvasTexture {
  const size = 64;
  const [c, ctx] = canvas(size);
  ctx.fillStyle = '#c9c9c9';
  ctx.fillRect(0, 0, size, size);
  for (let i = 0; i < 220; i++) {
    const x = (i * 73) % size;
    const y = (i * 41) % size;
    ctx.fillStyle = i % 3 === 0 ? 'rgba(255,255,255,0.35)' : 'rgba(0,0,0,0.18)';
    ctx.fillRect(x, y, 1 + (i % 3), 1);
  }
  ctx.strokeStyle = 'rgba(0,0,0,0.22)';
  ctx.lineWidth = 1;
  for (let i = 0; i < 8; i++) {
    ctx.beginPath();
    ctx.moveTo(0, i * 16 + 4);
    ctx.lineTo(size, i * 16 + 4);
    ctx.stroke();
  }
  const tex = new CanvasTexture(c);
  tex.wrapS = RepeatWrapping;
  tex.wrapT = RepeatWrapping;
  tex.repeat.set(2, 2);
  tex.colorSpace = SRGBColorSpace;
  return tex;
}

export function waterNormalTexture(): CanvasTexture {
  const size = 128;
  const [c, ctx] = canvas(size);
  const img = ctx.createImageData(size, size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const v = y / size;
      // Cross terms must be whole cycles in both axes for a seamless tile.
      const dx =
        Math.cos(u * Math.PI * 2 * 4 + v * Math.PI * 2 * 3) * 0.55 +
        Math.cos(u * Math.PI * 2 * 9 - v * Math.PI * 2 * 2) * 0.25;
      const dy =
        Math.cos(v * Math.PI * 2 * 6 + u * Math.PI * 2 * 2) * 0.5 +
        Math.cos(v * Math.PI * 2 * 13 - u * Math.PI * 2) * 0.2;
      const i = (y * size + x) * 4;
      img.data[i] = 128 + dx * 50;
      img.data[i + 1] = 128 + dy * 50;
      img.data[i + 2] = 255;
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new CanvasTexture(c);
  tex.wrapS = RepeatWrapping;
  tex.wrapT = RepeatWrapping;
  tex.repeat.set(26, 26);
  tex.colorSpace = NoColorSpace;
  return tex;
}

export function skyTexture(): CanvasTexture {
  const size = 256;
  const [c, ctx] = canvas(size);
  const g = ctx.createLinearGradient(0, 0, 0, size);
  g.addColorStop(0, '#050a12');
  g.addColorStop(0.45, '#0d1c26');
  g.addColorStop(0.72, '#274450');
  g.addColorStop(0.86, '#7c6248');
  g.addColorStop(1, '#131a1c');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  // Sparse cold stars near the zenith.
  for (let i = 0; i < 90; i++) {
    const x = (i * 97) % size;
    const y = (i * 23) % Math.floor(size * 0.45);
    const a = 0.15 + ((i * 37) % 100) / 380;
    ctx.fillStyle = `rgba(190,235,255,${a})`;
    ctx.fillRect(x, y, 1, 1);
  }
  const tex = new CanvasTexture(c);
  tex.colorSpace = SRGBColorSpace;
  return tex;
}
