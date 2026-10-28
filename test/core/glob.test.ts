// File names and contents in this suite are test inputs. /etc/hosts is read only by name, never opened.
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { expandRepoGlobs } from '../../src/core/glob.js';

const noSymlinks = process.platform === 'win32'; // creating symlinks needs elevated rights on Windows

let tmp: string; // per-test scratch dir; `root` and everything "outside" it live here
let root: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'izzy-ds-glob-'));
  root = path.join(tmp, 'root');
  fs.mkdirSync(root);
});
afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

// Creates each repo-relative file under `base` (default `root`) with a one-line body.
const files = (rels: string[], base = root) => {
  for (const rel of rels) {
    fs.mkdirSync(path.dirname(path.join(base, rel)), { recursive: true });
    fs.writeFileSync(path.join(base, rel), 'x\n');
  }
};

// Runs `fn` while every fs.promises.readdir call is recorded: the directories the walk entered.
async function recordingReaddir(fn: () => Promise<void>): Promise<string[]> {
  const fsp = fs.promises as unknown as { readdir: (p: string, ...rest: unknown[]) => Promise<unknown> };
  const real = fsp.readdir;
  const seen: string[] = [];
  fsp.readdir = async (p, ...rest) => {
    seen.push(String(p));
    return real(p, ...rest);
  };
  syncBuiltinESMExports();
  try {
    await fn();
  } finally {
    fsp.readdir = real;
    syncBuiltinESMExports();
  }
  return seen;
}

describe('expandRepoGlobs', () => {
  it('finds paths with a dot segment when a glob names them', async () => {
    files(['.storybook/main.ts', '.storybook/sub/preview.tsx', '.env', 'src/.hidden/b.css', 'src/a.css']);
    expect(await expandRepoGlobs(root, ['.storybook/**'])).toEqual(['.storybook/main.ts', '.storybook/sub/preview.tsx']);
    expect(await expandRepoGlobs(root, ['.env'])).toEqual(['.env']);
    expect(await expandRepoGlobs(root, ['src/.hidden/*.css'])).toEqual(['src/.hidden/b.css']);
    // a wildcard doesn't match a dot segment it doesn't name, as with fs.glob
    expect(await expandRepoGlobs(root, ['src/**/*.css'])).toEqual(['src/a.css']);
  });

  it.skipIf(!fs.existsSync('/etc/hosts'))('returns only in-repo matches for a glob with an absolute alternative', async () => {
    files(['src/hosts']);
    const dirs = await recordingReaddir(async () => {
      expect(await expandRepoGlobs(root, ['{/etc,src}/hosts', '/etc/*', '../*/**'])).toEqual(['src/hosts']);
    });
    expect(dirs.length).toBeGreaterThan(0);
    for (const d of dirs) expect(path.relative(root, d).startsWith('..'), d).toBe(false);
  });

  it.skipIf(noSymlinks)('never enters a symlinked directory, inside or pointing outside', async () => {
    files(['in/secret.txt'], path.join(tmp, 'outside'));
    files(['real/a.txt']);
    fs.symlinkSync(path.join(tmp, 'outside'), path.join(root, 'out'));
    fs.symlinkSync('real', path.join(root, 'alias'));
    let result: string[] = [];
    const dirs = await recordingReaddir(async () => {
      result = await expandRepoGlobs(root, ['**', 'out/**', 'alias/**', '**/*.txt']);
    });
    expect(result).toEqual(['real/a.txt']);
    const entered = dirs.map((d) => path.relative(root, d).split(path.sep).join('/')).sort();
    expect(entered).toEqual(['', 'real']);
  });

  it('keeps regular files only: no directories, no symlinks', async () => {
    files(['d/f.txt']);
    fs.mkdirSync(path.join(root, 'empty'));
    if (!noSymlinks) fs.symlinkSync('d/f.txt', path.join(root, 'link.txt'));
    expect(await expandRepoGlobs(root, ['**', '*'])).toEqual(['d/f.txt']);
  });

  it('returns sorted, unique repo-relative POSIX paths', async () => {
    files(['z.css', 'b/a.css', 'a.css', 'B.css', 'b/0.css']);
    const got = await expandRepoGlobs(root, ['**/*.css', '*.css']);
    expect(got).toEqual(['B.css', 'a.css', 'b/0.css', 'b/a.css', 'z.css']);
    expect(got).toEqual([...got].sort());
  });

  it("always excludes node_modules (at any depth) and the root's .git, and also each exclude glob", async () => {
    files(['node_modules/m/i.js', 'node_modules/.bin/x.js', 'pkg/node_modules/x/y.js', '.git/hooks/h.js', 'dist/x.js',
      'src/a.js', 'src/.git/kept.js']);
    expect(await expandRepoGlobs(root, ['**/*.js'], ['dist/**'])).toEqual(['src/a.js']);
    expect(await expandRepoGlobs(root, ['**/node_modules/**', 'node_modules/.bin/*', '.git/**'])).toEqual([]);
    expect(await expandRepoGlobs(root, ['src/.git/*'])).toEqual(['src/.git/kept.js']); // only the root's .git
    // the excluded directories are not even read
    const dirs = await recordingReaddir(async () => {
      await expandRepoGlobs(root, ['**']);
    });
    const entered = dirs.map((d) => path.relative(root, d).split(path.sep).join('/'));
    expect(entered.filter((d) => d.split('/').includes('node_modules') || d === '.git' || d.startsWith('.git/'))).toEqual([]);
  });

  it("leaves out the root's .git when it is a file, as in a git worktree", async () => {
    files(['.git', '.env', 'src/.git']);
    expect(await expandRepoGlobs(root, ['.git', '.*', '**/.git'])).toEqual(['.env', 'src/.git']);
  });

  it('returns [] for a root that does not exist', async () => {
    expect(await expandRepoGlobs(path.join(tmp, 'missing'), ['**'])).toEqual([]);
  });
});
