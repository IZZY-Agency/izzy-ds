// `izzy-ds doctor` with the real check on an installed copy of the IZZY example (Plan 3 Task 22; review 1 D22).
// - Without --rendered, doctor writes nothing: the source stage really runs (its units are named below), and the whole
//   copy (`.git` and ignored files included) and an existing per-user state folder are the same before and after. The
//   installed packages are compared by every entry's size and mtime, not by content (hundreds of megabytes).
// - With --rendered (the coordinator's ruling on read-only): the rendered stage runs as `check` runs it, so the project's
//   build writes its output and the ignored `.izzy-ds/cache/`. On a cache miss (the copy's cache folder removed first), the
//   rendered units really run; the same comparison holds everywhere but those folders (WRITTEN below), and git's view and
//   the per-user folder don't change at all (review 2 Y12).
// Slow tier: needs `npm run build`, `npm ci --prefix examples/izzy/web` (as CI's web job installs it) and Playwright's
// Chromium for the example's Playwright (the test never downloads one; it fails naming the missing browser).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { adapters } from '../../src/adapters/index.js';
import type { CheckReport } from '../../src/check/report.js';
import { runCheck } from '../../src/check/run.js';
import { packageRoot } from '../../src/core/package-root.js';
import { CACHE_DIR } from '../../src/check/cache.js';
import { runDoctor } from '../../src/lifecycle/doctor.js';
import { userStateDir } from '../../src/lifecycle/user-dir.js';
import { acquirePortLock, PORT_WAIT_MS } from '../adapters/web/helpers.js';
import { tempDir } from '../helpers/temp.js';

vi.setConfig({ testTimeout: 900_000, hookTimeout: PORT_WAIT_MS });

const example = path.join(packageRoot(), 'examples/izzy');
const INSTALLED = 'web/node_modules';
// the example's own build output and caches (Astro's default folders, its cache among the installed packages included;
// the kit names none of them), left out of the copy so the run starts from none of them
const BUILD_OUTPUT = ['web/dist', 'web/.astro', `${INSTALLED}/.astro`];
const BUILT = new Set([...BUILD_OUTPUT, CACHE_DIR]);
// all a rendered run may write: izzy-ds's ignored cache and the project's build output
const WRITTEN = [CACHE_DIR, ...BUILD_OUTPUT];
let release: (() => void) | undefined;
let copy: string;
let userHome: string;
let env: NodeJS.ProcessEnv;
const git = (...args: string[]) => execFileSync('git', args, { cwd: copy, encoding: 'utf8' });

// every entry under `dir`: a link as its target, a folder as an entry, a file by its sha256, or, inside the installed
// packages, by its size and mtime. `allowed` folders are left out, with everything in them.
function digestTree(dir: string, allowed: readonly string[] = []): Record<string, string> | null {
  if (!fs.existsSync(dir)) return null;
  const out: Record<string, string> = {};
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      const rel = path.relative(dir, p).split(path.sep).join('/');
      if (allowed.includes(rel)) continue;
      if (e.isSymbolicLink()) out[rel] = `link:${fs.readlinkSync(p)}`;
      else if (e.isDirectory()) {
        out[`${rel}/`] = 'dir';
        walk(p);
      } else if (rel.startsWith(`${INSTALLED}/`)) {
        const st = fs.statSync(p);
        out[rel] = `${st.size}:${st.mtimeMs}`;
      } else out[rel] = createHash('sha256').update(fs.readFileSync(p)).digest('hex');
    }
  };
  walk(dir);
  return out;
}
// what differs between two snapshots, by path (a whole-tree toEqual would print thousands of entries)
function changed(before: Record<string, string> | null, after: Record<string, string> | null): string[] {
  const paths = new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})]);
  return [...paths].filter((p) => before?.[p] !== after?.[p]).sort();
}
// what git can see in the copy: its status (untracked files one by one) and each tracked file's sha256
function visible(): { status: string; tracked: Record<string, string> } {
  const tracked: Record<string, string> = {};
  for (const rel of git('ls-files', '-z').split('\0').filter(Boolean)) {
    const abs = path.join(copy, rel);
    tracked[rel] = fs.existsSync(abs) ? createHash('sha256').update(fs.readFileSync(abs)).digest('hex') : '(missing)';
  }
  return { status: git('status', '--porcelain', '--untracked-files=all'), tracked };
}
async function doctorWithReport(rendered: boolean): Promise<{ report: CheckReport }> {
  let report: CheckReport | undefined;
  const real: typeof runCheck = async (o, e) => (report = await runCheck(o, e));
  await runDoctor(copy, { rendered, offline: true }, { runCheck: real, adapters, env });
  return { report: report! };
}

beforeAll(async () => {
  expect(fs.existsSync(path.join(example, 'web/node_modules/astro')), 'install the example first: npm ci --prefix examples/izzy/web').toBe(true);
  release = await acquirePortLock(4329, PORT_WAIT_MS); // the example's Astro preview port: one run at a time
  // a copy of the installed example as its own repository (a test input): what the kit's repo ignores there, it ignores
  copy = fs.realpathSync.native(tempDir('izzy-ds-doctor-installed-'));
  fs.cpSync(example, copy, { recursive: true, verbatimSymlinks: true, filter: (p) => !BUILT.has(path.relative(example, p).split(path.sep).join('/')) });
  // the example installs the kit as `file:../../..`, a relative link that leads nowhere from the copy: the same kit, absolute
  const kitLink = path.join(copy, INSTALLED, 'izzy-ds');
  fs.rmSync(kitLink);
  fs.symlinkSync(packageRoot(), kitLink, 'dir');
  fs.writeFileSync(path.join(copy, '.gitignore'), 'node_modules\n**/.izzy-ds/cache/\n**/.astro/\nweb/dist/\n');
  git('init', '-q', '-b', 'main');
  git('add', '-A');
  git('-c', 'user.name=test', '-c', 'user.email=test@example.invalid', 'commit', '-q', '-m', 'the installed example (test input)');
  userHome = tempDir('izzy-ds-doctor-user-');
  env = { ...process.env, XDG_CONFIG_HOME: path.join(userHome, 'config') };
  // a per-user state folder that is already there, holding a file (test inputs): neither run may touch it
  fs.mkdirSync(userStateDir(env), { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(userStateDir(env), 'kept.json'), '{ "test input": true }\n', { mode: 0o600 });
});
afterAll(() => {
  release?.();
  for (const d of [copy, userHome]) if (d !== undefined) fs.rmSync(d, { recursive: true, force: true });
});

describe('doctor with the real check on the installed example', () => {
  it('without --rendered: the source stage runs, and nothing in the copy or the per-user folder changes', async () => {
    const tree = digestTree(copy);
    const user = digestTree(env.XDG_CONFIG_HOME!);
    const { report } = await doctorWithReport(false);
    const ran = report.results.filter((r) => r.stage === 'source' && r.scope === 'web' && (r.outcome === 'pass' || r.outcome === 'fail')).map((r) => r.unit);
    const groups = [...new Set(ran.map((u) => u.split(':').slice(0, 3).join(':')))].sort();
    expect(groups).toEqual(['web:source:copy', 'web:source:impeccable', 'web:source:pseudo-locale', 'web:source:stylelint', 'web:source:templates']);
    expect(changed(tree, digestTree(copy))).toEqual([]);
    expect(changed(user, digestTree(env.XDG_CONFIG_HOME!))).toEqual([]);
  });

  it('with --rendered on a cache miss: the rendered units run, nothing git can see changes, the per-user folder is untouched', async () => {
    fs.rmSync(path.join(copy, CACHE_DIR), { recursive: true, force: true });
    const before = visible();
    const tree = digestTree(copy, WRITTEN); // after git's own commands, which may refresh .git/index
    const user = digestTree(env.XDG_CONFIG_HOME!);
    const { report } = await doctorWithReport(true);
    expect(report.stages).toContain('rendered');
    expect(report.results.filter((r) => r.stage === 'rendered' && r.outcome === 'pass').length).toBeGreaterThan(0);
    expect(report.results.some((r) => r.unit === 'web:rendered:browser')).toBe(false);
    expect(fs.existsSync(path.join(copy, CACHE_DIR)), 'the run filled the cache it started without').toBe(true);
    expect(changed(tree, digestTree(copy, WRITTEN))).toEqual([]);
    expect(visible()).toEqual(before);
    expect(changed(user, digestTree(env.XDG_CONFIG_HOME!))).toEqual([]);
  });
});
