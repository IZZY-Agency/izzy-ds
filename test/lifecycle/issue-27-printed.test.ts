// Issue #27, U3-3. Invariant: a text a planner or the engine wrote reaches the reader with every stored command in it
// rendered for the reader's folder and the root; only a command that already names its root (one printedCli rendered)
// is left as it is, fragment by fragment. A value quoted in the text that holds ` --root ` never stops the rest of the
// text from being rendered. Every text, root and version below is a test input.
import { describe, expect, it } from 'vitest';
import { asPrinted, diffTexts } from '../../src/lifecycle/package.js';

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
    const given = 'https://example.invalid/home.git#v1 --root /elsewhere'; // test input
    const code = await initCommand({ scaffold: true, role: 'both', locales: 'en', sourceLocale: 'en', a11y: 'AA', home: given }, io, { adapters: [], cwd: elsewhere });
    const err = io.stderr.join('');
    expect(code).toBe(2);
    expect(err).toContain(`--home ${JSON.stringify(given)} contradicts`);
    expect(err).toContain(`to move the pin, run npx --prefix=/ izzy-ds@${kitVersion()} --root ${root} sync --ref <tag>`);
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
