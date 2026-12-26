// File names and contents in this suite are test inputs. /etc/hosts is read only by name, never opened.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isCI } from '../../src/core/env.js';
import { couldEndWith, couldReach, expandRepoGlobs, gapProblem, reachesBelow, takesFile, walkRepo, walkRepoWhole, WalkGapError, type RepoGap } from '../../src/core/glob.js';
import { logCost, measured } from '../helpers/cpu.js';
import { canRun, onMac } from '../helpers/mac-only.js';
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

  // review 1 of #255, finding 10: nothing after the unreadable start is read, so no later failure is thrown for it
  it.skipIf(!asUser)('throws at an unreadable start at once, before the next start is listed', async () => {
    files(['a/x.ts', 'b/deep/y.ts']);
    fs.chmodSync(path.join(root, 'a'), 0o000);
    try {
      let err: unknown;
      const dirs = await recordingReaddir(async () => {
        err = await expandRepoGlobs(root, ['a/**', 'b/**']).then(() => undefined, (e: unknown) => e);
      });
      expect((err as NodeJS.ErrnoException).code).toBe('EACCES');
      expect(dirs).toEqual(['', 'a']);
    } finally {
      fs.chmodSync(path.join(root, 'a'), 0o755);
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

// Issue #121: what the walk could not look at is part of its answer.
describe('walkRepo: gaps', () => {
  const unreadable = (p: string) => ({ path: p, kind: 'folder', why: 'unreadable', code: 'EACCES' });
  // Runs `fn` with these folders at chmod 000.
  const locked = async <T>(dirs: string[], fn: () => Promise<T>): Promise<T> => {
    for (const d of dirs) fs.chmodSync(path.join(root, d), 0o000);
    try {
      return await fn();
    } finally {
      for (const d of dirs.toReversed()) fs.chmodSync(path.join(root, d), 0o755);
    }
  };

  it('answers the files, the links and no gap for a tree it could read', async () => {
    files(['src/a.ts', 'src/b/c.ts', 'src/d.css']);
    if (!noSymlinks) fs.symlinkSync('a.ts', path.join(root, 'src/l.ts'));
    expect(await walkRepo(root, ['src/**/*.ts'])).toEqual({ files: ['src/a.ts', 'src/b/c.ts'], links: noSymlinks ? [] : ['src/l.ts'], gaps: [] });
    expect(await walkRepo(path.join(tmp, 'missing'), ['**'])).toEqual({ files: [], links: [], gaps: [] });
  });

  it.skipIf(!asUser)('names a folder below a start that it could not list, once, beside the files it found', async () => {
    files(['src/a.ts', 'src/locked/b.ts']);
    await locked(['src/locked'], async () => {
      expect(await walkRepo(root, ['src/**/*.ts', 'src/**/*.css', '**/*.ts'])).toEqual({ files: ['src/a.ts'], links: [], gaps: [unreadable('src/locked')] });
    });
  });

  it.skipIf(!asUser)('names a start folder, a nested start, a folder on the way to a start, and the root, and never throws', async () => {
    files(['src/a.ts', 'src/locked/b.ts', 'src/locked/deep/c.ts', 'lib/d.ts']);
    await locked(['src/locked'], async () => {
      expect(await walkRepo(root, ['src/locked/**', 'lib/*.ts'])).toEqual({ files: ['lib/d.ts'], links: [], gaps: [unreadable('src/locked')] });
      expect((await walkRepo(root, ['src/**', 'src/locked/**'])).gaps).toEqual([unreadable('src/locked')]);
      expect((await walkRepo(root, ['src/locked/deep/*.ts'])).gaps).toEqual([unreadable('src/locked')]);
    });
    await locked(['.'], async () => {
      expect(await walkRepo(root, ['src/**'])).toEqual({ files: [], links: [], gaps: [unreadable('.')] });
    });
  });

  it.skipIf(!asUser)('leaves out a folder no glob could match in, one an exclude takes out, and one it never enters', async () => {
    files(['src/a.ts', 'src/x/b.ts', 'src/gen/c.ts', 'src/.cache/d.ts', 'data/db/e', 'dist/f.ts', 'src/node_modules/g.ts', 'src/skip/h.ts']);
    const dirs = ['src/x', 'src/gen', 'src/.cache', 'data/db', 'dist', 'src/node_modules', 'src/skip'];
    await locked(dirs, async () => {
      const gapsOf = async (globs: string[], exclude: string[] = []) => (await walkRepo(root, globs, exclude, { skipNames: ['skip'] })).gaps.map((g) => g.path);
      expect(await gapsOf(['src/*.ts'])).toEqual([]);
      expect(await gapsOf(['src/**/*.ts'], ['src/gen/**'])).toEqual(['src/x']);
      expect(await gapsOf(['src/.cache/*.ts', 'src/{x,y}/*.ts'])).toEqual(['src/.cache', 'src/x']);
      // a root-wide glob could match in every folder of the project
      expect(await gapsOf(['**/*.ts'], ['dist/**'])).toEqual(['data/db', 'src/gen', 'src/x']);
    });
  });

  // review 1 of #255, finding 1: such an exclude takes files out one by one, and never a dotfile
  it.skipIf(!asUser)('an exclude that is no folder the walk prunes drops no gap: a file it would keep could be there', async () => {
    files(['src/a.ts', 'src/gen/.hidden.ts']);
    expect((await walkRepo(root, ['src/**/.hidden.ts'], ['src/*/**'])).files).toEqual(['src/gen/.hidden.ts']);
    await locked(['src/gen'], async () => {
      for (const ex of ['src/*/**', '**/gen/**', '**']) expect((await walkRepo(root, ['src/**/.hidden.ts'], [ex])).gaps, ex).toEqual([unreadable('src/gen')]);
      expect((await walkRepo(root, ['src/**/.hidden.ts'], ['src/gen/**'])).gaps).toEqual([]);
    });
  });

  // review 1 of #255, finding 2
  it.skipIf(!asUser)('a glob an exclude repeats word for word reaches nothing; the other globs still count', async () => {
    files(['src/a.css', 'src/locked/b.css', 'ui/c.css']);
    await locked(['src/locked'], async () => {
      expect(await walkRepo(root, ['src/**/*.css', 'ui/*.css'], ['src/**/*.css'])).toEqual({ files: ['ui/c.css'], links: [], gaps: [] });
      expect((await walkRepo(root, ['src/**/*.css', 'src/**/*.ts'], ['src/**/*.css'])).gaps).toEqual([unreadable('src/locked')]);
    });
  });

  it.skipIf(noSymlinks)('names a matching file whose name is no repo path, or the topmost folder of that name on its way', async () => {
    files(['src/a.css', 'src/b\u0001.css', 'src/c\\d.css', 'src/Icon\r', 'src/e\\f/g/h.css', 'src/e\\f/i.css', 'src/j\\k/l.txt', 'm:n.css', 'src/gen/o\\p.css']);
    const got = await walkRepo(root, ['**/*.css'], ['src/gen/**']);
    expect(got.files).toEqual(['src/a.css']);
    expect(got.gaps).toEqual([
      { path: 'm:n.css', kind: 'file', why: 'name' },
      { path: 'src/b\u0001.css', kind: 'file', why: 'name' },
      { path: 'src/c\\d.css', kind: 'file', why: 'name' },
      { path: 'src/e\\f', kind: 'folder', why: 'name' },
    ]);
    expect(got.gaps.map(gapProblem)).toEqual([
      '"m:n.css" has a name that starts like a Windows drive',
      '"src/b\\u0001.css" has a control character in its name',
      '"src/c\\\\d.css" has a backslash in its name',
      '"src/e\\\\f" has a backslash in its name',
    ]);
  });

  it.skipIf(noSymlinks)("asks the caller's own filter about files, links and names", async () => {
    files(['src/a.css', 'src/b.md', 'src/n\u0001.md', 'src/c\\d.css']);
    fs.symlinkSync('a.css', path.join(root, 'src/l.css'));
    fs.symlinkSync('b.md', path.join(root, 'src/l.md'));
    expect(await walkRepo(root, ['src/**'], [], { keep: (f) => f.endsWith('.css') })).toEqual({
      files: ['src/a.css'], links: ['src/l.css'], gaps: [{ path: 'src/c\\d.css', kind: 'file', why: 'name' }],
    });
  });

  it.skipIf(noSymlinks)("takes the Finder's own icon file for no gap: a person can't rename it, and no project owns it", async () => {
    files(['src/a.css', 'src/myIcon\r', 'src/b/c.css']);
    for (const f of ['Icon\r', 'src/Icon\r', 'src/b/Icon\r']) fs.writeFileSync(path.join(root, f), ''); // empty, as the Finder makes it
    expect(await walkRepo(root, ['**'])).toEqual({ files: ['src/a.css', 'src/b/c.css'], links: [], gaps: [{ path: 'src/myIcon\r', kind: 'file', why: 'name' }] });
  });

  // review 1 of #255, finding 6: Finder's has no data; one with content is somebody's file
  it.skipIf(noSymlinks)('names a file spelled as the Finder icon that is not empty', async () => {
    files(['src/a.css', 'src/Icon\r', 'public/Icon\r']);
    fs.writeFileSync(path.join(root, 'src/Icon\r'), '');
    fs.writeFileSync(path.join(root, 'public/Icon\r'), 'test input');
    expect((await walkRepo(root, ['**'])).gaps).toEqual([{ path: 'public/Icon\r', kind: 'file', why: 'name' }]);
  });

  // review 1 of #255, finding 7
  it.skipIf(!asUser)("leaves out a folder whose own files the caller's filter rejects, unless a glob reaches deeper", async () => {
    files(['res/v/a.xml', 'res/skip/b.xml']);
    const options = { keep: (f: string) => path.posix.dirname(f) !== 'res/skip', rejectsIn: (d: string) => d === 'res/skip' };
    await locked(['res/v', 'res/skip'], async () => {
      const gapsOf = async (glob: string) => (await walkRepo(root, [glob], [], options)).gaps.map((g) => g.path);
      expect(await gapsOf('res/*/*.xml')).toEqual(['res/v']);
      expect(await gapsOf('res/*/s*')).toEqual(['res/v']);
      expect(await gapsOf('res/**/*.xml')).toEqual(['res/skip', 'res/v']);
      expect(await gapsOf('res/*/*/*.xml')).toEqual(['res/skip', 'res/v']);
      expect(await gapsOf('res/{v,skip/x}/*.xml')).toEqual(['res/skip', 'res/v']);
    });
  });

  it.skipIf(!asUser)('names an unreadable folder below a folder to rename by the folder to rename', async () => {
    files(['src/a\\b/locked/c.css']);
    await locked(['src/a\\b/locked'], async () => {
      expect((await walkRepo(root, ['src/**/*.css'])).gaps).toEqual([{ path: 'src/a\\b', kind: 'folder', why: 'name' }]);
    });
  });

  // the folder inside can't be made readable before the one around it, so that one is the gap
  it.skipIf(!asUser)('names the outermost folder that can be listed and not entered, once, for every folder inside it', async () => {
    files(['src/a.ts', 'src/x/y/b.ts', 'src/x/z/c.ts', 'src/x/z/deep/d.ts']);
    const noEntry = (dir: string): RepoGap => ({ path: dir, kind: 'folder', why: 'unreadable', code: 'EACCES', listed: true });
    const at = async (modes: Record<string, number>, globs: string[]) => {
      for (const [d, mode] of Object.entries(modes)) fs.chmodSync(path.join(root, d), mode);
      try {
        return (await walkRepo(root, globs)).gaps;
      } finally {
        for (const d of Object.keys(modes).reverse()) fs.chmodSync(path.join(root, d), 0o755);
      }
    };
    expect(await at({ 'src/x': 0o644 }, ['src/**/*.ts'])).toEqual([noEntry('src/x')]);
    expect(await at({ 'src/x': 0o644 }, ['src/x/y/*.ts'])).toEqual([noEntry('src/x')]); // a glob's own start is inside it
    expect(await at({ 'src/x/z': 0o644, 'src/x': 0o644 }, ['src/**/*.ts'])).toEqual([noEntry('src/x')]);
    expect(await at({ 'src/x/z': 0o644 }, ['src/**/*.ts'])).toEqual([noEntry('src/x/z')]);
    expect(await at({ '.': 0o644 }, ['src/**/*.ts'])).toEqual([noEntry('.')]);
    expect(await at({ 'src/x': 0o644 }, ['src/*.ts', 'src/x/*.ts'])).toEqual([]); // no glob reaches a folder inside it
    expect(gapProblem(noEntry('src/x'))).toBe("src/x can't be entered (EACCES)");
    expect(gapProblem(noEntry('.'))).toBe("the project's root folder can't be entered (EACCES)");
  });

  // An access list can keep the walk from a folder's listing and from its data with the one around it open (review 1 of
  // #260), or keep the data of the one around it alone (review 2): the folder itself is the gap in both.
  it.runIf(onMac() && canRun(asUser, 'root reads past every access list')).each([
    ['its own access list refuses a look at it', 'src/private', 'list,search,readattr'],
    ['the access list of the one around it refuses a look, but lets the walk through', 'src', 'readattr'],
  ])('names the folder itself when %s', async (_, denied, what) => {
    files(['src/a.ts', 'src/private/b.ts']);
    const dir = path.join(root, denied);
    fs.chmodSync(path.join(root, 'src/private'), 0o000);
    execFileSync('/bin/chmod', ['+a', `everyone deny ${what}`, dir]);
    try {
      expect(() => fs.lstatSync(dir)).toThrow(/EACCES/);
      expect((await walkRepo(root, ['**/*.ts'])).gaps).toEqual([{ path: 'src/private', kind: 'folder', why: 'unreadable', code: 'EACCES' }]);
    } finally {
      execFileSync('/bin/chmod', ['-N', dir]);
      fs.chmodSync(path.join(root, 'src/private'), 0o755);
    }
  });

  // the walk listed `src/x`; then a link to a closed folder takes its place, which says nothing of the folder it listed
  it.skipIf(!asUser)('names the folder itself when the one around it is a link by then', async () => {
    files(['src/a.ts', 'src/x/y/b.ts', 'closed/y/b.ts']);
    const fsp = fs.promises as unknown as Record<string, (p: unknown, ...rest: unknown[]) => Promise<unknown>>;
    const real = fsp['readdir']!;
    fsp['readdir'] = async (p, ...rest) => {
      if (String(p).endsWith(path.join('src', 'x', 'y'))) {
        fs.renameSync(path.join(root, 'src/x'), path.join(root, 'was-x'));
        fs.symlinkSync(path.join(root, 'closed'), path.join(root, 'src/x'));
        fs.chmodSync(path.join(root, 'closed'), 0o600);
      }
      return real(p, ...rest);
    };
    syncBuiltinESMExports();
    try {
      expect((await walkRepo(root, ['src/**/*.ts'])).gaps).toEqual([{ path: 'src/x/y', kind: 'folder', why: 'unreadable', code: 'EACCES' }]);
    } finally {
      fsp['readdir'] = real;
      syncBuiltinESMExports();
      fs.chmodSync(path.join(root, 'closed'), 0o755);
    }
  });

  it('walkRepoWhole: the files when there is no gap', async () => {
    files(['src/a.ts']);
    expect(await walkRepoWhole(root, ['src/**'])).toEqual({ files: ['src/a.ts'], links: [] });
  });

  it.skipIf(!asUser)('walkRepoWhole: one typed error that names every gap, a start folder too', async () => {
    files(['src/a.ts', 'src/locked/b.ts', 'src/c\\d.ts', 'lib/e.ts']);
    await locked(['src/locked', 'lib'], async () => {
      const err = await walkRepoWhole(root, ['src/**', 'lib/**']).then(() => undefined, (e: unknown) => e);
      expect(err).toBeInstanceOf(WalkGapError);
      expect((err as WalkGapError).gaps.map((g) => g.path)).toEqual(['lib', 'src/c\\d.ts', 'src/locked']);
      expect((err as WalkGapError).message).toBe("lib can't be listed (EACCES), \"src/c\\\\d.ts\" has a backslash in its name, src/locked can't be listed (EACCES)");
    });
  });
});

describe('reachesBelow and couldReach', () => {
  it.each([
    ['', '*.ts', true], ['src', 'src/**/*.ts', true], ['src', 'src/*.ts', true], ['src/a', 'src/*.ts', false], ['src/a', 'src/*/x.ts', true],
    ['src/a/b', 'src/*/x.ts', false], ['src/a/b', 'src/**/x.ts', true], ['src/.a', 'src/**/x.ts', false], ['src/.a', 'src/.*/x.ts', true],
    ['src/a/b/c', 'src/**/b/*/x.ts', true], ['src/a/b/c/d', 'src/**/b/*/x.ts', true], ['lib', 'src/**', false], ['src', 'src', false],
    // a pattern of folders only matches no file (review 1 of #255, finding 9)
    ['src/a', 'src/**/', false], ['src', 'src/*/', false],
    // a glob whose segments can't be told apart counts every folder
    ['data/db', 'src/{a/b,c}/*.ts', true], ['data/db', 'src/a\\*b.ts', true], ['data/db/x', '{**,src}/a.ts', true],
  ])('reachesBelow(%j, %j) is %s', (dir, glob, want) => {
    expect(reachesBelow(dir, glob)).toBe(want);
  });

  it('agrees with matchesGlob: a folder of a matching file is always reached', () => {
    // test inputs: globs of the shapes a config holds, and files at several depths
    const globs = ['**', '**/*.ts', 'a/**/c/*.ts', 'a/*/c/x.ts', '{a,b}/**/*.ts', 'a/b*/**', '**/c/**/x.ts', 'a/.d/**', '[ab]/**/x.ts', 'a/{b/c,d}/x.ts', '@(a|b)/c/x.ts'];
    const paths = ['x.ts', 'a/x.ts', 'a/b/x.ts', 'a/b/c/x.ts', 'a/b/c/d/x.ts', 'b/c/x.ts', 'a/.d/x.ts', 'a/d/x.ts', 'c/x.ts'];
    let hits = 0;
    for (const g of globs) for (const p of paths) {
      if (!path.posix.matchesGlob(p, g)) continue;
      hits++;
      const segs = p.split('/');
      for (let i = 0; i < segs.length; i++) expect(reachesBelow(segs.slice(0, i).join('/'), g), `${segs.slice(0, i).join('/')} for ${g}`).toBe(true);
    }
    expect(hits).toBeGreaterThan(20);
  });

  it('takesFile: as the walk judges a file, by the globs, the excludes and the filter', () => {
    const keep = (f: string) => !f.endsWith('.md');
    expect(takesFile('src/a.ts', ['src/**'], [], keep)).toBe(true);
    expect(takesFile('lib/a.ts', ['src/**'], [], keep)).toBe(false);
    expect(takesFile('src/a.md', ['src/**'], [], keep)).toBe(false);
    expect(takesFile('src/gen/a.ts', ['src/**'], ['**/gen/*.ts'])).toBe(false);
    expect(takesFile('src/gen/.a.ts', ['src/*/.a.ts'], ['src/gen/**'])).toBe(false); // the whole folder, dotfiles too
    expect(takesFile('src/gen/.a.ts', ['src/*/.a.ts'], ['src/*/**'])).toBe(true);
  });

  it('couldReach: a glob that reaches below the folder, and no exclude that prunes it or a folder above it', () => {
    expect(couldReach('src/gen/deep', ['src/**'])).toBe(true);
    expect(couldReach('src/gen/deep', ['lib/**'])).toBe(false);
    expect(couldReach('src/gen/deep', ['src/**'], ['src/gen/**'])).toBe(false);
    expect(couldReach('src/gen', ['src/**'], ['src/gen/**'])).toBe(false);
    expect(couldReach('src/gen', ['src/**'], ['src/gen/*.ts', '**/*.ts', 'src/gen/deep/**', 'src/gen', '**/ge*/**', 'src/*/**'])).toBe(true);
  });

  // `**/<name>/**` takes out what is below a folder of that name but a path with a dot name, as matchesGlob reads it
  it.each<[string, string, boolean]>([
    ['app/build', '**/*.kt', false], ['app/build/generated/x', '**/*.kt', false], ['build', '**/res/values*/*.{xml,kt}', false],
    ['app/build', 'app/build/?.kt', false],
    ['app', '**/*.kt', true], ['app/rebuild', '**/*.kt', true], ['app/build.d', '**/*.kt', true],
    ['app/build', 'app/build/.cache/*.kt', true], ['app/build', '**/.*', true], ['app/build', 'app/build/[.a]*.kt', true],
    ['app/build', 'app/build/{.a,b}.kt', true], ['app/build', 'app/build/*(.)a.kt', true], ['app/build', 'app/build/{a,b/c}.kt', true],
    ['app/build/.cache', 'app/build/.cache/*.kt', true], ['.idea/build', '.idea/**/*.kt', true],
  ])('couldReach: a folder at %j, the glob %j and the exclude **/build/**', (dir, glob, reached) => {
    expect(couldReach(dir, [glob], ['**/build/**'])).toBe(reached);
    expect(couldReach(dir, ['nowhere/*.kt', glob], ['**/build/**'])).toBe(reached);
  });

  it.each<[string, string, boolean]>([
    ['src/**', '.scss', true], ['src/**/*', '.scss', true], ['src/**/*.{ts,SCSS}', '.scss', true], ['src/**/a.scss', '.scss', true],
    ['src/**/*ss', '.scss', true], ['src/**/*.{ts}', '.scss', true], ['src/**/*.sc\\ss', '.scss', true],
    ['src/**/*.ts', '.scss', false], ['src/**/*.{ts,css}', '.scss', false], ['src/scss/*.ts', '.scss', false],
  ])('couldEndWith(%j, %j)', (glob, ext, could) => expect(couldEndWith(glob, ext)).toBe(could));

  it('walkRepo: a folder **/<name>/** excludes is no gap, and a dotfile a glob names in one still is an answer', async () => {
    files(['app/a.kt', 'app/build/.b.kt', 'app/build/c.kt', 'app/build/gen/d.kt']);
    if (asUser) fs.chmodSync(path.join(root, 'app/build/gen'), 0o000);
    try {
      expect(await walkRepo(root, ['**/*.kt', 'app/build/.*'], ['**/build/**'])).toEqual({ files: ['app/a.kt', 'app/build/.b.kt'], links: [], gaps: [] });
    } finally {
      fs.chmodSync(path.join(root, 'app/build/gen'), 0o755);
    }
  });
});
