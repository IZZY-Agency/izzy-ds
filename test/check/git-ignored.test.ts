// ignoredBy (src/check/git.ts): which of a list of paths git ignores, each with the rule that does, through the hardened
// runner (`git check-ignore -v -z --stdin`). Every repository, ignore file and path here is a test input.
import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { GitError, ignoredBy } from '../../src/check/git.js';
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

  // Review 1 H02. Invariant: the answer for a path is about that literal path. git reads check-ignore's inputs as
  // pathspecs when it looks in the index, so a tracked `i18n/a/en-XA.json` used to hide the ignored, untracked literal
  // `i18n/[app]/en-XA.json` (LEDGER/review1/probe/h02-git.txt).
  it('a tracked path a glob in the asked path would match never hides that literal path', async () => {
    const root = repo({ '.gitignore': 'en-XA.json\n', 'i18n/a/en-XA.json': '{}\n', 'i18n/[app]/en-XA.json': '{}\n' });
    git(root, 'add', '-f', 'i18n/a/en-XA.json');
    expect(await ignoredBy(root, ['i18n/[app]/en-XA.json', 'i18n/a/en-XA.json', 'i18n/*/en-XA.json'])).toEqual(
      new Map([
        ['i18n/[app]/en-XA.json', { source: '.gitignore', line: 1, pattern: 'en-XA.json' }],
        ['i18n/*/en-XA.json', { source: '.gitignore', line: 1, pattern: 'en-XA.json' }],
      ]),
    );
  });

  it('a path that starts with a colon is that path, not pathspec magic', async () => {
    const root = repo({ '.gitignore': ':top.json\n' });
    expect(await ignoredBy(root, [':top.json', ':(top)x.json'])).toEqual(new Map([[':top.json', { source: '.gitignore', line: 1, pattern: ':top.json' }]]));
  });

  // Review 1 H04. Invariant: inside a repository a git izzy-ds can't find is a GitError the caller reports, never
  // "nothing is ignored"; outside one the answer stays null.
  describe('with no git izzy-ds runs (PATH holds none)', () => {
    let saved: string | undefined;
    beforeEach(() => {
      saved = process.env.PATH;
    });
    const noGit = () => {
      process.env.PATH = fs.realpathSync.native(tempDir('izzy-ds-no-git-path-')); // an empty folder: no git on PATH (test input)
    };
    const restore = () => {
      process.env.PATH = saved;
    };

    it('inside a repository: a GitError, never a silent "none"', async () => {
      const root = repo({ '.gitignore': '*-dist/\n' });
      noGit();
      try {
        await expect(ignoredBy(root, ['tokens-dist/registry.json'])).rejects.toBeInstanceOf(GitError);
      } finally {
        restore();
      }
    });

    it('outside a repository: null', async () => {
      const root = fs.realpathSync.native(tempDir('izzy-ds-no-repo-'));
      noGit();
      try {
        expect(await ignoredBy(root, ['tokens-dist/registry.json'])).toBeNull();
      } finally {
        restore();
      }
    });
  });
});
