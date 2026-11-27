// Codex review of PR #21, finding A1-9: sync printed `./node_modules/.bin/izzy-ds apply`, which a shell in the subfolder
// sync ran from can't find, and with --root the printed apply lost the root. runnableCli gives the form that runs from
// anywhere; the planning commands' summaries print it (cross change in sync.ts and init.ts). The package roots and
// installs here are test inputs made with makeRepo.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { kitVersion, runnableCli } from '../../src/lifecycle/package.js';
import { makeRepo } from '../support/repo.js';

describe('the next step a planning command prints (A1-9)', () => {
  it('names the local install by its absolute path, which a shell in a subfolder runs', async () => {
    const pkgRoot = await makeRepo({ 'package.json': JSON.stringify({ name: 'izzy-ds', version: '0.1.0' }) });
    const root = fs.realpathSync.native(
      await makeRepo({
        'node_modules/izzy-ds/package.json': JSON.stringify({ name: 'izzy-ds', version: kitVersion(pkgRoot), bin: { 'izzy-ds': 'dist/cli/index.js' } }),
        'node_modules/izzy-ds/dist/cli/index.js': '#!/usr/bin/env node\n', // test input: the script the package's bin names
      }),
    );
    const bin = path.join(root, 'node_modules', '.bin', 'izzy-ds');
    fs.mkdirSync(path.dirname(bin), { recursive: true });
    fs.writeFileSync(bin, '#!/bin/sh\necho "ran $*"\n', { mode: 0o755 }); // test input: stands in for the installed binary
    const sub = path.join(root, 'src', 'app');
    fs.mkdirSync(sub, { recursive: true });
    const cli = await runnableCli(root, '.', pkgRoot);
    expect(cli).toBe(bin);
    if (process.platform !== 'win32') expect(execFileSync('/bin/sh', ['-c', `${cli} apply`], { cwd: sub, encoding: 'utf8' })).toBe('ran apply\n');
    expect(await runnableCli(root, '.', pkgRoot, { selectRoot: true })).toBe(`${bin} --root ${root}`);
  });
  it('keeps the npx form, with --root when asked', async () => {
    const pkgRoot = await makeRepo({ 'package.json': JSON.stringify({ name: 'izzy-ds', version: '0.1.0' }) });
    const root = fs.realpathSync.native(await makeRepo({}));
    expect(await runnableCli(root, '.', pkgRoot)).toBe('npx izzy-ds@0.1.0');
    expect(await runnableCli(path.join(root, 'apps', '..'), '.', pkgRoot, { selectRoot: true })).toBe(`npx izzy-ds@0.1.0 --root ${root}`);
  });
});
