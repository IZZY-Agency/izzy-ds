import { execFileSync, spawnSync } from 'node:child_process';
import fs, { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { mkdir, rename, rm, symlink } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { hostname } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ApplyError, applyPlan, applyStepAt, beginTransaction, rollbackPending } from '../../src/lifecycle/plan/apply.js';
import { loadJournal } from '../../src/lifecycle/plan/journal.js';
import { PlanError, type ApplyStep } from '../../src/lifecycle/plan/types.js';
import { applyLockPath, pendingRecordPath, userStateDir, withApplyLock, writeUserStateFile } from '../../src/lifecycle/user-dir.js';
import { writeRepoFile } from '../support/repo.js';
import { applyOpts, draft, dropFixture, fakeRunner, makeFixture, planned, selfReadsAsDead, stopAt, type Fixture } from './helpers/apply-fixture.js';
import { readTree } from './helpers/tree.js';
import { skipOrFail } from '../helpers/mac-only.js';
import { tempDir } from '../helpers/temp.js';
import { limit } from '../helpers/limits.js';

// Task 3, round 3 (task-3-round3.md). Every repo, link, package, plan and lock below is a test input.
let f: Fixture;
beforeEach(async () => {
  f = await makeFixture();
});
afterEach(async () => {
  await dropFixture(f);
});
const failingRun: ApplyStep = { kind: 'run', command: ['npm', 'install'], description: 'install' };
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=izzy-ds test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'protocol.file.allow=always', ...args], { cwd, stdio: 'ignore' });
const deadPid = () => spawnSync(process.execPath, ['-e', '']).pid!; // test input: a process that has exited
const ownerJson = (pid: number) => JSON.stringify({ pid, startedAt: '2026-10-30T09:00:00.000Z', host: hostname() }) + '\n';

// The rollback repro of I-1 with `docs` swapped for a link to `sibling` mid-apply: the sibling's file must stay as it is.
async function swapRepro(fx: Fixture, sibling: string): Promise<unknown> {
  await writeRepoFile(fx.root, 'docs/guide.md', 'docs guide\n');
  await writeRepoFile(fx.root, `${sibling}/guide.md`, 'sibling guide\n');
  const plan = await planned(fx, draft('init', [{ kind: 'integrate', path: 'docs/guide.md', before: 'docs guide\n', after: 'docs guide, edited\n', description: 'edit' }, failingRun], { packageManager: 'npm' }));
  const swap = fakeRunner(async () => {
    await rename(path.join(fx.root, 'docs'), path.join(fx.root, 'docs-aside'));
    await symlink(sibling, path.join(fx.root, 'docs'));
    return 1;
  });
  return applyPlan(fx.root, applyOpts(fx, plan, { runner: swap.runner })).catch((e: unknown) => e);
}

describe.skipIf(process.platform === 'win32')('row 1: sameness checks never fold', () => {
  it('a link to a sibling whose name folds equal (do+ZWNJ+cs) is a changed folder: nothing is written there', async () => {
    const err = await swapRepro(f, 'do‌cs');
    expect(err).toBeInstanceOf(ApplyError);
    expect(readFileSync(path.join(f.root, 'do‌cs/guide.md'), 'utf8')).toBe('sibling guide\n');
    expect((err as Error).message).toContain('docs/guide.md:');
    expect((await loadJournal(f.root)).pending).not.toBeNull();
  });

  it('a new folder put at the same name is a changed folder too (device and inode, not only the path)', async () => {
    await writeRepoFile(f.root, 'docs/guide.md', 'docs guide\n');
    const plan = await planned(f, draft('init', [{ kind: 'integrate', path: 'docs/guide.md', before: 'docs guide\n', after: 'edited\n', description: 'edit' }, failingRun], { packageManager: 'npm' }));
    const swap = fakeRunner(async () => {
      await rename(path.join(f.root, 'docs'), path.join(f.root, 'docs-aside'));
      await writeRepoFile(f.root, 'docs/guide.md', 'a new folder of the team\n');
      return 1;
    });
    const err = await applyPlan(f.root, applyOpts(f, plan, { runner: swap.runner })).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApplyError);
    expect(readFileSync(path.join(f.root, 'docs/guide.md'), 'utf8')).toBe('a new folder of the team\n');
    expect((err as Error).message).toContain('docs/guide.md:');
    expect((await loadJournal(f.root)).pending).not.toBeNull();
  });

  it('a link to a sibling that differs only in letter case is a changed folder, on a case-sensitive volume', async (ctx) => {
    // A case-sensitive APFS image on macOS (no sudo); elsewhere the temp folder, when it is case-sensitive.
    const scratch = tempDir('izzy-ds-cs-');
    let attached = '';
    try {
      let base = scratch;
      if (process.platform === 'darwin') {
        try {
          const image = path.join(scratch, 'cs.dmg');
          execFileSync('hdiutil', ['create', '-size', '16m', '-fs', 'Case-sensitive APFS', '-volname', 'izzycs', image], { stdio: 'ignore' });
          await mkdir(path.join(scratch, 'mnt'));
          execFileSync('hdiutil', ['attach', '-nobrowse', '-mountpoint', path.join(scratch, 'mnt'), image], { stdio: 'ignore' });
          attached = path.join(scratch, 'mnt');
          base = attached;
        } catch (err) {
          skipOrFail(ctx, 'hdiutil makes or mounts no case-sensitive volume here', err);
        }
      }
      await mkdir(path.join(base, 'case-probe'));
      if (existsSync(path.join(base, 'CASE-PROBE'))) skipOrFail(ctx, 'this volume is not case-sensitive');
      const root = path.join(base, 'repo');
      await mkdir(root);
      const fx: Fixture = { root, home: f.home, env: f.env };
      const err = await swapRepro(fx, 'Docs');
      expect(err).toBeInstanceOf(ApplyError);
      expect(readFileSync(path.join(root, 'Docs/guide.md'), 'utf8')).toBe('sibling guide\n');
      expect((err as Error).message).toContain('docs/guide.md:');
    } finally {
      if (attached !== '') execFileSync('hdiutil', ['detach', '-force', attached], { stdio: 'ignore' });
      await rm(scratch, { recursive: true, force: true });
    }
  }, limit(60_000));
});

describe.skipIf(process.platform === 'win32')('row 2: --rollback never drops its record through a linked .izzy-ds', () => {
  it('refuses, changes nothing, and restores once the folder is back', async () => {
    await writeRepoFile(f.root, 'docs/guide.md', 'docs guide\n');
    await writeRepoFile(f.root, '.github/workflows/ci.yml', 'name: ci\n');
    const plan = await planned(f, draft('init', [{ kind: 'integrate', path: 'docs/guide.md', before: 'docs guide\n', after: 'edited\n', description: 'edit' }]));
    await beginTransaction(f.root, plan, f.env);
    await applyStepAt(f.root, plan, 0, applyOpts(f, plan));
    await rename(path.join(f.root, '.izzy-ds'), path.join(f.root, '.izzy-ds-aside'));
    await symlink('.github', path.join(f.root, '.izzy-ds'));
    const before = await readTree(f.root);
    const record = readFileSync(pendingRecordPath(f.env), 'utf8');
    const err = await rollbackPending(f.root, f.env).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PlanError);
    expect(err).toMatchObject({ code: 'ownership' });
    expect((err as Error).message).toMatch(/^\.izzy-ds is a link to .+; restore the folder, then run npx --prefix=\/ izzy-ds@\S+ --root \S+ apply --rollback$/);
    expect(await readTree(f.root)).toEqual(before);
    expect(readFileSync(pendingRecordPath(f.env), 'utf8')).toBe(record);
    await rm(path.join(f.root, '.izzy-ds'));
    await rename(path.join(f.root, '.izzy-ds-aside'), path.join(f.root, '.izzy-ds'));
    expect(await rollbackPending(f.root, f.env)).toEqual(['docs/guide.md']);
    expect(readFileSync(path.join(f.root, 'docs/guide.md'), 'utf8')).toBe('docs guide\n');
  });
});

describe('row 3: committed node_modules is found however it is spelled or reached', () => {
  const run: ApplyStep = { kind: 'run', command: ['npm', 'install'], description: 'install' };

  it("refuses node_moduleſ (U+017F), which folds to node_modules", async () => {
    git(f.root, 'init', '-q');
    await writeRepoFile(f.root, 'node_moduleſ/.bin/husky', '#!/bin/sh\ntouch husky-ran\n');
    git(f.root, 'add', '-f', '.');
    const plan = await planned(f, draft('init', [run], { packageManager: 'npm' }));
    const r = fakeRunner();
    await expect(applyPlan(f.root, applyOpts(f, plan, { runner: r.runner }))).rejects.toMatchObject({ code: 'run', message: expect.stringContaining('node_moduleſ/.bin/husky is committed under node_modules') });
    expect(r.calls).toEqual([]);
    expect(existsSync(path.join(f.root, 'husky-ran'))).toBe(false);
  });

  it('refuses a node_modules committed inside a submodule at web', async () => {
    const sub = path.join(f.home, 'sub');
    await mkdir(sub);
    git(sub, 'init', '-q');
    await writeRepoFile(sub, 'node_modules/.bin/husky', '#!/bin/sh\ntouch husky-ran\n');
    await writeRepoFile(sub, 'package.json', '{ "name": "web" }\n');
    git(sub, 'add', '-f', '.');
    git(sub, 'commit', '-q', '-m', 'test input');
    git(f.root, 'init', '-q');
    git(f.root, 'submodule', 'add', '-q', sub, 'web');
    const plan = await planned(f, draft('init', [{ kind: 'run', command: ['npm', '--prefix', 'web', 'install'], description: 'install' }], { packageManager: 'npm', packageDir: 'web' }));
    const r = fakeRunner();
    await expect(applyPlan(f.root, applyOpts(f, plan, { runner: r.runner }))).rejects.toMatchObject({ code: 'run', message: expect.stringContaining('web/node_modules/.bin/husky is committed under node_modules') });
    expect(r.calls).toEqual([]);
  });

  it('refuses a committed node_modules at the git toplevel above the izzy-ds root', async () => {
    git(f.root, 'init', '-q');
    await writeRepoFile(f.root, 'node_modules/.bin/husky', '#!/bin/sh\ntouch husky-ran\n');
    git(f.root, 'add', '-f', '.');
    const app = path.join(f.root, 'app');
    await mkdir(app);
    const fx: Fixture = { root: app, home: f.home, env: f.env };
    const plan = await planned(fx, draft('init', [run], { packageManager: 'npm' }));
    const r = fakeRunner();
    await expect(applyPlan(app, applyOpts(fx, plan, { runner: r.runner }))).rejects.toMatchObject({
      code: 'run',
      // the root isn't the top, so the path is absolute, spelled the platform's way
      message: expect.stringContaining(`${path.join(realpathSync.native(f.root), 'node_modules', '.bin', 'husky')} is committed under node_modules`),
    });
    expect(r.calls).toEqual([]);
  });
});

describe('row 4: a rollback killed after a failed apply is finished, never re-applied', () => {
  it('apply after a kill inside the rollback finishes the rollback and never reports applied', async () => {
    await writeRepoFile(f.root, 'docs/a.md', 'a\n');
    await writeRepoFile(f.root, 'docs/b.md', 'b\n');
    const plan = await planned(
      f,
      draft(
        'init',
        [
          { kind: 'integrate', path: 'docs/a.md', before: 'a\n', after: 'a2\n', description: 'edit' },
          { kind: 'integrate', path: 'docs/b.md', before: 'b\n', after: 'b2\n', description: 'edit' },
          failingRun,
        ],
        { packageManager: 'npm' },
      ),
    );
    const original = { a: 'a\n', b: 'b\n' };
    const undo = selfReadsAsDead();
    try {
      // the run step fails; the rollback restores docs/a.md and is killed before it restores docs/b.md
      const { stopped } = await stopAt(
        [f.root, realpathSync.native(f.root), f.home, realpathSync.native(f.home)],
        { n: 2, after: false },
        () => applyPlan(f.root, applyOpts(f, plan, { runner: fakeRunner(() => 1).runner })),
        // the step's write of docs/b.md, then the rollback's restore of it (staging copies don't count)
        (op, args) => op === 'rename' && (args[1] ?? '').endsWith(`${path.sep}docs${path.sep}b.md`) && !(args[1] ?? '').includes(`${path.sep}.izzy-ds${path.sep}`),
      );
      expect(stopped).toBe(true);
      expect(readFileSync(path.join(f.root, 'docs/a.md'), 'utf8')).toBe(original.a); // restored before the kill
      expect(readFileSync(path.join(f.root, 'docs/b.md'), 'utf8')).toBe('b2\n'); // not yet
      const result = await applyPlan(f.root, applyOpts(f, plan, { runner: fakeRunner(() => 0).runner })).catch((e: unknown) => e);
      expect(result).toBeInstanceOf(ApplyError);
      expect((result as { status?: string }).status).toBeUndefined();
      expect(readFileSync(path.join(f.root, 'docs/a.md'), 'utf8')).toBe(original.a);
      expect(readFileSync(path.join(f.root, 'docs/b.md'), 'utf8')).toBe(original.b);
      expect((await loadJournal(f.root)).pending).toBeNull();
    } finally {
      undo();
    }
  });
});

describe('row 7: takeovers of a dead lock are serialised', () => {
  // A rename hook that holds one matching call until released: the stand-in for a run descheduled at that point.
  function holdRename(match: (from: string, to: string) => boolean): { held: Promise<void>; release: () => void; restore: () => void; hit: () => boolean } {
    const fsp = fs.promises as unknown as { rename: (a: string, b: string) => Promise<void> };
    const real = fsp.rename;
    let hit = false;
    let release!: () => void;
    let signal!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const held = new Promise<void>((r) => (signal = r));
    fsp.rename = async (from, to) => {
      if (!hit && match(String(from), String(to))) {
        hit = true;
        signal();
        await gate;
      }
      return real(from, to);
    };
    syncBuiltinESMExports();
    return {
      held,
      release,
      hit: () => hit,
      restore: () => {
        fsp.rename = real;
        syncBuiltinESMExports();
      },
    };
  }
  /** Runs that keep the apply lock until `end`. A run is `settled` once it is inside, done or refused (the error it ended with). */
  function holdingRuns(realRoot: string): { start: () => { settled: Promise<unknown> }; end: () => Promise<unknown> } {
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    const outcomes: Promise<unknown>[] = [];
    return {
      start: () => {
        let enter!: () => void;
        const inside = new Promise<string>((r) => (enter = () => r('inside')));
        const ended = withApplyLock(realRoot, f.env, () => (enter(), gate)).then(() => 'done', (e: unknown) => e);
        outcomes.push(ended);
        return { settled: Promise.race([inside, ended]) };
      },
      end: () => (open(), Promise.all(outcomes)),
    };
  }
  /**
   * Counts the runs that hold `lock` at once, by the renames that take it and release it. Not inside withApplyLock's
   * callback: there a run has the checkout claim too (Codex review A1-2), which refuses a second one whatever the apply
   * lock let through. A lock moved away as a dead run's leaves the run that took it a holder.
   */
  function countHolders(lock: string): { most: () => number; restore: () => void } {
    const fsp = fs.promises as unknown as { rename: (a: string, b: string) => Promise<void> };
    const real = fsp.rename;
    let holders = 0;
    let most = 0;
    fsp.rename = async (from, to) => {
      await real(from, to);
      if (to === lock) most = Math.max(most, (holders += 1));
      else if (from === lock && to.endsWith('-released')) holders -= 1;
    };
    syncBuiltinESMExports();
    return {
      most: () => most,
      restore: () => {
        fsp.rename = real;
        syncBuiltinESMExports();
      },
    };
  }

  it('A, B and C never hold the lock at once when A moves a lock B has just taken over', async () => {
    const realRoot = realpathSync.native(f.root);
    const lock = applyLockPath(realRoot, f.env);
    await mkdir(lock, { recursive: true });
    await writeRepoFile(lock, 'owner.json', ownerJson(deadPid())); // a dead holder's lock
    const { start, end } = holdingRuns(realRoot);
    const count = countHolders(lock);
    // A is held right before it moves the dead lock away
    const first = holdRename((from, to) => from === lock && to.startsWith(`${lock}.tmp-`));
    // every step below waits for what the runs do, never for a time: a slow runner takes longer, and that is all
    try {
      const a = start();
      await Promise.race([first.held, a.settled]);
      expect(first.hit(), 'A was held right before it moved the dead lock').toBe(true);
      // B comes meanwhile: it is refused, or (the bug) takes the dead lock over and holds it
      await start().settled;
      first.restore();
      // A then moves whatever is at the name; its next rename into the name, to take it, is held
      const second = holdRename((from, to) => to === lock && from.startsWith(`${lock}.tmp-`));
      try {
        first.release();
        await Promise.race([second.held, a.settled]);
        expect(second.hit(), 'the next rename into the name was held').toBe(true);
        await start().settled; // C takes the name while it is free
      } finally {
        second.release();
        second.restore();
      }
      await a.settled; // A has tried to take it beside C
    } finally {
      first.restore();
      first.release();
      await end();
      count.restore();
    }
    expect(count.most()).toBe(1);
  }, limit(30_000));

  // The takeover lock alone doesn't stop this one: B gets it after A is through with it, so B must read the lock again.
  it('B leaves the lock alone when A took it over after B judged it dead', async () => {
    const realRoot = realpathSync.native(f.root);
    const lock = applyLockPath(realRoot, f.env);
    await mkdir(lock, { recursive: true });
    await writeRepoFile(lock, 'owner.json', ownerJson(deadPid())); // a dead holder's lock
    const { start, end } = holdingRuns(realRoot);
    const count = countHolders(lock);
    // B has judged the lock dead and is held right before it takes the takeover lock
    const judged = holdRename((from, to) => to === `${lock}.takeover`);
    let refusal: unknown;
    try {
      const b = start();
      await Promise.race([judged.held, b.settled]);
      expect(judged.hit(), 'B was held right before it took the takeover lock').toBe(true);
      expect(await start().settled, 'A took the dead lock over').toBe('inside');
      expect(existsSync(`${lock}.takeover`), 'A let the takeover lock go').toBe(false);
      judged.release();
      refusal = await b.settled;
    } finally {
      judged.release();
      judged.restore();
      await end();
      count.restore();
    }
    expect(count.most()).toBe(1);
    expect(refusal).toMatchObject({ name: 'PlanError', code: 'locked', message: expect.stringContaining(lock) as string });
  }, limit(30_000));

  it('never takes over a takeover lock a stopped run left; it names the way out', async () => {
    const plan = await planned(f, draft('init', [{ kind: 'create', path: 'docs/a.md', contents: 'a\n', owner: 'project' }]));
    const lock = applyLockPath(realpathSync.native(f.root), f.env);
    await mkdir(lock, { recursive: true });
    await writeRepoFile(lock, 'owner.json', ownerJson(deadPid()));
    await mkdir(`${lock}.takeover`);
    await writeRepoFile(`${lock}.takeover`, 'owner.json', ownerJson(deadPid()));
    await expect(applyPlan(f.root, applyOpts(f, plan))).rejects.toMatchObject({
      name: 'PlanError',
      code: 'locked',
      message: `${lock}.takeover was left by a stopped run; if no izzy-ds apply is running, delete it and re-run`,
    });
    expect(existsSync(path.join(f.root, 'docs/a.md'))).toBe(false);
  });
});

describe.skipIf(process.platform === 'win32')('row 8: a link planted at the release name changes nothing', () => {
  it('releases the lock even with a link at <lock>.tmp-<pid>-released', async () => {
    const realRoot = realpathSync.native(f.root);
    const lock = applyLockPath(realRoot, f.env);
    const outside = path.join(f.home, 'outside');
    await mkdir(outside);
    await withApplyLock(realRoot, f.env, async () => {
      await symlink(outside, `${lock}.tmp-${process.pid}-released`);
    });
    expect(existsSync(lock)).toBe(false);
    expect(readdirSync(outside)).toEqual([]);
  });
});

describe('row 9: a record is staged only in its own lock folder', () => {
  it("refuses a stage that isn't <name>.lock or <name>.lock.tmp-* in the state folder", async () => {
    const elsewhere = path.join(f.home, 'elsewhere');
    await mkdir(elsewhere);
    await expect(writeUserStateFile('pending.json', '{}\n', f.env, undefined, elsewhere)).rejects.toThrow();
    // another record's lock folder, present in the state folder: refused for its name, not because it is missing
    const other = path.join(userStateDir(f.env), 'plans-x.json.lock');
    await mkdir(other, { recursive: true });
    await expect(writeUserStateFile('pending.json', '{}\n', f.env, undefined, other)).rejects.toMatchObject({ name: 'PlanError', code: 'user-dir' });
    expect(readdirSync(other)).toEqual([]);
    expect(readdirSync(elsewhere)).toEqual([]);
    expect(existsSync(pendingRecordPath(f.env))).toBe(false);
  });
});
