// Review 1 L06. Invariant (coordinator ruling): only a launcher the kit reads in full counts as the local launcher. Every
// assignment of the wrapper's base-dir variable is found, whatever else shares its line (`;`, `&&`, an env prefix), and
// a wrapper the kit can't split into shell words (an unclosed quote or `$(`) is no launcher, so the printed command falls
// back to the pinned form. The installed kit and every wrapper below are test inputs.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { launcherRuns } from '../../src/lifecycle/package.js';
import { tempDir } from '../helpers/temp.js';
import { installKit } from './helpers/install-kit.js';

describe.skipIf(process.platform === 'win32')('L06: a wrapper that reassigns basedir on the derivation line', () => {
  it('is refused, in each form that puts a literal overwrite after a valid derivation', async () => {
    const root = fs.realpathSync.native(tempDir('izzy-ds-l06-'));
    installKit(root, '0.1.0');
    const bin = path.join(root, 'node_modules', '.bin', 'izzy-ds');
    fs.rmSync(bin, { force: true });
    const write = (text: string) => fs.writeFileSync(bin, text, { mode: 0o755 });
    const exec = 'exec node "$basedir/../izzy-ds/dist/cli/index.js" "$@"\n';
    const old = path.join(fs.realpathSync.native(tempDir('izzy-ds-old-')), 'node_modules', '.bin'); // another checkout
    write(`#!/bin/sh\nbasedir=$(dirname "$0")\n${exec}`);
    expect(await launcherRuns(root, '.')).toBe(true); // the plain derivation counts
    for (const line of [
      `basedir=$(dirname "$0"); basedir=${old}`,
      `basedir=$(dirname "$0") && basedir=${old}`,
      `basedir=$(dirname "$0") basedir=${old}`,
      `export basedir=$(dirname "$0"); export basedir=${old}`,
    ]) {
      write(`#!/bin/sh\n${line}\n${exec}`);
      expect(await launcherRuns(root, '.'), line).toBe(false);
    }
  });

  it('a wrapper the kit cannot split into words is no launcher', async () => {
    const root = fs.realpathSync.native(tempDir('izzy-ds-l06-'));
    installKit(root, '0.1.0');
    const bin = path.join(root, 'node_modules', '.bin', 'izzy-ds');
    fs.rmSync(bin, { force: true });
    fs.writeFileSync(bin, '#!/bin/sh\nbasedir=$(dirname "$0"\nexec node "$basedir/../izzy-ds/dist/cli/index.js" "$@"\n', { mode: 0o755 });
    expect(await launcherRuns(root, '.')).toBe(false);
  });
});
