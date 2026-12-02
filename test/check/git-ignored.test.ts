// ignoredBy (src/check/git.ts): which of a list of paths git ignores, each with the rule that does, through the hardened
// runner (`git check-ignore -v -z --stdin`). Every repository, ignore file and path here is a test input.
import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { ignoredBy } from '../../src/check/git.js';
import { tempDir } from '../helpers/temp.js';
import { git, isolateGit } from '../support/git.js';

beforeEach(() => isolateGit());

function repo(files: Record<string, string>): string {
  const root = fs.realpathSync.native(tempDir('izzy-ds-ignored-'));
  git(root, 'init', '-q', '-b', 'main');
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
  return root;
}

describe('ignoredBy', () => {
  it('names each ignored path with the file, line and pattern of the rule, and leaves the rest out', async () => {
    const root = repo({ '.gitignore': '# test input\nnode_modules\n*-dist/\n' });
    const got = await ignoredBy(root, ['tokens-dist/registry.json', 'tokens-dist/css/tokens.css', 'DESIGN.md']);
    expect(got).toEqual(
      new Map([
        ['tokens-dist/registry.json', { source: '.gitignore', line: 3, pattern: '*-dist/' }],
        ['tokens-dist/css/tokens.css', { source: '.gitignore', line: 3, pattern: '*-dist/' }],
      ]),
    );
  });

  it('a path a negated rule keeps is not ignored, nor one git tracks', async () => {
    const root = repo({ '.gitignore': '*.json\n!keep.json\n', 'tracked.json': '{}\n' });
    git(root, 'add', '-f', 'tracked.json');
    expect(await ignoredBy(root, ['keep.json', 'tracked.json', 'other.json'])).toEqual(new Map([['other.json', { source: '.gitignore', line: 1, pattern: '*.json' }]]));
  });

  it("reads .git/info/exclude and a nested .gitignore, and a root below the work tree's top", async () => {
    const root = repo({ 'site/.gitignore': 'tokens-dist\n', '.git/info/exclude': 'DESIGN.md\n' });
    const site = path.join(root, 'site');
    expect(await ignoredBy(site, ['tokens-dist/registry.json', 'DESIGN.md', 'specs/index.md'])).toEqual(
      new Map([
        ['tokens-dist/registry.json', { source: 'site/.gitignore', line: 1, pattern: 'tokens-dist' }],
        ['DESIGN.md', { source: '.git/info/exclude', line: 1, pattern: 'DESIGN.md' }],
      ]),
    );
  });

  it('none ignored: an empty map; no paths: no git call', async () => {
    const root = repo({ '.gitignore': 'node_modules\n' });
    expect(await ignoredBy(root, ['tokens-dist/registry.json'])).toEqual(new Map());
    expect(await ignoredBy(path.join(root, 'nowhere'), [])).toEqual(new Map());
  });

  it('outside a git work tree: null, nothing is ignored there', async () => {
    const root = fs.realpathSync.native(tempDir('izzy-ds-no-repo-'));
    fs.writeFileSync(path.join(root, '.gitignore'), '*-dist/\n'); // test input: no repository reads it
    expect(await ignoredBy(root, ['tokens-dist/registry.json'])).toBeNull();
  });

  it('a path with a newline or a tab is asked and answered whole', async () => {
    const root = repo({ '.gitignore': 'a*\n' });
    expect(await ignoredBy(root, ['a\nb.json', 'a\tc.json', 'b.json'])).toEqual(
      new Map([
        ['a\nb.json', { source: '.gitignore', line: 1, pattern: 'a*' }],
        ['a\tc.json', { source: '.gitignore', line: 1, pattern: 'a*' }],
      ]),
    );
  });

  it("a GitError inside a work tree git can't read, never a silent 'none'", async () => {
    const root = repo({ '.gitignore': '*-dist/\n' });
    fs.writeFileSync(path.join(root, '.git/index'), 'not an index (test input)\n');
    await expect(ignoredBy(root, ['tokens-dist/registry.json'])).rejects.toThrow(/index/);
  });
});
