// Issue #27, U3-3. Invariant: a text a planner or the engine wrote reaches the reader with every stored command in it
// rendered for the reader's folder and the root; only a command that already names its root (one printedCli rendered)
// is left as it is, fragment by fragment. A value quoted in the text that holds ` --root ` never stops the rest of the
// text from being rendered. Every text, root and version below is a test input.
import { describe, expect, it } from 'vitest';
import { asPrinted, diffTexts } from '../../src/lifecycle/package.js';
import { limit } from '../helpers/limits.js';

const V = '1.2.3';
const plain = `npx izzy-ds@${V}`;
const printed = `npx --prefix=/ izzy-ds@${V} --root /work/b`;

describe('U3-3: a text quoting a value that holds " --root "', () => {
  const text = `--home "apps/web --root /elsewhere" doesn't match the config's home "apps/site"; run ${plain} sync, then init again`;

  it('asPrinted renders the command after the quoted value', () => {
    expect(asPrinted(text, plain, printed)).toBe(
      `--home "apps/web --root /elsewhere" doesn't match the config's home "apps/site"; run ${printed} sync, then init again`,
    );
  });

  it('a command that already names its root is left as it is, and the next one is still rendered', () => {
    const both = `run ${plain} --root /work/b apply --rollback; then run ${plain} sync`;
    expect(asPrinted(both, plain, printed)).toBe(`run ${plain} --root /work/b apply --rollback; then run ${printed} sync`);
  });

  it("the saved approval diff's texts get the same rule", async () => {
    const [out] = await diffTexts([text], '/', '.', V);
    expect(out).toContain(`; run npx --prefix=/ izzy-ds@${V} --root `);
    expect(out).toContain('"apps/web --root /elsewhere"');
  });
});

describe('U3-3: init from another folder, refused over a --home value holding " --root "', () => {
  it('the way out names the root it was planned for', { timeout: 120_000 }, async () => {
    const { default: fs } = await import('node:fs');
    const { default: path } = await import('node:path');
    const { initCommand } = await import('../../src/cli/commands/init.js');
    const { copyFixture } = await import('../helpers/tokens-fixture.js');
    const { tempDir } = await import('../helpers/temp.js');
    const { fakeIO } = await import('../support/repo.js');
    const { kitVersion } = await import('../../src/lifecycle/package.js');
    const root = fs.realpathSync.native(await copyFixture('basic')); // test input: a configured repo with no home pinned
    fs.writeFileSync(path.join(root, 'PRODUCT.md'), '# Product (test input)\n');
    const elsewhere = fs.realpathSync.native(tempDir('izzy-ds-elsewhere-'));
    const io = fakeIO(root, { XDG_CONFIG_HOME: path.join(tempDir('izzy-ds-user-'), 'config') });
    // test input: a home given as a path, the one part of a home that may hold a space (a ref holding one is refused
    // for itself before it is compared, PR #46 review D09)
    const given = 'vendor/home --root /elsewhere#v1';
    const code = await initCommand({ scaffold: true, role: 'consumer', locales: 'en', sourceLocale: 'en', a11y: 'AA', home: given }, io, { adapters: [], cwd: elsewhere });
    const err = io.stderr.join('');
    expect(code).toBe(2);
    // review codex-1 F08: --role both with --home is refused before the home is compared, so the consumer role is the one
    // that reaches the config's contradiction; its retry names the configured role and drops --home, a combination
    // setup would refuse (the value holding " --root " is rendered by asPrinted above)
    expect(err).toContain(`--role "consumer" contradicts "both" in .izzy-ds/config.json; init plans from the config it finds, so pass --role both and drop --home, then run npx --prefix=/ izzy-ds@${kitVersion()} --root ${root} init --scaffold --role both --locales en --source-locale en --a11y AA`);
    expect(err).not.toContain('vendor/home');
  });
});

// U3-4. Invariant: a wrapper's base-dir variable stands for the `.bin` folder only when every assignment of it derives it
// from the wrapper's own location (`$0` in a shell wrapper, `%~dp0` in a batch one, or another variable that does, as
// cmd-shim's Cygwin `basedir=\`cygpath -w "$basedir"\``); a stale wrapper assigning an old folder's path is refused.
describe.skipIf(process.platform === 'win32')('U3-4: a stale wrapper whose basedir names an old install folder', () => {
  it('is refused, and the wrappers npm and pnpm write still count', async () => {
    const { spawnSync } = await import('node:child_process');
    const { default: fs } = await import('node:fs');
    const { default: path } = await import('node:path');
    const { launcherRuns } = await import('../../src/lifecycle/package.js');
    const { tempDir } = await import('../helpers/temp.js');
    const { installKit } = await import('./helpers/install-kit.js');
    const root = fs.realpathSync.native(tempDir('izzy-ds-u34-'));
    installKit(root, '0.1.0');
    const bin = path.join(root, 'node_modules', '.bin', 'izzy-ds');
    fs.rmSync(bin, { force: true });
    fs.writeFileSync(path.join(root, 'node_modules', 'izzy-ds', 'dist', 'cli', 'index.js'), 'console.log("kit-ran");\n');
    const write = (text: string) => fs.writeFileSync(bin, text, { mode: 0o755 });
    const exec = 'exec node "$basedir/../izzy-ds/dist/cli/index.js" "$@"\n';

    // test input: an old checkout's folder, where no izzy-ds is
    const old = fs.realpathSync.native(tempDir('izzy-ds-old-'));
    write(`#!/bin/sh\nbasedir=${path.join(old, 'node_modules', '.bin')}\n${exec}`);
    expect(await launcherRuns(root, '.')).toBe(false);
    write(`#!/bin/sh\nbasedir=$(dirname "$0")\nbasedir=${path.join(old, 'node_modules', '.bin')}\n${exec}`);
    expect(await launcherRuns(root, '.')).toBe(false); // reassigned after the derivation

    // cmd-shim's own sh form (npm 10's template), its Cygwin reassignment included: counted, and it runs
    write(
      '#!/bin/sh\nbasedir=$(dirname "$(echo "$0" | sed -e \'s,\\\\,/,g\')")\n\ncase `uname` in\n    *CYGWIN*|*MINGW*|*MSYS*)\n        if command -v cygpath > /dev/null 2>&1; then\n            basedir=`cygpath -w "$basedir"`\n        fi\n    ;;\nesac\n\n' +
        exec,
    );
    expect(await launcherRuns(root, '.')).toBe(true);
    expect(spawnSync(bin, [], { encoding: 'utf8' }).stdout.trim()).toBe('kit-ran');

    // the batch form, read as on Windows: npm 10's cmd-shim counts; one whose dp0 is an old folder's path doesn't
    const { CMD_SHIM } = await import('./helpers/install-kit.js');
    const cmd = path.join(root, 'node_modules', '.bin', 'izzy-ds.cmd');
    fs.writeFileSync(cmd, CMD_SHIM);
    expect(await launcherRuns(root, '.', 'win32')).toBe(true);
    fs.writeFileSync(cmd, CMD_SHIM.replace('SET dp0=%~dp0', 'SET dp0=C:\\old\\node_modules\\.bin\\')); // test input: a stale shim
    expect(await launcherRuns(root, '.', 'win32')).toBe(false);
  });
});

// Comment of 2026-12-02 (PR #37 review G05). Invariant: a printed command names the real root after the CLI's line()
// escapes it for the terminal: a word holding a character line() shows as a visible escape (C0 but TAB and LF, DEL, C1,
// bidi controls) is quoted so its printed text holds none of them and a POSIX shell reads it back as the same bytes.
describe.skipIf(process.platform === 'win32')('a root whose path holds a control character', () => {
  it("the printed command, pasted into sh, names that root", { timeout: limit(60_000) }, async () => {
    const { execFileSync } = await import('node:child_process');
    const { default: fs } = await import('node:fs');
    const { default: path } = await import('node:path');
    const { line } = await import('../../src/cli/command-io.js');
    const { printedCli, kitVersion } = await import('../../src/lifecycle/package.js');
    const { tempDir } = await import('../helpers/temp.js');
    for (const odd of ['\u0001', '\u001b[31m', '\u007f', '\u0085', '\u202e', "'\u0001'"]) {
      const base = fs.realpathSync.native(tempDir('izzy-ds-ctl-'));
      const root = path.join(base, `a${odd}b`); // test input: a project folder whose name holds the character
      fs.mkdirSync(root);
      const printedLine = line(`next: ${await printedCli(root, '.', undefined, base)} apply --plan sha256:00`);
      expect(printedLine, JSON.stringify(odd)).not.toMatch(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e]/);
      const command = printedLine.replace(/^next: /, '').trimEnd();
      expect(command.startsWith(`npx --prefix=/ izzy-ds@${kitVersion()} --root `)).toBe(true);
      // the launcher stubbed by a shell function that prints the argument after --root (test input)
      const stub = 'npx() { while [ "$#" -gt 0 ]; do if [ "$1" = --root ]; then printf %s "$2"; return; fi; shift; done; }';
      const named = execFileSync('/bin/sh', ['-c', `${stub}; ${command}`]);
      expect(named.toString('utf8'), JSON.stringify(odd)).toBe(root);
    }
  });

  it('PowerShell gets one double-quoted word naming the same characters', async () => {
    const { psWord } = await import('../../src/lifecycle/shell.js');
    expect(psWord('C:\\a\u0001b')).toBe('"C:\\a$([char]0x0001)b"');
    expect(psWord('C:\\a\u0001"$`\u201cb')).toBe('"C:\\a$([char]0x0001)`"`$```\u201cb"');
  });
});

// Issue #154. Invariant: the launcher's rewrite changes a launcher only, never an argument or a quoted value holding its text.
describe('a stored prefix inside an argument or a quoted value stays', () => {
  const local = './node_modules/.bin/izzy-ds';
  const cases: [string, string, string][] = [
    ['an argument named before the command', `so drop --option 'ios.appTarget=Demo ${plain} QA', then run ${plain} init`, `so drop --option 'ios.appTarget=Demo ${plain} QA', then run ${printed} init`],
    ['a bare argument that is the launcher itself', `run ${plain} init --package-dir ${local} --agents codex`, `run ${printed} init --package-dir ${local} --agents codex`],
    ['a value shown through JSON.stringify', `ios.appTarget "a \\"b\\" ${plain} QA" contradicts; run ${plain} init`, `ios.appTarget "a \\"b\\" ${plain} QA" contradicts; run ${printed} init`],
    ['a flag inside a quoted value', `--owners "x --foo 'y" isn't there; run ${plain} init --owners 'z'`, `--owners "x --foo 'y" isn't there; run ${printed} init --owners 'z'`],
    ['a quote inside an argument', `drop --owners 'a "b'; run ${plain} init --prefix "c d"`, `drop --owners 'a "b'; run ${printed} init --prefix "c d"`],
    ['a file name after --, in a printed git command', `run git add -f -- 'specs/run ${plain} notes.md', then run ${plain} build`, `run git add -f -- 'specs/run ${plain} notes.md', then run ${printed} build`],
    ['a PowerShell argument with a doubled quote', `run ${plain} init --owners 'O''Brien ${plain} QA' again`, `run ${printed} init --owners 'O''Brien ${plain} QA' again`],
    ['a quote that never closes is prose', `the folder 'x is odd; run ${plain} init`, `the folder 'x is odd; run ${printed} init`],
    ['a double quote that never closes is prose', `Unexpected token in "{ x; run ${plain} init`, `Unexpected token in "{ x; run ${printed} init`],
  ];
  it.each(cases)('%s', (_name, text, expected) => {
    expect(asPrinted(text, [plain, local], printed)).toBe(expected);
  });
});
