// Codex review of PR #21, A3-11 (cross item c/4): cliCommand names the project's own install only when its launcher runs
// too, not only when node_modules/izzy-ds/package.json has the version: after a partial install `./node_modules/.bin/izzy-ds
// apply` would fail, so the pinned npx form is printed. The package roots and installs are test inputs.
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { cliCommand, kitVersion, launcherRuns } from '../../src/lifecycle/package.js';
import { makeRepo } from '../support/repo.js';
import { installKit } from './helpers/install-kit.js';

describe('the local install in a printed command (A3-11)', () => {
  it('is named only while its launcher runs', async () => {
    const pkgRoot = await makeRepo({ 'package.json': JSON.stringify({ name: 'izzy-ds', version: '0.1.0' }) });
    const v = kitVersion(pkgRoot);
    const partial = fs.realpathSync.native(await makeRepo({}));
    installKit(partial, v, '.', { launcher: false });
    expect(await launcherRuns(partial, '.')).toBe(false);
    expect(await cliCommand(partial, '.', pkgRoot)).toBe(`npx izzy-ds@${v}`);
    const full = fs.realpathSync.native(await makeRepo({}));
    installKit(full, v, 'web');
    expect(await launcherRuns(full, 'web')).toBe(true);
    expect(await cliCommand(full, 'web', pkgRoot)).toBe('web/node_modules/.bin/izzy-ds');
  });
});
