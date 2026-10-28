// File names and file contents in this suite ('orig', 'new', 'a/b.css', …) are test inputs.
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  UnsafePathError,
  isRepoPath,
  readTextSafe,
  removeFileSafe,
  resolveInside,
  sha256,
  toRepoPath,
  writeFileSafe,
} from '../../src/core/safe-fs.js';

// Creating symlinks needs elevated rights on Windows.
const noSymlinks = process.platform === 'win32';

let tmp: string; // per-test scratch dir; `root` and everything "outside" it live here
let root: string;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'izzy-ds-safe-fs-'));
  root = path.join(tmp, 'root');
  fs.mkdirSync(root);
});
afterEach(() => {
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

// Runs `fn` while fs.promises[name] also runs `after` once its real call returns: a stand-in for a concurrent
// process changing the tree between safe-fs's check and its use. syncBuiltinESMExports carries the patch to
// `import * as fsp from 'node:fs/promises'` in safe-fs.
async function withRace(name: 'mkdir' | 'lstat', after: (p: string) => void, fn: () => Promise<void>): Promise<void> {
  const fsp = fs.promises as unknown as Record<string, (p: string, ...rest: unknown[]) => Promise<unknown>>;
  const real = fsp[name];
  fsp[name] = async (p, ...rest) => {
    const result = await real(p, ...rest);
    after(String(p));
    return result;
  };
  syncBuiltinESMExports();
  try {
    await fn();
  } finally {
    fsp[name] = real;
    syncBuiltinESMExports();
  }
}
// Moves root/sub aside and puts a symlink to `outside` in its place.
const swapForSymlink = (outside: string) => {
  fs.renameSync(path.join(root, 'sub'), path.join(root, 'sub-moved'));
  fs.symlinkSync(outside, path.join(root, 'sub'));
};

describe('containment', () => {
  for (const rel of ['../outside.txt', '/etc/hosts', 'a/../../x']) {
    it(`rejects '${rel}'`, async () => {
      await expectUnsafe(resolveInside(root, rel), rel);
      await expectUnsafe(readTextSafe(root, rel), rel);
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
    expect(await resolveInside(root, '.')).toBe(fs.realpathSync(root));
  });

  it('resolveInside returns the real path of a file that does not exist yet', async () => {
    expect(await resolveInside(root, 'a/b/c.txt')).toBe(path.join(fs.realpathSync(root), 'a', 'b', 'c.txt'));
  });

  it.skipIf(noSymlinks)('rejects a path through a directory symlink that points outside root', async () => {
    const outside = path.join(tmp, 'outside');
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, 'keep.txt'), 'outside');
    fs.symlinkSync(outside, path.join(root, 'out'));
    for (const rel of ['out/keep.txt', 'out/new.txt', 'out/sub/new.txt']) {
      await expectUnsafe(resolveInside(root, rel), rel);
      await expectUnsafe(readTextSafe(root, rel), rel);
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

  it.skipIf(noSymlinks)('follows a directory symlink that stays inside root', async () => {
    fs.mkdirSync(path.join(root, 'real'));
    fs.symlinkSync('real', path.join(root, 'alias'));
    await writeFileSafe(root, 'alias/f.txt', 'via alias');
    expect(read(root, 'real', 'f.txt')).toBe('via alias');
    expect(await resolveInside(root, 'alias/f.txt')).toBe(path.join(fs.realpathSync(root), 'real', 'f.txt'));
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

  it('write cleans up its temp file when the rename fails', async () => {
    fs.mkdirSync(path.join(root, 't'));
    await expect(writeFileSafe(root, 't', 'x')).rejects.toThrow();
    expect(tmpFiles(root)).toEqual([]);
    expect(fs.readdirSync(path.join(root, 't'))).toEqual([]);
  });

  it.skipIf(noSymlinks)('refuses to rename into a parent swapped for an outside symlink mid-write', async () => {
    const outside = path.join(tmp, 'outside');
    fs.mkdirSync(outside);
    fs.mkdirSync(path.join(root, 'sub'));
    let swapped = false;
    await withRace('mkdir', () => { if (!swapped) { swapped = true; swapForSymlink(outside); } }, async () => {
      await expectUnsafe(writeFileSafe(root, 'sub/f.txt', 'x'), 'sub/f.txt');
    });
    expect(swapped).toBe(true);
    expect(fs.readdirSync(outside)).toEqual([]); // nothing renamed there, and the temp file was cleaned up
  });

  it('refuses to write or remove the root itself', async () => {
    for (const rel of ['.', '']) {
      await expectUnsafe(writeFileSafe(root, rel, 'x'), rel);
      await expectUnsafe(removeFileSafe(root, rel), rel);
    }
    expect(fs.readdirSync(tmp)).toEqual(['root']); // no `root.izzy-tmp-*` next to it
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

  it("rejects a missing file with code 'ENOENT'", async () => {
    const err = await readTextSafe(root, 'missing/f.txt').then(() => undefined, (e: unknown) => e);
    expect(err).not.toBeInstanceOf(UnsafePathError);
    expect((err as NodeJS.ErrnoException).code).toBe('ENOENT');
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
    await withRace('lstat', onLstat, async () => {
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
