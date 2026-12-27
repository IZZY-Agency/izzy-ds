// Issue #277: one name has two Unicode forms, precomposed (NFC, \u00e9) and decomposed (NFD, e\u0301). A glob in the other form
// than the disk's reaches what the file system finds by either, and only that. Names and contents are test inputs.
import { chmodSync, linkSync, lstatSync, mkdirSync, readdirSync, rmSync, symlinkSync, type BigIntStats } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { repoPaths, sameEntry, walkRepo } from '../../src/core/glob.js';
import { makeRepo } from '../support/repo.js';
import { formsAreOne } from '../support/unicode.js';

// The real lstatSync, counted, but for a code a test puts here for a path (relative to the repository): ENOENT is how a volume that
// keeps the two forms apart answers for the one that is not there; no test can make a disk answer EIO.
// `told` puts other numbers into the answer for a path: a volume that gives no inode, or a file with a second name. `listedToo` adds
// a name to a folder's listing, as a volume that keeps the forms apart lists both.
const broken = vi.hoisted(() => new Map<string, string>());
const told = vi.hoisted(() => new Map<string, { ino?: bigint; nlink?: bigint }>());
const listedToo = vi.hoisted(() => new Map<string, string>());
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>();
  const look = vi.fn((...a: Parameters<typeof fs.lstatSync>) => {
    const at = String(a[0]).replaceAll('\\', '/'); // Windows joins with a backslash
    for (const [rel, code] of broken) if (at.endsWith(`/${rel}`)) throw Object.assign(new Error(`${code}: test input`), { code });
    const stat = fs.lstatSync(...a);
    for (const [rel, numbers] of told) if (at.endsWith(`/${rel}`)) Object.assign(stat as BigIntStats, numbers);
    return stat;
  });
  const names = (dir: string) => {
    const at = dir.replaceAll('\\', '/');
    return [...fs.readdirSync(dir), ...[...listedToo].filter(([rel]) => at.endsWith(`/${rel}`)).map(([, name]) => name)];
  };
  return { ...fs, lstatSync: look, readdirSync: vi.fn(names) };
});
afterEach(() => {
  for (const m of [broken, told, listedToo]) m.clear();
});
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

  it.runIf(one && locks)('also where the glob holds one name in each form', async () => {
    const at = `src/${disk}/${disk}`;
    const root = await makeRepo({ [`${at}/Sub/A.swift`]: '' });
    chmodSync(path.join(root, at), 0);
    try {
      const only = { keep: (f: string) => f.endsWith('.swift'), rejectsIn: () => true };
      expect((await walkRepo(root, [`src/${NFC}/${NFD}/*/*.swift`], [], only)).gaps).toEqual([{ path: at, kind: 'folder', why: 'unreadable', code: 'EACCES' }]);
    } finally {
      chmodSync(path.join(root, at), 0o755);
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

it('a path that one glob matches as written asks nothing, whichever glob stands first', async () => {
  const root = await makeRepo({ [`src/${NFC}/a.css`]: '' });
  const file = `src/${NFC}/a.css`;
  const both = ['src/Caf??/*.css', 'src/**/*.css'];
  for (const globs of [both, [...both].reverse()]) {
    expect(await counted(async () => (await walkRepo(root, globs)).files)).toEqual([[file], 0]);
    expect(await counted(() => repoPaths(root).matches(file, globs))).toEqual([true, 0]);
    expect(await counted(() => repoPaths(root).reaches(`src/${NFC}`, globs))).toEqual([true, 0]);
  }
  const outs = [`src/${NFD}/**`, `src/${NFC}/**`];
  for (const exclude of [outs, [...outs].reverse()]) {
    expect(await counted(async () => (await walkRepo(root, ['src/**/*.css'], exclude)).files)).toEqual([[], 0]);
    expect(await counted(() => repoPaths(root).takes(file, ['src/**/*.css'], exclude))).toEqual([false, 0]);
    expect(await counted(() => repoPaths(root).reaches(`src/${NFC}`, ['src/**/*.css'], exclude))).toEqual([false, 0]);
  }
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

describe.each(orders)('a wildcard that counts the characters of one form: a folder listed in %s, a path given in %s', (_d, _t, disk, given) => {
  // `Caf??` holds the letter and its accent as two characters, `Caf?` as one: each is the same folder where both forms are
  it.runIf(one).each(['src/Caf??/*.css', 'src/Caf?/*.css'])('%s matches either spelling, and the walk agrees', async (glob) => {
    const root = await makeRepo({ [`src/${disk}/a.css`]: '' });
    for (const name of [disk, given]) expect(repoPaths(root).matches(`src/${name}/a.css`, [glob])).toBe(true);
    expect((await walkRepo(root, [glob])).files).toEqual([`src/${disk}/a.css`]);
  });

  it.runIf(one)('with a name typed in the other form further on', async () => {
    const root = await makeRepo({ [`src/${disk}/${disk}.css`]: '' });
    expect(repoPaths(root).matches(`src/${given}/${given}.css`, [`src/Caf??/${NFC}.css`])).toBe(true);
    expect((await walkRepo(root, [`src/Caf??/${NFC}.css`])).files).toEqual([`src/${disk}/${disk}.css`]);
  });

  it('not where the file system keeps the forms apart', async () => {
    const root = await makeRepo({ [`src/${NFC}/a.css`]: '' });
    broken.set(`src/${NFD}`, 'ENOENT');
    expect(repoPaths(root).matches(`src/${NFC}/a.css`, ['src/Caf??/*.css'])).toBe(false);
  });
});

// `Cafe*` names the decomposed form only by its first letters: a file nobody named must not go unchecked for it
it('an exclude is not read in the decomposed form: the file is checked', async () => {
  const root = await makeRepo({ [`src/${NFC}.css`]: '' });
  expect((await walkRepo(root, ['src/Cafe*'])).files).toEqual(one ? [`src/${NFC}.css`] : []);
  expect(repoPaths(root).leavesOut(`src/${NFC}.css`, ['src/Cafe*'])).toBe(false);
  expect((await walkRepo(root, ['src/*.css'], ['src/Cafe*'])).files).toEqual([`src/${NFC}.css`]);
});

describe('sameEntry: equal numbers are one entry only where the entry can have no second name', () => {
  const [a, b] = [`src/${NFD}.css`, `src/${NFC}.css`];
  const linked = async () => {
    const root = await makeRepo({ [a]: '' });
    mkdirSync(path.join(root, 'other'));
    linkSync(path.join(root, a), path.join(root, 'other/second.css'));
    return root;
  };
  it.runIf(one)('a file with a second name elsewhere is one entry where the folder lists one spelling', async () => {
    expect(sameEntry(await linked(), a, b)).toBe('one');
  });
  it.runIf(one)('it is two entries where the folder lists both spellings', async () => {
    const root = await linked();
    listedToo.set('src', `${NFC}.css`);
    expect(sameEntry(root, a, b)).toBe('two');
    expect(repoPaths(root).leavesOut(a, [b])).toBe(false);
  });
  it.runIf(one)('a folder, and a file with one name, are asked no listing', async () => {
    const root = await makeRepo({ [a]: '', [`src/${NFD}/x.css`]: '' });
    vi.mocked(readdirSync).mockClear();
    expect([sameEntry(root, a, b), sameEntry(root, `src/${NFD}`, `src/${NFC}`)]).toEqual(['one', 'one']);
    expect(readdirSync).not.toHaveBeenCalled();
  });
  it.runIf(one)('a folder of many files with a second name is listed once for a run', async () => {
    const files = Array.from({ length: 20 }, (_, i) => `src/${NFD}-${i}.css`);
    const root = await makeRepo(Object.fromEntries(files.map((f) => [f, ''])));
    mkdirSync(path.join(root, 'other'));
    for (const [i, f] of files.entries()) linkSync(path.join(root, f), path.join(root, `other/${i}.css`));
    vi.mocked(readdirSync).mockClear();
    expect((await walkRepo(root, ['src/*.css'], [`src/${NFC}-*.css`])).files).toEqual([]);
    expect(readdirSync).toHaveBeenCalledTimes(1);
  });
  it.runIf(one)('a volume that gives no inode shows nothing', async () => {
    const root = await makeRepo({ [a]: '' });
    for (const p of [a, b]) told.set(p, { ino: 0n });
    expect(sameEntry(root, a, b)).toBe('unknown');
    expect([repoPaths(root).matches(a, [b]), repoPaths(root).leavesOut(a, [b])]).toEqual([true, false]);
    broken.set(b, 'ENOENT'); // but a name that is not there is another one
    expect(sameEntry(root, a, b)).toBe('two');
  });
  it.runIf(one)('other numbers are another entry', async () => {
    const root = await makeRepo({ [a]: '' });
    told.set(b, { ino: 5n });
    expect(sameEntry(root, a, b)).toBe('two');
  });
  it('two names of one file in two folders are two entries', async () => {
    const root = await makeRepo({ 'src/x/a.css': '' });
    mkdirSync(path.join(root, 'src/y'));
    linkSync(path.join(root, 'src/x/a.css'), path.join(root, 'src/y/a.css'));
    expect(sameEntry(root, 'src/x/a.css', 'src/y/a.css')).toBe('two');
    expect(sameEntry(root, 'src/x/a.css', 'src/x/a.css')).toBe('one');
  });
  it.runIf(one && locks)('a folder that cannot be listed shows nothing of a file with a second name', async () => {
    const root = await linked();
    chmodSync(path.join(root, 'src'), 0o311);
    try {
      expect(sameEntry(root, a, b)).toBe('unknown');
    } finally {
      chmodSync(path.join(root, 'src'), 0o755);
    }
  });
  it.runIf(one)('each spelling of a name with two accents is asked for by itself', async () => {
    const [disk, composed, partly] = ['e\u0301te\u0301', '\u00e9t\u00e9', '\u00e9te\u0301'].map((n) => `src/${n}.css`) as [string, string, string];
    const root = await makeRepo({ [disk]: '' });
    broken.set(partly, 'ENOENT');
    const paths = repoPaths(root);
    expect([paths.named([disk], [composed]), paths.named([disk], [partly])]).toEqual([[disk], []]);
  });
});

it.runIf(one && locks)('an exclude takes a folder out only for the form in which a glob reaches it', async () => {
  // `Caf??` reaches the folder as listed, and `.hidden` below it, which `**/<name>/**` does not take out
  const root = await makeRepo({ [`src/${NFD}/.hidden/bad.css`]: '', [`src/${NFD}/ok.css`]: '' });
  const exclude = [`**/${NFC}/**`];
  chmodSync(path.join(root, 'src', NFD), 0);
  try {
    const gap = [{ path: `src/${NFD}`, kind: 'folder', why: 'unreadable', code: 'EACCES' }];
    expect((await walkRepo(root, ['src/Caf??/.hidden/*.css'], exclude)).gaps).toEqual(gap);
    expect(repoPaths(root).reaches(`src/${NFD}`, ['src/Caf??/.hidden/*.css'], exclude)).toBe(true);
    // a glob that finds no dotfile there finds nothing: each of its files is left out
    expect((await walkRepo(root, ['src/Caf??/*.css'], exclude)).gaps).toEqual([]);
  } finally {
    chmodSync(path.join(root, 'src', NFD), 0o755);
  }
});

it.runIf(one && locks)('a glob that is also an exclude still reaches the folder it fits only as decomposed', async () => {
  const both = 'src/Caf??/*.css';
  for (const [disk, reached] of [[NFC, true], [NFD, false]] as const) {
    const root = await makeRepo({ [`src/${disk}/bad.css`]: '' });
    // a file there is checked: an exclude is not read in the decomposed form
    expect((await walkRepo(root, [both], [both])).files).toEqual(reached ? [`src/${disk}/bad.css`] : []);
    chmodSync(path.join(root, 'src', disk), 0);
    try {
      expect((await walkRepo(root, [both], [both])).gaps).toEqual(reached ? [{ path: `src/${disk}`, kind: 'folder', why: 'unreadable', code: 'EACCES' }] : []);
    } finally {
      chmodSync(path.join(root, 'src', disk), 0o755);
    }
  }
});
it('a glob that is also an exclude in the other form of the folder reaches nothing, but where nothing tells', async () => {
  const root = await makeRepo({ [`src/${NFD}/a.css`]: '' });
  const both = [`src/${NFC}/*.css`];
  expect(repoPaths(root).reaches(`src/${NFD}`, both, both)).toBe(false);
  broken.set(`src/${NFC}`, 'EIO'); // then a file there counts for the glob and not for the exclude
  expect(repoPaths(root).takes(`src/${NFD}/a.css`, both, both)).toBe(true);
  expect(repoPaths(root).reaches(`src/${NFD}`, both, both)).toBe(true);
});

// A volume that keeps the forms apart, and one below it that does not: only the names whose spellings differ are asked about
describe.runIf(one)('a repository over two volumes with different rules', () => {
  const [mount, typed] = [`src/${NFC}/mount/E\u0301cran`, `src/${NFC}/mount/\u00c9cran`];
  const tree = { [`${mount}/bad.css`]: '' };
  it('a glob typed in the other form below the mount reaches the file', async () => {
    const root = await makeRepo(tree);
    broken.set(`src/${NFD}`, 'ENOENT');
    for (const g of [`${typed}/*.css`, `${typed}/bad.css`]) {
      expect((await walkRepo(root, [g])).files).toEqual([`${mount}/bad.css`]);
      expect(repoPaths(root).takes(`${mount}/bad.css`, [g])).toBe(true);
    }
    expect((await walkRepo(root, ['src/**/*.css'], [`${typed}/**`])).files).toEqual([]);
    expect(repoPaths(root).named([`${mount}/bad.css`], [`${typed}/bad.css`])).toEqual([`${mount}/bad.css`]);
  });
  it('a deleted file is judged by the nearest folder that is there: below the mount', async () => {
    const root = await makeRepo(tree);
    broken.set(`src/${NFD}`, 'ENOENT');
    expect(repoPaths(root).leavesOut(`${mount}/\u00e9t\u00e9.css`, [`${mount}/e\u0301te\u0301.css`])).toBe(true);
  });
  it('a deleted file is judged by the nearest folder that is there: above it', async () => {
    const root = await makeRepo({ [`src/${NFC}/a.css`]: '' });
    broken.set(`src/${NFD}`, 'ENOENT');
    expect(repoPaths(root).takes(`src/${NFC}/\u00e9t\u00e9.css`, [`src/${NFC}/e\u0301te\u0301.css`])).toBe(false);
  });
});

describe('named: which walked paths a changed path names', () => {
  it('as written, or in the other form where both are one entry or nothing tells', async () => {
    const root = await makeRepo({ [`src/${NFD}.css`]: '', 'src/a.css': '' });
    const walked = ['src/a.css', `src/${NFD}.css`];
    expect(repoPaths(root).named(walked, [`src/${NFD}.css`])).toEqual([`src/${NFD}.css`]);
    expect(repoPaths(root).named(walked, [`src/${NFC}.css`, 'src/b.css'])).toEqual(one ? [`src/${NFD}.css`] : []);
    const asks = (name: string) => repoPaths(root).finder(walked)(name);
    expect([asks('src/a.css'), asks('src/b.css'), asks(`src/${NFD}.css`), asks(`src/${NFC}.css`)]).toEqual([['src/a.css'], [], [`src/${NFD}.css`], one ? [`src/${NFD}.css`] : []]);
    broken.set(`src/${NFC}.css`, 'ENOENT');
    expect(repoPaths(root).named(walked, [`src/${NFC}.css`])).toEqual([]);
    expect(asks(`src/${NFC}.css`)).toEqual([]);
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
  it('two names of one file in one folder are two entries', async () => {
    const root = await makeRepo({ [`src/${NFC}.css`]: '' });
    linkSync(path.join(root, 'src', `${NFC}.css`), path.join(root, 'src', `${NFD}.css`));
    expect(sameEntry(root, `src/${NFC}.css`, `src/${NFD}.css`)).toBe('two');
    for (const [, , disk, other] of orders) {
      expect((await walkRepo(root, ['src/*.css'], [`src/${disk}.css`])).files).toEqual([`src/${other}.css`]);
      expect(repoPaths(root).named([`src/${disk}.css`], [`src/${other}.css`])).toEqual([]);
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
