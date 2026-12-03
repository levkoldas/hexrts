import { randomBytes } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { precompressDirectory } from '../scripts/precompress';

const directories: string[] = [];

function fixture(): string {
  const dir = mkdtempSync(join(tmpdir(), 'hexrts-precompress-'));
  directories.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('precompression', () => {
  it('writes smaller sidecars and removes stale ones for skipped files', () => {
    const dir = fixture();
    mkdirSync(join(dir, 'assets'));
    const app = join(dir, 'assets', 'app.js');
    const raw = Buffer.from('const value = 42;\n'.repeat(500));
    writeFileSync(app, raw);
    writeFileSync(join(dir, 'small.json'), '{"ok":true}');
    writeFileSync(join(dir, 'small.json.br'), 'stale');
    writeFileSync(join(dir, 'small.json.gz'), 'stale');
    precompressDirectory(dir);
    expect(brotliDecompressSync(readFileSync(`${app}.br`))).toEqual(raw);
    expect(gunzipSync(readFileSync(`${app}.gz`))).toEqual(raw);
    expect(readdirSync(join(dir, 'assets')).some((name) => name.endsWith('.tmp'))).toBe(false);
    expect(existsSync(join(dir, 'small.json.br'))).toBe(false);
    expect(existsSync(join(dir, 'small.json.gz'))).toBe(false);
  });

  it('does not retain sidecars that expand incompressible data', () => {
    const dir = fixture();
    writeFileSync(join(dir, 'random.json'), randomBytes(4096));
    writeFileSync(join(dir, 'random.json.br'), 'stale');
    writeFileSync(join(dir, 'random.json.gz'), 'stale');
    precompressDirectory(dir);
    expect(existsSync(join(dir, 'random.json.br'))).toBe(false);
    expect(existsSync(join(dir, 'random.json.gz'))).toBe(false);
  });

  it('does not report sidecars that were skipped', () => {
    const dir = fixture();
    writeFileSync(join(dir, 'random.json'), randomBytes(4096));
    const lines: string[] = [];
    const stdout = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      lines.push(String(chunk));
      return true;
    });
    try {
      precompressDirectory(dir);
    } finally {
      stdout.mockRestore();
    }
    expect(lines.join('')).toContain('random.json');
    expect(lines.join('')).toContain('no sidecars');
    expect(lines.join('')).not.toMatch(/br \d+ B/);
  });

  it('skips compressible files below the 1 KiB threshold', () => {
    const dir = fixture();
    writeFileSync(join(dir, 'small.js'), 'x'.repeat(1023));
    writeFileSync(join(dir, 'boundary.js'), 'x'.repeat(1024));
    precompressDirectory(dir);
    expect(existsSync(join(dir, 'small.js.br'))).toBe(false);
    expect(existsSync(join(dir, 'small.js.gz'))).toBe(false);
    expect(existsSync(join(dir, 'boundary.js.br'))).toBe(true);
    expect(existsSync(join(dir, 'boundary.js.gz'))).toBe(true);
  });

  it('always compresses index.html even below the size threshold', () => {
    const dir = fixture();
    writeFileSync(join(dir, 'index.html'), '<div>VECTOR HEX</div>'.repeat(10));
    precompressDirectory(dir);
    expect(existsSync(join(dir, 'index.html.br'))).toBe(true);
    expect(existsSync(join(dir, 'index.html.gz'))).toBe(true);
  });

  it('removes sidecars when their source file was deleted', () => {
    const dir = fixture();
    const source = join(dir, 'app.js');
    writeFileSync(source, 'const value = 42;\n'.repeat(500));
    precompressDirectory(dir);
    expect(existsSync(`${source}.br`)).toBe(true);
    rmSync(source);
    precompressDirectory(dir);
    expect(existsSync(`${source}.br`)).toBe(false);
    expect(existsSync(`${source}.gz`)).toBe(false);
  });

  it('does not leave sidecars for non-compressible extensions', () => {
    const dir = fixture();
    writeFileSync(join(dir, 'image.png'), randomBytes(2048));
    writeFileSync(join(dir, 'image.png.br'), 'stale');
    writeFileSync(join(dir, 'image.png.gz'), 'stale');
    precompressDirectory(dir);
    expect(existsSync(join(dir, 'image.png.br'))).toBe(false);
    expect(existsSync(join(dir, 'image.png.gz'))).toBe(false);
  });
});
