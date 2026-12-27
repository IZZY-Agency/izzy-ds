// Issue #143: planSetup takes `--option <platform>.<key>=<value>` (SetupOptions.options). It is checked before anything
// is planned, written into the config a first setup creates (so the install reads it as if the developer had written
// it), and on a re-run it must agree with the config on disk, by assertAgrees' rule and wording. An install refusal that
// names an option is worded for the state: on a first setup it prints the command again with --option added; with a
// config on disk it names the key in .izzy-ds/config.json, as before. The Android adapter here is a stand-in with the
// real Android options schema whose install steps are a test input; the token fixture is the labelled basic fixture;
// every other file and value is a test input.
import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { AndroidInstallError } from '../../src/adapters/android/install-io.js';
import { androidOptionsSchema } from '../../src/adapters/android/options.js';
import type { Adapter } from '../../src/core/adapter.js';
import { CONFIG_PATH, parseConfig, type Config } from '../../src/core/config.js';
import { inConfig, yours } from '../../src/core/option-refusal.js';
import type { InstallContext, PlanStep } from '../../src/core/seams.js';
import { PlanError } from '../../src/lifecycle/plan/types.js';
import { planSetup, type SetupOptions } from '../../src/lifecycle/setup.js';
import { cliCommand } from '../../src/lifecycle/package.js';
import { packageRoot } from '../../src/core/package-root.js';
import { tempDir } from '../helpers/temp.js';
import { copyFixture } from '../helpers/tokens-fixture.js';
import { isolateGit } from '../support/git.js';
import { lifecycleStub } from './helpers/adapter-stub.js';
import { hostWord } from './helpers/printed.js';

const SLOW = 120_000; // each test plans a whole setup; other workers load this machine
const PKG = JSON.stringify({ name: '@acme/web-app', version: '1.0.0', private: true }, null, 2) + '\n'; // test input
const LOCK = JSON.stringify({ name: 'web-app', lockfileVersion: 3, requires: true, packages: {} }, null, 2) + '\n'; // test input
const PRODUCT = '# Product (test input)\n\nA fixture product for the --option tests.\n';
const opts = (over: Partial<SetupOptions> = {}): SetupOptions => ({
  createdAt: '2026-12-22T09:00:00.000Z',
  mode: 'init',
  role: 'both',
  locales: ['en'],
  sourceLocale: 'en',
  a11y: 'AA',
  agents: ['claude-code'],
  prefix: 'fx', // the basic fixture's token source is named with prefix fx
  platforms: ['android'],
  ...over,
});
const userEnv = (): NodeJS.ProcessEnv => ({ XDG_CONFIG_HOME: path.join(tempDir('izzy-ds-user-'), 'config') });

// an Android stand-in: the real options schema, install steps given by the test, and the config it was planned with. By
// default its steps stop the plan with a refusal once they have seen the config: the basic token fixture maps no
// Material 3 roles, so a whole Android setup of it would stop at the first build's preview anyway
const STOP = 'stop here (test input)';
function android(steps: (ctx: InstallContext) => PlanStep[] | Error = () => new Error(STOP)) {
  const seen: unknown[] = [];
  const configs: Config[] = [];
  const stub = lifecycleStub('android', { installSteps: (ctx) => (seen.push(ctx.config.platforms.android?.options), configs.push(ctx.config), steps(ctx)) });
  const adapter: Adapter = { ...stub, optionsSchema: androidOptionsSchema };
  return { adapter, seen, configs, calls: stub.calls };
}

async function repo(): Promise<string> {
  const root = await copyFixture('basic');
  fs.rmSync(path.join(root, CONFIG_PATH));
  for (const [p, t] of Object.entries({ 'PRODUCT.md': PRODUCT, 'package.json': PKG, 'package-lock.json': LOCK })) fs.writeFileSync(path.join(root, p), t);
  return root;
}
async function refusal(root: string, o: SetupOptions, adapters: readonly Adapter[]): Promise<string> {
  const e: unknown = await planSetup(root, o, { adapters, env: userEnv() }).then(() => null, (err: unknown) => err);
  expect(e).toBeInstanceOf(PlanError);
  return (e as PlanError).message;
}
// a config on disk: the one a first setup with these options drafts (it parses as a config)
async function rerunRepo(options: string[], over: Partial<SetupOptions> = {}): Promise<string> {
  const root = await repo();
  if (over.prefix === 'izzy') {
    // Android's first build maps every Material 3 role: the kit's example set (prefix izzy), as setup-next-button.test.ts;
    // the basic fixture's has no status or border colours
    fs.rmSync(path.join(root, 'tokens'), { recursive: true });
    fs.cpSync(path.join(packageRoot(), 'examples/izzy/tokens'), path.join(root, 'tokens'), { recursive: true });
  }
  const a = android();
  expect(await refusal(root, opts({ options, ...over }), [a.adapter])).toBe(`android: ${STOP}`);
  fs.writeFileSync(path.join(root, CONFIG_PATH), `${JSON.stringify(parseConfig(JSON.stringify(a.configs[0])), null, 2)}\n`);
  return root;
}

beforeEach(() => isolateGit());

describe('--option on a first setup', { timeout: SLOW }, () => {
  it('reaches platforms.<platform>.options of the config it creates, typed, before the install steps are planned', async () => {
    const root = await repo();
    const a = android();
    expect(await refusal(root, opts({ options: ['android.module=:demo', 'android.composeRules=true'] }), [a.adapter])).toBe(`android: ${STOP}`);
    expect(a.seen).toEqual([{ module: ':demo', composeRules: true }]);
  });

  it('without --option, the config holds no options key, as before', async () => {
    const root = await repo();
    const a = android();
    expect(await refusal(root, opts(), [a.adapter])).toBe(`android: ${STOP}`);
    expect(Object.hasOwn(a.configs[0]!.platforms.android!, 'options')).toBe(false);
  });

  it('is checked before anything is planned: a platform this run does not set up', async () => {
    const root = await repo();
    const a = android();
    expect(await refusal(root, opts({ options: ['ios.appTarget=MyApp'] }), [a.adapter])).toBe('--option ios.appTarget=MyApp: this run sets up android, not ios');
    expect(a.calls.filter((c) => c.method === 'installSteps')).toEqual([]);
  });

  it('is checked for its form before anything else, even before PRODUCT.md', async () => {
    const root = await repo();
    fs.rmSync(path.join(root, 'PRODUCT.md'));
    expect(await refusal(root, opts({ options: ['android'] }), [android().adapter])).toBe(
      '--option "android" is not <platform>.<key>=<value> (for example --option android.module=:app); the platform and the key are split at the first "." and the first "="',
    );
  });

  // review codex-1 #9: the package folder and a consumer's --home are checked before an option's meaning; its form first
  it('is checked for its meaning after the package folder and a consumer’s --home, and for its form before them', async () => {
    const root = await repo();
    const a = android();
    const badDir = `packageDir ../bad must be '.' or a relative path whose segments use only letters, digits, '.', '_' and '-'`;
    expect(await refusal(root, opts({ packageDir: '../bad', options: ['ios.appTarget=Demo'] }), [a.adapter])).toBe(badDir);
    expect(await refusal(root, opts({ role: 'consumer', options: ['ios.appTarget=Demo'] }), [a.adapter])).toBe('a consumer needs --home <url>#<ref>');
    expect(await refusal(root, opts({ packageDir: '../bad', options: ['android'] }), [a.adapter])).toBe(
      '--option "android" is not <platform>.<key>=<value> (for example --option android.module=:app); the platform and the key are split at the first "." and the first "="',
    );
    expect(await refusal(root, opts({ options: ['ios.appTarget=Demo'] }), [a.adapter])).toBe('--option ios.appTarget=Demo: this run sets up android, not ios');
    expect(a.calls.filter((c) => c.method === 'installSteps')).toEqual([]);
  });

  // review codex-1 #10: every retry prints each option once, as the adapters' retries do through withOption
  it('given twice, an option is printed once in a retry', async () => {
    const root = await repo();
    fs.rmSync(path.join(root, 'PRODUCT.md'));
    const cli = await cliCommand(root, '.');
    expect(await refusal(root, opts({ options: ['android.module=:app', 'android.module=:app'] }), [android().adapter])).toBe(
      `PRODUCT.md is missing. impeccable writes it: type /impeccable init in your AI agent's chat (not in a terminal), answer its questions about the product, its platforms, locales and accessibility level, then run ${cli} init --scaffold --role both --locales en --source-locale en --a11y AA --prefix fx --agents claude-code --platforms android --option ${hostWord('android.module=:app')} again`,
    );
  });

  it('an install refusal that names an option prints the command again with --option added (in place of one given for that key)', async () => {
    const root = await repo();
    const refuse = () => new AndroidInstallError('android', (d) => `no app module (test input). Set platforms.android.options.module${inConfig(d)} (for example ":app").`, { key: 'module', example: ':app' });
    const cli = await cliCommand(root, '.');
    expect(await refusal(root, opts(), [android(refuse).adapter])).toBe(
      `android: no app module (test input). Set platforms.android.options.module (for example ":app"); this setup creates ${CONFIG_PATH}, so give the option to the setup: run ${cli} init --scaffold --role both --locales en --source-locale en --a11y AA --prefix fx --agents claude-code --platforms android --option ${hostWord('android.module=:app')}`,
    );
    expect(await refusal(root, opts({ mode: 'adopt', options: ['android.module=:lib', 'android.composeRules=true'] }), [android(refuse).adapter])).toBe(
      `android: no app module (test input). Set platforms.android.options.module (for example ":app"); this setup creates ${CONFIG_PATH}, so give the option to the setup: run ${cli} adopt --import --role both --locales en --source-locale en --a11y AA --prefix fx --agents claude-code --platforms android --option ${hostWord('android.composeRules=true')} --option ${hostWord('android.module=:app')}`,
    );
  });

  // review codex-1 #4: a placeholder is the developer's to fill in, so the hint says what goes in its place before the command
  it('an install refusal whose option is the developer’s to choose says what to put in place of the placeholder', async () => {
    const root = await repo();
    const refuse = () => new AndroidInstallError('android', 'no app module (test input).', yours('module', 'module', 'the Gradle path of the app module'));
    const cli = await cliCommand(root, '.');
    expect(await refusal(root, opts(), [android(refuse).adapter])).toBe(
      `android: no app module (test input); this setup creates ${CONFIG_PATH}, so give the option to the setup: replace <module> by the Gradle path of the app module in ${cli} init --scaffold --role both --locales en --source-locale en --a11y AA --prefix fx --agents claude-code --platforms android --option 'android.module=<module>', then run it`,
    );
  });

  it('a refusal that names no option is as it was', async () => {
    const root = await repo();
    expect(await refusal(root, opts(), [android(() => new AndroidInstallError('android', 'the build is unreadable (test input).')).adapter])).toBe('android: the build is unreadable (test input).');
  });
});

describe('--option on a re-run (a config on disk)', { timeout: SLOW }, () => {
  // review codex-1 #11: both re-runs, with the agreeing option and without it, run to a plan, and the plans are equal
  it('agrees with the config: planned from the config on disk, the same plan as without the option', async () => {
    const root = await rerunRepo(['android.module=:demo'], { prefix: 'izzy' });
    const before = fs.readFileSync(path.join(root, CONFIG_PATH), 'utf8');
    // an install that plans a config patch built from the options it reads, and a note (test input)
    const patch = (ctx: InstallContext): PlanStep[] => [
      { kind: 'set-platform-config', platform: 'android', patch: { options: { ...(ctx.config.platforms.android?.options as Record<string, unknown> | undefined), variant: 'debug' } }, next: ['re-sync Gradle (test input)'] },
    ];
    const withIt = android(patch);
    const without = android(patch);
    const env = userEnv();
    const planned = await planSetup(root, opts({ prefix: 'izzy', options: ['android.module=:demo'] }), { adapters: [withIt.adapter], env });
    const plain = await planSetup(root, opts({ prefix: 'izzy' }), { adapters: [without.adapter], env });
    expect(withIt.seen).toEqual([{ module: ':demo' }]);
    expect(planned.steps.find((s) => s.kind === 'set-platform-config')).toEqual({ kind: 'set-platform-config', platform: 'android', patch: { options: { module: ':demo', variant: 'debug' } } });
    expect(planned.next).toContain('re-sync Gradle (test input)');
    expect(planned).toEqual(plain);
    expect(fs.readFileSync(path.join(root, CONFIG_PATH), 'utf8')).toBe(before);
  });

  it('a different value contradicts the config, worded as assertAgrees words it', async () => {
    const root = await rerunRepo(['android.module=:demo']);
    const cli = await cliCommand(root, '.');
    expect(await refusal(root, opts({ options: ['android.composeRules=false', 'android.module=:app'] }), [android().adapter])).toBe(
      `--option android.composeRules false contradicts ${CONFIG_PATH}, which does not set platforms.android.options.composeRules; init plans from the config it finds, so drop --option ${hostWord('android.composeRules=false')}, then run ${cli} init --scaffold --role both --locales en --source-locale en --a11y AA --prefix fx --agents claude-code --platforms android --option ${hostWord('android.module=:app')}`,
    );
    expect(await refusal(root, opts({ options: ['android.module=:app'] }), [android().adapter])).toBe(
      `--option android.module ":app" contradicts ":demo" in ${CONFIG_PATH}; init plans from the config it finds, so drop --option ${hostWord('android.module=:app')}, then run ${cli} init --scaffold --role both --locales en --source-locale en --a11y AA --prefix fx --agents claude-code --platforms android`,
    );
  });

  it('an install refusal that names an option names the key in the config, as before', async () => {
    const root = await rerunRepo([]);
    const refuse = () => new AndroidInstallError('android', (d) => `no app module (test input). Set platforms.android.options.module${inConfig(d)} (for example ":app").`, { key: 'module', example: ':app' });
    expect(await refusal(root, opts(), [android(refuse).adapter])).toBe(`android: no app module (test input). Set platforms.android.options.module in ${CONFIG_PATH} (for example ":app").`);
  });
});
