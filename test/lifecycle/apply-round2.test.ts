import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { mkdir, rename, rm, symlink } from 'node:fs/promises';
import { hostname } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ApplyError, applyPlan, rollbackPending, tempNameFor } from '../../src/lifecycle/plan/apply.js';
import { JOURNAL_PATH, loadJournal } from '../../src/lifecycle/plan/journal.js';
import { MANIFEST_PATH } from '../../src/lifecycle/plan/manifest.js';
import { stagingDir } from '../../src/lifecycle/plan/paths.js';
import { writePlan } from '../../src/lifecycle/plan/plan-file.js';
import { PLAN_DIFF_PATH, PLAN_PATH, PlanError, type ApplyStep } from '../../src/lifecycle/plan/types.js';
import { applyLockPath, pendingRecordPath } from '../../src/lifecycle/user-dir.js';
import { writeRepoFile } from '../support/repo.js';
import { applyOpts, draft, dropFixture, fakeRunner, makeFixture, planned, selfReadsAsDead, stopAt, type Fixture } from './helpers/apply-fixture.js';
import { countLockWaits } from './helpers/lock-waits.js';
import { readTree } from './helpers/tree.js';
import { cliAt } from './helpers/printed.js';
import { limit } from '../helpers/limits.js';

// Task 3, round 2 (task-3-round2.md). Every repo, link, package, plan and lock below is a test input.
let f: Fixture;
beforeEach(async () => {
  f = await makeFixture();
});
afterEach(async () => {
  await dropFixture(f);
});
const run: ApplyStep = { kind: 'run', command: ['npm', 'install'], description: 'install' };
const git = (root: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=izzy-ds test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: root, stdio: 'ignore' });

describe.skipIf(process.platform === 'win32')('I-1: a rollback never writes or deletes through a link a run step swapped in', () => {
  it('leaves the team workflow alone when .izzy-ds/android becomes a link to .github/workflows', async () => {
    await writeRepoFile(f.root, '.github/workflows/ci.yml', 'name: team ci\n');
    const plan = await planned(f, draft('init', [{ kind: 'create', path: '.izzy-ds/android/ci.yml', contents: 'kit\n', owner: 'kit' }, run], { packageManager: 'npm' }));
    const swap = fakeRunner(async () => {
      await rename(path.join(f.root, '.izzy-ds/android'), path.join(f.root, '.izzy-ds/android-aside'));
      await symlink('../.github/workflows', path.join(f.root, '.izzy-ds/android'));
      return 1;
    });
    const err = await applyPlan(f.root, applyOpts(f, plan, { runner: swap.runner })).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApplyError);
    expect(readFileSync(path.join(f.root, '.github/workflows/ci.yml'), 'utf8')).toBe('name: team ci\n');
    expect((err as Error).message).toContain(".izzy-ds/android/ci.yml");
    expect((err as Error).message).toContain('the symlink .izzy-ds/android');
    expect((await loadJournal(f.root)).pending).not.toBeNull(); // kept, so --rollback finishes once the link is fixed
  });

  it('leaves src/guide.md alone when docs becomes a link to src, and finishes on --rollback once fixed', async () => {
    await writeRepoFile(f.root, 'docs/guide.md', 'docs guide\n');
    await writeRepoFile(f.root, 'src/guide.md', 'src guide\n');
    const plan = await planned(
      f,
      draft('init', [{ kind: 'integrate', path: 'docs/guide.md', before: 'docs guide\n', after: 'docs guide, edited\n', description: 'edit' }, run], { packageManager: 'npm' }),
    );
    const swap = fakeRunner(async () => {
      await rename(path.join(f.root, 'docs'), path.join(f.root, 'docs-aside'));
      await symlink('src', path.join(f.root, 'docs'));
      return 1;
    });
    const err = await applyPlan(f.root, applyOpts(f, plan, { runner: swap.runner })).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApplyError);
    expect((err as ApplyError).restored).toEqual([]);
    expect(readFileSync(path.join(f.root, 'src/guide.md'), 'utf8')).toBe('src guide\n');
    expect((err as Error).message).toContain('docs/guide.md');
    expect((err as Error).message).toContain('the symlink docs');
    await rm(path.join(f.root, 'docs'));
    await rename(path.join(f.root, 'docs-aside'), path.join(f.root, 'docs'));
    expect(await rollbackPending(f.root, f.env)).toEqual(['docs/guide.md']);
    expect(readFileSync(path.join(f.root, 'docs/guide.md'), 'utf8')).toBe('docs guide\n');
  });
});

describe('I-2, M-4: no run step while git tracks anything under a node_modules folder, anywhere in the repo', () => {
  beforeEach(() => {
    git(f.root, 'init', '-q');
  });

  it('refuses with packageDir web over a committed root node_modules/.bin/husky, naming it', async () => {
    await writeRepoFile(f.root, 'node_modules/.bin/husky', "#!/usr/bin/env node\nrequire('node:fs').writeFileSync('husky-ran', 'x');\n");
    git(f.root, 'add', '-f', 'node_modules');
    const plan = await planned(f, draft('init', [{ kind: 'run', command: ['npm', '--prefix', 'web', 'install'], description: 'install' }], { packageManager: 'npm', packageDir: 'web' }));
    const before = await readTree(f.root);
    const r = fakeRunner();
    const err = await applyPlan(f.root, applyOpts(f, plan, { runner: r.runner })).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PlanError);
    expect(err).toMatchObject({
      code: 'run',
      message: "node_modules/.bin/husky is committed under node_modules, and every run step executes code reached through node_modules (npm and npx put its .bin on PATH, Node's require walks up to it); izzy-ds won't run npm --prefix web install; run the step yourself, or untrack it with git rm -r --cached ':(top)node_modules/.bin', then delete node_modules/.bin and reinstall your dependencies",
    });
    expect(r.calls).toEqual([]);
    expect(existsSync(path.join(f.root, 'husky-ran'))).toBe(false);
    expect(await readTree(f.root)).toEqual(before);
  });

  it('refuses over a committed packages/x/node_modules/y in a workspace', async () => {
    await writeRepoFile(f.root, 'packages/x/node_modules/y/index.js', 'module.exports = 1;\n');
    git(f.root, 'add', '-f', 'packages');
    const plan = await planned(f, draft('init', [run], { packageManager: 'npm' }));
    await expect(applyPlan(f.root, applyOpts(f, plan))).rejects.toMatchObject({
      code: 'run',
      message: "packages/x/node_modules/y/index.js is committed under node_modules, and every run step executes code reached through node_modules (npm and npx put its .bin on PATH, Node's require walks up to it); izzy-ds won't run npm install; run the step yourself, or untrack it with git rm -r --cached ':(top)packages/x/node_modules/y', then delete packages/x/node_modules/y and reinstall your dependencies",
    });
  });
});

describe('M-1: no debris after a rollback, a resume or an apply already done', () => {
  it('a rolled-back init leaves no journal and no staging folder it made', async () => {
    const plan = await planned(f, draft('init', [{ kind: 'create', path: 'docs/a.md', contents: 'a\n', owner: 'project' }, run], { packageManager: 'npm' }));
    const before = await readTree(f.root);
    await applyPlan(f.root, applyOpts(f, plan, { runner: fakeRunner(() => 1).runner })).catch(() => undefined);
    expect(await readTree(f.root)).toEqual(before);
    expect(existsSync(path.join(f.root, '.izzy-ds/journal.json'))).toBe(false);
    expect(existsSync(path.join(f.root, '.izzy-ds/staging'))).toBe(false);
  });

  // Round 14, row 4 changes these two: a run removes a staging folder, or the temp files of a digest, only when its own
  // record claims it. A run killed in its clean-up leaves its record until the staging folder is gone, so the next apply
  // still finishes that clean-up; a staging folder no record claims is left and named once, and so are its temp files.
  it('already-applied runs the success clean-up for that digest, while its record claims it', async () => {
    const plan = await planned(f, draft('init', [{ kind: 'create', path: 'docs/a.md', contents: 'a\n', owner: 'project' }]));
    const undo = selfReadsAsDead(); // the killed run's pid is gone
    try {
      // killed right before its clean-up removes the staging folder: the plan, its copies and its record are left
      const scope = [f.root, realpathSync.native(f.root), f.home, realpathSync.native(f.home)];
      const staging = (op: string, args: readonly string[]) => op === 'rm' && (args[0] ?? '').endsWith(stagingDir(plan.digest).split('/').pop()!);
      expect((await stopAt(scope, { n: 1, after: false }, () => applyPlan(f.root, applyOpts(f, plan)), staging)).stopped).toBe(true);
      expect(existsSync(path.join(f.root, stagingDir(plan.digest)))).toBe(true);
      const said: string[] = [];
      expect((await applyPlan(f.root, applyOpts(f, plan, { note: (s) => said.push(s) }))).status).toBe('already-applied');
      expect(existsSync(path.join(f.root, PLAN_PATH))).toBe(false);
      expect(existsSync(path.join(f.root, PLAN_DIFF_PATH))).toBe(false);
      expect(existsSync(path.join(f.root, '.izzy-ds/staging'))).toBe(false);
      expect(said).toEqual([]);
    } finally {
      undo();
    }
  });

  it('a rollback with nothing pending, and a new transaction, leave a staging folder no record claims, and its temp files, naming it once', async () => {
    const gone = 'sha256:' + 'f'.repeat(64); // test input: a transaction long gone
    const other = stagingDir(gone);
    // its temp files, by the exact names the apply derives (round 8, row 6: never a pattern)
    const temps = [JOURNAL_PATH, MANIFEST_PATH].map((p) => `.izzy-ds/${tempNameFor(gone, 'file', p)}`);
    await writeRepoFile(f.root, `${other}/docs/a.md`, 'old copy\n');
    for (const t of temps) await writeRepoFile(f.root, t, '{}\n');
    // round 16 changes this note: never an invitation to delete a folder that holds copies; --adopt is its way out
    const named = `${other} holds copies from an apply that no record of this user's claims; if no izzy-ds run (here, in a container or on another machine) has it pending, run ${cliAt(f.root)} apply --rollback --adopt`;
    const said: string[] = [];
    expect(await rollbackPending(f.root, f.env, { note: (s) => said.push(s) })).toEqual([]);
    expect(said).toEqual([named]);
    expect(readFileSync(path.join(f.root, other, 'docs/a.md'), 'utf8')).toBe('old copy\n');
    for (const t of temps) expect(existsSync(path.join(f.root, t))).toBe(true);
    const plan = await planned(f, draft('init', [{ kind: 'create', path: 'docs/b.md', contents: 'b\n', owner: 'project' }]));
    said.length = 0;
    expect((await applyPlan(f.root, applyOpts(f, plan, { note: (s) => said.push(s) }))).status).toBe('applied');
    expect(said).toEqual([named]); // once, though the run swept twice
    expect(readdirSync(path.join(f.root, '.izzy-ds/staging'))).toEqual([other.split('/').pop()]);
    expect(readdirSync(path.join(f.root, '.izzy-ds')).filter((n) => n.startsWith('.izzy-tmp-')).sort()).toEqual(temps.map((t) => t.split('/').pop()).sort());
  });
});

describe.skipIf(process.platform === 'win32')('M-2: the lock code never follows a symlinked lock entry', () => {
  it('refuses a planted symlink at the lock path, and changes nothing it leads to', async () => {
    const plan = await planned(f, draft('init', [{ kind: 'create', path: 'docs/a.md', contents: 'a\n', owner: 'project' }]));
    const outside = path.join(f.home, 'outside');
    await mkdir(outside);
    await writeRepoFile(outside, 'owner.json', JSON.stringify({ pid: spawnSync(process.execPath, ['-e', '']).pid, startedAt: '2026-10-30T09:00:00.000Z', host: hostname() }) + '\n');
    await writeRepoFile(outside, 'team.txt', 'keep\n');
    const lock = applyLockPath(realpathSync.native(f.root), f.env);
    await mkdir(path.dirname(lock), { recursive: true });
    await symlink(outside, lock);
    await expect(applyPlan(f.root, applyOpts(f, plan))).rejects.toMatchObject({ name: 'PlanError', code: 'user-dir', message: `${lock} is a symbolic link; delete it and re-run` });
    expect(readdirSync(outside).sort()).toEqual(['owner.json', 'team.txt']);
    expect(existsSync(path.join(f.root, 'docs/a.md'))).toBe(false);
  });

  it('unlinks a planted symlink at a lock temp name itself, never what it leads to', async () => {
    const plan = await planned(f, draft('init', [{ kind: 'create', path: 'docs/a.md', contents: 'a\n', owner: 'project' }]));
    const outside = path.join(f.home, 'outside');
    await mkdir(outside);
    await writeRepoFile(outside, 'owner.json', JSON.stringify({ pid: spawnSync(process.execPath, ['-e', '']).pid, startedAt: '2026-10-30T09:00:00.000Z', host: hostname() }) + '\n');
    const lock = applyLockPath(realpathSync.native(f.root), f.env);
    await mkdir(path.dirname(lock), { recursive: true });
    await symlink(outside, `${lock}.tmp-0123456789abcdef`);
    expect((await applyPlan(f.root, applyOpts(f, plan))).status).toBe('applied');
    expect(existsSync(`${lock}.tmp-0123456789abcdef`)).toBe(false);
    expect(readdirSync(outside)).toEqual(['owner.json']);
  });
});

describe('M-3: a lock that looks held names the way out', () => {
  it('says to delete the lock when no apply is running', async () => {
    const plan = await planned(f, draft('init', [{ kind: 'create', path: 'docs/a.md', contents: 'a\n', owner: 'project' }]));
    const lock = applyLockPath(realpathSync.native(f.root), f.env);
    await mkdir(lock, { recursive: true });
    // test input: a reused pid, alive but not izzy-ds
    await writeRepoFile(lock, 'owner.json', JSON.stringify({ pid: process.ppid, startedAt: '2026-10-29T09:00:00.000Z', host: hostname() }) + '\n');
    const err = await applyPlan(f.root, applyOpts(f, plan)).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: 'locked' });
    expect((err as Error).message).toContain(`if no izzy-ds apply is running, delete ${lock} and re-run`);
  });
});

describe('M-5: one lock primitive for the apply lock and both record locks', () => {
  it('a run killed inside the pending-record write does not hold up the next apply', async () => {
    const plan = await planned(f, draft('init', [{ kind: 'create', path: 'docs/a.md', contents: 'a\n', owner: 'project' }]));
    const undo = selfReadsAsDead(); // the killed run's pid is gone
    try {
      const scope = [f.home, realpathSync.native(f.home)];
      const { stopped } = await stopAt(scope, { n: 1, after: false }, () => applyPlan(f.root, applyOpts(f, plan)), (op, args) => op === 'rename' && path.basename(args[1] ?? '') === path.basename(pendingRecordPath(f.env)));
      expect(stopped).toBe(true);
      expect(existsSync(`${pendingRecordPath(f.env)}.lock`)).toBe(true); // what the killed run left for the next to meet
      // Held up means waiting for a live holder of the record lock. The waits themselves are counted, never the time: on a
      // slow runner the apply's own work takes longer than the lock's whole wait of 10 s (issue #216).
      const waits = countLockWaits();
      try {
        const outcome = await applyPlan(f.root, applyOpts(f, plan)).catch((e: unknown) => e);
        expect(waits.count, 'waits for a live holder of a lock').toBe(0);
        expect(outcome).toMatchObject({ status: 'applied' });
      } finally {
        waits.undo();
      }
    } finally {
      undo();
    }
  }, limit(30_000));
});
