// The git the kit runs (PR #15, Plan 3 P1). npm and npx put <project>/node_modules/.bin first on PATH, so a bare
// `git` ran a node_modules/.bin/git committed to the repository before any trust check. The boundary (PR #15 third
// Codex review): the environment is the user's own and trusted, like git configuration, so the kit removes only what
// package managers inject (a PATH entry with a node_modules segment) and empty or relative entries (the working folder).
// The planted gits below are test inputs: scripts that write a marker file outside the repository, answer nothing and
// exit 0.
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { changedInWorkingTree, changedSince, committedBytes, discoveryEnv, findGit, GitError, trackedNodeModulesSync, workTreeTop } from '../../src/check/git.js';
import { tempDir } from '../helpers/temp.js';

afterEach(() => {
  vi.unstubAllEnvs();
});

const NO_GIT =
  'git is not installed or not on PATH outside node_modules folders: izzy-ds never runs a git from one (npm and npx put node_modules/.bin first on PATH), nor from an empty or relative PATH entry; install git, or put its folder on PATH';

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
  it('never runs: every kit git call runs the git outside node_modules, and works', async () => {
    const root = repo();
    const marker = markerFile();
    vi.stubEnv('PATH', `${plant(path.join(root, 'node_modules', '.bin'), marker)}${path.delimiter}${process.env.PATH ?? ''}`);
    writeFileSync(path.join(root, 'a.txt'), 'changed\n');
    expect(await workTreeTop(root)).toBe(root);
    expect(await changedInWorkingTree(root)).toEqual(['a.txt']);
    expect(await changedSince(root, 'HEAD')).toEqual(['a.txt']);
    expect((await committedBytes(root, 'a.txt'))?.toString('utf8')).toBe('a\n');
    expect(trackedNodeModulesSync(root)?.entries).toEqual([]);
    expect(existsSync(marker)).toBe(false);
  });

  it('with only node_modules, empty and relative PATH entries, refuses, naming why', async () => {
    const root = repo();
    const marker = markerFile();
    plant(path.join(root, 'tools', 'bin'), marker); // reached only through the relative entry below
    const outside = plant(path.join(realpathSync(tempDir('izzy-git-elsewhere-')), 'node_modules', '.bin'), marker);
    vi.stubEnv('PATH', [plant(path.join(root, 'node_modules', '.bin'), marker), '', 'tools/bin', outside].join(path.delimiter));
    const err = await changedInWorkingTree(root).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GitError);
    expect((err as GitError).message).toBe(NO_GIT);
    expect(() => trackedNodeModulesSync(root)).toThrow(NO_GIT);
    expect(existsSync(marker)).toBe(false);
  });

  // The user's own PATH is trusted, as their shell already runs it: a direnv-style <repo>/bin entry is honoured.
  it('honours a PATH entry the user set inside the repository', async () => {
    const root = repo();
    const marker = markerFile();
    const bin = path.join(root, 'bin');
    mkdirSync(bin);
    const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
    writeFileSync(path.join(bin, 'git'), `#!/bin/sh\necho wrapper >> '${marker}'\nexec '${real}' "$@"\n`); // test input
    chmodSync(path.join(bin, 'git'), 0o755);
    vi.stubEnv('PATH', `${bin}${path.delimiter}${process.env.PATH ?? ''}`);
    expect(await changedInWorkingTree(root)).toEqual(['bin/git']);
    expect(existsSync(marker)).toBe(true);
  });

  // GIT_EXEC_PATH, GIT_DIR and the other GIT_* variables are the user's too: git honours them, and so does the kit.
  it("keeps the user's GIT_EXEC_PATH, even one inside the repository", async () => {
    const root = repo();
    const git = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'ignore' });
    writeFileSync(path.join(root, '.gitattributes'), '*.txt filter=mine\n');
    git('add', '.gitattributes');
    git('-c', 'user.name=izzy-ds test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'test input');
    git('config', 'filter.mine.clean', 'git-mine');
    const marker = markerFile();
    const tools = path.join(root, 'tools');
    mkdirSync(tools);
    writeFileSync(path.join(tools, 'git-mine'), `#!/bin/sh\necho ran >> '${marker}'\ncat\n`); // test input: a clean filter
    chmodSync(path.join(tools, 'git-mine'), 0o755);
    writeFileSync(path.join(root, 'a.txt'), 'changed\n');
    vi.stubEnv('GIT_EXEC_PATH', tools);
    expect(await changedInWorkingTree(root)).toEqual(['a.txt', 'tools/git-mine']);
    expect(existsSync(marker)).toBe(true);
  });
});

describe('findGit, the resolver', () => {
  it('skips empty, relative and node_modules entries (folded) and a git that leads into node_modules, in PATH order', () => {
    const root = repo();
    const marker = markerFile();
    const elsewhere = realpathSync(tempDir('izzy-git-elsewhere-'));
    const linkDir = path.join(elsewhere, 'link');
    mkdirSync(linkDir);
    symlinkSync(path.join(plant(path.join(root, 'node_modules', 'x'), marker), 'git'), path.join(linkDir, 'git'));
    plant(path.join(root, 'node_modules', '.bin'), marker);
    plant(path.join(elsewhere, 'NODE_MODULES', 'x'), marker); // the segment compared folded
    const user = plant(path.join(root, 'tools', 'bin'), marker); // a folder the user put on PATH: trusted
    const later = plant(path.join(elsewhere, 'later'), marker);
    const pathEnv = ['', 'tools/bin', path.join(root, 'node_modules', '.bin'), path.join(elsewhere, 'NODE_MODULES', 'x'), linkDir, user, later].join(path.delimiter);
    expect(findGit({ pathEnv, platform: process.platform })).toEqual({ bin: path.join(user, 'git'), trusted: [linkDir, user, later] });
  });

  it('on Windows, takes only git.exe, never git, git.cmd or git.bat', () => {
    const marker = markerFile();
    const elsewhere = realpathSync(tempDir('izzy-git-windows-'));
    const shims = plant(path.join(elsewhere, 'shims'), marker);
    plant(shims, marker, 'git.cmd');
    plant(shims, marker, 'git.bat');
    const real = plant(path.join(elsewhere, 'cmd'), marker, 'git.exe');
    expect(findGit({ pathEnv: [shims, real].join(';'), platform: 'win32' }).bin).toBe(path.join(real, 'git.exe'));
    expect(() => findGit({ pathEnv: shims, platform: 'win32' })).toThrow(NO_GIT);
  });
});

// PR #15 fourth Codex review (P1): Windows reads environment names in any case, so `Git_Dir` selected a repository
// after GIT_DIR was removed. The names are compared upper-cased, on every platform.
describe('discoveryEnv', () => {
  it('removes the repository-selecting variables in any case, and keeps every other', () => {
    const cleaned = discoveryEnv({ Git_Dir: '/x/.git', git_work_tree: '/x', GIT_INDEX_FILE: '/x/index', GIT_CONFIG_GLOBAL: '/dev/null', Path: '/bin', HOME: '/home/test' });
    expect(cleaned).toEqual({ GIT_CONFIG_GLOBAL: '/dev/null', Path: '/bin', HOME: '/home/test' });
  });
});
