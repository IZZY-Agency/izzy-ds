// The precondition of a test that scans the site's working tree (site-copy.ts). The repository is a test input.
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { tempDir } from '../helpers/temp.js';
import { git, initRepo, isolateGit } from './git.js';
import { workingTreeProblem } from './site-copy.js';

describe('workingTreeProblem', () => {
  beforeEach(isolateGit);
  afterEach(() => void vi.unstubAllEnvs());
  const repo = () => {
    const dir = tempDir('izzy-working-tree-');
    writeFileSync(path.join(dir, 'a.css'), 'a{margin-left:0}\n');
    initRepo(dir);
    return { dir, head: git(dir, 'rev-parse', 'HEAD').trim() };
  };

  it('is null at the commit with nothing changed', () => {
    const { dir, head } = repo();
    expect(workingTreeProblem(dir, head)).toBeNull();
  });

  it('names both commits when HEAD is another one', () => {
    const { dir, head } = repo();
    const wanted = '0'.repeat(40);
    expect(workingTreeProblem(dir, wanted)).toMatch(new RegExp(`HEAD at ${wanted}, and it is at ${head}: .*working tree`));
  });

  it.each([
    ['a changed file', 'a.css'],
    ['an untracked file', 'b.css'],
  ])('names %s at the right commit', (_what, file) => {
    const { dir, head } = repo();
    writeFileSync(path.join(dir, file), 'a{margin-left:1px}\n');
    expect(workingTreeProblem(dir, head)).toMatch(new RegExp(`no changed or untracked file, and it has 1 \\(${file}\\): .*working tree`));
  });
});
