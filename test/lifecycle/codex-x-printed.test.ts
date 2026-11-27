// The one form of a printed next step (cross items a/7, b/1, d/A4-4; Codex re-check R1-10, R3-11, R4-2, R4-12, R4-15):
// from the project root, cliCommand's prefix; from any other folder, or where a bare command would reach another project,
// `<izzy-ds> --root <root>` (printedCli), quoted for the reader's shell (PowerShell on Windows, with the `.cmd` launcher
// after `&`), and plan.next's lines rewritten to it (asPrinted). Every printed local command is run in that shell. The
// package roots, repos and lines are test inputs.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { asPrinted, namesRoot, printedCli } from '../../src/lifecycle/package.js';
import { printShell, printedExe, printedWord, psWord, shellWord } from '../../src/lifecycle/shell.js';
import { tempDir } from '../helpers/temp.js';
import { makeRepo } from '../support/repo.js';
import { installKit } from './helpers/install-kit.js';
import { runPrinted } from './helpers/printed-shell.js';

const win = process.platform === 'win32';
const launcher = (root: string) => path.join(root, 'node_modules', '.bin', win ? 'izzy-ds.cmd' : 'izzy-ds');

describe('printedCli and asPrinted', () => {
  it('cliCommand’s form at the root, the --root form elsewhere, the local install by its absolute path, run from the subfolder', async () => {
    const pkgRoot = await makeRepo({ 'package.json': JSON.stringify({ name: 'izzy-ds', version: '0.1.0' }) });
    // a root with a space and a quote, which both shells must quote (R4-12)
    const root = path.join(fs.realpathSync.native(tempDir('izzy-ds-printed-')), "B it's");
    const sub = path.join(root, 'src');
    fs.mkdirSync(sub, { recursive: true });
    // Codex re-check 4 T3-10 (ruling, option a): no local install, so the neutral pinned form, naming the root, wherever typed
    const neutral = `npx --prefix=/ izzy-ds@0.1.0 --root ${printedWord(root)}`;
    expect(await printedCli(root, '.', pkgRoot, root)).toBe(neutral);
    expect(await printedCli(root, '.', pkgRoot, undefined)).toBe(neutral);
    expect(await printedCli(root, '.', pkgRoot, sub)).toBe(neutral);
    installKit(root, '0.1.0');
    expect(await printedCli(root, '.', pkgRoot, root)).toBe(win ? '.\\node_modules\\.bin\\izzy-ds.cmd' : './node_modules/.bin/izzy-ds');
    const printed = await printedCli(root, '.', pkgRoot, sub);
    expect(printed).toBe(`${printedExe(launcher(root))} --root ${printedWord(root)}`);
    expect(printed.startsWith(win ? "& '" : "'")).toBe(true);
    // followed from the subfolder, in the reader's shell, it runs the project's own izzy-ds with the root as one argument
    expect(runPrinted(`${printed} apply`, sub)).toBe(`ran --root ${root} apply\n`);
    expect(runPrinted(`${await printedCli(root, '.', pkgRoot, root)} doctor`, root)).toBe('ran doctor\n');
  });

  it('names the root when a bare command typed there would reach a configured ancestor (R4-2)', async () => {
    const pkgRoot = await makeRepo({ 'package.json': JSON.stringify({ name: 'izzy-ds', version: '0.1.0' }) });
    const top = fs.realpathSync.native(await makeRepo({ '.izzy-ds/config.json': '{}\n' })); // test input: a configured project
    const child = path.join(top, 'child');
    fs.mkdirSync(path.join(child, '.izzy-ds'), { recursive: true }); // an unconfigured folder with a first plan's state folder
    expect(await namesRoot(child, child)).toBe(true);
    expect(await printedCli(child, '.', pkgRoot, child)).toBe(`npx --prefix=/ izzy-ds@0.1.0 --root ${printedWord(child)}`);
    expect(await namesRoot(top, top)).toBe(false);
    fs.writeFileSync(path.join(child, '.izzy-ds', 'config.json'), '{}\n'); // configured: the walk finds it first
    expect(await namesRoot(child, child)).toBe(false);
  });

  it('rewrites each prefix where it stands as a command word, once, literally, and nothing else', () => {
    const plain = './node_modules/.bin/izzy-ds';
    const printed = "/r/B it's/node_modules/.bin/izzy-ds --root '/r/B it'\\''s'";
    expect(asPrinted(`${plain} doctor`, plain, printed)).toBe(`${printed} doctor`);
    expect(asPrinted(`Then run ${plain} init --scaffold … (see the skill).`, plain, printed)).toBe(`Then run ${printed} init --scaffold … (see the skill).`);
    expect(asPrinted('Commit the change.', plain, printed)).toBe('Commit the change.');
    expect(asPrinted(`x${plain} y`, plain, printed)).toBe(`x${plain} y`);
    expect(asPrinted(`${plain} doctor`, plain, plain)).toBe(`${plain} doctor`);
    // R4-15: a root holding `$&` (or `$1`, `` $` ``) is inserted as it is, at the start of the line too
    const dollar = "'/r/a$&b$`c$1/node_modules/.bin/izzy-ds'";
    expect(asPrinted(`${plain} doctor`, plain, dollar)).toBe(`${dollar} doctor`);
    expect(asPrinted(`run ${plain} doctor`, plain, dollar)).toBe(`run ${dollar} doctor`);
    // two prefixes in one pass: a printed form that holds the other is never rewritten again
    const npx = 'npx izzy-ds@0.1.0';
    expect(asPrinted(`${plain} a; ${npx} b`, [plain, npx], `${npx} --root /r`)).toBe(`${npx} --root /r a; ${npx} --root /r b`);
  });
});

describe('printedCli for an injected shell, on any platform (R1-10, R3-11, R4-12)', () => {
  it('PowerShell: the .cmd launcher after &, single quotes doubled; POSIX: the extensionless launcher, quoted the sh way', async () => {
    const pkgRoot = await makeRepo({ 'package.json': JSON.stringify({ name: 'izzy-ds', version: '0.1.0' }) });
    const root = path.join(fs.realpathSync.native(tempDir('izzy-ds-printed-')), "B it's");
    const sub = path.join(root, 'src');
    fs.mkdirSync(sub, { recursive: true });
    expect(await printedCli(root, '.', pkgRoot, sub, { shell: 'powershell' })).toBe(`npx --prefix=/ izzy-ds@0.1.0 --root '${root.replaceAll("'", "''")}'`);
    expect(await printedCli(root, '.', pkgRoot, sub, { shell: 'posix' })).toBe(`npx --prefix=/ izzy-ds@0.1.0 --root ${shellWord(root)}`);
    installKit(root, '0.1.0');
    const ps = `'${path.win32.join(root, 'node_modules', '.bin', 'izzy-ds.cmd').replaceAll("'", "''")}'`;
    expect(await printedCli(root, '.', pkgRoot, sub, { shell: 'powershell' })).toBe(`& ${ps} --root '${root.replaceAll("'", "''")}'`);
    expect(await printedCli(root, '.', pkgRoot, root, { shell: 'powershell' })).toBe('.\\node_modules\\.bin\\izzy-ds.cmd');
    expect(await printedCli(root, '.', pkgRoot, sub, { shell: 'posix' })).toBe(`${shellWord(path.posix.join(root.split(path.sep).join('/'), 'node_modules', '.bin', 'izzy-ds'))} --root ${shellWord(root)}`);
    expect(await printedCli(root, '.', pkgRoot, root, { shell: 'posix' })).toBe('./node_modules/.bin/izzy-ds');
  });
});

describe('the printed word for each shell (R1-10, R3-11)', () => {
  it('quotes for PowerShell with doubled quotes, typographic ones too, and calls a quoted executable with &', () => {
    expect(printShell('win32')).toBe('powershell');
    expect(printShell('linux')).toBe('posix');
    expect(psWord('C:\\Users\\dev\\proj')).toBe('C:\\Users\\dev\\proj');
    expect(psWord("C:\\B it's")).toBe("'C:\\B it''s'");
    expect(psWord('C:\\a\u2019b')).toBe("'C:\\a\u2019\u2019b'");
    expect(psWord('C:\\$env:x')).toBe("'C:\\$env:x'");
    expect(psWord('@x')).toBe("'@x'");
    expect(printedExe('C:\\a b\\izzy-ds.cmd', 'powershell')).toBe("& 'C:\\a b\\izzy-ds.cmd'");
    expect(printedExe('C:\\ab\\izzy-ds.cmd', 'powershell')).toBe('C:\\ab\\izzy-ds.cmd');
    expect(printedExe('/a b/izzy-ds', 'posix')).toBe(shellWord('/a b/izzy-ds'));
  });
});
