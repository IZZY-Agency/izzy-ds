// The rendered stage for real, at the `pr` tier: the example's generated DSTokens package (examples/izzy), the test
// kit's sample app (native/ios/IzzyDSTestKit/Tests/SampleApp, a test input) as the app, the kit's runner, the real Swift
// checker, and the pinned simulator (iPhone 17, iOS 27.0): nothing creates one, and a Mac without it skips the suite. It
// runs inside runCheck, with a spec for the sample states that holds two reasoned exceptions (test inputs, issue #173):
// `units` is what the stage answered, before any exception, and `report` what the check made of it.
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
import { createIosAdapter } from '../../../../src/adapters/ios/index.js';
import { PUBLISHED_DIR, RUNS_DIR } from '../../../../src/adapters/ios/rendered/run-rendered.js';
import { CHECKER_BIN, toolEnv } from '../../../../src/adapters/ios/toolchain.js';
import { iosTokenOutput } from '../../../../src/adapters/ios/tokens/output.js';
import { formatHuman } from '../../../../src/check/format.js';
import type { CheckReport } from '../../../../src/check/report.js';
import { runCheck } from '../../../../src/check/run.js';
import { sha256 } from '../../../../src/core/safe-fs.js';
import type { CheckUnitResult } from '../../../../src/core/types.js';
import { loadTokenSource } from '../../../../src/tokens/resolve.js';
import { simulatorOrSkip } from '../../../helpers/ios-simulator.js';
import { canRun } from '../../../helpers/mac-only.js';
import { removeFileTemps, tempDir } from '../../../helpers/temp.js';
import { CHECKER, RULES } from '../source/support.js';
import { config } from '../tokens/sets.js';

const E2E = process.env.IZZY_DS_IOS_E2E === '1';
const checkerSource = existsSync(CHECKER_BIN) ? path.resolve(CHECKER_BIN) : process.env.IZZY_DS_IOS_CHECKER;
const ready = canRun(E2E && process.platform === 'darwin' && checkerSource !== undefined && existsSync(checkerSource), `there is no checker (${CHECKER_BIN} or IZZY_DS_IOS_CHECKER)`);
if (E2E && !ready) console.warn('rendered.e2e: skipped, no checker binary (build one and set IZZY_DS_IOS_CHECKER)');
const base = defaultIosDeps();
// looked up before the suite's setup: without the device the suite is skipped, saying which one
const sim = ready ? await simulatorOrSkip('rendered.e2e', 'iPhone 17', 'iOS 27.0', toolEnv(base.env.DEVELOPER_DIR ?? base.defaultDeveloperDir, base.env), base.exec) : null;
const MINUTES = 60_000;
const KIT = 'kit/IzzyDSTestKit';
const SAMPLE = `${KIT}/Tests/SampleApp`;
// A spec for the sample app's states, with two exceptions of findings those states have on purpose (test inputs): the
// low-contrast texts, by their accessibility identifiers, in light at the default text size, left to right, in English;
// and the bar item without a description, there too. The first also lists the printed name of a text without an identifier,
// the twin of an excepted one: an exception can't name it (review 1 of #206).
const LIGHT = 'izzy,light,ltr,default,en';
const LOW = ['test-input.low-contrast', 'test-input.contact'];
const TWIN = 'staticText:test input: low contrast';
const NO_ID = 'an exception names an element by its accessibilityIdentifier, and this one has none; give it one that no other element of the screen has';
const REASON = 'IZZY (2026-12-24): test input, the sample app draws this on purpose';
const EVIDENCE = 'https://github.com/IZZY-Agency/izzy-ds/issues/173';
const SPEC = 'specs/components/sample.md';
const exceptionOf = (rule: string, states: string, elements: string) => `  - platform: ios
    rule: ${rule}
    states: [${states}]
    configurations: ['${LIGHT}']
    elements: ${elements}
    reason: '${REASON}'
    evidence: ['${EVIDENCE}']
`;
const SAMPLE_SPEC = `---
spec: izzy-ds/component@1
name: Sample
status: stable
platforms: [ios]
tokens: { ios: [] }
states: [passing, failing, type-sizes, direction, two-canvases, bar, twins]
a11y: { role: button, min-target: { ios: 44pt } }
i18n: { expansion: 0%, rtl: none }
implementations: { ios: ${SAMPLE}/Sources/IzzyDSSampleApp.swift }
rendered-exceptions:
${exceptionOf('ios/a11y-contrast', 'failing, bar', `['${[...LOW, TWIN].join("', '")}']`)}${exceptionOf('ios/a11y-sufficient-element-description', 'bar', 'all')}---

# Sample

## Purpose

Test input: the states of the test kit's sample app.

## Anatomy

Test input.

## Variants and states

- `+"`passing`, `failing`, `type-sizes`, `direction`, `two-canvases`, `bar`, `twins`"+`: test inputs.

## Accessibility

Test input.

## Internationalisation

Test input.

## Platform mapping

Test input.

## Do's and don'ts

Test input.
`;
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

describe.runIf(sim !== null)('the rendered stage on the pinned simulator (pr tier)', () => {
  let root: string;
  let deps: IosDeps;
  const spawns: { file: string; args: string[]; code?: number | null; signal?: string | null }[] = [];
  let units: CheckUnitResult[];
  let report: CheckReport;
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
    const put = (rel: string, text: string) => {
      mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      writeFileSync(path.join(root, rel), text);
    };
    put('.izzy-ds/config.json', JSON.stringify({
      version: 1, role: 'both', prefix: 'izzy', sourceLocale: 'en', locales: ['en'], a11yLevel: 'AA', core: { level: 'observe' }, outputs: ['ios'],
      platforms: { ios: {
        level: 'strict', source: [`${SAMPLE}/Sources/**/*.swift`],
        options: {
          project: `${SAMPLE}/IzzyDSSample.xcodeproj`, scheme: 'IzzyDSSample', appTarget: 'IzzyDSSample', bundleId: 'agency.izzy.izzy-ds.testkit-sample',
          testKit: KIT, snapshots: 'snapshots', catalogBuilds: [{ scheme: 'IzzyDSSample', destination: 'generic/platform=iOS Simulator' }],
        },
      } },
    }));
    put('tokens-dist/registry.json', readFileSync('examples/izzy/tokens-dist/registry.json', 'utf8'));
    put(SPEC, SAMPLE_SPEC);
    const real = createIosAdapter(() => deps);
    // no tool versions: the check would ask for SwiftLint, a download, which only the source stage runs
    const adapter: typeof real = { ...real, toolVersions: async () => ({}), run: async (c, stage) => {
      const said = await real.run(c, stage);
      units = said;
      return said;
    } };
    let thrown: unknown;
    try {
      report = await runCheck(
        { root, tier: 'pr', scope: { all: true }, stages: ['rendered'], platforms: ['ios'] },
        { readOnly: true, builds: true, env: deps.env, deps: { adapters: [adapter], coreChecks: [] } },
      );
      if (units === undefined) throw new Error(`the check never ran the rendered stage:\n${formatHuman(report)}`);
    } catch (err) {
      thrown = err;
      throw err;
    } finally {
      const cacheMiB = Object.fromEntries(['DerivedData', 'RunnerDerivedData', 'TokensDerivedData'].map((d) => [d, Math.round(sizeOf(path.join(root, '.izzy-ds/cache/ios', d)) / 2 ** 20)]));
      writeFileSync(outFile, `${JSON.stringify({
        cacheMiB, ...(thrown === undefined ? {} : { thrown: String(thrown) }), units, ...(report === undefined ? {} : { text: formatHuman(report).split('\n'), exceptions: report.exceptions }), spawns: spawns.map((s) => [path.basename(s.file), ...s.args.slice(0, 3), `exit ${s.code} ${s.signal}`]),
      }, null, 2)}\n`);
      if (thrown !== undefined) told();
    }
  }, 120 * MINUTES);
  // the DerivedData folders hold gigabytes: removing them takes longer than the shared afterAll's 10 s
  afterAll(() => removeFileTemps(), 10 * MINUTES);

  const unit = (id: string) => units.find((u) => u.unit === id);

  it('answers every planned unit: the seven sample states × nine configs, two units each, plus the tokens test', () => {
    const rendered = units.filter((u) => u.unit.startsWith('ios:rendered:Sample/'));
    expect(rendered, rendered.map((u) => u.unit).join(', ')).toHaveLength(7 * 9 * 2);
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
    expect(contrast.map((f) => f.render?.element), about(u)).toEqual(['test-input.contact']);
    expect(rules, about(u)).toContain('ios/a11y-sufficient-element-description');
  });

  // issue #173, end to end: the check's own verdict on the same units
  const judged = (state: string, config = LIGHT) => report.results.find((u) => u.unit === `ios:rendered:Sample/${state}@${config}`);
  const at = (f: { render?: { state: string; config: { brand: string; appearance: string; direction: string; textSize: string; locale: string } } }) =>
    `${f.render!.state}@${Object.values({ b: f.render!.config.brand, a: f.render!.config.appearance, d: f.render!.config.direction, s: f.render!.config.textSize, l: f.render!.config.locale }).join(',')}`;

  it('an excepted contrast finding is suppressed with its reason; the target size beside it still fails the unit', () => {
    const contrast = report.suppressions.filter((f) => f.rule === 'ios/a11y-contrast');
    expect(contrast.map((f) => [at(f), f.render?.element]).sort()).toEqual([[`bar@${LIGHT}`, LOW[1]], [`failing@${LIGHT}`, LOW[0]]]);
    for (const f of contrast) {
      expect(f.suppression).toEqual({ marker: `rendered-exceptions[0] in ${SPEC}`, reason: REASON, exception: { file: SPEC, index: 0, evidence: [EVIDENCE] } });
    }
    expect(judged('failing')?.outcome, about(judged('failing'))).toBe('fail');
    const left = judged('failing')!.findings;
    expect(new Set(left.map((f) => f.rule))).toEqual(new Set(['ios/target-size', 'ios/a11y-contrast']));
    // the text of the same label beside it has no identifier: its finding fails, though the exception lists the name it prints
    expect(left.filter((f) => f.rule === 'ios/a11y-contrast').map((f) => f.render)).toEqual([expect.objectContaining({ element: TWIN, exceptable: { refused: NO_ID } })]);
    expect(contrast.map((f) => f.render?.exceptable)).toEqual(expect.arrayContaining(LOW.map((name) => ({ name }))));
    // the same text in a configuration the exception does not name fails as before
    expect(report.findings.filter((f) => f.rule === 'ios/a11y-contrast' && f.render?.element === LOW[0]).map(at)).not.toEqual([]);
  });

  it('a unit whose every finding is excepted passes, and its missing snapshot still fails beside it', () => {
    expect(judged('bar')?.outcome, about(judged('bar'))).toBe('pass');
    expect(judged('bar', `${LIGHT}#snapshot`)?.findings.map((f) => f.rule)).toEqual(['ios/snapshot-missing']);
    expect(report.exceptions.map((e) => [e.rule, e.status, e.unmatchedStates])).toEqual([['ios/a11y-contrast', 'matched', []], ['ios/a11y-sufficient-element-description', 'matched', []]]);
    const text = formatHuman(report);
    expect(text).toMatch(/^SUPPRESS ios\/a11y-contrast +ios Sample\/failing @izzy,light,ltr,default,en test-input\.low-contrast .*\(exception rendered-exceptions\[0\] in specs\/components\/sample\.md; evidence https:/m);
    expect(text).toContain(`${TWIN}  Contrast failed  (no exception can name this element: ${NO_ID})`);
    expect(text).toContain(`it can't name ${TWIN}: ${NO_ID}`);
  });

  // issue #208: names two elements print alike
  it('of two buttons without a name the second keeps its number though only it is too small; an identifier another one is printed as is no name', () => {
    const u = unit(`ios:rendered:Sample/twins@${LIGHT}`)!;
    const on = (rule: string) => u.findings.filter((f) => f.rule === rule).map((f) => [f.render!.element!, f.render!.exceptable] as const).sort(([a], [b]) => a.length - b.length); // the numbered one last
    expect(u.outcome, about(u)).toBe('fail');
    expect(on('ios/target-size'), about(u)).toEqual([['button: (2)', undefined]]);
    expect(on('ios/a11y-sufficient-element-description'), about(u)).toEqual([['button:', { refused: NO_ID }], ['button: (2)', { refused: NO_ID }]]);
    expect(on('ios/a11y-contrast'), about(u)).toEqual([['button:Open', { refused: NO_ID }], ['button:Open (2)', { refused: expect.stringMatching(/^this element has the accessibilityIdentifier button:Open, and an element without one \(button, label "Open"\) is printed as button:Open too; /) as string }]]);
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
    expect(shut.map((s) => s.args[2])).toEqual(sim!.state === 'Booted' ? [] : [sim!.udid]);
  });

  it('removed its result bundle', () => {
    const runner = spawns.find((s) => s.args.includes('-resultBundlePath'))!;
    expect(existsSync(path.dirname(runner.args[runner.args.indexOf('-resultBundlePath') + 1]!))).toBe(false);
  });
});
