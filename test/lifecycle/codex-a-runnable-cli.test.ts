// Codex review of PR #21, finding A1-9: sync printed `./node_modules/.bin/izzy-ds apply`, which a shell in the subfolder
// sync ran from can't find, and with --root the printed apply lost the root. runnableCli gives the form that runs from
// anywhere; the planning commands' summaries print it (cross change in sync.ts and init.ts). The package roots and
// installs here are test inputs made with makeRepo.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { kitVersion, runnableCli } from '../../src/lifecycle/package.js';
import { printedExe, printedWord } from '../../src/lifecycle/shell.js';
import { makeRepo } from '../support/repo.js';
import { installKit } from './helpers/install-kit.js';
import { runPrinted } from './helpers/printed-shell.js';

describe('the next step a planning command prints (A1-9)', () => {
  it('names the local install by its absolute path, which a shell in a subfolder runs', async () => {
    const pkgRoot = await makeRepo({ 'package.json': JSON.stringify({ name: 'izzy-ds', version: '0.1.0' }) });
    const root = fs.realpathSync.native(await makeRepo({}));
    installKit(root, kitVersion(pkgRoot)); // the bin script prints `ran <its arguments>`
    const bin = path.join(root, 'node_modules', '.bin', process.platform === 'win32' ? 'izzy-ds.cmd' : 'izzy-ds');
    const sub = path.join(root, 'src', 'app');
    fs.mkdirSync(sub, { recursive: true });
    const cli = await runnableCli(root, '.', pkgRoot);
    expect(cli).toBe(printedExe(bin));
    expect(runPrinted(`${cli} apply`, sub)).toBe('ran apply\n');
    expect(await runnableCli(root, '.', pkgRoot, { selectRoot: true })).toBe(`${printedExe(bin)} --root ${printedWord(root)}`);
  });
  // Codex re-check 4 T3-10 (ruling, option a): without the local install, always the neutral pinned form naming the root
  it('prints the neutral npx form, naming the real root, with or without selectRoot', async () => {
    const pkgRoot = await makeRepo({ 'package.json': JSON.stringify({ name: 'izzy-ds', version: '0.1.0' }) });
    const root = fs.realpathSync.native(await makeRepo({}));
    expect(await runnableCli(root, '.', pkgRoot)).toBe(`npx --prefix=/ izzy-ds@0.1.0 --root ${printedWord(root)}`);
    expect(await runnableCli(path.join(root, 'apps', '..'), '.', pkgRoot, { selectRoot: true })).toBe(`npx --prefix=/ izzy-ds@0.1.0 --root ${printedWord(root)}`);
  });
});
