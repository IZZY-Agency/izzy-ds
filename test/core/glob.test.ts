// File names and contents in this suite are test inputs. /etc/hosts is read only by name, never opened.
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isCI } from '../../src/core/env.js';
import { expandRepoGlobs } from '../../src/core/glob.js';
import { logCost, measured } from '../helpers/cpu.js';
import { tempDir } from '../helpers/temp.js';

const noSymlinks = process.platform === 'win32'; // creating symlinks needs elevated rights on Windows

let tmp: string; // per-test scratch dir; `root` and everything "outside" it live here
let root: string;
beforeEach(() => {
  tmp = tempDir('izzy-ds-glob-');
  root = path.join(tmp, 'root');
  fs.mkdirSync(root);
});
// The 20k-file test's tree takes this hook past vitest's 10 s default under a loaded full suite (fix1c: the test's CPU was
// 156.5 ms, its hook timed out); removing files is not code under test, so the hook gets the test's own hang guard.
afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
}, 300_000);

// Creates each repo-relative file under `base` (default `root`) with a one-line body.
const files = (rels: string[], base = root) => {
  for (const rel of rels) {
    fs.mkdirSync(path.dirname(path.join(base, rel)), { recursive: true });
    fs.writeFileSync(path.join(base, rel), 'x\n');
  }
};

// Runs `fn` while every call of fs.promises.<name> is recorded, by its first argument.
async function recording(name: 'readdir' | 'realpath', fn: () => Promise<void>): Promise<string[]> {
  const fsp = fs.promises as unknown as Record<string, (p: string, ...rest: unknown[]) => Promise<unknown>>;
  const real = fsp[name]!;
  const seen: string[] = [];
  fsp[name] = async (p, ...rest) => {
    seen.push(String(p));
    return real(p, ...rest);
  };
  syncBuiltinESMExports();
  try {
    await fn();
  } finally {
    fsp[name] = real;
    syncBuiltinESMExports();
  }
  return seen;
}
// The directories the walk read during `fn`, repo-relative ('' for the root).
const recordingReaddir = async (fn: () => Promise<void>) =>
  (await recording('readdir', fn)).map((d) => path.relative(root, d).split(path.sep).join('/'));
const asUser = process.platform !== 'win32' && process.getuid?.() !== 0; // chmod 000 keeps a non-root user out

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
    for (const d of dirs) expect(d.startsWith('..') || path.isAbsolute(d), d).toBe(false);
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
    expect(dirs.sort()).toEqual(['', 'real']);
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
    expect(dirs.filter((d) => d.split('/').includes('node_modules') || d === '.git' || d.startsWith('.git/'))).toEqual([]);
  });

  it("leaves out the root's .git when it is a file, as in a git worktree", async () => {
    files(['.git', '.env', 'src/.git']);
    expect(await expandRepoGlobs(root, ['.git', '.*', '**/.git'])).toEqual(['.env', 'src/.git']);
  });

  it("walks each glob from its literal start, once per start, and the start's ancestors are only listed", async () => {
    files(['src/components/A/a.tsx', 'src/components/A/a.css', 'src/other/b.tsx', 'lib/c.tsx', 'top.tsx']);
    let dirs = await recordingReaddir(async () => {
      expect(await expandRepoGlobs(root, ['src/components/**/*.tsx'])).toEqual(['src/components/A/a.tsx']);
    });
    expect(dirs.sort()).toEqual(['', 'src', 'src/components', 'src/components/A']);
    dirs = await recordingReaddir(async () => {
      expect(await expandRepoGlobs(root, ['src/**/*.tsx', 'src/components/**/*.css', 'src/components/A/*'])).toEqual([
        'src/components/A/a.css', 'src/components/A/a.tsx', 'src/other/b.tsx']);
    });
    expect(dirs.sort()).toEqual(['', 'src', 'src/components', 'src/components/A', 'src/other']); // each read once
    // a literal start segment matches exactly, as path.posix.matchesGlob matches literal segments
    expect(await expandRepoGlobs(root, ['SRC/**/*.tsx'])).toEqual([]);
  });

  it('never enters a directory an exclude names as <literal>/**, and checks other excludes per file', async () => {
    files(['src/a.ts', 'src/gen/g.ts', 'dist/d.ts', 'src/b.test.ts']);
    const dirs = await recordingReaddir(async () => {
      expect(await expandRepoGlobs(root, ['**/*.ts'], ['dist/**', 'src/gen/**', '**/*.test.ts'])).toEqual(['src/a.ts']);
    });
    expect(dirs.sort()).toEqual(['', 'src']);
    // a <literal>/** exclude removes the whole folder, dot entries included, though matchesGlob alone would keep them
    files(['dist/.cache/x.ts']);
    expect(path.posix.matchesGlob('dist/.cache/x.ts', 'dist/**')).toBe(false);
    expect(await expandRepoGlobs(root, ['**/*.ts', 'dist/.cache/*'], ['dist/**'])).toEqual(['src/a.ts', 'src/b.test.ts', 'src/gen/g.ts']);
  });

  it('resolves each start directory once, not each file', async () => {
    files(Array.from({ length: 50 }, (_, i) => `src/f${i}.ts`)); // test inputs
    const real = await recording('realpath', async () => {
      expect(await expandRepoGlobs(root, ['src/*.ts'])).toHaveLength(50);
    });
    expect(real.length).toBeLessThanOrEqual(2);
  });

  it.skipIf(!asUser)('skips an unreadable directory below a start, and throws for a start that cannot be read', async () => {
    files(['src/a.ts', 'src/locked/b.ts']);
    fs.chmodSync(path.join(root, 'src', 'locked'), 0o000);
    try {
      expect(await expandRepoGlobs(root, ['src/**/*.ts'])).toEqual(['src/a.ts']);
      const err = await expandRepoGlobs(root, ['src/locked/**']).then(() => undefined, (e: unknown) => e);
      expect((err as NodeJS.ErrnoException).code).toBe('EACCES');
    } finally {
      fs.chmodSync(path.join(root, 'src', 'locked'), 0o755);
    }
  });

  it.skipIf(!asUser)('throws for an unreadable start nested inside another start', async () => {
    files(['src/a.ts', 'src/locked/b.ts']);
    fs.chmodSync(path.join(root, 'src', 'locked'), 0o000);
    try {
      const err = await expandRepoGlobs(root, ['src/**', 'src/locked/**']).then(() => undefined, (e: unknown) => e);
      expect((err as NodeJS.ErrnoException).code).toBe('EACCES');
    } finally {
      fs.chmodSync(path.join(root, 'src', 'locked'), 0o755);
    }
  });

  it('agrees with path.posix.matchesGlob on brace groups the suffix test must not judge', async () => {
    // test inputs: file names with literal braces, which POSIX file systems allow
    const names = ['a{b}', 'ab', 'x.{ts}', 'x.ts', 'x.tsx', 'x{a,b}', 'xa', 'xb'];
    files(names);
    for (const g of ['a{b}', 'x.{ts}', 'x.{ts,tsx}', 'x\\{a,b}', 'x{a,b}', 'x.{t{s,sx}}'])
      expect(await expandRepoGlobs(root, [g]), g).toEqual(names.filter((f) => path.posix.matchesGlob(f, g)).sort());
  });

  it('expands 10 globs over 20k files in under 2 s of CPU', { timeout: 300_000 }, async () => {
    // test inputs: a source tree shaped like a web app, with a generated folder the exclude prunes
    const rels: string[] = [];
    for (let c = 0; c < 200; c++)
      for (const f of [`C${c}.tsx`, `C${c}.stories.tsx`, `C${c}.css`, 'index.ts', 'C.test.ts']) rels.push(`src/components/C${c}/${f}`);
    for (let a = 0; a < 45; a++)
      for (let b = 0; b < 10; b++)
        for (let f = 0; f < 40; f++) rels.push(`src/features/f${a}/s${b}/file${f}.${['ts', 'tsx', 'css', 'json'][f % 4]}`);
    for (let d = 0; d < 1000; d++) rels.push(`dist/chunk${d}.js`);
    for (let l = 0; l < 40; l++) rels.push(`locales/l${l}.json`);
    files(rels);
    expect(rels.length).toBeGreaterThanOrEqual(20_000);
    const globs = ['src/**/*.{ts,tsx}', 'src/**/*.css', 'src/components/**/*.tsx', 'src/**/*.stories.{ts,tsx}',
      'src/i18n/**/*.json', 'locales/**/*.json', '**/*.swift', '**/src/main/**/*.kt', 'src/**/C1.stories.tsx',
      'src/**/C2.stories.tsx'];
    const m = await measured(() => expandRepoGlobs(root, globs, ['dist/**']));
    logCost('glob: 10 globs over 20k files', m);
    expect(m.value).toHaveLength(rels.length - 1000 - 4500); // everything but dist and the features' .json files
    // CPU time of this thread, not wall time: other processes and a busy disk stretch wall time by any amount
    // (test/helpers/cpu.ts). The test's timeout is the hang guard; making 20k files alone can take a minute under load.
    expect(m.cpu).toBeLessThan(isCI() ? 6000 : 2000);
  });

  it('returns [] for a root that does not exist', async () => {
    expect(await expandRepoGlobs(path.join(tmp, 'missing'), ['**'])).toEqual([]);
  });
});

describe('expandRepoGlobs: options.links', () => {
  it('lists the links the globs match, apart from the files, and follows none', async () => {
    const root = tempDir('izzy-glob-links-');
    fs.mkdirSync(path.join(root, 'src/real'), { recursive: true });
    fs.writeFileSync(path.join(root, 'src/real/A.swift'), '// test input\n');
    fs.symlinkSync('real/A.swift', path.join(root, 'src/B.swift'));
    fs.symlinkSync('real', path.join(root, 'src/dir.swift'));
    fs.symlinkSync('real/A.swift', path.join(root, 'src/Gen.swift'));
    const links: string[] = [];
    const files = await expandRepoGlobs(root, ['src/**/*.swift'], ['src/Gen.swift'], { links });
    expect(files).toEqual(['src/real/A.swift']);
    expect(links).toEqual(['src/B.swift', 'src/dir.swift']);
  });
});
