// `izzy-ds doctor --rendered` on the IZZY example, in place (Plan 3 Task 22, the coordinator's ruling on read-only):
// the rendered stage runs the project's own build and the kit's run as `check` does, which write that build's output and
// the ignored `.izzy-ds/cache/`; doctor itself adds no write. What must hold: nothing git can see changes (status with
// untracked files, and every tracked file's bytes) and the per-user folder is untouched.
// Slow tier: needs `npm run build`, `npm ci --prefix examples/izzy/web` and Playwright's Chromium for the example's
// Playwright (the test never downloads one; it fails naming the missing browser).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { adapters } from '../../src/adapters/index.js';
import type { CheckReport } from '../../src/check/report.js';
import { runCheck } from '../../src/check/run.js';
import { packageRoot } from '../../src/core/package-root.js';
import { runDoctor } from '../../src/lifecycle/doctor.js';
import { acquirePortLock, PORT_WAIT_MS } from '../adapters/web/helpers.js';
import { tempDir } from '../helpers/temp.js';

vi.setConfig({ testTimeout: 900_000, hookTimeout: PORT_WAIT_MS });

const kit = packageRoot();
const example = path.join(kit, 'examples/izzy');
const gitOut = (...args: string[]) => execFileSync('git', args, { cwd: kit, encoding: 'utf8' });
// what git can see under the example: its status (untracked files listed one by one) and each tracked file's sha256
function visible(): { status: string; tracked: Record<string, string> } {
  const status = gitOut('status', '--porcelain', '--untracked-files=all', '--', 'examples/izzy');
  const tracked: Record<string, string> = {};
  for (const rel of gitOut('ls-files', '-z', '--', 'examples/izzy').split('\0').filter(Boolean)) {
    const abs = path.join(kit, rel);
    tracked[rel] = fs.existsSync(abs) ? createHash('sha256').update(fs.readFileSync(abs)).digest('hex') : '(missing)';
  }
  return { status, tracked };
}
function digestTree(dir: string): Record<string, string> | null {
  if (!fs.existsSync(dir)) return null;
  const out: Record<string, string> = {};
  for (const e of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
    const abs = path.join(e.parentPath, e.name);
    if (e.isFile()) out[path.relative(dir, abs)] = createHash('sha256').update(fs.readFileSync(abs)).digest('hex');
  }
  return out;
}

let release: (() => void) | undefined;
let userHome: string;
beforeAll(async () => {
  expect(fs.existsSync(path.join(example, 'web/node_modules/astro')), 'install the example first: npm ci --prefix examples/izzy/web').toBe(true);
  release = await acquirePortLock(4329, PORT_WAIT_MS); // the example's Astro preview port: one run at a time
  userHome = tempDir('izzy-ds-doctor-rendered-user-');
});
afterAll(() => {
  release?.();
  fs.rmSync(userHome, { recursive: true, force: true });
});

describe('doctor --rendered on the example', () => {
  it('changes nothing git can see, and nothing in the per-user folder', async () => {
    const env = { ...process.env, XDG_CONFIG_HOME: path.join(userHome, 'config') };
    const before = visible();
    const user = digestTree(env.XDG_CONFIG_HOME);
    let report: CheckReport | undefined;
    const real: typeof runCheck = async (o, e) => (report = await runCheck(o, e));
    const items = await runDoctor(example, { rendered: true, offline: true }, { runCheck: real, adapters, env });
    // the real rendered stage ran and rendered: rendered units passed, and none says the browser is missing
    expect(report!.stages).toContain('rendered');
    expect(report!.results.filter((r) => r.stage === 'rendered' && r.outcome === 'pass').length).toBeGreaterThan(0);
    expect(items.filter((i) => i.area === 'outputs' && i.status === 'problem')).toEqual([]);
    expect(items.some((i) => i.message.includes('web:rendered:browser'))).toBe(false);
    expect(visible()).toEqual(before);
    expect(digestTree(env.XDG_CONFIG_HOME)).toEqual(user);
  });
});
