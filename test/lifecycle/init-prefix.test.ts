// Issue #140: a home that has a token source and no recorded prefix. The command init prints names --prefix when setup
// will need it, and setup's refusal says what to type. The repositories are test inputs: the committed Astro and Xcode
// install fixtures with the basic token fixture as their tokens/, a labelled package.json and lockfile where they have none.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { initCommand } from '../../src/cli/commands/init.js';
import { CONFIG_PATH, parseConfig } from '../../src/core/config.js';
import { REGISTRY_PATH } from '../../src/core/registry.js';
import { renderPlanDiff } from '../../src/lifecycle/plan/diff.js';
import { readPlan } from '../../src/lifecycle/plan/plan-file.js';
import { planWire } from '../../src/lifecycle/wire/wire.js';
import { limit } from '../helpers/limits.js';
import { tempDir } from '../helpers/temp.js';
import { testConfig } from '../support/fixtures.js';
import { fakeIO } from '../support/repo.js';
import { lifecycleStub } from './helpers/adapter-stub.js';

const SLOW = limit(60_000);
const FIXTURES = path.resolve('test/fixtures');
const PLANNED = '2026-12-26T09:00:00.000Z'; // test input: a planning run's time
const REGISTRY = { version: 1, prefix: 'fx', tokens: [], generated: { web: [], ios: [], android: [] } }; // test input
const HOMES = { 'web home': 'web-install-astro', 'iOS-only home': 'ios/install/classic' } as const;

const write = (root: string, rel: string, data: string) => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), data);
};
function home(kind: keyof typeof HOMES, files: Record<string, string> = {}, tokens = true) {
  const root = tempDir('izzy-ds-prefix-');
  fs.cpSync(path.join(FIXTURES, HOMES[kind]), root, { recursive: true });
  if (tokens) fs.cpSync(path.join(FIXTURES, 'tokens/basic/tokens'), path.join(root, 'tokens'), { recursive: true });
  if (!fs.existsSync(path.join(root, 'package.json'))) {
    write(root, 'package.json', JSON.stringify({ name: 'ios-home', version: '1.0.0', private: true }) + '\n'); // test input
    write(root, 'package-lock.json', JSON.stringify({ name: 'ios-home', lockfileVersion: 3, requires: true, packages: {} }) + '\n'); // test input
  }
  for (const [p, t] of Object.entries(files)) write(root, p, t);
  return { root, env: { XDG_CONFIG_HOME: path.join(tempDir('izzy-ds-user-'), 'config') } as NodeJS.ProcessEnv };
}
type Home = ReturnType<typeof home>;
const wireLine = async (r: Home, command: 'init' | 'adopt' = 'init') =>
  (await planWire(r.root, command, { createdAt: PLANNED, agents: ['claude-code'] }, { adapters: [], env: r.env })).next[2]!;

const HOW =
  'if izzy-ds generated names from this source before, it is the "prefix" field of the tokens-dist/registry.json or .izzy-ds/config.json from then ' +
  '(look in the git history or another checkout): "prefix": "acme" there means --prefix acme; ' +
  'if it never did, choose one, a lowercase letter, then lowercase letters and digits, for example --prefix acme';
const REQUIRED = '--role <home|consumer|both> --locales <locale,locale> --source-locale <locale> --a11y <AA|AAA>';
const GIVEN = { scaffold: true, role: 'home', locales: 'en', sourceLocale: 'en', a11y: 'AA', agents: 'claude-code' } as const;

afterEach(() => vi.unstubAllEnvs());

describe.each(Object.keys(HOMES) as (keyof typeof HOMES)[])('a %s with a token source and no recorded prefix (issue #140)', { timeout: SLOW }, (kind) => {
  it('gets a scaffold line that names --prefix and says where its value comes from', async () => {
    const line = await wireLine(home(kind));
    expect(line).toContain(`./node_modules/.bin/izzy-ds init --scaffold --agents claude-code ${REQUIRED} --prefix <prefix>, with the locales`);
    expect(line.endsWith(` tokens/izzy-ds.resolver.json has no recorded prefix, so --prefix is needed: ${HOW}.`)).toBe(true);
  });

  it('is refused without --prefix, with what to type when names were generated before and when they never were', async () => {
    const r = home(kind, { 'PRODUCT.md': '# Product (test input)\n' });
    const io = fakeIO(r.root, r.env);
    expect(await initCommand(GIVEN, io)).toBe(2); // the kit's own adapters
    expect(io.stderr.join('')).toBe(
      "izzy-ds init: tokens/izzy-ds.resolver.json already holds a token source, and no prefix is recorded for it (tokens-dist/registry.json names none), " +
        `so init won't derive one: a new prefix renames every generated token name; pass --prefix <prefix>: ${HOW}\n`,
    );
    expect(fs.existsSync(path.join(r.root, '.izzy-ds'))).toBe(false);
  });
});

describe('the other setup commands printed in that state (issue #140)', { timeout: SLOW }, () => {
  it("adopt --wire's line names --prefix in both setup commands, and only in that state", async () => {
    const line = await wireLine(home('web home'), 'adopt');
    expect(line).toContain('adopt --import --agents claude-code --role <home|both> --locales <locale,locale> --source-locale <locale> --a11y <AA|AAA> --prefix <prefix>, with');
    expect(line).toContain('adopt --home <url>#<ref> --agents claude-code --locales <locale,locale> --source-locale <locale> --a11y <AA|AAA> --prefix <prefix> instead.');
    expect(line.endsWith(` tokens/izzy-ds.resolver.json has no recorded prefix, so --prefix is needed: ${HOW}.`)).toBe(true);
    expect(await wireLine(home('web home', {}, false), 'adopt')).not.toContain('--prefix');
    expect(await wireLine(home('web home', { [REGISTRY_PATH]: JSON.stringify(REGISTRY) }), 'adopt')).not.toContain('--prefix');
  });

  it('the retry printed for a missing PRODUCT.md names --prefix, unless it was given or is not needed', async () => {
    const said = async (r: Home, opts: { prefix?: string } = {}) => {
      const io = fakeIO(r.root, r.env);
      expect(await initCommand({ ...GIVEN, ...opts }, io, { adapters: [] })).toBe(2);
      return io.stderr.join('');
    };
    const needed = await said(home('web home'));
    expect(needed).toContain('PRODUCT.md is missing.');
    expect(needed).toContain(`init --scaffold --role home --locales en --source-locale en --a11y AA --prefix '<prefix>' --agents claude-code again; tokens/izzy-ds.resolver.json has no recorded prefix, so replace <prefix> in it: ${HOW}\n`);
    const given = await said(home('web home'), { prefix: 'acme' });
    expect(given).toMatch(/--prefix acme --agents claude-code again\n$/);
    expect(await said(home('web home', { [REGISTRY_PATH]: JSON.stringify(REGISTRY) }))).toMatch(/--a11y AA --agents claude-code again\n$/);
  });
});

describe('the scaffold line and --prefix', { timeout: SLOW }, () => {
  it('is a command that plans the setup once its placeholders are replaced', async () => {
    const r = home('web home', { 'PRODUCT.md': '# Product (test input)\n' });
    const words = /init --scaffold (.*?), with /.exec(await wireLine(r))![1]!.split(' ');
    expect(words[words.indexOf('--prefix') + 1]).toBe('<prefix>');
    const io = fakeIO(r.root, r.env);
    expect(await initCommand({ ...GIVEN, prefix: 'acme' }, io, { adapters: [lifecycleStub('web', { detect: true })] })).toBe(0);
    const config = (await readPlan(r.root)).steps.find((s) => s.kind === 'create' && s.path === CONFIG_PATH);
    expect(config?.kind === 'create' && parseConfig(config.contents).prefix).toBe('acme');
  });

  it('keeps --prefix <prefix> in the saved diff', async () => {
    const r = home('web home');
    const plan = await planWire(r.root, 'init', { createdAt: PLANNED, agents: ['claude-code'] }, { adapters: [], env: r.env });
    const diff = await renderPlanDiff(r.root, plan);
    expect(diff.slice(diff.lastIndexOf('## After apply'))).toContain('--a11y <AA|AAA> --prefix <prefix>, with');
  });

  it('leaves --prefix out where setup needs none: no source yet, a recorded prefix, or a config', async () => {
    expect(await wireLine(home('web home', {}, false))).not.toContain('--prefix');
    expect(await wireLine(home('web home', { [REGISTRY_PATH]: JSON.stringify(REGISTRY) }))).not.toContain('--prefix');
    expect(await wireLine(home('web home', { [CONFIG_PATH]: JSON.stringify(testConfig({ role: 'home' })) }))).not.toContain('--prefix');
  });

  it('names --prefix where the registry records none setup can use: not a registry, or not a prefix', async () => {
    expect(await wireLine(home('web home', { [REGISTRY_PATH]: '<<<<<<< ours\n' }))).toContain('--prefix <prefix>');
    expect(await wireLine(home('web home', { [REGISTRY_PATH]: JSON.stringify({ ...REGISTRY, prefix: 'My-App' }) }))).toContain('--prefix <prefix>');
  });

  it('still plans the wire where the registry can not be read at all: setup names that problem', async () => {
    const r = home('web home');
    fs.mkdirSync(path.join(r.root, REGISTRY_PATH), { recursive: true }); // a folder in the file's place
    expect(await wireLine(r)).not.toContain('--prefix');
  });
});
