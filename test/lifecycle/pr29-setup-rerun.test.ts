// PR #29 review F09. Invariant: a setup re-run plans every later step (the build's `--only-write=` above all) from the
// config the apply will hold, which is the config on disk with the adapters' queued set-platform-config patches applied;
// the platform's level and gaps stay the project's. The scenario: a web home set up before it had a message catalog
// adds its first `src/i18n/en.json` and runs setup again; the plan adds the catalog to the web options and creates the
// pseudo-locale file, and its own build writes that file, so the build must name it. The token fixture is the labelled
// basic fixture (test/fixtures/tokens/basic), the web app is the labelled web-install-astro fixture; every other file,
// owner and value is a test input.
import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { webAdapter } from '../../src/adapters/web/index.js';
import { buildProgram } from '../../src/cli/program.js';
import { applyPlan } from '../../src/lifecycle/plan/apply.js';
import { recordPlan } from '../../src/lifecycle/plan/consent.js';
import { renderPlanDiff } from '../../src/lifecycle/plan/diff.js';
import { writePlan } from '../../src/lifecycle/plan/plan-file.js';
import type { CommandRunner } from '../../src/lifecycle/plan/run.js';
import type { Plan } from '../../src/lifecycle/plan/types.js';
import { planSetup, type SetupOptions } from '../../src/lifecycle/setup.js';
import { tempDir } from '../helpers/temp.js';
import { copyFixture } from '../helpers/tokens-fixture.js';
import { isolateGit } from '../support/git.js';

const SLOW = 180_000;
const ASTRO = path.join(import.meta.dirname, '../fixtures/web-install-astro');
const write = (root: string, rel: string, data: string) => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), data);
};
const read = (root: string, rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');
const opts = (over: Partial<SetupOptions> = {}): SetupOptions => ({
  createdAt: '2026-12-02T00:00:00.000Z',
  mode: 'init',
  role: 'both',
  locales: ['en'],
  sourceLocale: 'en',
  a11y: 'AA',
  agents: ['claude-code'],
  owners: ['@octo-org/design-system'],
  platforms: ['web'],
  prefix: 'fx', // the basic fixture's token source is named with prefix fx
  ...over,
});

// izzy-ds steps run through the registered CLI program; the package manager's steps are no-ops that succeed.
function cliRunner(): { calls: string[][]; runner: CommandRunner } {
  const calls: string[][] = [];
  const runner: CommandRunner = async (argv, { cwd }) => {
    calls.push(argv);
    if (argv[0] !== 'izzy-ds') return { code: 0, stderr: '' };
    const errors: string[] = [];
    const writeErr = process.stderr.write.bind(process.stderr);
    const writeOut = process.stdout.write.bind(process.stdout);
    const saved = process.exitCode;
    process.exitCode = undefined;
    process.stderr.write = ((s: string | Uint8Array) => (errors.push(String(s)), true)) as typeof process.stderr.write;
    process.stdout.write = (() => true) as typeof process.stdout.write;
    try {
      await buildProgram().parseAsync(['--root', cwd, ...argv.slice(1)], { from: 'user' });
      return { code: Number(process.exitCode ?? 0), stderr: errors.join('') };
    } finally {
      process.stderr.write = writeErr;
      process.stdout.write = writeOut;
      process.exitCode = saved;
    }
  };
  return { calls, runner };
}

async function planAndApply(root: string, env: NodeJS.ProcessEnv): Promise<Plan> {
  const plan = await planSetup(root, opts(), { adapters: [webAdapter], env });
  expect(plan.conflicts).toEqual([]);
  await recordPlan(root, plan, env);
  await writePlan(root, plan);
  const { runner } = cliRunner();
  await applyPlan(root, { confirmedDigest: plan.digest, consented: true, env, today: () => '2026-12-02', runner });
  return plan;
}

beforeEach(() => isolateGit());

describe('F09: a setup re-run plans its build from the config with the queued platform patch', { timeout: SLOW }, () => {
  it('the first catalog added to a scaffolded web home: the re-run plans the pseudo file, and its build may write it', async () => {
    const root = fs.realpathSync.native(await copyFixture('basic'));
    fs.rmSync(path.join(root, '.izzy-ds'), { recursive: true, force: true }); // a new home: setup drafts its own config
    for (const f of ['package.json', 'package-lock.json', 'astro.config.mjs', 'src/components/SkipLink.astro']) write(root, f, read(ASTRO, f));
    write(root, 'PRODUCT.md', '# Product (test input)\n\nA fixture home for the setup tests.\n');
    const env = { XDG_CONFIG_HOME: path.join(tempDir('izzy-ds-user-'), 'config') };

    await planAndApply(root, env); // the first scaffold: no catalog yet
    const first = JSON.parse(read(root, '.izzy-ds/config.json')) as { platforms: { web: { level: string; gaps: unknown[]; options?: { i18n?: { catalogs?: unknown[] } } } } };
    expect(first.platforms.web.options?.i18n?.catalogs ?? []).toEqual([]);

    write(root, 'src/i18n/en.json', read(ASTRO, 'src/i18n/en.json')); // the developer's first catalog
    const plan = await planSetup(root, opts(), { adapters: [webAdapter], env });
    expect(plan.conflicts).toEqual([]);
    const pseudo = plan.steps.filter((s) => s.kind === 'create' && s.owner === 'generated').map((s) => ('path' in s ? s.path : ''));
    expect(pseudo.length).toBeGreaterThan(0);
    const build = plan.steps.find((s): s is Extract<Plan['steps'][number], { kind: 'run' }> => s.kind === 'run' && s.command[1] === 'build')!;
    const onlyWrite = build.command.at(-1)!;
    for (const p of pseudo) expect(onlyWrite.slice('--only-write='.length).split(',')).toContain(p);

    await recordPlan(root, plan, env);
    await writePlan(root, plan);
    const { runner } = cliRunner();
    await applyPlan(root, { confirmedDigest: plan.digest, consented: true, env, today: () => '2026-12-02', runner });
    const after = JSON.parse(read(root, '.izzy-ds/config.json')) as typeof first;
    expect(after.platforms.web.options?.i18n?.catalogs).toEqual([{ path: 'src/i18n/{locale}.json', keep: [] }]);
    // the re-run kept the platform's level and gaps as the project had them
    expect({ level: after.platforms.web.level, gaps: after.platforms.web.gaps }).toEqual({ level: first.platforms.web.level, gaps: first.platforms.web.gaps });
  });
});

// PR #29 review F01. Invariant: the web tool install's package.json edit is a planned step: its diff is in the plan the
// developer approves, and a package.json changed between planning and apply makes the plan stale, refused before any
// write.
describe('F01: the web tools are a planned edit of package.json', { timeout: SLOW }, () => {
  const webHome = async () => {
    const root = fs.realpathSync.native(await copyFixture('basic'));
    fs.rmSync(path.join(root, '.izzy-ds'), { recursive: true, force: true });
    for (const f of ['package.json', 'package-lock.json', 'astro.config.mjs', 'src/components/SkipLink.astro']) write(root, f, read(ASTRO, f));
    write(root, 'PRODUCT.md', '# Product (test input)\n\nA fixture home for the setup tests.\n');
    return root;
  };
  it('shows the edit in the plan, with package.json and its lockfile in the base', async () => {
    const root = await webHome();
    const env = { XDG_CONFIG_HOME: path.join(tempDir('izzy-ds-user-'), 'config') };
    const plan = await planSetup(root, opts(), { adapters: [webAdapter], env });
    expect(plan.conflicts).toEqual([]);
    expect(Object.keys(plan.base)).toEqual(expect.arrayContaining(['package.json', 'package-lock.json']));
    expect(await renderPlanDiff(root, plan)).toMatch(/^\+\s+"stylelint": "17\.16\.0"/m); // what the developer reads
    const run = plan.steps.find((s): s is Extract<Plan['steps'][number], { kind: 'run' }> => s.kind === 'run' && s.command[0] === 'npm')!;
    expect(run.command).toEqual(['npm', 'install']);
  });
  it('refuses the plan as stale, before any write, when package.json changed after planning', async () => {
    const root = await webHome();
    const env = { XDG_CONFIG_HOME: path.join(tempDir('izzy-ds-user-'), 'config') };
    const plan = await planSetup(root, opts(), { adapters: [webAdapter], env });
    await recordPlan(root, plan, env);
    await writePlan(root, plan);
    const edited = read(root, 'package.json').replace('"private": true,', '"private": true,\n  "description": "the team edits it (test input)",');
    write(root, 'package.json', edited);
    const lock = read(root, 'package-lock.json');
    const { calls, runner } = cliRunner();
    const err = await applyPlan(root, { confirmedDigest: plan.digest, consented: true, env, today: () => '2026-12-02', runner }).then(
      () => null,
      (e: unknown) => e as Error,
    );
    expect(err?.message).toMatch(/package\.json/);
    expect(err?.message).toMatch(/stale|changed/i);
    expect(calls).toEqual([]);
    expect(read(root, 'package.json')).toBe(edited);
    expect(read(root, 'package-lock.json')).toBe(lock);
    expect(fs.existsSync(path.join(root, '.izzy-ds/config.json'))).toBe(false);
  });
});

// Issue #31, item 4 (refuted, pinned). The claim: a scaffolded CSS project that adds its first SCSS file and runs setup
// again gets no install, because every file step is unchanged. It is not so: the adapter's pin step adds postcss-scss
// to package.json, a changed file step, so the plan keeps the install with it.
describe('issue #31 item 4: the first SCSS file in a scaffolded web home', { timeout: SLOW }, () => {
  it('the re-run pins postcss-scss in package.json and keeps the install', async () => {
    const root = fs.realpathSync.native(await copyFixture('basic'));
    fs.rmSync(path.join(root, '.izzy-ds'), { recursive: true, force: true });
    for (const f of ['package.json', 'package-lock.json', 'astro.config.mjs', 'src/components/SkipLink.astro']) write(root, f, read(ASTRO, f));
    write(root, 'PRODUCT.md', '# Product (test input)\n\nA fixture home for the setup tests.\n');
    const env = { XDG_CONFIG_HOME: path.join(tempDir('izzy-ds-user-'), 'config') };
    await planAndApply(root, env);
    expect(Object.keys(JSON.parse(read(root, 'package.json')).devDependencies)).not.toContain('postcss-scss');
    write(root, 'src/styles/site.scss', '.a {\n  color: red;\n}\n'); // test input: the developer's first SCSS file
    const plan = await planSetup(root, opts(), { adapters: [webAdapter], env });
    expect(plan.conflicts).toEqual([]);
    const pins = plan.steps.find((s) => s.kind === 'integrate' && s.path === 'package.json');
    expect(pins !== undefined && 'after' in pins ? pins.after : '').toMatch(/"postcss-scss": "/);
    expect(plan.steps.some((s) => s.kind === 'run' && s.command.join(' ') === 'npm install')).toBe(true);
  });
});
