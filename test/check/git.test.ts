// Repos, files, file contents, branches, refs and environment values below are test inputs.
import { execFile } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { changedInWorkingTree, changedSince, GitError } from '../../src/check/git.js';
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
