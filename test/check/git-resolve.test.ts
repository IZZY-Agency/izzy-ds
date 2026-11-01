// The git the kit runs (PR #15, Plan 3 P1). npm and npx put <project>/node_modules/.bin first on PATH, so a bare
// `git` ran a node_modules/.bin/git committed to the repository before any trust check. The planted gits below are test
// inputs: scripts that write a marker file outside the repository, answer nothing and exit 0.
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { changedInWorkingTree, changedSince, committedBytes, findGit, GitError, trackedNodeModulesSync, workTreeTop } from '../../src/check/git.js';
import { tempDir } from '../helpers/temp.js';

afterEach(() => {
  vi.unstubAllEnvs();
});

const NO_GIT =
  'git is not installed or not on PATH outside the repository and node_modules folders: izzy-ds never runs a git from those (npm and npx put node_modules/.bin first on PATH); install git, or put its folder on PATH';

// A committed repository (test input): a.txt, and a .gitignore that keeps node_modules out of its changes.
function repo(): string {
  const root = realpathSync(tempDir('izzy-git-planted-'));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'ignore' });
  writeFileSync(path.join(root, 'a.txt'), 'a\n');
  writeFileSync(path.join(root, '.gitignore'), 'node_modules/\n');
  git('init', '-q');
  git('add', 'a.txt', '.gitignore');
  git('-c', 'user.name=izzy-ds test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'test input');
  return root;
}
// A `git` in `dir` that writes `marker` when it runs (test input).
function plant(dir: string, marker: string, name = 'git'): string {
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, name), `#!/bin/sh\necho planted >> '${marker}'\nexit 0\n`);
  chmodSync(path.join(dir, name), 0o755);
  return dir;
}
const markerFile = () => path.join(realpathSync(tempDir('izzy-git-marker-')), 'ran');

describe.skipIf(process.platform === 'win32')('a git planted in the repository, first on PATH as npx puts it', () => {
  it('never runs: every kit git call runs the git outside the repository, and works', async () => {
    const root = repo();
    const marker = markerFile();
    vi.stubEnv('PATH', `${plant(path.join(root, 'node_modules', '.bin'), marker)}${path.delimiter}${process.env.PATH ?? ''}`);
    writeFileSync(path.join(root, 'a.txt'), 'changed\n');
    expect(await workTreeTop(root)).toBe(root);
    expect(await changedInWorkingTree(root)).toEqual(['a.txt']);
    expect(await changedSince(root, 'HEAD')).toEqual(['a.txt']);
    expect((await committedBytes(root, 'a.txt'))?.toString('utf8')).toBe('a\n');
    expect(trackedNodeModulesSync(root)).toEqual({ top: root, entries: [] });
    expect(existsSync(marker)).toBe(false);
  });

  it('with no git outside the repository and node_modules folders on PATH, refuses, naming why', async () => {
    const root = repo();
    const marker = markerFile();
    const outside = plant(path.join(realpathSync(tempDir('izzy-git-elsewhere-')), 'node_modules', '.bin'), marker);
    vi.stubEnv('PATH', [plant(path.join(root, 'node_modules', '.bin'), marker), plant(path.join(root, 'tools', 'bin'), marker), outside].join(path.delimiter));
    const err = await changedInWorkingTree(root).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GitError);
    expect((err as GitError).message).toBe(NO_GIT);
    expect(() => trackedNodeModulesSync(root)).toThrow(NO_GIT);
    expect(existsSync(marker)).toBe(false);
  });
});

describe('findGit, the resolver', () => {
  it('skips a PATH folder in the work tree or under node_modules, and a git that leads into one, in PATH order', () => {
    const root = repo();
    const marker = markerFile();
    const elsewhere = realpathSync(tempDir('izzy-git-elsewhere-'));
    const linkDir = path.join(elsewhere, 'link');
    mkdirSync(linkDir);
    symlinkSync(path.join(plant(path.join(root, 'tools', 'bin'), marker), 'git'), path.join(linkDir, 'git'));
    const good = plant(path.join(elsewhere, 'bin'), marker);
    const later = plant(path.join(elsewhere, 'later'), marker);
    const pathEnv = [path.join(root, 'node_modules', '.bin'), path.join(root, 'tools', 'bin'), path.join(elsewhere, 'NODE_MODULES', 'x'), linkDir, good, later].join(path.delimiter);
    plant(path.join(root, 'node_modules', '.bin'), marker);
    plant(path.join(elsewhere, 'NODE_MODULES', 'x'), marker); // the segment compared folded
    expect(findGit({ pathEnv, roots: [root], platform: process.platform })).toEqual({ bin: path.join(good, 'git'), trusted: [linkDir, good, later] });
  });

  it('on Windows, takes only git.exe, never git, git.cmd or git.bat', () => {
    const marker = markerFile();
    const elsewhere = realpathSync(tempDir('izzy-git-windows-'));
    const shims = plant(path.join(elsewhere, 'shims'), marker);
    plant(shims, marker, 'git.cmd');
    plant(shims, marker, 'git.bat');
    const real = plant(path.join(elsewhere, 'cmd'), marker, 'git.exe');
    expect(findGit({ pathEnv: [shims, real].join(';'), roots: [], platform: 'win32' }).bin).toBe(path.join(real, 'git.exe'));
    expect(() => findGit({ pathEnv: shims, roots: [], platform: 'win32' })).toThrow(NO_GIT);
  });
});
