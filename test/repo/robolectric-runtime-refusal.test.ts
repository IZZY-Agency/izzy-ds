// On 2026-12-24 Maven Central refused Robolectric's runtime with 429 and `Retry-After: 69148`, about 19 hours (issues #194
// and #197). scripts/fetch-robolectric-runtime.sh must fail at once then, not wait until the job's own limit ends it. That
// rests on curl: with --retry-max-time it gives up when the wait asked for would pass the limit. Seen with curl 8.5.0 (Ubuntu
// 24.04, the runner's) and 8.14.1 (macOS). The server here is a test input: one of this machine, in Maven Central's place.
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, it } from 'vitest';
import { tempDir } from '../helpers/temp.js';
import { limit } from '../helpers/limits.js';

const CENTRAL = 'https://repo1.maven.org/maven2';
const GIVE_UP_MS = 20_000; // a script that waits is stopped here, and its status is then null

it.skipIf(process.platform === 'win32')("the runtime's script fails after one request when Maven Central asks for a wait of 19 hours", async () => {
  const script = readFileSync('scripts/fetch-robolectric-runtime.sh', 'utf8');
  expect(script.split(CENTRAL)).toHaveLength(2);
  let requests = 0;
  const server = createServer((_, res) => {
    requests += 1;
    res.writeHead(429, { 'Retry-After': '69148' }).end();
  });
  await new Promise<void>((done) => { server.listen(0, '127.0.0.1', done); });
  try {
    const local = script.replace(CENTRAL, `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
    // a process group of its own: stopping bash alone would leave its curl waiting
    const child = spawn('bash', ['-c', local], { detached: true, env: { PATH: process.env.PATH, HOME: tempDir('izzy-ds-refused-') } });
    let output = '';
    child.stdout.on('data', (d) => { output += String(d); });
    child.stderr.on('data', (d) => { output += String(d); });
    const stop = setTimeout(() => process.kill(-child.pid!, 'SIGKILL'), GIVE_UP_MS);
    const status = await new Promise((done) => { child.on('close', done); });
    clearTimeout(stop);
    expect({ status, requests }, output).toEqual({ status: 1, requests: 1 });
    expect(output).toMatch(/^::error::.*Maven Central/m);
  } finally {
    server.closeAllConnections();
    await new Promise((done) => { server.close(done); });
  }
}, limit(GIVE_UP_MS));
