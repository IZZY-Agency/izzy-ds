import { execFileSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { chmod, mkdir, writeFile } from 'node:fs/promises';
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

// The way out a refusal names, as a user reads it: the command after the last ': ', run in the folder named in
// `(in <folder>)` right before it, or in the izzy-ds root when it names none.
function wayOut(message: string, root: string): { cwd: string; command: string } {
  const m = /(?: \(in (?<dir>[^)]+)\))?: (?<command>git .+)$/.exec(message);
  expect(m, message).not.toBeNull();
  return { cwd: m!.groups!.dir ?? root, command: m!.groups!.command! };
}
// Runs it as a user would, through the shell (the command is quoted for one).
const runWayOut = (way: { cwd: string; command: string }) => execFileSync('/bin/sh', ['-c', way.command], { cwd: way.cwd, stdio: 'pipe' });

// The refusal for `fx`'s plan, its way out run, and the same plan applied again: it runs.
async function refusedThenUntracked(fx: Fixture, step: RunStep, packageDir = '.'): Promise<{ message: string; way: { cwd: string; command: string } }> {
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
  runWayOut(way);
  const runs = fakeRunner();
  expect((await applyPlan(fx.root, applyOpts(fx, plan, { runner: runs.runner }))).status).toBe('applied');
  expect(runs.calls).toEqual([step.command]);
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
    expect(way).toEqual({ cwd: f.root, command: 'git -C web rm -r --cached node_modules/.bin' });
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
    expect(way).toEqual({ cwd: f.root, command: 'git -C web rm -r --cached node_modules/.bin' });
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
    expect(message).toContain('node_modules/.bin/husky is committed under node_modules');
    // run in the submodule (the izzy-ds root), the command would untrack nothing: the refusal names the superproject
    expect(way).toEqual({ cwd: realpathSync(top), command: "git rm -r --cached ':(top)node_modules/.bin'" });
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
        "run the step yourself, check web out, or remove it from git first: git rm -r --cached ':(top)web'",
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
    expect(message).toBe(
      "node_modules/.bin/husky is committed under node_modules, and every run step executes code reached through node_modules (npm and npx put its .bin on PATH, Node's require walks up to it); " +
        `izzy-ds won't run npm install; run the step yourself, or remove node_modules/.bin from git first (in ${realpathSync(f.root)}): git rm -r --cached ':(top)node_modules/.bin'`,
    );
    // the :(top) pathspec names the same folder from the izzy-ds root too
    git(f.root, 'add', '-f', 'node_modules');
    runWayOut({ cwd: app, command: way.command });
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
        "izzy-ds won't run npm --prefix web install; run the step yourself, or remove web/node_modules/.bin from git first: git -C web rm -r --cached node_modules/.bin",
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
      message: expect.stringMatching(/^node_modules\/a\/index\.js is committed under node_modules, as 2 other folders are, .*: git rm -r --cached ':\(top\)node_modules\/a'$/),
    });
  });
});

describe('the check itself', () => {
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
