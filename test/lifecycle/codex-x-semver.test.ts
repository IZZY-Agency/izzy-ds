// Codex review of PR #21, cross item c/7: every kit or tool version izzy-ds validates is strict SemVer 2.0.0 (no leading
// zero in a core number or a numeric prerelease identifier), the one validator manifest.ts used alone before: kitVersion,
// EXACT_VERSION (the devDependency pin, the impeccable bundle record) and the packageManager field Corepack installs.
// The package roots, versions and repos are test inputs.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { detectPackageManager } from '../../src/lifecycle/detect.js';
import { EXACT_VERSION, isStrictSemver, kitVersion } from '../../src/lifecycle/package.js';
import { makeRepo } from '../support/repo.js';

describe('strict SemVer for every kit or tool version (c/7)', () => {
  it('EXACT_VERSION and isStrictSemver agree, refusing leading zeros', () => {
    for (const v of ['0.1.0', '1.2.3', '1.2.3-rc.1', '1.2.3-0', '1.2.3-x01', '1.2.3+build.01']) {
      expect([v, EXACT_VERSION.test(v), isStrictSemver(v)]).toEqual([v, true, true]);
    }
    for (const v of ['01.2.3', '1.02.3', '1.2.03', '1.2.3-01', '1.2.3-rc.01', '1.2', 'v1.2.3']) {
      expect([v, EXACT_VERSION.test(v), isStrictSemver(v)]).toEqual([v, false, false]);
    }
  });

  it('kitVersion refuses a package version with a leading zero', async () => {
    const pkgRoot = await makeRepo({ 'package.json': JSON.stringify({ name: 'izzy-ds', version: '01.2.3' }) });
    expect(() => kitVersion(pkgRoot)).toThrow(/is not an exact semver version/);
  });

  it('a packageManager field with a leading zero is not an exact pin', async () => {
    const root = await makeRepo({ 'package.json': JSON.stringify({ name: 'app', packageManager: 'pnpm@09.0.0' }), 'pnpm-lock.yaml': "lockfileVersion: '9.0'\n" });
    await expect(detectPackageManager(fs.realpathSync.native(root))).rejects.toThrow(/packageManager/);
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'app', packageManager: 'pnpm@9.0.0' }));
    await expect(detectPackageManager(fs.realpathSync.native(root))).resolves.toMatchObject({ pm: 'pnpm' });
  });
});
