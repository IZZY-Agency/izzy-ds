// The git the kit runs (PR #15, Plan 3 P1). npm and npx put <project>/node_modules/.bin first on PATH, so a bare
// `git` ran a node_modules/.bin/git committed to the repository before any trust check. The planted gits below are test
// inputs: scripts that write a marker file outside the repository, answer nothing and exit 0.
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { changedInWorkingTree, changedSince, committedBytes, findGit, GitError, trackedNodeModulesSync, workTreeTop } from '../../src/check/git.js';
import { projectRoot } from '../../src/cli/project-root.js';
import { ConfigError } from '../../src/core/config.js';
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
    expect(findGit({ pathEnv, cwd: root, env: {}, roots: [root], platform: process.platform })).toEqual({ bin: path.join(good, 'git'), trusted: [linkDir, good, later] });
  });

  it('on Windows, takes only git.exe, never git, git.cmd or git.bat', () => {
    const marker = markerFile();
    const elsewhere = realpathSync(tempDir('izzy-git-windows-'));
    const shims = plant(path.join(elsewhere, 'shims'), marker);
    plant(shims, marker, 'git.cmd');
    plant(shims, marker, 'git.bat');
    const real = plant(path.join(elsewhere, 'cmd'), marker, 'git.exe');
    expect(findGit({ pathEnv: [shims, real].join(';'), cwd: elsewhere, env: {}, roots: [], platform: 'win32' }).bin).toBe(path.join(real, 'git.exe'));
    expect(() => findGit({ pathEnv: shims, cwd: elsewhere, env: {}, roots: [], platform: 'win32' })).toThrow(NO_GIT);
  });
});

// PR #15 second Codex review (P1): a work tree with no `.git` at or above it (its git folder elsewhere, named by
// GIT_DIR) escaped the exclusion, so a git planted in it ran on the first root-discovery call. Test input: a git folder
// under meta/, its work tree checkout/, and a planted checkout/bin/git first on PATH.
describe.skipIf(process.platform === 'win32')('a work tree whose git folder is elsewhere', () => {
  function split(): { gitDir: string; checkout: string } {
    const base = realpathSync(tempDir('izzy-git-split-'));
    const gitDir = path.join(base, 'meta', 'repo.git');
    execFileSync('git', ['init', '-q', '--bare', gitDir], { stdio: 'ignore' });
    execFileSync('git', ['--git-dir', gitDir, 'config', 'core.bare', 'false'], { stdio: 'ignore' });
    const checkout = path.join(base, 'checkout');
    mkdirSync(path.join(checkout, 'app'), { recursive: true });
    return { gitDir, checkout };
  }
  const discover = async (checkout: string, marker: string) => {
    vi.stubEnv('PATH', `${plant(path.join(checkout, 'bin'), marker)}${path.delimiter}${process.env.PATH ?? ''}`);
    return projectRoot(path.join(checkout, 'app'), undefined).catch((e: unknown) => e);
  };

  it('never runs a git planted in the work tree GIT_WORK_TREE names', async () => {
    const { gitDir, checkout } = split();
    const marker = markerFile();
    vi.stubEnv('GIT_DIR', gitDir);
    vi.stubEnv('GIT_WORK_TREE', checkout);
    const err = await discover(checkout, marker);
    expect(err).toBeInstanceOf(ConfigError); // the real git answered, and the walk found no config up to checkout/
    expect((err as ConfigError).message).toContain(`(searched ${path.join(checkout, 'app')}, ${checkout});`);
    expect(existsSync(marker)).toBe(false);
  });

  it.each([
    ['an absolute', (checkout: string) => checkout],
    ['a relative', () => '../../checkout'], // git resolves it against the git folder
  ])("never runs a git planted in the work tree $GIT_DIR/config's core.worktree names, %s path", async (_, value) => {
    const { gitDir, checkout } = split();
    execFileSync('git', ['--git-dir', gitDir, 'config', 'core.worktree', value(checkout)], { stdio: 'ignore' });
    const marker = markerFile();
    vi.stubEnv('GIT_DIR', gitDir);
    const err = await discover(checkout, marker);
    expect(err).toBeInstanceOf(ConfigError);
    expect((err as ConfigError).message).toContain(`(searched ${path.join(checkout, 'app')}, ${checkout});`);
    expect(existsSync(marker)).toBe(false);
  });

  it('skips a direnv-style <repo>/bin PATH entry', async () => {
    const root = repo();
    mkdirSync(path.join(root, 'src'));
    const marker = markerFile();
    vi.stubEnv('PATH', `${plant(path.join(root, 'bin'), marker)}${path.delimiter}${process.env.PATH ?? ''}`);
    const err = await projectRoot(path.join(root, 'src'), undefined).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConfigError);
    expect(existsSync(marker)).toBe(false);
  });
});

// PR #15 second Codex review (P1): git puts GIT_EXEC_PATH first on the PATH of its own children, past the PATH the kit
// trusts. Test input: a git-planted in a folder, and a clean filter (the repository's own git config, which izzy-ds
// trusts) that runs it by name on `git diff`.
describe.skipIf(process.platform === 'win32')('GIT_EXEC_PATH', () => {
  function filtered(): string {
    const root = repo();
    const git = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'ignore' });
    writeFileSync(path.join(root, '.gitattributes'), '*.txt filter=planted\n');
    git('add', '.gitattributes');
    git('-c', 'user.name=izzy-ds test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'test input');
    git('config', 'filter.planted.clean', 'git-planted');
    writeFileSync(path.join(root, 'a.txt'), 'changed\n');
    return root;
  }
  // a clean filter that records it ran and passes its input through (test input)
  const filter = (dir: string, marker: string) => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'git-planted'), `#!/bin/sh\necho planted >> '${marker}'\ncat\n`);
    chmodSync(path.join(dir, 'git-planted'), 0o755);
    return dir;
  };

  it('pointing into the repository, refuses every kit git call, and nothing there runs', async () => {
    const root = filtered();
    const marker = markerFile();
    const tools = filter(path.join(root, 'tools'), marker);
    vi.stubEnv('GIT_EXEC_PATH', tools);
    const message = `GIT_EXEC_PATH points into the repository (${tools}): izzy-ds won't run git with it; unset it or point it outside the repository`;
    const err = await changedInWorkingTree(root).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GitError);
    expect((err as GitError).message).toBe(message);
    expect(() => trackedNodeModulesSync(root)).toThrow(message);
    expect(await committedBytes(root, 'a.txt')).toBeNull();
    expect(existsSync(marker)).toBe(false);
  });

  it('pointing outside the repository, is kept', async () => {
    const root = filtered();
    const marker = markerFile();
    vi.stubEnv('GIT_EXEC_PATH', filter(realpathSync(tempDir('izzy-git-exec-')), marker));
    expect(await changedInWorkingTree(root)).toEqual(['a.txt']);
    expect(existsSync(marker)).toBe(true); // git ran the filter from the GIT_EXEC_PATH it was given
  });
});
