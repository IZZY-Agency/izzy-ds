// Issue #277: one name has two Unicode forms, precomposed (NFC, \u00e9) and decomposed (NFD, e\u0301). A glob in the other form
// than the disk's reaches what the file system finds by either, and only that. Names and contents are test inputs.
import { chmodSync, linkSync, lstatSync, mkdirSync, rmSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { repoPaths, walkRepo } from '../../src/core/glob.js';
import { makeRepo } from '../support/repo.js';
import { formsAreOne } from '../support/unicode.js';

// The real lstatSync, counted, but for a code a test puts here for a path (relative to the repository): ENOENT is how a volume that
// keeps the two forms apart answers for the one that is not there; no test can make a disk answer EIO.
const broken = vi.hoisted(() => new Map<string, string>());
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>();
  const look = vi.fn((...a: Parameters<typeof fs.lstatSync>) => {
    for (const [rel, code] of broken) if (String(a[0]).endsWith(`/${rel}`)) throw Object.assign(new Error(`${code}: test input`), { code });
    return fs.lstatSync(...a);
  });
  return { ...fs, lstatSync: look };
});
afterEach(() => broken.clear());
const asked = () => vi.mocked(lstatSync).mock.calls.length;
const counted = async <T>(run: () => T | Promise<T>): Promise<[T, number]> => {
  const before = asked();
  const answer = await run();
  return [answer, asked() - before];
};

const one = formsAreOne();
const [NFC, NFD] = ['Caf\u00e9', 'Cafe\u0301'];
const orders = [['NFD', 'NFC', NFD, NFC], ['NFC', 'NFD', NFC, NFD]] as const;
const locks = process.platform !== 'win32' && process.getuid?.() !== 0;

describe.each(orders)('a folder listed in %s, a glob typed in %s', (_d, _t, disk, typed) => {
  const tree = { [`src/${disk}/A.swift`]: '', [`src/${disk}/Sub/B.swift`]: '', [`src/x/${disk}/C.swift`]: '', 'src/plain/D.swift': '' };
  const inside = [`src/${disk}/A.swift`, `src/${disk}/Sub/B.swift`];

  it.runIf(one).each([
    ['a wildcard below', `src/${typed}/**/*.swift`, inside],
    ['a file by name', `src/${typed}/A.swift`, [inside[0]]],
    ['a folder below', `src/${typed}/Sub/**/*.swift`, [inside[1]]],
    ['a wildcard before', `**/${typed}/*.swift`, [inside[0], `src/x/${disk}/C.swift`]],
    ['a wildcard in the accented name', `src/${typed}*/*.swift`, [inside[0]]],
    ['a group in the accented name', `src/{${typed},x}/*.swift`, [inside[0]]],
    ['one character for the accented one', 'src/Caf?/*.swift', [inside[0]]],
  ])('reaches it: %s', async (_what, glob, files) => {
    const root = await makeRepo(tree);
    expect(await walkRepo(root, [glob])).toEqual({ files, links: [], gaps: [] });
    for (const f of files) expect(repoPaths(root).takes(f!, [glob])).toBe(true);
  });

  it.runIf(one)('an exclude in the other form leaves it out, wherever its wildcard is', async () => {
    const root = await makeRepo({ ...tree, [`src/${disk}/.hidden/E.swift`]: '' });
    const rest = [`src/x/${disk}/C.swift`, 'src/plain/D.swift'].sort();
    expect((await walkRepo(root, ['src/**/*.swift'], [`src/${typed}/**`])).files).toEqual(rest);
    expect((await walkRepo(root, ['src/**/*.swift'], [`**/${typed}/**`])).files).toEqual(['src/plain/D.swift']);
    const paths = repoPaths(root);
    expect(paths.takes(inside[0]!, ['src/**/*.swift'], [`src/${typed}/**`])).toBe(false);
    expect(paths.reaches(`src/${disk}/Sub`, ['src/**/*.swift'], [`src/${typed}/**`])).toBe(false);
    // the whole folder, dot entries included, as an exclude of a folder reads in its own form
    expect(paths.takes(`src/${disk}/.hidden/E.swift`, ['src/*/.hidden/*.swift'], [`src/${typed}/**`])).toBe(false);
  });

  it.runIf(one && locks)('a folder that cannot be listed is a gap, but one an exclude names', async () => {
    const root = await makeRepo(tree);
    chmodSync(path.join(root, 'src', disk), 0);
    try {
      const gap = [{ path: `src/${disk}`, kind: 'folder', why: 'unreadable', code: 'EACCES' }];
      for (const g of [`src/${typed}/**/*.swift`, `src/${typed}/A.swift`, `*/${typed}/*.swift`]) expect((await walkRepo(root, [g])).gaps).toEqual(gap);
      expect((await walkRepo(root, ['src/*/*.swift'], [`src/${typed}/**`])).gaps).toEqual([]);
      expect((await walkRepo(root, ['src/*/*.swift'], [`**/${typed}/**`])).gaps).toEqual([]);
      expect((await walkRepo(root, [`src/${typed}/*.swift`], [], { keep: (f) => f.endsWith('.swift'), rejectsIn: () => true })).gaps).toEqual([]);
      expect((await walkRepo(root, [`src/${typed}/*/*.swift`], [], { keep: (f) => f.endsWith('.swift'), rejectsIn: () => true })).gaps).toEqual(gap);
    } finally {
      chmodSync(path.join(root, 'src', disk), 0o755);
    }
  });

  it.runIf(one && process.platform !== 'win32')('a link on the way is named as the folder lists it', async () => {
    const root = await makeRepo({ 'other/A.swift': '' });
    mkdirSync(path.join(root, 'src'));
    symlinkSync('../other', path.join(root, 'src', disk));
    expect((await walkRepo(root, [`src/${typed}/*.swift`], [], { linkedFolders: true })).linkedFolders).toEqual([`src/${disk}`]);
  });

  // a volume that keeps the forms apart finds nothing under the form that is not there
  it('reaches nothing where the file system finds nothing by that form', async () => {
    const root = await makeRepo(tree);
    broken.set(`src/${typed}`, 'ENOENT');
    broken.set(`src/x/${typed}`, 'ENOENT');
    for (const g of [`src/${typed}/**/*.swift`, `**/${typed}/*.swift`]) expect((await walkRepo(root, [g])).files).toEqual([]);
    expect((await walkRepo(root, [`src/${disk}/*.swift`], [`src/${typed}/**`])).files).toEqual([inside[0]]);
    expect(repoPaths(root).takes(inside[0]!, [`src/${typed}/*.swift`])).toBe(false);
  });

  // The side that says something: a file counts as one of the globs', and is not taken out, where the answer can't be told
  it('counts for a glob and not for an exclude where the file system does not tell', async () => {
    const root = await makeRepo(tree);
    broken.set(`src/${typed}`, 'EIO');
    const paths = repoPaths(root);
    expect(paths.takes(inside[0]!, [`src/${typed}/*.swift`])).toBe(true);
    expect(paths.takes(inside[0]!, ['src/**/*.swift'], [`src/${typed}/**`])).toBe(true);
    expect(paths.takes(inside[0]!, ['src/**/*.swift'], [`**/${typed}/*.swift`])).toBe(true);
    expect(paths.reaches(`src/${disk}`, [`src/${typed}/*.swift`])).toBe(true);
    expect(paths.reaches(`src/${disk}`, ['src/*/*.swift'], [`src/${typed}/**`])).toBe(true);
    expect((await walkRepo(root, ['src/*/*.swift'], [`src/${typed}/**`])).files).toContain(inside[0]);
  });

  it('a deleted file is judged by the folder that is still there', async () => {
    const root = await makeRepo(tree);
    const gone = `src/${disk}/\u00e9t\u00e9.swift`;
    expect(repoPaths(root).takes(gone, [`src/${typed}/*.swift`])).toBe(one);
    expect(repoPaths(root).takes(gone, ['src/**/*.swift'], [`src/${typed}/*.swift`])).toBe(!one); // as the folder shows one entry
    broken.set(`src/${typed}`, 'ENOENT');
    expect(repoPaths(root).takes(gone, [`src/${typed}/*.swift`])).toBe(false);
    rmSync(path.join(root, 'src', disk), { recursive: true }); // the folder too: nothing tells, so it counts
    expect(repoPaths(root).takes(gone, [`src/${typed}/*.swift`])).toBe(true);
  });
});

it('what matches as written is never taken away, and asks nothing', async () => {
  const root = await makeRepo({ [`src/${NFD}/A.swift`]: '' });
  // two characters for the letter and its accent: this glob reads the disk's own form, and would not read the other
  expect(await counted(async () => (await walkRepo(root, ['src/Caf??/*.swift'])).files)).toEqual([[`src/${NFD}/A.swift`], 0]);
  expect(await counted(async () => (await walkRepo(root, [`src/${NFD}/*.swift`])).files)).toEqual([[`src/${NFD}/A.swift`], 0]);
});

it('an ASCII repository asks the file system nothing, whatever the globs hold', async () => {
  const root = await makeRepo(Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`src/d${i}/A.swift`, ''])));
  const [walk, calls] = await counted(() => walkRepo(root, ['src/**/*.swift', `src/${NFC}/**`, `**/${NFD}/*`], [`**/${NFC}/**`, `src/${NFD}/**`]));
  expect([walk.files.length, calls]).toEqual([40, 0]);
});

it.runIf(one)('asks twice for each accented name, however many files, globs and questions, and keeps the answers for one run', async () => {
  const root = await makeRepo(Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`src/${NFD}/F${i}.swift`, ''])));
  const run = {};
  const globs = [`src/${NFC}/*.swift`, `**/${NFC}/F1*.swift`];
  expect((await counted(() => walkRepo(root, globs, [], { run })))[1]).toBe(2);
  expect((await counted(() => walkRepo(root, globs, [`src/${NFC}/F2*.swift`], { run })))[1]).toBe(0);
  expect((await counted(() => repoPaths(root, run).takes(`src/${NFD}/F3.swift`, globs)))[1]).toBe(0);
  // another run, or none, asks again
  expect((await counted(() => walkRepo(root, globs, [], { run: {} })))[1]).toBe(2);
  expect((await counted(() => repoPaths(root).takes(`src/${NFD}/F3.swift`, globs)))[1]).toBe(2);
});

it('the answers of one run are kept for each root by itself', async () => {
  const [a, b] = [await makeRepo({ [`src/${NFD}/A.swift`]: '' }), await makeRepo({ [`src/${NFD}/A.swift`]: '' })];
  const run = {};
  broken.set(`${path.basename(b)}/src/${NFC}`, 'ENOENT');
  expect([a, b].map((root) => repoPaths(root, run).takes(`src/${NFD}/A.swift`, [`src/${NFC}/*.swift`]))).toEqual([one, false]);
});

describe('named: which walked paths a changed path names', () => {
  it('as written, or in the other form where both are one entry or nothing tells', async () => {
    const root = await makeRepo({ [`src/${NFD}.css`]: '', 'src/a.css': '' });
    const walked = ['src/a.css', `src/${NFD}.css`];
    expect(repoPaths(root).named(walked, [`src/${NFD}.css`])).toEqual([`src/${NFD}.css`]);
    expect(repoPaths(root).named(walked, [`src/${NFC}.css`, 'src/b.css'])).toEqual(one ? [`src/${NFD}.css`] : []);
    broken.set(`src/${NFC}.css`, 'ENOENT');
    expect(repoPaths(root).named(walked, [`src/${NFC}.css`])).toEqual([]);
    broken.set(`src/${NFC}.css`, 'EIO');
    expect(repoPaths(root).named(walked, [`src/${NFC}.css`])).toEqual([`src/${NFD}.css`]);
  });
});

// Linux keeps the two forms apart, as two folders: each glob reads its own (CI's Linux job runs these)
describe.skipIf(one)('two folders whose names differ only by form (a volume that keeps them apart)', () => {
  it('a glob, an exclude and a changed path are about their own folder', async () => {
    const root = await makeRepo({ [`src/${NFC}/A.swift`]: '', [`src/${NFD}/A.swift`]: '' });
    for (const [, , disk, other] of orders) {
      for (const g of [`src/${disk}/*.swift`, `**/${disk}/*.swift`]) expect((await walkRepo(root, [g])).files).toEqual([`src/${disk}/A.swift`]);
      for (const x of [`src/${disk}/**`, `**/${disk}/**`]) expect((await walkRepo(root, ['src/**/*.swift'], [x])).files).toEqual([`src/${other}/A.swift`]);
      expect(repoPaths(root).named([`src/${disk}/A.swift`], [`src/${other}/A.swift`])).toEqual([]);
    }
  });
  it('also where their files are hard links of each other', async () => {
    const root = await makeRepo({ [`src/${NFC}/A.swift`]: '' });
    mkdirSync(path.join(root, 'src', NFD));
    linkSync(path.join(root, 'src', NFC, 'A.swift'), path.join(root, 'src', NFD, 'A.swift'));
    expect((await walkRepo(root, [`src/${NFC}/*.swift`])).files).toEqual([`src/${NFC}/A.swift`]);
    expect(repoPaths(root).named([`src/${NFD}/A.swift`], [`src/${NFC}/A.swift`])).toEqual([]);
  });
});
