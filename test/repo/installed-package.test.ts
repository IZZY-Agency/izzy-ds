// The release smoke test's second half (review 1 of PR #80): the release workflow's pack job installs the packed tarball
// into a scratch project and runs this file with IZZY_DS_INSTALLED_PACKAGE set to the installed package; the kit's own
// reader must accept its native manifest and every native file it lists. The kit's reader is bundled into dist/, not
// exported, so it is reached here from src/. Without the variable (the ordinary suite), the same checks run on a package
// laid out in a temp folder: package.json copied from this repository, one native file (a test input) and the manifest
// scripts/write-native-manifest.mjs writes for it.
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadNativeManifest, verifiedNativePath } from '../../src/core/native.js';
import { ROOT, runScript, scratchRepo, writeAt } from '../helpers/release-scratch.js';

const version = (dir: string) => (JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')) as { version: string }).version;

function laidOut(): string {
  const dir = scratchRepo(['package.json', 'scripts/write-native-manifest.mjs']);
  writeAt(dir, 'native-dist/ios/tool', 'test input\n');
  const r = runScript(dir, 'scripts/write-native-manifest.mjs');
  expect(r.status, r.out).toBe(0);
  return dir;
}

describe('the installed package (the release smoke test)', () => {
  it("has this repository's version, and the kit's reader accepts its native manifest and every file it lists", async () => {
    const installed = process.env.IZZY_DS_INSTALLED_PACKAGE;
    const pkgRoot = installed === undefined || installed === '' ? laidOut() : path.resolve(installed);
    expect(version(pkgRoot)).toBe(version(ROOT));
    expect(existsSync(path.join(pkgRoot, 'native-dist/manifest.json'))).toBe(true);
    const manifest = await loadNativeManifest(pkgRoot);
    for (const rel of Object.keys(manifest.files)) expect(await verifiedNativePath(rel, pkgRoot), rel).toBe(realpathSync(path.join(pkgRoot, rel)));
    if (installed === undefined) expect(Object.keys(manifest.files)).toEqual(['native-dist/ios/tool']);
  });
});
