import { execFileSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { chmod, mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyPlan } from '../../src/lifecycle/plan/apply.js';
import { PlanError, type ApplyStep } from '../../src/lifecycle/plan/types.js';
import { writeRepoFile } from '../support/repo.js';
import { applyOpts, draft, dropFixture, fakeRunner, makeFixture, planned, type Fixture } from './helpers/apply-fixture.js';
import { readTree } from './helpers/tree.js';

// Task 3, round 4, rows 2 and 4 (task-3-round4.md): the run-step refusal (I-2) lists what git tracks through the shared
// tracked-node_modules listing (src/check/git.ts trackedNodeModulesSync), and names its way out (untrackCommand). Every
// repo, submodule, package, script and plan below is a test input.
let f: Fixture;
beforeEach(async () => {
  f = await makeFixture();
});
afterEach(async () => {
  await dropFixture(f);
});

type RunStep = Extract<ApplyStep, { kind: 'run' }>;
const install: RunStep = { kind: 'run', command: ['npm', 'install'], description: 'install' };
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=izzy-ds test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'protocol.file.allow=always', ...args], { cwd, stdio: 'ignore' });
const HUSKY = '#!/bin/sh\ntouch husky-ran\n';

// A repository at `dir` that commits node_modules/.bin/husky.
async function committingRepo(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true });
  git(dir, 'init', '-q');
  await writeRepoFile(dir, 'node_modules/.bin/husky', HUSKY);
  await writeRepoFile(dir, 'package.json', '{ "name": "web" }\n');
  git(dir, 'add', '-f', '.');
  git(dir, 'commit', '-q', '-m', 'test input');
}

// The way out a refusal names, as a user reads it (round 5, row 5: main's two steps): `untrack it with <command>`, run in
// the folder named in `(in <folder>)` right after it, or in the izzy-ds root when it names none; then `delete <folder>`
// (absolute, or relative to that same folder) and reinstall.
interface WayOut {
  cwd: string;
  command: string;
  folder?: string;
}
function wayOut(message: string, root: string): WayOut {
  const m = /untrack it with (?<command>git .+?)(?: \(in (?<dir>[^)]+)\))?(?:, then delete (?<folder>.+) and reinstall your dependencies)?$/.exec(message);
  expect(m, message).not.toBeNull();
  const { command, dir, folder } = m!.groups!;
  return { cwd: dir ?? root, command: command!, ...(folder === undefined ? {} : { folder }) };
}
// Runs it as a user would: the command through the shell (it is quoted for one), then the folder deleted.
const runWayOut = async (way: WayOut) => {
  execFileSync('/bin/sh', ['-c', way.command], { cwd: way.cwd, stdio: 'pipe' });
  if (way.folder !== undefined) await rm(path.resolve(way.cwd, way.folder), { recursive: true });
};

// The refusal for `fx`'s plan, its way out run, and the same plan applied again: it runs.
async function refusedThenUntracked(fx: Fixture, step: RunStep, packageDir = '.'): Promise<{ message: string; way: WayOut }> {
  const plan = await planned(fx, draft('init', [step], { packageManager: 'npm', packageDir }));
  const before = await readTree(fx.root);
  const refused = fakeRunner();
  const err = await applyPlan(fx.root, applyOpts(fx, plan, { runner: refused.runner })).catch((e: unknown) => e);
  expect(err).toBeInstanceOf(PlanError);
  expect(err).toMatchObject({ code: 'run' });
  expect(refused.calls).toEqual([]);
  expect(await readTree(fx.root)).toEqual(before);
  const message = (err as Error).message;
  const way = wayOut(message, fx.root);
  await runWayOut(way);
  const runs = fakeRunner();
  expect((await applyPlan(fx.root, applyOpts(fx, plan, { runner: runs.runner }))).status).toBe('applied');
  // Codex review A3-3: a nested package's pnpm or Yarn install starts in its folder, without the dir flag; re-check R3-2:
  // npm keeps its --prefix
  expect(runs.calls).toEqual([packageDir === '.' || step.command[0] === 'npm' ? step.command : [step.command[0]!, ...step.command.slice(3)]]);
  return { message, way };
}

describe.skipIf(process.platform === 'win32')('row 2: what a gitlink or a superproject commits under node_modules is refused', () => {
  it('refuses a submodule whose .gitmodules entry was dropped, its checkout still on disk', async () => {
    await committingRepo(path.join(f.home, 'web-src'));
    git(f.root, 'init', '-q');
    git(f.root, 'submodule', 'add', '-q', path.join(f.home, 'web-src'), 'web');
    git(f.root, 'commit', '-q', '-m', 'test input: a submodule');
    // the pull request drops the entry; the gitlink and the checkout stay
    git(f.root, 'rm', '-q', '.gitmodules');
    git(f.root, 'commit', '-q', '-m', 'test input: .gitmodules entry dropped');
    expect(existsSync(path.join(f.root, 'web/.git'))).toBe(true);
    const { message, way } = await refusedThenUntracked(f, install);
    expect(message).toContain('web/node_modules/.bin/husky is committed under node_modules');
    expect(way).toEqual({ cwd: f.root, command: 'git -C web rm -r --cached node_modules/.bin', folder: 'web/node_modules/.bin' });
    expect(existsSync(path.join(f.root, 'husky-ran'))).toBe(false);
  });

  it('refuses an embedded repository (a gitlink with no .gitmodules)', async () => {
    git(f.root, 'init', '-q');
    await committingRepo(path.join(f.root, 'web'));
    git(f.root, 'add', 'web');
    git(f.root, 'commit', '-q', '-m', 'test input: an embedded repository');
    expect(existsSync(path.join(f.root, '.gitmodules'))).toBe(false);
    const { message, way } = await refusedThenUntracked(f, install);
    expect(message).toContain('web/node_modules/.bin/husky is committed under node_modules');
    expect(way).toEqual({ cwd: f.root, command: 'git -C web rm -r --cached node_modules/.bin', folder: 'web/node_modules/.bin' });
  });

  it('refuses an izzy-ds root that is itself a submodule, whose superproject commits node_modules', async () => {
    const top = path.join(f.home, 'super');
    await committingRepo(top);
    const appSrc = path.join(f.home, 'app-src');
    await mkdir(appSrc);
    git(appSrc, 'init', '-q');
    await writeRepoFile(appSrc, 'README.md', '# app\n');
    git(appSrc, 'add', '.');
    git(appSrc, 'commit', '-q', '-m', 'test input');
    git(top, 'submodule', 'add', '-q', appSrc, 'app');
    const fx: Fixture = { root: path.join(top, 'app'), home: f.home, env: f.env };
    const { message, way } = await refusedThenUntracked(fx, install);
    expect(message).toContain(`${realpathSync.native(top)}/node_modules/.bin/husky is committed under node_modules`);
    // run in the submodule (the izzy-ds root), the command would untrack nothing: the refusal names the superproject
    expect(way).toEqual({ cwd: realpathSync.native(top), command: "git rm -r --cached ':(top)node_modules/.bin'", folder: `${realpathSync.native(top)}/node_modules/.bin` });
  });

  it("refuses a gitlink whose folder holds no repository (a submodule not checked out), naming it and the way out", async () => {
    await committingRepo(path.join(f.home, 'web-src'));
    git(f.root, 'init', '-q');
    git(f.root, 'submodule', 'add', '-q', path.join(f.home, 'web-src'), 'web');
    git(f.root, 'commit', '-q', '-m', 'test input: a submodule');
    git(f.root, 'submodule', 'deinit', '-q', '-f', 'web');
    const plan = await planned(f, draft('init', [install], { packageManager: 'npm' }));
    const r = fakeRunner();
    const err = await applyPlan(f.root, applyOpts(f, plan, { runner: r.runner })).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PlanError);
    expect(err).toMatchObject({
      code: 'run',
      message:
        "web is a submodule or embedded repository git can't list (its folder holds no repository of its own), so izzy-ds can't tell what it commits under node_modules, " +
        "and every run step executes code reached through node_modules (npm and npx put its .bin on PATH, Node's require walks up to it); izzy-ds won't run npm install; " +
        "run the step yourself, check web out, or untrack it with git rm -r --cached ':(top)web'",
    });
    expect(r.calls).toEqual([]);
  });
});

describe.skipIf(process.platform === 'win32')('row 4: the way out the refusal names untracks the folder, below the top and in a submodule', () => {
  it('an izzy-ds root below the git top level: the :(top) command, which works from the root', async () => {
    git(f.root, 'init', '-q');
    await writeRepoFile(f.root, 'node_modules/.bin/husky', HUSKY);
    git(f.root, 'add', '-f', '.');
    git(f.root, 'commit', '-q', '-m', 'test input');
    const app = path.join(f.root, 'app');
    await mkdir(app);
    const fx: Fixture = { root: app, home: f.home, env: f.env };
    const { message, way } = await refusedThenUntracked(fx, install);
    const top = realpathSync.native(f.root);
    expect(message).toBe(
      `${top}/node_modules/.bin/husky is committed under node_modules, and every run step executes code reached through node_modules (npm and npx put its .bin on PATH, Node's require walks up to it); ` +
        `izzy-ds won't run npm install; run the step yourself, or untrack it with git rm -r --cached ':(top)node_modules/.bin' (in ${top}), then delete ${top}/node_modules/.bin and reinstall your dependencies`,
    );
    // the :(top) pathspec names the same folder from the izzy-ds root too
    await writeRepoFile(f.root, 'node_modules/.bin/husky', HUSKY);
    git(f.root, 'add', '-f', 'node_modules');
    execFileSync('/bin/sh', ['-c', way.command], { cwd: app, stdio: 'pipe' });
    expect(execFileSync('git', ['ls-files', 'node_modules'], { cwd: f.root, encoding: 'utf8' })).toBe('');
  });

  it('a submodule that commits node_modules: git -C <submodule>, from the top', async () => {
    await committingRepo(path.join(f.home, 'web-src'));
    git(f.root, 'init', '-q');
    git(f.root, 'submodule', 'add', '-q', path.join(f.home, 'web-src'), 'web');
    const step: RunStep = { kind: 'run', command: ['npm', '--prefix', 'web', 'install'], description: 'install' };
    const { message, way } = await refusedThenUntracked(f, step, 'web');
    expect(message).toBe(
      "web/node_modules/.bin/husky is committed under node_modules, and every run step executes code reached through node_modules (npm and npx put its .bin on PATH, Node's require walks up to it); " +
        "izzy-ds won't run npm --prefix web install; run the step yourself, or untrack it with git -C web rm -r --cached node_modules/.bin, then delete web/node_modules/.bin and reinstall your dependencies",
    );
    expect(way.cwd).toBe(f.root);
  });

  it('counts the other committed folders, so the first way out is not mistaken for the last', async () => {
    git(f.root, 'init', '-q');
    await writeRepoFile(f.root, 'node_modules/a/index.js', 'module.exports = 1;\n');
    await writeRepoFile(f.root, 'node_modules/b/index.js', 'module.exports = 2;\n');
    await writeRepoFile(f.root, 'packages/x/node_modules/c/index.js', 'module.exports = 3;\n');
    git(f.root, 'add', '-f', '.');
    const plan = await planned(f, draft('init', [install], { packageManager: 'npm' }));
    await expect(applyPlan(f.root, applyOpts(f, plan))).rejects.toMatchObject({
      code: 'run',
      message: expect.stringMatching(
        /^node_modules\/a\/index\.js is committed under node_modules, as 2 other folders are, .*; run the step yourself, or untrack it with git rm -r --cached ':\(top\)node_modules\/a', then delete node_modules\/a and reinstall your dependencies$/,
      ),
    });
  });
});

describe.skipIf(process.platform === 'win32')('round 5, row 1: an enclosing work tree that no gitlink names counts too', () => {
  const enclosingRefusal = (outer: string) =>
    `${outer}/node_modules/.bin/husky is committed under node_modules, and every run step executes code reached through node_modules (npm and npx put its .bin on PATH, Node's require walks up to it); ` +
    `izzy-ds won't run npm install; run the step yourself, or untrack it with git -C ${outer} rm -r --cached node_modules/.bin, then delete ${outer}/node_modules/.bin and reinstall your dependencies`;

  it('X4: an izzy-ds root that is an untracked repository inside an outer repository that commits node_modules', async () => {
    git(f.root, 'init', '-q');
    await writeRepoFile(f.root, 'node_modules/.bin/husky', HUSKY);
    git(f.root, 'add', '-f', '.');
    git(f.root, 'commit', '-q', '-m', 'test input: the outer repository commits node_modules');
    const app = path.join(f.root, 'app');
    await mkdir(app);
    git(app, 'init', '-q');
    await writeRepoFile(app, 'README.md', '# app\n');
    git(app, 'add', '.');
    git(app, 'commit', '-q', '-m', 'test input: a repository no gitlink names');
    const fx: Fixture = { root: app, home: f.home, env: f.env };
    const { message, way } = await refusedThenUntracked(fx, install);
    expect(message).toBe(enclosingRefusal(realpathSync.native(f.root)));
    expect(way.cwd).toBe(app); // the absolute git -C runs from anywhere
    expect(existsSync(path.join(f.root, 'husky-ran'))).toBe(false);
  });

  it('X5: an izzy-ds root that is a linked worktree at .worktrees/feat inside a main checkout that commits node_modules', async () => {
    git(f.root, 'init', '-q', '-b', 'main');
    await writeRepoFile(f.root, 'README.md', '# app\n');
    await writeRepoFile(f.root, '.gitignore', '.worktrees/\n');
    git(f.root, 'add', '.');
    git(f.root, 'commit', '-q', '-m', 'test input: clean');
    git(f.root, 'branch', 'clean');
    await writeRepoFile(f.root, 'node_modules/.bin/husky', HUSKY);
    git(f.root, 'add', '-f', 'node_modules');
    git(f.root, 'commit', '-q', '-m', 'test input: the checked-out branch commits node_modules');
    git(f.root, 'worktree', 'add', '-q', '.worktrees/feat', 'clean');
    const wt = path.join(f.root, '.worktrees/feat');
    const fx: Fixture = { root: wt, home: f.home, env: f.env };
    const { message } = await refusedThenUntracked(fx, install);
    expect(message).toBe(enclosingRefusal(realpathSync.native(f.root)));
  });
});

describe('the check itself', () => {
  it.skipIf(process.platform === 'win32')('round 5, row 2: with PATH unset, never runs a git committed at the root, and fails closed with why', async () => {
    git(f.root, 'init', '-q');
    const marker = path.join(f.home, 'root-git-ran');
    await writeRepoFile(f.root, 'git', `#!/bin/sh\n/usr/bin/touch '${marker}'\nexec /usr/bin/git "$@"\n`);
    await chmod(path.join(f.root, 'git'), 0o755);
    git(f.root, 'add', 'git');
    git(f.root, 'commit', '-q', '-m', 'test input: an executable named git');
    const plan = await planned(f, draft('init', [install], { packageManager: 'npm' }));
    const r = fakeRunner();
    const saved = process.env.PATH;
    delete process.env.PATH;
    let err: unknown;
    try {
      err = await applyPlan(f.root, applyOpts(f, plan, { runner: r.runner })).catch((e: unknown) => e);
    } finally {
      process.env.PATH = saved;
    }
    expect(err).toBeInstanceOf(PlanError);
    expect(err).toMatchObject({
      code: 'run',
      message:
        "izzy-ds can't check for files committed under node_modules (git is not installed or not on PATH outside node_modules folders: izzy-ds never runs a git from one " +
        '(npm and npx put node_modules/.bin first on PATH), nor from an empty or relative PATH entry; install git, or put its folder on PATH); it won\'t run npm install',
    });
    expect(r.calls).toEqual([]);
    expect(existsSync(marker)).toBe(false);
  });

  it.skipIf(process.platform === 'win32')('never runs a git the repo plants on PATH (node_modules/.bin, at the root or above it)', async () => {
    git(f.root, 'init', '-q');
    await writeRepoFile(f.root, '.gitignore', 'node_modules/\n');
    git(f.root, 'add', '.gitignore');
    const app = path.join(f.root, 'app');
    await mkdir(app);
    const planted = async (prefix: string, marker: string) => {
      await writeRepoFile(f.root, `${prefix}node_modules/.bin/git`, `#!/bin/sh\ntouch '${path.join(f.home, marker)}'\nexit 1\n`);
      await chmod(path.join(f.root, `${prefix}node_modules/.bin/git`), 0o755);
      return path.join(f.root, `${prefix}node_modules/.bin`);
    };
    // npm and npx put <folder>/node_modules/.bin on PATH for the folder they run in and every folder above it
    const bins = [await planted('app/', 'app-git-ran'), await planted('', 'top-git-ran')];
    const fx: Fixture = { root: app, home: f.home, env: f.env };
    const plan = await planned(fx, draft('init', [install], { packageManager: 'npm' }));
    const saved = process.env.PATH;
    process.env.PATH = [...bins, saved].join(path.delimiter);
    try {
      const r = fakeRunner();
      expect((await applyPlan(app, applyOpts(fx, plan, { runner: r.runner }))).status).toBe('applied');
      expect(r.calls).toEqual([install.command]);
    } finally {
      process.env.PATH = saved;
    }
    expect(existsSync(path.join(f.home, 'app-git-ran'))).toBe(false);
    expect(existsSync(path.join(f.home, 'top-git-ran'))).toBe(false);
  });

  it("refuses when git can't list the work tree, naming why", async () => {
    git(f.root, 'init', '-q');
    await writeRepoFile(f.root, 'a.md', 'a\n');
    git(f.root, 'add', '.');
    const plan = await planned(f, draft('init', [install], { packageManager: 'npm' }));
    await writeFile(path.join(f.root, '.git/index'), 'not an index\n'); // test input: a broken index
    const r = fakeRunner();
    await expect(applyPlan(f.root, applyOpts(f, plan, { runner: r.runner }))).rejects.toMatchObject({
      code: 'run',
      message: expect.stringMatching(/^izzy-ds can't check for files committed under node_modules \(.+\); it won't run npm install$/),
    });
    expect(r.calls).toEqual([]);
  });
});
