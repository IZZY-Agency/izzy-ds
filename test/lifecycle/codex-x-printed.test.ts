// The one form of a printed next step (cross items a/7, b/1, d/A4-4): from the project root, cliCommand's prefix; from
// any other folder, `<izzy-ds> --root <root>` (printedCli), and plan.next's lines rewritten to it (asPrinted). The package
// roots, repos and lines are test inputs.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { asPrinted, printedCli } from '../../src/lifecycle/package.js';
import { makeRepo } from '../support/repo.js';
import { installKit } from './helpers/install-kit.js';

describe('printedCli and asPrinted', () => {
  it('cliCommand’s form at the root, the --root form elsewhere, the local install by its absolute path', async () => {
    const pkgRoot = await makeRepo({ 'package.json': JSON.stringify({ name: 'izzy-ds', version: '0.1.0' }) });
    const root = fs.realpathSync.native(await makeRepo({}));
    const sub = path.join(root, 'src');
    fs.mkdirSync(sub);
    expect(await printedCli(root, '.', pkgRoot, root)).toBe('npx izzy-ds@0.1.0');
    expect(await printedCli(root, '.', pkgRoot, undefined)).toBe('npx izzy-ds@0.1.0');
    expect(await printedCli(root, '.', pkgRoot, sub)).toBe(`npx izzy-ds@0.1.0 --root ${root}`);
    installKit(root, '0.1.0');
    expect(await printedCli(root, '.', pkgRoot, root)).toBe('./node_modules/.bin/izzy-ds');
    expect(await printedCli(root, '.', pkgRoot, sub)).toBe(`${path.join(root, 'node_modules', '.bin', 'izzy-ds')} --root ${root}`);
  });

  it('rewrites the prefix where it stands as a command word, and nothing else', () => {
    const plain = './node_modules/.bin/izzy-ds';
    const printed = "/r/B it's/node_modules/.bin/izzy-ds --root '/r/B it'\\''s'";
    expect(asPrinted(`${plain} doctor`, plain, printed)).toBe(`${printed} doctor`);
    expect(asPrinted(`Then run ${plain} init --scaffold … (see the skill).`, plain, printed)).toBe(`Then run ${printed} init --scaffold … (see the skill).`);
    expect(asPrinted('Commit the change.', plain, printed)).toBe('Commit the change.');
    expect(asPrinted(`x${plain} y`, plain, printed)).toBe(`x${plain} y`);
    expect(asPrinted(`${plain} doctor`, plain, plain)).toBe(`${plain} doctor`);
  });
});
