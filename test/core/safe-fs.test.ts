// File names and file contents in this suite ('orig', 'new', 'a/b.css', …) are test inputs.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  UnsafePathError,
  digestStable,
  holdsFolder,
  isRepoPath,
  mkdirSafe,
  readBytesSafe,
  readBytesStable,
  readTextCapped,
  readTextCappedNoLink,
  readTextHeadSafe,
  readTextSafe,
  removeFileSafe,
  makeScratchDir,
  removeTreeSafe,
  resolveInside,
  sha256,
  toRepoPath,
  writeFileSafe,
} from '../../src/core/safe-fs.js';
import { onMac, skipOrFail } from '../helpers/mac-only.js';
import { mkfifo, noFifos, releaseFifos } from '../helpers/fifo.js';
import { tempDir } from '../helpers/temp.js';
import { limit } from '../helpers/limits.js';

// Creating symlinks needs elevated rights on Windows.
const noSymlinks = process.platform === 'win32';
// readTextSafe refuses a last-component symlink swap through O_NOFOLLOW, which Windows doesn't have.
const noNoFollow = fs.constants.O_NOFOLLOW === undefined;

let tmp: string; // per-test scratch dir; `root` and everything "outside" it live here
let root: string;

beforeEach(() => {
  tmp = tempDir('izzy-ds-safe-fs-');
  root = path.join(tmp, 'root');
  fs.mkdirSync(root);
});
afterEach(() => {
  releaseFifos();
  fs.rmSync(tmp, { recursive: true, force: true });
});

async function expectUnsafe(p: Promise<unknown>, rel: string): Promise<void> {
  const err = await p.then(() => undefined, (e: unknown) => e);
  expect(err).toBeInstanceOf(UnsafePathError);
  expect((err as UnsafePathError).name).toBe('UnsafePathError');
  expect((err as UnsafePathError).path).toBe(rel);
}
const tmpFiles = (dir: string) => fs.readdirSync(dir).filter((f) => f.includes('.izzy-tmp-'));
const read = (...parts: string[]) => fs.readFileSync(path.join(...parts), 'utf8');

// Runs `fn` while each hooked fs.promises function also runs its hook once its real call returns (a hook in
// `rejected`: once it rejects): a stand-in for a concurrent process changing the tree between safe-fs's check and
// its use. syncBuiltinESMExports carries the patch to `import * as fsp from 'node:fs/promises'` in safe-fs.
type Hooked = 'mkdir' | 'lstat' | 'open' | 'realpath' | 'stat';
type Hook = (p: string) => void;
type FsCall = (p: string, ...rest: unknown[]) => Promise<unknown>;
async function withRace(
  hooks: Partial<Record<Hooked, Hook>>,
  fn: () => Promise<void>,
  rejected: Partial<Record<Hooked, Hook>> = {},
): Promise<void> {
  const fsp = fs.promises as unknown as Record<Hooked, FsCall>;
  const saved = new Map<Hooked, FsCall>();
  for (const name of new Set([...Object.keys(hooks), ...Object.keys(rejected)] as Hooked[])) {
    const real = fsp[name];
    saved.set(name, real);
    fsp[name] = async (p, ...rest) => {
      let result: unknown;
      try {
        result = await real(p, ...rest);
      } catch (err) {
        rejected[name]?.(String(p));
        throw err;
      }
      hooks[name]?.(String(p));
      return result;
    };
  }
  syncBuiltinESMExports();
  try {
    await fn();
  } finally {
    for (const [name, real] of saved) fsp[name] = real;
    syncBuiltinESMExports();
  }
}
const isTmp = (p: string) => p.includes('.izzy-tmp-');
// Moves root/sub aside and puts a symlink to `outside` in its place.
const swapForSymlink = (outside: string) => {
  fs.renameSync(path.join(root, 'sub'), path.join(root, 'sub-moved'));
  fs.symlinkSync(outside, path.join(root, 'sub'));
};

// Expected real paths use realpathSync.native, as safe-fs does (fs.promises.realpath is the native one): on Windows
// the plain realpathSync can keep an 8.3 short name that the native one expands.
describe('containment', () => {
  // Windows forms are refused on every host; any `..` segment is refused, even one that stays inside root; so is
  // an empty segment (a trailing or doubled '/') or a '.' segment, which would otherwise name a different entry
  // ('a/' and 'a/.' -> 'a'). Only '.' itself names the root.
  for (const rel of ['../outside.txt', '/etc/hosts', 'a/../../x', 'a/../b', '..', 'C:\\Windows\\x', 'C:a', '..\\..\\x', 'a\\b', 'a/', 'a//b', 'a/b/',
    'a/.', './a', 'a/./b', './.']) {
    it(`rejects '${rel}'`, async () => {
      await expectUnsafe(resolveInside(root, rel), rel);
      await expectUnsafe(readTextSafe(root, rel), rel);
      await expectUnsafe(readBytesSafe(root, rel), rel);
      await expectUnsafe(writeFileSafe(root, rel, 'x'), rel);
      await expectUnsafe(removeFileSafe(root, rel), rel);
      expect(fs.readdirSync(tmp)).toEqual(['root']);
      expect(fs.readdirSync(root)).toEqual([]);
    });
  }

  it('rejects an absolute path even inside root, and a NUL byte', async () => {
    const abs = path.join(root, 'a.txt');
    await expectUnsafe(resolveInside(root, abs), abs);
    await expectUnsafe(writeFileSafe(root, abs, 'x'), abs);
    await expectUnsafe(resolveInside(root, 'a\u0000b'), 'a\u0000b');
    expect(fs.readdirSync(root)).toEqual([]);
  });

  it("resolveInside(root, '.') returns the real root", async () => {
    expect(await resolveInside(root, '.')).toBe(fs.realpathSync.native(root));
  });

  it('resolveInside returns the real path of a file that does not exist yet', async () => {
    expect(await resolveInside(root, 'a/b/c.txt')).toBe(path.join(fs.realpathSync.native(root), 'a', 'b', 'c.txt'));
  });

  // Concurrent writes into one new directory (the rendered cache's entries in one run): a write's realpath of the
  // missing directory fails just before another write's mkdir creates it, and its lstat then finds a real directory,
  // not a symlink that can't be resolved.
  const createOnFailedRealpath = (rel: string) => {
    let created = 0;
    const hook = (p: string) => {
      if (created > 0 || p !== path.join(fs.realpathSync.native(root), ...rel.split('/'))) return;
      created++;
      fs.mkdirSync(path.join(root, ...rel.split('/')), { recursive: true });
    };
    return { hook, created: () => created };
  };

  it('a write whose directory another write creates while it resolves the path still writes', async () => {
    const race = createOnFailedRealpath('a/b');
    await withRace({}, async () => {
      await writeFileSafe(root, 'a/b/f.txt', 'x');
    }, { realpath: race.hook });
    expect(race.created()).toBe(1);
    expect(read(root, 'a', 'b', 'f.txt')).toBe('x');
  });

  it('resolveInside resolves a directory that appears while it resolves the path', async () => {
    const race = createOnFailedRealpath('a/b');
    await withRace({}, async () => {
      expect(await resolveInside(root, 'a/b/c.txt')).toBe(path.join(fs.realpathSync.native(root), 'a', 'b', 'c.txt'));
    }, { realpath: race.hook });
    expect(race.created()).toBe(1);
  });

  it('a directory that keeps appearing and vanishing while the path resolves is refused after a few looks, not looped on', async () => {
    const dir = path.join(root, 'a');
    const real = path.join(fs.realpathSync.native(root), 'a');
    let flips = 0;
    // every failed realpath of root/a is followed by root/a appearing, and every lstat that finds it by it vanishing
    await withRace({ lstat: (p) => { if (p === real) fs.rmdirSync(dir); } }, async () => {
      await expectUnsafe(resolveInside(root, 'a/c.txt'), 'a/c.txt');
    }, { realpath: (p) => { if (p === real) { flips++; fs.mkdirSync(dir); } } });
    expect(flips).toBeGreaterThan(1);
    expect(flips).toBeLessThan(10);
  });

  it.skipIf(noSymlinks)('rejects a path through a directory symlink that points outside root', async () => {
    const outside = path.join(tmp, 'outside');
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, 'keep.txt'), 'outside');
    fs.symlinkSync(outside, path.join(root, 'out'));
    for (const rel of ['out/keep.txt', 'out/new.txt', 'out/sub/new.txt']) {
      await expectUnsafe(resolveInside(root, rel), rel);
      await expectUnsafe(readTextSafe(root, rel), rel);
      await expectUnsafe(readBytesSafe(root, rel), rel);
      await expectUnsafe(writeFileSafe(root, rel, 'x'), rel);
      await expectUnsafe(removeFileSafe(root, rel), rel);
    }
    expect(fs.readdirSync(outside)).toEqual(['keep.txt']);
    expect(read(outside, 'keep.txt')).toBe('outside');
  });

  it.skipIf(noSymlinks)('rejects a path through a dangling symlink, without creating its target', async () => {
    fs.symlinkSync(path.join(tmp, 'nowhere'), path.join(root, 'gone'));
    for (const rel of ['gone/x.txt', 'gone/sub/x.txt']) {
      await expectUnsafe(resolveInside(root, rel), rel);
      await expectUnsafe(writeFileSafe(root, rel, 'x'), rel);
    }
    expect(fs.existsSync(path.join(tmp, 'nowhere'))).toBe(false);
  });

  it.skipIf(noSymlinks)('rejects a symlink loop', async () => {
    fs.symlinkSync('l2', path.join(root, 'l1'));
    fs.symlinkSync('l1', path.join(root, 'l2'));
    for (const rel of ['l1', 'l1/x.txt']) {
      await expectUnsafe(resolveInside(root, rel), rel);
      await expectUnsafe(readTextSafe(root, rel), rel);
      await expectUnsafe(readBytesSafe(root, rel), rel);
      await expectUnsafe(writeFileSafe(root, rel, 'x'), rel);
      await expectUnsafe(removeFileSafe(root, rel), rel);
    }
    expect(fs.readdirSync(root).sort()).toEqual(['l1', 'l2']);
  });

  it.skipIf(noSymlinks)('follows a directory symlink that stays inside root', async () => {
    fs.mkdirSync(path.join(root, 'real'));
    fs.symlinkSync('real', path.join(root, 'alias'));
    await writeFileSafe(root, 'alias/f.txt', 'via alias');
    expect(read(root, 'real', 'f.txt')).toBe('via alias');
    expect(await resolveInside(root, 'alias/f.txt')).toBe(path.join(fs.realpathSync.native(root), 'real', 'f.txt'));
  });
});

describe('writeFileSafe', () => {
  it.skipIf(noSymlinks)('refuses to write when the target file is a symlink, even one pointing inside root', async () => {
    fs.writeFileSync(path.join(root, 'real.txt'), 'orig');
    fs.symlinkSync('real.txt', path.join(root, 'link.txt'));
    await expectUnsafe(writeFileSafe(root, 'link.txt', 'new'), 'link.txt');
    expect(read(root, 'real.txt')).toBe('orig');
    expect(fs.lstatSync(path.join(root, 'link.txt')).isSymbolicLink()).toBe(true);
    expect(tmpFiles(root)).toEqual([]);
  });

  it.skipIf(noSymlinks)('refuses to write when the target is a dangling symlink', async () => {
    fs.symlinkSync(path.join(tmp, 'missing.txt'), path.join(root, 'dangling.txt'));
    await expectUnsafe(writeFileSafe(root, 'dangling.txt', 'x'), 'dangling.txt');
    expect(fs.existsSync(path.join(tmp, 'missing.txt'))).toBe(false);
  });

  it('creates missing parent directories inside root', async () => {
    await writeFileSafe(root, 'a/b/c.txt', 'hi');
    expect(read(root, 'a', 'b', 'c.txt')).toBe('hi');
  });

  it('writes bytes as given', async () => {
    await writeFileSafe(root, 'bin', new Uint8Array([0, 255, 10]));
    expect([...fs.readFileSync(path.join(root, 'bin'))]).toEqual([0, 255, 10]);
  });

  it('write replaces a pre-existing file via temp file + rename', async () => {
    const file = path.join(root, 'f.txt');
    fs.writeFileSync(file, 'old');
    const before = fs.statSync(file, { bigint: true }).ino;
    await writeFileSafe(root, 'f.txt', 'new');
    expect(read(file)).toBe('new');
    expect(fs.statSync(file, { bigint: true }).ino).not.toBe(before); // a new inode: renamed into place, not written in place
    expect(tmpFiles(root)).toEqual([]);
  });

  it.skipIf(process.platform === 'win32')('write keeps the permission bits of the file it replaces', async () => {
    const file = path.join(root, 'run.sh');
    fs.writeFileSync(file, 'old');
    fs.chmodSync(file, 0o755);
    await writeFileSafe(root, 'run.sh', 'new');
    expect(fs.statSync(file).mode & 0o777).toBe(0o755);
  });

  it.skipIf(process.platform === 'win32')('replacing a 0600 file never exposes a temp file wider than 0600', async () => {
    const file = path.join(root, 'secret.json');
    fs.writeFileSync(file, 'old');
    fs.chmodSync(file, 0o600);
    const tmpModes: number[] = [];
    await withRace({ open: (p) => { if (isTmp(p)) tmpModes.push(fs.statSync(p).mode & 0o777); } }, async () => {
      await writeFileSafe(root, 'secret.json', 'new');
    });
    expect(tmpModes).toEqual([0o600]); // the mode right after the temp file was created
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
  });

  // issue #223: the caller's last word before its file takes the place
  it('beforeRename runs once the temp file is complete, and the file takes its place after it', async () => {
    fs.writeFileSync(path.join(root, 'f.txt'), 'old');
    const seen: string[][] = [];
    const beforeRename = async () => void seen.push([read(root, 'f.txt'), ...tmpFiles(root).map((t) => read(root, t))]);
    await writeFileSafe(root, 'f.txt', 'new', { beforeRename });
    expect(seen).toEqual([['old', 'new']]);
    expect(read(root, 'f.txt')).toBe('new');
    expect(tmpFiles(root)).toEqual([]);
  });

  it.each([undefined, '.izzy-tmp-0123456789abcdef'])('a beforeRename that throws leaves the target as it is, no temp file, and its own error (temp name: %s)', async (temp) => {
    fs.writeFileSync(path.join(root, 'f.txt'), 'old');
    const refusal = new Error('changed since it was read (test input)');
    const opts = { ...(temp === undefined ? {} : { temp }), beforeRename: () => Promise.reject(refusal) };
    await expect(writeFileSafe(root, 'f.txt', 'new', opts)).rejects.toBe(refusal);
    expect(read(root, 'f.txt')).toBe('old');
    await expect(writeFileSafe(root, 'none.txt', 'new', opts)).rejects.toBe(refusal);
    expect(fs.existsSync(path.join(root, 'none.txt'))).toBe(false);
    expect(tmpFiles(root)).toEqual([]);
  });

  it('removeFileSafe: beforeUnlink runs while the file is there; when it throws, the file stays; with no file it is not asked', async () => {
    fs.writeFileSync(path.join(root, 'f.txt'), 'old');
    const refusal = new Error('changed since it was read (test input)');
    await expect(removeFileSafe(root, 'f.txt', { beforeUnlink: () => Promise.reject(refusal) })).rejects.toBe(refusal);
    expect(read(root, 'f.txt')).toBe('old');
    const seen: string[] = [];
    const beforeUnlink = async () => void seen.push(read(root, 'f.txt'));
    await removeFileSafe(root, 'f.txt', { beforeUnlink });
    await removeFileSafe(root, 'f.txt', { beforeUnlink });
    expect(seen).toEqual(['old']);
    expect(fs.existsSync(path.join(root, 'f.txt'))).toBe(false);
  });

  it.skipIf(process.platform === 'win32')('removeFileSafe: a parent swapped for a link while beforeUnlink runs is refused, and both files stay', async () => {
    const outside = path.join(tmp, 'outside');
    for (const dir of [outside, path.join(root, 'sub')]) {
      fs.mkdirSync(dir);
      fs.writeFileSync(path.join(dir, 'manifest.json'), 'same');
    }
    const beforeUnlink = async () => swapForSymlink(outside);
    await expect(removeFileSafe(root, 'sub/manifest.json', { beforeUnlink })).rejects.toThrow(/its directory now resolves to/);
    expect([read(outside, 'manifest.json'), read(root, 'sub-moved', 'manifest.json')]).toEqual(['same', 'same']);
  });

  // A caller without the option runs what it ran before there was one: one look at the folder, then the unlink, with no
  // turn of the event loop given away in between. `before` is those statements, run under the same count.
  it('removeFileSafe without beforeUnlink: no extra turn before the unlink, and no second look at the folder', async () => {
    const fsp = fs.promises;
    const { realpath, unlink } = fsp;
    let looks = 0;
    let turns = 0;
    let atUnlink = -1;
    let watch = 0; // which look the running count belongs to
    const count = (mine: number) => () => {
      if (mine === watch && atUnlink < 0 && turns < 100) {
        turns += 1;
        queueMicrotask(count(mine));
      }
    };
    fsp.realpath = (async (p: string) => {
      const real = await realpath(p);
      looks += 1;
      turns = 0;
      queueMicrotask(count(++watch));
      return real;
    }) as typeof realpath;
    fsp.unlink = (p) => {
      atUnlink = turns;
      return unlink(p);
    };
    syncBuiltinESMExports();
    const run = async (fn: () => Promise<void>) => {
      fs.writeFileSync(path.join(root, 'f.txt'), 'old');
      [looks, atUnlink] = [0, -1];
      await fn();
      return { looks, turns: atUnlink };
    };
    try {
      const dir = fs.realpathSync.native(root);
      const look = async () => {
        if ((await fsp.realpath(dir)) !== dir) throw new Error('moved');
      };
      const before = await run(async () => {
        await look();
        await fsp.unlink(path.join(dir, 'f.txt'));
      });
      const without = await run(() => removeFileSafe(root, 'f.txt'));
      const withIt = await run(() => removeFileSafe(root, 'f.txt', { beforeUnlink: async () => undefined }));
      expect(before.turns).toBeGreaterThan(0);
      expect(without.turns).toBe(before.turns);
      expect(withIt.looks).toBe(without.looks + 1);
    } finally {
      Object.assign(fsp, { realpath, unlink });
      syncBuiltinESMExports();
    }
  });

  it('write cleans up its temp file when the rename fails', async () => {
    fs.mkdirSync(path.join(root, 't'));
    await expect(writeFileSafe(root, 't', 'x')).rejects.toThrow();
    expect(tmpFiles(root)).toEqual([]);
    expect(fs.readdirSync(path.join(root, 't'))).toEqual([]);
  });

  it.skipIf(noSymlinks)('refuses, before any temp file, a parent swapped for an outside symlink during mkdir', async () => {
    const outside = path.join(tmp, 'outside');
    fs.mkdirSync(outside);
    fs.mkdirSync(path.join(root, 'sub'));
    let swapped = false;
    const tmpOpens: string[] = [];
    const hooks = {
      mkdir: () => { if (!swapped) { swapped = true; swapForSymlink(outside); } },
      open: (p: string) => { if (isTmp(p)) tmpOpens.push(p); },
    };
    await withRace(hooks, async () => {
      await expectUnsafe(writeFileSafe(root, 'sub/f.txt', 'x'), 'sub/f.txt');
    });
    expect(swapped).toBe(true);
    expect(tmpOpens).toEqual([]); // refused right after mkdir: no temp file was ever created outside
    expect(fs.readdirSync(outside)).toEqual([]);
  });

  it.skipIf(noSymlinks)('refuses to rename into a parent swapped for an outside symlink after the temp file opens', async () => {
    const outside = path.join(tmp, 'outside');
    fs.mkdirSync(outside);
    fs.mkdirSync(path.join(root, 'sub'));
    let swapped = false;
    await withRace({ open: (p) => { if (!swapped && isTmp(p)) { swapped = true; swapForSymlink(outside); } } }, async () => {
      await expectUnsafe(writeFileSafe(root, 'sub/f.txt', 'x'), 'sub/f.txt');
    });
    expect(swapped).toBe(true);
    expect(fs.readdirSync(outside)).toEqual([]); // the rename never happened
    expect(fs.existsSync(path.join(root, 'sub-moved', 'f.txt'))).toBe(false);
  });

  it.skipIf(noSymlinks)('removes its temp file when a refused write can still reach it by path', async () => {
    // root/sub moves to root/sub-moved after the temp file opens, and a symlink to it takes its place: the
    // directory check refuses the write, and the temp file's old path still leads to it through the symlink.
    fs.mkdirSync(path.join(root, 'sub'));
    let swapped = false;
    const moved = path.join(root, 'sub-moved');
    await withRace({ open: (p) => { if (!swapped && isTmp(p)) { swapped = true; swapForSymlink(moved); } } }, async () => {
      await expectUnsafe(writeFileSafe(root, 'sub/f.txt', 'x'), 'sub/f.txt');
    });
    expect(swapped).toBe(true);
    expect(fs.readdirSync(moved)).toEqual([]); // no temp file, and the rename never happened
  });

  // Windows refuses to rename a directory while a file in it is open.
  it.skipIf(process.platform === 'win32')('a temp file its path no longer reaches stays in the moved directory, inside root, holding only the data', async () => {
    // The accepted residual: root/sub moves to root/sub-moved after the temp file opens and nothing takes its place.
    fs.mkdirSync(path.join(root, 'sub'));
    let moved = false;
    const onOpen = (p: string) => {
      if (moved || !isTmp(p)) return;
      moved = true;
      fs.renameSync(path.join(root, 'sub'), path.join(root, 'sub-moved'));
    };
    await withRace({ open: onOpen }, async () => {
      await expect(writeFileSafe(root, 'sub/f.txt', 'x')).rejects.toThrow();
    });
    expect(moved).toBe(true);
    expect(fs.readdirSync(tmp)).toEqual(['root']);
    expect(fs.readdirSync(root)).toEqual(['sub-moved']);
    const left = tmpFiles(path.join(root, 'sub-moved'));
    expect(left).toHaveLength(1);
    expect(fs.readdirSync(path.join(root, 'sub-moved'))).toEqual(left);
    expect(read(root, 'sub-moved', left[0]!)).toBe('x');
  });

  it("refuses 'a/' and 'a//b' instead of writing 'a' or 'a/b'", async () => {
    await expectUnsafe(writeFileSafe(root, 'a/', 'x'), 'a/');
    await expectUnsafe(writeFileSafe(root, 'a//b', 'x'), 'a//b');
    expect(fs.readdirSync(root)).toEqual([]);
    fs.writeFileSync(path.join(root, 'a'), 'kept');
    await expectUnsafe(removeFileSafe(root, 'a/'), 'a/');
    expect(read(root, 'a')).toBe('kept');
  });

  it("refuses 'a/.' and './a' instead of acting on 'a'", async () => {
    fs.writeFileSync(path.join(root, 'a'), 'kept');
    for (const rel of ['a/.', './a']) {
      await expectUnsafe(writeFileSafe(root, rel, 'x'), rel);
      await expectUnsafe(removeFileSafe(root, rel), rel);
      await expectUnsafe(readTextSafe(root, rel), rel);
    }
    expect(read(root, 'a')).toBe('kept');
    expect(fs.readdirSync(root)).toEqual(['a']);
  });

  it.skipIf(noSymlinks)('refuses a symlink leaf in an existing directory before any mkdir', async () => {
    fs.mkdirSync(path.join(root, 'd'));
    fs.writeFileSync(path.join(root, 'd', 'real.txt'), 'orig');
    fs.symlinkSync('real.txt', path.join(root, 'd', 'link.txt'));
    fs.symlinkSync(path.join('d', 'real.txt'), path.join(root, 'top.txt'));
    const mkdirs: string[] = [];
    await withRace({ mkdir: (p) => mkdirs.push(p) }, async () => {
      await expectUnsafe(writeFileSafe(root, 'd/link.txt', 'new'), 'd/link.txt');
      await expectUnsafe(writeFileSafe(root, 'top.txt', 'new'), 'top.txt');
    });
    expect(mkdirs).toEqual([]);
    expect(read(root, 'd', 'real.txt')).toBe('orig');
  });

  it('writes a file whose name is 255 bytes, the usual limit, with the temp file named apart from it', async () => {
    const name = 'n'.repeat(255); // test input: the longest name APFS and ext4 allow
    const tmpOpens: string[] = [];
    await withRace({ open: (p) => { if (isTmp(p)) tmpOpens.push(p); } }, async () => {
      await writeFileSafe(root, `d/${name}`, 'long');
    });
    expect(read(root, 'd', name)).toBe('long');
    expect(tmpOpens).toHaveLength(1);
    expect(path.dirname(tmpOpens[0]!)).toBe(fs.realpathSync.native(path.join(root, 'd')));
    expect(path.basename(tmpOpens[0]!)).toMatch(/^\.izzy-tmp-[0-9a-f]{16}$/);
    expect(fs.readdirSync(path.join(root, 'd'))).toEqual([name]);
  });

  it('refuses to write or remove the root itself', async () => {
    for (const rel of ['.', '']) {
      await expectUnsafe(writeFileSafe(root, rel, 'x'), rel);
      await expectUnsafe(removeFileSafe(root, rel), rel);
    }
    expect(fs.readdirSync(tmp)).toEqual(['root']); // no `.izzy-tmp-*` file next to it
  });
});

// Plan 3, Task 3, round 5 (the ruling on a kill between a folder's creation and its record): the apply makes each folder
// level itself, and records the folder's device and inode before anything is written into it.
describe('mkdirSafe', () => {
  it('makes exactly one folder and returns its device, inode and birth time', async () => {
    const made = await mkdirSafe(root, 'a');
    const st = fs.lstatSync(path.join(root, 'a'), { bigint: true });
    expect(st.isDirectory()).toBe(true);
    expect(made).toEqual({ dev: st.dev, ino: st.ino, birth: st.birthtimeNs });
    const inner = await mkdirSafe(root, 'a/b');
    expect(inner.ino).toBe(fs.lstatSync(path.join(root, 'a/b'), { bigint: true }).ino);
  });

  it('makes one level only: a missing parent rejects with the raw ENOENT error, and nothing is made', async () => {
    const err = await mkdirSafe(root, 'x/y').catch((e: unknown) => e);
    expect((err as NodeJS.ErrnoException).code).toBe('ENOENT');
    expect(fs.readdirSync(root)).toEqual([]);
  });

  it('never takes an entry already there: a folder or a file rejects with EEXIST', async () => {
    fs.mkdirSync(path.join(root, 'd'));
    fs.writeFileSync(path.join(root, 'f'), 'orig');
    for (const rel of ['d', 'f']) expect(((await mkdirSafe(root, rel).catch((e: unknown) => e)) as NodeJS.ErrnoException).code, rel).toBe('EEXIST');
    expect(read(root, 'f')).toBe('orig');
  });

  it('refuses the root itself and the paths writeFileSafe refuses', async () => {
    for (const rel of ['.', '../out', 'a/../b', '/abs', 'a//b', 'a/']) await expectUnsafe(mkdirSafe(root, rel), rel);
    expect(fs.readdirSync(tmp)).toEqual(['root']);
  });

  it.skipIf(noSymlinks)('refuses a link at the leaf, never following it', async () => {
    const outside = path.join(tmp, 'outside');
    fs.mkdirSync(outside);
    fs.symlinkSync(outside, path.join(root, 'link'));
    fs.symlinkSync(path.join(tmp, 'nowhere'), path.join(root, 'dangling'));
    await expectUnsafe(mkdirSafe(root, 'link'), 'link');
    await expectUnsafe(mkdirSafe(root, 'dangling'), 'dangling');
    expect(fs.readdirSync(outside)).toEqual([]);
    expect(fs.existsSync(path.join(tmp, 'nowhere'))).toBe(false);
  });

  it.skipIf(noSymlinks)('refuses a parent that leads out of the root, making nothing there', async () => {
    const outside = path.join(tmp, 'outside');
    fs.mkdirSync(outside);
    fs.symlinkSync(outside, path.join(root, 'sub'));
    await expectUnsafe(mkdirSafe(root, 'sub/new'), 'sub/new');
    expect(fs.readdirSync(outside)).toEqual([]);
  });

  // Plan 3, Task 3, rounds 6 and 7: with `place`, the folder is made under the caller's temp name beside it, handed to
  // `placing` with its identity, and only then renamed into place, so it never stands at `rel` before the caller has
  // recorded it.
  const TEMP_A = '.izzy-tmp-0123456789abcdef';
  it('with place: the folder reaches its name only after placing has its identity, from the temp name the caller gave', async () => {
    const seen: string[] = [];
    const made = await mkdirSafe(root, 'a', {
      temp: TEMP_A,
      placing: async (id) => {
        seen.push(...fs.readdirSync(root));
        expect(fs.lstatSync(path.join(root, TEMP_A), { bigint: true }).ino).toBe(id.ino);
      },
    });
    expect(seen).toEqual([TEMP_A]);
    expect(fs.readdirSync(root)).toEqual(['a']);
    expect(fs.lstatSync(path.join(root, 'a'), { bigint: true })).toMatchObject({ dev: made.dev, ino: made.ino, birthtimeNs: made.birth });
  });

  it('with place: a placing that throws leaves nothing, an entry put at the name before the last lstat is never replaced, and a temp name must be one', async () => {
    const err = await mkdirSafe(root, 'a', {
      temp: TEMP_A,
      placing: async () => {
        throw new Error('test input: the record could not be saved');
      },
    }).catch((e: unknown) => e);
    expect((err as Error).message).toBe('test input: the record could not be saved');
    expect(fs.readdirSync(root)).toEqual([]);
    const appeared = await mkdirSafe(root, 'b', {
      temp: TEMP_A,
      placing: async () => {
        fs.mkdirSync(path.join(root, 'b')); // test input: another folder put at the name before the last lstat
      },
    }).catch((e: unknown) => e);
    expect((appeared as NodeJS.ErrnoException).code).toBe('EEXIST');
    expect(fs.readdirSync(root)).toEqual(['b']);
    await expectUnsafe(mkdirSafe(root, 'c', { temp: '../c-temp', placing: async () => undefined }), 'c');
  });

  // Round 7, row 3 (the re-reviewer's repro A): Node has no rename that refuses to replace, so an entry made between the
  // last lstat and the rename meets the rename. The documented limit: only an empty folder is replaced; a file, a link
  // or a folder holding anything makes the rename fail, the team's entry stays, and no temp folder is left.
  describe.skipIf(noSymlinks)('with place, an entry made between the last lstat and the rename (the documented limit)', () => {
    const racing = async (plant: (dest: string) => void): Promise<{ code?: string; teamKept: boolean }> => {
      let teamIno: bigint | null = null;
      let outcome: { code?: string } = {};
      await withRace(
        {},
        async () => {
          outcome = await mkdirSafe(root, 'a', { temp: TEMP_A, placing: async () => undefined }).then(() => ({}), (e: NodeJS.ErrnoException) => ({ code: e.code }));
        },
        {
          // mkdirSafe's last lstat of `a` (after placing) finds nothing (ENOENT): the entry appears right after it
          lstat: (p) => {
            if (path.basename(p) === 'a' && teamIno === null && fs.readdirSync(root).includes(TEMP_A)) {
              plant(path.join(root, 'a'));
              teamIno = fs.lstatSync(path.join(root, 'a'), { bigint: true }).ino;
            }
          },
        },
      );
      expect(fs.readdirSync(root).filter((n) => n.startsWith('.izzy-tmp-'))).toEqual([]);
      return { ...outcome, teamKept: fs.lstatSync(path.join(root, 'a'), { bigint: true }).ino === teamIno };
    };
    it('an empty folder is replaced (the limit)', async () => {
      expect(await racing((d) => fs.mkdirSync(d))).toEqual({ teamKept: false });
    });
    it('a folder holding a file stays, and the rename fails', async () => {
      expect(await racing((d) => { fs.mkdirSync(d); fs.writeFileSync(path.join(d, 'team.md'), 'x'); })).toMatchObject({ code: 'ENOTEMPTY', teamKept: true });
    });
    for (const [what, plant] of [
      ['a file', (d: string) => fs.writeFileSync(d, 'x')],
      ['a link to a folder', (d: string) => { fs.mkdirSync(path.join(root, 'teamdir')); fs.symlinkSync('teamdir', d); }],
      ['a dangling link', (d: string) => fs.symlinkSync('nowhere', d)],
    ] as const) {
      it(`${what} stays, and the rename fails`, async () => {
        expect(await racing(plant)).toMatchObject({ code: 'ENOTDIR', teamKept: true });
      });
    }
  });

  it.skipIf(noSymlinks)('refuses a parent swapped for an outside link while it makes the folder', async () => {
    const outside = path.join(tmp, 'outside');
    fs.mkdirSync(outside);
    fs.mkdirSync(path.join(root, 'sub'));
    let swapped = false;
    await withRace({ mkdir: () => { if (!swapped) { swapped = true; swapForSymlink(outside); } } }, async () => {
      await expectUnsafe(mkdirSafe(root, 'sub/new'), 'sub/new');
    });
    expect(swapped).toBe(true);
    expect(fs.readdirSync(outside)).toEqual([]);
  });
});

// The directory re-check compares the folder, not only its spelling (Plan 3 Task 3): HFS+ stores a new folder's name
// decomposed (NFD), so a folder created as `Café` resolves to `Cafe` + U+0301 right after the mkdir.
describe('the directory identity check', () => {
  it.runIf(onMac())('writes, reads and removes in new non-ASCII folders on an HFS+ volume', async (ctx) => {
    // A scratch HFS+ image (no sudo needed), detached and deleted afterwards.
    const mount = path.join(tmp, 'mnt');
    const image = path.join(tmp, 'safe-fs.dmg');
    let attached = false;
    try {
      try {
        fs.mkdirSync(mount);
        execFileSync('hdiutil', ['create', '-size', '16m', '-fs', 'HFS+', '-volname', 'izzysafefs', '-layout', 'NONE', image], { stdio: 'ignore' });
        execFileSync('hdiutil', ['attach', '-nobrowse', '-mountpoint', mount, image], { stdio: 'ignore' });
        attached = true;
      } catch (err) {
        skipOrFail(ctx, 'hdiutil makes or mounts no HFS+ volume here', err);
      }
      const hfs = path.join(mount, 'r');
      fs.mkdirSync(hfs);
      await writeFileSafe(hfs, 'Café/Ünï/notes.md', 'one'); // two new folders
      expect(fs.readdirSync(hfs)).toEqual(['Café'.normalize('NFD')]); // the volume really stored it decomposed
      await writeFileSafe(hfs, 'Café/Ünï/notes.md', 'two'); // into the folders that now exist, NFD-stored
      await writeFileSafe(hfs, 'Café/other.md', 'three');
      expect(await readTextSafe(hfs, 'Café/Ünï/notes.md')).toBe('two');
      expect(await readTextSafe(hfs, 'Café/other.md')).toBe('three');
      await removeFileSafe(hfs, 'Café/Ünï/notes.md');
      expect(fs.readdirSync(path.join(hfs, 'Café'.normalize('NFD'), 'Ünï'.normalize('NFD')))).toEqual([]);
    } finally {
      if (attached) execFileSync('hdiutil', ['detach', '-force', mount], { stdio: 'ignore' });
    }
  }, limit(60_000));

  it.skipIf(noSymlinks)("refuses a folder swapped during mkdir for a link to the sibling spelled with the same name's NFD", async (ctx) => {
    const nfc = 'café';
    const nfd = 'café';
    fs.mkdirSync(path.join(root, nfd));
    if (fs.existsSync(path.join(root, nfc))) ctx.skip(); // this volume treats both spellings as one name (APFS, HFS+)
    let swapped = false;
    const hooks = {
      mkdir: (p: string) => {
        if (swapped || path.basename(p) !== nfc) return;
        swapped = true;
        fs.rmdirSync(p);
        fs.symlinkSync(nfd, p);
      },
    };
    await withRace(hooks, async () => {
      await expectUnsafe(writeFileSafe(root, `${nfc}/f.txt`, 'x'), `${nfc}/f.txt`);
    });
    expect(swapped).toBe(true);
    expect(fs.readdirSync(path.join(root, nfd))).toEqual([]);
  });

  it.skipIf(noSymlinks)('refuses a parent folder swapped the same way, which lstat of the folder itself would follow', async (ctx) => {
    const nfc = 'café';
    const nfd = 'café';
    fs.mkdirSync(path.join(root, nfd, 'sub'), { recursive: true });
    if (fs.existsSync(path.join(root, nfc))) ctx.skip(); // this volume treats both spellings as one name (APFS, HFS+)
    let swapped = false;
    const hooks = {
      mkdir: (p: string) => {
        if (swapped || path.basename(p) !== 'sub') return;
        swapped = true;
        fs.rmSync(path.join(root, nfc), { recursive: true });
        fs.symlinkSync(nfd, path.join(root, nfc));
      },
    };
    await withRace(hooks, async () => {
      await expectUnsafe(writeFileSafe(root, `${nfc}/sub/f.txt`, 'x'), `${nfc}/sub/f.txt`);
    });
    expect(swapped).toBe(true);
    expect(fs.readdirSync(path.join(root, nfd, 'sub'))).toEqual([]);
  });
});

describe('readTextSafe', () => {
  it('readTextSafe reads a plain file inside root', async () => {
    fs.mkdirSync(path.join(root, 'd'));
    fs.writeFileSync(path.join(root, 'd', 'f.txt'), 'héllo\n');
    expect(await readTextSafe(root, 'd/f.txt')).toBe('héllo\n');
  });

  it.skipIf(noSymlinks)('refuses a symlink pointing outside root', async () => {
    fs.writeFileSync(path.join(tmp, 'secret.txt'), 'outside');
    fs.symlinkSync(path.join(tmp, 'secret.txt'), path.join(root, 's.txt'));
    await expectUnsafe(readTextSafe(root, 's.txt'), 's.txt');
  });

  it.skipIf(noSymlinks)('follows a symlink that stays inside root', async () => {
    fs.writeFileSync(path.join(root, 'real.txt'), 'inside');
    fs.symlinkSync('real.txt', path.join(root, 'link.txt'));
    expect(await readTextSafe(root, 'link.txt')).toBe('inside');
  });

  it.skipIf(noSymlinks || noNoFollow)('refuses a read whose file was swapped for an outside symlink after it resolved', async () => {
    fs.writeFileSync(path.join(tmp, 'secret.txt'), 'outside');
    fs.writeFileSync(path.join(root, 'f.txt'), 'inside');
    let swapped = false;
    const onRealpath = (p: string) => {
      if (swapped || !p.endsWith(`${path.sep}f.txt`)) return;
      swapped = true;
      fs.renameSync(path.join(root, 'f.txt'), path.join(root, 'f-moved.txt'));
      fs.symlinkSync(path.join(tmp, 'secret.txt'), path.join(root, 'f.txt'));
    };
    await withRace({ realpath: onRealpath }, async () => {
      await expectUnsafe(readTextSafe(root, 'f.txt'), 'f.txt');
    });
    expect(swapped).toBe(true);
  });

  it("rejects a missing file with code 'ENOENT'", async () => {
    const err = await readTextSafe(root, 'missing/f.txt').then(() => undefined, (e: unknown) => e);
    expect(err).not.toBeInstanceOf(UnsafePathError);
    expect((err as NodeJS.ErrnoException).code).toBe('ENOENT');
  });
});

describe('readTextHeadSafe', () => {
  // Review codex-1 R13: a small file is read with a buffer of its size, so a large cap costs nothing up front.
  it('reads a small file whole under a cap no buffer could hold', async () => {
    fs.writeFileSync(path.join(root, 'f.txt'), 'héllo\n'); // test input
    expect(await readTextHeadSafe(root, 'f.txt', Number.MAX_SAFE_INTEGER)).toBe('héllo\n');
  });

  it('keeps the head up to the cap, dropping a character the cap cuts', async () => {
    fs.writeFileSync(path.join(root, 'f.txt'), 'héllo\n'); // 7 bytes; test input
    expect(await readTextHeadSafe(root, 'f.txt', 7)).toBe('héllo\n');
    expect(await readTextHeadSafe(root, 'f.txt', 3)).toBe('hé');
    expect(await readTextHeadSafe(root, 'f.txt', 2)).toBe('h');
    fs.writeFileSync(path.join(root, 'e.txt'), ''); // test input
    expect(await readTextHeadSafe(root, 'e.txt', 1024)).toBe('');
  });
});

describe('readTextCappedNoLink', () => {
  it('reads as readTextCapped does, and says so when there is no file', async () => {
    fs.mkdirSync(path.join(root, 'd'));
    fs.writeFileSync(path.join(root, 'd/f.txt'), 'héllo\n');
    expect(await readTextCappedNoLink(root, 'd/f.txt', 7)).toEqual({ text: 'héllo\n', tooLarge: false });
    expect(await readTextCappedNoLink(root, 'd/f.txt', 6)).toEqual({ text: '', tooLarge: true });
    await expect(readTextCappedNoLink(root, 'd/none.txt', 6)).rejects.toMatchObject({ code: 'ENOENT' });
  });
  it.skipIf(process.platform === 'win32')('refuses a link on the way or at the end, though it stays inside the root', async () => {
    fs.mkdirSync(path.join(root, 'd'));
    fs.writeFileSync(path.join(root, 'd/f.txt'), 'x');
    fs.symlinkSync('d', path.join(root, 'folder'));
    fs.symlinkSync('d/f.txt', path.join(root, 'file'));
    await expectUnsafe(readTextCappedNoLink(root, 'folder/f.txt', 6), 'folder/f.txt');
    await expectUnsafe(readTextCappedNoLink(root, 'file', 6), 'file');
  });
  it.skipIf(process.platform === 'win32').each<[string, () => void]>([
    ['the file, by a link', () => (fs.rmSync(path.join(root, 'd/f.txt')), fs.symlinkSync('../e/f.txt', path.join(root, 'd/f.txt')))],
    ['the file, by another file', () => fs.renameSync(path.join(root, 'e/f.txt'), path.join(root, 'd/f.txt'))],
    ['its folder, by a link', () => (fs.renameSync(path.join(root, 'd'), path.join(root, 'aside')), fs.symlinkSync('e', path.join(root, 'd')))],
    ['the file, by nothing', () => fs.rmSync(path.join(root, 'd/f.txt'))],
  ])('refuses what was swapped after it was looked at: %s', async (_name, swap) => {
    for (const d of ['d', 'e']) (fs.mkdirSync(path.join(root, d)), fs.writeFileSync(path.join(root, d, 'f.txt'), d));
    const lstat = fs.promises.lstat.bind(fs.promises);
    let swapped = false;
    vi.spyOn(fs.promises, 'lstat').mockImplementation((async (p: fs.PathLike) => {
      const st = await lstat(p);
      if (String(p).endsWith('f.txt') && !swapped) ((swapped = true), swap());
      return st;
    }) as typeof fs.promises.lstat);
    syncBuiltinESMExports();
    try {
      await expect(readTextCappedNoLink(root, 'd/f.txt', 6)).rejects.toBeInstanceOf(UnsafePathError);
      expect(swapped).toBe(true);
    } finally {
      vi.restoreAllMocks();
      syncBuiltinESMExports();
    }
  });
});

describe('readTextCapped', () => {
  it('returns the text of a file within the cap, and marks one past it', async () => {
    fs.writeFileSync(path.join(root, 'f.txt'), 'héllo\n'); // 7 bytes; test input
    expect(await readTextCapped(root, 'f.txt', 7)).toEqual({ text: 'héllo\n', tooLarge: false });
    expect(await readTextCapped(root, 'f.txt', 6)).toEqual({ text: '', tooLarge: true });
  });

  it('reads at most one byte past the cap from the checked descriptor, whatever the file size', async () => {
    const big = path.join(root, 'big.txt');
    fs.writeFileSync(big, 'x');
    fs.truncateSync(big, 4 * 1024 * 1024); // a sparse 4 MiB test input
    const probe = await fs.promises.open(big);
    const proto = Object.getPrototypeOf(probe) as { read: (...a: unknown[]) => Promise<{ bytesRead: number }>; readFile: (...a: unknown[]) => Promise<unknown> };
    await probe.close();
    const read = vi.spyOn(proto, 'read');
    const readFile = vi.spyOn(proto, 'readFile');
    try {
      expect(await readTextCapped(root, 'big.txt', 1024)).toEqual({ text: '', tooLarge: true });
      const bytes = (await Promise.all(read.mock.results.map((r) => r.value as Promise<{ bytesRead: number }>))).reduce((n, r) => n + r.bytesRead, 0);
      expect(bytes).toBeLessThanOrEqual(1025);
      expect(readFile).not.toHaveBeenCalled();
    } finally {
      read.mockRestore();
      readFile.mockRestore();
    }
  });

  it.skipIf(noSymlinks)('refuses a symlink pointing outside root, as readTextSafe does', async () => {
    fs.writeFileSync(path.join(tmp, 'secret.txt'), 'outside');
    fs.symlinkSync(path.join(tmp, 'secret.txt'), path.join(root, 's.txt'));
    await expectUnsafe(readTextCapped(root, 's.txt', 100), 's.txt');
  });
});

describe('readBytesSafe', () => {
  // test input: bytes that are not valid UTF-8, which a text read would replace with U+FFFD
  const BYTES = [0xff, 0xfe, 0x00, 0x80, 0xc3, 0x28, 0x0a];

  it('reads the bytes of a file inside root as they are', async () => {
    fs.mkdirSync(path.join(root, 'd'));
    fs.writeFileSync(path.join(root, 'd', 'f.bin'), new Uint8Array(BYTES));
    const got = await readBytesSafe(root, 'd/f.bin');
    expect(got).toBeInstanceOf(Uint8Array);
    expect([...got]).toEqual(BYTES);
    expect(await readTextSafe(root, 'd/f.bin')).toContain('\uFFFD'); // a text read decodes them lossily
  });

  it.skipIf(noSymlinks)('refuses a symlink pointing outside root', async () => {
    fs.writeFileSync(path.join(tmp, 'secret.bin'), new Uint8Array(BYTES));
    fs.symlinkSync(path.join(tmp, 'secret.bin'), path.join(root, 's.bin'));
    await expectUnsafe(readBytesSafe(root, 's.bin'), 's.bin');
  });

  it.skipIf(noSymlinks)('follows a symlink that stays inside root', async () => {
    fs.writeFileSync(path.join(root, 'real.bin'), new Uint8Array(BYTES));
    fs.symlinkSync('real.bin', path.join(root, 'link.bin'));
    expect([...(await readBytesSafe(root, 'link.bin'))]).toEqual(BYTES);
  });

  it.skipIf(noSymlinks || noNoFollow)('refuses a read whose file was swapped for an outside symlink after it resolved', async () => {
    fs.writeFileSync(path.join(tmp, 'secret.bin'), 'outside');
    fs.writeFileSync(path.join(root, 'f.bin'), 'inside');
    let swapped = false;
    const onRealpath = (p: string) => {
      if (swapped || !p.endsWith(`${path.sep}f.bin`)) return;
      swapped = true;
      fs.renameSync(path.join(root, 'f.bin'), path.join(root, 'f-moved.bin'));
      fs.symlinkSync(path.join(tmp, 'secret.bin'), path.join(root, 'f.bin'));
    };
    await withRace({ realpath: onRealpath }, async () => {
      await expectUnsafe(readBytesSafe(root, 'f.bin'), 'f.bin');
    });
    expect(swapped).toBe(true);
  });

  it("rejects a missing file with code 'ENOENT'", async () => {
    const err = await readBytesSafe(root, 'missing/f.bin').then(() => undefined, (e: unknown) => e);
    expect(err).not.toBeInstanceOf(UnsafePathError);
    expect((err as NodeJS.ErrnoException).code).toBe('ENOENT');
  });
});

// Only regular files are read. A FIFO's open would wait for a writer (a hang); a socket or device isn't file content.
describe('reads refuse what is not a regular file', () => {
  const reads = [
    ['readTextSafe', (r: string, rel: string) => readTextSafe(r, rel)],
    ['readBytesSafe', (r: string, rel: string) => readBytesSafe(r, rel)],
  ] as const;

  for (const [name, readOf] of reads) {
    it.skipIf(noFifos)(`${name} refuses a FIFO without blocking`, { timeout: 3000 }, async () => {
      mkfifo(path.join(root, 'pipe'));
      await expectUnsafe(readOf(root, 'pipe'), 'pipe');
      const err = await readOf(root, 'pipe').then(() => undefined, (e: unknown) => e);
      expect((err as Error).message).toBe('"pipe" is not a regular file (a FIFO, socket or device)');
    });

    it(`${name} refuses a directory`, async () => {
      fs.mkdirSync(path.join(root, 'd'));
      await expectUnsafe(readOf(root, 'd'), 'd');
      const err = await readOf(root, 'd').then(() => undefined, (e: unknown) => e);
      expect((err as Error).message).toBe('"d" is a directory, not a regular file');
    });

    it.skipIf(noSymlinks || noFifos)(`${name} refuses a symlink inside root that leads to a FIFO`, { timeout: 3000 }, async () => {
      mkfifo(path.join(root, 'pipe'));
      fs.symlinkSync('pipe', path.join(root, 'link'));
      await expectUnsafe(readOf(root, 'link'), 'link');
    });

    // The file is checked, then swapped for a FIFO before the open: the open must not wait, and the descriptor is
    // checked again.
    it.skipIf(noFifos)(`${name} refuses a file swapped for a FIFO after it was checked`, { timeout: 3000 }, async () => {
      fs.writeFileSync(path.join(root, 'f.txt'), 'inside');
      let swapped = false;
      const onStat = (p: string) => {
        if (swapped || !p.endsWith(`${path.sep}f.txt`)) return;
        swapped = true;
        fs.rmSync(path.join(root, 'f.txt'));
        mkfifo(path.join(root, 'f.txt'));
      };
      await withRace({ stat: onStat }, async () => {
        await expectUnsafe(readOf(root, 'f.txt'), 'f.txt');
      });
      expect(swapped).toBe(true);
    });
  }
});

describe('removeTreeSafe', () => {
  it('removes a folder and everything in it, and succeeds silently on a missing one', async () => {
    fs.mkdirSync(path.join(root, 'run/a/b'), { recursive: true });
    fs.writeFileSync(path.join(root, 'run/a/b/f.txt'), 'x');
    await removeTreeSafe(root, 'run');
    expect(fs.existsSync(path.join(root, 'run'))).toBe(false);
    await expect(removeTreeSafe(root, 'run')).resolves.toBeUndefined();
    await expect(removeTreeSafe(root, 'no/such/run')).resolves.toBeUndefined();
  });

  it('refuses the root itself, an empty path and a path outside the root', async () => {
    fs.writeFileSync(path.join(root, 'kept.txt'), 'kept');
    await expectUnsafe(removeTreeSafe(root, '.'), '.');
    await expectUnsafe(removeTreeSafe(root, ''), '');
    fs.mkdirSync(path.join(tmp, 'outside'));
    await expectUnsafe(removeTreeSafe(root, '../outside'), '../outside');
    expect(fs.existsSync(path.join(tmp, 'outside'))).toBe(true);
    expect(read(root, 'kept.txt')).toBe('kept');
  });

  it.skipIf(noSymlinks)('removes a link inside the tree, never what it points at', async () => {
    const outside = path.join(tmp, 'outside');
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, 'f.txt'), 'outside');
    fs.mkdirSync(path.join(root, 'run'));
    fs.symlinkSync(outside, path.join(root, 'run/dir-link'));
    fs.symlinkSync(path.join(outside, 'f.txt'), path.join(root, 'run/file-link'));
    await removeTreeSafe(root, 'run');
    expect(fs.existsSync(path.join(root, 'run'))).toBe(false);
    expect(fs.readFileSync(path.join(outside, 'f.txt'), 'utf8')).toBe('outside');
  });

  it.skipIf(noSymlinks)('refuses a folder that is itself a link, and one reached through a linked parent', async () => {
    const outside = path.join(tmp, 'outside');
    fs.mkdirSync(path.join(outside, 'run'), { recursive: true });
    fs.writeFileSync(path.join(outside, 'run/f.txt'), 'outside');
    fs.symlinkSync(path.join(outside, 'run'), path.join(root, 'run'));
    await expectUnsafe(removeTreeSafe(root, 'run'), 'run');
    expect(fs.lstatSync(path.join(root, 'run')).isSymbolicLink()).toBe(true);
    fs.symlinkSync(outside, path.join(root, 'parent'));
    await expectUnsafe(removeTreeSafe(root, 'parent/run'), 'parent/run');
    expect(fs.readFileSync(path.join(outside, 'run/f.txt'), 'utf8')).toBe('outside');
    // a link to a folder inside the root is refused too: the call names a folder, never where a link leads
    fs.mkdirSync(path.join(root, 'inner'));
    fs.symlinkSync(path.join(root, 'inner'), path.join(root, 'inner-link'));
    await expectUnsafe(removeTreeSafe(root, 'inner-link'), 'inner-link');
    expect(fs.existsSync(path.join(root, 'inner'))).toBe(true);
  });

  it('refuses a file: it removes folders only', async () => {
    fs.writeFileSync(path.join(root, 'f.txt'), 'kept');
    await expectUnsafe(removeTreeSafe(root, 'f.txt'), 'f.txt');
    expect(read(root, 'f.txt')).toBe('kept');
  });
});

// Issue #172, review 1, 1: the folder is for what a run must not write into the project, so it is never made in there.
describe('makeScratchDir', () => {
  afterEach(() => void vi.unstubAllEnvs());
  const temp = (dir: string) => ['TMPDIR', 'TEMP', 'TMP'].forEach((k) => vi.stubEnv(k, dir));

  it('makes a folder in the system temp folder and removes it with what it holds', async () => {
    const outside = fs.realpathSync.native(tempDir('izzy-ds-scratch-'));
    temp(outside);
    const s = await makeScratchDir('izzy-ds-x-', root);
    expect(path.dirname(s.dir)).toBe(outside);
    fs.writeFileSync(path.join(s.dir, 'a'), 'x');
    await s.remove();
    expect(fs.readdirSync(outside)).toEqual([]);
  });

  it.each(['the project itself', 'a folder in it', 'a link into it'])('refuses a temp folder that is %s, and creates nothing', async (kind) => {
    const inside = path.join(root, 'tmp');
    fs.mkdirSync(inside);
    let dir = kind === 'the project itself' ? root : inside;
    if (kind === 'a link into it') {
      if (noSymlinks) return;
      dir = path.join(tempDir('izzy-ds-scratch-'), 'link');
      fs.symlinkSync(inside, dir);
    }
    temp(dir);
    const before = fs.readdirSync(root, { recursive: true }).map(String).sort();
    await expect(makeScratchDir('izzy-ds-x-', root)).rejects.toThrow(/the system temp folder is inside the project.*set TMPDIR/);
    expect(fs.readdirSync(root, { recursive: true }).map(String).sort()).toEqual(before);
  });

  it('accepts a temp folder that holds the project', async () => {
    temp(tmp);
    const s = await makeScratchDir('izzy-ds-x-', root);
    expect(path.dirname(s.dir)).toBe(fs.realpathSync.native(tmp));
    await s.remove();
    expect(fs.readdirSync(tmp)).toEqual(['root']);
  });

  // Review 2, 1: glibc's realpath can keep the caller's case in a case-insensitive directory; macOS's gives the stored
  // one. So realpath is replaced here by one that keeps the case, and the volume's own stat answers for both spellings.
  it('refuses a temp folder in the project under another spelling that realpath keeps, and creates nothing', async (ctx) => {
    fs.mkdirSync(path.join(root, 'tmp'));
    const other = path.join(fs.realpathSync.native(tmp), 'ROOT', 'TMP');
    if (!fs.existsSync(other)) skipOrFail(ctx, 'this volume is case-sensitive');
    temp(other);
    const real = fs.promises.realpath;
    fs.promises.realpath = (async (p: string) => (p === other ? other : real(p))) as typeof real;
    syncBuiltinESMExports();
    try {
      await expect(makeScratchDir('izzy-ds-x-', root)).rejects.toThrow(/the system temp folder is inside the project.*set TMPDIR/);
    } finally {
      fs.promises.realpath = real;
      syncBuiltinESMExports();
    }
    expect(fs.readdirSync(root, { recursive: true })).toEqual(['tmp']);
  });

  // The stat results are test inputs: `/work` is a case-insensitive directory, so two spellings have one inode.
  describe('holdsFolder', () => {
    const at = (p: string) => path.resolve(p);
    const statOf = (inodes: Record<string, [dev: bigint, ino: bigint]>) => {
      const known = new Map(Object.entries(inodes).map(([p, [dev, ino]]) => [at(p), { dev, ino }]));
      return async (p: string) => known.get(p) ?? Promise.reject(new Error(`no stat result for ${p}`));
    };
    const disk = statOf({ '/': [1n, 2n], '/work': [1n, 10n], '/work/Repo': [1n, 11n], '/work/repo': [1n, 11n], '/work/repo/tmp': [1n, 12n], '/tmp': [2n, 11n], '/work/Repo/app': [1n, 13n] });

    it.each([
      ['the project under another spelling', '/work/Repo', '/work/repo', true],
      ['a folder below another spelling of the project', '/work/Repo', '/work/repo/tmp', true],
      ['the same inode number on another device', '/work/Repo', '/tmp', false],
      ['a folder that holds the project', '/work/Repo/app', '/work/repo', false],
    ])('%s', async (_what, project, dir, held) => {
      expect(await holdsFolder(at(project), at(dir), disk)).toBe(held);
    });

    it('takes no identity from inode 0, which a file system without inodes reports for every folder', async () => {
      const none = statOf({ '/': [1n, 0n], '/a': [1n, 0n], '/b': [1n, 0n] });
      expect(await holdsFolder(at('/a'), at('/b'), none)).toBe(false);
    });
  });
});

describe('removeFileSafe', () => {
  it("removeFileSafe refuses '../x' and symlinks, and succeeds silently on a missing file", async () => {
    fs.writeFileSync(path.join(tmp, 'x'), 'outside');
    await expectUnsafe(removeFileSafe(root, '../x'), '../x');
    expect(fs.existsSync(path.join(tmp, 'x'))).toBe(true);

    await expect(removeFileSafe(root, 'missing.txt')).resolves.toBeUndefined();
    await expect(removeFileSafe(root, 'no/such/dir.txt')).resolves.toBeUndefined();

    fs.writeFileSync(path.join(root, 'f.txt'), 'bye');
    await removeFileSafe(root, 'f.txt');
    expect(fs.existsSync(path.join(root, 'f.txt'))).toBe(false);

    if (!noSymlinks) {
      fs.writeFileSync(path.join(root, 'real.txt'), 'kept');
      fs.symlinkSync('real.txt', path.join(root, 'link.txt'));
      await expectUnsafe(removeFileSafe(root, 'link.txt'), 'link.txt');
      expect(fs.lstatSync(path.join(root, 'link.txt')).isSymbolicLink()).toBe(true);
      expect(read(root, 'real.txt')).toBe('kept');
    }
  });

  it.skipIf(noSymlinks)('removeFileSafe refuses to unlink in a parent swapped for an outside symlink', async () => {
    const outside = path.join(tmp, 'outside');
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, 'f.txt'), 'outside');
    fs.mkdirSync(path.join(root, 'sub'));
    fs.writeFileSync(path.join(root, 'sub', 'f.txt'), 'inside');
    let swapped = false;
    const onLstat = (p: string) => {
      if (!swapped && p.endsWith(path.join('sub', 'f.txt'))) { swapped = true; swapForSymlink(outside); }
    };
    await withRace({ lstat: onLstat }, async () => {
      await expectUnsafe(removeFileSafe(root, 'sub/f.txt'), 'sub/f.txt');
    });
    expect(swapped).toBe(true);
    expect(read(outside, 'f.txt')).toBe('outside');
  });
});

describe('toRepoPath', () => {
  it("toRepoPath(root, path.join(root, 'a', 'b.css')) is 'a/b.css'", () => {
    expect(toRepoPath(root, path.join(root, 'a', 'b.css'))).toBe('a/b.css');
  });

  it('toRepoPath with path.win32', () => {
    expect(toRepoPath('C:\\r', 'C:\\r\\a\\b.css', path.win32)).toBe('a/b.css');
  });

  it.skipIf(noSymlinks)('toRepoPath through a symlinked root', async () => {
    const real = path.join(tmp, 'real');
    const link = path.join(tmp, 'link');
    fs.mkdirSync(real);
    fs.symlinkSync(real, link);
    expect(toRepoPath(link, await resolveInside(link, 'a/b.css'))).toBe('a/b.css');
  });

  it('toRepoPath refuses a path outside root', () => {
    expect(() => toRepoPath(root, path.join(root, '..', 'x'))).toThrow(UnsafePathError);
    expect(() => toRepoPath('C:\\r', 'D:\\x', path.win32)).toThrow(UnsafePathError);
  });

  it('toRepoPath refuses the root itself', () => {
    expect(() => toRepoPath(root, root)).toThrow(UnsafePathError);
  });
});

describe('isRepoPath', () => {
  it('accepts repo-relative POSIX paths only', () => {
    for (const ok of ['a/b.css', '.izzy-ds/config.json', '..a/b', 'a..b']) expect(isRepoPath(ok), ok).toBe(true);
    for (const bad of ['', '/a', 'C:/a', 'C:a', 'a\\b', '../a', 'a/../b', './a', 'a//b', 'a/./b', 'a/', 'a\u0000b', 'a\u001fb', 'a\u007fb'])
      expect(isRepoPath(bad), JSON.stringify(bad)).toBe(false);
  });
});

describe('sha256', () => {
  it("sha256('abc')", () => {
    const want = 'sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
    expect(sha256('abc')).toBe(want);
    expect(sha256(new TextEncoder().encode('abc'))).toBe(want);
  });
});

describe('readBytesStable (review 1 of PR #67, T05: a digest is never of a file that changed while it was read)', () => {
  it('reads a file that holds still, capped', async () => {
    const root = fs.realpathSync.native(tempDir('izzy-stable-'));
    fs.writeFileSync(path.join(root, 'a.txt'), 'still (test input)\n');
    const r = await readBytesStable(root, 'a.txt', 1024);
    expect(Buffer.from(r.bytes).toString()).toBe('still (test input)\n');
    expect(r.tooLarge).toBe(false);
    expect((await readBytesStable(root, 'a.txt', 4)).tooLarge).toBe(true);
  });

  it('refuses a file whose size, mtime or inode changed between the descriptor checks around the read', async () => {
    const root = fs.realpathSync.native(tempDir('izzy-stable-'));
    const file = path.join(root, 'big.bin');
    fs.writeFileSync(file, Buffer.alloc(16 * 1024 * 1024, 1)); // 16 MiB of test input: 256 reads of 64 KiB
    let done = false;
    let t = 1_000_000_000;
    const touch = () => {
      if (done) return;
      fs.utimesSync(file, t, t++);
      setImmediate(touch);
    };
    setImmediate(touch);
    try {
      await expect(readBytesStable(root, 'big.bin', 64 * 1024 * 1024)).rejects.toThrow(/changed while it was read/);
    } finally {
      done = true;
    }
  });
});

describe('readBytesStable compares ctime too (review 2 of PR #67, X06)', () => {
  it('refuses a same-size rewrite during the read whose mtime is set back', async () => {
    const root = fs.realpathSync.native(tempDir('izzy-stable-'));
    const file = path.join(root, 'big.bin');
    fs.writeFileSync(file, Buffer.alloc(16 * 1024 * 1024, 1)); // 16 MiB of test input
    // a whole-second mtime, so setting it back restores it to the nanosecond
    const atime = 1_000_000_000;
    const mtime = 1_000_000_000;
    fs.utimesSync(file, atime, mtime);
    let done = false;
    let b = 2;
    const rewrite = () => {
      if (done) return;
      const fd = fs.openSync(file, 'r+');
      fs.writeSync(fd, Buffer.from([b++ & 0xff]), 0, 1, 0); // same size, other bytes
      fs.closeSync(fd);
      fs.utimesSync(file, atime, mtime); // mtime put back as it was
      setImmediate(rewrite);
    };
    setImmediate(rewrite);
    try {
      // the outcome as text: a resolved 16 MiB array would be pretty-printed by the matcher
      const outcome = await readBytesStable(root, 'big.bin', 64 * 1024 * 1024).then(
        () => 'read whole',
        (e: unknown) => String(e),
      );
      expect(outcome).toMatch(/changed while it was read/);
    } finally {
      done = true;
    }
  });

  it('passes an empty file and an untouched one', async () => {
    const root = fs.realpathSync.native(tempDir('izzy-stable-'));
    fs.writeFileSync(path.join(root, 'empty'), '');
    fs.writeFileSync(path.join(root, 'still'), 'still (test input)\n');
    expect(await readBytesStable(root, 'empty', 1024)).toEqual({ bytes: new Uint8Array(0), tooLarge: false });
    expect(Buffer.from((await readBytesStable(root, 'still', 1024)).bytes).toString()).toBe('still (test input)\n');
  });
});

// digestStable (trust store, executables past 64 MiB): readBytesStable's guarantees for a digest streamed in chunks.
describe('digestStable: a streamed digest with readBytesStable\'s guarantees', () => {
  // the FileHandle prototype, to watch each read the helper makes
  async function handleProto(file: string) {
    const probe = await fs.promises.open(file);
    const proto = Object.getPrototypeOf(probe) as { read: (...a: unknown[]) => Promise<{ bytesRead: number }> };
    await probe.close();
    return proto;
  }

  it('gives the same sha256 string as sha256 of readBytesStable\'s bytes: empty, small, and across many chunks', async () => {
    const files: [string, Uint8Array][] = [
      ['empty', new Uint8Array(0)],
      ['small', Buffer.from('small (test input)\n')],
      ['multi', Buffer.alloc(3 * 1024 * 1024 + 7, 'test input: bytes across chunks\n')],
    ];
    for (const [name, bytes] of files) {
      fs.writeFileSync(path.join(root, name), bytes);
      const old = await readBytesStable(root, name, 64 * 1024 * 1024);
      expect(await digestStable(root, name, 64 * 1024 * 1024)).toEqual({ digest: sha256(old.bytes), size: bytes.length, tooLarge: false });
    }
  });

  it('a file of exactly maxBytes is digested; one byte more is tooLarge with its size and not read at all', async () => {
    fs.writeFileSync(path.join(root, 'f.bin'), Buffer.alloc(4096, 7)); // test input
    expect((await digestStable(root, 'f.bin', 4096)).tooLarge).toBe(false);
    const proto = await handleProto(path.join(root, 'f.bin'));
    const read = vi.spyOn(proto, 'read');
    try {
      expect(await digestStable(root, 'f.bin', 4095)).toEqual({ tooLarge: true, size: 4096 });
      expect(read).not.toHaveBeenCalled();
    } finally {
      read.mockRestore();
    }
  });

  it('streams: every read goes into the one buffer of 1 MiB, at its start, a whole piece at a time (J4)', async () => {
    const big = path.join(root, 'big.bin');
    fs.writeFileSync(big, 'x');
    fs.truncateSync(big, 8 * 1024 * 1024); // a sparse 8 MiB test input
    const proto = await handleProto(big);
    const read = vi.spyOn(proto, 'read');
    try {
      expect((await digestStable(root, 'big.bin', 64 * 1024 * 1024)).tooLarge).toBe(false);
      const calls = read.mock.calls as [Uint8Array, number, number, number][];
      expect(calls.length).toBe(9); // 8 pieces, then the read that finds the end
      // one buffer reused, never a new one per piece and never one of the file's size: what a stream holds is that piece
      expect(new Set(calls.map((c) => c[0])).size).toBe(1);
      expect(calls[0]![0].length).toBe(1024 * 1024);
      // each read fills that buffer from its start, a whole 1 MiB piece (a reader that keeps every chunk reads 64 KiB ones)
      expect(calls.map((c) => [c[1], c[2]])).toEqual(calls.map(() => [0, 1024 * 1024]));
      expect(calls.map((c) => c[3])).toEqual(calls.map((_, i) => i * 1024 * 1024));
    } finally {
      read.mockRestore();
    }
  });

  it('a file that grows past maxBytes while it is read stops at one byte past it and changed while it was read', async () => {
    const file = path.join(root, 'grows.bin');
    fs.writeFileSync(file, Buffer.alloc(1024 * 1024, 1)); // test input
    const proto = await handleProto(file);
    const real = proto.read;
    let grown = false;
    const read = vi.spyOn(proto, 'read').mockImplementation(async function (this: unknown, ...a: unknown[]) {
      if (!grown) {
        grown = true;
        fs.appendFileSync(file, Buffer.alloc(4 * 1024 * 1024, 2)); // another process appends (test input)
      }
      return real.apply(this, a);
    });
    try {
      await expect(digestStable(root, 'grows.bin', 2 * 1024 * 1024)).rejects.toThrow(/changed while it was read/);
      const bytes = (await Promise.all(read.mock.results.map((r) => r.value as Promise<{ bytesRead: number }>))).reduce((n, r) => n + r.bytesRead, 0);
      expect(bytes).toBeLessThanOrEqual(2 * 1024 * 1024 + 1);
    } finally {
      read.mockRestore();
    }
  });

  // Runs `hook` once, just before the helper's first read of the file's content: after the stat before the read and
  // before the one after it, every time (review 1 of PR #134, J3: never a timer that may miss that interval).
  async function onFirstRead(file: string, hook: () => void) {
    const proto = await handleProto(file);
    const real = proto.read;
    let done = false;
    return vi.spyOn(proto, 'read').mockImplementation(async function (this: unknown, ...a: unknown[]) {
      if (!done) {
        done = true;
        hook();
      }
      return real.apply(this, a);
    });
  }

  it('refuses a file whose mtime changes during the read', async () => {
    const file = path.join(root, 'big.bin');
    fs.writeFileSync(file, Buffer.alloc(4 * 1024 * 1024, 1)); // 4 MiB of test input, written now
    const read = await onFirstRead(file, () => fs.utimesSync(file, 1_000_000_000, 1_000_000_000)); // a mtime in 2001
    try {
      await expect(digestStable(root, 'big.bin', 64 * 1024 * 1024)).rejects.toThrow(/changed while it was read/);
    } finally {
      read.mockRestore();
    }
  });

  it('refuses a same-size rewrite during the read whose mtime is set back: only its ctime differs (X06)', async () => {
    const file = path.join(root, 'big.bin');
    fs.writeFileSync(file, Buffer.alloc(4 * 1024 * 1024, 1)); // 4 MiB of test input
    fs.utimesSync(file, 1_000_000_000, 1_000_000_000); // a whole-second mtime, so setting it back restores it exactly
    const before = fs.statSync(file, { bigint: true });
    const read = await onFirstRead(file, () => {
      // rewrite one byte and put the mtime back until the file system shows another ctime (its clock may be coarse)
      const until = Date.now() + 5_000;
      for (let b = 2; fs.statSync(file, { bigint: true }).ctimeNs === before.ctimeNs; b++) {
        if (Date.now() > until) throw new Error('the file system kept the same ctime for 5 s (test setup)');
        const fd = fs.openSync(file, 'r+');
        fs.writeSync(fd, Buffer.from([b & 0xff]), 0, 1, 0); // same size, other bytes
        fs.closeSync(fd);
        fs.utimesSync(file, 1_000_000_000, 1_000_000_000);
      }
    });
    try {
      await expect(digestStable(root, 'big.bin', 64 * 1024 * 1024)).rejects.toThrow(/changed while it was read/);
    } finally {
      read.mockRestore();
    }
    const after = fs.statSync(file, { bigint: true });
    expect([after.size, after.mtimeNs, after.ino]).toEqual([before.size, before.mtimeNs, before.ino]); // the ctime alone tells
    expect(after.ctimeNs).not.toBe(before.ctimeNs);
  });

  it.skipIf(noSymlinks || noNoFollow)('refuses a file swapped for an outside symlink after it resolved', async () => {
    fs.writeFileSync(path.join(tmp, 'secret.bin'), 'outside');
    fs.writeFileSync(path.join(root, 'f.bin'), 'inside');
    let swapped = false;
    const onRealpath = (p: string) => {
      if (swapped || !p.endsWith(`${path.sep}f.bin`)) return;
      swapped = true;
      fs.renameSync(path.join(root, 'f.bin'), path.join(root, 'f-moved.bin'));
      fs.symlinkSync(path.join(tmp, 'secret.bin'), path.join(root, 'f.bin'));
    };
    await withRace({ realpath: onRealpath }, async () => {
      await expectUnsafe(digestStable(root, 'f.bin', 1024), 'f.bin');
    });
    expect(swapped).toBe(true);
  });

  it('refuses what is not a regular file', async () => {
    fs.mkdirSync(path.join(root, 'd'));
    await expectUnsafe(digestStable(root, 'd', 1024), 'd');
  });
});
