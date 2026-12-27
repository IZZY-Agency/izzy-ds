// Issue #294, the other side of it: where Node's matcher is not what its patterns say, a folder the walk did not enter counts.
// Each case holds a file the walk reads when the folder is open; closed, the folder has to be a gap. The files are test inputs.
import { chmodSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { keepEndings, repoPaths, walkRepo, type WalkOptions } from '../../src/core/glob.js';
import { tempDir } from '../helpers/temp.js';
import { formsAreOne } from '../support/unicode.js';

const locks = process.platform !== 'win32' && process.getuid?.() !== 0;
const eitherCase = path.posix.matchesGlob('a.css', '*.CSS'); // whether the matcher takes a wildcard's letters in either case here
const shortStars = !path.posix.matchesGlob('a/x/y/z/t', 'a/**/x/y/**/z/**/t'); // whether its `**` has the limits below: not in Node 22.20

let root: string;
beforeEach(() => {
  root = realpathSync.native(tempDir('izzy-plain-'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));
const file = (rel: string) => {
  mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  writeFileSync(path.join(root, rel), '');
};

/** What a walk finds with `dir` open, and which folders are its gaps with `dir` closed. */
async function openAndClosed(dir: string, inside: string, globs: string[], exclude: string[], options: WalkOptions = {}) {
  file(`${dir}/${inside}`);
  const open = await walkRepo(root, globs, exclude, options);
  chmodSync(path.join(root, dir), 0);
  try {
    const closed = await walkRepo(root, globs, exclude, options);
    return { read: open.files.length > 0, gaps: closed.gaps.map((g) => g.path) };
  } finally {
    chmodSync(path.join(root, dir), 0o755);
  }
}

const swift = { keep: keepEndings(['.swift']) };
const deep = 'a/'.repeat(203);

describe.skipIf(!locks)('a closed folder with a file the walk would read is a gap, whatever the pattern seems to say', () => {
  type Case = [what: string, dir: string, inside: string, globs: string[], exclude: string[], options?: WalkOptions, where?: boolean];
  it.each<Case>([
    // review 1 of #330
    ['a brace beside `*` in an exclude: the matcher drops the other alternative', 'src/.hidden', 'a.css', ['src/[.]hidden/*.css'], ['src/{*,[.]hidden}/*.css']],
    ['an exclude whose ending the walk compares first, and more strictly', 'App/Manual', 'Home.swift', ['App/**/Home.swift'], ['App/Manual/**/*[[:alpha:]].\u017fwift'], swift],
    ['an ending in a brace that a letter folds into', 'App', 'Home.swift', ['App/{*[[:alpha:]].\u017fwift,x.md}'], [], swift, eitherCase],
    ['an exclude with more `**` than the matcher follows', 'src/manual', `${deep}x.css`, [`src/[m]anual/${deep}x.css`], [`src/manual/**/${'a/**/'.repeat(203)}*.css`], {}, shortStars],
    // found beside them
    // review 2 of #330: a brace that makes a segment a whole `**`, which spans folders
    ...['*{,x}*', '{*,}*', '{*,x}*', '*{x,}*', '{,*}{,*}', '*{x,{,y}}*', '{*,*}*'].map((s): Case => [`a segment that can be a whole globstar: ${s}`, 'src/styles', 'global.css', [`${s}/*.css`], []]),
    ['an exclude with three `**`, whose reach the matcher counts too short', 'src/manual', 'x/y/z/t.css', ['src/*/x/y/z/t.css'], ['src/manual/**/x/y/**/z/**/t.css'], {}, shortStars],
    ['an exclude with two `**` and a dotfile, which the matcher never finds', 'src/manual', 'gen/.x.css', ['src/*/gen/.x.css'], ['src/**/gen/**/.x.css'], {}, shortStars],
    ['two alternatives with `**`, which the matcher makes one wider pattern', 'src/q/x/.d/y', 'c/f.css', ['src/{q/**/.d/c,q/.d/**/c}/*.css'], []],
  ])('%s', async (_what, dir, inside, globs, exclude, options = {}, where = true) => {
    const { read, gaps } = await openAndClosed(dir, inside, globs, exclude, options);
    if (where) expect(read).toBe(true); // else the case is not one here, and the folder may count all the same
    expect(gaps).toEqual([dir]);
  });

  it.runIf(formsAreOne())('a folder in one Unicode form and a name below it in another: no exclude takes out both', async () => {
    const dir = 'src/Cafe\u0301';
    const { read, gaps } = await openAndClosed(dir, '\u00c5\u0301.swift', ['src/**/\u01fa.swift'], ['src/Cafe*/**/@(?|???).swift'], swift);
    expect(read).toBe(true);
    expect(gaps).toEqual([dir]);
  });

  // found by the random comparison: `Cafe*` finds the composed name by its other spelling, which no exclude does (leavesOut)
  it.runIf(formsAreOne()).each(['{src,lib}/Cafe*/{,a}/*.swift', 'src/{Cafe*,x/y}/a/*.swift'])('%j, repeated as an exclude: where it stands below a folder with an accent is not told', async (glob) => {
    const { read, gaps } = await openAndClosed('src/Caf\u00e9/a', 'Home.swift', [glob], [glob]);
    expect(read).toBe(true);
    expect(gaps).toEqual(['src/Caf\u00e9/a']);
  });

  it('at the bound, two `**` in an exclude, the matcher takes out what the walk says it does', async () => {
    const { read, gaps } = await openAndClosed('src/manual', 'x/y/z/t.css', ['src/*/x/y/z/t.css'], ['src/manual/**/x/y/**/t.css']);
    expect([read, gaps]).toEqual([false, []]);
  });
});

// review 1 of #330, finding 9: which endings a walk reads is what its filter takes, never a second statement beside it
describe('keepEndings', () => {
  it('takes what ends so, and `and` only takes away', () => {
    const keep = keepEndings(['.css', '.x'], { and: (f) => !f.startsWith('gen/') || f === 'gen/Podfile' });
    expect(['a.css', 'a.CSS', 'b/c.x', 'gen/a.css', 'gen/Podfile', 'css'].filter(keep)).toEqual(['a.css', 'b/c.x']);
    expect(['a.css', 'a.CSS', 'a.css.bak'].filter(keepEndings(['.css'], { anyCase: true }))).toEqual(['a.css', 'a.CSS']);
  });

  it.skipIf(!locks)('a filter that takes a file by its name proves nothing by the ending of a glob', async () => {
    const byName = (f: string) => f.endsWith('.swift') || path.posix.basename(f) === 'Podfile';
    expect(await openAndClosed('src/manual', 'Podfile', ['src/**/Podfile'], [], { keep: byName })).toEqual({ read: true, gaps: ['src/manual'] });
    expect(await openAndClosed('src/manual', 'Podfile', ['src/**/Podfile'], [], swift)).toEqual({ read: false, gaps: [] });
  });
});

describe('the work of telling is bounded', () => {
  // milliseconds: a guard, wide for a runner that stalls; what is done once is held by the count of the matcher's answers
  const TIME = 20_000;
  const linkFolders = (n: number) => {
    mkdirSync(path.join(root, 'shared'));
    mkdirSync(path.join(root, 'src'));
    for (let i = 0; i < n; i++) symlinkSync('../shared', path.join(root, `src/f${i}`));
  };
  const many = <T>(n: number, of: (i: number) => T) => Array.from({ length: n }, (_, i) => of(i));

  it.skipIf(process.platform === 'win32')('1,000 folders, 50 globs and 50 excludes', async () => {
    linkFolders(1000);
    const globs = many(50, (i) => `src/**/*${i}.css`);
    const exclude = many(50, (i) => `src/*/**/*${i}.css`);
    const start = performance.now();
    const asked = vi.spyOn(path.posix, 'matchesGlob');
    const { linkedFolders } = await walkRepo(root, globs, exclude, { linkedFolders: true });
    const times = asked.mock.calls.length;
    asked.mockRestore();
    expect(performance.now() - start).toBeLessThan(TIME);
    expect(times).toBeLessThan(5 * 1000); // some for each folder, not for each folder and glob
    expect(linkedFolders).toEqual([]);
    expect((await walkRepo(root, [...globs, 'src/**/*.scss'], exclude, { linkedFolders: true })).linkedFolders).toHaveLength(1000);
  });

  it('16 alternatives in each of 50 globs and 50 excludes', () => {
    const alts = many(16, (i) => `k${i}`).join(',');
    const start = performance.now();
    expect(repoPaths(root).reaches('src/f', many(50, (i) => `src/**/*${i}.{${alts}}`), many(50, (i) => `src/*/**/*${i}.{${alts}}`))).toBe(true);
    expect(performance.now() - start).toBeLessThan(TIME);
  });

  it('when the steps are spent, a folder counts', () => {
    const paths = repoPaths(root);
    const globs = many(200, (i) => `src/**/*${i}.css`);
    const exclude = [...many(199, (i) => `src/*/no${i}/**/*.css`), 'src/*/**/*.css']; // each glob is taken out by the last
    const counted = many(1000, (i) => paths.reaches(`src/f${i}`, globs, exclude));
    expect(counted[0]).toBe(false);
    expect(counted.at(-1)).toBe(true);
  });

  it('a pattern too long to compare is a gap, and no error', () => {
    const long = 'a/'.repeat(20_000);
    expect(repoPaths(root).reaches('src/f', [`src/*/${long}*.css`], [`src/f/${long}*.css`])).toBe(true);
    expect(repoPaths(root).reaches('src/f', [`src/**/${long}*.css`], ['src/f/**/*.css'])).toBe(true);
  });
});
