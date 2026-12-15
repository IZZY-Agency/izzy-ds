// Review H19 (Plan 5 Task 10), as ruled in Addendum 2. Invariant: an adapter's `run` step marked `afterBuild` never comes
// before the build run its plan holds, and the mark never reaches a plan. In a home, planSetup takes a marked run out of
// the adapter's list and pushes it right after the home's build run (the adapter's order, then the adapters' order); in a
// consumer, which plans no build, it keeps its place. An unmarked run (the web adapter's package-manager install) keeps
// its place in both. The token fixture is the labelled basic fixture (test/fixtures/tokens/basic) and the web project is
// the labelled Astro fixture (test/fixtures/web-install-astro); every other file, owner, step and value is a test input.
import fs from 'node:fs';
import path from 'node:path';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { webAdapter } from '../../src/adapters/web/index.js';
import { generators } from '../../src/build/generators.js';
import { runBuild } from '../../src/build/run-build.js';
import { CONFIG_PATH, loadConfig } from '../../src/core/config.js';
import type { Adapter } from '../../src/core/adapter.js';
import type { PlanStep } from '../../src/core/seams.js';
import { applyPlan } from '../../src/lifecycle/plan/apply.js';
import { recordPlan } from '../../src/lifecycle/plan/consent.js';
import { writePlan } from '../../src/lifecycle/plan/plan-file.js';
import type { Plan } from '../../src/lifecycle/plan/types.js';
import { planSetup, type SetupOptions } from '../../src/lifecycle/setup.js';
import { planUpdate } from '../../src/lifecycle/update.js';
import { planWire } from '../../src/lifecycle/wire/wire.js';
import { tempDir } from '../helpers/temp.js';
import { copyFixture } from '../helpers/tokens-fixture.js';
import { git, isolateGit } from '../support/git.js';
import { lifecycleStub } from './helpers/adapter-stub.js';
import { fakeRunner } from './helpers/apply-fixture.js';

const SLOW = 120_000; // each test plans a whole setup; other workers load this machine
const OWNER = '@octo-org/design-system'; // test input
const HOME_URL = 'vendor/home'; // test input: where the consumer keeps its copy of the fixture home
const HOME_TAG = 'izzy-ds-home@0.1.0'; // test input
const ASTRO = path.join(import.meta.dirname, '../fixtures/web-install-astro');
const PKG = JSON.stringify({ name: '@acme/web-app', version: '1.0.0', private: true }, null, 2) + '\n'; // test input
const LOCK = JSON.stringify({ name: 'web-app', lockfileVersion: 3, requires: true, packages: {} }, null, 2) + '\n'; // test input
const PRODUCT = '# Product (test input)\n\nA fixture product for the H19 tests.\n';

const write = (root: string, rel: string, data: string) => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), data);
};
const read = (root: string, rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');
const userEnv = (): NodeJS.ProcessEnv => ({ XDG_CONFIG_HOME: path.join(tempDir('izzy-ds-user-'), 'config') });
const opts = (over: Partial<SetupOptions> = {}): SetupOptions => ({
  createdAt: '2026-12-15T09:00:00.000Z',
  mode: 'init',
  role: 'both',
  locales: ['en'],
  sourceLocale: 'en',
  a11y: 'AA',
  agents: ['claude-code'],
  owners: [OWNER],
  prefix: 'fx', // the basic fixture's token source is named with prefix fx
  ...over,
});

// test inputs: the stand-in adapters' steps. Each run is on the run allowlist, so finalizePlan keeps it.
const file = (p: string): PlanStep => ({ kind: 'create', path: p, contents: `${p} (test input)\n`, owner: 'kit' });
const UNMARKED: PlanStep = { kind: 'run', command: ['swift', 'package', '--package-path', '.izzy-ds/ios/tools', 'resolve'], description: 'an unmarked run (test input)' };
const MARKED: PlanStep = { kind: 'run', command: ['xcodebuild', '-resolvePackageDependencies', '-project', 'App.xcodeproj'], description: 'a marked run (test input)', afterBuild: true };
const MARKED_2: PlanStep = { kind: 'run', command: ['xcodebuild', '-resolvePackageDependencies', '-workspace', 'App.xcworkspace', '-scheme', 'App'], description: 'a second marked run (test input)', afterBuild: true };
const stubs = () => [
  lifecycleStub('web', { detect: true, installSteps: () => [file('src/izzy-ds/web-a.txt'), UNMARKED, MARKED, file('src/izzy-ds/web-b.txt')] }),
  lifecycleStub('ios', { detect: true, installSteps: () => [file('src/izzy-ds/ios-a.txt'), MARKED_2, file('src/izzy-ds/ios-b.txt')] }),
];

const label = (s: Plan['steps'][number]) => (s.kind === 'run' ? `run:${s.command.join(' ')}` : s.kind === 'set-platform-config' ? `set:${s.platform}` : s.path);
const labels = (plan: Plan) => plan.steps.map(label);
const runLabel = (s: PlanStep) => label(s as Plan['steps'][number]);
const isBuild = (s: Plan['steps'][number]) => s.kind === 'run' && s.command[0] === 'izzy-ds' && s.command[1] === 'build';
const marks = (plan: Plan) => plan.steps.filter((s) => Object.hasOwn(s, 'afterBuild'));

beforeEach(() => isolateGit());

describe('H19: a marked run of an adapter comes after the home build', { timeout: SLOW }, () => {
  it('in a home: the marked runs follow the build run, in the adapter order and the adapters order; files and an unmarked run keep their place', async () => {
    const root = await copyFixture('basic');
    fs.rmSync(path.join(root, CONFIG_PATH));
    for (const [p, t] of Object.entries({ 'PRODUCT.md': PRODUCT, 'package.json': PKG, 'package-lock.json': LOCK })) write(root, p, t);
    const plan = await planSetup(root, opts({ platforms: ['web', 'ios'] }), { adapters: stubs(), env: userEnv() });
    // the one conflict a home outputting ios has until Task 11 registers the iOS token output (src/adapters/index.ts);
    // the steps are planned all the same
    expect(plan.conflicts.filter((c) => !c.reason.startsWith('no token output registered for platform ios'))).toEqual([]);
    const l = labels(plan);
    const build = plan.steps.findIndex(isBuild);
    expect(build).toBeGreaterThan(0);
    // the adapters' own steps, less the marked runs, stay where the adapter loop put them: one block, in order, before the build
    const first = l.indexOf('src/izzy-ds/web-a.txt');
    expect(l.slice(first, first + 5)).toEqual(['src/izzy-ds/web-a.txt', runLabel(UNMARKED), 'src/izzy-ds/web-b.txt', 'src/izzy-ds/ios-a.txt', 'src/izzy-ds/ios-b.txt']);
    expect(first + 5).toBeLessThan(build);
    // the marked runs: right after the build run, the web adapter's before the iOS adapter's
    expect(l.slice(build + 1, build + 3)).toEqual([runLabel(MARKED), runLabel(MARKED_2)]);
    expect(l.filter((x) => x === runLabel(MARKED) || x === runLabel(MARKED_2))).toHaveLength(2);
    expect(marks(plan)).toEqual([]);
  });

  it('in a consumer, which plans no build: every run keeps its place, and the mark is dropped', async () => {
    const root = tempDir('izzy-ds-h19-consumer-');
    for (const [p, t] of Object.entries({ 'package.json': PKG, 'package-lock.json': LOCK })) write(root, p, t);
    fs.cpSync(homeSrc, path.join(root, HOME_URL), { recursive: true });
    const plan = await planSetup(root, opts({ role: 'consumer', home: `${HOME_URL}#${HOME_TAG}`, owners: undefined, prefix: 'acme', platforms: ['web', 'ios'] }), {
      adapters: stubs(),
      env: userEnv(),
    });
    expect(plan.conflicts).toEqual([]);
    expect(plan.steps.some(isBuild)).toBe(false);
    const l = labels(plan);
    const first = l.indexOf('src/izzy-ds/web-a.txt');
    expect(l.slice(first, first + 7)).toEqual(['src/izzy-ds/web-a.txt', runLabel(UNMARKED), runLabel(MARKED), 'src/izzy-ds/web-b.txt', 'src/izzy-ds/ios-a.txt', runLabel(MARKED_2), 'src/izzy-ds/ios-b.txt']);
    expect(marks(plan)).toEqual([]);
  });

  it("the real web adapter's steps are planned as it returns them: its install run stays before the build", async () => {
    const root = fs.realpathSync.native(await copyFixture('basic'));
    fs.rmSync(path.join(root, '.izzy-ds'), { recursive: true, force: true });
    for (const f of ['package.json', 'package-lock.json', 'astro.config.mjs', 'src/components/SkipLink.astro']) write(root, f, read(ASTRO, f));
    write(root, 'PRODUCT.md', PRODUCT);
    let returned: PlanStep[] = [];
    const spy: Adapter = {
      ...webAdapter,
      installSteps: async (ctx) => {
        returned = await webAdapter.installSteps(ctx);
        return returned;
      },
    } as Adapter;
    const plan = await planSetup(root, opts({ platforms: ['web'] }), { adapters: [spy], env: userEnv() });
    expect(plan.conflicts).toEqual([]);
    const own = returned.filter((s) => s.kind !== 'set-platform-config');
    expect(own.some((s) => s.kind === 'run')).toBe(true); // the web adapter does return a run: the package-manager install
    const at = plan.steps.findIndex((s) => JSON.stringify(s) === JSON.stringify(own[0]));
    expect(at).toBeGreaterThanOrEqual(0);
    expect(plan.steps.slice(at, at + own.length)).toEqual(own);
    const install = plan.steps.findIndex((s) => s.kind === 'run' && !isBuild(s));
    expect(install).toBeLessThan(plan.steps.findIndex(isBuild));
    expect(marks(plan)).toEqual([]);
  });
});

// update.ts, the second caller of installSteps: it keeps an allowlisted run that isn't a build and plans no build run of
// its own, so a marked run keeps its place and only loses the mark
describe('H19: an update drops the mark', { timeout: SLOW }, () => {
  it('keeps a marked run the adapter returns, without the mark', async () => {
    const root = await copyFixture('basic');
    fs.rmSync(path.join(root, CONFIG_PATH));
    for (const [p, t] of Object.entries({ 'PRODUCT.md': PRODUCT, 'package.json': PKG, 'package-lock.json': LOCK })) write(root, p, t);
    const env = userEnv();
    const applied = async (plan: Plan) => {
      expect(plan.conflicts).toEqual([]);
      await recordPlan(root, plan, env);
      await writePlan(root, plan, env);
      const result = await applyPlan(root, { confirmedDigest: plan.digest, consented: true, env, today: () => '2026-12-15', runner: fakeRunner().runner });
      expect(result.status).toBe('applied');
    };
    await applied(await planWire(root, 'init', { createdAt: '2026-12-15T09:00:00.000Z', agents: ['claude-code'] }, { adapters: [], env }));
    const kit = file('src/izzy-ds/web-a.txt');
    await applied(await planSetup(root, opts({ platforms: ['web'] }), { adapters: [lifecycleStub('web', { detect: true, installSteps: () => [kit] })], env }));
    // deleted since setup (test input), so the update plans a file step, and its runs are kept (runsNeedFileSteps)
    fs.rmSync(path.join(root, 'src/izzy-ds/web-a.txt'));
    const adapter = lifecycleStub('web', { detect: true, installSteps: () => [kit, MARKED] });
    const plan = await planUpdate(root, { createdAt: '2026-12-15T10:00:00.000Z' }, { adapters: [adapter], env });
    expect(plan.steps.filter((s) => s.kind === 'run' && s.command[0] === 'xcodebuild').map(label)).toEqual([runLabel(MARKED)]);
    expect(plan.steps.some(isBuild)).toBe(false);
    expect(marks(plan)).toEqual([]);
  });
});

// the home a consumer fetches: the basic fixture, built and tagged (test inputs, as init.test.ts makes its own)
let homeSrc: string;
beforeAll(async () => {
  isolateGit();
  try {
    homeSrc = await copyFixture('basic');
    fs.cpSync(path.resolve('test/fixtures/specs'), path.join(homeSrc, 'specs'), { recursive: true });
    write(homeSrc, 'PRODUCT.md', '# Product (test input)\n\nA fixture home for the H19 tests.\n');
    await runBuild(homeSrc, await loadConfig(homeSrc), generators);
    git(homeSrc, 'init', '-q', '-b', 'main');
    git(homeSrc, 'add', '-A');
    git(homeSrc, 'commit', '-q', '-m', 'release 0.1.0 (test input)');
    git(homeSrc, 'tag', HOME_TAG);
  } finally {
    vi.unstubAllEnvs();
  }
}, 120_000);
