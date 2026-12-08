// Codex re-check 4 T1-8. Invariant: every folder above the checkout that is a work tree sharing its git common dir
// encloses it (a linked worktree nested in another linked worktree of the repo), plus the main checkout.
// Real git; every repo here is a test input.
import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { enclosingCheckouts } from '../../src/lifecycle/user-dir.js';
import { git, isolateGit } from '../support/git.js';
import { tempDir } from '../helpers/temp.js';

beforeEach(() => isolateGit());

describe('enclosing checkouts of a worktree nested in a worktree (T1-8)', () => {
  it('names the physical parent worktree and the main checkout', async () => {
    const base = fs.realpathSync.native(tempDir('izzy-ds-t18-'));
    const main = path.join(base, 'main');
    fs.mkdirSync(main);
    git(main, 'init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(main, 'README.md'), 'test input\n');
    git(main, 'add', '-A');
    git(main, 'commit', '-q', '-m', 'init');
    const w1 = path.join(base, 'w1');
    git(main, 'worktree', 'add', '-q', '-b', 'one', w1);
    const w2 = path.join(w1, 'inner', 'w2');
    git(main, 'worktree', 'add', '-q', '-b', 'two', w2);
    const got = await enclosingCheckouts(w2);
    expect(got).toEqual([w2, w1, main]);
  });
});
