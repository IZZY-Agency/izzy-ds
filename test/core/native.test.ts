import { execFileSync } from 'node:child_process';
import fs, { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sha256, UnsafePathError } from '../../src/core/safe-fs.js';
import { loadNativeManifest, NativeIntegrityError, verifiedNativePath } from '../../src/core/native.js';

const MANIFEST = 'native-dist/manifest.json';
const REL = 'native-dist/tool.bin';
const BYTES = 'test input: native tool bytes'; // test input, not a real binary
const noSymlinks = process.platform === 'win32'; // creating symlinks needs elevated rights on Windows
const noNoFollow = fs.constants.O_NOFOLLOW === undefined;

// `pkg` sits one level inside this test's own temp dir, so the "outside the package" files below land in `tmp`,
// never directly in os.tmpdir().
let tmp: string;
let pkg: string;
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'izzy-native-'));
  pkg = join(tmp, 'pkg');
  mkdirSync(join(pkg, 'native-dist'), { recursive: true });
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

// Runs `fn` while fs.promises.realpath also runs `after` once each real call returns: a stand-in for a change on
// disk between safe-fs's resolve and its open. syncBuiltinESMExports carries the patch into safe-fs's import.
async function afterRealpath(after: (p: string) => void, fn: () => Promise<void>): Promise<void> {
  const fsp = fs.promises as unknown as { realpath: (p: string, ...rest: unknown[]) => Promise<string> };
  const real = fsp.realpath;
  fsp.realpath = async (p, ...rest) => {
    const result = await real(p, ...rest);
    after(String(p));
    return result;
  };
  syncBuiltinESMExports();
  try {
    await fn();
  } finally {
    fsp.realpath = real;
    syncBuiltinESMExports();
  }
}

// Makes a FIFO at `p` and runs `fn`. A read that opens the FIFO would block until a writer comes, so a writer comes
// after a second: a regression then fails on the error message instead of hanging the run.
async function withFifo(p: string, fn: () => Promise<void>): Promise<void> {
  execFileSync('mkfifo', [p]);
  const unblock = setInterval(() => {
    try {
      fs.closeSync(fs.openSync(p, fs.constants.O_WRONLY | fs.constants.O_NONBLOCK));
    } catch {
      // ENXIO: no reader yet
    }
  }, 1000);
  try {
    await fn();
  } finally {
    clearInterval(unblock);
  }
}

// `shown` is the path as the message shows it: quoted for a native file, bare for the manifest.
async function expectNotRegular(p: Promise<unknown>, path: string, shown: string): Promise<void> {
  const err = await p.then(() => undefined, (e: unknown) => e);
  expect(err).toBeInstanceOf(NativeIntegrityError);
  expect((err as NativeIntegrityError).path).toBe(path);
  expect((err as NativeIntegrityError).message).toBe(`${shown} is not a regular file`);
}

function setup(files: Record<string, string>): void {
  writeFileSync(join(pkg, MANIFEST), JSON.stringify({ version: 1, files }));
}

async function expectIntegrity(p: Promise<unknown>, path: string): Promise<void> {
  const err = await p.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(NativeIntegrityError);
  expect((err as NativeIntegrityError).name).toBe('NativeIntegrityError');
  expect((err as NativeIntegrityError).path).toBe(path);
}

describe('verifiedNativePath', () => {
  it('returns the absolute path when the digest matches', async () => {
    writeFileSync(join(pkg, REL), BYTES);
    setup({ [REL]: sha256(BYTES) });
    expect(await verifiedNativePath(REL, pkg)).toBe(realpathSync.native(join(pkg, REL)));
  });
  it('rejects a file not in the manifest', async () => {
    writeFileSync(join(pkg, REL), BYTES);
    setup({});
    await expectIntegrity(verifiedNativePath(REL, pkg), REL);
  });
  it('rejects a file missing on disk', async () => {
    setup({ [REL]: sha256(BYTES) });
    await expectIntegrity(verifiedNativePath(REL, pkg), REL);
  });
  it('rejects a file with one changed byte', async () => {
    writeFileSync(join(pkg, REL), 'test input: native tool bytez');
    setup({ [REL]: sha256(BYTES) });
    await expectIntegrity(verifiedNativePath(REL, pkg), REL);
  });
  it.skipIf(process.platform === 'win32')('rejects a symlink even with the right digest', async () => {
    writeFileSync(join(pkg, 'native-dist/real.bin'), BYTES);
    symlinkSync(join(pkg, 'native-dist/real.bin'), join(pkg, REL));
    setup({ [REL]: sha256(BYTES) });
    await expectIntegrity(verifiedNativePath(REL, pkg), REL);
  });
  it('rejects a directory listed in the manifest', async () => {
    mkdirSync(join(pkg, REL));
    setup({ [REL]: sha256(BYTES) });
    await expectNotRegular(verifiedNativePath(REL, pkg), REL, JSON.stringify(REL));
  });
  it.skipIf(process.platform === 'win32')('rejects a FIFO without opening it', async () => {
    setup({ [REL]: sha256('') });
    await withFifo(join(pkg, REL), () => expectNotRegular(verifiedNativePath(REL, pkg), REL, JSON.stringify(REL)));
  });
  it('rejects UnsafePathError for a rel escaping the package', async () => {
    const rel = 'native-dist/../../escape.bin';
    writeFileSync(join(tmp, 'escape.bin'), BYTES); // join(pkg, rel) lands here
    setup({ [rel]: sha256(BYTES) });
    await expect(verifiedNativePath(rel, pkg)).rejects.toBeInstanceOf(UnsafePathError);
  });
  it.skipIf(noSymlinks || noNoFollow)('refuses a file swapped for a symlink after it was checked, even with the right digest', async () => {
    writeFileSync(join(pkg, REL), BYTES);
    writeFileSync(join(tmp, 'outside.bin'), BYTES); // same bytes: only the no-follow read can tell
    setup({ [REL]: sha256(BYTES) });
    let swapped = false;
    const swap = (p: string) => {
      if (swapped || !p.endsWith(`${sep}tool.bin`)) return;
      swapped = true;
      renameSync(join(pkg, REL), join(pkg, 'native-dist/tool-moved.bin'));
      symlinkSync(join(tmp, 'outside.bin'), join(pkg, REL));
    };
    await afterRealpath(swap, async () => {
      await expect(verifiedNativePath(REL, pkg)).rejects.toBeInstanceOf(UnsafePathError);
    });
    expect(swapped).toBe(true);
  });
});

describe('loadNativeManifest', () => {
  it('loads a valid manifest', async () => {
    setup({ [REL]: sha256(BYTES) });
    expect(await loadNativeManifest(pkg)).toEqual({ version: 1, files: { [REL]: sha256(BYTES) } });
  });
  it('rejects invalid JSON', async () => {
    writeFileSync(join(pkg, MANIFEST), '{ not json'); // test input
    await expectIntegrity(loadNativeManifest(pkg), MANIFEST);
  });
  it('rejects version 2', async () => {
    writeFileSync(join(pkg, MANIFEST), JSON.stringify({ version: 2, files: {} }));
    await expectIntegrity(loadNativeManifest(pkg), MANIFEST);
  });
  it('rejects a malformed digest', async () => {
    setup({ [REL]: 'sha256:ABC' });
    await expectIntegrity(loadNativeManifest(pkg), MANIFEST);
  });
  it('rejects a missing manifest', async () => {
    await expectIntegrity(loadNativeManifest(pkg), MANIFEST);
  });
  it('rejects a manifest that is a directory', async () => {
    mkdirSync(join(pkg, MANIFEST));
    await expectNotRegular(loadNativeManifest(pkg), MANIFEST, MANIFEST);
  });
  it.skipIf(process.platform === 'win32')('rejects a manifest that is a FIFO without opening it', async () => {
    await withFifo(join(pkg, MANIFEST), () => expectNotRegular(loadNativeManifest(pkg), MANIFEST, MANIFEST));
  });
  it.skipIf(noSymlinks)('rejects a manifest that is a symlink to a valid manifest outside the package', async () => {
    writeFileSync(join(tmp, 'manifest.json'), JSON.stringify({ version: 1, files: { [REL]: sha256(BYTES) } }));
    symlinkSync(join(tmp, 'manifest.json'), join(pkg, MANIFEST));
    await expectIntegrity(loadNativeManifest(pkg), MANIFEST);
    writeFileSync(join(pkg, REL), BYTES);
    await expectIntegrity(verifiedNativePath(REL, pkg), MANIFEST);
  });
  it.skipIf(noSymlinks)('rejects a manifest that is a symlink inside the package', async () => {
    writeFileSync(join(pkg, 'native-dist/real.json'), JSON.stringify({ version: 1, files: {} }));
    symlinkSync('real.json', join(pkg, MANIFEST));
    await expectIntegrity(loadNativeManifest(pkg), MANIFEST);
  });
  it.skipIf(noSymlinks)('rejects a manifest reached through a native-dist symlink that leaves the package', async () => {
    mkdirSync(join(tmp, 'elsewhere'));
    writeFileSync(join(tmp, 'elsewhere', 'manifest.json'), JSON.stringify({ version: 1, files: {} }));
    rmSync(join(pkg, 'native-dist'), { recursive: true });
    symlinkSync(join(tmp, 'elsewhere'), join(pkg, 'native-dist'));
    await expectIntegrity(loadNativeManifest(pkg), MANIFEST);
  });
});
