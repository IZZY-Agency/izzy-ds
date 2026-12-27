// runIosRendered with a fake Exec: every tool answers from a script (test input), the repository is a temp folder.
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { iosAdapter } from '../../../../src/adapters/ios/index.js';
import type { IosDeps } from '../../../../src/adapters/ios/deps.js';
import type { ExecOptions, ExecResult } from '../../../../src/adapters/ios/exec.js';
import type { IosOptions } from '../../../../src/adapters/ios/options.js';
import { configKey, snapshotRelativePath } from '../../../../src/adapters/ios/rendered/matrix.js';
import type { RunPlan, UnitReport } from '../../../../src/adapters/ios/rendered/run-plan.js';
import { PUBLISHED_DIR, RUNS_DIR, runIosRendered, STAGE_TOOLS_MINUTES } from '../../../../src/adapters/ios/rendered/run-rendered.js';
import { splitSuppressions } from '../../../../src/check/baseline.js';
import { formatHuman } from '../../../../src/check/format.js';
import { applyExceptions } from '../../../../src/check/rendered-exceptions.js';
import { runCheck } from '../../../../src/check/run.js';
import { parseRenderedUnitId } from '../../../../src/check/units.js';
import type { Adapter, AdapterContext } from '../../../../src/core/adapter.js';
import type { CheckScope, Spec } from '../../../../src/core/seams.js';
import type { CheckUnitResult, Tier } from '../../../../src/core/types.js';
import { testRegistry } from '../../../support/fixtures.js';
import { makeRepo } from '../../../support/repo.js';
import { stubAdapter } from '../../../support/stub-adapter.js';
import { tempDir } from '../../../helpers/temp.js';
import { ctx as sourceCtx, deps as sourceDeps } from '../source/support.js';
import { done, fakeExec, timedOut, type Call } from './support.js';

const LIST = readFileSync('test/adapters/ios/rendered/fixtures/simctl-list-devices-available.json', 'utf8');
const UDID = '00000000-0000-4000-8000-000000000007';
const FAILED_SUMMARY = readFileSync('test/adapters/ios/rendered/fixtures/xcresult-summary-failed.json', 'utf8');
const PASSED_SUMMARY = readFileSync('test/adapters/ios/rendered/fixtures/xcresult-summary-passed.json', 'utf8');
const TOKENS_SUMMARY = readFileSync('test/adapters/ios/rendered/fixtures/xcresult-summary-dstokens-passed.json', 'utf8');
const PASSED_TESTS = readFileSync('test/adapters/ios/rendered/fixtures/xcresult-tests-passed.json', 'utf8');
// one real run of a changed runner: its run-plan test skipped itself after writing the report, another test passed, exit 0
const SKIPPED_SUMMARY = readFileSync('test/adapters/ios/rendered/fixtures/xcresult-summary-skipped-beside-a-pass.json', 'utf8');
const SKIPPED_TESTS = readFileSync('test/adapters/ios/rendered/fixtures/xcresult-tests-skipped-beside-a-pass.json', 'utf8');
// one real run of a scheme without the kit's target, beside another target whose test has the same class and method (#208)
const ELSEWHERE_TESTS = readFileSync('test/adapters/ios/rendered/fixtures/xcresult-tests-in-another-target.json', 'utf8');
const FIRST_FAILURE = (JSON.parse(FAILED_SUMMARY) as { testFailures: { failureText: string }[] }).testFailures[0]!.failureText;
const ALL7 = ['contrast', 'element-detection', 'hit-region', 'sufficient-element-description', 'dynamic-type', 'text-clipped', 'trait'];
const BUNDLE = 'agency.izzy.test';
const PRODUCTS = '.izzy-ds/cache/ios/DerivedData/Build/Products/Debug-iphonesimulator';
const APP_TYPE = 'com.apple.product-type.application'; // PRODUCT_TYPE of an app, as recorded from Xcode 27.0

// Recorded 2026-12-08 on Xcode 27.0: part of `xcodebuild test -scheme DSTokens` on the example's generated package with
// one expected byte changed (the lines between the run's start and its summary).
const TOKENS_LOG = readFileSync('test/adapters/ios/rendered/fixtures/dstokens-test-failed.txt', 'utf8');
const TOKENS_FAILURE = '\u2718 Test "color.action.primary" recorded an issue at ColorResolutionTests.swift:21:9: Expectation failed: rgba8(Color.ds.actionPrimary, .light, .normal) == [17, 18, 25, 255]';

interface Gallery { component: string; state: string; file: string; line: number }
const GALLERY: Gallery[] = [
  { component: 'Button', state: 'default', file: 'ios/App/Gallery.swift', line: 4 },
  { component: 'Button', state: 'disabled', file: 'ios/App/Gallery.swift', line: 5 },
  { component: 'Button', state: 'pressed', file: 'ios/App/Gallery.swift', line: 6 }, // not in the spec's states: no unit
  { component: 'ServicesScreen', state: 'default', file: 'ios/App/Screens/ServicesScreen.swift', line: 9 },
];
const BUTTON = { name: 'Button', kind: 'component', platforms: ['ios'], states: ['default', 'disabled', 'focus-visible'] } as unknown as Spec;

interface Setup {
  tier?: Tier; scope?: CheckScope; specs?: Spec[]; gallery?: Gallery[]; state?: 'Shutdown' | 'Booted'; xcode?: string;
  env?: Record<string, string>; consumer?: boolean; brand?: string; options?: Partial<IosOptions>; appearances?: string[];
  runner?: (plan: RunPlan, call: Call) => ExecResult | Promise<ExecResult>; tokens?: () => ExecResult; summary?: () => ExecResult; tests?: () => ExecResult; tokensSummary?: () => ExecResult;
  plutil?: Record<string, string>; noRunner?: boolean;
  settings?: (root: string) => unknown; // what `xcodebuild -showBuildSettings -json` prints (test input)
}

/** A unit the runner ran cleanly (test input, the shape of Fixtures/run-report.json). */
const ranClean = (u: RunPlan['units'][number]): UnitReport => ({
  id: u.id, status: 'ran', audits: u.expectedCanvas.includes('|size=large|') ? ALL7 : ALL7.filter((a) => a !== 'dynamic-type'), issues: [], snapshot: 'compared', launches: 1, notes: [],
});
const writeReport = (plan: RunPlan, units: UnitReport[]) => writeFileSync(plan.reportPath, `${JSON.stringify({ version: 1, units })}\n`);
const summaryOf = (over: (s: Record<string, unknown>) => void) => () => {
  const s = JSON.parse(PASSED_SUMMARY) as Record<string, unknown>;
  over(s);
  return done(0, JSON.stringify(s));
};
const runValue = (plan: RunPlan) => plan.units[0]!.id.slice(plan.units[0]!.id.lastIndexOf('|run='));
const cleanRunner = (plan: RunPlan) => {
  writeReport(plan, plan.units.map(ranClean));
  return done(0);
};

async function setup(s: Setup = {}) {
  const brand = s.brand ?? 'izzy';
  const reg = s.consumer ? '.izzy-ds/home/tokens-dist/ios' : 'tokens-dist/ios';
  const kit = s.options?.testKit ?? '.izzy-ds/ios/IzzyDSTestKit';
  const files: Record<string, string> = {
    [`${reg}/izzy-ds-ios.json`]: JSON.stringify({ version: 1, defaultBrand: brand, brands: [brand] }),
    [`${reg}/${brand}/DSTokens/izzy-ds-ios.json`]: JSON.stringify({ version: 1, brand, appearances: s.appearances ?? ['light', 'dark'], customFontFamilies: [], notProjected: [] }),
    'ios/App/Gallery.swift': '// test input\n',
    'ios/App/Screens/ServicesScreen.swift': '// test input\n',
    'ios/App.xcodeproj/project.pbxproj': '// test input\n',
    'ios/App.xcworkspace/contents.xcworkspacedata': '<!-- test input -->\n',
  };
  if (!s.noRunner) files[`${kit}/Runner/IzzyDSRunner.xcodeproj/project.pbxproj`] = '// test input\n';
  const root = await makeRepo(files);
  const c = sourceCtx(root, { tier: s.tier ?? 'pr', scope: s.scope, options: s.options }) as AdapterContext<IosOptions>;
  if (s.consumer) (c.config as { role: string }).role = 'consumer';
  if (s.brand !== undefined) c.options = { ...c.options, brand };
  c.specs = s.specs ?? [BUTTON];
  const d = sourceDeps(async () => done(0));
  writeFileSync(path.join(path.dirname(d.env.DEVELOPER_DIR!), 'version.plist'),
    `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>CFBundleShortVersionString</key><string>${s.xcode ?? '27.0'}</string></dict></plist>\n`);
  const plans: RunPlan[] = [];
  const tokenBundles = new Set<string>();
  const plutil = s.plutil ?? { 'App.app': BUNDLE, 'Widget.app': 'agency.izzy.test.widget' };
  const { exec, calls } = fakeExec(async (file: string, args: string[], opts: ExecOptions) => {
    const cmd = `${path.basename(file)} ${args.slice(0, 2).join(' ')}`;
    if (file.endsWith('izzy-ds-swift-check')) {
      const req = JSON.parse(opts.input!) as { files: string[] };
      return done(0, JSON.stringify({ version: 1, findings: [], usage: Object.fromEntries(req.files.map((f) => [f, []])), gallery: s.gallery ?? GALLERY }));
    }
    if (cmd === 'xcrun simctl list') return done(0, LIST.replace(/("udid": "00000000-0000-4000-8000-000000000007",[^}]*"state": )"Shutdown"/, `$1"${s.state ?? 'Shutdown'}"`));
    if (cmd.startsWith('xcrun simctl')) return done(0);
    if (cmd === 'xcodebuild build -project' || cmd === 'xcodebuild build -workspace') {
      for (const app of Object.keys(plutil)) {
        mkdirSync(path.join(root, PRODUCTS, app), { recursive: true });
        writeFileSync(path.join(root, PRODUCTS, app, 'Info.plist'), 'test input');
      }
      return done(0, '** BUILD SUCCEEDED **\n');
    }
    if (cmd === 'xcodebuild -showBuildSettings -json') {
      // test input in the shape recorded from Xcode 27.0: one entry per target of the scheme
      const settings = s.settings?.(root) ?? Object.entries(plutil).map(([app, id]) => ({
        action: 'build', target: app.replace(/\.app$/, ''),
        buildSettings: { TARGET_BUILD_DIR: path.join(root, PRODUCTS), FULL_PRODUCT_NAME: app, PRODUCT_BUNDLE_IDENTIFIER: id, WRAPPER_EXTENSION: 'app', PRODUCT_TYPE: APP_TYPE },
      }));
      return done(0, JSON.stringify(settings));
    }
    if (file === '/usr/bin/plutil') return done(0, `${plutil[path.basename(path.dirname(args.at(-1)!))]}\n`);
    if (cmd === 'xcodebuild test -scheme') {
      tokenBundles.add(args[args.indexOf('-resultBundlePath') + 1]!);
      return s.tokens?.() ?? done(0, '** TEST SUCCEEDED **\n');
    }
    if (cmd === 'xcodebuild test -project') {
      const plan = JSON.parse(readFileSync(opts.env.TEST_RUNNER_IZZY_DS_RUN_PLAN!, 'utf8')) as RunPlan;
      plans.push(plan);
      return (s.runner ?? cleanRunner)(plan, calls.at(-1)!);
    }
    if (cmd === 'xcrun xcresulttool get' && tokenBundles.has(args[args.indexOf('--path') + 1]!)) return s.tokensSummary?.() ?? done(0, TOKENS_SUMMARY);
    if (cmd === 'xcrun xcresulttool get' && args[3] === 'tests') return s.tests?.() ?? done(0, PASSED_TESTS);
    if (cmd === 'xcrun xcresulttool get') return s.summary?.() ?? done(0, PASSED_SUMMARY);
    throw new Error(`unexpected spawn: ${file} ${args.join(' ')}`);
  });
  const deps: IosDeps = { ...d, exec, env: { ...d.env, ...s.env } };
  // every result of the stage answers each unit once (review 2 F13): checked on every run of every test
  const run = async () => {
    const r = await runIosRendered(c, deps);
    const ids = r.map((u) => u.unit);
    expect(ids.filter((id, n) => ids.indexOf(id) !== n), 'unit ids answered twice').toEqual([]);
    return r;
  };
  return { root, ctx: c, deps, calls, plans, run };
}

const kinds = (calls: Call[]) => calls.map((c) => {
  const base = path.basename(c.file);
  if (base === 'izzy-ds-swift-check') return `checker ${c.args[0]}`;
  if (base === 'plutil') return 'plutil';
  if (base === 'xcodebuild' && c.args[0] === '-showBuildSettings') return 'app settings';
  if (base === 'xcodebuild') return c.args.includes('-scheme') && c.args[c.args.indexOf('-scheme') + 1] === 'DSTokens' ? 'tokens test' : c.args[0] === 'build' ? 'app build' : 'runner test';
  return `${base} ${c.args.slice(0, 2).join(' ')}`;
});
const outcome = (r: CheckUnitResult[], unit: string) => r.find((u) => u.unit === unit);
// The 54 rendered units the default setup plans (Button default and disabled, ServicesScreen default; 9 configs; 2 each)
const PLANNED = (() => {
  const configs = ['light', 'dark'].flatMap((appearance) => [['ltr', 'en'], ['rtl', 'pseudo-rtl']].flatMap(([direction, locale]) => ['default', 'largest'].map((textSize) => `izzy,${appearance},${direction},${textSize},${locale}`)));
  configs.push('izzy,light,ltr,default,pseudo-long');
  return ['Button/default', 'Button/disabled', 'ServicesScreen/default'].flatMap((s) => configs.flatMap((c) => [`ios:rendered:${s}@${c}`, `ios:rendered:${s}@${c}#snapshot`])).sort();
})();
const renderedIds = (r: CheckUnitResult[]) => r.map((u) => u.unit).filter((u) => u.startsWith('ios:rendered:Button') || u.startsWith('ios:rendered:ServicesScreen')).sort();

describe('runIosRendered', () => {
  it('edit returns nothing and spawns nothing', async () => {
    const t = await setup({ tier: 'edit' });
    expect(await t.run()).toEqual([]);
    expect(t.calls).toEqual([]);
  });

  it('spawns in the plan’s order with the simulator Shutdown, and shuts down the device it booted', async () => {
    const t = await setup();
    const r = await t.run();
    expect(kinds(t.calls)).toEqual([
      'checker check', 'xcrun simctl list', 'xcrun simctl boot', 'xcrun simctl bootstatus', 'app build', 'app settings', 'plutil',
      'xcrun simctl install', 'tokens test', 'xcrun xcresulttool get', 'runner test', 'xcrun xcresulttool get', 'xcrun xcresulttool get', 'xcrun simctl shutdown',
    ]);
    expect(t.calls.find((c) => c.args[1] === 'install')!.args).toEqual(['simctl', 'install', UDID, path.join(await realRoot(t.root), PRODUCTS, 'App.app')]);
    expect(t.calls.at(-1)!.args).toEqual(['simctl', 'shutdown', UDID]);
    expect(r.filter((u) => u.outcome !== 'pass')).toEqual([]);
    // 2 spec states × 9 configs + the screen's 1 state × 9, two units each, plus the tokens test
    expect(r).toHaveLength(2 * 27 + 1);
    expect(outcome(r, 'ios:rendered:tokens-test')!.outcome).toBe('pass');
  });

  // the CI job's limit is made of these (install/templates.ts), so that they all fire before GitHub stops the job
  it("STAGE_TOOLS_MINUTES is the sum of a whole run's deadlines, without the two builds and the runner", async () => {
    const t = await setup();
    await t.run();
    const minutes = t.calls.reduce((sum, c) => sum + c.opts.timeoutMs / 60_000, 0);
    const { buildMinutes, testMinutes } = t.ctx.options.timeouts;
    expect(STAGE_TOOLS_MINUTES).toBe(minutes - 2 * buildMinutes - testMinutes);
  });

  it('with the simulator already Booted: no boot, no bootstatus, no shutdown', async () => {
    const t = await setup({ state: 'Booted' });
    await t.run();
    expect(kinds(t.calls)).toEqual([
      'checker check', 'xcrun simctl list', 'app build', 'app settings', 'plutil', 'xcrun simctl install', 'tokens test', 'xcrun xcresulttool get', 'runner test', 'xcrun xcresulttool get', 'xcrun xcresulttool get',
    ]);
  });

  it('passes every argument as its own array entry (the app build, the tokens test, the runner)', async () => {
    const t = await setup({ options: { workspace: 'ios/App.xcworkspace' } });
    await t.run();
    const real = await realRoot(t.root);
    const build = t.calls.find((c) => c.args[0] === 'build')!;
    expect(build.file).toBe(path.join(await realRoot(t.deps.env.DEVELOPER_DIR!), 'usr/bin/xcodebuild'));
    expect(build.args).toEqual([
      'build', '-workspace', path.join(real, 'ios/App.xcworkspace'), '-scheme', 'App', '-configuration', 'Debug', '-destination', `id=${UDID}`,
      '-derivedDataPath', path.join(real, '.izzy-ds/cache/ios/DerivedData'), '-skipPackagePluginValidation', '-onlyUsePackageVersionsFromResolvedFile', 'CODE_SIGNING_ALLOWED=NO',
    ]);
    expect(build.opts.cwd).toBe(t.root);
    expect(build.opts.timeoutMs).toBe(20 * 60_000);
    const tokens = t.calls.find((c) => kinds([c])[0] === 'tokens test')!;
    const tokensBundle = tokens.args[tokens.args.indexOf('-resultBundlePath') + 1]!;
    expect(tokens.args).toEqual(['test', '-scheme', 'DSTokens', '-destination', `id=${UDID}`, '-derivedDataPath', path.join(real, '.izzy-ds/cache/ios/TokensDerivedData'), '-resultBundlePath', tokensBundle]);
    expect(path.dirname(path.dirname(tokensBundle))).toBe(tmpdir());
    expect(existsSync(path.dirname(tokensBundle))).toBe(false);
    expect(tokens.opts.cwd).toBe(path.join(real, 'tokens-dist/ios/izzy/DSTokens'));
    const runner = t.calls.find((c) => kinds([c])[0] === 'runner test')!;
    const bundle = runner.args[runner.args.indexOf('-resultBundlePath') + 1]!;
    expect(runner.args).toEqual([
      'test', '-project', path.join(real, '.izzy-ds/ios/IzzyDSTestKit/Runner/IzzyDSRunner.xcodeproj'), '-scheme', 'IzzyDSRunner', '-destination', `id=${UDID}`,
      '-derivedDataPath', path.join(real, '.izzy-ds/cache/ios/RunnerDerivedData'), '-resultBundlePath', bundle,
    ]);
    expect(runner.opts.timeoutMs).toBe(60 * 60_000);
    expect(runner.opts.env.DEVELOPER_DIR).toBe(await realRoot(t.deps.env.DEVELOPER_DIR!)); // resolveDeveloperDir's canonical path
    expect(path.isAbsolute(runner.opts.env.TEST_RUNNER_IZZY_DS_RUN_PLAN!)).toBe(true);
  });

  it('the project is passed to xcodebuild as a verified absolute path; one behind a link out of the repository is refused (D12)', async () => {
    const t = await setup();
    await t.run();
    expect(t.calls.find((c) => c.args[0] === 'build')!.args.slice(1, 3)).toEqual(['-project', path.join(await realRoot(t.root), 'ios/App.xcodeproj')]);
    const linked = await setup({ options: { project: 'ios/Out.xcodeproj' } });
    symlinkSync(tempDirOutside(), path.join(linked.root, 'ios/Out.xcodeproj'));
    const r = await linked.run();
    expect(renderedIds(r)).toEqual(PLANNED);
    expect(outcome(r, 'ios:rendered:build')!.detail).toMatch(/Out\.xcodeproj/);
    expect(kinds(linked.calls)).toEqual(['checker check']);
  });

  it('writes a plan with precision 1 / 0.98, absolute paths in a fresh run folder, and the spec’s units only for its states', async () => {
    const t = await setup({ specs: [{ ...BUTTON, a11y: { minTarget: { ios: '48pt' } } } as Spec] });
    await t.run();
    const plan = t.plans[0]!;
    expect(plan.snapshot).toEqual({ directory: path.join(await realRoot(t.root), 'ios/Snapshots'), compare: true, record: 'never', precision: 1, perceptualPrecision: 0.98 });
    expect(plan.bundleId).toBe(BUNDLE);
    const runDir = path.dirname(plan.reportPath);
    expect(path.dirname(runDir)).toBe(path.join(await realRoot(t.root), RUNS_DIR));
    expect(path.basename(runDir)).toMatch(/^[0-9a-f]{8}-[0-9]+-[0-9a-f]{8}$/);
    expect(t.calls.find((c) => kinds([c])[0] === 'runner test')!.opts.env.TEST_RUNNER_IZZY_DS_RUN_PLAN).toBe(path.join(runDir, 'plan.json'));
    const buttons = plan.units.filter((u) => u.component === 'Button');
    expect(new Set(buttons.map((u) => u.state))).toEqual(new Set(['default', 'disabled']));
    expect(buttons.every((u) => u.minTarget === 48)).toBe(true);
    expect(plan.units.filter((u) => u.component === 'ServicesScreen').every((u) => u.minTarget === 44)).toBe(true);
    // each wire id is the unit id plus this run's random value (review D03), the same value for every unit
    const values = new Set(plan.units.map((u) => /\|run=([0-9a-f]{16})$/.exec(u.id)![1]));
    expect(values.size).toBe(1);
    for (const u of plan.units) expect(parseRenderedUnitId(u.id.slice(0, u.id.lastIndexOf('|run=')))!.configKey).toBe(u.configKey);
    expect(existsSync(runDir)).toBe(false); // removed after the run
  });

  it('a kit copy older than the CLI, whose runner reports no identifiers: a finding says so, and which command brings the new one', async () => {
    const t = await setup({ runner: (plan) => { firstFails(plan); return done(0); } });
    const f = (await t.run()).flatMap((u) => u.findings);
    expect(f.map((x) => x.render?.exceptable)).toEqual([{ refused: expect.stringMatching(/^this project's copy of the test kit is older than this izzy-ds and doesn't show that an accessibilityIdentifier is this element's alone; run npx izzy-ds@\S+ update$/) as string }]);
  });

  it('a kit copy older than the CLI, whose runner writes neither `launches` nor `notes`: its units pass, with no advice', async () => {
    const t = await setup({ runner: (plan) => {
      const units = plan.units.map(ranClean).map(({ launches: _l, notes: _n, ...older }) => older);
      writeFileSync(plan.reportPath, `${JSON.stringify({ version: 1, units })}\n`);
      return done(0);
    } });
    const r = await t.run();
    const planned = r.filter((x) => t.plans[0]!.units.some((u) => x.unit.startsWith(u.id.slice(0, u.id.lastIndexOf('|run=')))));
    expect(planned.length).toBe(t.plans[0]!.units.length * 2);
    expect(planned.filter((x) => x.outcome !== 'pass' || x.detail !== undefined || x.advice !== undefined)).toEqual([]);
  });

  it('scope.components: only those components, no screens', async () => {
    const t = await setup({ scope: { all: false, files: [], components: ['Button'] } });
    await t.run();
    expect(new Set(t.plans[0]!.units.map((u) => u.component))).toEqual(new Set(['Button']));
  });

  it('scope.files: the screens, and no spec component', async () => {
    const t = await setup({ scope: { all: false, files: ['ios/App/Screens/ServicesScreen.swift'], components: [] } });
    await t.run();
    expect(new Set(t.plans[0]!.units.map((u) => u.component))).toEqual(new Set(['ServicesScreen']));
  });

  it('the runner exits 65 with no report: every planned unit is error with exit 65 and names ios:rendered:run, which alone holds the first failure text; shutdown still runs', async () => {
    const t = await setup({ runner: () => done(65, '', '** TEST FAILED **'), summary: () => done(0, FAILED_SUMMARY) });
    const r = await t.run();
    const rendered = r.filter((u) => u.unit !== 'ios:rendered:tokens-test' && u.unit !== 'ios:rendered:run');
    expect(rendered).toHaveLength(54);
    for (const u of rendered) {
      expect(u.outcome).toBe('error');
      expect(u.detail).toContain('runner did not report this unit');
      expect(u.detail).toContain('exited 65');
      expect(u.detail).toContain('see ios:rendered:run');
      expect(u.detail).not.toContain(FIRST_FAILURE);
    }
    const run = r.filter((u) => u.unit === 'ios:rendered:run');
    expect(run).toHaveLength(1);
    expect(run[0]!.detail!.split(FIRST_FAILURE)).toHaveLength(2);
    expect(kinds(t.calls).at(-1)).toBe('xcrun simctl shutdown');
    expect(readFileSync(path.join(t.root, PUBLISHED_DIR, 'result-summary.json'), 'utf8')).toBe(FAILED_SUMMARY);
  });

  // review 2, 5: xcodebuild's own output can end with the assertion the bundle lists too
  it('a first failure that the end of the output already holds is said there alone (test input)', async () => {
    const printed = `test input: Runner.swift:1: error: ${FIRST_FAILURE}`;
    const t = await setup({ runner: () => done(65, `${printed}\n** TEST FAILED **`, ''), summary: () => done(0, FAILED_SUMMARY) });
    const run = (await t.run()).find((u) => u.unit === 'ios:rendered:run')!;
    expect(run.detail).toContain(`${printed}\n** TEST FAILED **`);
    expect(run.detail!.split(FIRST_FAILURE)).toHaveLength(2);
    expect(run.detail).not.toContain('first failure:');
  });

  it('two runs use two result bundles under the system temp folder, both gone after, also when the runner throws', async () => {
    const bundles: string[] = [];
    const grab = (call: Call) => call.args[call.args.indexOf('-resultBundlePath') + 1]!;
    const a = await setup({ runner: (plan, call) => { bundles.push(grab(call)); return cleanRunner(plan); } });
    await a.run();
    const b = await setup({ runner: (_plan, call) => { bundles.push(grab(call)); throw new Error('test input: spawn failed'); } });
    const r = await b.run();
    expect(bundles[0]).not.toBe(bundles[1]);
    for (const x of bundles) {
      expect(path.dirname(path.dirname(x))).toBe(tmpdir());
      expect(existsSync(path.dirname(x))).toBe(false);
    }
    expect(r.filter((u) => u.unit !== 'ios:rendered:tokens-test').every((u) => u.outcome === 'error')).toBe(true);
    expect(kinds(b.calls).at(-1)).toBe('xcrun simctl shutdown');
  });

  // ---- review D01, D02, D03: a pass needs this run's own proof ----
  const contrast = (u: RunPlan['units'][number]): UnitReport => ({ ...ranClean(u), issues: [{ rule: 'ios/a11y-contrast', message: 'test input: low contrast', element: 'staticText:x' }] });
  const firstFails = (plan: RunPlan) => writeReport(plan, plan.units.map((u, n) => (n === 0 ? contrast(u) : ranClean(u))));
  const rendered = (r: CheckUnitResult[]) => r.filter((u) => u.unit.startsWith('ios:rendered:Button') || u.unit.startsWith('ios:rendered:ServicesScreen'));

  // ---- issue #173: a reason not to pass, apart from a unit's findings, survives an exception that covers them all ----
  describe('a unit whose every audit finding is excepted', () => {
    const FIRST = 'ios:rendered:Button/default@izzy,light,ltr,default,en';
    const said = (units: CheckUnitResult[], unit: string) => units.find((u) => u.unit === unit)?.outcome;
    // what `check` does with the stage's units (run.ts finish()): the exception (test input) covers the rule everywhere on Button
    const excepted = (units: CheckUnitResult[]) => {
      const exception = { platform: 'ios' as const, rule: 'ios/a11y-contrast', states: BUTTON.states, configurations: 'all' as const, elements: 'all' as const, reason: 'IZZY (2026-12-24): test input', evidence: ['https://example.com/test-input'] };
      return splitSuppressions(applyExceptions(units, [{ spec: { ...BUTTON, file: 'specs/components/button.md' }, index: 0, exception }]).results);
    };
    // the first unit has the finding, in the entry `over` makes of it; the others ran cleanly
    const first = (over: Partial<UnitReport> = {}) => (plan: RunPlan) => writeReport(plan, plan.units.map((u, n) => (n === 0 ? { ...contrast(u), ...over } : ranClean(u))));

    it('passes when nothing else stood against it, and its snapshot unit keeps its own answer', async () => {
      const { results, suppressed } = excepted(await (await setup({ runner: (plan) => { firstFails(plan); return done(0); } })).run());
      expect(suppressed).toHaveLength(1);
      expect(said(results, FIRST)).toBe('pass');
      expect(said(results, `${FIRST}#snapshot`)).toBe('pass');
    });

    it.each([
      ['the runner exited 65', () => done(65, '', '** TEST FAILED **'), () => done(0, FAILED_SUMMARY), /the runner exited 65/],
      ['the runner timed out', () => timedOut(), undefined, /timed out after 60 min/],
      ['the runner was killed', () => ({ ...done(0), code: null, signal: 'SIGKILL' as const }), undefined, /was ended by SIGKILL/],
      ['the runner printed too much', () => ({ ...done(0), code: null, signal: 'SIGTERM' as const, overflowed: true }), undefined, /printed more output than izzy-ds keeps/],
      ['the result bundle skipped the test', () => done(0), summaryOf((s) => { s.passedTests = 0; s.skippedTests = 1; }), /not proven by this run's result bundle/],
      ['the result bundle lists a failure', () => done(0), () => done(0, FAILED_SUMMARY), /not proven by this run's result bundle/],
      ['the result bundle can\'t be read', () => done(0), () => done(1, '', 'test input: no bundle'), /not proven by this run's result bundle/],
    ])('stays an error that says why, its finding suppressed: %s', async (_name, ended, summary, why) => {
      const units = await (await setup({ runner: (plan) => { firstFails(plan); return ended(); }, ...(summary === undefined ? {} : { summary }) })).run();
      expect(units.find((u) => u.unit === FIRST)!.findings.map((f) => f.rule)).toEqual(['ios/a11y-contrast']); // reported all the same
      const { results, suppressed } = excepted(units);
      expect(suppressed).toHaveLength(1);
      const u = results.find((x) => x.unit === FIRST)!;
      expect([u.outcome, u.detail]).toEqual(['error', expect.stringMatching(why)]);
      expect(rendered(results).filter((x) => x.outcome === 'pass')).toEqual([]);
    });

    // review 1 of #206, finding 2: `Passed` with one test passed says nothing about the run-plan test
    it.each([
      ['skipped itself after its report, beside a test that passed', () => done(0, SKIPPED_SUMMARY), () => done(0, SKIPPED_TESTS), /RunPlanUITests\/testRunPlan\(\) was not passed: Skipped/],
      ['is not in the bundle', undefined, () => done(0, PASSED_TESTS.replaceAll('RunPlanUITests', 'OtherUITests')), /holds no RunPlanUITests\/testRunPlan\(\)/],
      ['passed in a target that is not the kit\'s', undefined, () => done(0, ELSEWHERE_TESTS), /holds no RunPlanUITests\/testRunPlan\(\) of the target IzzyDSRunnerUITests/],
      ['can\'t be looked up', undefined, () => done(1, '', 'test input: no bundle'), /xcrun xcresulttool exited 1: test input: no bundle/],
    ])('is an error when the run-plan test %s, though the runner exited 0', async (_name, summary, tests, why) => {
      const units = await (await setup({ runner: (plan) => { firstFails(plan); return done(0); }, tests, ...(summary === undefined ? {} : { summary }) })).run();
      expect(units.filter((u) => u.unit === 'ios:rendered:run').map((u) => u.detail)).toEqual([expect.stringMatching(why)]);
      expect(outcome(units, 'ios:rendered:tokens-test')!.outcome).toBe('pass'); // its own bundle, judged by its own rule
      const { results, suppressed } = excepted(units);
      expect(suppressed).toHaveLength(1);
      expect(results.find((x) => x.unit === FIRST)).toMatchObject({ outcome: 'error', detail: expect.stringMatching(/not proven by this run's result bundle/) as string });
      expect(rendered(results).filter((x) => x.outcome === 'pass')).toEqual([]);
    });

    it.each<[string, Partial<UnitReport>, RegExp]>([
      ['an audit call that threw', { status: 'error', detail: 'accessibility audit of contrast failed after 1 issue: test input', audits: [], snapshot: 'skipped' }, /accessibility audit of contrast failed/],
      ['a launch that stopped the unit', { status: 'error', detail: 'the runner stopped during this unit', audits: [], snapshot: 'skipped', launches: 2 }, /the runner stopped during this unit, in launch 2/],
      ['audit types that were not judged', { audits: ['contrast'] }, /these audit types were not judged/],
    ])('stays an error that says why, its finding kept and suppressed: %s', async (_name, over, why) => {
      const units = await (await setup({ runner: (plan) => { first(over)(plan); return done(0); } })).run();
      expect(units.find((u) => u.unit === FIRST)!.findings.map((f) => f.rule)).toEqual(['ios/a11y-contrast']); // reported when nothing excepts it
      const { results, suppressed } = excepted(units);
      expect(suppressed.map((f) => f.rule)).toEqual(['ios/a11y-contrast']);
      const u = results.find((x) => x.unit === FIRST)!;
      expect([u.outcome, u.detail]).toEqual(['error', expect.stringMatching(why)]);
      expect(said(results, `${FIRST}#snapshot`)).toBe('error');
    });

    // through runCheck itself, with the iOS adapter's own list: what D01 kept `fail` for (an established failure is reported)
    // holds on an `error` unit too, in the text report and in --json, with an exception and without one
    const runnerFailed = { runner: (plan: RunPlan) => { firstFails(plan); return done(65, '', '** TEST FAILED **'); }, summary: () => done(0, FAILED_SUMMARY) };
    const partialAudit = { runner: (plan: RunPlan) => { first({ audits: ['contrast'] })(plan); return done(0); } };
    it.each([
      ['the runner failed', runnerFailed, 'this unit ran and failed, but the runner exited 65', false], ['the runner failed', runnerFailed, 'this unit ran and failed, but the runner exited 65', true],
      ['the audit was partial', partialAudit, 'the runner says this unit ran, but these audit types were not judged', false], ['the audit was partial', partialAudit, 'the runner says this unit ran, but these audit types were not judged', true],
    ])('in the check, %s: the run exits 2, the unit is an ERROR that says why, its finding is printed and in the report (%#)', async (_name, how, why, withException) => {
      const units = await (await setup(how)).run();
      const spec = readFileSync('test/fixtures/specs/components/button.md', 'utf8');
      const entry = [
        'rendered-exceptions: # test input', '  - platform: ios', '    rule: ios/a11y-contrast', '    states: [default]', '    configurations: all', '    elements: all',
        "    reason: 'IZZY (2026-12-24): test input'", '    evidence: [https://example.com/test-input]', 'fixtures: [',
      ].join('\n');
      const root = await makeRepo({
        '.izzy-ds/config.json': JSON.stringify({
          version: 1, role: 'both', prefix: 'izzy', sourceLocale: 'en', locales: ['en'], a11yLevel: 'AA', core: { level: 'observe' },
          platforms: { ios: { level: 'strict', source: ['ios/**/*.swift'] } }, outputs: ['ios'],
        }),
        'tokens-dist/registry.json': JSON.stringify(testRegistry(['color.action.primary', 'space.inline.md'])),
        'specs/components/button.md': withException ? spec.replace('fixtures: [', entry) : spec,
      });
      const adapter: Adapter = { ...stubAdapter('ios', { run: (stage) => (stage === 'rendered' ? units : []) }), renderedExceptionRules: iosAdapter.renderedExceptionRules! };
      const report = await runCheck({ root, tier: 'pr', scope: { all: true }, stages: ['rendered'] }, {
        readOnly: true, builds: true, host: 'darwin', env: {}, deps: { adapters: [adapter], coreChecks: [], compat: { izzyDs: '0.0.0', tools: {} } },
      });
      expect(report.evaluation.exitCode).toBe(2);
      expect(report.results.find((u) => u.unit === FIRST)).toMatchObject({ outcome: 'error', detail: expect.stringMatching(new RegExp(`^${why}`)) as string });
      expect(report.evaluation.errors.map((u) => u.unit)).toEqual(expect.arrayContaining(how === runnerFailed ? [FIRST, 'ios:rendered:run'] : [FIRST]));
      const text = formatHuman(report);
      expect(text).toMatch(new RegExp(`^ERROR +ios:rendered:Button/default@izzy,light,ltr,default,en {2}${why}`, 'm'));
      const json = JSON.parse(JSON.stringify(report)) as typeof report;
      const [reported, other] = withException ? [json.suppressions, json.findings] : [json.findings, json.suppressions];
      expect(reported.filter((f) => f.rule === 'ios/a11y-contrast').map((f) => f.render?.element)).toEqual(['staticText:x']);
      expect(other.filter((f) => f.rule === 'ios/a11y-contrast')).toEqual([]);
      expect(text).toMatch(withException ? /^SUPPRESS ios\/a11y-contrast .*staticText:x .*test input/m : /^FAIL +ios\/a11y-contrast .*staticText:x {2}test input: low contrast/m);
      if (withException) expect(json.exceptions).toEqual([expect.objectContaining({ status: 'matched' })]);
    });

    it('a unit the runner did not report has no finding to except: it stays an error', async () => {
      const { results } = excepted(await (await setup({ runner: (plan) => { writeReport(plan, plan.units.slice(1).map(ranClean)); return done(0); } })).run());
      expect([said(results, FIRST), said(results, `${FIRST}#snapshot`)]).toEqual(['error', 'error']);
    });

    it.each(['ios/snapshot-mismatch', 'ios/snapshot-missing'])('a %s beside it still fails, in the snapshot unit', async (rule) => {
      const issues = [{ rule: 'ios/a11y-contrast', message: 'test input: low contrast', element: 'staticText:x' }, { rule, message: 'test input', element: 'snapshot' }];
      const { results } = excepted(await (await setup({ runner: (plan) => { first({ issues })(plan); return done(0); } })).run());
      expect([said(results, FIRST), said(results, `${FIRST}#snapshot`)]).toEqual(['pass', 'fail']);
    });

    it('a target size beside it still fails the unit', async () => {
      const issues = [{ rule: 'ios/a11y-contrast', message: 'test input: low contrast', element: 'staticText:x' }, { rule: 'ios/target-size', message: 'test input', element: 'button:x' }];
      const { results } = excepted(await (await setup({ runner: (plan) => { first({ issues })(plan); return done(0); } })).run());
      expect(results.find((u) => u.unit === FIRST)).toMatchObject({ outcome: 'fail', findings: [{ rule: 'ios/target-size' }] });
    });
  });

  it('the runner exits 65 after a clean report: no unit passes, each names the exit; a unit the report fails keeps its finding (D01, #173)', async () => {
    const t = await setup({ runner: (plan) => { firstFails(plan); return done(65, '', '** TEST FAILED **'); }, summary: () => done(0, FAILED_SUMMARY) });
    const r = rendered(await t.run());
    expect(r).toHaveLength(54);
    expect(r.filter((u) => u.outcome === 'pass')).toEqual([]);
    expect(r.filter((u) => u.findings.length > 0).map((u) => [u.unit, u.findings.map((f) => f.rule)])).toEqual([['ios:rendered:Button/default@izzy,light,ltr,default,en', ['ios/a11y-contrast']]]);
    expect(r[0]!.detail).toMatch(/^this unit ran and failed, but the runner exited 65/);
    for (const u of r) expect([u.outcome, u.detail]).toEqual(['error', expect.stringContaining('the runner exited 65')]);
  });

  // GitHub's 3-core machine, 2026-12-23: 416 units said only "the runner exited 70", and what xcodebuild printed was dropped
  it('the runner exits 70 with no report: one ios:rendered:run error holds the end of xcodebuild\'s output, bounded, with the checkout\'s and the home folder\'s own paths cut; each unit points at it', async () => {
    let root = '';
    const t = await setup({
      env: { HOME: '/Users/test-input' },
      runner: () => done(70, [...Array.from({ length: 500 }, (_, n) => `test input: line ${n}`), `Writing to ${root}/.izzy-ds/cache/ios/x.log`].join('\n'),
        'xcodebuild: error: test input: Unable to boot the Simulator, see /Users/test-input/Library/Logs/x.log\n'),
      summary: () => done(1, '', 'test input: no bundle'),
    });
    root = realpathSync(t.root);
    const all = await t.run();
    const run = all.filter((u) => u.unit === 'ios:rendered:run');
    expect(run).toHaveLength(1);
    expect(run[0]!.outcome).toBe('error');
    const { detail } = run[0]!;
    expect(detail).toContain('exited 70');
    expect(detail).toContain('Unable to boot the Simulator, see ~/Library/Logs/x.log');
    expect(detail).toContain('Writing to .izzy-ds/cache/ios/x.log');
    expect(detail).toContain('test input: line 499');
    expect(detail).not.toContain('test input: line 480');
    expect(detail).not.toContain(root);
    expect(detail).not.toContain('/Users/test-input');
    for (const u of rendered(all)) {
      expect(u.detail).toContain('exited 70');
      expect(u.detail).toContain('see ios:rendered:run');
      expect(u.detail).not.toContain('Unable to boot'); // once, not once per unit
    }
  });

  // Every value below is a test input, made up and plainly not real; the report holds these details and CI uploads it.
  const HOME = '/Users/test-input';
  const env = { HOME, USER: 'test-input' };
  const failing = (text: string) => summaryOf((s) => { s.result = 'Failed'; s.testFailures = [{ failureText: text }]; });
  const everyText = (r: CheckUnitResult[]) => r.flatMap((u) => [u.detail ?? '', ...u.findings.map((f) => f.message)]).join('\n');
  const LEAKS = ['test-input/', HOME, 'TEST_INPUT_TOKEN', 'not-a-real'];

  it('what xcodebuild printed is stored without the variables, the URL\'s password and the home folder, also a bare one', async () => {
    const t = await setup({
      env,
      runner: () => done(70, [
        '    export TEST_INPUT_TOKEN\\=not-a-real-token', '    setenv TEST_INPUT_TOKEN not-a-real-token',
        'fatal: https://test-input:not-a-real-password@example.invalid/kit.git', `cd ${HOME}`,
        // longer than the bound on a line: cut before cleaning, a part of the home folder's name would be left
        `${HOME}/${'a'.repeat(1990)}`,
      ].join('\n'), `error: ${'\u00e9'.repeat(5000)}\n`),
      summary: () => done(1, '', 'test input: no bundle'),
    });
    const all = await t.run();
    const detail = all.find((u) => u.unit === 'ios:rendered:run')!.detail!;
    expect(detail).toContain('https://example.invalid/kit.git');
    expect(detail).toContain('cd ~');
    expect(detail).toContain('…');
    expect(detail).not.toContain('\ufffd');
    expect(Buffer.byteLength(detail)).toBeLessThan(10_000);
    for (const leak of [...LEAKS, 't-input']) expect(everyText(all)).not.toContain(leak);
  });

  it('the runner exits 0 with no report: the first failure, cleaned and bounded, goes once, on ios:rendered:run', async () => {
    const t = await setup({ env, runner: () => done(0), summary: failing(`test input: crash at ${HOME}/x.swift ${'\u00e9'.repeat(100_000)}`) });
    const all = await t.run();
    const run = all.filter((u) => u.unit === 'ios:rendered:run');
    expect(run).toHaveLength(1);
    expect(run[0]!.outcome).toBe('error');
    expect(run[0]!.detail).toContain('test input: crash at ~/x.swift');
    expect(Buffer.byteLength(run[0]!.detail!)).toBeLessThan(3000);
    for (const u of rendered(all)) {
      expect(u.detail).toContain('see ios:rendered:run');
      expect(u.detail).not.toContain('crash at');
    }
  });

  it('a first failure longer than the bound, after a runner that failed, is in no unit twice and nowhere whole', async () => {
    const t = await setup({ env, runner: () => done(65), summary: failing(`test input: crash ${'x'.repeat(100_000)}`) });
    const all = await t.run();
    expect(all.filter((u) => u.detail?.includes('test input: crash')).map((u) => u.unit)).toEqual(['ios:rendered:run']);
    expect(Buffer.byteLength(everyText(all))).toBeLessThan(100_000);
  });

  it('a failure of the tokens package\'s tests is stored cleaned and bounded, from xcodebuild\'s lines and from the result bundle', async () => {
    const line = `\u2718 Test "x" recorded an issue at ${HOME}/x.swift:1:1: ${'y'.repeat(100_000)}`;
    for (const over of [
      { tokens: () => done(65, line) },
      { tokensSummary: failing(`test input: failed at ${HOME}/x.swift ${'y'.repeat(100_000)}`) },
    ]) {
      const t = await setup({ env, runner: cleanRunner, ...over });
      const tokens = (await t.run()).find((u) => u.unit === 'ios:rendered:tokens-test')!;
      expect(tokens.detail).toContain('~/x.swift');
      expect(tokens.detail).not.toContain(HOME);
      expect(Buffer.byteLength(tokens.detail!)).toBeLessThan(3000);
    }
  });

  it('the report\'s own messages and details are cleaned: a picture\'s message names the checkout\'s files from the checkout', async () => {
    let root = '';
    const t = await setup({ env, runner: (plan) => {
      const [first, second] = plan.units;
      writeReport(plan, [
        { ...ranClean(first!), issues: [{ rule: 'ios/snapshot-mismatch', message: `differs from ${root}/ios/__Snapshots__/a.png, see ${HOME}`, element: 'snapshot' }] },
        { ...ranClean(second!), status: 'error', detail: `test input: no file ${root}/ios/b.png`, audits: [], snapshot: 'skipped' },
        ...plan.units.slice(2).map(ranClean),
      ]);
      return done(0);
    } });
    root = realpathSync(t.root);
    const all = await t.run();
    expect(everyText(all)).toContain('differs from ios/__Snapshots__/a.png, see ~');
    expect(everyText(all)).toContain('test input: no file ios/b.png');
    expect(everyText(all)).not.toContain(root);
    expect(everyText(all)).not.toContain(HOME);
  });

  it.each([
    ['times out', () => ({ ...timedOut(), stdout: 'test input: the last line\n' }), /timed out after 60 min/],
    ['prints more than izzy-ds keeps', () => ({ ...done(0, 'test input: the last line\n'), code: null, signal: 'SIGTERM', overflowed: true }), /printed more output than izzy-ds keeps/],
  ] as const)('a runner that %s half way: the units that finished are reported, only the others are not; no unit passes and no result bundle is read (D15)', async (_name, ended, why) => {
    const t = await setup({
      runner: (plan) => {
        const dir = path.dirname(plan.reportPath);
        const [failed, clean, running] = plan.units;
        writeReport(plan, [
          { ...ranClean(failed!), issues: [{ rule: 'ios/snapshot-mismatch', message: 'test input: differs', element: 'snapshot' }] },
          ranClean(clean!),
          { ...ranClean(running!), status: 'error', detail: 'the runner stopped during this unit', audits: [], snapshot: 'skipped', launches: 1 },
        ]);
        writeFileSync(path.join(dir, 'timings.json'), '{"test input":"sentinel"}\n');
        writeFileSync(path.join(dir, 'result-summary.json'), '{"test input":"sentinel"}\n');
        const img = path.join(dir, 'failed-snapshots', snapshotRelativePath(failed!.component, failed!.state, failed!.configKey));
        mkdirSync(path.dirname(img), { recursive: true });
        writeFileSync(img, 'test input: png bytes');
        return ended();
      },
    });
    mkdirSync(path.join(t.root, PUBLISHED_DIR), { recursive: true });
    writeFileSync(path.join(t.root, PUBLISHED_DIR, 'result-summary.json'), '{"test input":"an older run"}\n');
    const all = await t.run();
    expect(all.map((u) => u.unit).sort()).toEqual([...PLANNED, 'ios:rendered:tokens-test', 'ios:rendered:run'].sort()); // each once
    const r = rendered(all);
    expect(r.filter((u) => u.outcome === 'pass')).toEqual([]);
    const [failed, clean, running] = t.plans[0]!.units.map((u) => u.id.slice(0, u.id.lastIndexOf('|run=')));
    const of = (id: string) => r.filter((u) => u.unit === id || u.unit === `${id}#snapshot`);
    expect(of(failed!).map((u) => u.outcome)).toEqual(['error', 'error']); // it ran: the audits' pass is not trusted, and no exception may make the failure one (#173)
    expect(of(failed!).map((u) => u.findings.map((f) => f.rule))).toEqual([[], ['ios/snapshot-mismatch']]); // the finding is kept
    for (const u of of(clean!)) expect([u.outcome, u.detail]).toEqual(['error', expect.stringMatching(/^this unit ran and passed, but the runner /)]);
    for (const u of of(running!)) expect(u.detail).toMatch(/^the runner stopped during this unit, in launch 1 \(/);
    const others = r.filter((u) => ![failed, clean, running].some((id) => of(id!).includes(u)));
    expect(others).toHaveLength(48);
    for (const u of others) expect(u.detail).toMatch(/^runner did not report this unit \(/);
    for (const u of r.filter((x) => x.outcome === 'error')) expect(u.detail).toMatch(why);
    const run = all.find((u) => u.unit === 'ios:rendered:run')!;
    expect(run.detail).toMatch(why);
    expect(run.detail).toContain('test input: the last line');
    // the failed unit's image is published; what this process did not measure itself is not read back
    expect(readdirSync(path.join(t.root, PUBLISHED_DIR, 'failed-snapshots'), { recursive: true }).filter((f) => String(f).endsWith('.png'))).toHaveLength(1);
    const timings = JSON.parse(readFileSync(path.join(t.root, PUBLISHED_DIR, 'timings.json'), 'utf8')) as Record<string, number>;
    expect(Object.keys(timings)).toEqual(['buildSeconds', 'testSeconds']);
    expect(existsSync(path.join(t.root, PUBLISHED_DIR, 'result-summary.json'))).toBe(false);
    const k = kinds(t.calls);
    expect(k.slice(k.indexOf('runner test'))).not.toContain('xcrun xcresulttool get'); // only the tokens test's bundle is read
    expect(k.at(-1)).toBe('xcrun simctl shutdown');
  });

  it('a runner that times out before its first unit, and one whose report is of another run: every unit is error with the timeout (D15)', async () => {
    for (const runner of [
      () => timedOut(),
      (plan: RunPlan) => { writeReport(plan, plan.units.map((u) => ({ ...ranClean(u), id: `${u.id.slice(0, u.id.lastIndexOf('|run='))}|run=0000` }))); return timedOut(); },
    ]) {
      const t = await setup({ runner });
      const r = rendered(await t.run());
      expect(r).toHaveLength(54);
      for (const u of r) expect([u.outcome, u.detail]).toEqual(['error', expect.stringMatching(/timed out after 60 min/)]);
    }
  });

  it('the runner ended by a signal after a clean report: no unit passes (D01)', async () => {
    const t = await setup({ runner: (plan) => { cleanRunner(plan); return { ...done(0), code: null, signal: 'SIGKILL' }; } });
    const r = rendered(await t.run());
    expect(r).toHaveLength(54);
    for (const u of r) expect([u.outcome, u.detail]).toEqual(['error', expect.stringContaining('was ended by SIGKILL')]);
  });

  it.each([
    ['xcresulttool fails', () => done(1, '', 'test input: no bundle'), /xcresulttool/],
    ['the summary is not JSON', () => done(0, 'test input: not json'), /summary/],
    ['the summary says Failed', () => done(0, FAILED_SUMMARY), /Failed/],
    ['the summary ran no test', summaryOf((s) => { s.totalTestCount = 0; s.passedTests = 0; }), /no test/],
    ['the summary skipped its one test (review 2 F02)', summaryOf((s) => { s.passedTests = 0; s.skippedTests = 1; }), /no test passed \(1 skipped\)/],
    ['the summary has no device record (review 2 F01)', summaryOf((s) => { s.devicesAndConfigurations = []; }), /names no device/],
    ['the summary is of another device', summaryOf((s) => { (s.devicesAndConfigurations as { device: { deviceId: string } }[])[0]!.device.deviceId = '00000000-0000-4000-8000-000000000099'; }), /another device|00000000-0000-4000-8000-000000000099/],
    ['the summary lists a failure the report does not explain', summaryOf((s) => { s.testFailures = [{ failureText: 'test input: unexplained' }]; }), /unexplained/],
  ] as const)('exit 0 and a clean report, but %s: no unit passes, one ios:rendered:run error says why (D02)', async (_name, summary, why) => {
    const t = await setup({ runner: (plan) => { firstFails(plan); return done(0); }, summary });
    const all = await t.run();
    const r = rendered(all);
    expect(r).toHaveLength(54);
    expect(r.filter((u) => u.outcome !== 'error')).toEqual([]);
    expect(r.filter((u) => u.findings.length > 0)).toHaveLength(1); // the unit the report fails keeps its finding
    const run = all.filter((u) => u.unit === 'ios:rendered:run');
    expect(run).toHaveLength(1);
    expect(run[0]!.detail).toMatch(why);
  });

  it('a report.json that is a link to a clean report elsewhere in the checkout answers nothing (D03)', async () => {
    const t = await setup({ runner: (plan) => {
      const elsewhere = path.join(path.dirname(path.dirname(path.dirname(plan.reportPath))), 'elsewhere-report.json');
      writeFileSync(elsewhere, `${JSON.stringify({ version: 1, units: plan.units.map(ranClean) })}\n`);
      symlinkSync(elsewhere, plan.reportPath);
      return done(0);
    } });
    const r = rendered(await t.run());
    expect(r).toHaveLength(54);
    expect(r.every((u) => u.outcome === 'error')).toBe(true);
  });

  it('a report copied from another run (its ids carry that run\'s value) answers nothing (D03)', async () => {
    const first = await setup();
    await first.run();
    const old = first.plans[0]!;
    const t = await setup({ runner: (plan) => { writeFileSync(plan.reportPath, `${JSON.stringify({ version: 1, units: old.units.map(ranClean) })}\n`); return done(0); } });
    const r = rendered(await t.run());
    expect(r).toHaveLength(54);
    for (const u of r) expect([u.outcome, u.detail]).toEqual(['error', expect.stringMatching(/not this run's/)]);
  });

  // ---- review D10, D11, D16: paths ----
  it.each([RUNS_DIR, PUBLISHED_DIR, `${PUBLISHED_DIR}/failed-snapshots`, '.izzy-ds/cache'])('%s as a link: one ios:rendered:run error, every planned unit error, nothing deleted or spawned (D10)', async (linked) => {
    const t = await setup();
    const target = path.join(t.root, 'elsewhere');
    const tag = 'deadbeef';
    mkdirSync(path.join(target, `${tag}-4194305-0000abcd`), { recursive: true }); // looks like a dead run (test input)
    mkdirSync(path.join(target, 'failed-snapshots'), { recursive: true });
    writeFileSync(path.join(target, 'result-summary.json'), 'test input: keep');
    mkdirSync(path.dirname(path.join(t.root, linked)), { recursive: true });
    symlinkSync(target, path.join(t.root, linked));
    const r = await t.run();
    expect(renderedIds(r)).toEqual(PLANNED);
    expect(r.filter((u) => renderedIds([u]).length > 0).every((u) => u.outcome === 'error')).toBe(true);
    expect(outcome(r, 'ios:rendered:run')!.detail).toMatch(/is a link/);
    expect(kinds(t.calls)).toEqual(['checker check']);
    expect(readdirSync(target).sort()).toEqual([`${tag}-4194305-0000abcd`, 'failed-snapshots', 'result-summary.json']);
  });

  it('a failed snapshot whose image is a link to a file elsewhere in the checkout is not published; the snapshot still fails (D10, review 2 F03)', async () => {
    const t = await setup({ runner: (plan) => {
      const u = plan.units[0]!;
      const actual = path.join(path.dirname(plan.reportPath), 'failed-snapshots', snapshotRelativePath(u.component, u.state, u.configKey));
      mkdirSync(path.dirname(actual), { recursive: true });
      const secret = path.join(path.dirname(path.dirname(path.dirname(path.dirname(path.dirname(path.dirname(plan.reportPath)))))), 'secret.txt');
      writeFileSync(secret, 'test input: not an image');
      symlinkSync(secret, actual);
      writeReport(plan, plan.units.map((x) => (x === u ? { ...ranClean(x), issues: [{ rule: 'ios/snapshot-mismatch', message: `test input: differs; actual image at ${actual}`, element: 'snapshot' }] } : ranClean(x))));
      return done(0);
    } });
    const r = await t.run();
    const snap = r.find((u) => u.unit === 'ios:rendered:Button/default@izzy,light,ltr,default,en#snapshot')!;
    expect([snap.outcome, snap.findings.map((f) => f.rule)]).toEqual(['fail', ['ios/snapshot-mismatch']]);
    expect(outcome(r, 'ios:rendered:run')!.detail).toMatch(/could not be published.*is a link/);
    expect(existsSync(path.join(t.root, PUBLISHED_DIR, 'failed-snapshots'))).toBe(false);
  });

  it('two images that can\'t be published beside a proof failure: both snapshots keep their findings, one ios:rendered:run says all three (review 2 F03, F13)', async () => {
    const t = await setup({
      summary: summaryOf((s) => { s.passedTests = 0; s.skippedTests = 1; }),
      runner: (plan) => {
        // the report fails two snapshots, but the runner left neither image (test input)
        const failedTwo = new Set(plan.units.slice(0, 2));
        writeReport(plan, plan.units.map((x) => (failedTwo.has(x) ? { ...ranClean(x), issues: [{ rule: 'ios/snapshot-mismatch', message: 'test input: differs', element: 'snapshot' }] } : ranClean(x))));
        return done(0);
      },
    });
    const r = await t.run();
    const failed = r.filter((u) => u.findings.length > 0);
    expect(failed.map((u) => [u.unit.endsWith('#snapshot'), u.outcome, u.findings[0]!.rule])).toEqual([[true, 'error', 'ios/snapshot-mismatch'], [true, 'error', 'ios/snapshot-mismatch']]);
    const runUnits = r.filter((u) => u.unit === 'ios:rendered:run');
    expect(runUnits).toHaveLength(1);
    expect(runUnits[0]!.detail).toMatch(/does not prove its passes: the result bundle shows no test passed/);
    expect(runUnits[0]!.detail!.match(/could not be published/g)).toHaveLength(2);
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('a run folder that can\'t be removed is said in the one ios:rendered:run, beside a publish failure (review 2 F13)', async () => {
    let runs = '';
    const t = await setup({ runner: (plan) => {
      const u = plan.units[0]!;
      writeReport(plan, plan.units.map((x) => (x === u ? { ...ranClean(x), issues: [{ rule: 'ios/snapshot-mismatch', message: 'test input: differs', element: 'snapshot' }] } : ranClean(x))));
      runs = path.dirname(path.dirname(plan.reportPath));
      chmodSync(runs, 0o555); // test input: the runs folder refuses the removal of this run's folder
      return done(0);
    } });
    try {
      const r = await t.run();
      const runUnits = r.filter((u) => u.unit === 'ios:rendered:run');
      expect(runUnits).toHaveLength(1);
      expect(runUnits[0]!.detail).toMatch(/could not be published.*; couldn't remove this run's folder/);
    } finally {
      chmodSync(runs, 0o755);
    }
  });

  it('a failed-snapshot image past 64 MiB is not read whole nor published; the snapshot still fails (review 2 F12)', async () => {
    const t = await setup({ runner: (plan) => {
      const u = plan.units[0]!;
      const actual = path.join(path.dirname(plan.reportPath), 'failed-snapshots', snapshotRelativePath(u.component, u.state, u.configKey));
      mkdirSync(path.dirname(actual), { recursive: true });
      writeFileSync(actual, '');
      truncateSync(actual, 64 * 1024 * 1024 + 1); // test input: a sparse file one byte past the cap
      writeReport(plan, plan.units.map((x) => (x === u ? { ...ranClean(x), issues: [{ rule: 'ios/snapshot-mismatch', message: `test input: differs; actual image at ${actual}`, element: 'snapshot' }] } : ranClean(x))));
      return done(0);
    } });
    const r = await t.run();
    expect(r.filter((u) => u.outcome === 'fail').map((u) => u.findings[0]!.rule)).toEqual(['ios/snapshot-mismatch']);
    expect(outcome(r, 'ios:rendered:run')!.detail).toMatch(/could not be published.*larger than 64 MiB/);
    expect(existsSync(path.join(t.root, PUBLISHED_DIR, 'failed-snapshots'))).toBe(false);
  });

  it.each([
    ['inside .izzy-ds/', '.izzy-ds/cache/ios/run/failed-snapshots', false],
    ['the .izzy-ds folder itself', '.izzy-ds', false],
    ['a link out of the repository', 'ios/Snapshots', true],
  ] as const)('a snapshot root %s: ios:rendered:snapshots and every planned unit error, nothing run (D11)', async (_name, snapshots, link) => {
    const t = await setup({ options: { snapshots } });
    if (link) {
      mkdirSync(path.join(t.root, 'ios'), { recursive: true });
      symlinkSync(tempDirOutside(), path.join(t.root, snapshots));
    }
    const r = await t.run();
    expect(renderedIds(r)).toEqual(PLANNED);
    expect(r.filter((u) => renderedIds([u]).length > 0).every((u) => u.outcome === 'error')).toBe(true);
    expect(outcome(r, 'ios:rendered:snapshots')!.outcome).toBe('error');
    expect(kinds(t.calls)).toEqual(['checker check']);
  });

  it('a missing snapshot root inside the repository is fine (recording makes it)', async () => {
    const t = await setup({ options: { snapshots: 'ios/NotYet/Snapshots' } });
    const r = await t.run();
    expect(r.filter((u) => renderedIds([u]).length > 0).every((u) => u.outcome === 'pass')).toBe(true);
  });

  it('only the planned image’s exact path is rewritten, at path boundaries, after its copy (D16)', async () => {
    let msg = '';
    let other = '';
    const t = await setup({ runner: (plan) => {
      const u = plan.units[0]!;
      const runDir = path.dirname(plan.reportPath);
      const actual = path.join(runDir, 'failed-snapshots', snapshotRelativePath(u.component, u.state, u.configKey));
      mkdirSync(path.dirname(actual), { recursive: true });
      writeFileSync(actual, 'test input: png bytes');
      other = path.join(runDir, 'failed-snapshots', 'Other/x.png');
      msg = `test input: ${actual} differs; again ${actual}; not /copy${actual}; not ${actual}.bak; not ${other}`;
      writeReport(plan, plan.units.map((x) => (x === u ? { ...ranClean(x), issues: [{ rule: 'ios/snapshot-mismatch', message: msg, element: 'snapshot' }] } : ranClean(x))));
      return done(0);
    } });
    const r = await t.run();
    const snap = r.find((u) => u.outcome === 'fail')!;
    const actual = msg.slice('test input: '.length, msg.indexOf(' differs'));
    const pub = `${PUBLISHED_DIR}/failed-snapshots/${snapshotRelativePath('Button', 'default', configKey({ brand: 'izzy', appearance: 'light', direction: 'ltr', textSize: 'default', locale: 'en' }))}`;
    // the others are not rewritten to the copy; as the checkout's own paths they are stored from the checkout
    const own = (p: string) => p.slice(p.indexOf('.izzy-ds/'));
    expect(snap.findings[0]!.message).toBe(`test input: ${pub} differs; again ${pub}; not /copy${actual}; not ${own(actual)}.bak; not ${own(other)}`);
  });

  it('a report that does not parse: every unit error saying so', async () => {
    const t = await setup({ runner: (plan) => { writeFileSync(plan.reportPath, '{"version":1,"units":[{"id":1}]}'); return done(0); } });
    const r = await t.run();
    const u = r.find((x) => x.unit.startsWith('ios:rendered:Button'))!;
    expect([u.outcome, u.detail]).toEqual(['error', expect.stringMatching(/report .*does not match/)]);
  });

  it('a report entry nobody planned is an error unit', async () => {
    const t = await setup({ runner: (plan) => {
      writeReport(plan, [...plan.units.map(ranClean), { ...ranClean(plan.units[0]!), id: `ios:rendered:Ghost/default@izzy,light,ltr,default,en${runValue(plan)}` }]);
      return done(0);
    } });
    const r = await t.run();
    expect(outcome(r, 'ios:rendered:report')!.detail).toContain('Ghost');
  });

  it('a snapshot issue: the actual image is published and the message names the published path', async () => {
    const t = await setup({ runner: (plan) => {
      const u = plan.units[0]!;
      const rel = snapshotRelativePath(u.component, u.state, u.configKey);
      const actual = path.join(path.dirname(plan.reportPath), 'failed-snapshots', rel);
      mkdirSync(path.dirname(actual), { recursive: true });
      writeFileSync(actual, 'test input: png bytes');
      writeReport(plan, plan.units.map((x) => (x === u ? { ...ranClean(x), issues: [{ rule: 'ios/snapshot-mismatch', message: `test input: differs; actual image at ${actual}`, element: 'snapshot' }] } : ranClean(x))));
      return done(0);
    } });
    const r = await t.run();
    const failed = r.filter((u) => u.outcome === 'fail');
    expect(failed).toHaveLength(1);
    expect(failed[0]!.unit.endsWith('#snapshot')).toBe(true);
    const rel = snapshotRelativePath('Button', 'default', configKey({ brand: 'izzy', appearance: 'light', direction: 'ltr', textSize: 'default', locale: 'en' }));
    expect(failed[0]!.findings[0]!.message).toBe(`test input: differs; actual image at ${PUBLISHED_DIR}/failed-snapshots/${rel}`);
    expect(readFileSync(path.join(t.root, PUBLISHED_DIR, 'failed-snapshots', rel), 'utf8')).toBe('test input: png bytes');
    const timings = JSON.parse(readFileSync(path.join(t.root, PUBLISHED_DIR, 'timings.json'), 'utf8')) as Record<string, number>;
    expect(Object.keys(timings)).toEqual(['buildSeconds', 'testSeconds']);
  });

  // Whatever ends the run, a picture there afterwards is this run's: the CI job uploads them when the check failed.
  it.each([
    ['no gallery entries', { gallery: [] }],
    ['no runner project', { noRunner: true }],
    ['no appearance to render', { appearances: ['light-high-contrast'] }],
    ['another Xcode in CI', { xcode: '27.1', env: { CI: 'true' } }],
  ] as [string, Setup][])('an earlier run\'s failed-snapshot image is gone when the run ends early: %s', async (_name, s) => {
    const t = await setup(s);
    const old = path.join(t.root, PUBLISHED_DIR, 'failed-snapshots/Button/default.old.png');
    mkdirSync(path.dirname(old), { recursive: true });
    writeFileSync(old, 'test input');
    await t.run();
    expect(existsSync(old)).toBe(false);
  });
  it.each(['a link', 'a file'])('a published folder that is %s is refused also when the run ends early, and nothing is deleted behind it', async (what) => {
    const t = await setup({ gallery: [] });
    const kept = path.join(t.root, 'kept/failed-snapshots/old.png');
    mkdirSync(path.dirname(kept), { recursive: true });
    writeFileSync(kept, 'test input');
    mkdirSync(path.join(t.root, path.dirname(PUBLISHED_DIR)), { recursive: true });
    if (what === 'a link') symlinkSync(path.join(t.root, 'kept'), path.join(t.root, PUBLISHED_DIR));
    else writeFileSync(path.join(t.root, PUBLISHED_DIR), 'test input');
    const r = await t.run();
    expect(outcome(r, 'ios:rendered:run')).toMatchObject({ outcome: 'error', detail: expect.stringContaining(`${PUBLISHED_DIR} is ${what === 'a link' ? 'a link' : 'not a folder'}`) });
    expect(outcome(r, 'ios:rendered:gallery')!.outcome).toBe('not-run');
    expect(existsSync(kept)).toBe(true);
  });

  it('a stale published failed-snapshot image is removed before a new run publishes', async () => {
    const t = await setup();
    mkdirSync(path.join(t.root, PUBLISHED_DIR, 'failed-snapshots/Old'), { recursive: true });
    writeFileSync(path.join(t.root, PUBLISHED_DIR, 'failed-snapshots/Old/x.png'), 'old');
    await t.run();
    expect(existsSync(path.join(t.root, PUBLISHED_DIR, 'failed-snapshots/Old/x.png'))).toBe(false);
  });

  it('sweeps dead runs of this host and never touches run/, DerivedData, RunnerDerivedData or TokensDerivedData', async () => {
    const t = await setup();
    const dead = path.join(t.root, RUNS_DIR, `${'0'.repeat(8)}-1-00000000`);
    // a dead run of this host: its name needs this host's tag, which the stage derives; learn it from a first run
    await t.run();
    const live = t.plans[0]!.reportPath;
    const tag = path.basename(path.dirname(live)).split('-')[0]!;
    // a pid above any pid_max (Linux: 2^22; macOS: 99999), so no process can have it
    const deadHere = path.join(t.root, RUNS_DIR, `${tag}-4194305-0000abcd`);
    // review D14: a lookalike pid (leading zero), a live owner refused with EPERM (pid 1), a dead run with a linked
    // child, and a run-named link: only the canonical dead run and its own entries go, no link is followed
    const lookalike = path.join(t.root, RUNS_DIR, `${tag}-04194305-0000abcd`);
    const pidOne = path.join(t.root, RUNS_DIR, `${tag}-1-0000abcd`);
    const deadLinked = path.join(t.root, RUNS_DIR, `${tag}-4194306-0000abce`);
    const outside = tempDirOutside();
    writeFileSync(path.join(outside, 'keep.txt'), 'test input');
    const runLink = path.join(t.root, RUNS_DIR, `${tag}-4194307-0000abcf`);
    for (const d of [lookalike, pidOne, deadLinked]) mkdirSync(d, { recursive: true });
    symlinkSync(outside, path.join(deadLinked, 'child'));
    symlinkSync(outside, runLink);
    for (const d of [dead, deadHere, path.join(t.root, PUBLISHED_DIR), path.join(t.root, '.izzy-ds/cache/ios/DerivedData/keep'), path.join(t.root, '.izzy-ds/cache/ios/RunnerDerivedData/keep'), path.join(t.root, '.izzy-ds/cache/ios/TokensDerivedData/keep')]) {
      mkdirSync(d, { recursive: true });
    }
    await t.run();
    expect(existsSync(deadHere)).toBe(false);
    expect(existsSync(dead)).toBe(true); // another host's (or not ours): left
    for (const d of [PUBLISHED_DIR, '.izzy-ds/cache/ios/DerivedData/keep', '.izzy-ds/cache/ios/RunnerDerivedData/keep', '.izzy-ds/cache/ios/TokensDerivedData/keep']) expect(existsSync(path.join(t.root, d))).toBe(true);
    expect(existsSync(deadLinked)).toBe(false);
    expect(readFileSync(path.join(outside, 'keep.txt'), 'utf8')).toBe('test input');
    expect(readdirSync(path.join(t.root, RUNS_DIR)).sort()).toEqual([path.basename(dead), path.basename(lookalike), path.basename(pidOne), path.basename(runLink)].sort());
  });

  it.each([
    ['ran no test', () => { const x = JSON.parse(TOKENS_SUMMARY) as Record<string, unknown>; x.totalTestCount = 0; x.passedTests = 0; return done(0, JSON.stringify(x)); }, /no test passed/],
    ['skipped every test (review 2 F02)', () => { const x = JSON.parse(TOKENS_SUMMARY) as Record<string, unknown>; x.skippedTests = x.passedTests; x.passedTests = 0; return done(0, JSON.stringify(x)); }, /no test passed \(14 skipped\)/],
    ['names no device (review 2 F01)', () => { const x = JSON.parse(TOKENS_SUMMARY) as Record<string, unknown>; x.devicesAndConfigurations = []; return done(0, JSON.stringify(x)); }, /names no device/],
    ['has no readable summary', () => done(1, '', 'test input: no bundle'), /xcresulttool exited 1/],
  ] as const)('a DSTokens test that exits 0 but %s is error ios:rendered:tokens-test, never a pass (D04)', async (_name, tokensSummary, why) => {
    const r = await (await setup({ tokensSummary })).run();
    const u = outcome(r, 'ios:rendered:tokens-test')!;
    expect([u.outcome, u.detail]).toEqual(['error', expect.stringMatching(why)]);
  });

  it('a failing DSTokens test is error ios:rendered:tokens-test with the first failing assertion line, and no finding', async () => {
    const t = await setup({ tokens: () => done(65, `Testing started\n${TOKENS_LOG}\n** TEST FAILED **\n`) });
    const r = await t.run();
    const u = outcome(r, 'ios:rendered:tokens-test')!;
    expect([u.outcome, u.detail, u.findings]).toEqual(['error', TOKENS_FAILURE, []]);
    expect(r.some((x) => x.outcome === 'fail')).toBe(false);
  });

  it('in a consumer with brand fixture-b, the tokens test runs in the synced home package', async () => {
    const t = await setup({ consumer: true, brand: 'fixture-b' });
    await t.run();
    expect(t.calls.find((c) => kinds([c])[0] === 'tokens test')!.opts.cwd).toBe(path.join(await realRoot(t.root), '.izzy-ds/home/tokens-dist/ios/fixture-b/DSTokens'));
  });

  it('CI with a record request: error ios:rendered:snapshots, nothing spawned past the checker', async () => {
    const t = await setup({ env: { CI: '1', IZZY_DS_IOS_RECORD_SNAPSHOTS: 'missing' } });
    const r = await t.run();
    expect(outcome(r, 'ios:rendered:snapshots')).toEqual({ unit: 'ios:rendered:snapshots', scope: 'ios', stage: 'rendered', outcome: 'error', findings: [], detail: 'snapshot recording is local-only' });
    expect(renderedIds(r)).toEqual(PLANNED); // review D07: every planned unit is answered
    expect(r.filter((u) => u.unit !== 'ios:rendered:snapshots').every((u) => u.outcome === 'error' && /not run: snapshot recording is local-only/.test(u.detail!))).toBe(true);
    expect(kinds(t.calls)).toEqual(['checker check']);
  });

  it('a record request outside CI on the pinned Xcode records', async () => {
    const t = await setup({ env: { IZZY_DS_IOS_RECORD_SNAPSHOTS: 'all' } });
    await t.run();
    expect(t.plans[0]!.snapshot.record).toBe('all');
  });

  it('recording with a component folder that is a link (out of the repository or not): ios:rendered:snapshots, nothing recorded (review 2 F11)', async () => {
    for (const target of ['outside', 'inside'] as const) {
      const t = await setup({ env: { IZZY_DS_IOS_RECORD_SNAPSHOTS: 'missing' } });
      mkdirSync(path.join(t.root, 'ios/Snapshots/Other'), { recursive: true });
      symlinkSync(target === 'outside' ? tempDirOutside() : path.join(t.root, 'ios/Snapshots/Other'), path.join(t.root, 'ios/Snapshots/Button'));
      const r = await t.run();
      expect(outcome(r, 'ios:rendered:snapshots')!.detail).toMatch(/ios\/Snapshots\/Button is a link/);
      expect(renderedIds(r)).toEqual(PLANNED);
      expect(r.filter((u) => renderedIds([u]).length > 0).every((u) => u.outcome === 'error')).toBe(true);
      expect(kinds(t.calls)).toEqual(['checker check']);
    }
    // comparing only reads the references: the same folder does not block a run that records nothing
    const t = await setup();
    mkdirSync(path.join(t.root, 'ios/Snapshots/Other'), { recursive: true });
    symlinkSync(path.join(t.root, 'ios/Snapshots/Other'), path.join(t.root, 'ios/Snapshots/Button'));
    expect(outcome(await t.run(), 'ios:rendered:snapshots')).toBeUndefined();
  });

  it('recording with a component folder that is a file: ios:rendered:snapshots (review 2 F11)', async () => {
    const t = await setup({ env: { IZZY_DS_IOS_RECORD_SNAPSHOTS: 'all' } });
    mkdirSync(path.join(t.root, 'ios/Snapshots'), { recursive: true });
    writeFileSync(path.join(t.root, 'ios/Snapshots/ServicesScreen'), 'test input');
    expect(outcome(await t.run(), 'ios:rendered:snapshots')!.detail).toMatch(/ios\/Snapshots\/ServicesScreen is not a folder/);
  });

  it('Xcode 27.1: outside CI the plan does not compare and audits still run; in CI it is an error; recording is refused', async () => {
    const t = await setup({ xcode: '27.1', runner: (plan) => { writeReport(plan, plan.units.map((u) => ({ ...ranClean(u), snapshot: 'skipped' }))); return done(0); } });
    const r = await t.run();
    expect(t.plans[0]!.snapshot.compare).toBe(false);
    const snap = r.find((u) => u.unit.endsWith('#snapshot'))!;
    expect([snap.outcome, snap.requires]).toEqual(['not-run', 'ci-environment']);
    expect(r.find((u) => u.unit.startsWith('ios:rendered:Button') && !u.unit.includes('#'))!.outcome).toBe('pass');
    const ci = await (await setup({ xcode: '27.1', env: { CI: 'true' } })).run();
    expect(outcome(ci, 'ios:rendered:snapshots')!.detail).toBe('CI must run Xcode 27.0');
    expect(renderedIds(ci)).toEqual(PLANNED);
    const rec = await (await setup({ xcode: '27.1', env: { IZZY_DS_IOS_RECORD_SNAPSHOTS: 'missing' } })).run();
    expect(outcome(rec, 'ios:rendered:snapshots')!.detail).toBe('snapshot recording needs Xcode 27.0');
    expect(renderedIds(rec)).toEqual(PLANNED);
  });

  it('an unknown record request is an error, not a silent never', async () => {
    const r = await (await setup({ env: { IZZY_DS_IOS_RECORD_SNAPSHOTS: 'yes' } })).run();
    expect(outcome(r, 'ios:rendered:snapshots')!.outcome).toBe('error');
    expect(renderedIds(r)).toEqual(PLANNED);
  });

  // the states declared in what the walk did not give can't be known, so an answer about the gallery is an error that says so
  const incomplete = (what: string) => `the gallery may be incomplete: izzy-ds could not read ${what} as Swift source (see the source stage's units), so states declared there are not rendered`;
  // the folder and what to do are in the words themselves: a run of the rendered stage alone has no source stage to look at
  const lockedText = (dir: string) => `${dir} can't be listed (EACCES), so what it holds was not checked; make the folder readable (run chmod u+rx ${dir} from the repository root) or narrow platforms.ios.source, then check again`;
  const galleryUnit = (r: CheckUnitResult[]) => r.filter((u) => u.unit === 'ios:rendered:gallery').map((u) => [u.outcome, u.detail]);

  it('a linked source: the gallery may be incomplete, naming the link', async () => {
    const t = await setup();
    symlinkSync('Gallery.swift', path.join(t.root, 'ios/App/Linked.swift'));
    expect(galleryUnit(await t.run())).toEqual([['error', incomplete('the link ios/App/Linked.swift')]]);
  });

  it.skipIf(process.platform === 'win32')('a linked folder of Swift sources: the gallery may be incomplete, naming the link (issue #291)', async () => {
    const t = await setup();
    symlinkSync(tempDirOutside(), path.join(t.root, 'ios/App/Shared'));
    expect(galleryUnit(await t.run())).toEqual([['error', incomplete('the link ios/App/Shared')]]);
    symlinkSync('Gallery.swift', path.join(t.root, 'ios/App/Linked.swift'));
    expect(galleryUnit(await t.run())).toEqual([['error', incomplete('the link ios/App/Linked.swift, the link ios/App/Shared')]]);
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('a folder that cannot be listed and a name no path can hold: named in the same error, beside the states that ran', async () => {
    const t = await setup();
    mkdirSync(path.join(t.root, 'ios/Locked'));
    writeFileSync(path.join(t.root, 'ios/App/o\\dd.swift'), '// test input\n');
    symlinkSync('Gallery.swift', path.join(t.root, 'ios/App/Linked.swift'));
    chmodSync(path.join(t.root, 'ios/Locked'), 0o000);
    try {
      const r = await t.run();
      expect(galleryUnit(r)).toEqual([['error', [incomplete('the link ios/App/Linked.swift'),
        '"ios/App/o\\\\dd.swift" has a backslash in its name, so izzy-ds can\'t check it; rename it, then check again', lockedText('ios/Locked')].join('; ')]]);
      expect(r.some((u) => u.outcome === 'pass')).toBe(true);
    } finally {
      chmodSync(path.join(t.root, 'ios/Locked'), 0o755);
    }
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('the checker fails after the walk: its error, and the gallery error beside it', async () => {
    const t = await setup();
    const { exec } = t.deps;
    t.deps.exec = async (file, args, opts) => (file.endsWith('izzy-ds-swift-check') ? { ...done(2), stderr: 'test input: refused' } : exec(file, args, opts));
    mkdirSync(path.join(t.root, 'ios/Locked'));
    const units = async () => (await t.run()).map((u) => [u.unit, u.outcome, u.detail]);
    const failed = ['ios:rendered:checker', 'error', expect.stringContaining('test input: refused')];
    expect(await units()).toEqual([failed]);
    chmodSync(path.join(t.root, 'ios/Locked'), 0o000);
    try {
      expect(await units()).toEqual([['ios:rendered:gallery', 'error', `the gallery may be incomplete: ${lockedText('ios/Locked')}`], failed]);
    } finally {
      chmodSync(path.join(t.root, 'ios/Locked'), 0o755);
    }
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('no file left to read: the error stands, and the checker is not asked', async () => {
    const t = await setup();
    chmodSync(path.join(t.root, 'ios'), 0o000);
    try {
      const r = await t.run();
      expect(galleryUnit(r)[0]).toEqual(['error', `the gallery may be incomplete: ${lockedText('ios')}`]);
      expect(kinds(t.calls)).toEqual([]);
    } finally {
      chmodSync(path.join(t.root, 'ios'), 0o755);
    }
  });

  it('no gallery entries: one not-run ios:rendered:gallery', async () => {
    const t = await setup({ gallery: [] });
    expect(await t.run()).toEqual([{ unit: 'ios:rendered:gallery', scope: 'ios', stage: 'rendered', outcome: 'not-run', findings: [], detail: 'no state gallery; see spec §6.3' }]);
    expect(kinds(t.calls).filter((k) => !k.startsWith('checker'))).toEqual([]);
  });

  it('a gallery but no runner project, or one behind a link out of the repository: every planned unit error and one ios:rendered:run naming it (D07)', async () => {
    const missing = await setup({ noRunner: true });
    const r = await missing.run();
    expect(renderedIds(r)).toEqual(PLANNED);
    expect(r.filter((u) => renderedIds([u]).length > 0).every((u) => u.outcome === 'error')).toBe(true);
    expect(outcome(r, 'ios:rendered:run')!.detail).toMatch(/IzzyDSRunner\.xcodeproj/);
    expect(kinds(missing.calls)).toEqual(['checker check']);
    const linked = await setup({ noRunner: true });
    mkdirSync(path.join(linked.root, '.izzy-ds/ios/IzzyDSTestKit'), { recursive: true });
    symlinkSync(tempDirOutside(), path.join(linked.root, '.izzy-ds/ios/IzzyDSTestKit/Runner'));
    const r2 = await linked.run();
    expect(renderedIds(r2)).toEqual(PLANNED);
    expect(outcome(r2, 'ios:rendered:run')!.outcome).toBe('error');
  });

  // ---- review D08, D09, D15: a failure of one step never drops what is known ----
  it('a thrown simctl list answers every planned unit and the tokens test, and the stage does not throw (D08)', async () => {
    const t = await setup();
    const exec = t.deps.exec;
    t.deps.exec = async (file, args, opts) => { if (args[1] === 'list') throw new Error('test input: spawn EAGAIN'); return exec(file, args, opts); };
    const r = await t.run();
    expect(renderedIds(r)).toEqual(PLANNED);
    expect(r.filter((u) => renderedIds([u]).length > 0).every((u) => u.outcome === 'error' && /test input: spawn EAGAIN/.test(u.detail!))).toBe(true);
    expect(outcome(r, 'ios:rendered:tokens-test')!.outcome).toBe('error');
    expect(outcome(r, 'ios:rendered:run')!.detail).toMatch(/test input: spawn EAGAIN/);
  });

  it('a tool that rejects with a value that can\'t become text still answers every planned unit (review 2 F09)', async () => {
    const t = await setup();
    const exec = t.deps.exec;
    // test input: a null-prototype object, which String() can't convert
    t.deps.exec = async (file, args, opts) => { if (args[1] === 'list') throw Object.create(null) as unknown; return exec(file, args, opts); };
    const r = await t.run();
    expect(renderedIds(r)).toEqual(PLANNED);
    expect(r.filter((u) => renderedIds([u]).length > 0).every((u) => u.outcome === 'error')).toBe(true);
    expect(outcome(r, 'ios:rendered:run')!.detail).toMatch(/a value izzy-ds can't show as text/);
  });

  it('a thrown xcresulttool for the runner or the tokens test: no pass from that bundle, the rest is kept (D08)', async () => {
    const t = await setup();
    const exec = t.deps.exec;
    t.deps.exec = async (file, args, opts) => { if (args[0] === 'xcresulttool') throw new Error('test input: spawn EMFILE'); return exec(file, args, opts); };
    const r = await t.run();
    expect(renderedIds(r)).toEqual(PLANNED);
    expect(r.some((u) => u.outcome === 'pass')).toBe(false);
    expect(outcome(r, 'ios:rendered:tokens-test')!.detail).toMatch(/EMFILE/);
    expect(outcome(r, 'ios:rendered:run')!.detail).toMatch(/EMFILE/);
  });

  it.each(['result-summary.json', 'timings.json'])('a failed write of the published %s is its own error and replaces nothing (D08)', async (file) => {
    const t = await setup();
    mkdirSync(path.join(t.root, PUBLISHED_DIR, file, 'test-input-blocker'), { recursive: true }); // a folder where the file goes
    const r = await t.run();
    expect(renderedIds(r)).toEqual(PLANNED);
    expect(r.filter((u) => renderedIds([u]).length > 0).every((u) => u.outcome === 'pass')).toBe(true);
    expect(outcome(r, 'ios:rendered:tokens-test')!.outcome).toBe('pass');
    expect(r.filter((u) => u.unit === 'ios:rendered:run').map((u) => u.detail)).toEqual([expect.stringContaining(file)]);
  });

  it('a shutdown that throws is the simulator unit; the results survive, and so does an earlier error (D09)', async () => {
    const t = await setup();
    const exec = t.deps.exec;
    t.deps.exec = async (file, args, opts) => { if (args[1] === 'shutdown') throw new Error('test input: spawn ENOMEM'); return exec(file, args, opts); };
    const r = await t.run();
    expect(outcome(r, 'ios:rendered:simulator')!.detail).toMatch(/could not shut it down: .*ENOMEM/);
    expect(r.filter((u) => renderedIds([u]).length > 0).every((u) => u.outcome === 'pass')).toBe(true);
    const both = await setup();
    const e2 = both.deps.exec;
    both.deps.exec = async (file, args, opts) => {
      if (args[1] === 'shutdown') throw new Error('test input: spawn ENOMEM');
      if (args[1] === 'install') throw new Error('test input: install EIO');
      return e2(file, args, opts);
    };
    const r2 = await both.run();
    expect(renderedIds(r2)).toEqual(PLANNED);
    expect(r2.filter((u) => renderedIds([u]).length > 0).every((u) => /install EIO/.test(u.detail!))).toBe(true);
    expect(outcome(r2, 'ios:rendered:simulator')!.detail).toMatch(/ENOMEM/);
  });

  it('a gallery name that can’t be a unit or a launch argument is an error unit naming the file, and is not planned', async () => {
    const t = await setup({ gallery: [...GALLERY, { component: 'Bad|Screen', state: 'default', file: 'ios/App/Gallery.swift', line: 7 }, { component: 'OtherScreen', state: 'Has Space', file: 'ios/App/Gallery.swift', line: 8 }] });
    const r = await t.run();
    const bad = r.filter((u) => u.unit.startsWith('ios:rendered:gallery:'));
    expect(bad.map((u) => [u.unit, u.outcome])).toEqual([['ios:rendered:gallery:ios/App/Gallery.swift:7', 'error'], ['ios:rendered:gallery:ios/App/Gallery.swift:8', 'error']]);
    expect(t.plans[0]!.units.some((u) => u.component === 'OtherScreen' || u.component.includes('|'))).toBe(false);
  });

  it('two states on one snapshot file ignoring case are error units and kept out of the plan (the runner would refuse it all)', async () => {
    const t = await setup({ specs: [], gallery: [
      { component: 'TextField', state: 'default', file: 'ios/App/Gallery.swift', line: 3 },
      { component: 'Textfield', state: 'default', file: 'ios/App/Gallery.swift', line: 4 },
      { component: 'Card', state: 'default', file: 'ios/App/Gallery.swift', line: 5 },
    ] });
    const r = await t.run();
    expect(new Set(t.plans[0]!.units.map((u) => u.component))).toEqual(new Set(['Card']));
    const tf = r.filter((u) => u.unit.startsWith('ios:rendered:Text'));
    expect(tf.length).toBe(4 * 9);
    expect(tf.every((u) => u.outcome === 'error' && /same snapshot file/.test(u.detail!))).toBe(true);
  });

  it('a min-target the runner would refuse makes that spec’s units error, not the whole plan', async () => {
    const t = await setup({ specs: [{ ...BUTTON, a11y: { minTarget: { ios: '300pt' } } } as Spec] });
    const r = await t.run();
    expect(r.filter((u) => u.unit.startsWith('ios:rendered:Button')).every((u) => u.outcome === 'error' && /200/.test(u.detail!))).toBe(true);
    expect(t.plans[0]!.units.every((u) => u.component === 'ServicesScreen')).toBe(true);
  });

  it('a missing simulator is error ios:rendered:simulator plus every planned unit, and nothing is built', async () => {
    const t = await setup({ options: { simulator: { device: 'iPhone 99', runtime: 'iOS 27.0' } } });
    const r = await t.run();
    expect(outcome(r, 'ios:rendered:simulator')!.detail).toMatch(/iPhone 99/);
    expect(r.filter((u) => u.unit.startsWith('ios:rendered:Button')).every((u) => u.outcome === 'error')).toBe(true);
    expect(kinds(t.calls)).not.toContain('app build');
  });

  it('a boot simctl refuses for another reason is ios:rendered:run in its words; every planned unit and the tokens test say not run', async () => {
    const t = await setup();
    const exec = t.deps.exec;
    t.deps.exec = async (file, args, opts) => (args[1] === 'boot' ? done(149, '', 'Unable to boot device in current state: Shutting Down') : exec(file, args, opts));
    const r = await t.run();
    expect(outcome(r, 'ios:rendered:run')!.detail).toContain('Unable to boot device in current state: Shutting Down');
    expect(outcome(r, 'ios:rendered:tokens-test')!.outcome).toBe('error');
    expect(r.filter((u) => u.unit.startsWith('ios:rendered:Button')).every((u) => u.outcome === 'error')).toBe(true);
    expect(kinds(t.calls)).not.toContain('xcrun simctl shutdown');
  });

  it('no built app with the bundle id: error ios:rendered:build, the device this run booted is shut down', async () => {
    const t = await setup({ plutil: { 'Widget.app': 'agency.izzy.test.widget' } });
    const r = await t.run();
    expect(outcome(r, 'ios:rendered:build')!.detail).toContain(BUNDLE);
    expect(kinds(t.calls)).not.toContain('runner test');
    expect(kinds(t.calls).at(-1)).toBe('xcrun simctl shutdown');
  });

  it('an older matching app in DerivedData, but the scheme’s products hold none: error ios:rendered:build, nothing installed (D06)', async () => {
    // App.app (the configured bundle id) is in DerivedData from an earlier run; this build's scheme makes only the widget
    const t = await setup({ settings: (root) => [{ action: 'build', target: 'Widget', buildSettings: { TARGET_BUILD_DIR: path.join(root, PRODUCTS), FULL_PRODUCT_NAME: 'Widget.app', PRODUCT_BUNDLE_IDENTIFIER: 'agency.izzy.test.widget', WRAPPER_EXTENSION: 'app', PRODUCT_TYPE: APP_TYPE } }] });
    const r = await t.run();
    expect(existsSync(path.join(t.root, PRODUCTS, 'App.app'))).toBe(true);
    expect(outcome(r, 'ios:rendered:build')!.detail).toMatch(/builds no app with the bundle id agency\.izzy\.test/);
    expect(kinds(t.calls)).not.toContain('xcrun simctl install');
  });

  it('the product the settings name must be in this run’s DerivedData and carry the bundle id in its Info.plist (D06)', async () => {
    const elsewhere = await setup({ settings: (root) => [{ action: 'build', target: 'App', buildSettings: { TARGET_BUILD_DIR: (mkdirSync(path.join(root, 'elsewhere/App.app'), { recursive: true }), path.join(root, 'elsewhere')), FULL_PRODUCT_NAME: 'App.app', PRODUCT_BUNDLE_IDENTIFIER: BUNDLE, WRAPPER_EXTENSION: 'app', PRODUCT_TYPE: APP_TYPE } }] });
    expect(outcome(await elsewhere.run(), 'ios:rendered:build')!.detail).toMatch(/not in .*DerivedData/);
    const wrongPlist = await setup({ plutil: { 'App.app': 'agency.izzy.other' }, settings: (root) => [{ action: 'build', target: 'App', buildSettings: { TARGET_BUILD_DIR: path.join(root, PRODUCTS), FULL_PRODUCT_NAME: 'App.app', PRODUCT_BUNDLE_IDENTIFIER: BUNDLE, WRAPPER_EXTENSION: 'app', PRODUCT_TYPE: APP_TYPE } }] });
    expect(outcome(await wrongPlist.run(), 'ios:rendered:build')!.detail).toMatch(/Info\.plist/);
    expect(kinds(wrongPlist.calls)).not.toContain('xcrun simctl install');
  });

  it('a DerivedData folder linked elsewhere by the developer: the app built there is installed (review 2 F05)', async () => {
    const t = await setup();
    const cache = tempDirOutside();
    mkdirSync(path.join(t.root, '.izzy-ds/cache/ios'), { recursive: true });
    symlinkSync(cache, path.join(t.root, '.izzy-ds/cache/ios/DerivedData'));
    const r = await t.run();
    expect(r.filter((u) => u.outcome !== 'pass')).toEqual([]);
    const { realpath } = await import('node:fs/promises');
    expect(t.calls.find((c) => c.args[1] === 'install')!.args.at(-1)).toBe(path.join(await realpath(cache), 'Build/Products/Debug-iphonesimulator/App.app'));
  });

  it('a product that resolves outside the resolved DerivedData is refused, also under a linked DerivedData (review 2 F05)', async () => {
    for (const linked of [false, true]) {
      const t = await setup();
      if (linked) {
        mkdirSync(path.join(t.root, '.izzy-ds/cache/ios'), { recursive: true });
        symlinkSync(tempDirOutside(), path.join(t.root, '.izzy-ds/cache/ios/DerivedData'));
      }
      const exec = t.deps.exec;
      // the build leaves App.app in DerivedData as a link to a folder outside it (test input)
      t.deps.exec = async (file, args, opts) => {
        const res = await exec(file, args, opts);
        if (args[0] === 'build') {
          const app = path.join(t.root, PRODUCTS, 'App.app');
          const out = path.join(tempDirOutside(), 'App.app');
          mkdirSync(out);
          writeFileSync(path.join(out, 'Info.plist'), 'test input');
          const { rmSync } = await import('node:fs');
          rmSync(app, { recursive: true });
          symlinkSync(out, app);
        }
        return res;
      };
      const r = await t.run();
      expect(outcome(r, 'ios:rendered:build')!.detail).toMatch(/not in .*DerivedData/);
      expect(kinds(t.calls)).not.toContain('xcrun simctl install');
    }
  });

  it('a mixed settings answer: the app is found beside an extension and an aggregate target without product settings (review 2 F07)', async () => {
    // test input in the recorded shape: an aggregate or script target has no product settings at all
    const t = await setup({ settings: (root) => [
      { action: 'build', target: 'Lint', buildSettings: { ACTION: 'build', TARGET_NAME: 'Lint' } },
      { action: 'build', target: 'Widget', buildSettings: { TARGET_BUILD_DIR: path.join(root, PRODUCTS), FULL_PRODUCT_NAME: 'Widget.appex', PRODUCT_BUNDLE_IDENTIFIER: 'agency.izzy.test.widget', WRAPPER_EXTENSION: 'appex', PRODUCT_TYPE: 'com.apple.product-type.app-extension' } },
      { action: 'build', target: 'App', buildSettings: { TARGET_BUILD_DIR: path.join(root, PRODUCTS), FULL_PRODUCT_NAME: 'App.app', PRODUCT_BUNDLE_IDENTIFIER: BUNDLE, WRAPPER_EXTENSION: 'app', PRODUCT_TYPE: APP_TYPE } },
    ] });
    const r = await t.run();
    expect(r.filter((u) => u.outcome !== 'pass')).toEqual([]);
    expect(t.calls.find((c) => c.args[1] === 'install')!.args.at(-1)).toBe(path.join(await realRoot(t.root), PRODUCTS, 'App.app'));
  });

  it('two app products with the configured bundle id: appTarget names the one installed; without a match it is an error (review 2 F07)', async () => {
    const two = (root: string, second: string) => [
      { action: 'build', target: second, buildSettings: { TARGET_BUILD_DIR: path.join(root, PRODUCTS), FULL_PRODUCT_NAME: 'Widget.app', PRODUCT_BUNDLE_IDENTIFIER: BUNDLE, WRAPPER_EXTENSION: 'app', PRODUCT_TYPE: APP_TYPE } },
      { action: 'build', target: 'App', buildSettings: { TARGET_BUILD_DIR: path.join(root, PRODUCTS), FULL_PRODUCT_NAME: 'App.app', PRODUCT_BUNDLE_IDENTIFIER: BUNDLE, WRAPPER_EXTENSION: 'app', PRODUCT_TYPE: APP_TYPE } },
    ];
    const t = await setup({ settings: (root) => two(root, 'AppCopy') });
    const r = await t.run();
    expect(r.filter((u) => u.outcome !== 'pass')).toEqual([]);
    expect(t.calls.find((c) => c.args[1] === 'install')!.args.at(-1)).toBe(path.join(await realRoot(t.root), PRODUCTS, 'App.app'));
    const other = await setup({ options: { appTarget: 'Neither' }, settings: (root) => two(root, 'AppCopy') });
    const r2 = await other.run();
    expect(outcome(r2, 'ios:rendered:build')!.detail).toMatch(/2 apps with the bundle id agency\.izzy\.test.*appTarget/);
    expect(kinds(other.calls)).not.toContain('xcrun simctl install');
  });

  it('a shutdown that fails after this run booted the device is its own error, and the results are kept', async () => {
    const t = await setup();
    const exec = t.deps.exec;
    t.deps.exec = async (file, args, opts) => (args[1] === 'shutdown' ? done(149, '', 'test input: busy') : exec(file, args, opts));
    const r = await t.run();
    expect(outcome(r, 'ios:rendered:simulator')!.detail).toMatch(/could not shut it down: xcrun simctl shutdown exited 149/);
    expect(r.filter((u) => u.unit.startsWith('ios:rendered:Button')).every((u) => u.outcome === 'pass')).toBe(true);
  });

  it('a default-size unit that found another text size carries the command to reset the shared device, run by no one but the developer', async () => {
    const t = await setup({ runner: (plan) => {
      writeReport(plan, plan.units.map((u) => (u.expectedCanvas.includes('|size=large|')
        ? { ...ranClean(u), status: 'error', audits: [], snapshot: 'skipped', detail: `gallery config not applied: expected ${u.expectedCanvas}, got ${u.expectedCanvas.replace('size=large', 'size=accessibility5')}` }
        : ranClean(u))));
      return done(0);
    } });
    const r = await t.run();
    const u = r.find((x) => x.unit === 'ios:rendered:Button/default@izzy,light,ltr,default,en')!;
    expect(u.outcome).toBe('error');
    expect(u.detail).toContain(`; the simulator's text size is not the default; izzy-ds changes no simulator setting itself, so set it with xcrun simctl ui ${UDID} content_size large and run the check again`);
    expect(r.find((x) => x.unit === 'ios:rendered:Button/default@izzy,light,ltr,largest,en')!.outcome).toBe('pass');
    expect(t.calls.some((c) => c.args.includes('ui'))).toBe(false);
  });

  it('a capped install, plutil or shutdown is a failure of that step, even with exit 0 (review D18)', async () => {
    const capped = { ...done(0), overflowed: true };
    const t1 = await setup();
    const e1 = t1.deps.exec;
    t1.deps.exec = async (file, args, opts) => (args[1] === 'install' ? capped : e1(file, args, opts));
    const r1 = await t1.run();
    expect(outcome(r1, 'ios:rendered:install')!.outcome).toBe('error');
    expect(kinds(t1.calls)).not.toContain('runner test');
    const t2 = await setup();
    const e2 = t2.deps.exec;
    t2.deps.exec = async (file, args, opts) => (file === '/usr/bin/plutil' ? { ...(await e2(file, args, opts)), overflowed: true } : e2(file, args, opts));
    const r2 = await t2.run();
    expect(outcome(r2, 'ios:rendered:build')!.outcome).toBe('error');
    expect(kinds(t2.calls)).not.toContain('xcrun simctl install');
    const t3 = await setup();
    const e3 = t3.deps.exec;
    t3.deps.exec = async (file, args, opts) => (args[1] === 'shutdown' ? capped : e3(file, args, opts));
    const r3 = await t3.run();
    expect(outcome(r3, 'ios:rendered:simulator')!.detail).toMatch(/could not shut it down/);
  });

  it('a failed app build: every planned unit and the tokens test say not run, the build unit says why', async () => {
    const t = await setup();
    const exec = t.deps.exec;
    t.deps.exec = async (file, args, opts) => (args[0] === 'build' ? done(65, '', 'test input: ** BUILD FAILED **') : exec(file, args, opts));
    const r = await t.run();
    expect(outcome(r, 'ios:rendered:build')!.detail).toMatch(/exited 65/);
    expect(outcome(r, 'ios:rendered:tokens-test')!.outcome).toBe('error');
    expect(r.filter((u) => u.unit.startsWith('ios:rendered:Button')).every((u) => u.outcome === 'error' && /app build failed/.test(u.detail!))).toBe(true);
  });

  it('duplicated appearances in the tokens package: one result per unit id (D17)', async () => {
    const r = await (await setup({ appearances: ['light', 'light', 'dark'] })).run();
    expect(renderedIds(r)).toEqual(PLANNED);
    expect(new Set(r.map((u) => u.unit)).size).toBe(r.length);
    expect(r.filter((u) => renderedIds([u]).length > 0).every((u) => u.outcome === 'pass')).toBe(true);
  });

  it('a tokens package with only high-contrast appearances is an error, not an empty pass', async () => {
    const r = await (await setup({ appearances: ['high-contrast'] })).run();
    expect(r.map((u) => [u.unit, u.outcome])).toEqual([['ios:rendered:matrix', 'error']]);
  });

  it('a tokens error is one error unit ios:rendered:tokens', async () => {
    const t = await setup();
    (t.ctx.options as { brand?: string }).brand = 'nope';
    const r = await t.run();
    expect(r.map((u) => [u.unit, u.outcome])).toEqual([['ios:rendered:tokens', 'error']]);
  });
});

async function realRoot(root: string): Promise<string> {
  const { realpath } = await import('node:fs/promises');
  return realpath(root);
}

/** A folder outside every test repository (test input), for links that point out of it. */
function tempDirOutside(): string {
  return tempDir('izzy-ds-ios-rendered-outside-');
}
