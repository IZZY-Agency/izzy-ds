// Review codex-2 H13: the retry a role mismatch prints is built from the configured role and pin, and holds only flags
// the resulting command takes. Each case runs the wrong command through the real CLI parser (buildProgram through
// runCli), takes the retry it prints, and runs that through the parser too: it must plan (exit 0). Both directions, for
// `adopt` and `init`: a consumer told to be a home (adopt --import --role home; init --scaffold --role home --outputs
// css), and a home told to be a consumer (adopt --home; init --scaffold --role consumer --home).
// Test inputs: the home is the basic token fixture with a PRODUCT.md written below, released as a git tag; the consumer
// is the web-install-react fixture holding a copy of the home's repository at HOME_URL, set up by the real adopt --home
// and apply (its `run` steps go to a fake runner; the project links the kit's node_modules, so nothing reaches the network).
import { appendFileSync, cpSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { generators } from '../../src/build/generators.js';
import { runBuild } from '../../src/build/run-build.js';
import { adoptCommand } from '../../src/cli/commands/adopt.js';
import { applyCommand } from '../../src/cli/commands/apply.js';
import { buildProgram } from '../../src/cli/program.js';
import { runCli } from '../../src/cli/run.js';
import { loadConfig } from '../../src/core/config.js';
import { packageRoot } from '../../src/core/package-root.js';
import { tempDir } from '../helpers/temp.js';
import { copyFixture } from '../helpers/tokens-fixture.js';
import { fakeRunner } from '../lifecycle/helpers/apply-fixture.js';
import { git, isolateGit } from '../support/git.js';
import { fakeIO } from '../support/repo.js';

const HOME_URL = 'vendor/home'; // test input: where the consumer holds its copy of the home's repository
const TAG = 'izzy-ds-home@0.1.0'; // test input
const HOME = `${HOME_URL}#${TAG}`;
const SLOW = 600_000;
const fixture = (name: string) => realpathSync.native(path.join(import.meta.dirname, '../fixtures', name));

let homeSrc: string;
beforeAll(async () => {
  isolateGit();
  homeSrc = await copyFixture('basic');
  writeFileSync(path.join(homeSrc, 'PRODUCT.md'), '# Product (test input)\n\nA fixture home for the role retry test.\n');
  await runBuild(homeSrc, await loadConfig(homeSrc), generators);
  git(homeSrc, 'init', '-q', '-b', 'main');
  git(homeSrc, 'add', '-A');
  git(homeSrc, 'commit', '-q', '-m', 'release 0.1.0 (test input)');
  git(homeSrc, 'tag', TAG);
}, 120_000);
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  process.exitCode = undefined;
});

const userEnv = () => ({ XDG_CONFIG_HOME: path.join(tempDir('izzy-ds-user-'), 'config') });

// The real command tree on `args`, with --root, capturing what it prints.
async function cli(root: string, env: NodeJS.ProcessEnv, args: readonly string[]): Promise<{ code: number; out: string }> {
  const out: string[] = [];
  const capture = (s: string | Uint8Array) => {
    out.push(String(s));
    return true;
  };
  vi.spyOn(process.stdout, 'write').mockImplementation(capture);
  vi.spyOn(process.stderr, 'write').mockImplementation(capture);
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
  process.exitCode = undefined;
  try {
    const code = await runCli(buildProgram(), ['node', 'izzy-ds', '--root', root, ...args], (s) => void out.push(s));
    return { code, out: out.join('') };
  } finally {
    vi.restoreAllMocks();
    process.exitCode = undefined;
  }
}

// The words of a printed command (its single-quoted words as the shell reads them), from its izzy-ds subcommand on.
function retryOf(out: string): string[] {
  const m = /then run \S+(?: \S+)*? ((?:adopt|init) .*)$/m.exec(out);
  expect(m, out).not.toBeNull();
  const words: string[] = [];
  for (const w of m![1]!.matchAll(/'([^']*)'|(\S+)/g)) words.push(w[1] ?? w[2]!);
  return words;
}

async function consumer(): Promise<{ root: string; env: NodeJS.ProcessEnv; config: Awaited<ReturnType<typeof loadConfig>> }> {
  isolateGit();
  const root = realpathSync.native(tempDir('izzy-ds-role-retry-consumer-'));
  cpSync(fixture('web-install-react'), root, { recursive: true });
  appendFileSync(path.join(root, '.gitignore'), `${HOME_URL}/\n`);
  cpSync(homeSrc, path.join(root, HOME_URL), { recursive: true });
  symlinkSync(realpathSync.native(path.join(packageRoot(), 'node_modules')), path.join(root, 'node_modules'), 'dir');
  git(root, 'init', '-q', '-b', 'main');
  const env = userEnv();
  const io = fakeIO(root, env);
  expect(await adoptCommand({ home: HOME, prefix: 'fx', locales: 'en', sourceLocale: 'en', a11y: 'AA' }, io)).toBe(0);
  const applied = fakeIO(root, env);
  expect(await applyCommand({}, applied, { confirm: { isTTY: false, confirm: async () => '' }, runner: fakeRunner().runner })).toBe(0);
  return { root, env, config: await loadConfig(root) };
}

async function home(): Promise<{ root: string; env: NodeJS.ProcessEnv; config: Awaited<ReturnType<typeof loadConfig>> }> {
  isolateGit();
  const root = realpathSync.native(tempDir('izzy-ds-role-retry-home-'));
  cpSync(homeSrc, root, { recursive: true });
  // the home is a package too: the React fixture's package.json and lockfile, with the kit's node_modules linked
  for (const file of ['package.json', 'package-lock.json']) cpSync(path.join(fixture('web-install-react'), file), path.join(root, file));
  symlinkSync(realpathSync.native(path.join(packageRoot(), 'node_modules')), path.join(root, 'node_modules'), 'dir');
  appendFileSync(path.join(root, '.gitignore'), 'node_modules/\n');
  return { root, env: userEnv(), config: await loadConfig(root) };
}

describe('a role mismatch prints a retry the CLI runs as printed', { timeout: SLOW }, () => {
  it('in a consumer: adopt --import --role home, and init --scaffold --role home --outputs web', async () => {
    const c = await consumer();
    expect(c.config.role).toBe('consumer');
    const given = ['--locales', 'en', '--source-locale', 'en', '--a11y', 'AA'];
    for (const wrong of [['adopt', '--import', '--role', 'home', ...given], ['init', '--scaffold', '--role', 'home', '--outputs', 'web', ...given]]) {
      const refused = await cli(c.root, c.env, wrong);
      expect(refused.code, refused.out).toBe(2);
      expect(refused.out).toContain('--role "home" contradicts "consumer"');
      const retry = retryOf(refused.out);
      expect(retry, refused.out).not.toContain('--outputs');
      expect(retry).toContain(HOME);
      const ran = await cli(c.root, c.env, retry);
      expect(ran.code, `${retry.join(' ')}\n${ran.out}`).toBe(0);
    }
  });

  it('in a home: adopt --home, and init --scaffold --role consumer --home', async () => {
    const h = await home();
    expect(h.config.role).not.toBe('consumer');
    const given = ['--locales', h.config.locales.join(','), '--source-locale', h.config.sourceLocale, '--a11y', h.config.a11yLevel];
    for (const wrong of [['adopt', '--home', HOME, ...given], ['init', '--scaffold', '--role', 'consumer', '--home', HOME, ...given]]) {
      const refused = await cli(h.root, h.env, wrong);
      expect(refused.code, refused.out).toBe(2);
      expect(refused.out).toContain(`--role "consumer" contradicts "${h.config.role}"`);
      const retry = retryOf(refused.out);
      expect(retry, refused.out).not.toContain('--home');
      const ran = await cli(h.root, h.env, retry);
      expect(ran.code, `${retry.join(' ')}\n${ran.out}`).toBe(0);
    }
  });
});
