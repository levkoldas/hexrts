import {
  existsSync,
  readdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, extname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  brotliCompressSync,
  constants as zlibConstants,
  gzipSync,
} from 'node:zlib';

const DIST = join(process.cwd(), 'dist');
const COMPRESSIBLE: Record<string, true> = {
  '.html': true,
  '.js': true,
  '.css': true,
  '.svg': true,
  '.json': true,
  '.txt': true,
  '.wasm': true,
  '.xml': true,
};
/** Minimum raw size for a sidecar; index.html bypasses this threshold. */
const MIN_BYTES = 1024;

function removeSidecar(path: string, extension: '.br' | '.gz'): void {
  const sidecar = `${path}${extension}`;
  if (existsSync(sidecar)) unlinkSync(sidecar);
}

function removeSidecars(path: string): void {
  removeSidecar(path, '.br');
  removeSidecar(path, '.gz');
}

/** Publish a complete sidecar so a running relay never reads a partial file. */
function writeSidecar(path: string, data: Buffer): void {
  const temporary = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(temporary, data);
    renameSync(temporary, path);
  } finally {
    if (existsSync(temporary)) unlinkSync(temporary);
  }
}

function walk(dir: string): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(path);
      continue;
    }
    if (!entry.isFile()) continue;
    const extension = extname(path);
    if (extension === '.br' || extension === '.gz') {
      const source = path.slice(0, -extension.length);
      if (!existsSync(source)) unlinkSync(path);
      continue;
    }
    if (COMPRESSIBLE[extension] !== true) {
      removeSidecars(path);
      continue;
    }
    const raw = readFileSync(path);
    if (raw.length < MIN_BYTES && basename(path) !== 'index.html') {
      removeSidecars(path);
      continue;
    }
    const brotli = brotliCompressSync(raw, {
      params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 11 },
    });
    const gzip = gzipSync(raw, { level: 9 });
    const written: string[] = [];
    if (brotli.length < raw.length) {
      writeSidecar(`${path}.br`, brotli);
      written.push(`br ${brotli.length} B`);
    } else removeSidecar(path, '.br');
    if (gzip.length < raw.length) {
      writeSidecar(`${path}.gz`, gzip);
      written.push(`gz ${gzip.length} B`);
    } else removeSidecar(path, '.gz');
    const name = path.slice(dir.length + 1);
    process.stdout.write(
      `precompressed ${name} (${raw.length} B -> ${written.length ? written.join(', ') : 'no sidecars'})\n`,
    );
  }
}

/**
 * Emit `.br` and `.gz` sidecars for compressible build assets. Exported so
 * tests can exercise it against a fixture directory; running the module
 * directly only compresses `dist/`.
 */
export function precompressDirectory(distDir = DIST): void {
  walk(distDir);
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  precompressDirectory();
}
