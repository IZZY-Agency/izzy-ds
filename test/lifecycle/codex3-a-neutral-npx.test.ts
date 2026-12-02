// Codex re-check 3 S1-7, S3-6, S4-10. Invariant under test: a printed npx fallback runs the pinned version from npm's
// cache or the registry wherever it is typed, never an izzy-ds install npm exec could find from that folder. The printed
// line is run through a real shell and the real npm, offline (no registry), from the folder it is printed for: a checkout
// A whose same-version izzy-ds has a launcher izzy-ds won't vouch for (it writes a marker when run). The control shows
// plain `npx izzy-ds@<v>` typed there does run A's install. Every checkout and script here is a test input.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { kitVersion, launcherRuns, printedCli, runnableCli } from '../../src/lifecycle/package.js';
import { tempDir } from '../helpers/temp.js';

const VERSION = kitVersion();
const npm = spawnSync('npm', ['--version'], { encoding: 'utf8' }).status === 0;

// a checkout whose node_modules holds izzy-ds at the running version, its launcher a wrapper that doesn't name the
// package's bin (a stale one: launcherRuns refuses it) and writes `marker` when run
function brokenInstall(name: string, marker: string): string {
  const root = path.join(fs.realpathSync.native(tempDir('izzy-ds-c3a-npx-')), name);
  const pkg = path.join(root, 'node_modules', 'izzy-ds');
  fs.mkdirSync(path.join(pkg, 'dist', 'cli'), { recursive: true });
  fs.mkdirSync(path.join(root, 'node_modules', '.bin'), { recursive: true });
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'a-test', version: '0.0.0', devDependencies: { 'izzy-ds': VERSION } }));
  fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: 'izzy-ds', version: VERSION, bin: { 'izzy-ds': 'dist/cli/index.js' } }));
  fs.writeFileSync(path.join(pkg, 'dist', 'cli', 'index.js'), `require('fs').writeFileSync(${JSON.stringify(marker)}, 'ran')\n`);
  fs.writeFileSync(path.join(root, 'node_modules', '.bin', 'izzy-ds'), `#!/bin/sh\necho ran > ${JSON.stringify(marker)}\n`);
  fs.chmodSync(path.join(root, 'node_modules', '.bin', 'izzy-ds'), 0o755);
  return root;
}
const project = (name: string) => {
  const root = path.join(fs.realpathSync.native(tempDir('izzy-ds-c3a-npx-')), name);
  fs.mkdirSync(root);
  return root;
};
// runs `line --version` in `cwd` through /bin/sh, npm offline and with an empty cache, so only a local install can run
function follow(line: string, cwd: string): void {
  const cache = tempDir('izzy-ds-c3a-npm-cache-');
  execFileSync('/bin/sh', ['-c', `${line} --version >/dev/null 2>&1 || true`], { cwd, env: { ...process.env, npm_config_offline: 'true', npm_config_cache: cache, npm_config_yes: 'true' } });
}

describe.skipIf(process.platform === 'win32' || !npm)('the printed npx fallback never runs a local install (S1-7, S3-6, S4-10)', { timeout: 120_000 }, () => {
  it('control: plain pinned npx typed in a checkout with a same-version install runs that install', () => {
    const marker = path.join(tempDir('izzy-ds-c3a-mark-'), 'ran');
    const a = brokenInstall('A', marker);
    follow(`npx izzy-ds@${VERSION}`, a);
    expect(fs.existsSync(marker)).toBe(true);
  });

  it('printed for B to a shell in A (S1-7, S4-10): the neutral form, naming B, runs nothing of A', async () => {
    const marker = path.join(tempDir('izzy-ds-c3a-mark-'), 'ran');
    const a = brokenInstall('A', marker);
    const b = project('B');
    const line = await printedCli(b, '.', undefined, a);
    expect(line).toBe(`npx --prefix=/ izzy-ds@${VERSION} --root ${b}`);
    follow(line, a);
    expect(fs.existsSync(marker)).toBe(false);
  });

  it('printed in the checkout whose own install is broken (S3-6): the neutral form, which runs nothing of it', async () => {
    const marker = path.join(tempDir('izzy-ds-c3a-mark-'), 'ran');
    const b = brokenInstall('B', marker);
    expect(await launcherRuns(b, '.')).toBe(false);
    for (const line of [await printedCli(b, '.', undefined, b), await printedCli(b, '.', undefined, undefined), await runnableCli(b, '.')]) {
      expect(line).toBe(`npx --prefix=/ izzy-ds@${VERSION} --root ${b}`);
      follow(line, b);
      expect(fs.existsSync(marker)).toBe(false);
    }
  });

  // Codex re-check 4 T3-10 (ruling, option a): the neutral form wherever it is typed, whatever the checkout holds; no
  // check of the layout decides it, so a same-version izzy-ds only nested in another package's node_modules (which npm's
  // inventory can serve) can't make it the plain form either
  it('a checkout holding the same-version izzy-ds only nested, and one holding none: the neutral form, naming the root', async () => {
    const nested = project('N');
    const pkg = path.join(nested, 'node_modules', 'tool', 'node_modules', 'izzy-ds');
    fs.mkdirSync(pkg, { recursive: true });
    fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: 'izzy-ds', version: VERSION })); // test input
    const plain = project('B');
    for (const root of [nested, plain]) {
      for (const line of [await printedCli(root, '.', undefined, root), await printedCli(root, '.', undefined, undefined), await runnableCli(root, '.')]) {
        expect(line).toBe(`npx --prefix=/ izzy-ds@${VERSION} --root ${root}`);
      }
    }
  });
});
