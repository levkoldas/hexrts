import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

export interface RelayProcess {
  port: number;
  stop(): Promise<number | null>;
}

/** Start the real relay on an OS-assigned port, with no reserve/rebind race. */
export async function startRelayProcess(
  staticDir: string,
  timeouts: NodeJS.ProcessEnv = {},
): Promise<RelayProcess> {
  const child = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], {
    cwd: root,
    env: {
      ...process.env,
      HEXRTS_HTTP_IDLE_MS: undefined,
      HEXRTS_HTTP_HEADERS_MS: undefined,
      HEXRTS_TRUST_PROXY: undefined,
      HEXRTS_ALLOWED_HOSTS: undefined,
      DEBUG_NET: undefined,
      ...timeouts,
      PORT: '0',
      HOST: '127.0.0.1',
      HEXRTS_STATIC_DIR: staticDir,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const { promise: closed, resolve: markClosed } = Promise.withResolvers<number | null>();
  child.once('close', markClosed);
  const stop = async (): Promise<number | null> => {
    if (child.exitCode !== null || child.signalCode !== null || child.pid === undefined) return closed;
    child.kill('SIGTERM');
    const deadline = setTimeout(() => child.kill('SIGKILL'), 2_000);
    try {
      return await closed;
    } finally {
      clearTimeout(deadline);
    }
  };

  const { promise: ready, resolve, reject } = Promise.withResolvers<number>();
  let output = '';
  const deadline = setTimeout(() => fail(new Error(`relay startup timed out: ${output}`)), 15_000);
  const cleanup = (): void => {
    clearTimeout(deadline);
    child.stdout.off('data', onData);
    child.stderr.off('data', onData);
    child.off('error', fail);
    child.off('close', onClose);
    child.stdout.resume();
    child.stderr.resume();
  };
  const fail = (error: Error): void => {
    cleanup();
    reject(error);
  };
  const onData = (chunk: Buffer): void => {
    output += chunk.toString();
    const portText = /relay listening on http:\/\/127\.0\.0\.1:(\d+)  /.exec(output)?.[1];
    if (!portText) return;
    cleanup();
    resolve(Number(portText));
  };
  const onClose = (code: number | null): void => {
    fail(new Error(`relay exited during startup (${code}): ${output}`));
  };
  child.stdout.on('data', onData);
  child.stderr.on('data', onData);
  child.once('error', fail);
  child.once('close', onClose);

  try {
    return { port: await ready, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}
