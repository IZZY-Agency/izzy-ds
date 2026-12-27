// The words and units of a walk's gaps (issue #121). Paths below are test inputs.
import { lstatSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { gapMessage, gapRemedy, gapsInScope, gapUnits, lookedElsewhere } from '../../src/check/gaps.js';
import { gapProblem, type RepoGap } from '../../src/core/glob.js';
import { makeRepo, removeRepo } from '../support/repo.js';
import { formsAreOne } from '../support/unicode.js';

// The real lstatSync, but for a code a test puts here for a path: no test can make a disk answer EIO.
const broken = vi.hoisted(() => new Map<string, string>());
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>();
  const look = vi.fn((...a: Parameters<typeof fs.lstatSync>) => {
    const code = broken.get(String(a[0]));
    if (code !== undefined) throw Object.assign(new Error(`${code}: test input`), { code });
    return fs.lstatSync(...a);
  });
  return { ...fs, lstatSync: look };
});
afterEach(() => broken.clear());

const folder = (path: string, code = 'EACCES'): RepoGap => ({ path, kind: 'folder', why: 'unreadable', code });
const odd = (path: string, kind: 'file' | 'folder' = 'file'): RepoGap => ({ path, kind, why: 'name' });

describe('gapMessage', () => {
  it('names the folder, the code and what to do, never what the folder may hold', () => {
    expect(gapMessage(folder('src/locked'), 'platforms.web.source', 'linux')).toBe(
      "src/locked can't be listed (EACCES), so what it holds was not checked; make the folder readable (run chmod u+rx src/locked from the repository root) or narrow platforms.web.source, then check again",
    );
    expect(gapMessage(folder("my app/it's"), undefined, 'linux')).toBe(
      "my app/it's can't be listed (EACCES), so what it holds was not checked; make the folder readable (run chmod u+rx 'my app/it'\\''s' from the repository root), then check again",
    );
    expect(gapMessage(folder('.'), undefined, 'linux')).toBe(
      "the project's root folder can't be listed (EACCES), so what it holds was not checked; make the folder readable (run chmod u+rx . from the repository root), then check again",
    );
  });

  it('says of a folder that can be listed and not entered what is wrong with it', () => {
    expect(gapMessage({ ...folder('src/locked'), listed: true }, undefined, 'linux')).toBe(
      "src/locked can't be entered (EACCES), so what it holds was not checked; make the folder readable (run chmod u+rx src/locked from the repository root), then check again",
    );
  });

  // review 1 of #255, finding 15
  it('writes a folder whose name begins with a dash as an operand, never as an option', () => {
    expect(gapMessage(folder('-private'), undefined, 'linux')).toContain('(run chmod u+rx ./-private from the repository root)');
    expect(gapMessage(folder('-my app'), undefined, 'linux')).toContain("(run chmod u+rx './-my app' from the repository root)");
  });

  it('gives no chmod where no mode refused: on Windows, and for EPERM', () => {
    for (const m of [gapMessage(folder('src/a'), undefined, 'win32'), gapMessage(folder('src/a', 'EPERM'), undefined, 'linux')]) {
      expect(m).toMatch(/^src\/a can't be listed \(E(?:ACCES|PERM)\), so what it holds was not checked; make the folder readable, then check again$/);
    }
  });

  // issue #307: a project file a search could not read; a walk gives no such gap
  it('of a file: how to make the file readable, with the same rule for the chmod', () => {
    const file = (path: string, code = 'EACCES'): RepoGap => ({ ...folder(path, code), kind: 'file' });
    expect(gapRemedy(file('my app/package.json'), 'linux')).toBe("make the file readable (run chmod u+r 'my app/package.json' from the repository root)");
    expect(gapRemedy(file('site/package.json', 'EPERM'), 'linux')).toBe('make the file readable');
    expect(gapRemedy(file('site/package.json'), 'win32')).toBe('make the file readable');
  });

  // review 1 of #329, finding 5: the remedy printed is one that works
  it('gives no chmod to one who does not own the file or the folder, nor for a link', () => {
    const ask = 'ask its owner or an administrator for read access';
    expect(gapRemedy({ ...folder('site/package.json'), kind: 'file', owner: 'other' }, 'linux')).toBe(ask);
    expect(gapRemedy({ ...folder('site'), owner: 'other' }, 'linux')).toBe(ask);
    expect(gapRemedy({ ...folder('site/package.json'), kind: 'file', owner: 'unknown' }, 'linux')).toBe('make the file readable');
    expect(gapRemedy([{ ...folder('a'), owner: 'unknown' }, { ...folder('b'), owner: 'unknown' }], 'linux')).toBe('make each readable');
    const link: RepoGap = { ...folder('site/package.json'), kind: 'file', link: true };
    expect(`${gapProblem(link)}: ${gapRemedy(link, 'linux')}`).toBe("site/package.json leads to a file that can't be read (EACCES): make what it leads to readable");
  });

  // finding 8: one remedy, and at most 20 names
  it('says several gaps of one kind in one text, names 20 and counts the rest', () => {
    const files = (n: number) => Array.from({ length: n }, (_, i): RepoGap => ({ ...folder(`p/${i}`), kind: 'file' }));
    expect(lookedElsewhere(files(3))).toBe(", and izzy-ds could not look everywhere (each of p/0, p/1 and p/2 can't be read (EACCES): make each readable (run chmod u+r p/0 p/1 p/2 from the repository root))");
    const named = files(20).map((g) => g.path);
    expect(lookedElsewhere(files(20))).toContain(`each of ${named.slice(0, 19).join(', ')} and p/19 can't be read`);
    expect(lookedElsewhere(files(300))).toBe(
      `, and izzy-ds could not look everywhere (each of ${named.join(', ')} and 280 more can't be read (EACCES): make each readable (run chmod u+r ${named.join(' ')} from the repository root, and the same for the other 280))`);
  });
  it('says gaps of different kinds apart, each with its own remedy', () => {
    expect(lookedElsewhere([folder('a'), { ...folder('b/f'), kind: 'file' }, folder('c'), { ...folder('d'), listed: true }, { ...folder('e'), owner: 'other' }, { ...folder('f'), owner: 'other' }])).toBe(
      ", and izzy-ds could not look everywhere (each of a and c can't be listed (EACCES): make each readable (run chmod u+rx a c from the repository root); " +
      "b/f can't be read (EACCES): make the file readable (run chmod u+r b/f from the repository root); " +
      "d can't be entered (EACCES): make the folder readable (run chmod u+rx d from the repository root); " +
      "each of e and f can't be listed (EACCES): ask their owner or an administrator for read access)");
  });

  it('asks for a new name for a name no path can hold', () => {
    expect(gapMessage(odd('src/bad\u0001name.css'), 'platforms.web.source')).toBe(
      '"src/bad\\u0001name.css" has a control character in its name, so izzy-ds can\'t check it; rename it, then check again',
    );
    expect(gapMessage(odd('src/a\\b', 'folder'))).toBe('"src/a\\\\b" has a backslash in its name, so izzy-ds can\'t check what it holds; rename it, then check again');
  });
});

it('gapUnits: one error unit per gap, an odd name quoted in the id', () => {
  const units = gapUnits([folder('src/locked'), odd('src/b\u0001.css')], { prefix: 'web:source', scope: 'web', stage: 'source' });
  expect(units.map((u) => [u.unit, u.outcome, u.scope, u.stage, u.findings])).toEqual([
    ['web:source:unread:src/locked', 'error', 'web', 'source', []],
    ['web:source:unread:"src/b\\u0001.css"', 'error', 'web', 'source', []],
  ]);
});

// review 2 of #255, finding 6: a folder whose own name holds the quotes is not the name gap spelled between them
it('gapUnits: two paths never share an id', () => {
  const units = gapUnits([odd('c:dir', 'folder'), folder('"c:dir"')], { prefix: 'web:spec:coverage', scope: 'web', stage: 'spec' });
  expect(units.map((u) => u.unit)).toEqual(['web:spec:coverage:unread:"c:dir"', 'web:spec:coverage:unread:"\\"c:dir\\""']);
});

it('gapsInScope: every gap for the whole scope; for files, only a gap one of them lies in', () => {
  const gaps = [folder('src/locked'), folder('src/lock'), odd('src/b\u0001.css')];
  const files = (...f: string[]) => ({ all: false as const, files: f, components: [] });
  const all = () => true;
  expect(gapsInScope('.', gaps, { all: true }, all)).toEqual(gaps);
  expect(gapsInScope('.', gaps, files('src/a.css', 'src/locked/deep/b.css'), all)).toEqual([gaps[0]]);
  expect(gapsInScope('.', gaps, files('src/a.css'), all)).toEqual([]);
  expect(gapsInScope('.', [folder('.')], files('src/a.css'), all)).toEqual([folder('.')]);
  expect(gapsInScope('.', [folder('.')], files(), all)).toEqual([]);
  expect(gapsInScope('.', [folder('.')], files('notes.md'), (f) => f.endsWith('.css'))).toEqual([]);
  // a file the walk would not take is none of its scope
  expect(gapsInScope('.', gaps, files('src/locked/notes.md'), (f) => f.endsWith('.css'))).toEqual([]);
  expect(gapsInScope('.', gaps, { all: true }, () => false)).toEqual(gaps);
  // a changed path the scope can't hold is judged as any other (review 2 of #255, finding 1)
  expect(gapsInScope('.', gaps, files(), all, ['src/b\u0001.css', 'src/locked/c\u0001.css'])).toEqual([gaps[0], gaps[2]]);
  expect(gapsInScope('.', gaps, files(), (f) => !f.includes('b\u0001'), ['src/b\u0001.css'])).toEqual([]);
  // a changed path that is itself the gap of a folder is a link to one, which no glob matches by its own name (issue #292)
  const link = { ...odd('src/d\\e'), kind: 'folder' as const };
  expect(gapsInScope('.', [link], files(), () => false, ['src/d\\e'])).toEqual([link]);
  expect(gapsInScope('.', [link], files(), () => false, ['src/d\\e/notes.md'])).toEqual([]);
});

// issue #121: macOS may list a name in another Unicode form than git gives it, and both are one entry there. Real entries,
// as gapsInScope asks the file system whether two spellings are one
const scope = (...files: string[]) => ({ all: false as const, files, components: [] });
const [composed, split] = ['src/\u00c9cran', 'src/E\u0301cran'];
it('gapsInScope: a path in the other Unicode form is the same path where the file system finds the entry by it', async () => {
  const counted = formsAreOne() ? 1 : 0;
  for (const [onDisk, named] of [[composed, split], [split, composed]] as const) {
    const root = await makeRepo({ [`${onDisk}/A.swift`]: '// test input\n' });
    const met = (file: string, takes: (f: string) => boolean = () => true) => gapsInScope(root, [folder(onDisk)], scope(file), takes);
    expect(met(`${onDisk}/A.swift`)).toEqual([folder(onDisk)]);
    expect(met(`${named}/A.swift`)).toHaveLength(counted);
    expect(met(`${named}s/A.swift`)).toEqual([]);
    // the globs may hold the folder in either form
    for (const g of [onDisk, named]) expect(met(`${named}/A.swift`, (f) => f.startsWith(`${g}/`))).toHaveLength(counted);
    expect(met(`${named}/A.md`, (f) => f.endsWith('.swift'))).toEqual([]);
    await removeRepo(root);
    // the folder is gone since the walk: which entry the name was can't be told, so the gap counts
    expect(met(`${named}/A.swift`)).toHaveLength(1);
  }
});

it.skipIf(process.platform === 'win32')('gapsInScope: a name no path can hold, too', async () => {
  const root = await makeRepo({ 'src/a.css': '' });
  writeFileSync(path.join(root, `${split}\u0001.css`), '');
  expect(gapsInScope(root, [odd(`${split}\u0001.css`)], scope(), () => true, [`${composed}\u0001.css`])).toHaveLength(formsAreOne() ? 1 : 0);
  await removeRepo(root);
});

// review 1 of #330: the rule for a changed link holds in the other spelling too, where the file system finds the link by it
it.skipIf(process.platform === 'win32')('gapsInScope: a changed link to a folder, of a name no path can hold, in the other Unicode form', async () => {
  const root = await makeRepo({ 'shared/a.css': '' });
  mkdirSync(path.join(root, 'src'));
  for (const [onDisk, named] of [[composed, split], [split, composed]] as const) {
    symlinkSync('../shared', path.join(root, `${onDisk}\\x`));
    const link = { ...odd(`${onDisk}\\x`), kind: 'folder' as const };
    const met = (changed: string) => gapsInScope(root, [link], scope(), () => false, [changed]);
    expect(met(`${named}\\x`)).toHaveLength(formsAreOne() ? 1 : 0);
    expect(met(`${named}\\x/notes.md`)).toEqual([]);
    expect(met(`${named}\\y`)).toEqual([]);
    rmSync(path.join(root, `${onDisk}\\x`));
  }
  await removeRepo(root);
});

// review 2 of #273, finding 1: a gap is dropped only where the two spellings are shown to be two entries
it('gapsInScope: the other Unicode form counts unless the file system shows that it is another entry', async () => {
  const root = await makeRepo({ [`${split}/A.swift`]: '// test input\n' });
  const met = (ownCode?: string, otherCode?: string) => {
    broken.clear();
    if (ownCode !== undefined) broken.set(path.join(root, split), ownCode);
    if (otherCode !== undefined) broken.set(path.join(root, composed), otherCode);
    return gapsInScope(root, [folder(split)], scope(`${composed}/A.swift`), () => true).length;
  };
  for (const code of ['EIO', 'EACCES', 'ENAMETOOLONG']) {
    expect([code, met(undefined, code), met(code), met(code, 'ENOENT'), met('ENOENT', code), met(code, 'EPERM')]).toEqual([code, 1, 1, 1, 1, 1]);
  }
  for (const gone of ['ENOENT', 'ENOTDIR']) expect([gone, met(undefined, gone), met(gone, gone)]).toEqual([gone, 0, 1]);
  expect(met('ENOENT', 'ENOTDIR')).toBe(1); // neither is there: nothing shows two entries
  await removeRepo(root);
});

// review 2 of #273, finding 7
it('gapsInScope: asks the file system once for each spelling of a gap, however many files changed', async () => {
  const root = await makeRepo({ [`${split}/A.swift`]: '// test input\n' });
  const files = scope(...Array.from({ length: 50 }, (_, i) => `${composed}/F${i}.swift`));
  for (const code of ['ENOENT', 'EIO']) { // another entry, and an answer that shows nothing
    broken.set(path.join(root, composed), code);
    vi.mocked(lstatSync).mockClear();
    expect(gapsInScope(root, [folder(split)], files, () => true)).toHaveLength(code === 'EIO' ? 1 : 0);
    expect(vi.mocked(lstatSync).mock.calls.map(([p]) => p)).toEqual([path.join(root, split), path.join(root, composed)]);
  }
  // the next call asks again: nothing is kept
  vi.mocked(lstatSync).mockClear();
  gapsInScope(root, [folder(split)], files, () => true);
  expect(vi.mocked(lstatSync)).toHaveBeenCalledTimes(2);
  await removeRepo(root);
});

it.skipIf(formsAreOne())('gapsInScope: a spelling too long for the file system to look up shows nothing, so the gap counts', async () => {
  const [short, long] = ['\u00e9'.repeat(120), 'e\u0301'.repeat(120)]; // 240 and 360 bytes; ext4 takes 255
  const root = await makeRepo({ 'src/a.css': '' });
  mkdirSync(path.join(root, 'src', short));
  expect(() => lstatSync(path.join(root, 'src', long))).toThrow('ENAMETOOLONG');
  expect(gapsInScope(root, [folder(`src/${short}`)], scope(`src/${long}/A.swift`), () => true)).toHaveLength(1);
  await removeRepo(root);
});

// review 1 of #273, finding 2: ext4 holds both as two folders, and a gap in one says nothing of the other
it.skipIf(formsAreOne())('gapsInScope: two folders whose names differ only by Unicode form are two', async () => {
  const root = await makeRepo({ [`${composed}/A.swift`]: '// test input\n', [`${split}/A.swift`]: '// test input\n' });
  for (const [onDisk, other] of [[composed, split], [split, composed]] as const) {
    expect(gapsInScope(root, [folder(onDisk)], scope(`${other}/A.swift`), () => true)).toEqual([]);
    expect(gapsInScope(root, [folder(onDisk)], scope(`${onDisk}/A.swift`), () => true)).toEqual([folder(onDisk)]);
  }
  await removeRepo(root);
});
