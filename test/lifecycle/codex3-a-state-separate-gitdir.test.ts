// Codex re-check 3 S1-2. Invariant under test: a folder above the project encloses it when the project's git dir lies
// inside that folder's git administration dir, however the folder holds it (a `.git` folder, or a `.git` file naming
// it). Checked over real superprojects of every shape: a plain one, one made with `git init --separate-git-dir`, and one
// that is itself a linked worktree of another checkout. Every repo here is a test input.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { assertStateDirOutside } from '../../src/lifecycle/user-dir.js';
import { git, isolateGit } from '../support/git.js';
import { tempDir } from '../helpers/temp.js';
import { limit } from '../helpers/limits.js';

const INSIDE = /is inside the checkout .*; run izzy-ds with XDG_CONFIG_HOME set to a folder outside it/;
beforeEach(() => isolateGit());
afterEach(() => vi.unstubAllEnvs());

function commitAll(dir: string): void {
  fs.writeFileSync(path.join(dir, 'README.md'), 'test input\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'init');
}
// the superproject at `top`, made the way `shape` says; returns it
function superproject(base: string, shape: string): string {
  const top = path.join(base, 'super');
  if (shape === 'git folder') {
    fs.mkdirSync(top);
    git(top, 'init', '-q', '-b', 'main');
    commitAll(top);
  } else if (shape === 'separate git dir') {
    fs.mkdirSync(path.join(base, 'admin'));
    git(base, 'init', '-q', '-b', 'main', '--separate-git-dir', path.join(base, 'admin', 'super.git'), top);
    commitAll(top);
  } else {
    const main = path.join(base, 'main');
    fs.mkdirSync(main);
    git(main, 'init', '-q', '-b', 'main');
    commitAll(main);
    git(main, 'worktree', 'add', '-q', '-b', 'side', top);
  }
  return top;
}

describe('a per-user folder in any enclosing superproject is refused (S1-2)', { timeout: limit(60_000) }, () => {
  for (const shape of ['git folder', 'separate git dir', 'linked worktree']) {
    it.skipIf(process.platform === 'win32')(`superproject with a ${shape}: refused inside it, accepted outside`, async () => {
      const base = fs.realpathSync.native(tempDir('izzy-ds-c3a-sep-'));
      const source = path.join(base, 'source');
      fs.mkdirSync(source);
      git(source, 'init', '-q', '-b', 'main');
      commitAll(source);
      const top = superproject(base, shape);
      git(top, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', source, 'libs/ds');
      const project = path.join(top, 'libs', 'ds');
      expect(fs.lstatSync(path.join(top, '.git')).isFile()).toBe(shape !== 'git folder');
      await expect(assertStateDirOutside(project, { XDG_CONFIG_HOME: path.join(top, 'ci', '.config') })).rejects.toThrow(INSIDE);
      await expect(assertStateDirOutside(project, { XDG_CONFIG_HOME: path.join(base, 'elsewhere', '.config') })).resolves.toBeUndefined();
    });
  }
});

describe('a linked worktree beside its main checkout (S1-2, S1-5: one rule, enclosingCheckouts)', { timeout: limit(60_000) }, () => {
  it.skipIf(process.platform === 'win32')('refuses a per-user folder in the main checkout, which its commondir names', async () => {
    const base = fs.realpathSync.native(tempDir('izzy-ds-c3a-sep-'));
    const main = path.join(base, 'main');
    fs.mkdirSync(main);
    git(main, 'init', '-q', '-b', 'main');
    commitAll(main);
    git(main, 'worktree', 'add', '-q', '-b', 'side', path.join(base, 'side'));
    await expect(assertStateDirOutside(path.join(base, 'side'), { XDG_CONFIG_HOME: path.join(main, 'ci', '.config') })).rejects.toThrow(INSIDE);
    await expect(assertStateDirOutside(path.join(base, 'side'), { XDG_CONFIG_HOME: path.join(base, 'elsewhere', '.config') })).resolves.toBeUndefined();
  });
});
