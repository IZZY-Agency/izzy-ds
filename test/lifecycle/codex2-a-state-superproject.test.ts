// Codex re-check of PR #21, R1-4: the check that izzy-ds's per-user folder lies outside the checkout stopped at the nearest
// `.git` entry, so a project inside a submodule accepted a per-user folder in the superproject, where the superproject's
// own files could stand in for its records. Every enclosing checkout counts now: the submodule's, and the superproject its
// `.git` file links to. A folder above that merely holds an unrelated repository doesn't. Every repo here is a test input.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { assertStateDirOutside } from '../../src/lifecycle/user-dir.js';
import { git, initRepo, isolateGit } from '../support/git.js';
import { tempDir } from '../helpers/temp.js';
import { limit } from '../helpers/limits.js';

const INSIDE = /is inside the checkout .*; run izzy-ds with XDG_CONFIG_HOME set to a folder outside it/;

// a repository with one committed file
function repoAt(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'README.md'), 'test input\n');
  initRepo(dir);
}
beforeEach(() => isolateGit());
afterEach(() => vi.unstubAllEnvs());

describe('every checkout that holds the project counts (R1-4)', { timeout: limit(60_000) }, () => {
  it.skipIf(process.platform === 'win32')('refuses a per-user folder in the superproject of a real submodule', () => {
    const base = fs.realpathSync.native(tempDir('izzy-ds-codex2-a-super-'));
    const source = path.join(base, 'source');
    repoAt(source);
    const top = path.join(base, 'super');
    repoAt(top);
    git(top, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', source, 'libs/ds');
    const project = path.join(top, 'libs', 'ds');
    expect(fs.lstatSync(path.join(project, '.git')).isFile()).toBe(true); // a real submodule: its .git is a file
    return Promise.all([
      expect(assertStateDirOutside(project, { XDG_CONFIG_HOME: path.join(top, 'ci', '.config') })).rejects.toThrow(INSIDE),
      expect(assertStateDirOutside(project, { XDG_CONFIG_HOME: path.join(base, 'elsewhere', '.config') })).resolves.toBeUndefined(),
    ]);
  });

  it.skipIf(process.platform === 'win32')('refuses a per-user folder in the main checkout of a linked worktree inside it', async () => {
    const base = fs.realpathSync.native(tempDir('izzy-ds-codex2-a-worktree-'));
    const top = path.join(base, 'main');
    repoAt(top);
    git(top, 'worktree', 'add', '-q', '-b', 'side', path.join(top, '.worktrees', 'side'));
    const project = path.join(top, '.worktrees', 'side');
    await expect(assertStateDirOutside(project, { XDG_CONFIG_HOME: path.join(top, 'ci', '.config') })).rejects.toThrow(INSIDE);
  });

  it.skipIf(process.platform === 'win32')('does not count a repository above that nothing links the checkout to', async () => {
    const base = fs.realpathSync.native(tempDir('izzy-ds-codex2-a-dotfiles-'));
    repoAt(base); // a dotfiles repository at HOME (test input)
    const project = path.join(base, 'code', 'app');
    repoAt(project);
    await expect(assertStateDirOutside(project, { XDG_CONFIG_HOME: path.join(base, '.config') })).resolves.toBeUndefined();
  });
});
