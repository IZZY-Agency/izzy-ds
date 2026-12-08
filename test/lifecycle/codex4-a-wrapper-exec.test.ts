// Codex re-check 4 T3-11. Invariant: a wrapper counts only through its own code lines: a comment never names the bin, and a
// `$basedir` path counts only when the script assigns `basedir`. The accepted wrapper is run. Every package is a test input.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { launcherRuns } from '../../src/lifecycle/package.js';
import { tempDir } from '../helpers/temp.js';
import { installKit } from './helpers/install-kit.js';

describe.skipIf(process.platform === 'win32')('a wrapper is read as code (T3-11)', () => {
  it('counts an assigned $basedir wrapper (which runs), not a comment or an unassigned $basedir', async () => {
    const root = fs.realpathSync.native(tempDir('izzy-ds-t311-'));
    installKit(root, '0.1.0');
    const bin = path.join(root, 'node_modules', '.bin', 'izzy-ds');
    fs.rmSync(bin, { force: true });
    const script = path.join(root, 'node_modules', 'izzy-ds', 'dist', 'cli', 'index.js');
    fs.writeFileSync(script, 'console.log("kit-ran");\n');
    const write = (text: string) => fs.writeFileSync(bin, text, { mode: 0o755 });

    write('#!/bin/sh\nbasedir=$(dirname "$0")\nexec node "$basedir/../izzy-ds/dist/cli/index.js" "$@"\n');
    expect(await launcherRuns(root, '.')).toBe(true);
    const ran = spawnSync(bin, [], { encoding: 'utf8' });
    expect(ran.stdout.trim()).toBe('kit-ran'); // the accepted wrapper really runs the bin

    write('#!/bin/sh\n# exec node "$basedir/../izzy-ds/dist/cli/index.js"\nexec node "$basedir/../old/cli.js" "$@"\n');
    expect(await launcherRuns(root, '.')).toBe(false); // the right path only in a comment
    write('#!/bin/sh\nbasedir=$(dirname "$0")\n# izzy-ds/dist/cli/index.js\nexec node ../old/cli.js "$@"\n');
    expect(await launcherRuns(root, '.')).toBe(false);
    write('#!/bin/sh\nexec node "$basedir/../izzy-ds/dist/cli/index.js" "$@"\n');
    expect(await launcherRuns(root, '.')).toBe(false); // $basedir never assigned
  });
});
