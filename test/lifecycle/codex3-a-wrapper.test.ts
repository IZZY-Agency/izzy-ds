// Codex re-check 3 S3-7. Invariant under test: a wrapper launcher counts only when every path in it ending in the
// package's bin resolves, from the `.bin` folder, to the installed bin script's real path. Checked against a wrapper the
// real pnpm writes (it must count) and the same wrapper pointed into an old virtual-store copy whose path ends the same
// way (it must not). Every package and checkout here is a test input.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { launcherRuns } from '../../src/lifecycle/package.js';
import { tempDir } from '../helpers/temp.js';

const pnpm = spawnSync('pnpm', ['--version'], { encoding: 'utf8' });

describe.skipIf(process.platform === 'win32' || pnpm.status !== 0)('a pnpm wrapper into a stale copy is no launcher (S3-7)', { timeout: 120_000 }, () => {
  it("pnpm's own wrapper counts; the same wrapper into an old store copy with the same suffix does not", async () => {
    const base = fs.realpathSync.native(tempDir('izzy-ds-c3a-wrap-'));
    const pkg = path.join(base, 'izzy-pkg');
    fs.mkdirSync(path.join(pkg, 'dist', 'cli'), { recursive: true });
    fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: 'izzy-ds', version: '9.9.9', bin: { 'izzy-ds': 'dist/cli/index.js' } }));
    fs.writeFileSync(path.join(pkg, 'dist', 'cli', 'index.js'), '#!/usr/bin/env node\n');
    const root = path.join(base, 'app');
    fs.mkdirSync(root);
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'app', version: '0.0.0' }));
    const r = spawnSync('pnpm', ['add', '-D', 'file:../izzy-pkg', '--offline', '--config.node-linker=isolated'], { cwd: root, encoding: 'utf8', env: { ...process.env, CI: '1', COREPACK_ENABLE_STRICT: '0' } });
    expect(r.status, r.stderr + r.stdout).toBe(0);
    const launcher = path.join(root, 'node_modules', '.bin', 'izzy-ds');
    expect(fs.lstatSync(launcher).isSymbolicLink()).toBe(false); // pnpm writes a wrapper script
    expect(await launcherRuns(root, '.')).toBe(true);
    // issue #27 (U3-4): the same wrapper whose folder comes from an old install's path, not from $0, is refused
    const own = fs.readFileSync(launcher, 'utf8');
    expect(own).toContain('link="$0"');
    fs.writeFileSync(launcher, own.replace('link="$0"', `link=${path.join(base, 'old', 'node_modules', '.bin', 'izzy-ds')}`)); // test input
    expect(await launcherRuns(root, '.')).toBe(false);
    fs.writeFileSync(launcher, own);

    // an old copy in the virtual store, whose bin path ends in the same izzy-ds/dist/cli/index.js
    const old = path.join(root, 'node_modules', '.pnpm', 'izzy-ds@0.0.1', 'node_modules', 'izzy-ds', 'dist', 'cli');
    fs.mkdirSync(old, { recursive: true });
    fs.writeFileSync(path.join(old, 'index.js'), '#!/usr/bin/env node\n');
    const text = fs.readFileSync(launcher, 'utf8');
    const stale = text.replaceAll('.pnpm/izzy-ds@file+..+izzy-pkg/node_modules/izzy-ds/dist/', '.pnpm/izzy-ds@0.0.1/node_modules/izzy-ds/dist/');
    expect(stale).not.toBe(text);
    fs.writeFileSync(launcher, stale);
    expect(fs.readFileSync(launcher, 'utf8')).toContain('izzy-ds/dist/cli/index.js'); // the suffix the old check took
    expect(await launcherRuns(root, '.')).toBe(false);
  });
});
