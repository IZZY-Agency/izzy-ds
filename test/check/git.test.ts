// Repos, files, file contents, branches, refs and environment values below are test inputs.
import { execFile, execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { changedInWorkingTree, changedSince, GitError, trackedNodeModulesSync } from '../../src/check/git.js';
import { removeFileSafe } from '../../src/core/safe-fs.js';
import { git, initRepo, isolateGit } from '../support/git.js';
import { makeRepo, removeRepo, writeRepoFile } from '../support/repo.js';

// Every export spied on and still real, so a test can see whether git was spawned at all.
vi.mock(import('node:child_process'), { spy: true });

const cleanup: string[] = [];
async function tracked(files: Record<string, string>): Promise<string> {
  const root = await makeRepo(files);
  cleanup.push(root);
  return root;
}
async function gitRepo(files: Record<string, string>): Promise<string> {
  const root = await tracked(files);
  initRepo(root);
  return root;
}

beforeEach(() => {
  isolateGit();
  vi.mocked(execFile).mockClear();
  vi.mocked(execFileSync).mockClear();
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(cleanup.splice(0).map(removeRepo));
});

const thrown = async (p: Promise<unknown>): Promise<unknown> => p.then(() => undefined, (err: unknown) => err);

describe('changedInWorkingTree', () => {
  it('lists modified, staged, deleted and untracked files', async () => {
    const root = await gitRepo({ '.gitignore': '*.log\n', 'a.txt': 'a\n', 'b.txt': 'b\n', 'c.txt': 'c\n', 'd.txt': 'd\n' });
    await writeRepoFile(root, 'a.txt', 'a changed\n'); // modified, not staged
    await writeRepoFile(root, 'b.txt', 'b changed\n');
    git(root, 'add', 'b.txt'); // staged
    await removeFileSafe(root, 'c.txt'); // deleted
    await writeRepoFile(root, 'new.txt', 'new\n'); // untracked
    await writeRepoFile(root, 'debug.log', 'ignored\n'); // ignored by .gitignore
    expect(await changedInWorkingTree(root)).toEqual(['a.txt', 'b.txt', 'c.txt', 'new.txt']);
  });

  it('a clean tree lists nothing', async () => {
    const root = await gitRepo({ 'a.txt': 'a\n' });
    expect(await changedInWorkingTree(root)).toEqual([]);
  });

  it('a file named HEAD does not make the revision ambiguous', async () => {
    const root = await gitRepo({ 'a.txt': 'a\n' });
    await writeRepoFile(root, 'HEAD', 'not a ref\n');
    expect(await changedInWorkingTree(root)).toEqual(['HEAD']);
  });

  it('an untracked nested repository is listed by its directory, without the trailing slash', async () => {
    const root = await gitRepo({ 'a.txt': 'a\n' });
    await writeRepoFile(root, 'nested/n.txt', 'n\n');
    initRepo(path.join(root, 'nested'));
    expect(await changedInWorkingTree(root)).toEqual(['nested']);
  });

  it("a changed path that isn't repo-relative POSIX is skipped and handed to onSkip, or throws GitError without one", async () => {
    const root = await gitRepo({ 'a.txt': 'a\n' });
    await writeRepoFile(root, 'a.txt', 'a changed\n');
    writeFileSync(path.join(root, 'we\\ird.txt'), 'x\n'); // a legal POSIX file name; writeFileSafe refuses it
    const skipped: string[] = [];
    expect(await changedInWorkingTree(root, (p) => skipped.push(p))).toEqual(['a.txt']);
    expect(skipped).toEqual(['we\\ird.txt']);
    // without onSkip, the path fails the call
    const err = await thrown(changedInWorkingTree(root));
    expect(err).toBeInstanceOf(GitError);
    expect((err as Error).message).toBe('git listed a path that isn\'t repo-relative POSIX: "we\\\\ird.txt"');
  });
});

describe('changedSince', () => {
  it("changedSince('main') on a branch that renamed a.txt to moved.txt lists a.txt and moved.txt plus working-tree changes", async () => {
    const root = await gitRepo({ 'a.txt': 'a\n', 'b.txt': 'b\n', 'd.txt': 'd\n' });
    git(root, 'checkout', '-q', '-b', 'feature');
    git(root, 'mv', 'a.txt', 'moved.txt');
    git(root, 'commit', '-q', '-m', 'rename');
    // main moves on after the branch point: its change is not the branch's
    git(root, 'checkout', '-q', 'main');
    await writeRepoFile(root, 'd.txt', 'd on main\n');
    git(root, 'commit', '-q', '-am', 'main change');
    git(root, 'checkout', '-q', 'feature');
    await writeRepoFile(root, 'b.txt', 'b changed\n'); // a working-tree change
    expect(await changedSince(root, 'main')).toEqual(['a.txt', 'b.txt', 'moved.txt']);
  });

  it("changedSince skips a committed path that isn't repo-relative POSIX and hands it to onSkip", async () => {
    const root = await gitRepo({ 'a.txt': 'a\n' });
    git(root, 'checkout', '-q', '-b', 'feature');
    writeFileSync(path.join(root, 'we\\ird.txt'), 'x\n');
    await writeRepoFile(root, 'b.txt', 'b\n');
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '-m', 'add files');
    const skipped: string[] = [];
    expect(await changedSince(root, 'main', (p) => skipped.push(p))).toEqual(['b.txt']);
    expect(skipped).toEqual(['we\\ird.txt']);
  });

  it("an unknown ref throws GitError containing 'Not a valid object name'", async () => {
    const root = await gitRepo({ 'a.txt': 'a\n' });
    const err = await thrown(changedSince(root, 'origin/main'));
    expect(err).toBeInstanceOf(GitError);
    expect((err as Error).message).toContain('Not a valid object name');
    expect((err as Error).message).not.toContain('\n');
  });

  it("on an orphan branch with no common ancestor, changedSince(root, 'main') throws GitError 'no merge base between main and HEAD (shallow clone? fetch more history)'", async () => {
    const root = await gitRepo({ 'a.txt': 'a\n' });
    git(root, 'checkout', '-q', '--orphan', 'other');
    git(root, 'rm', '-q', '-r', '-f', '.');
    await writeRepoFile(root, 'b.txt', 'b\n');
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '-m', 'orphan');
    const err = await thrown(changedSince(root, 'main'));
    expect(err).toBeInstanceOf(GitError);
    expect((err as Error).message).toBe('no merge base between main and HEAD (shallow clone? fetch more history)');
  });

  it("base '-x' throws without spawning git", async () => {
    const root = await gitRepo({ 'a.txt': 'a\n' });
    const err = await thrown(changedSince(root, '-x'));
    expect(err).toBeInstanceOf(GitError);
    expect((err as Error).message).toBe("invalid base ref -x: a ref can't start with '-'");
    expect(execFile).not.toHaveBeenCalled();
  });
});

describe('git trouble and scope', () => {
  it("with PATH stubbed to '' (vi.stubEnv), changedInWorkingTree throws GitError 'git is not installed or not on PATH'", async () => {
    const root = await gitRepo({ 'a.txt': 'a\n' });
    vi.stubEnv('PATH', '');
    const err = await thrown(changedInWorkingTree(root));
    expect(err).toBeInstanceOf(GitError);
    expect((err as Error).message).toBe('git is not installed or not on PATH');
  });

  it('with root one directory below the git top level, changedInWorkingTree and changedSince return root-relative paths and omit changes outside root', async () => {
    const top = await gitRepo({ 'other.txt': 'o\n', 'other2.txt': 'o2\n', 'site/x.txt': 'x\n', 'site/y.txt': 'y\n' });
    const root = path.join(top, 'site');
    git(top, 'checkout', '-q', '-b', 'feature');
    await writeRepoFile(top, 'site/y.txt', 'y changed\n');
    await writeRepoFile(top, 'other2.txt', 'o2 changed\n');
    git(top, 'commit', '-q', '-am', 'branch changes');
    await writeRepoFile(top, 'site/x.txt', 'x changed\n');
    await writeRepoFile(top, 'other.txt', 'o changed\n');
    await writeRepoFile(top, 'site/new.txt', 'new\n');
    await writeRepoFile(top, 'out.txt', 'out\n');
    expect(await changedInWorkingTree(root)).toEqual(['new.txt', 'x.txt']);
    expect(await changedSince(root, 'main')).toEqual(['x.txt', 'y.txt']);
  });

  it("a directory that isn't a repo throws GitError", async () => {
    const root = await tracked({ 'a.txt': 'a\n' });
    vi.stubEnv('GIT_CEILING_DIRECTORIES', path.dirname(root)); // never find a repo above the temp dir
    const err = await thrown(changedInWorkingTree(root));
    expect(err).toBeInstanceOf(GitError);
    expect((err as Error).message).toMatch(/^fatal: not a git repository/);
    const err2 = await thrown(changedSince(root, 'main'));
    expect(err2).toBeInstanceOf(GitError);
  });
});

// The tracked set behind the web adapter's trust boundary (spec §7.2): every path git tracks in a node_modules folder
// below root, listed from the work tree's top and matched on folded segments. An index entry added with update-index
// stands for what a checkout writes on a case-insensitive disk (APFS, NTFS): the index keeps the spelling it was given.
describe('trackedNodeModulesSync', () => {
  const index = (root: string, entry: string) => {
    const blob = git(root, 'hash-object', '-w', 'a.txt').trim();
    git(root, 'update-index', '--add', '--cacheinfo', `100644,${blob},${entry}`);
  };
  const lsFiles = () => vi.mocked(execFileSync).mock.calls.filter(([cmd, args]) => cmd === 'git' && (args as string[]).includes('ls-files'));

  it('counts a path when any of its segments folds to node_modules: another case, or U+017F (long s) for s', async () => {
    const root = await gitRepo({ 'a.txt': 'a\n' });
    for (const entry of ['node_module\u017f/evil/index.mjs', 'Node_Modules/x/index.mjs', 'node_modules/ok/index.mjs', 'src/node_modules.mjs', 'nodemodules/x.mjs']) index(root, entry);
    expect(trackedNodeModulesSync(root)).toEqual(['Node_Modules/x/index.mjs', 'node_modules/ok/index.mjs', 'node_module\u017f/evil/index.mjs']);
  });

  it("lists from the work tree's top: a root below it gets its own entries, root-relative, whatever case the index spells its folder in", async () => {
    const top = await gitRepo({ 'a.txt': 'a\n', 'app/src/a.css': 'a\n' });
    git(top, 'config', 'core.ignorecase', 'true');
    for (const entry of ['APP/node_modules/cosmiconfig/index.mjs', 'app/node_modules/ok/index.mjs', 'node_modules/above/index.mjs', 'apps/node_modules/x/index.mjs']) index(top, entry);
    expect(trackedNodeModulesSync(path.join(top, 'app'))).toEqual(['node_modules/cosmiconfig/index.mjs', 'node_modules/ok/index.mjs']);
    expect(trackedNodeModulesSync(top)).toEqual(['APP/node_modules/cosmiconfig/index.mjs', 'app/node_modules/ok/index.mjs', 'apps/node_modules/x/index.mjs', 'node_modules/above/index.mjs']);
  });

  it("lists a checked-out submodule's committed files, and the gitlink of one git doesn't descend into, which covers its folder", async () => {
    const sub = await gitRepo({ 'node_modules/stylelint/index.mjs': 'x\n' });
    const top = await gitRepo({ 'a.txt': 'a\n' });
    git(top, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', sub, 'vendor/app');
    git(top, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', sub, 'node_modules/cosmiconfig');
    expect(trackedNodeModulesSync(top)).toEqual([
      'node_modules/cosmiconfig',
      'node_modules/cosmiconfig/node_modules/stylelint/index.mjs',
      'vendor/app/node_modules/stylelint/index.mjs',
    ]);
    // .gitmodules without the submodule's entry (a pull request can commit one): git no longer counts it active and
    // lists only its gitlink, while its checkout stays on disk
    git(top, 'config', '-f', '.gitmodules', '--remove-section', 'submodule.vendor/app');
    expect(trackedNodeModulesSync(top)).toEqual(['node_modules/cosmiconfig', 'node_modules/cosmiconfig/node_modules/stylelint/index.mjs', 'vendor/app']);
  });

  it('asks git for one listing in a repo without submodules, and a second, recursive one only in a repo with one', async () => {
    const root = await gitRepo({ 'a.txt': 'a\n' });
    index(root, 'node_modules/x/index.mjs');
    expect(trackedNodeModulesSync(root)).toEqual(['node_modules/x/index.mjs']);
    expect(lsFiles()).toHaveLength(1);
    const sub = await gitRepo({ 'b.txt': 'b\n' });
    git(root, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', sub, 'vendor');
    vi.mocked(execFileSync).mockClear();
    expect(trackedNodeModulesSync(root)).toEqual(['node_modules/x/index.mjs']);
    expect(lsFiles().map(([, args]) => (args as string[]).includes('--recurse-submodules'))).toEqual([false, true]);
  });

  it("is null outside a git work tree", async () => {
    const root = await tracked({ 'a.txt': 'a\n' });
    vi.stubEnv('GIT_CEILING_DIRECTORIES', path.dirname(root)); // never find a repo above the temp dir
    expect(trackedNodeModulesSync(root)).toBeNull();
  });
});
