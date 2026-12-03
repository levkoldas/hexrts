import { afterEach, describe, expect, it } from 'vitest';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startRelayProcess, type RelayProcess } from './relay-process';

let relay: RelayProcess | undefined;
let fixture = '';

afterEach(async () => {
  try {
    if (relay) expect(await relay.stop()).toBe(0);
  } finally {
    if (fixture) rmSync(fixture, { recursive: true, force: true });
  }
});

describe('symlinked static deployment root', () => {
  it('keeps shell caching and follows a retargeted release symlink', async () => {
    fixture = mkdtempSync(join(tmpdir(), 'hexrts-static-root-'));
    const release1 = join(fixture, 'release-1');
    const release2 = join(fixture, 'release-2');
    const current = join(fixture, 'current');
    mkdirSync(release1);
    mkdirSync(release2);
    writeFileSync(join(release1, 'index.html'), '<html>RELEASE ONE VECTOR HEX</html>');
    writeFileSync(join(release2, 'index.html'), '<html>RELEASE TWO VECTOR HEX</html>');
    symlinkSync(release1, current, 'dir');

    relay = await startRelayProcess(current);
    const url = `http://127.0.0.1:${relay.port}/deep/link`;
    const first = await fetch(url);
    expect(first.status).toBe(200);
    expect(await first.text()).toContain('RELEASE ONE');
    expect(first.headers.get('cache-control')).toBe('no-cache');

    unlinkSync(current);
    symlinkSync(release2, current, 'dir');
    const second = await fetch(url);
    expect(second.status).toBe(200);
    expect(await second.text()).toContain('RELEASE TWO');
    expect(second.headers.get('cache-control')).toBe('no-cache');
  }, 30_000);
});
