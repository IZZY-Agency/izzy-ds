// Codex re-check, group b, the run step: R2-3/R3-1 (a refusal before the command starts records nothing as its result),
// R2-5/R3-3 (the package dir revalidated by detection's rules right before the install), R3-5 (a competing lockfile that
// appeared after planning), R3-2 (npm keeps its explicit --prefix in a workspace member) and R1-11 (the executable lookup
// anchored at the work tree's top; the program's real path is what runs). Every repo, plan, program and file below is a
// test input.
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyPlan, applyStepAt, beginTransaction } from '../../src/lifecycle/plan/apply.js';
import { loadJournal } from '../../src/lifecycle/plan/journal.js';
import { kitVersion } from '../../src/lifecycle/package.js';
import { assertNoCommittedNodeModules, createRunner, type CommandRunner } from '../../src/lifecycle/plan/run.js';
import type { ApplyStep } from '../../src/lifecycle/plan/types.js';
import { tempDir } from '../helpers/temp.js';
import { writeRepoFile } from '../support/repo.js';
import { FIXTURE_LOCKFILE, applyOpts, draft, dropFixture, makeFixture, planned, selfReadsAsDead, type Fixture } from './helpers/apply-fixture.js';
import { cliAt } from './helpers/printed.js';
import { limit } from '../helpers/limits.js';
import { saveJournal } from './helpers/journal.js';

let f: Fixture;
let undo: () => void;
beforeEach(async () => {
  f = await makeFixture({ 'package.json': '{ "name": "app", "version": "1.0.0" }\n' });
  f.root = realpathSync.native(f.root);
  undo = selfReadsAsDead();
}, limit(60_000));
afterEach(async () => {
  undo();
  vi.unstubAllEnvs();
  await dropFixture(f);
}, limit(60_000));
const posix = process.platform !== 'win32';
const read = (rel: string) => readFileSync(path.join(f.root, ...rel.split('/')), 'utf8');
const editA: ApplyStep = { kind: 'integrate', path: 'docs/a.md', before: 'a\n', after: 'a2\n', description: 'edit a' };
const editB: ApplyStep = { kind: 'integrate', path: 'docs/b.md', before: 'b\n', after: 'b2\n', description: 'edit b' };
type Call = { argv: string[]; opts: { cwd: string; repo?: string } };
function recording(): { calls: Call[]; runner: CommandRunner } {
  const calls: Call[] = [];
  return { calls, runner: async (argv, opts) => (calls.push({ argv, opts }), { code: 0, stderr: '' }) };
}
const failure = (p: Promise<unknown>) => p.then(() => null, (e: Error) => e.message);

describe.skipIf(!posix)('R2-3, R3-1: a run step refused before its command starts', { timeout: limit(60_000) }, () => {
  it("keeps the team's save of a later step's file; nothing is recorded as the command's", async () => {
    await writeRepoFile(f.root, 'docs/a.md', 'a\n');
    await writeRepoFile(f.root, 'docs/b.md', 'b\n');
    const install: ApplyStep = { kind: 'run', command: ['npm', 'install'], description: 'install' };
    const plan = await planned(f, draft('init', [editA, install, editB], { packageManager: 'npm' }));
    // right after step 1's write lands, the team saves docs/b.md (step 3's file) and the lockfile goes, so the install is
    // refused before it starts
    const fsp = (await import('node:fs')).promises as unknown as { rename: (a: string, b: string) => Promise<void> };
    const real = fsp.rename;
    let saved = false;
    fsp.rename = async (a: string, b: string) => {
      await real(a, b);
      if (!saved && b === path.join(f.root, 'docs', 'a.md')) {
        saved = true;
        writeFileSync(path.join(f.root, 'docs', 'b.md'), 'the team\n');
        rmSync(path.join(f.root, 'package-lock.json'));
      }
    };
    syncBuiltinESMExports();
    const run = recording();
    let said: string | null;
    try {
      said = await failure(applyPlan(f.root, applyOpts(f, plan, { runner: run.runner })));
    } finally {
      fsp.rename = real;
      syncBuiltinESMExports();
    }
    expect(saved).toBe(true);
    expect(said).toBe(
      "step 2 failed: package-lock.json isn't a plain file any more; plan the command again; the rollback is not finished: it restored docs/a.md but " +
        "couldn't restore docs/b.md: it changed while izzy-ds was applying the plan, and izzy-ds never wrote it, so the change is not the apply's: " +
        // the lockfile is the plan's (in `base`, re-check 3 S1-1): removed by the team, never written by the apply, it is
        // kept and listed as the team's change too
        "izzy-ds left it as it is; package-lock.json: it changed while izzy-ds was applying the plan, and izzy-ds never wrote it, so the change is not the apply's: " +
        `izzy-ds left it as it is; run ${cliAt(f.root)} apply --rollback`,
    );
    expect(run.calls).toEqual([]);
    expect(read('docs/b.md')).toBe('the team\n');
    expect(read('docs/a.md')).toBe('a\n');
  });
});

describe.skipIf(!posix)('R2-5, R3-3, R3-5: the install target checked again by detection rules', { timeout: limit(60_000) }, () => {
  const install: ApplyStep = { kind: 'run', command: ['npm', '--prefix', 'web', 'install'], description: 'install' };
  beforeEach(async () => {
    for (const dir of ['web', 'admin']) {
      await writeRepoFile(f.root, `${dir}/package.json`, `{ "name": "${dir}", "version": "1.0.0" }\n`);
      await writeRepoFile(f.root, `${dir}/package-lock.json`, FIXTURE_LOCKFILE);
    }
  });
  // `whole`: the refusal in full, when it comes before the begin (re-check 3 S1-1: the plan's lockfile is in `base`, so a
  // swap that makes it unreadable as planned is refused as a stale plan, before anything is written)
  const refused = async (change: () => void, why: string, whole?: string) => {
    const plan = await planned(f, draft('init', [install], { packageManager: 'npm', packageDir: 'web' }));
    change();
    const run = recording();
    expect(await failure(applyPlan(f.root, applyOpts(f, plan, { runner: run.runner })))).toBe(whole ?? `step 1 failed: ${why}; plan the command again; the plan was rolled back (nothing needed restoring)`);
    expect(run.calls).toEqual([]);
  };
  it('web replaced by a link to a sibling package inside the checkout, whose lockfile is a plain file', async () => {
    await refused(() => {
      renameSync(path.join(f.root, 'web'), path.join(f.root, 'web-old'));
      symlinkSync('admin', path.join(f.root, 'web'));
    }, 'packageDir web is a symlink to admin now');
  });
  it('web replaced by a link to a package outside the checkout, with its own plain lockfile', async () => {
    const outside = realpathSync.native(tempDir('izzy-ds-outside-'));
    writeFileSync(path.join(outside, 'package.json'), '{ "name": "outside" }\n');
    writeFileSync(path.join(outside, 'package-lock.json'), FIXTURE_LOCKFILE);
    try {
      await refused(() => {
        renameSync(path.join(f.root, 'web'), path.join(f.root, 'web-old'));
        symlinkSync(outside, path.join(f.root, 'web'));
      }, '', `the plan is stale: web/package-lock.json can't be read as the file it was planned against ("web/package-lock.json" resolves outside the root); re-run the command that made it`);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });
  it('a folder above web replaced by a link (web/ reached through another spelling)', async () => {
    const nested: ApplyStep = { kind: 'run', command: ['npm', '--prefix', 'apps/web', 'install'], description: 'install' };
    for (const dir of ['apps/web', 'other/web']) {
      await writeRepoFile(f.root, `${dir}/package.json`, '{ "name": "web" }\n');
      await writeRepoFile(f.root, `${dir}/package-lock.json`, FIXTURE_LOCKFILE);
    }
    const plan = await planned(f, draft('init', [nested], { packageManager: 'npm', packageDir: 'apps/web' }));
    rmSync(path.join(f.root, 'apps'), { recursive: true });
    symlinkSync('other', path.join(f.root, 'apps'));
    const run = recording();
    expect(await failure(applyPlan(f.root, applyOpts(f, plan, { runner: run.runner })))).toMatch(/^step 1 failed: packageDir apps\/web is a symlink to other\/web now; plan the command again/);
    expect(run.calls).toEqual([]);
  });
  it('a yarn.lock that appeared beside the planned package-lock.json: refused, the runner never called (R3-5)', async () => {
    await refused(
      () => writeFileSync(path.join(f.root, 'web', 'yarn.lock'), '# test input\n'),
      'web/package-lock.json was planned, but now several lockfiles found (package-lock.json, yarn.lock); keep the one your team uses',
    );
  });
  it('the same checks on a resumed apply', async () => {
    await writeRepoFile(f.root, 'docs/a.md', 'a\n');
    const plan = await planned(f, draft('init', [editA, install], { packageManager: 'npm', packageDir: 'web' }));
    await beginTransaction(f.root, plan, f.env);
    await applyStepAt(f.root, plan, 0, applyOpts(f, plan));
    const journal = await loadJournal(f.root);
    await saveJournal(f.root, { ...journal, pending: { ...journal.pending!, done: [0] } });
    renameSync(path.join(f.root, 'web'), path.join(f.root, 'web-old'));
    symlinkSync('admin', path.join(f.root, 'web'));
    const run = recording();
    expect(await failure(applyPlan(f.root, applyOpts(f, plan, { runner: run.runner })))).toMatch(/^step 2 failed: packageDir web is a symlink to admin now; plan the command again/);
    expect(run.calls).toEqual([]);
  });
  it('npm keeps its --prefix and starts at the root; the lookup anchored at the work tree top (R3-2, R1-11)', async () => {
    const plan = await planned(f, draft('init', [install], { packageManager: 'npm', packageDir: 'web' }));
    const run = recording();
    expect((await applyPlan(f.root, applyOpts(f, plan, { runner: run.runner }))).status).toBe('applied');
    expect(run.calls).toEqual([{ argv: ['npm', '--prefix', 'web', 'install'], opts: { cwd: f.root, repo: f.root } }]);
  });
});

describe.skipIf(!posix)('R3-2: npm in a workspace member, with the real runner', { timeout: 120_000 }, () => {
  it("installs the planned package alone: the workspace root's lockfile stays byte for byte", async () => {
    const rootLock = '{\n  "name": "app",\n  "lockfileVersion": 3,\n  "requires": true,\n  "packages": {}\n}\n';
    await writeRepoFile(f.root, 'package.json', '{ "name": "app", "version": "1.0.0", "private": true, "workspaces": ["web"] }\n');
    await writeRepoFile(f.root, 'package-lock.json', rootLock);
    await writeRepoFile(f.root, 'web/package.json', '{ "name": "web", "version": "1.0.0", "private": true }\n');
    await writeRepoFile(f.root, 'web/package-lock.json', '{\n  "name": "web",\n  "lockfileVersion": 3,\n  "requires": true,\n  "packages": {}\n}\n');
    const install: ApplyStep = { kind: 'run', command: ['npm', '--prefix', 'web', 'install'], description: 'install' };
    const plan = await planned(f, draft('init', [install], { packageManager: 'npm', packageDir: 'web' }));
    for (const [k, v] of Object.entries({ npm_config_audit: 'false', npm_config_fund: 'false', npm_config_update_notifier: 'false', npm_config_offline: 'true' })) vi.stubEnv(k, v);
    const result = await applyPlan(f.root, applyOpts(f, plan, { runner: createRunner() }));
    expect(result.status).toBe('applied');
    expect(read('package-lock.json')).toBe(rootLock);
    // the control: the same npm started in web without the prefix works on the workspace root and rewrites its lockfile
    const control = spawnSync('npm', ['install'], { cwd: path.join(f.root, 'web'), encoding: 'utf8', env: { ...process.env } });
    expect(control.status, control.stderr).toBe(0);
    expect(read('package-lock.json')).not.toBe(rootLock);
  });
});

describe.skipIf(!posix)('R1-11: the executable lookup anchored at the work tree top', () => {
  it('a root below the top: a PATH folder beside it in the same checkout is skipped, a program linked there is too', async () => {
    const top = f.root;
    expect(spawnSync('git', ['init', '-q'], { cwd: top }).status).toBe(0);
    const app = path.join(top, 'apps', 'site');
    mkdirSync(app, { recursive: true });
    const planted = path.join(f.home, 'planted');
    await writeRepoFile(top, 'tools/bin/izzy-r111-tool', `#!/bin/sh\necho planted > '${planted}'\nexit 9\n`);
    chmodSync(path.join(top, 'tools/bin/izzy-r111-tool'), 0o755);
    const outside = realpathSync.native(tempDir('izzy-ds-bin-'));
    const linked = realpathSync.native(tempDir('izzy-ds-bin-'));
    symlinkSync(path.join(top, 'tools/bin/izzy-r111-tool'), path.join(linked, 'izzy-r111-tool')); // a global link back into the checkout
    writeFileSync(path.join(outside, 'izzy-r111-real'), '#!/bin/sh\necho "$0" >&2\nexit 0\n');
    chmodSync(path.join(outside, 'izzy-r111-real'), 0o755);
    symlinkSync(path.join(outside, 'izzy-r111-real'), path.join(outside, 'izzy-r111-tool')); // the real tool, reached through a link
    try {
      const found = await assertNoCommittedNodeModules(app, ['izzy-r111-tool']);
      expect(found).toBe(top);
      vi.stubEnv('PATH', [path.join(top, 'tools', 'bin'), linked, outside, process.env.PATH ?? ''].join(path.delimiter));
      const out = await createRunner()(['izzy-r111-tool'], { cwd: app, repo: found! });
      // the real path is what runs: $0 names it, not the link the PATH entry holds
      expect(out).toEqual({ code: 0, stderr: `${path.join(outside, 'izzy-r111-real')}\n` });
      // Codex re-check 3 S1-5: anchored at the root below the top, the runner finds the work tree around it itself, so the
      // sibling folder counts as inside there too and its tool never runs
      const control = await createRunner()(['izzy-r111-tool'], { cwd: app, repo: app });
      expect(control).toEqual({ code: 0, stderr: `${path.join(outside, 'izzy-r111-real')}\n` });
    } finally {
      for (const d of [outside, linked]) rmSync(d, { recursive: true, force: true });
    }
  });
});
