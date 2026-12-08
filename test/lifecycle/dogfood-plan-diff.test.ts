// Example finding 1 (the IZZY example app, 2026-12-04). Invariant: the diff a planning run writes to plan.diff and the
// diff apply re-renders from plan.json are rendered from one form of the plan, the one plan.json stores. Before, a
// set-platform-config patch was rendered at planning time in the planner's key order, and apply re-rendered it from
// plan.json's sorted keys, so apply refused every setup plan that patched an existing platforms.web ("plan.diff doesn't
// show what plan.json changes"). The token fixture is the labelled basic fixture (test/fixtures/tokens/basic), the web
// app is the labelled web-install-astro fixture; every other file, owner and value is a test input.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { webAdapter } from '../../src/adapters/web/index.js';
import { buildProgram } from '../../src/cli/program.js';
import { CONFIG_PATH } from '../../src/core/config.js';
import { applyPlan } from '../../src/lifecycle/plan/apply.js';
import { recordPlan } from '../../src/lifecycle/plan/consent.js';
import { renderPlanDiff } from '../../src/lifecycle/plan/diff.js';
import { assertDiffOfPlan, planDigest, readPlan, writePlan } from '../../src/lifecycle/plan/plan-file.js';
import type { CommandRunner } from '../../src/lifecycle/plan/run.js';
import { PLAN_DIFF_PATH, type ApplyStep, type Plan } from '../../src/lifecycle/plan/types.js';
import { planSetup, type SetupOptions } from '../../src/lifecycle/setup.js';
import { tempDir } from '../helpers/temp.js';
import { copyFixture } from '../helpers/tokens-fixture.js';
import { isolateGit } from '../support/git.js';
import { testConfig } from '../support/fixtures.js';
import { makeRepo, removeRepo, writeRepoFile } from '../support/repo.js';

const SLOW = 180_000;
const ASTRO = path.join(import.meta.dirname, '../fixtures/web-install-astro');
const write = (root: string, rel: string, data: string) => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), data);
};
const read = (root: string, rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');

function planOf(steps: ApplyStep[]): Plan {
  const draft: Omit<Plan, 'digest'> = {
    version: 1, command: 'init', phase: 'install', kitVersion: '0.0.0', createdAt: '2026-12-04', packageManager: 'npm',
    packageDir: '.', steps, conflicts: [], hooks: [], notes: [], next: [], base: {},
  };
  return { ...draft, digest: planDigest(draft) };
}

describe('example finding 1: a set-platform-config patch in planner key order', () => {
  let root: string;
  beforeEach(async () => {
    root = await makeRepo({});
  });
  afterEach(async () => {
    await removeRepo(root);
  });

  it('writes a plan.diff that apply accepts, and that shows the bytes apply writes', async () => {
    const config = testConfig({ outputs: ['web'], platforms: { web: { level: 'observe', source: ['src/**/*.tsx'], options: { tailwind: true } } } });
    await writeRepoFile(root, CONFIG_PATH, JSON.stringify(config, null, 2) + '\n');
    // keys neither sorted nor in the schema's order, new keys among them, nested keys unsorted too
    const plan = planOf([{
      kind: 'set-platform-config',
      platform: 'web',
      patch: { translations: ['src/i18n/*.json'], options: { tailwind: true, rendered: { start: 'x', baseUrl: 'http://127.0.0.1:4329' }, i18n: { catalogs: [{ path: 'src/i18n/{locale}.json', keep: [] }] } }, galleries: ['src/**/*.gallery.astro'] },
    }]);
    await writePlan(root, plan);
    await expect(assertDiffOfPlan(root, await readPlan(root))).resolves.toBeUndefined();
    expect(read(root, PLAN_DIFF_PATH)).toBe(await renderPlanDiff(root, await readPlan(root)));
  });
});

const opts = (over: Partial<SetupOptions> = {}): SetupOptions => ({
  createdAt: '2026-12-04T00:00:00.000Z', mode: 'init', role: 'both', locales: ['en'], sourceLocale: 'en', a11y: 'AA',
  agents: ['claude-code'], owners: ['@octo-org/design-system'], platforms: ['web'],
  prefix: 'fx', // the basic fixture's token source is named with prefix fx
  ...over,
});

// izzy-ds steps run through the registered CLI program; the package manager's steps are no-ops that succeed.
const cliRunner = (): CommandRunner => async (argv, { cwd }) => {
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

beforeEach(() => isolateGit());

describe('example finding 1: setup on a project that already has platforms.web', { timeout: SLOW }, () => {
  it('apply accepts the plan.diff the setup run wrote', async () => {
    const root = fs.realpathSync.native(await copyFixture('basic'));
    fs.rmSync(path.join(root, '.izzy-ds'), { recursive: true, force: true });
    for (const f of ['package.json', 'package-lock.json', 'astro.config.mjs', 'src/components/SkipLink.astro']) write(root, f, read(ASTRO, f));
    write(root, 'PRODUCT.md', '# Product (test input)\n\nA fixture home for the setup tests.\n');
    const env = { XDG_CONFIG_HOME: path.join(tempDir('izzy-ds-user-'), 'config') };

    const first = await planSetup(root, opts(), { adapters: [webAdapter], env });
    expect(first.conflicts).toEqual([]);
    await recordPlan(root, first, env);
    await writePlan(root, first);
    await assertDiffOfPlan(root, await readPlan(root));
    await applyPlan(root, { confirmedDigest: first.digest, consented: true, env, today: () => '2026-12-04', runner: cliRunner() });
    expect(JSON.parse(read(root, CONFIG_PATH)).platforms.web).toBeDefined();

    write(root, 'src/i18n/en.json', read(ASTRO, 'src/i18n/en.json')); // a catalog: the re-run patches platforms.web
    const again = await planSetup(root, opts(), { adapters: [webAdapter], env });
    expect(again.steps.some((s) => s.kind === 'set-platform-config')).toBe(true);
    await recordPlan(root, again, env);
    await writePlan(root, again);
    const stored = await readPlan(root);
    await expect(assertDiffOfPlan(root, stored)).resolves.toBeUndefined();
    const diff = read(root, PLAN_DIFF_PATH);
    await applyPlan(root, { confirmedDigest: stored.digest, consented: true, env, today: () => '2026-12-04', runner: cliRunner() });
    // what apply wrote is what the diff showed: every line the diff adds to the config is a line of the config apply wrote
    const config = read(root, CONFIG_PATH).split('\n');
    const section = diff.slice(diff.indexOf(`+++ b/${CONFIG_PATH}`));
    const lines = section.split('\n').slice(1);
    const end = lines.findIndex((l) => l.startsWith('--- ') || l.startsWith('# '));
    const added = (end === -1 ? lines : lines.slice(0, end)).filter((l) => l.startsWith('+') && !l.startsWith('+++')).map((l) => l.slice(1));
    expect(added.length).toBeGreaterThan(0);
    for (const l of added) expect(config).toContain(l);
  });
});
