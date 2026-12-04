// Example finding 5 (the IZZY example app, 2026-12-04): a stale-output hint named the neutral `npx --prefix=/ izzy-ds@<v>
// --root …` form while init's next line had named `web/node_modules/.bin/izzy-ds`. Both texts go through the one rule
// (cliCommand, then printedCli); they differed because the installs did. The scratchpad project installed izzy-ds from a
// registry (a real folder under web/node_modules), the repository's examples/izzy links it (`file:../../..`), and a
// link that leaves the project root can't be read by the contained reads, so the local install can't be confirmed and
// the pinned form is printed. These tests pin that rule. Every file below is a test input.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { cliCommand, kitVersion, localCli } from '../../src/lifecycle/package.js';
import { tempDir } from '../helpers/temp.js';

// an izzy-ds package folder at `dir` with its bin, at the running kit's version
function kitAt(dir: string): void {
  fs.mkdirSync(path.join(dir, 'dist/cli'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'izzy-ds', version: kitVersion(), bin: { 'izzy-ds': 'dist/cli/index.js' } }));
  fs.writeFileSync(path.join(dir, 'dist/cli/index.js'), '#!/usr/bin/env node\n', { mode: 0o755 });
}
function project(install: 'folder' | 'link-outside'): string {
  const root = fs.realpathSync.native(tempDir('izzy-ds-launcher-'));
  const modules = path.join(root, 'web/node_modules');
  fs.mkdirSync(path.join(modules, '.bin'), { recursive: true });
  if (install === 'folder') kitAt(path.join(modules, 'izzy-ds'));
  else {
    const outside = fs.realpathSync.native(tempDir('izzy-ds-kit-checkout-'));
    kitAt(outside);
    fs.symlinkSync(outside, path.join(modules, 'izzy-ds'), 'dir');
  }
  fs.symlinkSync('../izzy-ds/dist/cli/index.js', path.join(modules, '.bin/izzy-ds'));
  return root;
}

describe.skipIf(process.platform === 'win32')('example finding 5: which launcher a printed command names', () => {
  it('names the local launcher for an install in the package folder', async () => {
    expect(await cliCommand(project('folder'), 'web')).toBe(localCli('web'));
  });
  it('names the pinned form for a link that leaves the project root: the contained read cannot confirm it', async () => {
    expect(await cliCommand(project('link-outside'), 'web')).toBe(`npx izzy-ds@${kitVersion()}`);
  });
});
