// PR #37 review round 1 (pinned2): the printed-command seam, checked end to end through the commands. Configs, specs,
// installs, folders and texts below are test inputs.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildCommand } from '../../src/cli/commands/build.js';
import { checkCommand, type CheckCliOptions } from '../../src/cli/commands/check.js';
import { updateScreenshotsCommand } from '../../src/cli/commands/web.js';
import { line } from '../../src/cli/command-io.js';
import type { Compat } from '../../src/core/compat.js';
import { REGISTRY_PATH } from '../../src/core/registry.js';
import type { CoreCheck } from '../../src/core/seams.js';
import { kitVersion, printedCli, printedSteps, printedTexts } from '../../src/lifecycle/package.js';
import { psWord, shellWord } from '../../src/lifecycle/shell.js';
import { specIntegrityCheck } from '../../src/spec/integrity.js';
import { testRegistry } from '../support/fixtures.js';
import { isolateGit } from '../support/git.js';
import { fakeIO, makeRepo, removeRepo } from '../support/repo.js';
import { stubAdapter } from '../support/stub-adapter.js';
import { tempDir } from '../helpers/temp.js';
import { installKit } from '../lifecycle/helpers/install-kit.js';

const VERSION = kitVersion();
const STORED = `npx izzy-ds@${VERSION}`;
const COMPAT: Compat = { izzyDs: '0.0.0', tools: {} };
const BUTTON = fs.readFileSync(new URL('../fixtures/specs/components/button.md', import.meta.url), 'utf8');
const config = (extra: Record<string, unknown> = {}) => JSON.stringify({
  version: 1, role: 'both', prefix: 'izzy', sourceLocale: 'en', locales: ['en'], a11yLevel: 'AA',
  core: { level: 'strict' }, platforms: { web: { level: 'strict', source: ['src/**/*.css'] } }, outputs: ['web'], ...extra,
});

const cleanup: string[] = [];
beforeEach(() => isolateGit());
afterEach(async () => {
  await Promise.all(cleanup.splice(0).map(removeRepo));
});

const real = (p: string) => fs.realpathSync.native(p);
async function repo(files: Record<string, string>): Promise<string> {
  const root = real(await makeRepo(files));
  cleanup.push(root);
  return root;
}
const elsewhere = () => real(tempDir('izzy-ds-elsewhere-'));

// The target's launcher by its absolute path, then --root naming the target, as the reader's shell reads it. `sep` is the
// host's path separator: the POSIX form spells the launcher with `/` whatever the host (lifecycle/package.ts launcherAt
// joins it with path.posix after turning the host's separators into `/`), and names the root as the host spells it.
const HINT_LAUNCHER: Record<'posix' | 'powershell', (target: string, sep: string) => string> = {
  posix: (target, sep) => `${shellWord([...target.split(sep), 'node_modules', '.bin', 'izzy-ds'].join('/'))} --root ${shellWord(target)}`,
  // PowerShell: the .cmd launcher, each word quoted only when it needs it (a quoted executable runs after `&`)
  powershell: (target, _sep) => {
    const exe = psWord(path.win32.join(target, 'node_modules', '.bin', 'izzy-ds.cmd'));
    return `${exe.startsWith("'") ? `& ${exe}` : exe} --root ${psWord(target)}`;
  },
};

// `check` with the reader's shell in `cwd`, the project found at `root` (as --root or the walk up does)
async function check(root: string, cwd: string, opts: Partial<CheckCliOptions>, deps: { adapters?: never[] | ReturnType<typeof stubAdapter>[]; coreChecks?: CoreCheck[] }) {
  const io = fakeIO(cwd);
  io.findRoot = async () => root;
  const code = await checkCommand({ tier: 'pr', ...opts }, io, {
    host: 'darwin',
    deps: { adapters: deps.adapters ?? [], coreChecks: deps.coreChecks ?? [specIntegrityCheck], compat: COMPAT },
  });
  return { code, out: io.stdout.join(''), err: io.stderr.join('') };
}

// G02: before the config loads, the command that sets the project up runs from any folder: the target's own launcher by
// its absolute path and --root naming the target, so another checkout's launcher in the reader's folder is never run.
// Each case runs for the POSIX shell and for PowerShell (process.platform faked to win32, as test/lifecycle/init.test.ts
// does for the scaffold line; the kit is installed under that platform, so win32 gets its .cmd launcher).
describe('G02: the missing-config hint, printed from another checkout with its own launcher', () => {
  // CI on a6f86e8 (windows-latest, platform faked to darwin): the launcher is spelled with `/`, the root as Windows spells it
  it('the expected POSIX form, for a host whose paths are Windows paths', () => {
    expect(HINT_LAUNCHER.posix('C:\\Users\\runner\\Temp\\p', '\\')).toBe("'C:/Users/runner/Temp/p/node_modules/.bin/izzy-ds' --root 'C:\\Users\\runner\\Temp\\p'");
    expect(HINT_LAUNCHER.posix('/tmp/p', '/')).toBe('/tmp/p/node_modules/.bin/izzy-ds --root /tmp/p');
  });

  const PLATFORMS = ['darwin', 'win32'] as const;
  async function forEachShell(run: (c: { target: string; other: string; hint: string }, platform: NodeJS.Platform) => Promise<void>) {
    const real = process.platform;
    for (const platform of PLATFORMS) {
      Object.defineProperty(process, 'platform', { value: platform });
      try {
        const target = await repo({ 'README.md': 'test input\n' });
        const other = await repo({ '.izzy-ds/config.json': config(), [REGISTRY_PATH]: JSON.stringify(testRegistry(['color.action.primary'])) });
        installKit(target, VERSION);
        installKit(other, VERSION);
        const hint = `set the project up with ${HINT_LAUNCHER[platform === 'win32' ? 'powershell' : 'posix'](target, path.sep)} init`;
        await run({ target, other, hint }, platform);
      } finally {
        Object.defineProperty(process, 'platform', { value: real });
      }
    }
  }

  it('check', async () => {
    await forEachShell(async ({ target, other, hint }, platform) => {
      const r = await check(target, other, {}, {});
      expect(r.code, platform).toBe(2);
      expect(r.err, platform).toContain(hint);
    });
  });

  it('build', async () => {
    await forEachShell(async ({ target, other, hint }, platform) => {
      const err: string[] = [];
      const code = await buildCommand({ root: other, findRoot: async () => target, out: () => {}, err: (s) => void err.push(s), generators: [] });
      expect(code, platform).toBe(2);
      expect(err.join(''), platform).toContain(hint);
    });
  });

  it('web update-screenshots', async () => {
    await forEachShell(async ({ target, other, hint }, platform) => {
      const err: string[] = [];
      const code = await updateScreenshotsCommand({ root: other, findRoot: async () => target, tier: 'pr', platform: 'linux', out: () => {}, err: (s) => void err.push(s) });
      expect(code, platform).toBe(2);
      expect(err.join(''), platform).toContain(hint);
    });
  });
});

// G03: a configured platform with no registry: the detail names the pinned izzy-ds (stored, cliCommand's form), and the
// terminal prints the reader's form, as for every other stored command
describe('G03: a missing registry names a runnable, pinned izzy-ds', () => {
  it('check --json stores cliCommand’s form; the human report from another folder prints printedCli’s', async () => {
    const root = await repo({ '.izzy-ds/config.json': config(), 'specs/components/button.md': BUTTON, 'src/a.css': 'a {}\n' });
    const away = elsewhere();
    const json = await check(root, root, { json: true }, { adapters: [stubAdapter('web')] });
    expect(json.out).toContain(`"detail": "${REGISTRY_PATH} is missing; run ${STORED} build"`);
    const human = await check(root, away, {}, { adapters: [stubAdapter('web')] });
    expect(human.out).toContain(`${REGISTRY_PATH} is missing; run ${await printedCli(root, '.', undefined, away)} build`);
    expect(human.out).not.toContain('`izzy-ds build`');
  });

  it('web update-screenshots, from another folder', async () => {
    const root = await repo({ '.izzy-ds/config.json': config(), 'specs/components/button.md': BUTTON });
    const away = elsewhere();
    const err: string[] = [];
    const code = await updateScreenshotsCommand({
      root: away, findRoot: async () => root, tier: 'pr', platform: 'linux', adapters: [stubAdapter('web')], out: () => {}, err: (s) => void err.push(s),
    });
    expect(code).toBe(2);
    expect(err.join('')).toBe(`izzy-ds web update-screenshots: web:registry: ${REGISTRY_PATH} is missing; run ${await printedCli(root, '.', undefined, away)} build\n`);
  });
});

// G04: the human report reads its stored commands with the package folder the run validated, not one read again after
// the run (the config may have changed while a later stage ran)
describe('G04: the package folder the run validated interprets its stored commands', () => {
  it('a packageDir changed during the run does not change what the report prints', async () => {
    const root = await repo({
      '.izzy-ds/config.json': config({ packageDir: 'app' }),
      'app/package.json': JSON.stringify({ name: 'izzy-ds-test-app', private: true }),
      [REGISTRY_PATH]: JSON.stringify(testRegistry(['color.action.primary'])),
      'specs/components/button.md': BUTTON,
      'src/a.css': 'a {}\n',
    });
    installKit(root, VERSION, 'app');
    const moved: CoreCheck = {
      name: 'test-input-moves-the-package-folder',
      stage: 'spec',
      async run() {
        fs.mkdirSync(path.join(root, 'other-app'), { recursive: true });
        fs.writeFileSync(path.join(root, 'other-app/package.json'), JSON.stringify({ name: 'izzy-ds-test-other', private: true }));
        fs.writeFileSync(path.join(root, '.izzy-ds/config.json'), config({ packageDir: 'other-app' }));
        return [];
      },
    };
    const cwd = path.join(root, 'src');
    const r = await check(root, cwd, { coreOnly: true, stage: ['spec'] }, { coreChecks: [specIntegrityCheck, moved] });
    expect(r.out).toContain(`specs/index.md is missing or out of date; run ${await printedCli(root, 'app', undefined, cwd)} build`);
    expect(r.out).not.toContain('app/node_modules/.bin/izzy-ds build');
  });
});

// G05: a root whose path holds a tab, printed from another folder: the command check prints is the one apply and init
// print for it (printedCli through the CLI's line()), so pasting it names the same folder
describe('G05: a root with a tab in its path', () => {
  it.skipIf(process.platform === 'win32')('check prints the command as apply prints it', async () => {
    const made = await repo({ '.izzy-ds/config.json': config(), [REGISTRY_PATH]: JSON.stringify(testRegistry(['color.action.primary'])), 'specs/components/button.md': BUTTON, 'src/a.css': 'a {}\n' });
    const parent = elsewhere();
    const root = path.join(parent, 'a\tb');
    fs.cpSync(made, root, { recursive: true });
    cleanup.push(root);
    const r = await check(root, parent, { coreOnly: true, stage: ['spec'] }, {});
    const cli = await printedCli(root, '.', undefined, parent);
    expect(cli).toContain('\t');
    expect(r.out).toContain(line(`run ${cli} build`).trimEnd());
    expect(r.out).not.toContain('\\u{0009}');
  });
});

// G08: the terminal rewrites only a stored command: the exact prefix cliCommand can store for this project, where a
// message names it as a command to run. A quoted page label or a file name holding the same words stays as it is.
describe('G08: what the seam rewrites', () => {
  it('rewrites `run <stored prefix>` and leaves a label and a file name verbatim', async () => {
    const root = await repo({ '.izzy-ds/config.json': config() });
    const away = elsewhere();
    const text = await printedTexts(root, '.', undefined, away);
    const cli = await printedCli(root, '.', undefined, away);
    const label = `the page renders the hard-coded string "Example: ${STORED} build"`;
    expect(text(label)).toBe(label);
    const file = `src/notes ${STORED} build.css is no longer generated; run ${STORED} build`;
    expect(text(file)).toBe(`src/notes ${STORED} build.css is no longer generated; run ${cli} build`);
    expect(text(`specs/index.md is missing or out of date; run ${STORED} build`)).toBe(`specs/index.md is missing or out of date; run ${cli} build`);
  });

  // issue #154, and part of #40: a quoted text that itself reads `run <stored prefix> …` stays; the command after it doesn't
  it('leaves an argument and a quoted project text that read `run <stored prefix>` verbatim', async () => {
    const root = await repo({ '.izzy-ds/config.json': config() });
    const away = elsewhere();
    const text = await printedTexts(root, '.', undefined, away);
    const cli = await printedCli(root, '.', undefined, away);
    const argument = `git add -f -- 'specs/run ${STORED} notes.md'`;
    expect(text(`run ${argument}, then run ${STORED} build`)).toBe(`run ${argument}, then run ${cli} build`);
    const label = `the page renders the hard-coded string "run ${STORED} build"`;
    expect(text(`${label}; run ${STORED} check --accept x --reason "<who: why>"`)).toBe(`${label}; run ${cli} check --accept x --reason "<who: why>"`);
    // #40, still open: the same text without quotes is taken for a command
    expect(text(`src/run ${STORED} notes.md is missing`)).toBe(`src/run ${cli} notes.md is missing`);
  });

  it('apply’s next steps are printed as before (printedSteps)', async () => {
    const root = await repo({ '.izzy-ds/config.json': config() });
    const away = elsewhere();
    const cli = await printedCli(root, '.', undefined, away);
    expect(await printedSteps([`Then ${STORED} build`], root, '.', undefined, away)).toEqual([`Then ${cli} build`]);
  });
});
