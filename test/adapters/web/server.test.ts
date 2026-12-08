import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runBuild, ServerError, startServer, type Running } from '../../../src/adapters/web/rendered/server.js';
import { serveStatic } from '../../../src/adapters/web/rendered/static-server.js';
import { tempDir } from '../../helpers/temp.js';
import { PORT_WAIT_MS, withPortLock } from './helpers.js';

// Test inputs: test/fixtures/web-static (a static server on a fixed port) and test/fixtures/web-server (two commands
// that misbehave).
const staticDir = path.join(import.meta.dirname, '../../fixtures/web-static');
const serverDir = path.join(import.meta.dirname, '../../fixtures/web-server');
const URL_4391 = 'http://127.0.0.1:4391';
const SERVE = ['node', 'serve.mjs', '4391'];

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const count = (needle: string): number =>
  execFileSync('ps', ['-axo', 'command='], { encoding: 'utf8' }).split('\n').filter((l) => l.includes(needle)).length;

// a port that is free now: bind port 0, read it, close
const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address() as { port: number };
      srv.close(() => resolve(port));
    });
  });

const running: Running[] = [];
afterEach(async () => {
  for (const r of running.splice(0)) await r.stop();
});

describe('startServer', () => {
  // the fixed port's lock (helpers.ts): run-rendered.slow.test.ts starts the same fixture server on 4391
  it('waits for the first HTTP answer; stop() leaves no process', () => withPortLock(4391, async () => {
    const s = await startServer(SERVE, staticDir, `${URL_4391}/izzy-ds/states/index.json`, 20000, {});
    running.push(s);
    expect(s.pid).not.toBeNull();
    expect((await fetch(`${URL_4391}/izzy-ds/states/index.json`)).status).toBe(200);
    await s.stop();
    expect(alive(s.pid!)).toBe(false);
    await expect(fetch(`${URL_4391}/`)).rejects.toThrow();
  }, PORT_WAIT_MS), PORT_WAIT_MS);

  it('a command that exits at once is a ServerError naming the command, the code and stderr, within 2 s', async () => {
    const t0 = Date.now();
    const err = await startServer(['node', 'exit-early.mjs'], serverDir, `http://127.0.0.1:${await freePort()}`, 20000, {}).catch((e: unknown) => e);
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(err).toBeInstanceOf(ServerError);
    const e = err as ServerError;
    expect(e.command).toEqual(['node', 'exit-early.mjs']);
    expect(e.message).toContain('node exit-early.mjs');
    expect(e.message).toContain('exited with code 3');
    expect(e.message).toContain('boom: cannot start');
  });

  it('a command that never listens is a ServerError at the timeout, and the child is gone', async () => {
    const before = count('never-listens.mjs');
    const err = await startServer(['node', 'never-listens.mjs'], serverDir, `http://127.0.0.1:${await freePort()}`, 1500, {}).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ServerError);
    expect((err as ServerError).message).toMatch(/1500 ms|1\.5 s/);
    expect(count('never-listens.mjs')).toBe(before);
  });

  it('a server that never answers at the URL but answers at another loopback address says where it answers', async () => {
    // test input: a server that listens on [::1] only, as astro preview does for localhost in a container with no global IPv6
    const dir = tempDir('izzy-server-v6-');
    writeFileSync(
      path.join(dir, 'v6-server.mjs'),
      "import { createServer } from 'node:http';\ncreateServer((q, r) => r.end('v6')).listen(Number(process.argv[2]), '::1');\n",
    );
    const port = await freePort();
    const before = count('v6-server.mjs');
    const err = await startServer(['node', 'v6-server.mjs', String(port)], dir, `http://127.0.0.1:${port}`, 1500, {}).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ServerError);
    const m = (err as ServerError).message;
    expect(m).toContain(`did not answer at http://127.0.0.1:${port} within 1500 ms`);
    expect(m).toContain(`it answers at http://[::1]:${port}`);
    expect(count('v6-server.mjs')).toBe(before);
  });

  it('a second server on a port in use is refused before anything is spawned', () => withPortLock(4391, async () => {
    const first = await startServer(SERVE, staticDir, URL_4391, 20000, {});
    running.push(first);
    try {
      const before = count('serve.mjs 4391');
      const err = await startServer(SERVE, staticDir, URL_4391, 20000, {}).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ServerError);
      expect((err as ServerError).message).toBe('http://127.0.0.1:4391 already in use');
      expect(count('serve.mjs 4391')).toBe(before);
    } finally {
      await first.stop(); // inside the lock: the port is free before the next holder takes it
    }
  }, PORT_WAIT_MS), PORT_WAIT_MS);

  it('passes the env to the child', async () => {
    const dir = tempDir('izzy-server-env-');
    writeFileSync(
      path.join(dir, 'env-server.mjs'),
      "import { createServer } from 'node:http';\ncreateServer((q, r) => r.end(process.env.IZZY_TEST_ENV ?? '')).listen(Number(process.env.IZZY_TEST_PORT), '127.0.0.1');\n",
    );
    const port = await freePort();
    const s = await startServer(['node', 'env-server.mjs'], dir, `http://127.0.0.1:${port}`, 20000, { IZZY_TEST_ENV: 'hello', IZZY_TEST_PORT: String(port) });
    running.push(s);
    expect(await (await fetch(`http://127.0.0.1:${port}`)).text()).toBe('hello');
  });
});

describe('runBuild', () => {
  it('a command that never exits is a ServerError at the timeout, and the child is gone', async () => {
    const before = count('never-listens.mjs');
    const err = await runBuild(['node', 'never-listens.mjs'], serverDir, {}, 1500).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ServerError);
    expect(count('never-listens.mjs')).toBe(before);
  });

  it('a failing build names the command, the code and stderr', async () => {
    const err = await runBuild(['node', 'exit-early.mjs'], serverDir, {}, 20000).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ServerError);
    expect((err as ServerError).message).toContain('exited with code 3');
    expect((err as ServerError).message).toContain('boom: cannot start');
  });

  it('a build that succeeds resolves', async () => {
    await expect(runBuild(['node', '-e', '0'], serverDir, {}, 20000)).resolves.toBeUndefined();
  });
});

describe('serveStatic', () => {
  it('serves a directory index, refuses ".." and non-GET methods', async () => {
    const dir = tempDir('izzy-static-');
    mkdirSync(path.join(dir, 'site/a'), { recursive: true });
    writeFileSync(path.join(dir, 'site/a/index.html'), '<p>a</p>');
    writeFileSync(path.join(dir, 'site/index.html'), '<p>root</p>');
    writeFileSync(path.join(dir, 'package.json'), '{}');
    const s = await serveStatic(path.join(dir, 'site'));
    running.push(s);
    expect(s.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(await (await fetch(`${s.url}/`)).text()).toBe('<p>root</p>');
    expect(await (await fetch(`${s.url}/a/`)).text()).toBe('<p>a</p>');
    expect((await fetch(`${s.url}/a/missing.html`)).status).toBe(404);
    expect((await fetch(`${s.url}/a`)).status).toBe(404); // a directory without its trailing slash
    // fetch normalises '..', so send the raw path
    const raw = await new Promise<string>((resolve, reject) => {
      import('node:net').then(({ createConnection }) => {
        const port = Number(new URL(s.url).port);
        const sock = createConnection(port, '127.0.0.1', () => sock.write('GET /../package.json HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n'));
        let out = '';
        sock.on('data', (d) => (out += d));
        sock.on('end', () => resolve(out));
        sock.on('error', reject);
      }, reject);
    });
    expect(raw.split('\r\n')[0]).toContain('404');
    expect(raw).not.toContain('{}');
    expect((await fetch(`${s.url}/`, { method: 'POST' })).status).toBe(405);
    expect((await fetch(`${s.url}/`, { method: 'HEAD' })).status).toBe(200);
  });

  it('stop() closes the server', async () => {
    const dir = tempDir('izzy-static-');
    writeFileSync(path.join(dir, 'index.html'), 'x');
    const s = await serveStatic(dir);
    await s.stop();
    await expect(fetch(s.url)).rejects.toThrow();
  });
});

// PR #47 review W03: a URL that can't be polled is refused before anything is spawned, so no failed startup leaves a
// server running. The serve command is a test input: it writes its pid, then stays up without listening.
describe('startServer with a URL it cannot poll (W03)', () => {
  it('refuses it before spawning, and nothing is left running', async () => {
    const dir = tempDir('izzy-ds-serve-');
    const pidFile = path.join(dir, 'pid');
    const cmd = ['node', '-e', `require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => {}, 1000)`];
    let pid: number | null = null;
    try {
      await expect(startServer(cmd, dir, 'http://127.0.0.1:99999', 800, {})).rejects.toBeInstanceOf(ServerError);
      try {
        pid = Number(readFileSync(pidFile, 'utf8'));
      } catch {
        pid = null; // never started
      }
      expect(pid === null || !alive(pid)).toBe(true);
    } finally {
      if (pid !== null && alive(pid)) process.kill(pid, 'SIGKILL');
    }
  });
});
