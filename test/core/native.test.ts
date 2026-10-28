import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sha256, UnsafePathError } from '../../src/core/safe-fs.js';
import { loadNativeManifest, NativeIntegrityError, verifiedNativePath } from '../../src/core/native.js';

const MANIFEST = 'native-dist/manifest.json';
const REL = 'native-dist/tool.bin';
const BYTES = 'test input: native tool bytes'; // test input, not a real binary

let pkg: string;
beforeEach(() => {
  pkg = mkdtempSync(join(tmpdir(), 'izzy-native-'));
  mkdirSync(join(pkg, 'native-dist'));
});
afterEach(() => rmSync(pkg, { recursive: true, force: true }));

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
    const p = await verifiedNativePath(REL, pkg);
    expect(p.endsWith('tool.bin')).toBe(true);
    expect(p.startsWith('/') || /^[A-Za-z]:/.test(p)).toBe(true);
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
  it('rejects UnsafePathError for a rel escaping the package', async () => {
    const rel = 'native-dist/../../escape.bin';
    writeFileSync(join(pkg, '..', 'escape.bin'), BYTES);
    setup({ [rel]: sha256(BYTES) });
    try {
      await expect(verifiedNativePath(rel, pkg)).rejects.toBeInstanceOf(UnsafePathError);
    } finally {
      rmSync(join(pkg, '..', 'escape.bin'), { force: true });
    }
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
});
