// Repos, files, file contents, branches, refs and environment values below are test inputs.
import { execFile, execFileSync } from 'node:child_process';
import { chmodSync, existsSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { changedInWorkingTree, changedSince, committedBytes, committedPath, GitError, trackedCacheFiles, trackedNodeModulesSync, untrackCommand, untrackWayOut, workTreeDesignMdFiles } from '../../src/check/git.js';
import { removeFileSafe } from '../../src/core/safe-fs.js';
import { git, initRepo, isolateGit } from '../support/git.js';
import { makeRepo, removeRepo, writeRepoFile } from '../support/repo.js';
import { tempDir } from '../helpers/temp.js';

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
  it("with PATH stubbed to '' (vi.stubEnv), changedInWorkingTree throws GitError 'git is not installed or not on PATH …'", async () => {
    const root = await gitRepo({ 'a.txt': 'a\n' });
    vi.stubEnv('PATH', '');
    const err = await thrown(changedInWorkingTree(root));
    expect(err).toBeInstanceOf(GitError);
    expect((err as Error).message).toBe(
      'git is not installed or not on PATH outside node_modules folders: izzy-ds never runs a git from one (npm and npx put node_modules/.bin first on PATH), nor from an empty or relative PATH entry; install git, or put its folder on PATH',
    );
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
// anywhere in the work tree, listed from its top and matched on folded segments. An index entry added with
// update-index stands for what a checkout writes on a case-insensitive disk (APFS, NTFS): the index keeps the spelling
// it was given.
const index = (root: string, entry: string, file = 'a.txt') => {
  const blob = git(root, 'hash-object', '-w', file).trim();
  git(root, 'update-index', '--add', '--cacheinfo', `100644,${blob},${entry}`);
};

// The kit spawns git by the absolute path findGit resolves (PR #15), never a bare `git`
const kitGit = (cmd: unknown) => typeof cmd === 'string' && path.isAbsolute(cmd) && path.basename(cmd) === (process.platform === 'win32' ? 'git.exe' : 'git');

describe('trackedNodeModulesSync', () => {
  const listed = (root: string) => trackedNodeModulesSync(root)?.entries.map((e) => e.path);
  const lsFiles = () => vi.mocked(execFileSync).mock.calls.filter(([cmd, args]) => kitGit(cmd) && (args as string[]).includes('ls-files'));

  // PR #15, Plan 3 round 5 row 1: what a work tree no gitlink names, around the root, tracks under <a>/node_modules
  // for each folder a at or above the root inside it, and nothing beside them. Test inputs throughout.
  it('lists an enclosing work tree only under node_modules folders at or above the root, with its own top and way out', async () => {
    const outer = await gitRepo({ 'a.txt': 'a\n' });
    for (const rel of ['node_modules/a/i.js', 'packages/node_modules/b/i.js', 'other/node_modules/c/i.js', 'packages/app2/node_modules/d/i.js']) {
      await writeRepoFile(outer, rel, 'test input\n');
      git(outer, 'add', '-f', rel);
    }
    await writeRepoFile(outer, 'packages/app/README.md', '# test input\n');
    const root = path.join(realpathSync(outer), 'packages', 'app');
    initRepo(root); // its own repository, untracked in the outer one
    const got = trackedNodeModulesSync(root)!;
    expect(got.top).toBe(root);
    expect(got.entries).toEqual([
      { path: '../../node_modules/a/i.js', unlisted: false, enclosing: { top: realpathSync(outer), path: 'node_modules/a/i.js' } },
      { path: '../node_modules/b/i.js', unlisted: false, enclosing: { top: realpathSync(outer), path: 'packages/node_modules/b/i.js' } },
    ]);
    expect(committedPath(got.entries[1]!)).toBe(path.join(realpathSync(outer), 'packages/node_modules/b'));
    expect(untrackCommand(got.top, got.entries[1]!)).toBe(`git -C ${realpathSync(outer)} rm -r --cached packages/node_modules/b`);
  });

  // PR #15 fourth Codex review (P2): the ancestor check compared the index's spelling of an enclosing tree's path with
  // the root's real path before folding, so a folder the index spells in another case or normalisation than the disk
  // (APFS opens both) dropped out. Test inputs: the folder on disk and the index's spelling of it.
  it.each([
    ['another case', 'APP', 'app'],
    ['NFD on disk, NFC in the index', 'cafe\u0301', 'caf\u00e9'],
  ])('lists an enclosing entry above a root whose folder the index spells in %s', async (_, onDisk, inIndex) => {
    const outer = await gitRepo({ 'a.txt': 'a\n' });
    await writeRepoFile(outer, `${onDisk}/node_modules/evil/index.mjs`, 'test input\n');
    if (!existsSync(path.join(outer, inIndex))) return; // only a file system that folds the two opens both
    const blob = git(outer, 'hash-object', '-w', `${onDisk}/node_modules/evil/index.mjs`).trim();
    git(outer, 'update-index', '--add', '--cacheinfo', `100644,${blob},${inIndex}/node_modules/evil/index.mjs`);
    await writeRepoFile(outer, `${onDisk}/inner/README.md`, '# test input\n');
    const root = path.join(realpathSync(outer), onDisk, 'inner');
    initRepo(root); // its own repository, untracked in the outer one
    expect(trackedNodeModulesSync(root)?.entries.map((e) => e.enclosing?.path)).toEqual([`${inIndex}/node_modules/evil/index.mjs`]);
  });

  // PR #15 third Codex review (P1, row 5): the enclosing trees are found by plain discovery, whatever repository the
  // user's GIT_DIR and GIT_WORK_TREE select for the root's own listing.
  it('finds an enclosing work tree whatever GIT_DIR and GIT_WORK_TREE select', async () => {
    const outer = await gitRepo({ 'a.txt': 'a\n' });
    await writeRepoFile(outer, 'node_modules/a/i.js', 'test input\n');
    git(outer, 'add', '-f', 'node_modules/a/i.js');
    await writeRepoFile(outer, 'app/README.md', '# test input\n');
    const root = path.join(realpathSync(outer), 'app');
    initRepo(root); // its own repository, untracked in the outer one
    vi.stubEnv('GIT_DIR', path.join(root, '.git'));
    vi.stubEnv('GIT_WORK_TREE', root);
    expect(trackedNodeModulesSync(root)?.entries.map((e) => e.path)).toEqual(['../node_modules/a/i.js']);
  });

  it('counts a path when any of its segments folds to node_modules: another case, or U+017F (long s) for s', async () => {
    const root = await gitRepo({ 'a.txt': 'a\n' });
    for (const entry of ['node_module\u017f/evil/index.mjs', 'Node_Modules/x/index.mjs', 'node_modules/ok/index.mjs', 'src/node_modules.mjs', 'nodemodules/x.mjs']) index(root, entry);
    expect(listed(root)).toEqual(['Node_Modules/x/index.mjs', 'node_modules/ok/index.mjs', 'node_module\u017f/evil/index.mjs']);
  });

  it("lists the whole work tree from its top, relative to the top, whatever root below it asks", async () => {
    const top = await gitRepo({ 'a.txt': 'a\n', 'app/src/a.css': 'a\n' });
    git(top, 'config', 'core.ignorecase', 'true');
    for (const entry of ['APP/node_modules/cosmiconfig/index.mjs', 'app/node_modules/ok/index.mjs', 'node_modules/above/index.mjs', 'apps/node_modules/x/index.mjs']) index(top, entry);
    const all = ['APP/node_modules/cosmiconfig/index.mjs', 'app/node_modules/ok/index.mjs', 'apps/node_modules/x/index.mjs', 'node_modules/above/index.mjs'];
    expect(trackedNodeModulesSync(path.join(top, 'app'))?.top).toBe(realpathSync(top));
    expect(listed(path.join(top, 'app'))).toEqual(all);
    expect(listed(top)).toEqual(all);
  });

  it("lists a checked-out submodule's committed files, and those of one git no longer recurses into, through its own .git", async () => {
    const sub = await gitRepo({ 'node_modules/stylelint/index.mjs': 'x\n' });
    const top = await gitRepo({ 'a.txt': 'a\n' });
    git(top, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', sub, 'vendor/app');
    git(top, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', sub, 'node_modules/cosmiconfig');
    expect(listed(top)).toEqual([
      'node_modules/cosmiconfig',
      'node_modules/cosmiconfig/node_modules/stylelint/index.mjs',
      'vendor/app/node_modules/stylelint/index.mjs',
    ]);
    // .gitmodules without the submodule's entry (a pull request can commit one): git no longer counts it active and
    // lists only its gitlink, while its checkout stays on disk; its own .git lists what it commits
    git(top, 'config', '-f', '.gitmodules', '--remove-section', 'submodule.vendor/app');
    expect(trackedNodeModulesSync(top)?.entries).toEqual([
      { path: 'node_modules/cosmiconfig', unlisted: false },
      { path: 'node_modules/cosmiconfig/node_modules/stylelint/index.mjs', unlisted: false },
      { path: 'vendor/app/node_modules/stylelint/index.mjs', unlisted: false },
    ]);
  });

  it('asks git for one listing in a repo without submodules, and a second, recursive one only in a repo with one', async () => {
    const root = await gitRepo({ 'a.txt': 'a\n' });
    index(root, 'node_modules/x/index.mjs');
    expect(listed(root)).toEqual(['node_modules/x/index.mjs']);
    expect(lsFiles()).toHaveLength(1);
    const sub = await gitRepo({ 'b.txt': 'b\n' });
    git(root, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', sub, 'vendor');
    vi.mocked(execFileSync).mockClear();
    expect(listed(root)).toEqual(['node_modules/x/index.mjs']);
    expect(lsFiles().map(([, args]) => (args as string[]).includes('--recurse-submodules'))).toEqual([false, true]);
  });

  it("is null outside a git work tree", async () => {
    const root = await tracked({ 'a.txt': 'a\n' });
    vi.stubEnv('GIT_CEILING_DIRECTORIES', path.dirname(root)); // never find a repo above the temp dir
    expect(trackedNodeModulesSync(root)).toBeNull();
  });

  it('walks up to the outermost work tree: a root that is a submodule lists from its superproject', async () => {
    const sub = await gitRepo({ 'b.txt': 'b\n' });
    const top = await gitRepo({ 'a.txt': 'a\n' });
    git(top, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', sub, 'app');
    index(top, 'node_modules/above/index.mjs');
    const above = [{ path: 'node_modules/above/index.mjs', unlisted: false }];
    expect(trackedNodeModulesSync(path.join(top, 'app'))).toEqual({ top: realpathSync(top), entries: above, guard: { top: realpathSync(top), entries: above } });
  });

  it("lists an embedded repository through its own .git, under its folder; a gitlink it can't list covers its folder", async () => {
    const top = await gitRepo({ 'a.txt': 'a\n' });
    await writeRepoFile(top, 'vendor/emb/node_modules/a/index.mjs', 'x\n');
    await writeRepoFile(top, 'vendor/emb/README.md', 'r\n');
    initRepo(path.join(top, 'vendor/emb')); // test input: a folder holding its own repository, committing node_modules
    git(top, '-c', 'advice.addEmbeddedRepo=false', 'add', 'vendor/emb');
    git(top, 'update-index', '--add', '--cacheinfo', `160000,${'1'.repeat(40)},vendor/none`); // never checked out
    expect(trackedNodeModulesSync(top)?.entries).toEqual([
      { path: 'vendor/emb/node_modules/a/index.mjs', unlisted: false },
      { path: 'vendor/none', unlisted: true },
    ]);
  });

  // git before 2.36.0 refuses `ls-files --stage --recurse-submodules` (its ls-files.c dies "unsupported mode"; git
  // commit 290eada0ac9d, first in v2.36.0, added the combination). Test input: a `git` on PATH that answers as such a
  // git would, and hands every other call to the real one.
  describe.skipIf(process.platform === 'win32')('with a git too old to list submodule files', () => {
    const realGit = () => execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
    const stubGit = (version: string): string => {
      const dir = tempDir('izzy-git-stub-');
      cleanup.push(dir);
      writeFileSync(
        path.join(dir, 'git'),
        `#!/bin/sh\ncase " $* " in\n  *" --recurse-submodules "*) echo 'fatal: ls-files --recurse-submodules unsupported mode' >&2; exit 128;;\n  *" --version "*) echo 'git version ${version}'; exit 0;;\nesac\nexec '${realGit()}' "$@"\n`,
      );
      chmodSync(path.join(dir, 'git'), 0o755);
      return dir;
    };
    const withSubmodule = async (): Promise<string> => {
      const sub = await gitRepo({ 'b.txt': 'b\n' });
      const root = await gitRepo({ 'a.txt': 'a\n' });
      git(root, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', sub, 'vendor');
      return root;
    };

    it("says which git izzy-ds needs and which it found, not git's own refusal", async () => {
      const root = await withSubmodule();
      vi.stubEnv('PATH', `${stubGit('2.35.1')}${path.delimiter}${process.env.PATH ?? ''}`);
      let err: unknown;
      try {
        trackedNodeModulesSync(root);
      } catch (e) {
        err = e;
      }
      expect(err).toBeInstanceOf(GitError);
      expect((err as Error).message).toBe('izzy-ds needs git \u2265 2.36.0 to list submodule files (found 2.35.1)');
    });

    it('needs no recursive listing, so no new git, in a repo without submodules', async () => {
      const root = await gitRepo({ 'a.txt': 'a\n' });
      index(root, 'node_modules/x/index.mjs');
      vi.stubEnv('PATH', `${stubGit('2.35.1')}${path.delimiter}${process.env.PATH ?? ''}`);
      expect(listed(root)).toEqual(['node_modules/x/index.mjs']);
    });

    it("keeps git's own error when the git found is new enough", async () => {
      const root = await withSubmodule();
      vi.stubEnv('PATH', `${stubGit('2.56.0')}${path.delimiter}${process.env.PATH ?? ''}`);
      expect(() => trackedNodeModulesSync(root)).toThrow('fatal: ls-files --recurse-submodules unsupported mode');
    });
  });
});

// The working way out of a refusal: the command that takes a tracked entry out of the index of the work tree that
// tracks it (run anywhere: `:(top)` in the outermost one, `git -C <its real path>` in a submodule).
describe('untrackCommand', () => {
  it("names the outermost repository's node_modules folder, a submodule's own, and a gitlink git can't list", async () => {
    const sub = await gitRepo({ 'node_modules/s/index.mjs': 'x\n' });
    const top = await gitRepo({ 'a.txt': 'a\n' });
    git(top, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', sub, 'vendor/app');
    const real = realpathSync(top);
    expect(untrackCommand(real, { path: 'web/node_modules/x/index.mjs', unlisted: false })).toBe("git rm -r --cached ':(top)web/node_modules/x'");
    expect(untrackCommand(real, { path: 'node_modules/@scope/pkg/index.js', unlisted: false })).toBe("git rm -r --cached ':(top)node_modules/@scope/pkg'");
    expect(untrackCommand(real, { path: 'node_modules/cosmiconfig', unlisted: false })).toBe("git rm -r --cached ':(top)node_modules/cosmiconfig'");
    expect(untrackCommand(real, { path: 'vendor/app/node_modules/s/index.mjs', unlisted: false })).toBe('git -C vendor/app rm -r --cached node_modules/s');
    expect(untrackCommand(real, { path: 'vendor/none', unlisted: true })).toBe("git rm -r --cached ':(top)vendor/none'");
    expect(untrackCommand(real, { path: "it's/node_modules/x", unlisted: false })).toBe("git rm -r --cached ':(top)it'\\''s/node_modules/x'");
  });
});

// The way out a refusal names, one composition for every caller: the command, where to run it when that isn't the
// izzy-ds root, and the folder to delete, absolute unless the root is the top (a top-relative folder deleted from a root
// below the top, or from a submodule root, would be the wrong one).
describe('untrackWayOut', () => {
  it('names the place to run it, and the paths absolutely, when the izzy-ds root is not the top', async () => {
    const sub = await gitRepo({ 'node_modules/s/index.mjs': 'x\n' });
    const top = await gitRepo({ 'a.txt': 'a\n' });
    git(top, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', sub, 'vendor/app');
    const real = realpathSync(top);
    const app = path.join(real, 'vendor/app');
    const own = { path: 'node_modules/x/index.mjs', unlisted: false };
    expect(untrackWayOut(real, real, own)).toEqual({
      path: 'node_modules/x/index.mjs',
      folder: 'node_modules/x',
      text: "untrack it with git rm -r --cached ':(top)node_modules/x', then delete node_modules/x and reinstall your dependencies",
    });
    expect(untrackWayOut(real, app, own)).toEqual({
      path: path.join(real, 'node_modules/x/index.mjs'),
      folder: path.join(real, 'node_modules/x'),
      text: `untrack it with git rm -r --cached ':(top)node_modules/x' (in ${real}), then delete ${path.join(real, 'node_modules/x')} and reinstall your dependencies`,
    });
    // a submodule's own folder: its `git -C`, from the top
    const subEntry = { path: 'vendor/app/node_modules/s/index.mjs', unlisted: false };
    expect(untrackWayOut(real, real, subEntry).text).toBe('untrack it with git -C vendor/app rm -r --cached node_modules/s, then delete vendor/app/node_modules/s and reinstall your dependencies');
    expect(untrackWayOut(real, app, subEntry).text).toBe(
      `untrack it with git -C vendor/app rm -r --cached node_modules/s (in ${real}), then delete ${path.join(real, 'vendor/app/node_modules/s')} and reinstall your dependencies`,
    );
    // a gitlink git can't list, outside node_modules, delivers no bytes: untracked only, nothing deleted
    expect(untrackWayOut(real, real, { path: 'vendor/none', unlisted: true }).text).toBe("untrack it with git rm -r --cached ':(top)vendor/none'");
  });

  it("names no place for an enclosing work tree's command, which runs anywhere, and its paths absolutely", async () => {
    const outer = await gitRepo({ 'a.txt': 'a\n' });
    await writeRepoFile(outer, 'node_modules/a/i.js', 'test input\n');
    git(outer, 'add', '-f', 'node_modules/a/i.js');
    await writeRepoFile(outer, 'app/README.md', '# test input\n');
    const root = path.join(realpathSync(outer), 'app');
    initRepo(root); // its own repository, untracked in the outer one
    const got = trackedNodeModulesSync(root)!;
    const folder = path.join(realpathSync(outer), 'node_modules/a');
    expect(untrackWayOut(got.top, root, got.entries[0]!)).toEqual({
      path: path.join(realpathSync(outer), 'node_modules/a/i.js'),
      folder,
      text: `untrack it with git -C ${realpathSync(outer)} rm -r --cached node_modules/a, then delete ${folder} and reinstall your dependencies`,
    });
  });
});

// The rendered cache's trust check (spec §7.1): a committed cache entry could forge a pass, so the cache is ignored when
// git tracks any path under a `.izzy-ds/cache` at or below root. Listed from the work tree's top and matched on folded
// segments, as above.
describe('trackedCacheFiles', () => {
  it('counts a cache folder spelled with U+017F (long s), which a case-insensitive disk opens as .izzy-ds', async () => {
    const root = await gitRepo({ 'a.txt': 'a\n' });
    index(root, '.izzy-d\u017f/cache/rendered/x.json');
    index(root, '.izzy-ds/cachet/x.json');
    expect(await trackedCacheFiles(root)).toEqual(['.izzy-d\u017f/cache/rendered/x.json']);
  });

  it("lists a root's entries from the work tree's top, whatever case the index spells the root's folder in", async () => {
    const top = await gitRepo({ 'a.txt': 'a\n', 'site/a.css': 'a\n' });
    git(top, 'config', 'core.ignorecase', 'true');
    for (const entry of ['SITE/.izzy-ds/cache/rendered/x.json', 'site/packages/p/.IZZY-DS/Cache/y.json', '.izzy-ds/cache/above.json', 'sites/.izzy-ds/cache/z.json']) index(top, entry);
    expect(await trackedCacheFiles(path.join(top, 'site'))).toEqual(['.izzy-ds/cache/rendered/x.json', 'packages/p/.IZZY-DS/Cache/y.json']);
  });

  it('is null outside a git work tree', async () => {
    const root = await tracked({ 'a.txt': 'a\n' });
    vi.stubEnv('GIT_CEILING_DIRECTORIES', path.dirname(root));
    expect(await trackedCacheFiles(root)).toBeNull();
  });
});

// Every git the kit runs is hardened (PR #14 Codex round 3, P1): no transport at all, so nothing a repo configures (a
// promisor remote's lazy fetch, core.sshCommand) can run a command; no fsmonitor hook; no lazy fetch; no prompt. An
// empty GIT_ALLOW_PROTOCOL allows no transport over any protocol.<name>.allow (round 4, row 2).
describe('every kit git call', () => {
  const HARDENED = ['-c', 'protocol.allow=never', '-c', 'core.fsmonitor=false'];

  it('carries -c protocol.allow=never -c core.fsmonitor=false and GIT_NO_LAZY_FETCH=1, GIT_TERMINAL_PROMPT=0, GIT_ALLOW_PROTOCOL empty', async () => {
    const sub = await gitRepo({ 'node_modules/x/index.mjs': 'x\n' });
    const root = await gitRepo({ 'a.txt': 'a\n', 'DESIGN.md': '# test input\n' });
    git(root, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', sub, 'vendor');
    git(root, 'commit', '-q', '-m', 'test input');
    vi.mocked(execFile).mockClear();
    vi.mocked(execFileSync).mockClear();
    await changedInWorkingTree(root);
    await changedSince(root, 'main');
    await trackedCacheFiles(root);
    trackedNodeModulesSync(root); // with a submodule: the recursive listing too
    await committedBytes(root, 'DESIGN.md');
    await workTreeDesignMdFiles(root);
    const calls = [...vi.mocked(execFile).mock.calls, ...vi.mocked(execFileSync).mock.calls].filter(([cmd]) => kitGit(cmd));
    const argv = calls.map(([, args]) => args as string[]);
    expect(argv.some((a) => a.includes('--recurse-submodules'))).toBe(true);
    expect(argv.some((a) => a.includes('cat-file'))).toBe(true); // the HEAD blob, read with cat-file
    for (const [, args, options] of calls) {
      expect((args as string[]).slice(0, 4), JSON.stringify(args)).toEqual(HARDENED);
      const env = (options as { env?: NodeJS.ProcessEnv }).env ?? {};
      expect([env.GIT_NO_LAZY_FETCH, env.GIT_TERMINAL_PROMPT, env.GIT_ALLOW_PROTOCOL], JSON.stringify(args)).toEqual(['1', '0', '']);
    }
  });

  // A real partial clone (test input): HEAD's DESIGN.md blob is missing, its promisor remote speaks ssh, and
  // core.sshCommand is a script that leaves a marker. Reading HEAD must not fetch, so the script never runs.
  it.skipIf(process.platform === 'win32')("doesn't lazily fetch a missing HEAD blob, so a promisor's sshCommand never runs", async () => {
    const origin = await gitRepo({ 'DESIGN.md': '# the committed home: test input\n', 'a.txt': 'a\n' });
    git(origin, 'config', 'uploadpack.allowFilter', 'true');
    const clone = path.join(await tracked({}), 'clone');
    git(path.dirname(clone), '-c', 'protocol.file.allow=always', 'clone', '-q', '--no-checkout', '--filter=blob:none', `file://${origin}`, clone);
    const marker = path.join(path.dirname(clone), 'ssh-ran');
    const script = path.join(path.dirname(clone), 'ssh.sh');
    writeFileSync(script, `#!/bin/sh\necho ran > '${marker}'\nexit 1\n`);
    chmodSync(script, 0o755);
    git(clone, 'remote', 'set-url', 'origin', 'ssh://example.invalid/repo.git');
    git(clone, 'config', 'core.sshCommand', script);
    expect(await committedBytes(clone, 'DESIGN.md')).toBeNull(); // missing: the HEAD rule doesn't apply (fail closed)
    expect(existsSync(marker)).toBe(false);
  });

  // The same partial clone, its .git/config also allowing ssh by name: protocol.ssh.allow=always overrides
  // protocol.allow=never, so git with only that -c runs the sshCommand (the fixture is live). With lazy fetch forced on
  // (the runner's GIT_NO_LAZY_FETCH taken out, as an older git ignores it), the empty GIT_ALLOW_PROTOCOL still refuses
  // ssh, so the script never runs (round 4, row 2).
  it.skipIf(process.platform === 'win32')('refuses a transport that the repo allows by name, even when git would lazily fetch', async () => {
    const origin = await gitRepo({ 'DESIGN.md': '# the committed home: test input\n', 'a.txt': 'a\n' });
    git(origin, 'config', 'uploadpack.allowFilter', 'true');
    const clone = path.join(await tracked({}), 'clone');
    git(path.dirname(clone), '-c', 'protocol.file.allow=always', 'clone', '-q', '--no-checkout', '--filter=blob:none', `file://${origin}`, clone);
    const marker = path.join(path.dirname(clone), 'ssh-ran');
    const script = path.join(path.dirname(clone), 'ssh.sh');
    writeFileSync(script, `#!/bin/sh\necho ran > '${marker}'\nexit 1\n`);
    chmodSync(script, 0o755);
    git(clone, 'remote', 'set-url', 'origin', 'ssh://example.invalid/repo.git');
    git(clone, 'config', 'core.sshCommand', script);
    git(clone, 'config', 'protocol.ssh.allow', 'always');
    expect(() => git(clone, '-c', 'protocol.allow=never', 'cat-file', 'blob', 'HEAD:./DESIGN.md')).toThrow();
    expect(existsSync(marker)).toBe(true); // the fixture is live: protocol.allow=never alone lets the lazy fetch run it
    rmSync(marker);
    const actual = await vi.importActual<typeof import('node:child_process')>('node:child_process');
    vi.mocked(execFile).mockImplementationOnce(((file: string, args: readonly string[], options: { env: NodeJS.ProcessEnv }, done: never) => {
      const { GIT_NO_LAZY_FETCH: _, ...env } = options.env;
      return actual.execFile(file, args, { ...options, env }, done);
    }) as unknown as typeof execFile);
    expect(await committedBytes(clone, 'DESIGN.md')).toBeNull();
    const call = vi.mocked(execFile).mock.calls.find(([, args]) => (args as string[]).includes('cat-file'));
    expect((call?.[2] as { env: NodeJS.ProcessEnv }).env.GIT_NO_LAZY_FETCH).toBe('1'); // the runner's own; the stub took it out
    expect(existsSync(marker)).toBe(false);
  });
});
