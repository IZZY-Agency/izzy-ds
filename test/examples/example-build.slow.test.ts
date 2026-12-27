// The helper that builds the IZZY example for the tests (test/support/example-site.ts): builds at the same time, and a
// build whose process is killed, never stop another one (PR #271 review, ruling 19).
// Slow-tier file: it needs the example installed (`npm ci --prefix examples/izzy/web`).
import { spawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { exampleFolder, buildExample, exampleBuild } from '../support/example-site.js';

vi.setConfig({ testTimeout: 180_000 });

const pages = (site: string) => readdirSync(site, { recursive: true }).filter((f) => String(f).endsWith('index.html')).length;

it('two builds at once, beside one killed on the way, each write the whole site', async () => {
  const [killed, a, b] = [exampleFolder('izzy-ds-killed-'), exampleFolder('izzy-ds-build-'), exampleFolder('izzy-ds-build-')];
  const { file, args, options } = exampleBuild(killed);
  const child = spawn(file, args, { ...options, stdio: 'ignore' });
  const gone = new Promise((resolve) => child.once('exit', (_, signal) => resolve(signal)));
  // killed while it prerenders, in a work folder of its own (the shared one is what made two builds collide)
  await vi.waitFor(() => expect(existsSync(path.join(killed, '.prerender'))).toBe(true), { timeout: 10_000, interval: 5 });
  child.kill('SIGKILL');
  expect(await gone).toBe('SIGKILL');
  await Promise.all([buildExample(a), buildExample(b)]);
  expect(pages(a)).toBeGreaterThan(15);
  expect(pages(b)).toBe(pages(a));
});
