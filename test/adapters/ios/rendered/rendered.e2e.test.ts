// The rendered stage for real, at the `pr` tier: the example's generated DSTokens package (examples/izzy), the test
// kit's sample app (native/ios/IzzyDSTestKit/Tests/SampleApp, a test input) as the app, the kit's runner, the real Swift
// checker, and the pinned simulator (iPhone 17, iOS 27.0), which must exist; nothing creates one.
// Mac only, on request: IZZY_DS_IOS_E2E=1, DEVELOPER_DIR naming Xcode 27.0, and the checker as in source.e2e.test.ts
// (native-dist/ios/izzy-ds-swift-check, else IZZY_DS_IOS_CHECKER). The units and each spawn's exit always go to a file:
// IZZY_DS_IOS_E2E_OUT when set, else one in the system temp folder named by the run's time; a failing case prints its path,
// and each assertion on a unit carries that unit's outcome, detail and rules, so a failure explains itself.
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { defaultIosDeps, type IosDeps } from '../../../../src/adapters/ios/deps.js';
import type { Exec } from '../../../../src/adapters/ios/exec.js';
import { PUBLISHED_DIR, RUNS_DIR, runIosRendered } from '../../../../src/adapters/ios/rendered/run-rendered.js';
import { findSimulator } from '../../../../src/adapters/ios/rendered/simulator.js';
import { CHECKER_BIN, toolEnv } from '../../../../src/adapters/ios/toolchain.js';
import { iosTokenOutput } from '../../../../src/adapters/ios/tokens/output.js';
import { sha256 } from '../../../../src/core/safe-fs.js';
import type { CheckUnitResult } from '../../../../src/core/types.js';
import { loadTokenSource } from '../../../../src/tokens/resolve.js';
import { canRun } from '../../../helpers/mac-only.js';
import { removeFileTemps, tempDir } from '../../../helpers/temp.js';
import { CHECKER, ctx, RULES } from '../source/support.js';
import { config } from '../tokens/sets.js';

const E2E = process.env.IZZY_DS_IOS_E2E === '1';
const checkerSource = existsSync(CHECKER_BIN) ? path.resolve(CHECKER_BIN) : process.env.IZZY_DS_IOS_CHECKER;
const ready = canRun(E2E && process.platform === 'darwin' && checkerSource !== undefined && existsSync(checkerSource), `there is no checker (${CHECKER_BIN} or IZZY_DS_IOS_CHECKER)`);
if (E2E && !ready) console.warn('rendered.e2e: skipped, no checker binary (build one and set IZZY_DS_IOS_CHECKER)');
const MINUTES = 60_000;
const KIT = 'kit/IzzyDSTestKit';
const SAMPLE = `${KIT}/Tests/SampleApp`;
const SKIP = new Set(['.build', '.swiftpm', 'xcuserdata']);
// Bytes under `dir` (files only, links not followed): how large the stage's cache folders get after one run.
// What a unit said, for an assertion's message.
const about = (u: CheckUnitResult | undefined): string => (u === undefined ? 'no such unit' : JSON.stringify({
  unit: u.unit, outcome: u.outcome, detail: u.detail, rules: u.findings.map((f) => f.rule),
}));
const sizeOf = (dir: string): number => (existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).reduce((n, e) => {
  const p = path.join(dir, e.name);
  return n + (e.isDirectory() ? sizeOf(p) : e.isFile() ? lstatSync(p).size : 0);
}, 0) : 0);

describe.runIf(ready)('runIosRendered on the pinned simulator (pr tier)', () => {
  let root: string;
  let deps: IosDeps;
  const spawns: { file: string; args: string[]; code?: number | null; signal?: string | null }[] = [];
  let units: CheckUnitResult[];
  let bootedBefore: boolean;
  let udid: string;
  const outFile = process.env.IZZY_DS_IOS_E2E_OUT || path.join(tmpdir(), `izzy-ds-ios-e2e-units-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  const told = () => console.error(`rendered.e2e: the units and each spawn's exit are in ${outFile}`);
  beforeEach(({ onTestFailed }) => onTestFailed(told));

  beforeAll(async () => {
    root = tempDir('izzy-ds-ios-rendered-e2e-');
    const set = (await loadTokenSource(path.resolve('examples/izzy'))).set;
    for (const f of await iosTokenOutput.generate(set, config({ role: 'both', prefix: 'izzy' }))) {
      mkdirSync(path.dirname(path.join(root, f.path)), { recursive: true });
      writeFileSync(path.join(root, f.path), f.contents);
    }
    cpSync('native/ios/IzzyDSTestKit', path.join(root, KIT), { recursive: true, filter: (src) => !src.split(path.sep).some((s) => SKIP.has(s) || s.startsWith('.build')) });
    const pkg = tempDir('izzy-ds-ios-rendered-pkg-');
    mkdirSync(path.join(pkg, 'native-dist/ios'), { recursive: true });
    cpSync(checkerSource!, path.join(pkg, CHECKER));
    cpSync('native/ios/rules.json', path.join(pkg, RULES));
    const digest = (rel: string) => sha256(readFileSync(path.join(pkg, rel)));
    writeFileSync(path.join(pkg, 'native-dist/manifest.json'), JSON.stringify({ version: 1, files: { [CHECKER]: digest(CHECKER), [RULES]: digest(RULES) } }));
    const base = defaultIosDeps();
    // each spawn's exit is recorded too: what a tool really ends with is what a pass is judged on (review D01)
    const exec: Exec = async (file, args, opts) => {
      const s: (typeof spawns)[number] = { file, args: [...args] };
      spawns.push(s);
      const r = await base.exec(file, args, opts);
      s.code = r.code;
      s.signal = r.signal;
      return r;
    };
    deps = { ...base, exec, pkgRoot: pkg };
    const env = toolEnv(deps.env.DEVELOPER_DIR ?? deps.defaultDeveloperDir, deps.env);
    const sim = await findSimulator('iPhone 17', 'iOS 27.0', env, base.exec);
    udid = sim.udid;
    bootedBefore = sim.state === 'Booted';
    const c = ctx(root, {
      tier: 'pr', locales: ['en'], source: [`${SAMPLE}/Sources/**/*.swift`],
      options: {
        project: `${SAMPLE}/IzzyDSSample.xcodeproj`, scheme: 'IzzyDSSample', appTarget: 'IzzyDSSample', bundleId: 'agency.izzy.izzy-ds.testkit-sample',
        testKit: KIT, snapshots: 'snapshots',
      },
    });
    let thrown: unknown;
    try {
      units = await runIosRendered(c, deps);
    } catch (err) {
      thrown = err;
      throw err;
    } finally {
      const cacheMiB = Object.fromEntries(['DerivedData', 'RunnerDerivedData', 'TokensDerivedData'].map((d) => [d, Math.round(sizeOf(path.join(root, '.izzy-ds/cache/ios', d)) / 2 ** 20)]));
      writeFileSync(outFile, `${JSON.stringify({
        cacheMiB, ...(thrown === undefined ? {} : { thrown: String(thrown) }), units, spawns: spawns.map((s) => [path.basename(s.file), ...s.args.slice(0, 3), `exit ${s.code} ${s.signal}`]),
      }, null, 2)}\n`);
      if (thrown !== undefined) told();
    }
  }, 120 * MINUTES);
  // the DerivedData folders hold gigabytes: removing them takes longer than the shared afterAll's 10 s
  afterAll(() => removeFileTemps(), 10 * MINUTES);

  const unit = (id: string) => units.find((u) => u.unit === id);
  const LIGHT = 'izzy,light,ltr,default,en';

  it('answers every planned unit: the six sample states × nine configs, two units each, plus the tokens test', () => {
    const rendered = units.filter((u) => u.unit.startsWith('ios:rendered:Sample/'));
    expect(rendered, rendered.map((u) => u.unit).join(', ')).toHaveLength(6 * 9 * 2);
    expect(unit('ios:rendered:tokens-test')?.outcome, about(unit('ios:rendered:tokens-test'))).toBe('pass');
    expect(units.filter((u) => !u.unit.startsWith('ios:rendered:Sample/') && u.unit !== 'ios:rendered:tokens-test')).toEqual([]);
  });

  it('the passing state passes its audits; the failing state fails on contrast and target size', () => {
    const passing = unit(`ios:rendered:Sample/passing@${LIGHT}`);
    const failing = unit(`ios:rendered:Sample/failing@${LIGHT}`)!;
    // both units in every message: the one failure seen in five runs (2026-12-08) left no trace of either
    const both = `passing: ${about(passing)}; failing: ${about(failing)}`;
    expect(passing?.outcome, both).toBe('pass');
    expect(failing.outcome, both).toBe('fail');
    expect(new Set(failing.findings.map((f) => f.rule)), both).toEqual(new Set(['ios/a11y-contrast', 'ios/target-size']));
    expect(failing.findings.every((f) => f.render?.config.appearance === 'light'), both).toBe(true);
  });

  // The owner's ruling on issue #152: a team-coloured, fixed-size bar item gets no contrast, text-size or 44 pt finding
  // (what was accepted as lost); the bar's item without a description is still reported; the same label outside the
  // bar is judged as usual: one contrast finding, not two.
  it('a system bar: no contrast, text-size or target-size finding inside it, every other type and the content as usual', () => {
    const u = unit(`ios:rendered:Sample/bar@${LIGHT}`)!;
    const rules = u.findings.map((f) => f.rule);
    expect(u.outcome, about(u)).toBe('fail');
    expect(rules, about(u)).not.toContain('ios/target-size');
    expect(rules, about(u)).not.toContain('ios/a11y-dynamic-type');
    const contrast = u.findings.filter((f) => f.rule === 'ios/a11y-contrast');
    expect(contrast.map((f) => f.render?.element), about(u)).toEqual(['button:test input: CONTACT US']);
    expect(rules, about(u)).toContain('ios/a11y-sufficient-element-description');
  });

  it('the state with two canvases is an error, never a pass', () => {
    const u = unit(`ios:rendered:Sample/two-canvases@${LIGHT}`)!;
    expect(u.outcome, about(u)).toBe('error');
    expect(u.detail, about(u)).toMatch(/gallery canvas not usable/);
  });

  it('with no references, each compared snapshot fails as missing, and its actual image is published where the message says', () => {
    const snap = unit(`ios:rendered:Sample/passing@${LIGHT}#snapshot`)!;
    expect(snap.outcome, about(snap)).toBe('fail');
    expect(snap.findings.map((f) => f.rule), about(snap)).toEqual(['ios/snapshot-missing']);
    const m = /(\.izzy-ds\/cache\/ios\/run\/failed-snapshots\/\S+\.png)/.exec(snap.findings[0]!.message);
    expect(m, snap.findings[0]!.message).not.toBeNull();
    expect(existsSync(path.join(root, m![1]!))).toBe(true);
  });

  it('publishes the summary and the timings, and leaves no run folder', () => {
    expect(JSON.parse(readFileSync(path.join(root, PUBLISHED_DIR, 'result-summary.json'), 'utf8'))).toHaveProperty('result');
    expect(Object.keys(JSON.parse(readFileSync(path.join(root, PUBLISHED_DIR, 'timings.json'), 'utf8')))).toEqual(['buildSeconds', 'testSeconds']);
    expect(readdirSync(path.join(root, RUNS_DIR))).toEqual([]);
  });

  it('shut down the simulator only if this run booted it', () => {
    const shut = spawns.filter((s) => s.args[0] === 'simctl' && s.args[1] === 'shutdown');
    expect(shut.map((s) => s.args[2])).toEqual(bootedBefore ? [] : [udid]);
  });

  it('removed its result bundle', () => {
    const runner = spawns.find((s) => s.args.includes('-resultBundlePath'))!;
    expect(existsSync(path.dirname(runner.args[runner.args.indexOf('-resultBundlePath') + 1]!))).toBe(false);
  });
});
