// Issue #294: a folder the walk did not enter counts only where a glob could find a file the caller reads there, told for sure
// or counted; and issue #292: a link whose name no repository path can hold is a gap. Each case that no longer counts has a twin
// that still does: a folder wrongly ruled out is a silent miss. The files are test inputs.
import { chmodSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { couldReach, keepEndings, repoPaths, walkRepo, type WalkOptions } from '../../src/core/glob.js';
import { tempDir } from '../helpers/temp.js';
import { formsAreOne } from '../support/unicode.js';

const NFC = 'Caf\u00e9';
const NFD = 'Cafe\u0301';
const noLinks = process.platform === 'win32';
const locks = process.platform !== 'win32' && process.getuid?.() !== 0;

let root: string;
beforeEach(() => {
  root = realpathSync.native(tempDir('izzy-reach-'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));
const file = (rel: string) => {
  mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  writeFileSync(path.join(root, rel), '');
};
const link = (target: string, rel: string) => {
  mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  symlinkSync(target, path.join(root, rel));
};
const walk = (globs: string[], exclude: string[] = [], options: WalkOptions = {}) => walkRepo(root, globs, exclude, { ...options, linkedFolders: true });

type Row = [dir: string, glob: string, exclude: string[], reached: boolean];

describe('couldReach: a brace that holds a slash is each of its alternatives', () => {
  it.each<Row>([
    ['src/manual', 'src/{feature/one,feature/two}/**/*.css', [], false],
    ['src/feature', 'src/{feature/one,feature/two}/**/*.css', [], true],
    ['src/feature/two/x', 'src/{feature/one,feature/two}/**/*.css', [], true],
    ['src/feature/three', 'src/{feature/one,feature/two}/**/*.css', [], false],
    ['src/manual', 'src/{a,{b,c/d}/e}/*.css', [], false],
    ['src/c/d', 'src/{a,{b,c/d}/e}/*.css', [], true],
    ['src/manual', 'src/{lib/**,x}/*.css', [], false],
    ['src/manual', 'src/{**,x}/*.css', [], true],
    ['src/manual', 'src/{a,b}/*.css', [], false],
    ['src/manual', 'src/x{,y}/*.css', [], false],
    ['src/manual', 'src/{a,b}/?.css', [], false], // a brace within a segment is read with it, beside any wildcard
    ['src/manual', 'src/x{,y}/?.css', [], false],
    // a brace with stars that never makes the segment a whole `**`, and one that can or is not told
    ['src/manual', 'lib/{*.css,*.scss}', [], false],
    ['src/manual', '{*a,*b}/*.css', [], false],
    ['src/manual', '*{a,b}*/?.css', [], false],
    ['src/manual', 'src*{,x}*/*.css', [], false],
    ['src/manual', '*{,x}*/?.css', [], true],
    ['src/manual', '*{1..2}*/*.css', [], true],
    // an empty alternative leaves a double slash, which the matcher reads as one
    ['src/manual', 'src/{,x/y}/manual/*.css', [], true],
    ['src/a/b}', 'src/{a/b,c}}/*.css', [], true], // a `}` with no pair is a plain character
    ['src/{a', 'src/{a/b}/*.css', [], true], // and so are the braces of a group with no comma, and those after a `$`
    ['src/${a,b}', 'src/${a,b}/*.css', [], true],
    ['src/2', 'src/{a/b,{1..3}/c}/*.css', [], true],
    ['src/{x}', 'src/{.,y}/{x}/*.css', [], true], // an alternative that is no folder of its own, beside a group left as written
    ['src/{x}', 'src/{,y}/{x}/*.css', [], true],
    // not told: a brace left over, `**` twice in a row or in a name, a pattern too long to read
    ['src/manual', 'src/{a/b,c}}/*.css', [], true],
    ['src/manual', 'src/{a/b,c}/**/**/*.css', [], true],
    ['src/manual', 'src/{a/b,c}/x**/*.css', [], true],
    ['src/manual', `src/{a/b,c}/${'x'.repeat(5000)}/*.css`, [], true],
    // not told: a range, an escape, a brace with no pair, a group of another kind across a slash
    ['src/manual', 'src/{a/b,{1..3}/c}/*.css', [], true],
    ['src/manual', 'src/{a/b,\\{c}/*.css', [], true],
    ['src/manual', 'src/{a/b,c/*.css', [], true],
    ['src/manual', 'src/{a/b,c}/@(d/e|f)/*.css', [], true],
    ['src/c', 'src/{a/b,c}/@(d/e|f)/*.css', [], true],
    ['src/manual', 'src/{a/b,.}/manual/*.css', [], true],
    ['src/manual', 'src/{a/b,x/..}/manual/*.css', [], true],
    ['src/manual', `src/${'{a/b,c}'.repeat(12)}/*.css`, [], true], // more alternatives than are read
  ])('a folder at %j, the glob %j', (dir, glob, exclude, reached) => {
    expect(couldReach(dir, [glob], exclude)).toBe(reached);
    expect(repoPaths(root).reaches(dir, [glob], exclude)).toBe(reached);
  });
});

describe('couldReach: a folder whose every match is excluded', () => {
  it.each<Row>([
    ['src/manual', 'src/**/*.css', ['src/manual/**/*.css'], false],
    ['src/manual/deep', 'src/**/*.css', ['src/manual/**/*.css'], false],
    ['src/manual', 'src/**/*.css', ['src/manual/**/*'], false],
    ['src/manual', 'src/**/*.css', ['src/*/**'], false],
    ['src/manual', 'src/**/*.module.css', ['src/manual/**/*.css'], false],
    ['src/manual', 'src/**/Button*.css', ['src/manual/**/*.css'], false],
    ['src/manual', 'src/*/theme.css', ['src/manual/*.css'], false],
    ['src/manual', 'src/**/lib/*.css', ['src/manual/**/*.css'], false],
    ['src/manual', 'src/**/@lib/*.css', ['src/manual/**/*.css'], false],
    // only a part is excluded: a kind, a depth, a folder in it, a folder beside it, a name
    ['src/manual', 'src/**/*.{css,scss}', ['src/manual/**/*.css'], true],
    ['src/manual', 'src/**/*.css', ['src/manual/*.css'], true],
    ['src/manual', 'src/**/*.css', ['src/manual/*/*.css'], true],
    ['src/manual', 'src/**/*.css', ['src/manual/gen/**/*.css'], true],
    ['src/manual', 'src/**/*.css', ['src/other/**/*.css'], true],
    ['src', 'src/**/*.css', ['src/manual/**/*.css'], true],
    ['src/manual', 'src/**/*.css', ['src/manual/**/*.module.css'], true],
    ['src/manual', 'src/**/*.css', ['src/manual/**/theme.css'], true],
    ['src/manual', 'src/**/*.css', ['src/manual/**/lib/*.css'], true],
    ['src/manual', 'src/**/*', ['src/manual/**/*.css'], true],
    ['src/manual', 'src/**', ['src/manual/*'], true],
    // a dotfile is what a wildcard of the exclude leaves
    ['src/manual', 'src/**/.*.css', ['src/manual/**/*.css'], true],
    ['src/manual', 'src/**/{.,}a.css', ['src/manual/**/*.css'], true],
    ['src/manual', 'src/**/.x/*.css', ['src/manual/**/*.css'], true],
    ['src/manual', 'src/**/[.a]b.css', ['src/manual/**/*.css'], true],
    // not told: a brace on either side, which the matcher does not always read as its alternatives (review 1 of #330)
    ['src/manual', 'src/**/*.{css,scss}', ['src/manual/**/*.{scss,css,less}'], true],
    ['src/manual', 'src/**/*.{css,scss}', ['src/manual/**/*.css', 'src/manual/**/*.scss'], true],
    ['src/manual', 'src/**/*.css', ['src/{manual,gen/x}/**/*.css'], true],
    // two ways go on below the folder, by the `**` and right after `a`: the exclude takes out the first alone
    ['src/manual/a', 'src/**/a/*.css', ['src/manual/a/**/a/*.css'], true],
    // `**` in a name, a `?`, an ending with a sign of its own
    ['src/manual', 'src/**/a**.css', ['src/manual/**/*.css'], true],
    ['src/manual', 'src/**/?.css', ['src/manual/**/*.css'], true],
    ['src/manual', 'src/**/*@2.css', ['src/manual/**/*@2.css'], true],
    // more `**` in the exclude than two, a class or a group in the glob, a name outside ASCII, a K compared as it is
    ['src/manual', 'src/**/*.css', ['src/**/manual/**/*.css'], false],
    ['src/manual', 'src/**/*.css', ['**/src/**/manual/**/*.css'], true],
    ['src/manual', 'src/**/[a-z].css', ['src/manual/**/*.css'], true],
    ['src/manual', 'src/@(a|manual)/*.css', ['src/manual/**/*.css'], true],
    ['src/manual', 'src/**/\u00e9.css', ['src/manual/**/*.css'], true],
    ['src/manual', 'src/**/kit.css', ['src/manual/**/kit.css'], false],
    ['src/manual', 'src/**/Kit.css', ['src/manual/**/Kit.css'], true],
    ['src/manual', 'src/**/*.K', ['src/manual/**/*.K'], true],
    ['src/manual', 'src/**/Kit.css', ['src/manual/**/*.css'], false],
    // not told: an exclude that can't be read, or whose wildcard counts characters
    ['src/manual', 'src/**/*.css', ['src/manual/{**/*.css'], true],
    ['src/manual', 'src/**/*.css', ['src/{x\\,manual/**/*.css,y}'], true], // an escaped comma parts nothing
    ['src/manual', 'src/**/*.css', ['src/manual/**/?*.css'], true],
    // `Butto?*.css` takes in `Butto\u0144.css` by its decomposed spelling, which no exclude does
    ['src/manual', 'src/**/Button*.css', ['src/manual/**/Button*.css'], true],
  ])('a folder at %j, the glob %j, the excludes %j', (dir, glob, exclude, reached) => {
    expect(couldReach(dir, [glob], exclude)).toBe(reached);
    expect(repoPaths(root).reaches(dir, [glob], exclude)).toBe(reached);
  });

  it('every glob has to be covered, each by any of the excludes', () => {
    const out = ['src/manual/**/*.css', 'src/manual/**/*.scss'];
    expect(couldReach('src/manual', ['src/**/*.css', 'src/**/*.scss'], out)).toBe(false);
    expect(couldReach('src/manual', ['src/**/*.css', 'src/**/*.less'], out)).toBe(true);
  });

  it('a glob an exclude repeats word for word finds nothing, also one no exclude is proof for', () => {
    for (const g of ['src/**/Button*.css', 'src/{a/b,\\{c}/*.css']) {
      expect(couldReach('src/manual', [g], [g]), g).toBe(false);
      expect(repoPaths(root).reaches('src/manual', [g], [g]), g).toBe(false);
      expect(repoPaths(root).reaches('src/manual', [g, 'src/**/*.ts'], [g]), g).toBe(true);
    }
  });

  // what matchesGlob says of real paths is the judge: no folder that holds a kept file may be ruled out
  it('never rules out a folder in which matchesGlob finds a file it keeps', () => {
    const matches = (f: string, gs: readonly string[]) => gs.some((g) => path.posix.matchesGlob(f, g));
    const names = ['a.css', 'b.scss', '.a.css', 'theme.css', 'x.module.css', 'css', 'lib'];
    const folders = ['src/m', 'src/m/lib', 'src/m/.x', 'src/m/lib/lib', 'src/m/.x/lib', 'src/n'];
    const files = folders.flatMap((d) => names.map((n) => `${d}/${n}`));
    const tails = ['*.css', '**/*.css', '**/*', '**', '*', '**/lib/*.css', '*/*.css', '**/*.{css,scss}', '**/.*', '.x/*.css', '**/theme.css', '**/*css', '**/**/*.css', '{lib,.x}/*.css', '{lib/lib,.x/lib}/*.css', '**/*.module.css', 'lib/**', '**/lib/**', '**/[a-z]*.css', '**/?.css', '{**,.x}/*.css'];
    const heads = ['src/m', 'src/*', 'src/**', 'src/{m,n/o}', '**'];
    const globs = heads.flatMap((h) => tails.map((t) => `${h}/${t}`));
    let ruledOut = 0;
    for (const g of globs) {
      for (const x of globs) {
        for (const dir of ['src/m', 'src/m/lib', 'src/m/.x']) {
          if (couldReach(dir, [g], [x])) continue;
          ruledOut++;
          expect(files.filter((f) => f.startsWith(`${dir}/`) && matches(f, [g]) && !matches(f, [x]) && !(/^[^*{]*\/\*\*$/.test(x) && f.startsWith(x.slice(0, -2)))), `${dir} · ${g} · ${x}`).toEqual([]);
        }
      }
    }
    expect(ruledOut).toBeGreaterThan(500);
  });
});

describe.skipIf(noLinks)('walkRepo: a folder that holds nothing the caller reads', () => {
  it.each<[what: string, globs: string[], exclude: string[], endings: string[] | undefined, reached: boolean]>([
    ['a brace that holds a slash', ['src/{feature/one,feature/two}/**/*.css'], [], undefined, false],
    ['a brace whose alternative is the folder', ['src/{feature/one,manual}/**/*.css'], [], undefined, true],
    ['every match excluded', ['src/**/*.css'], ['src/manual/**/*.css'], undefined, false],
    ['a part excluded', ['src/**/*.css'], ['src/manual/gen/**/*.css'], undefined, true],
    ['a kind the caller does not read', ['src/**/*.md'], [], ['.css', '.ts'], false],
    ['a kind it reads', ['src/**/*.css'], [], ['.css', '.ts'], true],
    ['a kind it reads, in capitals', ['src/**/*.CSS'], [], ['.css'], true],
    ['one of two kinds', ['src/**/*.{md,css}'], [], ['.css'], true],
    ['every kind', ['src/**'], [], ['.css'], true],
    ['part of an ending', ['src/**/*ss'], [], ['.css'], true],
    ['neither of two kinds, in a brace: not told', ['src/{a/*.md,manual/*.txt}'], [], ['.css'], true],
    ['another kind, after a brace', ['src/{a,manual/b}/*.md'], [], ['.css'], false],
    ['another kind, after a class: not told', ['src/**/[a-z].md'], [], ['.css'], true],
    ['one of two kinds, in a brace with a slash', ['src/{a/*.md,manual/*.css}'], [], ['.css'], true],
    ['a kind in a brace with a slash, elsewhere: not told', ['src/{a/*.css,manual/*.md}'], [], ['.css'], true],
    ['a brace an exclude repeats word for word', ['src/**/Button*.{css,scss}'], ['src/**/Button*.{css,scss}'], ['.css'], false],
    ['every kind, where the walk is not told what is read', ['src/**/*.md'], [], undefined, true],
  ])('%s', async (_what, globs, exclude, endings, reached) => {
    file('shared/a.txt');
    file('src/x.txt');
    link('../shared', 'src/manual');
    const options = endings === undefined ? {} : { keep: keepEndings(endings) };
    expect((await walk(globs, exclude, options)).linkedFolders).toEqual(reached ? ['src/manual'] : []);
    if (!locks) return;
    rmSync(path.join(root, 'src/manual'));
    file('src/manual/y.txt');
    chmodSync(path.join(root, 'src/manual'), 0);
    try {
      expect((await walk(globs, exclude, options)).gaps.map((g) => g.path)).toEqual(reached ? ['src/manual'] : []);
    } finally {
      chmodSync(path.join(root, 'src/manual'), 0o755);
    }
  });

  it('rejectsIn: a brace that reaches only right into the folder is no gap; one that reaches deeper is', async () => {
    file('shared/a.txt');
    link('../shared', 'res/pseudo');
    const rejectsIn = (dir: string) => dir === 'res/pseudo';
    expect((await walk(['res/{a/b,pseudo}/*.xml'], [], { rejectsIn })).linkedFolders).toEqual([]);
    expect((await walk(['res/{a/b,pseudo/c}/*.xml'], [], { rejectsIn })).linkedFolders).toEqual(['res/pseudo']);
    expect((await walk(['res/**'], [], { rejectsIn })).linkedFolders).toEqual(['res/pseudo']);
  });
});

// Only a path of ASCII names is ruled out by these proofs: for any other the matcher compares a name in one form or in the other
describe('a folder with an accent in its path counts, in either Unicode form', () => {
  it.each([[NFC, NFD], [NFD, NFC], [NFC, NFC], [NFD, NFD]])('typed %j, listed %j', (typed, disk) => {
    file(`src/${disk}/a.css`);
    const paths = repoPaths(root);
    const dir = `src/${disk}`;
    expect(paths.reaches(dir, ['src/{a/b,c/d}/*.css'])).toBe(true);
    expect(paths.reaches(dir, ['src/**/*.css'], [`src/${typed}/**/*.css`])).toBe(true);
    expect(paths.reaches(dir, ['src/**/*.css'], ['src/*/**/*.css'])).toBe(true);
    // what needs none of them is as before: the folder is pruned, named at any depth, or no glob reaches it
    if (formsAreOne() || typed === disk) {
      expect(paths.reaches(dir, ['src/**/*.css'], [`src/${typed}/**`])).toBe(false);
      expect(paths.reaches(dir, ['src/**/*.css'], [`**/${typed}/**`])).toBe(false);
    }
    expect(paths.reaches(dir, ['lib/**/*.css'])).toBe(false);
  });
});

describe.skipIf(noLinks)('walkRepo: a link whose name no repository path can hold', () => {
  const ODD = ['src/a\u0001.css', 'src/b\\c.css', 'm:n.css'];

  it('is a gap, named as a regular file of that name is', async () => {
    file('shared/a.css');
    for (const at of ODD) link(path.join(root, 'shared/a.css'), at);
    link(path.join(root, 'shared/a.css'), 'src/note\u0001.md');
    const got = await walk(['**/*.css']);
    for (const at of ODD) rmSync(path.join(root, at));
    for (const at of ODD) file(at);
    expect(got).toEqual({ ...(await walk(['**/*.css'])), links: [] });
    expect(got.gaps).toEqual([...ODD].sort().map((at) => ({ path: at, kind: 'file', why: 'name' })));
  });

  it('is a gap as a folder where a glob could match below it, or nothing tells where it leads', async () => {
    file('shared/a.css');
    for (const at of ['src/d\\e', 'x:y', 'src/f\u0001', 'docs/g\\h', 'src/out\\i']) link(path.join(root, 'shared'), at);
    link('gone', 'src/j\\k');
    link(path.join(root, 'shared/a.css'), 'src/file\\l');
    link(path.join(root, 'shared'), 'src/m\\n.css'); // one the globs match by its own name is said as a file is
    const { gaps, links, linkedFolders } = await walk(['src/**/*.css', '*/*.css'], ['src/out*/**/*.css']);
    expect([links, linkedFolders]).toEqual([[], []]);
    expect(gaps.filter((g) => g.kind === 'file')).toEqual([{ path: 'src/m\\n.css', kind: 'file', why: 'name' }]);
    expect(gaps.filter((g) => g.kind === 'folder')).toEqual(['src/d\\e', 'src/f\u0001', 'src/j\\k', 'x:y'].map((at) => ({ path: at, kind: 'folder', why: 'name' })));
  });

  it('is the folder to rename where that is on its way', async () => {
    file('shared/a.css');
    link(path.join(root, 'shared/a.css'), 'src/m\\n/l.css');
    link(path.join(root, 'shared'), 'src/o\\p/dir');
    expect((await walk(['src/**/*.css'])).gaps).toEqual(['src/m\\n', 'src/o\\p'].map((at) => ({ path: at, kind: 'folder', why: 'name' })));
  });

  it("is asked of the caller's filters, and of the folders the walk never enters", async () => {
    file('shared/a.css');
    for (const at of ['src/a\\b.css', 'src/c\\d.md']) link(path.join(root, 'shared/a.css'), at);
    link(path.join(root, 'shared'), 'src/skip\\e');
    const keep = (f: string) => f.endsWith('.css');
    expect((await walk(['src/**/*'], [], { keep, skipNames: ['skip\\e'] })).gaps.map((g) => g.path)).toEqual(['src/a\\b.css']);
  });

  it('is no gap of a walk that does not name links: it says nothing of any link', async () => {
    file('shared/a.css');
    link(path.join(root, 'shared/a.css'), 'src/a\\b.css');
    link(path.join(root, 'shared'), 'src/c\\d');
    expect(await walkRepo(root, ['src/**/*.css'])).toEqual({ files: [], links: [], gaps: [] });
  });
});
