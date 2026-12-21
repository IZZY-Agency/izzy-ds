// Review codex-1 R06: the trust snapshot names the native files of the izzy-ds package it hashes (the project's installed
// copy, or the pkgRoot it is given), never those of the CLI that runs it: two installations of izzy-ds give the same
// snapshot for the same project. The checkout, its installed package and its native files are test inputs.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { sha256 } from '../../src/core/safe-fs.js';
import { packageRoot } from '../../src/core/package-root.js';
import { computeTrustSnapshot } from '../../src/lifecycle/trust/store.js';
import { tempDir } from '../helpers/temp.js';

const CHECKER = 'native-dist/ios/izzy-ds-swift-check';
const RULES = 'native-dist/ios/rules.json';
// test input: options an iOS app could configure
const OPTIONS = { project: 'App.xcodeproj', scheme: 'App', appTarget: 'App', bundleId: 'agency.izzy.testinput', catalogBuilds: [{ scheme: 'App', destination: 'generic/platform=iOS Simulator' }], snapshots: 'Snapshots' };
const CONFIG = {
  version: 1, role: 'both', prefix: 'izzy', sourceLocale: 'en', locales: ['en'], a11yLevel: 'AA', core: { level: 'strict' }, packageDir: '.',
  platforms: { ios: { level: 'baseline', source: ['App/**/*.swift'], generated: [], components: [], galleries: [], translations: [], options: OPTIONS } }, outputs: ['ios'],
};

/** A checkout with an iOS config and an installed izzy-ds holding a checker and its rules, both in its manifest. */
function checkout(): { root: string; pkg: string } {
  const root = fs.realpathSync.native(tempDir('izzy-ds-trust-pkg-'));
  const put = (rel: string, data: string) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), data);
  };
  put('.izzy-ds/config.json', JSON.stringify(CONFIG));
  const pkg = 'node_modules/izzy-ds';
  put(`${pkg}/package.json`, JSON.stringify({ name: 'izzy-ds', version: '0.1.0' }));
  put(`${pkg}/${CHECKER}`, 'test input: not a real checker\n');
  put(`${pkg}/${RULES}`, '{"test":"input"}\n');
  const files = { [CHECKER]: sha256(new TextEncoder().encode('test input: not a real checker\n')), [RULES]: sha256(new TextEncoder().encode('{"test":"input"}\n')) };
  put(`${pkg}/native-dist/manifest.json`, JSON.stringify({ version: 1, files }));
  return { root, pkg: path.join(root, pkg) };
}

describe('the trust snapshot and the izzy-ds package it hashes', () => {
  it("names the installed package's checker and rules, not the running CLI's", async () => {
    const { root, pkg } = checkout();
    const snap = await computeTrustSnapshot(root);
    const named = Object.keys(snap.executables).filter((p) => p.endsWith('izzy-ds-swift-check') || p.endsWith('rules.json'));
    expect(named).toEqual([path.join(pkg, CHECKER), path.join(pkg, RULES)]);
    expect(Object.keys(snap.executables).some((p) => p.startsWith(packageRoot() + path.sep))).toBe(false);
  });

  it('is the same snapshot whichever installation of izzy-ds computes it', async () => {
    const { root, pkg } = checkout();
    expect(await computeTrustSnapshot(root, pkg)).toEqual(await computeTrustSnapshot(root));
  });
});
