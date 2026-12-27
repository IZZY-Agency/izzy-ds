import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Adapter, AdapterContext } from '../../../src/core/adapter.js';
import type { Config } from '../../../src/core/config.js';
import type { Registry } from '../../../src/core/registry.js';
import type { CheckScope, Spec } from '../../../src/core/seams.js';
import type { CheckUnitResult, Tier } from '../../../src/core/types.js';
import { updateBaseline } from '../../../src/check/baseline-ops.js';
import { BaselineError, fingerprintAll, loadBaseline, saveBaseline, withAccepted, type Baseline } from '../../../src/check/baseline.js';
import { formatHuman } from '../../../src/check/format.js';
import { runCheck } from '../../../src/check/run.js';
import { renderedUnitId } from '../../../src/check/units.js';
import { androidAdapter } from '../../../src/adapters/android/index.js';
import { COPY_AGAIN, lookLine } from '../../../src/adapters/android/copy-again.js';
import { ADDITIONAL_OUTPUT } from '../../../src/adapters/android/emulator.js';
import type { ProcessResult, Runner } from '../../../src/adapters/android/exec.js';
import { androidOptionsSchema, androidOutputOptionsSchema, type AndroidOptions } from '../../../src/adapters/android/options.js';
import { RUN_ID, RUN_LIMITS, resultFile, type AtfResult, type MeasuredText, type RenderUnitResult, type RunAtf, type TextContrast } from '../../../src/adapters/android/render-results.js';
import { BUDGET_UNIT, EMULATOR_UNIT, JVM_UNIT, MATRIX_UNIT, PUBLISHED_DIR, RENDERED_CACHE, RUN_FOLDER_UNIT, newRunId, runAndroidRendered } from '../../../src/adapters/android/rendered.js';
import { buildRenderMatrix, type MatrixConfig, type RenderMatrix } from '../../../src/adapters/android/tokens/matrix.js';
import { SOURCE_ONLY_STAGES } from '../../../src/adapters/android/workflow.js';
import { kitVersion } from '../../../src/lifecycle/package.js';
import { deviceShell } from '../../helpers/device-shell.js';
import { tempDir } from '../../helpers/temp.js';
import { testRegistry } from '../../support/fixtures.js';
import { makeRepo } from '../../support/repo.js';
import { stubAdapter } from '../../support/stub-adapter.js';
import { NAMELESS_ELEMENT, asTheKit, atfTsv } from './atf-fixtures.js';
import { androidConfig, fixtureSet } from './fixtures.js';
import { limit } from '../../helpers/limits.js';

// test input: two specs
const spec = (name: string, states: string[]): Spec => ({
  kind: 'component', name, status: 'stable', platforms: ['android'], builtFrom: [], tokens: {}, states,
  implementations: {}, fixtures: [], file: `specs/${name}.md`,
});
const BUTTON = spec('Button', ['default', 'disabled']);
const CARD = spec('Card', ['default']);

const MATRIX = buildRenderMatrix(fixtureSet(), androidConfig(), androidOutputOptionsSchema.parse({})); // 42 configs, brands izzy and beta
const PSEUDO = new Set(['en-XA', 'ar-XB']);

function selected(m: RenderMatrix, tier: Tier, brands = m.brands): MatrixConfig[] {
  return m.configs.filter((c) => c.tiers.includes(tier) && (c.tiers.includes('pr') || brands.includes(c.config.brand)));
}
const cfg = (m: RenderMatrix, key: string) => m.configs.find((c) => c.key === key)!;

interface Unit { component: string; state: string; key: string; over?: Partial<RenderUnitResult> }
interface RunRecord { module?: string; projectDir?: string; buildDir?: string; atf?: RunAtf | null }
// what the kit writes for an app that brings no ATF of its own (IzzyDsModesTest holds the kit to these)
const ATF: RunAtf = { version: '4.1.1', requestedBy: ['project :app'] };
interface Scenario {
  jvm?: { units: Unit[]; gallery?: [string, string][]; planned?: Unit[]; skipPlanned?: boolean; extra?: (dir: string, run: string) => void };
  jvmExit?: number | null;
  jvmTimedOut?: boolean;
  emu?: { units: Unit[]; planned?: Unit[] };
  emuExtra?: (dir: string, run: string) => void;
  onConnected?: (runDir: string) => void; // runs during the connected invocation, also one that then fails
  // the kit's run record (module.json) each run writes; null: not written. Folders are relative to the project root.
  // `atf`: the ATF the run resolved, the table's unless said; null: a kit from before #178, whose record has no such key.
  record?: RunRecord | null;
  emuRecord?: RunRecord | null;
  emuExit?: number;
  emuTimedOut?: boolean;
  emuEnds?: { code: number | null; timedOut: boolean }; // how the connected run ends after it wrote everything
  devices?: string;
  devicesStderr?: string;
  // Gradle's copy of the emulator's files is not whole: what it loses, once the device holds them all (issue #258)
  lose?: (dir: string) => void;
  pull?: ProcessResult; // how every pull of izzy-ds ends, having copied nothing; absent: it copies what the device holds
}

const writeJson = (file: string, value: unknown) => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(value));
};

// a real 2×2 PNG (test/fixtures/android/rendered/example/capture.png), the kind of file a capture is
const PNG = readFileSync(path.join(import.meta.dirname, '../../fixtures/android/rendered/example/capture.png'));
// where the tests keep goldens, relative to the module folder `app` (test input; Roborazzi reports module-relative paths)
const goldenOf = (u: Unit) => `src/test/screenshots/${u.component}.${u.state}.${u.key}.png`;

// test input: a measurement of one text with enough contrast
const MEASURED: TextContrast = {
  texts: [{ text: 'Save', element: 'Button at 10,20 (80x40 px)', window: 1, inactive: false, sizeSp: 16, bold: false, weightKnown: true, foreground: '#000000', background: '#ffffff', ratio: 21 }],
  notVerified: [], strayPixels: 0, elements: [{ text: 'Save', count: 1, measured: 1 }], behindDim: 0, problem: null,
};

function writeRun(root: string, dir: string, run: string, engine: 'jvm' | 'emulator', units: Unit[], planned: Unit[] | undefined, gallery?: [string, string][], moduleDir = 'app') {
  const p = planned ?? units;
  writeJson(path.join(dir, 'planned-0001.json'), { version: 1, run, engine, planned: p.map((u) => ({ component: u.component, state: u.state, matrixKey: u.key })) });
  if (gallery !== undefined) writeJson(path.join(dir, 'gallery-0001.json'), { version: 1, run, entries: gallery.map(([component, state]) => ({ component, state })) });
  for (const u of units) {
    const shot = `shots/${u.component}/${u.state}/${u.key}.png`;
    mkdirSync(path.dirname(path.join(dir, shot)), { recursive: true });
    writeFileSync(path.join(dir, shot), PNG);
    if (engine === 'jvm') {
      mkdirSync(path.dirname(path.join(root, moduleDir, goldenOf(u))), { recursive: true });
      writeFileSync(path.join(root, moduleDir, goldenOf(u)), PNG);
    }
    const result: RenderUnitResult = {
      version: 1, run, engine, component: u.component, state: u.state, matrixKey: u.key,
      screenshot: { path: shot, roborazzi: engine === 'jvm' ? robo('unchanged', null, { golden: goldenOf(u), actual: goldenOf(u).replace(/\.png$/, '_actual.png'), compare: goldenOf(u).replace(/\.png$/, '_compare.png') }) : null },
      a11y: [], a11yCompleted: true, a11yChecksRun: 12, textContrast: engine === 'jvm' ? MEASURED : null, pseudoApplied: PSEUDO.has(u.key.split('.')[4]!) ? true : null, error: null,
      ...u.over,
    };
    writeJson(path.join(dir, resultFile(u.component, u.state, u.key)), { ...result, a11y: result.a11y === null ? null : asTheKit(result.a11y) });
  }
}

// test input: Roborazzi's verdict as the kit copies it from a CaptureResult
const robo = (type: 'added' | 'changed' | 'unchanged' | 'recorded', diffPercentage: number | null = null, files: { golden: string; actual: string; compare: string } | null = null) =>
  ({ type, diffPercentage, golden: files?.golden ?? null, actual: files?.actual ?? null, compare: files?.compare ?? null });
const GOLDEN = { golden: 'build/outputs/roborazzi/Button.disabled.png', actual: 'build/outputs/roborazzi/Button.disabled_actual.png', compare: 'build/outputs/roborazzi/Button.disabled_compare.png' };

const arg = (args: string[], name: string) => args.find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1);
const ok = (stdout = ''): ProcessResult => ({ code: 0, stdout, stderr: '', timedOut: false, cut: [] });

function fakeRunner(root: string, s: Scenario) {
  const calls: { cmd: string; args: string[]; cwd: string; env?: NodeJS.ProcessEnv }[] = [];
  let onDevice: string | null = null; // the run's folder as the device holds it
  const run: Runner = async (cmd, args, opts) => {
    calls.push({ cmd, args, cwd: opts.cwd, env: opts.env });
    if (args[2] === 'wait-for-device') return ok();
    if (args[2] === 'pull') {
      if (s.pull !== undefined) return s.pull;
      if (onDevice === null) return { ...ok(), code: 1, stderr: `adb: error: failed to stat remote object '${args[3]}': No such file or directory` };
      cpSync(onDevice, path.join(args[4]!, path.posix.basename(args[3]!)), { recursive: true });
      return ok();
    }
    if (args[2] === 'shell' && args[3] === lookLine('r1')) {
      const sdcard = tempDir('izzy-android-sdcard-');
      mkdirSync(path.join(sdcard, 'googletest/test_outputfiles/izzy-ds'), { recursive: true });
      if (onDevice !== null) symlinkSync(onDevice, path.join(sdcard, 'googletest/test_outputfiles/izzy-ds/r1'));
      return deviceShell(args[3], sdcard);
    }
    if (args[0] === 'devices') return { ...ok(s.devices ?? 'List of devices attached\nemulator-5554\tdevice\n\n'), stderr: s.devicesStderr ?? '' }; // adb's short listing format
    if (args.includes('getprop')) return ok('35\n');
    const runId = arg(args, '-Pizzyds.run') ?? arg(args, '-Pandroid.testInstrumentationRunnerArguments.izzyds.run')!;
    if (args.some((a) => a.includes(':compareRoborazzi'))) {
      if (s.jvmExit !== undefined || s.jvmTimedOut) return { code: s.jvmExit ?? null, stdout: Array.from({ length: 60 }, (_, i) => `line ${i}`).join('\n'), stderr: 'FAILURE: Build failed', timedOut: s.jvmTimedOut ?? false, cut: [] };
      const dir = path.join(arg(args, '-Pizzyds.out')!, runId);
      const rec = (r: Scenario['record']) => r === null ? undefined : writeJson(path.join(dir, 'module.json'), {
        version: 1, run: runId, module: r?.module ?? ':app', projectDir: path.join(root, r?.projectDir ?? 'app'), buildDir: path.join(root, r?.buildDir ?? 'app/build'),
        ...(r?.atf === null ? {} : { atf: r?.atf ?? ATF }),
      });
      rec(s.record);
      mkdirSync(path.join(root, s.record?.buildDir ?? 'app/build'), { recursive: true }); // a build has made its folder
      if (s.jvm !== undefined && !s.jvm.skipPlanned) writeRun(root, dir, runId, 'jvm', s.jvm.units, s.jvm.planned, s.jvm.gallery, s.record?.projectDir);
      s.jvm?.extra?.(dir, runId);
      return ok('BUILD SUCCESSFUL');
    }
    if (args.some((a) => a.includes(':connected'))) {
      s.onConnected?.(path.join(arg(args, '-Pizzyds.out')!, runId));
      if (s.emuExit !== undefined || s.emuTimedOut) return { code: s.emuExit ?? null, stdout: 'tests failed', stderr: '', timedOut: s.emuTimedOut ?? false, cut: [] };
      const record = s.emuRecord === undefined ? s.record : s.emuRecord;
      const out = path.join(arg(args, '-Pizzyds.out')!, runId);
      if (record !== null) {
        writeJson(path.join(out, 'module.json'), {
          version: 1, run: runId, module: record?.module ?? ':app', projectDir: path.join(root, record?.projectDir ?? 'app'), buildDir: path.join(root, record?.buildDir ?? 'app/build'),
          ...(record?.atf === null ? {} : { atf: record?.atf ?? ATF }),
        });
      }
      const emuDir = path.join(root, record?.buildDir ?? 'app/build', ADDITIONAL_OUTPUT, 'debugAndroidTest/connected/emulator-5554/izzy-ds', runId);
      if (s.emu !== undefined) writeRun(root, emuDir, runId, 'emulator', s.emu.units, s.emu.planned);
      s.emuExtra?.(emuDir, runId);
      if (existsSync(emuDir)) {
        onDevice = emuDir; // the same files, unless Gradle's copy loses some
        if (s.lose !== undefined) {
          onDevice = path.join(tempDir('izzy-android-device-'), runId);
          cpSync(emuDir, onDevice, { recursive: true });
          s.lose(emuDir);
        }
      }
      // Gradle's words when the test class's teardown failed after the last unit (seen on an emulator, review 3, finding 3)
      if (s.emuEnds !== undefined) return { ...s.emuEnds, cut: [], stdout: '', stderr: "Execution failed for task ':app:connectedDebugAndroidTest'.\n> There were failing tests." };
      return ok('BUILD SUCCESSFUL');
    }
    throw new Error(`unexpected call ${cmd} ${args.join(' ')}`);
  };
  return { run, calls };
}

// test inputs: the installed kit's two test sources the stage needs (Tasks 22 and 24); `kitTests: false` leaves them out
const KIT_TEST_SOURCES = [
  '.izzy-ds/android/sources/test/kotlin/agency/izzy/ds/kit/IzzyDsPreviewTester.kt',
  '.izzy-ds/android/sources/androidTest/kotlin/agency/izzy/ds/kit/IzzyDsGalleryA11yTest.kt',
];

function project(opts: { matrix?: RenderMatrix | null; gallery?: boolean; consumer?: boolean; kitTests?: boolean | 'tester' } = {}): string {
  const root = tempDir('izzy-android-rendered-');
  const matrix = opts.matrix === undefined ? MATRIX : opts.matrix;
  const dist = opts.consumer ? '.izzy-ds/home/tokens-dist/android' : 'tokens-dist/android';
  if (matrix !== null) writeJson(path.join(root, dist, 'izzy-ds-render-matrix.json'), matrix);
  writeFileSync(path.join(root, 'gradlew'), '#!/bin/sh\n# test input: never run, the Runner is fake\n', { mode: 0o755 });
  if (opts.gallery !== false) {
    mkdirSync(path.join(root, '.izzy-ds/android'), { recursive: true });
    writeFileSync(path.join(root, '.izzy-ds/android/settings.gradle.kts'), '// test input\n');
    mkdirSync(path.join(root, 'app'), { recursive: true });
    writeFileSync(path.join(root, 'app/build.gradle.kts'), 'plugins {\n  id("com.android.application")\n  id("agency.izzy.ds.android")\n}\n'); // test input
    const written = opts.kitTests === false ? [] : opts.kitTests === 'tester' ? KIT_TEST_SOURCES.slice(0, 1) : KIT_TEST_SOURCES;
    for (const rel of written) {
      mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      writeFileSync(path.join(root, rel), '// test input\n');
    }
  }
  return root;
}

function ctx(root: string, over: { tier?: Tier; scope?: CheckScope; specs?: Spec[]; options?: Record<string, unknown>; config?: Config } = {}): AdapterContext<AndroidOptions> {
  return {
    root,
    config: over.config ?? androidConfig(),
    options: androidOptionsSchema.parse(over.options ?? {}),
    registry: {} as Registry, // not read by the rendered stage
    specs: over.specs ?? [BUTTON],
    tier: over.tier ?? 'pr',
    scope: over.scope ?? { all: true },
  };
}

const CI = { CI: 'true' };
const LOCAL = {};
const byId = (units: CheckUnitResult[]) => new Map(units.map((u) => [u.unit, u]));
const id = (c: string, s: string, key: string, check: 'screenshot' | 'a11y' | 'contrast') => renderedUnitId('android', c, s, cfg(MATRIX, key).config, check);
const PR_KEY = 'izzy.dark.rtl.largest.ar-XB';

/** Every unit Button's states need over the selected configs (all jvm-engine with the default PSEUDO_LOCALE_ENGINE). */
function fullUnits(tier: Tier, components: Spec[] = [BUTTON], brands?: string[]): Unit[] {
  return components.flatMap((c) => c.states.flatMap((state) => selected(MATRIX, tier, brands).map((m) => ({ component: c.name, state, key: m.key }))));
}
const galleryOf = (components: Spec[] = [BUTTON]): [string, string][] => components.flatMap((c) => c.states.map((s): [string, string] => [c.name, s]));

describe('runAndroidRendered: the kit test sources it renders with (Tasks 22 and 24)', () => {
  const never = async () => false; // the running izzy-ds ships neither source
  const always = async () => true;

  it('no tester source in the installed kit and none in this izzy-ds: one blocking not-run, before Gradle, naming the source stage', async () => {
    const root = project({ kitTests: false });
    const f = fakeRunner(root, {});
    const out = await runAndroidRendered(ctx(root), { run: f.run, env: LOCAL, kitShips: never });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ unit: JVM_UNIT, outcome: 'not-run', scope: 'android', stage: 'rendered' });
    expect(out[0]!.requires).toBeUndefined(); // blocking: never the CI-environment kind
    // the rest is every stage but rendered, the same list the workflow's source-only step runs (one source, no drift)
    expect(SOURCE_ONLY_STAGES).toEqual(['freshness', 'spec', 'source']);
    expect(out[0]!.detail).toBe(
      `rendered checks for Compose are not in this version of izzy-ds (its kit has no IzzyDsPreviewTester.kt); npx izzy-ds@${kitVersion()} check --platform android --stage freshness spec source checks the rest`,
    );
    expect(f.calls).toEqual([]); // Gradle never started
  });

  it('the same answer in CI and at the nightly tier', async () => {
    for (const [env, tier] of [[CI, 'pr'], [LOCAL, 'nightly'], [CI, 'nightly']] as const) {
      const root = project({ kitTests: false });
      const f = fakeRunner(root, {});
      const out = await runAndroidRendered(ctx(root, { tier }), { run: f.run, env, kitShips: never });
      expect(out.map((u) => [u.unit, u.outcome, u.requires])).toEqual([[JVM_UNIT, 'not-run', undefined]]);
      expect(f.calls).toEqual([]);
    }
  });

  it('this izzy-ds ships the tester and the project copy is older: the update command is named', async () => {
    const root = project({ kitTests: false });
    const f = fakeRunner(root, {});
    const out = await runAndroidRendered(ctx(root), { run: f.run, env: LOCAL, kitShips: always });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ unit: JVM_UNIT, outcome: 'not-run' });
    expect(out[0]!.requires).toBeUndefined();
    expect(out[0]!.detail).toMatch(/ update\b/);
    expect(out[0]!.detail).toContain('IzzyDsPreviewTester.kt');
    expect(out[0]!.detail).not.toContain('not in this version');
    expect(f.calls).toEqual([]);
  });

  it("the emulator's test class missing: in CI one not-run, before Gradle; locally the JVM run still goes", async () => {
    const root = project({ kitTests: 'tester' });
    const f = fakeRunner(root, {});
    const out = await runAndroidRendered(ctx(root), { run: f.run, env: CI, kitShips: never });
    expect(out.map((u) => [u.unit, u.outcome, u.requires])).toEqual([[JVM_UNIT, 'not-run', undefined]]);
    expect(out[0]!.detail).toBe(
      `in CI, the rendered checks of Compose need the kit's emulator test, which is not in this version of izzy-ds (its kit has no IzzyDsGalleryA11yTest.kt); on a developer's machine the kit's JVM preview tester gives the screenshots and the accessibility results; in CI npx izzy-ds@${kitVersion()} check --platform android --stage freshness spec source checks the rest`,
    );
    expect(f.calls).toEqual([]);
    const local = project({ kitTests: 'tester' });
    const g = fakeRunner(local, { jvm: { units: fullUnits('pr'), gallery: galleryOf() } });
    await runAndroidRendered(ctx(local), { run: g.run, env: LOCAL, runId: 'r1', kitShips: never });
    expect(g.calls.some((c) => c.args.some((a) => a.includes(':compareRoborazzi')))).toBe(true);
  });

  it("izzy-ds's own file list can't be read: the not-run says so, never a crash", async () => {
    const root = project({ kitTests: false });
    const f = fakeRunner(root, {});
    const out = await runAndroidRendered(ctx(root), { run: f.run, env: LOCAL, kitShips: async () => { throw new Error('manifest unreadable'); } });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ unit: JVM_UNIT, outcome: 'not-run' });
    expect(out[0]!.detail).toContain('manifest unreadable');
    expect(f.calls).toEqual([]);
  });

  it('both sources present: nothing changes, the run goes on', async () => {
    const root = project();
    const f = fakeRunner(root, { jvm: { units: fullUnits('pr'), gallery: galleryOf() } });
    await runAndroidRendered(ctx(root), { run: f.run, env: LOCAL, runId: 'r1', kitShips: never });
    expect(f.calls.length).toBeGreaterThan(0);
  });
});

describe('runAndroidRendered', () => {
  // the kit writes the one record the invocation names, whatever else the invocation runs (#178); its own tests show that
  it("a project with flavours: each engine is asked for the variant's own task and names that variant's record", async () => {
    const root = project();
    const f = fakeRunner(root, { jvm: { units: fullUnits('pr'), gallery: galleryOf() }, emu: { units: fullUnits('pr') } });
    await runAndroidRendered(ctx(root, { options: { variant: 'paidDebug' } }), { run: f.run, env: CI, runId: 'r1' });
    expect(f.calls.flatMap((c) => c.args.filter((a) => a.startsWith(':')))).toEqual([':app:compareRoborazziPaidDebug', ':app:connectedPaidDebugAndroidTest']);
    expect(f.calls.flatMap((c) => c.args.filter((a) => a.startsWith('-Pizzyds.record=')))).toEqual(
      ['-Pizzyds.record=:app:izzyDsRunRecordPaidDebugUnitTest', '-Pizzyds.record=:app:izzyDsRunRecordPaidDebugAndroidTest'],
    );
  });

  it('edit tier returns [] and runs nothing', async () => {
    const root = project();
    const f = fakeRunner(root, {});
    expect(await runAndroidRendered(ctx(root, { tier: 'edit' }), { run: f.run, env: CI })).toEqual([]);
    expect(f.calls).toEqual([]);
  });

  it('in CI, a screenshot and an a11y unit exist per config, all requiring the CI environment', async () => {
    const root = project();
    const units = fullUnits('pr');
    const f = fakeRunner(root, { jvm: { units, gallery: galleryOf() }, emu: { units } });
    const out = byId(await runAndroidRendered(ctx(root), { run: f.run, env: CI, runId: 'r1' }));
    const shot = renderedUnitId('android', 'Button', 'disabled', { brand: 'izzy', appearance: 'dark', direction: 'rtl', textSize: 'largest', locale: 'ar-XB' }, 'screenshot');
    expect(out.get(shot)).toMatchObject({ outcome: 'pass', requires: 'ci-environment', scope: 'android', stage: 'rendered' });
    expect(out.get(shot.replace(/#screenshot$/, '#a11y'))).toMatchObject({ outcome: 'pass', requires: 'ci-environment' });
    expect(out.size).toBe(units.length * 3);
    expect([...out.values()].every((u) => u.outcome === 'pass')).toBe(true);
  });

  describe('the contrast unit (issue #167)', () => {
    const weak: TextContrast = { ...MEASURED, texts: [{ ...MEASURED.texts[0]!, foreground: '#777777', ratio: 4.478 }] };
    const run = async (over: Partial<RenderUnitResult>, env: NodeJS.ProcessEnv, more: Partial<Scenario> = {}, opts: Parameters<typeof ctx>[1] = {}) => {
      const root = project();
      const units = fullUnits('pr').map((u) => (u.key === PR_KEY && u.state === 'disabled' ? { ...u, over } : u));
      const f = fakeRunner(root, { jvm: { units, gallery: galleryOf() }, emu: { units: fullUnits('pr') }, ...more });
      const out = byId(await runAndroidRendered(ctx(root, opts), { run: f.run, env, runId: 'r1' }));
      return { out, unit: out.get(id('Button', 'disabled', PR_KEY, 'contrast'))! };
    };

    it.each([['in CI', CI], ['on a developer\'s machine', LOCAL]])('weak text is a finding %s, and fine text passes', async (_where, env) => {
      const { out, unit } = await run({ textContrast: weak }, env);
      expect(unit).toMatchObject({ outcome: 'fail', findings: [{ rule: 'android/text-contrast', render: { component: 'Button', state: 'disabled', check: 'contrast' } }] });
      expect(unit).not.toHaveProperty('requires'); // it runs faithfully anywhere
      expect([...out.values()].filter((u) => u.unit.endsWith('#contrast') && u.outcome === 'pass')).toHaveLength(fullUnits('pr').length - 1);
    });

    it("the project's a11yLevel decides the thresholds", async () => {
      const level = (a11yLevel: 'AA' | 'AAA') => run({ textContrast: { ...weak, texts: [{ ...weak.texts[0]!, ratio: 5 }] } }, CI, {}, { config: { ...androidConfig(), a11yLevel } });
      expect((await level('AA')).unit.outcome).toBe('pass');
      expect((await level('AAA')).unit.findings[0]!.message).toContain('needs 7:1 (WCAG 2.2 AAA)');
    });

    it.each([['in CI', CI], ['on a developer\'s machine', LOCAL]])('%s nothing unmeasured passes: an older kit, null, stray pixels, a render error, a missing result', async (_where, env) => {
      const older = (await run({ textContrast: undefined }, env)).unit; // JSON.stringify leaves the key out, as an older kit does
      expect(older).toMatchObject({ outcome: 'not-run', detail: expect.stringContaining(`run npx izzy-ds@${kitVersion()} update`) });
      expect(older).not.toHaveProperty('requires');
      expect((await run({ textContrast: null }, env)).unit.outcome).toBe('error');
      expect((await run({ textContrast: { ...MEASURED, strayPixels: 1 } }, env)).unit.outcome).toBe('error');
      expect((await run({ textContrast: { ...MEASURED, problem: 'there is no capture to compare the measurement with' } }, env)).unit.outcome).toBe('error');
      expect((await run({ error: 'test input: it threw' }, env)).unit).toMatchObject({ outcome: 'error', detail: expect.stringContaining('test input: it threw') });
      const all = fullUnits('pr');
      const lost = await run({}, env, { jvm: { units: all.filter((u) => u.key !== PR_KEY), planned: all, gallery: galleryOf() } });
      expect(lost.unit).toMatchObject({ outcome: 'error', detail: expect.stringContaining('wrote no result for it') });
      expect((await run({}, env, { jvmExit: 1 })).unit).toMatchObject({ outcome: 'error', detail: expect.stringContaining('the JVM render run failed') });
    });

    it('a state without a preview is the same gap as its screenshot', async () => {
      const units = fullUnits('pr').filter((u) => u.state !== 'disabled');
      const { out, unit } = await run({}, CI, { jvm: { units, gallery: galleryOf() }, emu: { units: fullUnits('pr') } });
      expect(unit).toMatchObject({ outcome: 'not-run', detail: out.get(id('Button', 'disabled', PR_KEY, 'screenshot'))!.detail });
    });

    it('a configuration drawn only on the emulator is not verified, and says why', async () => {
      const root = project({ matrix: { ...MATRIX, configs: MATRIX.configs.map((c) => (c.key === PR_KEY ? { ...c, screenshotEngine: 'emulator' as const } : c)) } });
      for (const env of [CI, LOCAL]) {
        const f = fakeRunner(root, { jvm: { units: fullUnits('pr').filter((u) => u.key !== PR_KEY), gallery: galleryOf() }, emu: { units: fullUnits('pr') } });
        const u = byId(await runAndroidRendered(ctx(root), { run: f.run, env, runId: 'r1' })).get(id('Button', 'disabled', PR_KEY, 'contrast'));
        expect(u).toMatchObject({ outcome: 'not-run', findings: [], detail: expect.stringContaining('is drawn only on the emulator') });
        expect(u).not.toHaveProperty('requires');
      }
    });
  });

  it('a physical device at API 35: the emulator units are not-run with why, and the JVM units still answer (R10)', async () => {
    const root = project();
    const units = fullUnits('pr');
    const devices = readFileSync(path.join(import.meta.dirname, '../../fixtures/android/rendered/adb/devices-physical.stdout'), 'utf8');
    const f = fakeRunner(root, { jvm: { units, gallery: galleryOf() }, devices });
    const out = byId(await runAndroidRendered(ctx(root), { run: f.run, env: CI, runId: 'r1' }));
    const a11y = id('Button', 'disabled', PR_KEY, 'a11y');
    expect(out.get(a11y)).toMatchObject({ outcome: 'not-run', requires: 'ci-environment', detail: expect.stringMatching(/R58M123ABC is not an emulator/) });
    expect(out.get(id('Button', 'disabled', PR_KEY, 'screenshot'))).toMatchObject({ outcome: 'pass' });
    expect(out.has(EMULATOR_UNIT)).toBe(false);
    expect(f.calls.some((c) => c.args.some((a) => a.includes(':connected')))).toBe(false);
  });

  const physical = readFileSync(path.join(import.meta.dirname, '../../fixtures/android/rendered/adb/devices-physical.stdout'), 'utf8');
  const a11yError = (u: Unit) => ({ ...u, over: { a11yCompleted: false } });
  it.each<[string, Partial<Scenario>, string]>([
    ['pass', {}, 'pass'],
    ['are errors of the screen', { emu: { units: fullUnits('pr').map(a11yError) } }, 'error'],
    ['fail with findings', { emu: { units: fullUnits('pr').map((u) => ({ ...u, over: { a11y: [{ check: 'TouchTargetSizeCheck', type: 'ERROR' as const, id: 3, element: 'x', elementOrAncestorNotEnabled: false, elementAgainstScrollableEdge: false, elementFullSize: null, ...NAMELESS_ELEMENT, message: 'm' }] } })) } }, 'fail'],
    ['lose their run', { emuExit: 1 }, 'error'],
    ['have no device', { devices: 'List of devices attached\n\n' }, 'error'],
    ['have a physical device', { devices: physical }, 'not-run'],
  ])('when adb devices started the adb server it is said once, when the emulator units %s (R16, Q14)', async (_name, scenario, outcome) => {
    const root = project();
    const units = fullUnits('pr');
    const devicesStderr = readFileSync(path.join(import.meta.dirname, '../../fixtures/android/rendered/adb/devices-server-started.stderr'), 'utf8');
    const f = fakeRunner(root, { jvm: { units, gallery: galleryOf() }, emu: { units }, devicesStderr, ...scenario });
    const out = await runAndroidRendered(ctx(root), { run: f.run, env: CI, runId: 'r1' });
    const said = out.filter((u) => /started the adb server.*left running/s.test(u.detail ?? ''));
    expect(said).toHaveLength(1);
    expect(said[0]!.outcome).toBe(outcome);
    expect(said[0]!.unit).toMatch(/#a11y$|^android:rendered:emulator$/);
    expect(f.calls.filter((c) => c.cmd.endsWith('adb')).map((c) => c.args.includes('kill-server'))).not.toContain(true);
  });

  it('it is said once too when the JVM run failed and no emulator unit was answered (Q14)', async () => {
    const root = project();
    const devicesStderr = readFileSync(path.join(import.meta.dirname, '../../fixtures/android/rendered/adb/devices-server-started.stderr'), 'utf8');
    const f = fakeRunner(root, { jvmExit: 1, devicesStderr });
    const out = await runAndroidRendered(ctx(root), { run: f.run, env: CI, runId: 'r1' });
    expect(out.filter((u) => /started the adb server/.test(u.detail ?? ''))).toHaveLength(1);
  });

  it('a wrapper that is not a regular executable file stops the run before the run folder and adb (R19)', async () => {
    const root = project();
    chmodSync(path.join(root, 'gradlew'), 0o644);
    const f = fakeRunner(root, { jvm: { units: fullUnits('pr'), gallery: galleryOf() } });
    const out = await runAndroidRendered(ctx(root), { run: f.run, env: CI, runId: 'r1' });
    expect(f.calls).toEqual([]);
    expect(existsSync(path.join(root, RENDERED_CACHE, 'r1'))).toBe(false);
    expect(out.every((u) => u.outcome === 'error' && /gradlew is not executable.*chmod \+x/s.test(u.detail ?? ''))).toBe(true);
  });

  it('past the run budget, one error unit names the cap and no unit it cut short passes (R17)', async () => {
    const root = project();
    const units = fullUnits('pr');
    const f = fakeRunner(root, { jvm: { units, gallery: galleryOf() }, emu: { units } });
    const limits = { ...RUN_LIMITS, entries: units.length }; // test input: a cap the JVM folder alone exceeds
    const out = byId(await runAndroidRendered(ctx(root), { run: f.run, env: CI, runId: 'r1', limits }));
    expect(out.get(BUDGET_UNIT)).toMatchObject({ outcome: 'error', detail: expect.stringMatching(new RegExp(`more than ${units.length} files and folders`)) });
    expect([...out.values()].some((u) => u.outcome === 'error' && u.unit !== BUDGET_UNIT)).toBe(true);
    expect([...out.values()].filter((u) => u.outcome === 'pass').length).toBeLessThan(units.length * 3);
  });

  describe('a scan the budget cut short passes nothing; a complete one keeps its answers (Q06)', () => {
    // the bytes of every JSON file a scan of `dir` reads (module.json is not charged to the budget)
    const jsonBytes = (dir: string) =>
      readdirSync(dir, { recursive: true, encoding: 'utf8' })
        .filter((f) => f.endsWith('.json') && f !== 'module.json')
        .reduce((n, f) => n + statSync(path.join(dir, f)).size, 0);
    // test input: a second result for one unit, sorted after every real one
    const duplicate = (dir: string) => {
      const first = readFileSync(path.join(dir, resultFile('Button', 'disabled', PR_KEY)));
      writeFileSync(path.join(dir, 'results/zzzzzzzzzzzzzzzz.json'), first);
    };

    it('the cap stops the scan before a second result for a unit: no emulator unit passes', async () => {
      const root = project();
      const units = fullUnits('pr');
      const limits = { ...RUN_LIMITS };
      const emuExtra = (dir: string) => {
        duplicate(dir);
        limits.bytes = jsonBytes(path.join(root, RENDERED_CACHE, 'r1')) + jsonBytes(dir) - 1; // all but the duplicate's end
      };
      const f = fakeRunner(root, { jvm: { units, gallery: galleryOf() }, emu: { units }, emuExtra });
      const out = await runAndroidRendered(ctx(root), { run: f.run, env: CI, runId: 'r1', limits });
      expect(out.find((u) => u.unit === BUDGET_UNIT)).toMatchObject({ outcome: 'error' });
      // the contrast units answer from the JVM run's results, whose scan was complete
      expect(out.filter((u) => u.outcome === 'pass' && !u.unit.endsWith('#contrast'))).toEqual([]);
      expect(byId(out).get(id('Button', 'disabled', PR_KEY, 'a11y'))).toMatchObject({ outcome: 'error', detail: expect.stringMatching(/read budget stopped the scan of the emulator run/) });
    });

    it('the cap stops the scan of the JVM run: no contrast unit passes', async () => {
      const root = project();
      const units = fullUnits('pr');
      const limits = { ...RUN_LIMITS };
      const extra = (dir: string) => {
        duplicate(dir);
        limits.bytes = jsonBytes(dir) - 1;
      };
      const f = fakeRunner(root, { jvm: { units, gallery: galleryOf(), extra } });
      const out = await runAndroidRendered(ctx(root), { run: f.run, env: LOCAL, runId: 'r1', limits });
      const contrast = out.filter((u) => u.unit.endsWith('#contrast'));
      expect(contrast).toHaveLength(units.length);
      for (const u of contrast) expect(u.outcome).toBe('error');
    });

    it('both scans complete and only later screenshot reads run out: the a11y units keep their pass', async () => {
      const root = project();
      const units = fullUnits('pr');
      const limits = { ...RUN_LIMITS };
      const emuExtra = (dir: string) => {
        limits.bytes = jsonBytes(path.join(root, RENDERED_CACHE, 'r1')) + jsonBytes(dir) + PNG.length; // one capture
      };
      const f = fakeRunner(root, { jvm: { units, gallery: galleryOf() }, emu: { units }, emuExtra });
      const out = await runAndroidRendered(ctx(root), { run: f.run, env: CI, runId: 'r1', limits });
      const of = (check: string, outcome: string) => out.filter((u) => u.unit.endsWith(`#${check}`) && u.outcome === outcome).length;
      expect([of('a11y', 'pass'), of('screenshot', 'pass'), of('screenshot', 'error')]).toEqual([units.length, 1, units.length - 1]);
    });
  });

  it('passes every argument as its own entry, and the run id as a fresh folder under the cache', async () => {
    const root = project();
    const units = fullUnits('pr');
    const f = fakeRunner(root, { jvm: { units, gallery: galleryOf() }, emu: { units } });
    await runAndroidRendered(ctx(root, { scope: { all: false, files: [], components: ['Button'] } }), { run: f.run, env: { ...CI, ANDROID_HOME: '/sdk' }, runId: 'r1' });
    const gradle = f.calls.filter((c) => c.cmd.endsWith('gradlew'));
    expect(gradle[0]!.cmd).toBe(path.join(root, 'gradlew'));
    expect(gradle[0]!.cwd).toBe(root);
    expect(gradle[0]!.args).toEqual([
      '--no-daemon',
      '--console=plain',
      ':app:compareRoborazziDebug',
      '-Pizzyds.tier=pr',
      '-Pizzyds.components=Button',
      '-Pizzyds.brands=izzy,beta',
      '-Pizzyds.a11y=off',
      '-Pizzyds.run=r1',
      `-Pizzyds.out=${path.join(root, RENDERED_CACHE)}`,
      '-Pizzyds.record=:app:izzyDsRunRecordDebugUnitTest',
    ]);
    expect(gradle[1]!.args).toEqual([
      '--no-daemon',
      '--console=plain',
      ':app:connectedDebugAndroidTest',
      '-Pandroid.testInstrumentationRunnerArguments.class=agency.izzy.ds.kit.IzzyDsGalleryA11yTest',
      '-Pandroid.testInstrumentationRunnerArguments.izzyds.tier=pr',
      '-Pandroid.testInstrumentationRunnerArguments.izzyds.components=Button',
      '-Pandroid.testInstrumentationRunnerArguments.izzyds.brands=izzy:beta', // AGP cuts a runner argument at its first comma
      '-Pandroid.testInstrumentationRunnerArguments.izzyds.run=r1',
      '-Pizzyds.run=r1',
      `-Pizzyds.out=${path.join(root, RENDERED_CACHE)}`,
      '-Pizzyds.record=:app:izzyDsRunRecordDebugAndroidTest',
    ]);
    expect(gradle[1]!.env?.['ANDROID_SERIAL']).toBe('emulator-5554');
    expect(existsSync(path.join(root, RENDERED_CACHE, 'r1'))).toBe(false); // the run folder is removed once read
  });

  it('outside CI both units are not-run with requires, with the local results, and no emulator call', async () => {
    const root = project();
    const units = fullUnits('pr').map((u) =>
      u.state === 'disabled' && u.key === PR_KEY
        ? { ...u, over: { a11y: [{ check: 'TouchTargetSizeCheck', type: 'ERROR' as const, id: 3, element: 'ds.topbar.lang', elementOrAncestorNotEnabled: false, elementAgainstScrollableEdge: false, elementFullSize: null, ...NAMELESS_ELEMENT, message: 'test input' }] } }
        : u,
    );
    const f = fakeRunner(root, { jvm: { units, gallery: galleryOf() } });
    const out = byId(await runAndroidRendered(ctx(root), { run: f.run, env: LOCAL, runId: 'r1' }));
    expect(out.get(id('Button', 'disabled', PR_KEY, 'screenshot'))).toMatchObject({ outcome: 'not-run', requires: 'ci-environment', detail: 'local preview: unchanged' });
    expect(out.get(id('Button', 'disabled', PR_KEY, 'a11y'))).toMatchObject({ outcome: 'not-run', requires: 'ci-environment', detail: 'local JVM ATF: 1 ERROR TouchTargetSizeCheck at ds.topbar.lang' });
    expect(out.get(id('Button', 'default', PR_KEY, 'a11y'))?.detail).toBe('local JVM ATF: no issues');
    expect(f.calls[0]!.args).toContain('-Pizzyds.a11y=jvm');
    expect(f.calls.some((c) => c.args.some((a) => a.includes('connected')) || c.args[0] === 'devices')).toBe(false);
  });

  it('local details: changed, no golden, and ATF unavailable', async () => {
    const root = project();
    const units = fullUnits('pr').map((u) =>
      u.key !== PR_KEY ? u
        : u.state === 'default'
          ? { ...u, over: { screenshot: { path: `shots/Button/default/${PR_KEY}.png`, roborazzi: robo('changed', 1.25) }, a11y: null, a11yCompleted: null, a11yChecksRun: null } }
          : { ...u, over: { screenshot: { path: `shots/Button/disabled/${PR_KEY}.png`, roborazzi: robo('added') } } },
    );
    const f = fakeRunner(root, { jvm: { units, gallery: galleryOf() } });
    const out = byId(await runAndroidRendered(ctx(root), { run: f.run, env: LOCAL, runId: 'r1' }));
    expect(out.get(id('Button', 'default', PR_KEY, 'screenshot'))?.detail).toBe('local preview: changed 1.25%');
    expect(out.get(id('Button', 'disabled', PR_KEY, 'screenshot'))?.detail).toBe('local preview: no golden');
    expect(out.get(id('Button', 'default', PR_KEY, 'a11y'))?.detail).toBe('local JVM ATF: unavailable (the JVM run wrote no ATF results (a11y is null), so nothing was checked)');
  });

  it('a missing preview is not-run without requires, both in and outside CI', async () => {
    for (const env of [CI, LOCAL]) {
      const root = project();
      const units = fullUnits('pr').filter((u) => u.state !== 'disabled');
      const f = fakeRunner(root, { jvm: { units, gallery: galleryOf() }, emu: { units: fullUnits('pr') } });
      const u = byId(await runAndroidRendered(ctx(root), { run: f.run, env, runId: 'r1' })).get(id('Button', 'disabled', PR_KEY, 'screenshot'))!;
      expect(u).toEqual({ unit: u.unit, scope: 'android', stage: 'rendered', outcome: 'not-run', findings: [], detail: 'no @Preview with @DsState("Button","disabled") and @DsMatrix' });
    }
  });

  it('locally, a state with no preview: its a11y unit is not run and names the missing preview, as its screenshot does', async () => {
    for (const planned of [undefined, []]) {
      const root = project();
      const units = planned === undefined ? fullUnits('pr').filter((u) => u.state !== 'disabled') : [];
      const f = fakeRunner(root, { jvm: { units, planned, gallery: galleryOf() } });
      const out = byId(await runAndroidRendered(ctx(root), { run: f.run, env: LOCAL, runId: 'r1' }));
      const missing = 'no @Preview with @DsState("Button","disabled") and @DsMatrix';
      expect(out.get(id('Button', 'disabled', PR_KEY, 'screenshot'))?.detail).toBe(missing);
      expect(out.get(id('Button', 'disabled', PR_KEY, 'a11y'))).toMatchObject({ outcome: 'not-run', requires: 'ci-environment', detail: `local JVM ATF: not run, ${missing}` });
    }
  });

  it('locally, a result that carries an error: its a11y unit says ATF is unavailable', async () => {
    const root = project();
    const units = fullUnits('pr').map((u) => (u.key === PR_KEY && u.state === 'default' ? { ...u, over: { error: 'boom' } } : u));
    const f = fakeRunner(root, { jvm: { units, gallery: galleryOf() } });
    const out = byId(await runAndroidRendered(ctx(root), { run: f.run, env: LOCAL, runId: 'r1' }));
    expect(out.get(id('Button', 'default', PR_KEY, 'a11y'))?.detail).toBe('local JVM ATF: unavailable (rendering failed: boom)');
  });

  it('a state missing from the gallery: its a11y unit is not-run without requires', async () => {
    const root = project();
    const units = fullUnits('pr');
    const f = fakeRunner(root, { jvm: { units, gallery: [['Button', 'default']] }, emu: { units: units.filter((u) => u.state === 'default') } });
    const u = byId(await runAndroidRendered(ctx(root), { run: f.run, env: CI, runId: 'r1' })).get(id('Button', 'disabled', PR_KEY, 'a11y'))!;
    expect(u.outcome).toBe('not-run');
    expect(u.requires).toBeUndefined();
    expect(u.detail).toBe('no gallery entry for Button/disabled');
  });

  it('a WARNING fails at a11yFailOn warning and passes at error (CI), an estimated contrast too where nothing was measured; an ERROR always fails', async () => {
    const warn = { check: 'TextContrastCheck', type: 'WARNING' as const, id: 11, element: 'ds.button', elementOrAncestorNotEnabled: false, elementAgainstScrollableEdge: false, elementFullSize: null, ...NAMELESS_ELEMENT, message: 'test input: low contrast' };
    for (const [failOn, outcome] of [['warning', 'fail'], ['error', 'pass']] as const) {
      const root = project();
      const units = fullUnits('pr');
      const emu = units.map((u) => (u.state === 'disabled' && u.key === PR_KEY ? { ...u, over: { a11y: [warn] } } : u));
      const f = fakeRunner(root, { jvm: { units: units.map((u) => ({ ...u, over: { textContrast: null } })), gallery: galleryOf() }, emu: { units: emu } });
      const u = byId(await runAndroidRendered(ctx(root, { options: { a11yFailOn: failOn } }), { run: f.run, env: CI, runId: 'r1' })).get(id('Button', 'disabled', PR_KEY, 'a11y'))!;
      expect(u.outcome).toBe(outcome);
      if (outcome === 'fail') {
        expect(u.findings).toEqual([
          {
            rule: 'android/a11y.TextContrastCheck', scope: 'android', stage: 'rendered',
            message: expect.stringContaining('TextContrastCheck WARNING at ds.button: test input: low contrast'),
            render: { component: 'Button', state: 'disabled', config: cfg(MATRIX, PR_KEY).config, element: 'ds.button', check: 'a11y', exceptable: { name: 'ds.button' } },
          },
        ]);
      }
    }
  });

  // The NOT_RUN ruling (Task 22): one a11y unit judged with the given ATF results, in CI (emulator) and locally (JVM)
  const judged = async (a11y: AtfResult[], failOn: 'error' | 'warning' = 'warning', over: Partial<RenderUnitResult> = {}) => {
    const pick = (u: Unit) => (u.state === 'default' && u.key === PR_KEY ? { ...u, over: { a11y, ...over } } : u);
    const [ci, local] = await Promise.all([CI, LOCAL].map(async (env) => {
      const root = project();
      const units = fullUnits('pr');
      const f = fakeRunner(root, { jvm: { units: units.map(pick), gallery: galleryOf() }, emu: { units: units.map(pick) } });
      return byId(await runAndroidRendered(ctx(root, { options: { a11yFailOn: failOn } }), { run: f.run, env, runId: 'r1' })).get(id('Button', 'default', PR_KEY, 'a11y'))!;
    }));
    return { ci: ci!, local: local! };
  };

  describe("ATF's estimate of text contrast, beside the measurement (issue #167)", () => {
    const low = (over: Partial<AtfResult> = {}): AtfResult => ({ check: 'TextContrastCheck', type: 'WARNING', id: 11, element: 'ds.a', elementOrAncestorNotEnabled: false, elementAgainstScrollableEdge: false, elementFullSize: null, ...NAMELESS_ELEMENT, message: 'test input: low contrast', elementText: 'Save', elementTextCount: 1, ...over });
    const unverified = (reason: string, text: string) => ({ ...MEASURED, notVerified: [{ text, element: MEASURED.texts[0]!.element, window: MEASURED.texts[0]!.window, reason, detail: 'test input' }] });
    const SAID = "ATF's estimate finds too low a contrast at ds.a, which decides nothing: the contrast unit measured that text";

    it.each([11, 12, 15])('is advice where its text was measured, at either a11yFailOn: %i', async (id_) => {
      for (const failOn of ['warning', 'error'] as const) {
        const { ci, local } = await judged([low({ id: id_ }), low({ id: id_ })], failOn);
        expect(ci).toMatchObject({ outcome: 'pass', findings: [], advice: SAID });
        expect(local).toMatchObject({ outcome: 'not-run', detail: `local JVM ATF: ${SAID}` });
      }
    });

    it('an emoji beside measured letters, which nobody judged, leaves it its force', async () => {
      const kit = { ...unverified('emoji', MEASURED.texts[0]!.text), elements: MEASURED.elements.map((e) => ({ ...e, measured: 0 })) };
      expect((await judged([low()], 'warning', { textContrast: kit })).ci).toMatchObject({ outcome: 'fail', findings: [{ rule: 'android/a11y.TextContrastCheck' }] });
    });

    it('keeps its force where the emulator shows another element with those words', async () => {
      expect((await judged([low({ elementTextCount: 2 })], 'warning')).ci).toMatchObject({ outcome: 'fail', findings: [{ rule: 'android/a11y.TextContrastCheck' }] });
    });

    // the emulator's gallery is wider than the preview, and shows a label that the preview leaves out
    it('a text the JVM preview never drew keeps the force of its estimate, beside one that was measured', async () => {
      const more = low({ element: 'ds.filters', elementText: 'Filters' });
      const { ci } = await judged([low(), more], 'warning');
      expect(ci).toMatchObject({ outcome: 'fail', findings: [{ rule: 'android/a11y.TextContrastCheck', render: { element: 'ds.filters' } }], advice: `${SAID}; ATF's estimate at ds.filters is about a text the contrast unit found in no element, so what that unit says is not about it` });
      expect(ci.findings).toHaveLength(1);
      expect((await judged([more], 'warning', { textContrast: { ...MEASURED, texts: [], elements: [] } })).ci).toMatchObject({ outcome: 'fail' });
    });

    it('a weak text that was measured leaves it advice: the contrast unit fails', async () => {
      expect((await judged([low()], 'warning', { textContrast: { ...MEASURED, texts: [{ ...MEASURED.texts[0]!, ratio: 2 }] } })).ci).toMatchObject({ outcome: 'pass', advice: SAID });
    });

    it.each<[string, Partial<RenderUnitResult>]>([
      ['an older kit', { textContrast: undefined }],
      ['no measurement', { textContrast: null }],
      ['stray pixels', { textContrast: { ...MEASURED, strayPixels: 1 } }],
      ['a measurement not completed', { textContrast: { ...MEASURED, texts: [], problem: 'test input' } }],
      ['a recorded picture', { textContrast: unverified('recording', '') }],
      ['one of two such texts not measured', { textContrast: { ...MEASURED, elements: [{ text: 'Save', count: 2, measured: 1 }] } }],
    ])('keeps the force a11yFailOn gives it with %s', async (_why, over) => {
      expect((await judged([low()], 'warning', over)).ci).toMatchObject({ outcome: 'fail', findings: [{ rule: 'android/a11y.TextContrastCheck' }] });
      const { ci, local } = await judged([low()], 'error', over);
      expect(ci).toMatchObject({ outcome: 'pass', advice: expect.stringContaining('1 accessibility warning below the threshold (1 TextContrastCheck)') });
      expect(local.detail).toBe('local JVM ATF: 1 WARNING TextContrastCheck at ds.a');
    });

    it('keeps it when the JVM result cannot be believed, and in a configuration drawn only on the emulator', async () => {
      const broken = fullUnits('pr');
      const hit = (u: Unit) => u.state === 'default' && u.key === PR_KEY;
      const emu = { units: broken.map((u) => (hit(u) ? { ...u, over: { a11y: [low()] } } : u)) };
      const answer = async (root: string, jvm: Scenario['jvm']) =>
        byId(await runAndroidRendered(ctx(root), { run: fakeRunner(root, { jvm, emu }).run, env: CI, runId: 'r1' })).get(id('Button', 'default', PR_KEY, 'a11y'))!;
      const failed = await answer(project(), { units: broken.map((u) => (hit(u) ? { ...u, over: { error: 'test input: it threw' } } : u)), gallery: galleryOf() });
      expect(failed).toMatchObject({ outcome: 'fail', findings: [{ rule: 'android/a11y.TextContrastCheck' }] });
      const emulatorOnly = project({ matrix: { ...MATRIX, configs: MATRIX.configs.map((c) => (c.key === PR_KEY ? { ...c, screenshotEngine: 'emulator' as const } : c)) } });
      expect(await answer(emulatorOnly, { units: broken.filter((u) => u.key !== PR_KEY), gallery: galleryOf() })).toMatchObject({ outcome: 'fail', findings: [{ rule: 'android/a11y.TextContrastCheck' }] });
    });

    it('nothing else loses its force: an ERROR, another check, and a check that could not be done', async () => {
      const others = [low({ type: 'ERROR' }), low({ check: 'ImageContrastCheck', element: 'ds.b', elementText: null }), low({ id: 1, element: 'ds.c' })];
      expect((await judged(others)).ci.findings).toHaveLength(3);
      expect((await judged([low({ type: 'NOT_RUN', id: 9 })])).ci.outcome).toBe('error');
      const { ci } = await judged([low(), low({ check: 'SpeakableTextPresentCheck', id: 4 })], 'error');
      expect(ci.advice).toBe(`1 accessibility warning below the threshold (1 SpeakableTextPresentCheck): platforms.android.options.a11yFailOn "error" makes no finding of a warning, "warning" does; ${SAID}`);
      const both = (await judged([low(), low({ check: 'TouchTargetSizeCheck', type: 'ERROR', element: 'ds.b' })])).ci;
      expect(both).toMatchObject({ outcome: 'fail', findings: [{ rule: 'android/a11y.TouchTargetSizeCheck' }], advice: SAID });
    });

    it('on an inactive control it stays set aside, as before', async () => {
      const { ci } = await judged([low({ elementOrAncestorNotEnabled: true })]);
      expect(ci).toMatchObject({ outcome: 'pass', detail: 'text contrast not judged on an inactive control (WCAG 1.4.3)' });
      expect(ci).not.toHaveProperty('advice');
    });
  });

  it('at a11yFailOn error a passing unit says which framework warnings it carries, counted by check (issue #169)', async () => {
    const warn = (check: string, element: string): AtfResult => ({ check, type: 'WARNING', id: 11, element, elementOrAncestorNotEnabled: false, elementAgainstScrollableEdge: false, elementFullSize: null, ...NAMELESS_ELEMENT, message: 'test input: a warning' });
    const results = [warn('TextContrastCheck', 'ds.a'), warn('TextContrastCheck', 'ds.b'), warn('SpeakableTextPresentCheck', 'ds.a')];
    const unmeasured = { textContrast: null }; // where it was measured the estimate is told apart (issue #167, above)
    const { ci } = await judged(results, 'error', unmeasured);
    expect(ci).toMatchObject({ outcome: 'pass', findings: [] });
    expect(ci.advice).toBe('3 accessibility warnings below the threshold (1 SpeakableTextPresentCheck, 2 TextContrastCheck): platforms.android.options.a11yFailOn "error" makes no finding of a warning, "warning" does');
    // the framework's own order of the results is not part of the text
    for (const order of [[2, 0, 1], [1, 2, 0], [2, 1, 0]]) expect((await judged(order.map((i) => results[i]!), 'error', unmeasured)).ci.advice).toBe(ci.advice);
    expect((await judged(results.slice(0, 1), 'error', unmeasured)).ci.advice).toContain('1 accessibility warning below the threshold (1 TextContrastCheck)');
    // a unit that fails for another finding carries it too: an exception of that finding makes the unit a pass (issue #173)
    expect((await judged([...results, { ...results[0]!, check: 'TouchTargetSizeCheck', type: 'ERROR' }], 'error', unmeasured)).ci).toMatchObject({ outcome: 'fail', advice: ci.advice });
    // at warning each one is a finding, and a unit without a warning asks for nothing
    expect((await judged(results, 'warning', unmeasured)).ci).not.toHaveProperty('advice');
    expect((await judged([], 'error')).ci).not.toHaveProperty('advice');
    // contrast on an inactive control is set aside by the judge at any setting: the detail names it, and it is no advice
    const inactive = { ...warn('TextContrastCheck', 'ds.a'), elementOrAncestorNotEnabled: true };
    expect((await judged([inactive], 'error')).ci).not.toHaveProperty('advice');
  });

  it("a NOT_RUN the table calls \"does not apply\" neither fails the unit nor shows in its detail (the real box's 53)", async () => {
    const notApplying = atfTsv('box-jvm.tsv').filter((a) => a.type === 'NOT_RUN');
    expect(notApplying).toHaveLength(53);
    const u = await judged(notApplying);
    expect(u.ci).toMatchObject({ outcome: 'pass' });
    expect(u.local).toMatchObject({ outcome: 'not-run', detail: 'local JVM ATF: no issues' });
  });

  it("the real box's two ERRORs fail it, with none of its 53 NOT_RUNs in the findings or the detail", async () => {
    const u = await judged(atfTsv('box-jvm.tsv'));
    expect(u.ci.outcome).toBe('fail');
    expect(u.ci.findings.map((f) => f.rule)).toEqual(['android/a11y.SpeakableTextPresentCheck', 'android/a11y.TouchTargetSizeCheck']);
    expect(u.local.detail).toBe('local JVM ATF: 1 ERROR SpeakableTextPresentCheck at class:android.view.View#5; 1 ERROR TouchTargetSizeCheck at class:android.view.View#5');
  });

  it('a NOT_RUN the table does not hold (the check could not be done) fails the unit, naming the check and the id', async () => {
    // test input: TextContrastCheck 9, RESULT_ID_HEURISTIC_COULD_NOT_GET_SCREENCAPTURE, beside a NOT_RUN that does not apply
    const a11y: AtfResult[] = [
      { check: 'TextContrastCheck', type: 'NOT_RUN', id: 9, element: 'class:android.view.View#5', elementOrAncestorNotEnabled: false, elementAgainstScrollableEdge: false, elementFullSize: null, ...NAMELESS_ELEMENT, message: 'test input' },
      { check: 'TouchTargetSizeCheck', type: 'NOT_RUN', id: 1, element: 'class:android.view.View#5', elementOrAncestorNotEnabled: false, elementAgainstScrollableEdge: false, elementFullSize: null, ...NAMELESS_ELEMENT, message: 'test input' },
    ];
    const u = await judged(a11y);
    expect(u.ci.outcome).toBe('error');
    expect(u.ci.detail).toBe(`Button/default at ${PR_KEY}: ATF reported NOT_RUN for TextContrastCheck 9: a check that should have run did not, so this unit is not verified`);
    expect(u.local.detail).toBe('local JVM ATF: 1 NOT_RUN TextContrastCheck 9 at class:android.view.View#5');
  });

  it('a NOT_RUN id the table does not know (a newer ATF) fails closed', async () => {
    const u = await judged([
      { check: 'TouchTargetSizeCheck', type: 'NOT_RUN', id: 42, element: 'ds.button', elementOrAncestorNotEnabled: false, elementAgainstScrollableEdge: false, elementFullSize: null, ...NAMELESS_ELEMENT, message: 'test input' },
      { check: 'UnexposedTextCheck', type: 'NOT_RUN', id: 1, element: 'ds.button', elementOrAncestorNotEnabled: false, elementAgainstScrollableEdge: false, elementFullSize: null, ...NAMELESS_ELEMENT, message: 'test input' },
    ]);
    expect(u.ci.outcome).toBe('error');
    expect(u.ci.detail).toMatch(/: ATF reported NOT_RUN for TouchTargetSizeCheck 42, UnexposedTextCheck 1: /);
  });

  it("a blind ATF (no Compose nodes read) is caught by UNSUPPORTED_COMPOSE_CONTENT, though its other ids look harmless", async () => {
    const u = await judged(atfTsv('box-jvm-blind.tsv'));
    expect(u.ci.outcome).toBe('error');
    expect(u.ci.detail).toMatch(/: ATF reported NOT_RUN for SpeakableTextPresentCheck 6: /);
    expect(u.local.detail).toBe('local JVM ATF: 1 NOT_RUN SpeakableTextPresentCheck 6 at class:androidx.compose.ui.platform.AndroidComposeView#4');
  });

  const COMPOSE_TEXT_NOTES =
    "ATF only estimates the contrast of Compose text from the screen capture's pixels; the contrast unit measures it; text size not judged by ATF on Compose text";

  it("a real French Card (Task 22's run): what Compose text never gives ATF fails nothing, and the detail names it once", async () => {
    const a11y = atfTsv('card-default-fr-jvm.tsv');
    expect(a11y.filter((a) => a.check === 'TextContrastCheck' && a.id === 4)).toHaveLength(3);
    expect(a11y.filter((a) => a.check === 'TextSizeCheck' && a.id === 6)).toHaveLength(3);
    expect(a11y.filter((a) => a.check === 'LinkPurposeUnclearCheck').map((a) => [a.id, a.element])).toEqual([[1, 'none']]);
    expect(a11y.every((a) => a.type === 'NOT_RUN')).toBe(true);
    const u = await judged(a11y);
    expect(u.ci).toMatchObject({ outcome: 'pass', detail: COMPOSE_TEXT_NOTES });
    expect(u.local).toMatchObject({ outcome: 'not-run', detail: `local JVM ATF: no issues; ${COMPOSE_TEXT_NOTES}` });
  });

  it.each([9, 10, 14, 16])("TextContrastCheck 4 with the estimate's own could-not-be-done id %i on the same element fails the unit, naming that id", async (id) => {
    const at = 'class:android.widget.TextView#7';
    const estimate = "ATF only estimates the contrast of Compose text from the screen capture's pixels; the contrast unit measures it";
    const u = await judged([
      { check: 'TextContrastCheck', type: 'NOT_RUN', id: 4, element: at, elementOrAncestorNotEnabled: false, elementAgainstScrollableEdge: false, elementFullSize: null, ...NAMELESS_ELEMENT, message: 'test input' },
      { check: 'TextContrastCheck', type: 'NOT_RUN', id, element: at, elementOrAncestorNotEnabled: false, elementAgainstScrollableEdge: false, elementFullSize: null, ...NAMELESS_ELEMENT, message: 'test input' },
    ]);
    expect(u.ci.outcome).toBe('error');
    expect(u.ci.detail).toBe(
      `Button/default at ${PR_KEY}: ATF reported NOT_RUN for TextContrastCheck ${id}: a check that should have run did not, so this unit is not verified; ${estimate}`,
    );
    expect(u.local.detail).toBe(`local JVM ATF: 1 NOT_RUN TextContrastCheck ${id} at ${at}; ${estimate}`);
  });

  const INACTIVE_NOTE = 'text contrast not judged on an inactive control (WCAG 1.4.3)';

  it("real disabled and loading Buttons (Task 22's run): the label's estimated contrast WARNING on an inactive control fails nothing, and the detail says so once", async () => {
    for (const fixture of ['button-disabled-en-jvm.tsv', 'button-loading-en-jvm.tsv'] as const) {
      const a11y = atfTsv(fixture);
      const warnings = a11y.filter((a) => a.type === 'WARNING');
      expect(warnings.map((a) => [a.check, a.elementOrAncestorNotEnabled]), fixture).toEqual([['TextContrastCheck', true]]);
      const u = await judged(a11y); // a11yFailOn: the default, warning
      expect(u.ci, fixture).toMatchObject({ outcome: 'pass', detail: `${INACTIVE_NOTE}; ${COMPOSE_TEXT_NOTES}` });
      expect(u.local.detail, fixture).toBe(`local JVM ATF: no issues; ${INACTIVE_NOTE}; ${COMPOSE_TEXT_NOTES}`);
    }
  });

  it('the same WARNING on an enabled element still fails at a11yFailOn warning', async () => {
    // test input: the real disabled result with its WARNING's element marked enabled
    const a11y = atfTsv('button-disabled-en-jvm.tsv').map((a) => (a.type === 'WARNING' ? { ...a, elementOrAncestorNotEnabled: false } : a));
    const u = await judged(a11y, 'warning', { textContrast: null }); // no measurement, so the estimate decides
    expect(u.ci.outcome).toBe('fail');
    expect(u.ci.findings.map((f) => f.rule)).toEqual(['android/a11y.TextContrastCheck']);
    expect(u.ci.detail).toBe(COMPOSE_TEXT_NOTES);
    expect(u.local.detail).toBe(`local JVM ATF: 1 WARNING TextContrastCheck at class:android.widget.TextView#7; ${COMPOSE_TEXT_NOTES}`);
  });

  it("another check's finding on an inactive element still fails (a target size ERROR)", async () => {
    const u = await judged([
      { check: 'TouchTargetSizeCheck', type: 'ERROR', id: 3, element: 'class:android.view.View#6', elementOrAncestorNotEnabled: true, elementAgainstScrollableEdge: false, elementFullSize: null, ...NAMELESS_ELEMENT, message: 'test input' },
    ]);
    expect(u.ci.outcome).toBe('fail');
    expect(u.ci.findings.map((f) => f.rule)).toEqual(['android/a11y.TouchTargetSizeCheck']);
  });

  it('a check that could not be done beside a real finding: still an error, with the finding attached (review 1, item 1)', async () => {
    // test input: TextContrastCheck 9 (no screen capture) and an undersized target on the same screen
    const u = await judged([
      { check: 'TextContrastCheck', type: 'NOT_RUN', id: 9, element: 'class:android.view.View#5', elementOrAncestorNotEnabled: false, elementAgainstScrollableEdge: false, elementFullSize: null, ...NAMELESS_ELEMENT, message: 'test input' },
      { check: 'TouchTargetSizeCheck', type: 'ERROR', id: 3, element: 'ds.button', elementOrAncestorNotEnabled: false, elementAgainstScrollableEdge: false, elementFullSize: null, ...NAMELESS_ELEMENT, message: 'test input' },
    ]);
    expect(u.ci).toMatchObject({ outcome: 'error', requires: 'ci-environment', detail: expect.stringMatching(/NOT_RUN for TextContrastCheck 9/) });
    expect(u.ci.findings.map((f) => [f.rule, f.render?.element])).toEqual([['android/a11y.TouchTargetSizeCheck', 'ds.button']]);
  });

  it('a capture that failed after ATF had read the screen: an error that keeps what ATF found', async () => {
    const small: AtfResult = { check: 'TouchTargetSizeCheck', type: 'ERROR', id: 3, element: 'ds.button', elementOrAncestorNotEnabled: false, elementAgainstScrollableEdge: false, elementFullSize: null, ...NAMELESS_ELEMENT, message: 'test input' };
    const late = { error: 'java.lang.IllegalStateException: test input: no capture' };
    const { ci } = await judged([small], 'warning', late);
    expect(ci).toMatchObject({ outcome: 'error', detail: expect.stringContaining('rendering failed: java.lang.IllegalStateException') });
    expect(ci.findings.map((f) => [f.rule, f.render?.element])).toEqual([['android/a11y.TouchTargetSizeCheck', 'ds.button']]);
    // found on a screen that was not the one asked for (its pseudo-locale was not applied): nothing to report of this unit
    expect((await judged([small], 'warning', { ...late, pseudoApplied: false })).ci).toMatchObject({ outcome: 'error', findings: [] });
  });

  // test input: exempt NOT_RUNs add no evidence; a result that says something does
  const SUPPRESSED: AtfResult = { check: 'TouchTargetSizeCheck', type: 'SUPPRESSED', id: 3, element: 'ds.button', elementOrAncestorNotEnabled: false, elementAgainstScrollableEdge: false, elementFullSize: null, ...NAMELESS_ELEMENT, message: 'test input' };
  const DOES_NOT_APPLY: AtfResult = { ...SUPPRESSED, type: 'NOT_RUN', id: 1, element: 'ds.label' };
  const NOT_AVAILABLE: AtfResult = { ...SUPPRESSED, check: 'TextSizeCheck', type: 'NOT_RUN', id: 6, element: 'none' };

  it.each([
    { beside: 'one that does not apply', a11y: [SUPPRESSED, DOES_NOT_APPLY] },
    { beside: 'one not available on Compose text', a11y: [SUPPRESSED, NOT_AVAILABLE] },
    { beside: 'both', a11y: [SUPPRESSED, DOES_NOT_APPLY, NOT_AVAILABLE] },
  ])('suppressed results beside NOT_RUNs that say nothing are still unverified (review 1, item 2): $beside', async ({ a11y }) => {
    const u = await judged(a11y);
    expect(u.ci).toMatchObject({ outcome: 'not-run', requires: 'ci-environment', detail: expect.stringMatching(/every result ATF reported on the screen was suppressed \(1\)/) });
    expect(u.local.detail).toMatch(/^local JVM ATF: every result ATF reported on the screen was suppressed \(1\)/);
  });

  it.each([{ what: 'a NOT_RUN that does not apply', a11y: [DOES_NOT_APPLY] }, { what: 'nothing', a11y: [] }])('ATF that gave only $what is a clean run', async ({ a11y }) => {
    expect((await judged(a11y)).ci).toMatchObject({ outcome: 'pass' });
  });

  it('an ERROR with an estimate id on an inactive element fails: only a WARNING is set aside (review 1, item 8)', async () => {
    const u = await judged([
      { check: 'TextContrastCheck', type: 'ERROR', id: 11, element: 'class:android.widget.TextView#7', elementOrAncestorNotEnabled: true, elementAgainstScrollableEdge: false, elementFullSize: null, ...NAMELESS_ELEMENT, message: 'test input' },
    ]);
    expect(u.ci.outcome).toBe('fail');
    expect(u.ci.findings.map((f) => f.rule)).toEqual(['android/a11y.TextContrastCheck']);
    expect(u.local.detail).toBe('local JVM ATF: 1 ERROR TextContrastCheck at class:android.widget.TextView#7');
  });

  it('a WARNING of the contrast check with another id on an inactive element is not set aside (review 1, item 8)', async () => {
    const u = await judged([
      { check: 'TextContrastCheck', type: 'WARNING', id: 2, element: 'class:android.widget.TextView#7', elementOrAncestorNotEnabled: true, elementAgainstScrollableEdge: false, elementFullSize: null, ...NAMELESS_ELEMENT, message: 'test input' },
    ]);
    expect(u.ci.outcome).toBe('fail');
  });

  const CUT = { width: 101, height: 48, cut: true };
  const edgeNote = (what: string, at: string) => `${what} not judged in this configuration: cut by a scrollable edge at ${at}`;
  const atEdge = (check: string, id: number, element: string, over: Partial<AtfResult> = {}): AtfResult =>
    ({ check, type: 'NOT_RUN', id, element, elementOrAncestorNotEnabled: false, elementAgainstScrollableEdge: true, elementFullSize: CUT, message: 'test input', ...NAMELESS_ELEMENT, ...over });
  const EDGE_IDS = [['TouchTargetSizeCheck', 3], ['TouchTargetSizeCheck', 4], ['TouchTargetSizeCheck', 5], ['TextContrastCheck', 16]] as const;

  it.each(EDGE_IDS)('an element a scrollable edge cuts: %s %i fails nothing, and the detail names the element, its full size and what was not judged', async (check, id) => {
    const note = edgeNote(check === 'TextContrastCheck' ? 'text contrast' : 'target size', 'ds.row (its full size is 101×48 dp)');
    const u = await judged([atEdge(check, id, 'ds.row')]);
    expect(u.ci).toMatchObject({ outcome: 'pass', detail: note });
    expect(u.local.detail).toBe(`local JVM ATF: no issues; ${note}`);
  });

  it('several elements a scrollable edge cuts: one note for the target sizes and one for the contrast, each element once', async () => {
    const u = await judged([
      atEdge('TextContrastCheck', 16, 'ds.text', { elementFullSize: { width: 281, height: 44, cut: true } }),
      atEdge('TouchTargetSizeCheck', 4, 'ds.row'), atEdge('TouchTargetSizeCheck', 4, 'ds.other'), atEdge('TouchTargetSizeCheck', 5, 'ds.row'),
    ]);
    const notes = `${edgeNote('target size', 'ds.row (its full size is 101×48 dp), ds.other (its full size is 101×48 dp)')}; ` +
      edgeNote('text contrast', 'ds.text (its full size is 281×44 dp)');
    expect(u.ci).toMatchObject({ outcome: 'pass', detail: notes });
    expect(u.local.detail).toBe(`local JVM ATF: no issues; ${notes}`);
  });

  // issue #324: as data, for an accepted exception; a target that was checked by its full size is no doubt
  it('what an edge leaves of a text is unjudged in the unit too, whether it passes or fails', async () => {
    const text = atEdge('TextContrastCheck', 16, 'ds.text', { elementKind: 'name', elementName: { name: 'ds.text', count: 1 } } as Partial<AtfResult>);
    const unjudged = [{ rule: 'android/a11y.TextContrastCheck', why: 'its text is cut by a scrollable edge in this configuration', elements: ['ds.text'] }];
    expect((await judged([text, atEdge('TouchTargetSizeCheck', 4, 'ds.row')])).ci).toMatchObject({ outcome: 'pass', unjudged });
    expect((await judged([text, atEdge('TouchTargetSizeCheck', 4, 'ds.row', { elementFullSize: { width: 40, height: 40, cut: true } })])).ci).toMatchObject({ outcome: 'fail', unjudged });
    expect((await judged([atEdge('TouchTargetSizeCheck', 4, 'ds.row')])).ci).not.toHaveProperty('unjudged');
  });

  const SMALL = [{ width: 101, height: 47, cut: true }, { width: 47, height: 48, cut: true }, { width: 101, height: 47, cut: false }];
  it.each([3, 4, 5].flatMap((id) => SMALL.map((size) => ({ id, size, ...size }))))(
    'a target whose full size is below 48 dp is a finding at any a11yFailOn, as an ERROR of its id would be: $id, $width x $height, cut $cut', async ({ id, size }) => {
      const u = await judged([atEdge('TouchTargetSizeCheck', id, 'ds.row', { elementFullSize: size })], 'error');
      expect(u.ci.outcome).toBe('fail');
      expect(u.ci.findings).toEqual([expect.objectContaining({
        rule: 'android/a11y.TouchTargetSizeCheck',
        message: expect.stringContaining(`TouchTargetSizeCheck ERROR at ds.row: this item's full size is ${size.width}×${size.height} dp, below 48×48 dp`),
      })]);
      expect(u.local.detail).toBe('local JVM ATF: 1 ERROR TouchTargetSizeCheck at ds.row');
    });

  it.each([
    ...EDGE_IDS.map(([check, id]) => ({ why: 'no flag', a: atEdge(check, id, 'ds.row', { elementAgainstScrollableEdge: false }) })),
    ...EDGE_IDS.map(([check, id]) => ({ why: 'no known size', a: atEdge(check, id, 'ds.row', { elementFullSize: null, ...NAMELESS_ELEMENT }) })),
    ...EDGE_IDS.map(([check, id]) => ({ why: 'not cut', a: atEdge(check, id, 'ds.row', { elementFullSize: { ...CUT, cut: false } }) })),
    ...[9, 10, 14].map((id) => ({ why: 'another id', a: atEdge('TextContrastCheck', id, 'ds.row') })),
    { why: 'another id', a: atEdge('TouchTargetSizeCheck', 42, 'ds.row') },
    { why: 'another check', a: atEdge('ImageContrastCheck', 9, 'ds.row') },
  ])('at a scrollable edge a NOT_RUN the rule does not cover still fails the unit: $why, $a.check $a.id', async ({ a }) => {
    const u = await judged([a]);
    expect(u.ci.outcome).toBe('error');
    expect(u.ci.detail).toContain(`ATF reported NOT_RUN for ${a.check} ${a.id}: `);
    expect(u.local.detail).toBe(`local JVM ATF: 1 NOT_RUN ${a.check} ${a.id} at ds.row`);
  });

  // what the kit records of it: IzzyDsJvmCapabilityTest `jvmAtfOfACutSelectedTab` (the coordinator's ruling: it stays an error)
  it('a selected tab that is its own label, cut by the edge, has no known size: the unit is not verified, and says which check', async () => {
    const u = await judged([atEdge('TextContrastCheck', 16, 'class:android.widget.TextView#6', { elementFullSize: null, ...NAMELESS_ELEMENT })]);
    expect(u.ci).toMatchObject({
      outcome: 'error', findings: [],
      detail: `Button/default at ${PR_KEY}: ATF reported NOT_RUN for TextContrastCheck 16: a check that should have run did not, so this unit is not verified`,
    });
    expect(u.local).toMatchObject({ outcome: 'not-run', detail: 'local JVM ATF: 1 NOT_RUN TextContrastCheck 16 at class:android.widget.TextView#6' });
  });

  it.each((['ERROR', 'WARNING'] as const).flatMap((type) => EDGE_IDS.map(([check, id]) => ({ type, check, id }))))(
    'at a scrollable edge an $type of $check $id is a finding as anywhere', async ({ type, check, id }) => {
      const u = await judged([atEdge(check, id, 'ds.row', { type })]);
      expect(u.ci.outcome).toBe('fail');
      expect(u.ci.findings.map((f) => f.rule)).toEqual([`android/a11y.${check}`]);
      expect(u.local.detail).toBe(`local JVM ATF: 1 ${type} ${check} at ds.row`);
    });

  // what a rule set aside is named whatever else the unit holds (review 3, finding 4)
  const INACTIVE: AtfResult = { check: 'TextContrastCheck', type: 'WARNING', id: 11, element: 'ds.label', elementOrAncestorNotEnabled: true, elementAgainstScrollableEdge: false, elementFullSize: null, ...NAMELESS_ELEMENT, message: 'test input' };
  const SET_ASIDE = [
    { rule: 'the edge rule', a: atEdge('TouchTargetSizeCheck', 4, 'ds.row'), note: edgeNote('target size', 'ds.row (its full size is 101×48 dp)') },
    { rule: 'the not-enabled rule', a: INACTIVE, note: 'text contrast not judged on an inactive control (WCAG 1.4.3)' },
  ];

  it.each(SET_ASIDE)('what $rule set aside is named beside an unrelated NOT_RUN that fails the unit', async ({ a, note }) => {
    const u = await judged([a, atEdge('TextContrastCheck', 9, 'ds.text')]);
    expect(u.ci).toMatchObject({ outcome: 'error', detail: expect.stringMatching(/ATF reported NOT_RUN for TextContrastCheck 9: /) });
    expect(u.ci.detail).toContain(`; ${note}`);
    expect(u.local.detail).toBe(`local JVM ATF: 1 NOT_RUN TextContrastCheck 9 at ds.text; ${note}`);
  });

  it.each(SET_ASIDE)('what $rule set aside is named when ATF did not complete', async ({ a, note }) => {
    const u = await judged([a], 'warning', { a11yCompleted: false });
    expect(u.ci).toMatchObject({ outcome: 'error', detail: expect.stringMatching(/ATF did not complete/) });
    expect(u.ci.detail).toContain(`; ${note}`);
    expect(u.local.detail).toMatch(/^local JVM ATF: unavailable \(ATF did not complete/);
    expect(u.local.detail).toContain(`; ${note}`);
  });

  it.each(SET_ASIDE)('what $rule set aside is named when every other result was suppressed', async ({ a, note }) => {
    const u = await judged([a, SUPPRESSED]);
    expect(u.ci).toMatchObject({ outcome: 'not-run', detail: expect.stringMatching(/every result ATF reported on the screen was suppressed \(1\)/) });
    expect(u.ci.detail).toContain(`; ${note}`);
    expect(u.local.detail).toMatch(/^local JVM ATF: every result ATF reported/);
    expect(u.local.detail).toContain(`; ${note}`);
  });

  it('what was set aside at a scrollable edge is no evidence: suppressed results beside it stay unverified', async () => {
    const u = await judged([atEdge('TouchTargetSizeCheck', 4, 'ds.row'), atEdge('TouchTargetSizeCheck', 3, 'ds.button', { type: 'SUPPRESSED' })]);
    expect(u.ci).toMatchObject({ outcome: 'not-run', detail: expect.stringMatching(/every result ATF reported on the screen was suppressed \(1\)/) });
  });

  const at = (over: Partial<RenderUnitResult>) => fullUnits('pr').map((u) => (u.key === PR_KEY && u.state === 'default' ? { ...u, over } : u));
  const twice = (dir: string) => writeFileSync(path.join(dir, 'results/copy.json'), readFileSync(path.join(dir, resultFile('Button', 'default', PR_KEY))));
  it.each<{ name: string; jvm: () => Scenario['jvm'] & object; why: RegExp }>([
    { name: 'ATF did not complete', jvm: () => ({ units: at({ a11yCompleted: false }) }), why: /ATF did not complete/ },
    { name: 'ATF ran no check', jvm: () => ({ units: at({ a11yChecksRun: 0 }) }), why: /ATF ran no check/ },
    { name: 'the pseudo-locale was not applied', jvm: () => ({ units: at({ pseudoApplied: false }) }), why: /pseudo-locale ar-XB was not applied/ },
    { name: 'a second file for the unit', jvm: () => ({ units: fullUnits('pr'), extra: twice }), why: /results\/copy\.json/ },
    { name: 'a result nobody planned', jvm: () => ({ units: fullUnits('pr'), planned: fullUnits('pr').filter((u) => u.key !== PR_KEY || u.state !== 'default') }), why: /without planning it/ },
  ])('locally, an incomplete or contradictory result never reads "no issues" (review 1, item 3): $name', async ({ jvm, why }) => {
    const root = project();
    const f = fakeRunner(root, { jvm: { gallery: galleryOf(), ...jvm() } });
    const u = byId(await runAndroidRendered(ctx(root), { run: f.run, env: LOCAL, runId: 'r1' })).get(id('Button', 'default', PR_KEY, 'a11y'))!;
    expect(u).toMatchObject({ outcome: 'not-run', requires: 'ci-environment' });
    expect(u.detail).toMatch(/^local JVM ATF: unavailable \(/);
    expect(u.detail).toMatch(why);
  });

  it('locally, a window ATF could not read is named with the reason, beside what the other windows gave (review 2, item 4)', async () => {
    const root = project();
    const a11y: AtfResult[] = [
      { check: 'TouchTargetSizeCheck', type: 'ERROR', id: 5, element: 'class:android.view.View#4', elementOrAncestorNotEnabled: false, elementAgainstScrollableEdge: false, elementFullSize: null, ...NAMELESS_ELEMENT, message: 'too small' },
      { check: 'WindowNotRead', type: 'NOT_RUN', id: 0, element: 'window 2', elementOrAncestorNotEnabled: false, elementAgainstScrollableEdge: false, elementFullSize: null, ...NAMELESS_ELEMENT, message: 'java.lang.IllegalStateException: no node' },
    ];
    const units = fullUnits('pr').map((u) => (u.key === PR_KEY && u.state === 'default' ? { ...u, over: { a11y, a11yCompleted: false } } : u));
    const f = fakeRunner(root, { jvm: { gallery: galleryOf(), units } });
    const out = byId(await runAndroidRendered(ctx(root), { run: f.run, env: LOCAL, runId: 'r1' }));
    expect(out.get(id('Button', 'default', PR_KEY, 'a11y'))).toMatchObject({
      outcome: 'not-run', requires: 'ci-environment',
      detail: 'local JVM ATF: unavailable (ATF did not complete on the screen (a11yCompleted is false; window 2 could not be read: ' +
        'java.lang.IllegalStateException: no node), so this unit is not verified); it did find 1 ERROR TouchTargetSizeCheck at class:android.view.View#4',
    });
    expect(out.get(id('Button', 'default', PR_KEY, 'screenshot'))!.detail).toMatch(/^local preview: /);
  });

  it('changed → android/screenshot-changed with render.check screenshot and the full RenderConfig (CI)', async () => {
    const root = project();
    const units = fullUnits('pr').map((u) => (u.state === 'disabled' && u.key === PR_KEY
      ? { ...u, over: { screenshot: { path: `shots/Button/disabled/${PR_KEY}.png`, roborazzi: robo('changed', 3.5, GOLDEN) } } }
      : u));
    for (const file of Object.values(GOLDEN)) {
      mkdirSync(path.dirname(path.join(root, 'app', file)), { recursive: true });
      writeFileSync(path.join(root, 'app', file), 'png'); // test input
    }
    const f = fakeRunner(root, { jvm: { units, gallery: galleryOf() }, emu: { units: fullUnits('pr') } });
    const out = byId(await runAndroidRendered(ctx(root), { run: f.run, env: CI, runId: 'r1' }));
    const u = out.get(id('Button', 'disabled', PR_KEY, 'screenshot'))!;
    expect(u).toMatchObject({ outcome: 'fail', requires: 'ci-environment' });
    expect(u.findings).toHaveLength(1);
    expect(u.findings[0]).toMatchObject({
      rule: 'android/screenshot-changed',
      render: { component: 'Button', state: 'disabled', config: { brand: 'izzy', appearance: 'dark', direction: 'rtl', textSize: 'largest', locale: 'ar-XB' }, check: 'screenshot' },
    });
    expect(u.findings[0]!.message).toMatch(/3\.5%.*app\/build\/outputs\/roborazzi\/Button\.disabled\.png.*Button\.disabled_actual\.png.*Button\.disabled_compare\.png/s);
    expect(u.findings[0]!.file).toBe('app/build/outputs/roborazzi/Button.disabled.png');
  });

  describe('the pictures of a changed or added screenshot outlive the run (review 1, item 6)', () => {
    // test input: the run writes them inside its own folder, which check removes at its end
    const shotsIn = (root: string, type: 'changed' | 'added'): Scenario => {
      const files = (run: string) => ({
        golden: goldenOf({ component: 'Button', state: 'disabled', key: PR_KEY }),
        actual: path.join(root, RENDERED_CACHE, run, 'compare/x_actual.png'),
        compare: path.join(root, RENDERED_CACHE, run, 'compare/x_compare.png'),
      });
      const units = fullUnits('pr').map((u) => (u.state === 'disabled' && u.key === PR_KEY
        ? { ...u, over: { screenshot: { path: `shots/Button/disabled/${PR_KEY}.png`, roborazzi: robo(type, type === 'changed' ? 1.25 : null, files('r1')) } } }
        : u));
      const extra = (dir: string) => {
        mkdirSync(path.join(dir, 'compare'), { recursive: true });
        for (const f of ['x_actual.png', 'x_compare.png']) writeFileSync(path.join(dir, 'compare', f), PNG);
      };
      return { jvm: { units, gallery: galleryOf(), extra }, emu: { units: fullUnits('pr') } };
    };
    const kept = `${PUBLISHED_DIR}/failed-snapshots/Button/disabled/${PR_KEY}`;

    it.each([['changed', CI], ['added', CI], ['changed', LOCAL]] as const)('%s, %j: every picture the text names exists after check ends', async (type, env) => {
      const root = project();
      const f = fakeRunner(root, shotsIn(root, type));
      const u = byId(await runAndroidRendered(ctx(root), { run: f.run, env, runId: 'r1' })).get(id('Button', 'disabled', PR_KEY, 'screenshot'))!;
      const said = env === CI ? u.findings[0]!.message : u.detail!;
      expect(said).toContain(`${kept}_actual.png`);
      expect(said).toContain(`${kept}_compare.png`);
      expect(said).not.toContain(root); // relative to the project root
      expect(said).not.toContain(`${RENDERED_CACHE}/r1`);
      expect(existsSync(path.join(root, RENDERED_CACHE, 'r1'))).toBe(false);
      for (const which of ['actual', 'compare']) expect(readFileSync(path.join(root, `${kept}_${which}.png`)).equals(PNG)).toBe(true);
    });

    it("an earlier run's pictures are gone once a run compares, also one that changes nothing", async () => {
      const root = project();
      const stale = path.join(root, PUBLISHED_DIR, 'failed-snapshots/Button/default/old_actual.png');
      mkdirSync(path.dirname(stale), { recursive: true });
      writeFileSync(stale, PNG);
      const f = fakeRunner(root, { jvm: { units: fullUnits('pr'), gallery: galleryOf() } });
      await runAndroidRendered(ctx(root), { run: f.run, env: LOCAL, runId: 'r1' });
      expect(existsSync(stale)).toBe(false);
    });

    // review 1, 9: a run that ended early left them, and the CI job uploaded them as its own
    it.each([
      ['has no render matrix', { matrix: null }, {}, 'android:rendered:matrix', /no render matrix/],
      ['names an unknown brand', {}, { options: { brands: ['gamma'] } }, 'android:rendered:matrix', /names "gamma"/],
      ['names no module', {}, { options: { module: 'app' } }, 'android:rendered:jvm', /module "app"/],
    ] as const)("an earlier run's pictures are gone when a run %s", async (_what, made, asked, unit, detail) => {
      const root = project(made);
      const stale = path.join(root, PUBLISHED_DIR, 'failed-snapshots/Button/default/old_actual.png');
      mkdirSync(path.dirname(stale), { recursive: true });
      writeFileSync(stale, PNG);
      const out = await runAndroidRendered(ctx(root, asked as Parameters<typeof ctx>[1]), { run: fakeRunner(root, {}).run, env: CI, runId: 'r1' });
      expect(out).toEqual([expect.objectContaining({ unit, outcome: 'error', detail: expect.stringMatching(detail) })]);
      expect(existsSync(stale)).toBe(false);
    });

    // review 2, 5: the folder is emptied through folders of the project's own only
    it.each(['.izzy-ds/cache/android/run', '.izzy-ds/cache/android', '.izzy-ds/cache'])('a link on the way to the pictures, %s, is refused, and what it points at survives', async (link) => {
      const root = project({ matrix: null });
      const theirs = path.join(root, 'theirs'); // test input: another folder of the project
      const below = path.posix.relative(link, `${PUBLISHED_DIR}/failed-snapshots`);
      mkdirSync(path.join(theirs, below), { recursive: true });
      writeFileSync(path.join(theirs, below, 'mine.png'), PNG);
      rmSync(path.join(root, link), { recursive: true, force: true });
      mkdirSync(path.dirname(path.join(root, link)), { recursive: true });
      symlinkSync(theirs, path.join(root, link));
      const out = await runAndroidRendered(ctx(root), { run: fakeRunner(root, {}).run, env: CI, runId: 'r1' });
      expect(out).toEqual([expect.objectContaining({ unit: 'android:rendered:jvm', outcome: 'error', detail: expect.stringContaining(`${link} is not a plain folder`) })]);
      expect(readFileSync(path.join(theirs, below, 'mine.png')).equals(PNG)).toBe(true);
    });

    it('locally a missing golden keeps no picture: every unit of a project without goldens has none', async () => {
      const root = project();
      const f = fakeRunner(root, shotsIn(root, 'added'));
      const u = byId(await runAndroidRendered(ctx(root), { run: f.run, env: LOCAL, runId: 'r1' })).get(id('Button', 'disabled', PR_KEY, 'screenshot'))!;
      expect(u.detail).toBe('local preview: no golden');
      expect(existsSync(path.join(root, PUBLISHED_DIR, 'failed-snapshots'))).toBe(false);
    });
  });

  it('added → android/screenshot-missing-golden (CI)', async () => {
    const root = project();
    const units = fullUnits('pr').map((u) => (u.state === 'disabled' && u.key === PR_KEY
      ? { ...u, over: { screenshot: { path: `shots/Button/disabled/${PR_KEY}.png`, roborazzi: robo('added') } } }
      : u));
    const f = fakeRunner(root, { jvm: { units, gallery: galleryOf() }, emu: { units: fullUnits('pr') } });
    const u = byId(await runAndroidRendered(ctx(root), { run: f.run, env: CI, runId: 'r1' })).get(id('Button', 'disabled', PR_KEY, 'screenshot'))!;
    expect(u.outcome).toBe('fail');
    expect(u.findings[0]!.rule).toBe('android/screenshot-missing-golden');
  });

  it('Gradle exit 1 → an error for every unit it was to produce, with the last lines and what to do; no pass', async () => {
    const root = project();
    const f = fakeRunner(root, { jvmExit: 1 });
    const out = await runAndroidRendered(ctx(root), { run: f.run, env: LOCAL, runId: 'r1' });
    expect(out.length).toBe(fullUnits('pr').length * 3);
    expect(out.every((u) => u.outcome === 'error')).toBe(true);
    expect(out[0]!.detail).toMatch(/exited with 1/);
    expect(out[0]!.detail).toMatch(/line 59/);
    expect(out[0]!.detail).not.toMatch(/line 19\n/);
    expect(out[0]!.detail).toMatch(/fix the build/);
  });

  it('a Gradle timeout names the option to raise', async () => {
    const root = project();
    const f = fakeRunner(root, { jvmTimedOut: true });
    const out = await runAndroidRendered(ctx(root), { run: f.run, env: LOCAL, runId: 'r1' });
    expect(out.every((u) => u.outcome === 'error')).toBe(true);
    expect(out[0]!.detail).toMatch(/timed out after 45 minutes.*platforms\.android\.options\.timeouts\.gradleMinutes/s);
  });

  it('the test task ran nothing for this run id: every unit is an error that says so', async () => {
    const root = project();
    const f = fakeRunner(root, { jvm: { units: [], gallery: [], skipPlanned: true } });
    const out = await runAndroidRendered(ctx(root), { run: f.run, env: LOCAL, runId: 'r1' });
    expect(out.every((u) => u.outcome === 'error')).toBe(true);
    expect(out[0]!.detail).toMatch(/did not run for this run id/);
  });

  it("a stale result of an earlier run in the same place is never this run's answer", async () => {
    const root = project();
    const units = fullUnits('pr');
    // an earlier run r0 left a full set in the cache; the emulator output folder keeps r0's results too
    writeRun(root, path.join(root, RENDERED_CACHE, 'r0'), 'r0', 'jvm', units, undefined, galleryOf());
    writeRun(root, path.join(root, 'app/build', ADDITIONAL_OUTPUT, 'debugAndroidTest/connected/emulator-5554/izzy-ds/r0'), 'r0', 'emulator', units, undefined);
    const missing = units.filter((u) => !(u.state === 'disabled' && u.key === PR_KEY));
    const f = fakeRunner(root, {
      jvm: {
        units: missing, planned: units, gallery: galleryOf(),
        // and a copy of r0's result for the one unit this run did not write, in this run's own folder
        extra: (dir) => writeRun(root, path.join(dir, 'copied'), 'r0', 'jvm', [{ component: 'Button', state: 'disabled', key: PR_KEY }], []),
      },
      emu: { units: missing, planned: units },
    });
    const out = byId(await runAndroidRendered(ctx(root), { run: f.run, env: CI, runId: 'r1' }));
    const shot = out.get(id('Button', 'disabled', PR_KEY, 'screenshot'))!;
    expect(shot.outcome).toBe('error');
    expect(shot.detail).toMatch(/run "r0", not this run "r1"/);
    const a11y = out.get(id('Button', 'disabled', PR_KEY, 'a11y'))!;
    expect(a11y.outcome).toBe('error');
    expect(a11y.detail).toMatch(/planned.*no result/);
    expect(out.get(id('Button', 'default', PR_KEY, 'screenshot'))?.outcome).toBe('pass');
  });

  it('a result for a unit the matrix does not hold is an error, not dropped', async () => {
    const root = project();
    const units = fullUnits('pr');
    const extra: Unit[] = [{ component: 'Button', state: 'pressed', key: PR_KEY }, { component: 'Button', state: 'default', key: 'izzy.dark.ltr.default.xx' }];
    const f = fakeRunner(root, { jvm: { units: [...units, ...extra], gallery: galleryOf() }, emu: { units } });
    const out = await runAndroidRendered(ctx(root), { run: f.run, env: CI, runId: 'r1' });
    const m = byId(out);
    expect(m.get(id('Button', 'pressed', PR_KEY, 'screenshot'))).toMatchObject({ outcome: 'error', detail: expect.stringMatching(/not a state of the Button spec/) });
    expect(out.find((u) => u.unit === 'android:rendered:jvm')).toMatchObject({ outcome: 'error', detail: expect.stringMatching(/izzy\.dark\.ltr\.default\.xx.*not in the render matrix/) });
  });

  it('a screenshot path outside the run folder is an error', async () => {
    const root = project();
    const units = fullUnits('pr').map((u) => (u.state === 'disabled' && u.key === PR_KEY
      ? { ...u, over: { screenshot: { path: '../../../../../outside.png', roborazzi: robo('unchanged') } } }
      : u));
    writeFileSync(path.join(root, 'outside.png'), 'png');
    const f = fakeRunner(root, { jvm: { units, gallery: galleryOf() }, emu: { units: fullUnits('pr') } });
    const u = byId(await runAndroidRendered(ctx(root), { run: f.run, env: CI, runId: 'r1' })).get(id('Button', 'disabled', PR_KEY, 'screenshot'))!;
    expect(u.outcome).toBe('error');
    expect(u.detail).toMatch(/outside the run folder/);
  });

  it('CI with no device → an error unit, and every a11y unit an error', async () => {
    const root = project();
    const units = fullUnits('pr');
    const f = fakeRunner(root, { jvm: { units, gallery: galleryOf() }, devices: 'List of devices attached\n\n' });
    const out = await runAndroidRendered(ctx(root), { run: f.run, env: CI, runId: 'r1' });
    expect(out.find((u) => u.unit === 'android:rendered:emulator')).toMatchObject({ outcome: 'error', detail: expect.stringMatching(/no device is online/) });
    expect(out.filter((u) => u.unit.endsWith('#a11y')).every((u) => u.outcome === 'error')).toBe(true);
    expect(f.calls.some((c) => c.args.some((a) => a.includes('connected')))).toBe(false);
  });

  it('pseudoApplied false → error', async () => {
    const root = project();
    const units = fullUnits('pr').map((u) => (u.state === 'disabled' && u.key === PR_KEY ? { ...u, over: { pseudoApplied: false } } : u));
    const f = fakeRunner(root, { jvm: { units, gallery: galleryOf() }, emu: { units: fullUnits('pr') } });
    const u = byId(await runAndroidRendered(ctx(root), { run: f.run, env: CI, runId: 'r1' })).get(id('Button', 'disabled', PR_KEY, 'screenshot'))!;
    expect(u.outcome).toBe('error');
    expect(u.detail).toMatch(/pseudo-locale ar-XB was not applied/);
  });

  it('a result that carries an error is an error with its text', async () => {
    const root = project();
    const units = fullUnits('pr').map((u) => (u.state === 'disabled' && u.key === PR_KEY ? { ...u, over: { error: 'test input: IllegalStateException: DsFonts' } } : u));
    const f = fakeRunner(root, { jvm: { units, gallery: galleryOf() } });
    const u = byId(await runAndroidRendered(ctx(root), { run: f.run, env: LOCAL, runId: 'r1' })).get(id('Button', 'disabled', PR_KEY, 'screenshot'))!;
    expect(u).toMatchObject({ outcome: 'error', detail: expect.stringMatching(/IllegalStateException: DsFonts/) });
  });

  it('nightly with two brands and high-contrast yields units for beta and high-contrast', async () => {
    const root = project();
    const units = fullUnits('nightly');
    const f = fakeRunner(root, { jvm: { units, gallery: galleryOf() }, emu: { units } });
    const out = await runAndroidRendered(ctx(root, { tier: 'nightly' }), { run: f.run, env: CI, runId: 'r1' });
    expect(out.length).toBe(42 * 2 * 3);
    expect(out.some((u) => u.unit.includes('@beta,high-contrast,'))).toBe(true);
    expect(out.every((u) => u.outcome === 'pass')).toBe(true);
  });

  it("app brands ['izzy'] at nightly: no beta units, the PR units unchanged, and -Pizzyds.brands=izzy", async () => {
    const root = project();
    const units = fullUnits('nightly', [BUTTON], ['izzy']);
    const f = fakeRunner(root, { jvm: { units, gallery: galleryOf() }, emu: { units } });
    const out = await runAndroidRendered(ctx(root, { tier: 'nightly', options: { brands: ['izzy'] } }), { run: f.run, env: CI, runId: 'r1' });
    expect(out.some((u) => u.unit.includes('@beta,'))).toBe(false);
    for (const c of selected(MATRIX, 'pr')) expect(out.some((u) => u.unit === id('Button', 'default', c.key, 'screenshot'))).toBe(true);
    expect(f.calls.find((c) => c.cmd.endsWith('gradlew'))!.args).toContain('-Pizzyds.brands=izzy');
  });

  it("app brands ['gamma'] → one error unit naming gamma and the option", async () => {
    const root = project();
    const f = fakeRunner(root, {});
    const out = await runAndroidRendered(ctx(root, { options: { brands: ['gamma'] } }), { run: f.run, env: CI, runId: 'r1' });
    expect(out).toEqual([{ unit: 'android:rendered:matrix', scope: 'android', stage: 'rendered', outcome: 'error', findings: [], detail: expect.stringMatching(/platforms\.android\.options\.brands names "gamma"/) }]);
    expect(f.calls).toEqual([]);
  });

  it('a missing matrix is one error unit', async () => {
    const root = project({ matrix: null });
    const out = await runAndroidRendered(ctx(root), { run: fakeRunner(root, {}).run, env: CI, runId: 'r1' });
    expect(out).toEqual([{ unit: 'android:rendered:matrix', scope: 'android', stage: 'rendered', outcome: 'error', findings: [], detail: expect.stringMatching(/tokens-dist\/android\/izzy-ds-render-matrix\.json/) }]);
  });

  it('a consumer config reads the matrix from .izzy-ds/home/tokens-dist/android/', async () => {
    const root = project({ consumer: true });
    const units = fullUnits('pr');
    const f = fakeRunner(root, { jvm: { units, gallery: galleryOf() } });
    const config = { ...androidConfig(), role: 'consumer' } as Config;
    const out = await runAndroidRendered(ctx(root, { config }), { run: f.run, env: LOCAL, runId: 'r1' });
    expect(out.length).toBe(units.length * 3);
    expect(out.filter((u) => !u.unit.endsWith('#contrast')).every((u) => u.outcome === 'not-run' && u.requires === 'ci-environment')).toBe(true);
    expect(out.filter((u) => u.unit.endsWith('#contrast')).every((u) => u.outcome === 'pass')).toBe(true); // it is judged outside CI too
  });

  it('no gallery: every unit is not-run without requires, and nothing runs', async () => {
    const root = project({ gallery: false });
    const f = fakeRunner(root, {});
    const out = await runAndroidRendered(ctx(root), { run: f.run, env: CI, runId: 'r1' });
    expect(out.length).toBe(fullUnits('pr').length * 3);
    expect(out.every((u) => u.outcome === 'not-run' && u.requires === undefined && /apply the agency\.izzy\.ds\.android plugin/.test(u.detail ?? ''))).toBe(true);
    expect(f.calls).toEqual([]);
  });

  it('a spec-less planned entry ServicesList/default gets both units per selected config at scope.all, none for a Button-only scope', async () => {
    const root = project();
    const screens = fullUnits('pr', [spec('ServicesList', ['default'])]);
    const units = [...fullUnits('pr'), ...screens];
    const f = fakeRunner(root, { jvm: { units, gallery: [...galleryOf(), ['ServicesList', 'default']] }, emu: { units } });
    const all = byId(await runAndroidRendered(ctx(root), { run: f.run, env: CI, runId: 'r1' }));
    for (const c of selected(MATRIX, 'pr')) {
      expect(all.get(id('ServicesList', 'default', c.key, 'screenshot'))?.outcome).toBe('pass');
      expect(all.get(id('ServicesList', 'default', c.key, 'a11y'))?.outcome).toBe('pass');
    }
    const root2 = project();
    const f2 = fakeRunner(root2, { jvm: { units: fullUnits('pr'), gallery: galleryOf() }, emu: { units: fullUnits('pr') } });
    const some = await runAndroidRendered(ctx(root2, { scope: { all: false, files: [], components: ['Button'] } }), { run: f2.run, env: CI, runId: 'r1' });
    expect(some.some((u) => u.unit.includes('ServicesList'))).toBe(false);
  });

  // Plan 6 Task 24's first emulator run: AGP cut the device's component list, so its plan was cut too. What a check asks
  // for is held against the answers, never against the plan the device wrote from what reached it.
  it.each([
    ['a component', { all: false, files: [], components: ['Button', 'Card'] }, [BUTTON, CARD], (u: Unit) => u.component === 'Card'],
    ['a screen without a spec', { all: true, files: [], components: [] }, [BUTTON], (u: Unit) => u.component === 'Card'],
    ['a brand', { all: false, files: [], components: ['Button', 'Card'] }, [BUTTON, CARD], (u: Unit) => u.key.startsWith('beta.')],
  ])('in CI, %s the emulator neither planned nor answered is an error for each of its units, never a pass', async (_what, scope, specs, cut) => {
    const root = project();
    const units = fullUnits('nightly', [BUTTON, CARD]);
    const kept = units.filter((u) => !cut(u));
    const f = fakeRunner(root, { jvm: { units, gallery: galleryOf([BUTTON, CARD]) }, emu: { units: kept, planned: kept } });
    const out = await runAndroidRendered(ctx(root, { specs, scope, tier: 'nightly' }), { run: f.run, env: CI, runId: 'r1' });
    const a11y = out.filter((u) => u.unit.endsWith('#a11y'));
    const failed = a11y.filter((u) => u.outcome !== 'pass');
    expect(a11y).toHaveLength(units.length);
    expect(failed).toHaveLength(units.length - kept.length);
    expect(failed.length).toBeGreaterThan(0);
    for (const u of failed) expect(u).toMatchObject({ outcome: 'error', detail: expect.stringContaining('the emulator run neither planned it nor wrote a result for it') });
  });

  it('a run of the whole gallery gives the emulator no empty argument: `am instrument` then starts no test, and Gradle succeeds', async () => {
    const root = project();
    const units = fullUnits('pr');
    const f = fakeRunner(root, { jvm: { units, gallery: galleryOf() }, emu: { units } });
    await runAndroidRendered(ctx(root), { run: f.run, env: CI, runId: 'r1' });
    const emulator = f.calls.filter((c) => c.cmd.endsWith('gradlew'))[1]!.args.filter((a) => a.startsWith('-Pandroid.testInstrumentationRunnerArguments.'));
    expect(emulator.length).toBeGreaterThan(0);
    expect(emulator.filter((a) => a.endsWith('='))).toEqual([]);
    expect(emulator.some((a) => a.includes('izzyds.components'))).toBe(false);
  });

  it('scope.components is honoured and passed as -Pizzyds.components=Button', async () => {
    const root = project();
    const f = fakeRunner(root, { jvm: { units: fullUnits('pr'), gallery: galleryOf() } });
    const out = await runAndroidRendered(ctx(root, { specs: [BUTTON, CARD], scope: { all: false, files: [], components: ['Button'] } }), { run: f.run, env: LOCAL, runId: 'r1' });
    expect(out.some((u) => u.unit.includes(':rendered:Card/'))).toBe(false);
    expect(f.calls[0]!.args).toContain('-Pizzyds.components=Button');
  });

  it("the JVM run's component list is joined with commas, the emulator's with colons", async () => {
    const root = project();
    const units = fullUnits('pr', [BUTTON, CARD]);
    const f = fakeRunner(root, { jvm: { units, gallery: galleryOf([BUTTON, CARD]) }, emu: { units } });
    await runAndroidRendered(ctx(root, { specs: [BUTTON, CARD], scope: { all: false, files: [], components: ['Button', 'Card'] } }), { run: f.run, env: CI, runId: 'r1' });
    const args = f.calls.filter((c) => c.cmd.endsWith('gradlew')).map((c) => c.args);
    expect(args[0]).toContain('-Pizzyds.components=Button,Card');
    expect(args[1]).toContain('-Pandroid.testInstrumentationRunnerArguments.izzyds.components=Button:Card');
  });

  it('a scope with no android component runs nothing', async () => {
    const root = project();
    const f = fakeRunner(root, {});
    expect(await runAndroidRendered(ctx(root, { scope: { all: false, files: ['a.kt'], components: [] } }), { run: f.run, env: CI, runId: 'r1' })).toEqual([]);
    expect(f.calls).toEqual([]);
  });

  it('a module, variant, brand or run id with unusual characters is refused before anything runs', async () => {
    for (const [options, runId, pattern] of [
      [{ module: ':app;rm' }, 'r1', /platforms\.android\.options\.module/],
      [{ variant: 'debug x' }, 'r1', /platforms\.android\.options\.variant/],
      [{}, '../x', /run id/],
    ] as const) {
      const root = project();
      const f = fakeRunner(root, {});
      const out = await runAndroidRendered(ctx(root, { options }), { run: f.run, env: CI, runId });
      expect(out).toHaveLength(1);
      expect(out[0]).toMatchObject({ outcome: 'error', detail: expect.stringMatching(pattern) });
      expect(f.calls).toEqual([]);
    }
    const odd = { ...MATRIX, brands: ['izzy', 'be,ta'], configs: MATRIX.configs.map((c) => (c.config.brand === 'beta' ? { ...c, key: c.key.replace(/^beta\./, 'be,ta.'), config: { ...c.config, brand: 'be,ta' } } : c)) };
    const root = project({ matrix: odd });
    const f = fakeRunner(root, {});
    const out = await runAndroidRendered(ctx(root, { tier: 'nightly' }), { run: f.run, env: CI, runId: 'r1' });
    expect(out).toEqual([expect.objectContaining({ unit: 'android:rendered:matrix', outcome: 'error', detail: expect.stringMatching(/be,ta/) })]);
    expect(f.calls).toEqual([]);
  });

  it('a run id whose folder already exists is refused', async () => {
    const root = project();
    mkdirSync(path.join(root, RENDERED_CACHE, 'r1'), { recursive: true });
    const f = fakeRunner(root, {});
    const out = await runAndroidRendered(ctx(root), { run: f.run, env: LOCAL, runId: 'r1' });
    expect(out.every((u) => u.outcome === 'error' && /already exists/.test(u.detail ?? ''))).toBe(true);
    expect(f.calls).toEqual([]);
  });

  it('on Windows nothing is spawned, and every unit says the checks that run Gradle do not run there', async () => {
    const root = project();
    const f = fakeRunner(root, {});
    const out = await runAndroidRendered(ctx(root), { run: f.run, env: CI, platform: 'win32', runId: 'r1' });
    expect(f.calls).toEqual([]); // not even adb
    expect(out.length).toBe(fullUnits('pr').length * 3);
    for (const u of out) {
      expect(u).toMatchObject({ outcome: 'error', requires: 'ci-environment' });
      expect(u.detail).toContain('the Android checks that run Gradle do not run on Windows in this version');
    }
    expect(existsSync(path.join(root, RENDERED_CACHE))).toBe(false);
  });

  it('on Windows with no spec component, scope.all still answers with an error, never with nothing', async () => {
    const root = project();
    const f = fakeRunner(root, {});
    const out = await runAndroidRendered(ctx(root, { specs: [] }), { run: f.run, env: LOCAL, platform: 'win32', runId: 'r1' });
    expect(out).toEqual([expect.objectContaining({ unit: JVM_UNIT, outcome: 'error', detail: expect.stringContaining('do not run on Windows in this version') })]);
    expect(f.calls).toEqual([]);
  });

  describe('a Gradle run that did not complete is never an empty or an error-free result', () => {
    const errors = (out: CheckUnitResult[]) => out.filter((u) => u.outcome === 'error');
    // test input: a run that rendered nothing, with one screen in the gallery, so the emulator is asked for something (Q09)
    const jvmOk = { units: [], gallery: [['Home', 'default']] as [string, string][] };

    it.each([
      ['fails', { jvmExit: 1 }, /the JVM render run failed: .* exited with 1\./],
      ['times out', { jvmTimedOut: true }, /the JVM render run failed: .* timed out after/],
    ] as const)('screens only, the JVM run %s: one unit for the run, with the failure', async (_name, scenario, detail) => {
      const root = project();
      const f = fakeRunner(root, scenario);
      const out = await runAndroidRendered(ctx(root, { specs: [] }), { run: f.run, env: CI, runId: 'r1' });
      expect(out).toEqual([expect.objectContaining({ unit: JVM_UNIT, outcome: 'error', requires: 'ci-environment', detail: expect.stringMatching(detail) })]);
    });

    it.each([
      ['fails', { emuExit: 1 }, /the emulator accessibility run failed: .* exited with 1\./],
      ['times out', { emuTimedOut: true }, /the emulator accessibility run failed: .* timed out after/],
    ] as const)('screens only, the emulator run %s: every unit it was asked for carries the failure', async (_name, scenario, detail) => {
      const root = project();
      const f = fakeRunner(root, { jvm: jvmOk, ...scenario });
      const out = await runAndroidRendered(ctx(root, { specs: [] }), { run: f.run, env: CI, runId: 'r1' });
      expect(f.calls.some((c) => c.args.some((a) => a.includes(':connected')))).toBe(true);
      expect(errors(out)).toHaveLength(selected(MATRIX, 'pr').length); // one a11y unit per configuration of the screen
      for (const u of errors(out)) expect(u).toMatchObject({ requires: 'ci-environment', detail: expect.stringMatching(detail) });
    });

    // the test class's teardown fails after the last unit wrote its file: Gradle exits 1 beside a complete set (review 3, finding 3)
    it.each([
      ['fails', { code: 1, timedOut: false }, /the emulator accessibility run failed: .* exited with 1\.[\s\S]*There were failing tests/],
      ['times out', { code: null, timedOut: true }, /the emulator accessibility run failed: .* timed out after/],
    ] as const)('a complete set of unit files is never a pass when the emulator run then %s', async (_name, emuEnds, detail) => {
      const units = fullUnits('pr');
      const a11y = async (scenario: Scenario) => {
        const root = project();
        const f = fakeRunner(root, { jvm: { units, gallery: galleryOf() }, emu: { units }, ...scenario });
        return (await runAndroidRendered(ctx(root), { run: f.run, env: CI, runId: 'r1' })).filter((u) => u.unit.endsWith('#a11y'));
      };
      const [clean, failed] = await Promise.all([a11y({}), a11y({ emuEnds })]);
      expect(new Set(clean.map((u) => u.outcome))).toEqual(new Set(['pass'])); // the same files, but for how the run ended
      expect(failed.map((u) => u.unit)).toEqual(clean.map((u) => u.unit));
      for (const u of failed) expect(u).toMatchObject({ outcome: 'error', requires: 'ci-environment', detail: expect.stringMatching(detail) });
    });

    it('whenever the stage started Gradle and the run did not complete, the result holds an error unit', async () => {
      const runs: [string, Scenario, boolean][] = [
        ['JVM exit', { jvmExit: 1 }, true],
        ['JVM could not start', { jvmExit: null }, true],
        ['JVM timeout', { jvmTimedOut: true }, true],
        ['JVM wrote no plan', {}, true],
        ['emulator exit', { jvm: jvmOk, emuExit: 1 }, false],
        ['emulator timeout', { jvm: jvmOk, emuTimedOut: true }, false],
        ['emulator wrote no plan', { jvm: jvmOk }, false],
      ];
      for (const [name, scenario, isJvm] of runs) {
        // with no spec unit, and with spec units beside it that the gallery does not list (all gaps)
        for (const specs of [[], [BUTTON]]) {
          for (const env of isJvm ? [CI, LOCAL] : [CI]) { // outside CI the emulator run is never started
            const root = project();
            const f = fakeRunner(root, scenario);
            const out = await runAndroidRendered(ctx(root, { specs }), { run: f.run, env, runId: 'r1' });
            expect(errors(out).length, `${name}, ${specs.length} specs`).toBeGreaterThan(0);
            expect(new Set(out.map((u) => u.unit)).size, name).toBe(out.length); // one result per unit id
          }
        }
      }
    });

    it('a run that left no plan and a file izzy-ds does not believe is still one unit', async () => {
      const root = project();
      const f = fakeRunner(root, { jvm: { units: [], gallery: [], skipPlanned: true, extra: (dir) => { mkdirSync(dir, { recursive: true }); writeFileSync(path.join(dir, 'x.json'), '{'); } } }); // test input
      const out = await runAndroidRendered(ctx(root, { specs: [] }), { run: f.run, env: LOCAL, runId: 'r1' });
      expect(out).toHaveLength(1);
      expect(out[0]).toMatchObject({ unit: JVM_UNIT, outcome: 'error' });
      expect(out[0]!.detail).toContain('the test task did not run for this run id');
      expect(out[0]!.detail).toContain('files izzy-ds does not believe');
    });

    it('a run folder that cannot be made is an error with screens only too', async () => {
      const root = project();
      mkdirSync(path.join(root, RENDERED_CACHE, 'r1'), { recursive: true });
      const f = fakeRunner(root, {});
      const out = await runAndroidRendered(ctx(root, { specs: [] }), { run: f.run, env: LOCAL, runId: 'r1' });
      expect(out).toEqual([expect.objectContaining({ unit: JVM_UNIT, outcome: 'error', detail: expect.stringMatching(/already exists/) })]);
      expect(f.calls).toEqual([]);
    });
  });

  describe('run folders of stopped runs', () => {
    // a real process that has ended and been reaped, so its id names no running process
    const gonePid = () => spawnSync(process.execPath, ['-e', '']).pid;
    const folder = (dir: string) => {
      mkdirSync(dir, { recursive: true });
      writeFileSync(path.join(dir, 'planned-0001.json'), '{}'); // test input
    };
    const check = async (root: string) => {
      const f = fakeRunner(root, { jvm: { units: fullUnits('pr'), gallery: galleryOf() } });
      await runAndroidRendered(ctx(root), { run: f.run, env: LOCAL });
      expect(f.calls).toHaveLength(1);
    };

    it("removes this host's folders whose process is gone, and no other entry", async () => {
      const root = project();
      const cache = path.join(root, RENDERED_CACHE);
      const gone = newRunId(undefined, gonePid());
      const live = newRunId(undefined, process.ppid);
      const mine = newRunId();
      const otherHost = newRunId('another-host.example', gonePid()); // test input: not this machine's name
      for (const n of [gone, live, mine, otherHost, 'r0']) folder(path.join(cache, n));
      const file = newRunId(undefined, gonePid());
      writeFileSync(path.join(cache, file), 'test input');
      await check(root);
      expect(readdirSync(cache).sort()).toEqual([live, mine, otherHost, 'r0', file].sort());
    });

    // A build process may still be ending when a deadline or a failure ends the stage's run (see gradle.ts).
    it('after a deadline or a failed build nothing is read from the run folder, whatever it holds', async () => {
      for (const failed of [{ code: null, timedOut: true }, { code: 1, timedOut: false }]) {
        const root = project();
        let dir = '';
        const run: Runner = async (_cmd, args) => {
          dir = path.join(arg(args, '-Pizzyds.out')!, arg(args, '-Pizzyds.run')!);
          writeRun(root, dir, path.basename(dir), 'jvm', fullUnits('pr'), undefined, galleryOf()); // a whole, passing run's files
          writeFileSync(path.join(dir, 'half-written.json'), '{"version":'); // test input
          return { stdout: '', stderr: '', cut: [], ...failed };
        };
        const out = await runAndroidRendered(ctx(root), { run, env: LOCAL });
        expect(out.length).toBe(fullUnits('pr').length * 3); // no extra unit about files it did not believe
        expect(out.every((u) => u.outcome === 'error' && /the JVM render run failed/.test(u.detail ?? ''))).toBe(true);
        expect(existsSync(dir)).toBe(false);
      }
    });

    it('a run folder that a late write brings back is swept by a later run, and fails none', async () => {
      const root = project();
      const cache = path.join(root, RENDERED_CACHE);
      const first = newRunId(undefined, gonePid()); // the id of a run whose izzy-ds process has ended since
      const f = fakeRunner(root, { jvmTimedOut: true });
      await runAndroidRendered(ctx(root), { run: f.run, env: LOCAL, runId: first });
      expect(existsSync(path.join(cache, first))).toBe(false);
      folder(path.join(cache, first)); // the last write of the build that outlived the removal
      const next = fakeRunner(root, { jvm: { units: fullUnits('pr'), gallery: galleryOf() } });
      const out = await runAndroidRendered(ctx(root), { run: next.run, env: LOCAL });
      expect(out.filter((u) => u.outcome === 'error')).toEqual([]);
      expect(readdirSync(cache)).toEqual([]);
    });

    it('never follows a link: not one named like a stopped run, not the cache folder itself', async () => {
      const root = project();
      const cache = path.join(root, RENDERED_CACHE);
      const kept = path.join(root, 'kept');
      folder(kept);
      mkdirSync(cache, { recursive: true });
      const link = newRunId(undefined, gonePid());
      symlinkSync(kept, path.join(cache, link));
      await check(root);
      expect(lstatSync(path.join(cache, link)).isSymbolicLink()).toBe(true);
      expect(existsSync(path.join(kept, 'planned-0001.json'))).toBe(true);

      const root2 = project();
      const target = path.join(root2, 'kept');
      const stale = newRunId(undefined, gonePid());
      folder(path.join(target, stale));
      mkdirSync(path.dirname(path.join(root2, RENDERED_CACHE)), { recursive: true });
      symlinkSync(target, path.join(root2, RENDERED_CACHE));
      const f = fakeRunner(root2, {});
      const out = await runAndroidRendered(ctx(root2), { run: f.run, env: LOCAL });
      expect(out.every((u) => u.outcome === 'error' && /the run folder .* can't be made/.test(u.detail ?? ''))).toBe(true); // the stage refuses the link too
      expect(existsSync(path.join(target, stale, 'planned-0001.json'))).toBe(true);
    });
  });

  it('a run id names this host, this process and a random part, however long the host name is', () => {
    const long = newRunId(`${'a'.repeat(253)}.example`, 4_194_304); // test input: the longest host name and a large pid
    expect(long).toMatch(/^[0-9a-f]{8}-4194304-[0-9a-f]{8}$/);
    expect(long).toMatch(RUN_ID);
    expect(newRunId()).not.toBe(newRunId());
  });

  it('the default run id is fresh and valid', async () => {
    const root = project();
    const f = fakeRunner(root, { jvm: { units: fullUnits('pr'), gallery: galleryOf() } });
    await runAndroidRendered(ctx(root), { run: f.run, env: LOCAL });
    expect(arg(f.calls[0]!.args, '-Pizzyds.run')).toMatch(new RegExp(`^[0-9a-f]{8}-${process.pid}-[0-9a-f]{8}$`));
    expect(readdirSync(path.join(root, RENDERED_CACHE))).toEqual([]);
  });

  describe('emulator-engine configs', () => {
    const EMU = { ...MATRIX, configs: MATRIX.configs.map((c) => (PSEUDO.has(c.config.locale) ? { ...c, screenshotEngine: 'emulator' as const } : c)) };
    const jvmUnits = () => fullUnits('pr').filter((u) => !PSEUDO.has(u.key.split('.')[4]!));

    it('outside CI their screenshot units are not-run with requires, never the no-preview gap', async () => {
      const root = project({ matrix: EMU });
      const f = fakeRunner(root, { jvm: { units: jvmUnits(), gallery: galleryOf() } });
      const u = byId(await runAndroidRendered(ctx(root), { run: f.run, env: LOCAL, runId: 'r1' })).get(id('Button', 'disabled', PR_KEY, 'screenshot'))!;
      expect(u).toMatchObject({ outcome: 'not-run', requires: 'ci-environment', detail: 'emulator-only configuration' });
    });

    it('in CI: pass with a PNG from the emulator, error when it planned one and wrote no result', async () => {
      const root = project({ matrix: EMU });
      const emu = fullUnits('pr').filter((u) => !(u.state === 'disabled' && u.key === PR_KEY));
      const f = fakeRunner(root, { jvm: { units: jvmUnits(), gallery: galleryOf() }, emu: { units: emu, planned: fullUnits('pr') } });
      const out = byId(await runAndroidRendered(ctx(root), { run: f.run, env: CI, runId: 'r1' }));
      expect(out.get(id('Button', 'default', PR_KEY, 'screenshot'))).toMatchObject({ outcome: 'pass', requires: 'ci-environment' });
      expect(out.get(id('Button', 'disabled', PR_KEY, 'screenshot'))).toMatchObject({ outcome: 'error', detail: expect.stringMatching(/planned.*no result/) });
    });
  });
  describe('what is expected comes from the specs and the gallery, never from a result (R04, R05, R13, R14)', () => {
    it('a matrix with a row that is not a configuration is one matrix error, never a throw', async () => {
      const root = project({ matrix: { ...MATRIX, configs: [null as never] } }); // test input
      const f = fakeRunner(root, {});
      const out = await runAndroidRendered(ctx(root), { run: f.run, env: CI, runId: 'r1' });
      expect(out).toEqual([expect.objectContaining({ unit: 'android:rendered:matrix', outcome: 'error' })]);
      expect(f.calls).toEqual([]);
    });

    it('a matrix that selects no configuration at the tier is one matrix error, never an empty result', async () => {
      const root = project({ matrix: { ...MATRIX, configs: MATRIX.configs.map((c) => ({ ...c, tiers: ['nightly' as const] })) } }); // test input
      const f = fakeRunner(root, {});
      const out = await runAndroidRendered(ctx(root), { run: f.run, env: CI, runId: 'r1' });
      expect(out).toEqual([expect.objectContaining({ unit: 'android:rendered:matrix', outcome: 'error', detail: expect.stringMatching(/selects no configuration/) })]);
    });

    it('a planned and passing result for a screen the gallery does not list never passes (scope.all, CI)', async () => {
      const root = project();
      const ghost = selected(MATRIX, 'pr').map((m) => ({ component: 'Ghost', state: 'default', key: m.key }));
      const units = [...fullUnits('pr'), ...ghost];
      const f = fakeRunner(root, { jvm: { units, gallery: galleryOf() }, emu: { units } });
      const out = await runAndroidRendered(ctx(root), { run: f.run, env: CI, runId: 'r1' });
      const ghostUnits = out.filter((u) => u.unit.includes('Ghost'));
      expect(ghostUnits.length).toBeGreaterThan(0);
      expect(ghostUnits.every((u) => u.outcome === 'error')).toBe(true);
    });

    it('a JVM result for an emulator-engine configuration is an error, also when the emulator passes it', async () => {
      const EMU = { ...MATRIX, configs: MATRIX.configs.map((c) => (PSEUDO.has(c.config.locale) ? { ...c, screenshotEngine: 'emulator' as const } : c)) };
      const root = project({ matrix: EMU });
      const f = fakeRunner(root, { jvm: { units: fullUnits('pr'), gallery: galleryOf() }, emu: { units: fullUnits('pr') } });
      const out = byId(await runAndroidRendered(ctx(root), { run: f.run, env: CI, runId: 'r1' }));
      expect(out.get(id('Button', 'disabled', PR_KEY, 'screenshot'))).toMatchObject({ outcome: 'error', detail: expect.stringMatching(/JVM run .*not asked/) });
    });

    it('an emulator result for a state the gallery does not list is an error, not the no-gallery gap', async () => {
      const root = project();
      const f = fakeRunner(root, { jvm: { units: fullUnits('pr'), gallery: [['Button', 'default']] }, emu: { units: fullUnits('pr') } });
      const out = byId(await runAndroidRendered(ctx(root), { run: f.run, env: CI, runId: 'r1' }));
      expect(out.get(id('Button', 'disabled', PR_KEY, 'a11y'))).toMatchObject({ outcome: 'error', detail: expect.stringMatching(/emulator run .*not asked/) });
    });

    it('a completed JVM run without its gallery manifest is a run error, also with screens only and nothing planned', async () => {
      const root = project();
      const f = fakeRunner(root, { jvm: { units: [] } });
      const out = await runAndroidRendered(ctx(root, { specs: [] }), { run: f.run, env: CI, runId: 'r1' });
      expect(out).toContainEqual(expect.objectContaining({ unit: JVM_UNIT, outcome: 'error', detail: expect.stringMatching(/gallery-\*\.json/) }));
    });

    it('an explicit empty gallery with screens only is valid: no unit fails for it', async () => {
      const root = project();
      const f = fakeRunner(root, { jvm: { units: [], gallery: [] } });
      const out = await runAndroidRendered(ctx(root, { specs: [] }), { run: f.run, env: LOCAL, runId: 'r1' });
      expect(out.filter((u) => u.outcome === 'error')).toEqual([]);
    });

    it('in CI with an empty gallery nothing is asked of the emulator: no adb, no connected run, no emulator error (Q09)', async () => {
      const devices = 'List of devices attached\n\n'; // adb's listing with no device
      for (const specs of [[], [BUTTON]]) {
        const root = project();
        const units = specs.length === 0 ? [] : fullUnits('pr');
        const f = fakeRunner(root, { jvm: { units, gallery: [] }, devices });
        const out = await runAndroidRendered(ctx(root, { specs }), { run: f.run, env: CI, runId: 'r1' });
        expect(f.calls.map((c) => c.args.find((a) => a.includes(':'))?.split(':').pop())).toEqual(['compareRoborazziDebug']);
        expect(out.filter((u) => u.outcome === 'error')).toEqual([]);
        expect(out.filter((u) => u.outcome === 'pass')).toHaveLength(units.length * 2); // the JVM's: screenshot and contrast
      }
    });

    it('a plan that leaves out one configuration of a preview it rendered is an error, not the no-preview gap', async () => {
      const root = project();
      const units = fullUnits('pr').filter((u) => !(u.state === 'disabled' && u.key === PR_KEY));
      const f = fakeRunner(root, { jvm: { units, gallery: galleryOf() }, emu: { units: fullUnits('pr') } });
      const out = byId(await runAndroidRendered(ctx(root), { run: f.run, env: CI, runId: 'r1' }));
      expect(out.get(id('Button', 'disabled', PR_KEY, 'screenshot'))).toMatchObject({ outcome: 'error', detail: expect.stringMatching(/left out/) });
    });
  });
  describe('what a pass needs (R01, R02, R03)', () => {
    const one = (over: Partial<RenderUnitResult>, state = 'disabled') => fullUnits('pr').map((u) => (u.state === state && u.key === PR_KEY ? { ...u, over } : u));
    const shotPath = `shots/Button/disabled/${PR_KEY}.png`;

    it('an a11y result with no check run is an error; suppressed-only is not-run; a completed clean run passes', async () => {
      const cases: [Partial<RenderUnitResult>, Record<string, unknown>][] = [
        [{ a11y: [], a11yChecksRun: 0 }, { outcome: 'error', detail: expect.stringMatching(/ran no check/) }],
        [{ a11y: [], a11yCompleted: false }, { outcome: 'error', detail: expect.stringMatching(/did not complete/) }],
        [{ a11y: [{ check: 'TouchTargetSizeCheck', type: 'SUPPRESSED', id: 3, element: 'ds.button', elementOrAncestorNotEnabled: false, elementAgainstScrollableEdge: false, elementFullSize: null, ...NAMELESS_ELEMENT, message: 'test input' }] }, { outcome: 'not-run', requires: 'ci-environment', detail: expect.stringMatching(/suppressed/) }],
        [{ a11y: [], a11yCompleted: true, a11yChecksRun: 7 }, { outcome: 'pass' }],
      ];
      for (const [over, want] of cases) {
        const root = project();
        const f = fakeRunner(root, { jvm: { units: fullUnits('pr'), gallery: galleryOf() }, emu: { units: one(over) } });
        const out = byId(await runAndroidRendered(ctx(root), { run: f.run, env: CI, runId: 'r1' }));
        expect(out.get(id('Button', 'disabled', PR_KEY, 'a11y'))).toMatchObject(want);
      }
    });

    it('a zero-byte, plain-text or truncated screenshot is an error on both engines', async () => {
      const EMU = { ...MATRIX, configs: MATRIX.configs.map((c) => (c.key === PR_KEY ? { ...c, screenshotEngine: 'emulator' as const } : c)) };
      for (const bytes of [Buffer.alloc(0), Buffer.from('png\n'), PNG.subarray(0, 40)]) { // test inputs
        for (const engine of ['jvm', 'emulator'] as const) {
          const root = project({ matrix: engine === 'jvm' ? MATRIX : EMU });
          const extra = (dir: string) => writeFileSync(path.join(dir, shotPath), bytes);
          const jvmUnits = engine === 'jvm' ? fullUnits('pr') : fullUnits('pr').filter((u) => u.key !== PR_KEY);
          const f = fakeRunner(root, { jvm: { units: jvmUnits, gallery: galleryOf(), ...(engine === 'jvm' ? { extra } : {}) }, emu: { units: fullUnits('pr') }, ...(engine === 'emulator' ? { emuExtra: extra } : {}) });
          const out = byId(await runAndroidRendered(ctx(root), { run: f.run, env: CI, runId: 'r1', copyAgain: { ...COPY_AGAIN, pauseMs: 0 } }));
          expect(out.get(id('Button', 'disabled', PR_KEY, 'screenshot'))).toMatchObject({ outcome: 'error', detail: expect.stringMatching(/not a PNG/) });
        }
      }
    });

    it('unchanged passes only with a golden that exists inside the repository', async () => {
      const root0 = project();
      const outside = path.join(path.dirname(root0), `outside-${path.basename(root0)}.png`);
      writeFileSync(outside, PNG); // test input: a real file outside the repository
      const cases: [ReturnType<typeof robo>, RegExp][] = [
        [robo('unchanged'), /no golden/],
        [robo('unchanged', null, { golden: 'src/test/screenshots/missing.png', actual: 'a.png', compare: 'c.png' }), /missing/],
        [robo('unchanged', null, { golden: outside, actual: 'a.png', compare: 'c.png' }), /outside the repository/],
        [robo('added', null, { golden: outside.replace(/\.png$/, '-new.png'), actual: 'a.png', compare: 'c.png' }), /outside the repository/],
        [robo('changed', 2, { golden: 'src/test/screenshots/Button.disabled.png', actual: '../../elsewhere/a.png', compare: 'c.png' }), /outside the repository/],
      ];
      for (const [verdict, why] of cases) {
        const root = project();
        const f = fakeRunner(root, { jvm: { units: one({ screenshot: { path: shotPath, roborazzi: verdict } }), gallery: galleryOf() }, emu: { units: fullUnits('pr') } });
        const out = byId(await runAndroidRendered(ctx(root), { run: f.run, env: CI, runId: 'r1' }));
        expect(out.get(id('Button', 'disabled', PR_KEY, 'screenshot'))).toMatchObject({ outcome: 'error', detail: expect.stringMatching(why) });
      }
    });

    it('added with its golden missing inside the repository is the missing-golden finding', async () => {
      const root = project();
      const verdict = robo('added', null, { golden: 'src/test/screenshots/new.png', actual: 'a.png', compare: 'c.png' });
      const f = fakeRunner(root, { jvm: { units: one({ screenshot: { path: shotPath, roborazzi: verdict } }), gallery: galleryOf() }, emu: { units: fullUnits('pr') } });
      const out = byId(await runAndroidRendered(ctx(root), { run: f.run, env: CI, runId: 'r1' }));
      expect(out.get(id('Button', 'disabled', PR_KEY, 'screenshot'))?.findings[0]?.rule).toBe('android/screenshot-missing-golden');
    });
  });
  it('a repository reached through a link, on its first run: a missing golden is the missing-golden finding (Q08)', async () => {
    const real = realpathSync(project());
    const linked = path.join(tempDir('izzy-android-linked-'), 'linked');
    symlinkSync(real, linked); // test input: another spelling of the repository root; Gradle reports the real one
    const golden = path.join(real, 'app/src/test/screenshots/none/first.png');
    const units = fullUnits('pr').map((u) => ({ ...u, over: { screenshot: { path: `shots/${u.component}/${u.state}/${u.key}.png`, roborazzi: { ...robo('added'), golden } } } }));
    const f = fakeRunner(real, { jvm: { units, gallery: galleryOf() }, emu: { units: fullUnits('pr') } });
    const out = byId(await runAndroidRendered(ctx(linked), { run: f.run, env: CI, runId: 'r1' }));
    expect(out.get(id('Button', 'disabled', PR_KEY, 'screenshot'))).toMatchObject({ outcome: 'fail', findings: [{ rule: 'android/screenshot-missing-golden' }] });
  });

  describe('a bad file or identity costs its own answer, never every unit (Q11, Q12)', () => {
    it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('a capture that cannot be read is that screenshot\'s error', async () => {
      const root = project();
      const units = fullUnits('pr');
      const extra = (dir: string) => chmodSync(path.join(dir, `shots/Button/disabled/${PR_KEY}.png`), 0o000);
      const f = fakeRunner(root, { jvm: { units, gallery: galleryOf(), extra }, emu: { units } });
      const out = await runAndroidRendered(ctx(root), { run: f.run, env: CI, runId: 'r1' });
      expect(out.filter((u) => u.outcome !== 'pass')).toEqual([expect.objectContaining({ unit: id('Button', 'disabled', PR_KEY, 'screenshot'), outcome: 'error', detail: expect.stringMatching(/EACCES/) })]);
    });

    it.each([['a lone surrogate', '\uD800'], ['NUL', 'a\u0000b']])('%s in a gallery state, a planned state or a result is an error, not a throw', async (_name, state) => {
      const root = project();
      const odd = { component: 'Home', state, key: PR_KEY }; // test input: a screen without a spec
      for (const jvm of [
        { units: fullUnits('pr'), gallery: [...galleryOf(), ['Home', state] as [string, string]] },
        { units: fullUnits('pr'), planned: [...fullUnits('pr'), odd], gallery: galleryOf() },
        // the odd state is only in the result's JSON: the capture's own file path can't hold NUL
        { units: [...fullUnits('pr'), { component: 'Button', state: 'odd', key: PR_KEY, over: { state } }], planned: fullUnits('pr'), gallery: galleryOf() },
      ]) {
        const f = fakeRunner(root, { jvm });
        const out = await runAndroidRendered(ctx(root), { run: f.run, env: LOCAL });
        expect(out.find((u) => u.unit === JVM_UNIT)).toMatchObject({ outcome: 'error' });
      }
    });

    it.each([['a lone surrogate', '\uD800'], ['NUL', 'a\u0000b']])('%s in a matrix key or brand is one matrix error', async (_name, bad) => {
      // a locale the key names too, so the matrix loader takes it: only the identity rule refuses it
      const named = (c: MatrixConfig) => ({ ...c, key: `${c.key}${bad}`, config: { ...c.config, locale: `${c.config.locale}${bad}` } });
      for (const over of [named, (c: MatrixConfig) => ({ ...c, key: `${c.key}${bad}` }), (c: MatrixConfig) => ({ ...c, config: { ...c.config, brand: `izzy${bad}` } })]) {
        const root = project({ matrix: { ...MATRIX, configs: MATRIX.configs.map((c) => (c.key === PR_KEY ? over(c) : c)) } });
        const f = fakeRunner(root, {});
        const out = await runAndroidRendered(ctx(root), { run: f.run, env: CI, runId: 'r1' });
        expect(out).toEqual([expect.objectContaining({ unit: MATRIX_UNIT, outcome: 'error' })]);
        expect(f.calls).toEqual([]);
      }
    });
  });

  it('an unchanged golden inside the run folder, the capture itself or a link to it, is an error (Q04)', async () => {
    for (const linked of [false, true]) {
      const root = project();
      const capture = path.join(root, RENDERED_CACHE, 'r1', `shots/Button/disabled/${PR_KEY}.png`);
      const golden = linked ? path.join(root, 'app/golden-link.png') : capture;
      if (linked) symlinkSync(capture, golden);
      const units = fullUnits('pr').map((u) => (u.state === 'disabled' && u.key === PR_KEY
        ? { ...u, over: { screenshot: { path: `shots/Button/disabled/${PR_KEY}.png`, roborazzi: { ...robo('unchanged'), golden } } } }
        : u));
      const f = fakeRunner(root, { jvm: { units, gallery: galleryOf() }, emu: { units: fullUnits('pr') } });
      const out = byId(await runAndroidRendered(ctx(root), { run: f.run, env: CI, runId: 'r1' }));
      expect(out.get(id('Button', 'disabled', PR_KEY, 'screenshot'))).toMatchObject({ outcome: 'error', detail: expect.stringMatching(/golden .* inside the run folder/) });
    }
  });

  describe('whose files these are (R12, R07)', () => {
    it("a file this run wrote is believed whatever its modification time", async () => {
      const root = project();
      const back = new Date(Date.now() - 3_600_000); // test input: the clock stepped back an hour
      const extra = (dir: string) => {
        const walk = (d: string): void => {
          for (const e of readdirSync(d, { withFileTypes: true })) {
            const f = path.join(d, e.name);
            if (e.isDirectory()) walk(f);
            else utimesSync(f, back, back);
          }
        };
        walk(dir);
      };
      const f = fakeRunner(root, { jvm: { units: fullUnits('pr'), gallery: galleryOf(), extra }, emu: { units: fullUnits('pr') } });
      const out = await runAndroidRendered(ctx(root), { run: f.run, env: CI, runId: 'r1' });
      expect(out.every((u) => u.outcome === 'pass')).toBe(true);
    });

    it('a run folder replaced by a link after Gradle is not read, not removed, and both are reported', async () => {
      const root = project();
      const extra = (dir: string) => {
        renameSync(dir, `${dir}-moved`); // test input: a full, passing run's files, now reached through a link
        symlinkSync(`${dir}-moved`, dir);
      };
      const f = fakeRunner(root, { jvm: { units: fullUnits('pr'), gallery: galleryOf(), extra }, emu: { units: fullUnits('pr') } });
      const out = await runAndroidRendered(ctx(root), { run: f.run, env: CI, runId: 'r1' });
      expect(out.some((u) => u.outcome === 'pass')).toBe(false);
      expect(out.find((u) => u.unit === id('Button', 'default', PR_KEY, 'screenshot'))?.detail).toMatch(/no longer the folder this run made/);
      expect(out).toContainEqual(expect.objectContaining({ unit: RUN_FOLDER_UNIT, outcome: 'error', detail: expect.stringMatching(/left in place/) }));
      expect(lstatSync(path.join(root, RENDERED_CACHE, 'r1')).isSymbolicLink()).toBe(true);
    });

    it.each([['succeeds', {}], ['fails', { emuExit: 1 }]])('a run folder replaced during an emulator run that %s: no JVM file is used (Q07)', async (_name, scenario) => {
      const root = project();
      const units = fullUnits('pr');
      const onConnected = (runDir: string) => {
        renameSync(runDir, `${runDir}-before`);
        cpSync(`${runDir}-before`, runDir, { recursive: true }); // test input: another folder with the same files
      };
      const f = fakeRunner(root, { jvm: { units, gallery: galleryOf() }, emu: { units }, onConnected, ...scenario });
      const out = await runAndroidRendered(ctx(root), { run: f.run, env: CI, runId: 'r1' });
      expect(out.filter((u) => u.outcome === 'pass')).toEqual([]);
      expect(byId(out).get(id('Button', 'disabled', PR_KEY, 'screenshot'))).toMatchObject({ outcome: 'error', detail: expect.stringMatching(/no longer the folder this run made/) });
      expect(byId(out).get(RUN_FOLDER_UNIT)).toMatchObject({ outcome: 'error' });
    });

    it.skipIf(process.platform === 'win32')('a run folder that cannot be removed is an error unit beside the run\'s units', async () => {
      const root = project();
      let locked = '';
      const extra = (dir: string) => {
        locked = path.join(dir, 'locked');
        mkdirSync(path.join(locked, 'inner'), { recursive: true });
        writeFileSync(path.join(locked, 'inner', 'x.txt'), 'test input');
        chmodSync(locked, 0o500); // its entries can't be removed
      };
      const f = fakeRunner(root, { jvm: { units: fullUnits('pr'), gallery: galleryOf(), extra }, emu: { units: fullUnits('pr') } });
      try {
        const out = await runAndroidRendered(ctx(root), { run: f.run, env: CI, runId: 'r1' });
        expect(out.find((u) => u.unit === id('Button', 'default', PR_KEY, 'screenshot'))?.outcome).toBe('pass');
        expect(out).toContainEqual(expect.objectContaining({ unit: RUN_FOLDER_UNIT, outcome: 'error', detail: expect.stringMatching(/can't be removed/) }));
      } finally {
        chmodSync(locked, 0o700);
      }
    });
  });
  describe('where the module lives comes from the run record, never from its path (R15, R06)', () => {
    it('a remapped nested module with a moved build folder: its emulator output is found through the record', async () => {
      const root = project();
      const rec = { module: ':feature:app', projectDir: 'mobile/app', buildDir: 'mobile/app/out' }; // test input
      const f = fakeRunner(root, { jvm: { units: fullUnits('pr'), gallery: galleryOf() }, emu: { units: fullUnits('pr') }, record: rec });
      const out = await runAndroidRendered(ctx(root, { options: { module: ':feature:app' } }), { run: f.run, env: CI, runId: 'r1' });
      expect(out.filter((u) => u.outcome !== 'pass')).toEqual([]);
      expect(f.calls.flatMap((c) => c.args.filter((a) => a.startsWith('-Pizzyds.record=')))).toEqual(
        ['-Pizzyds.record=:feature:app:izzyDsRunRecordDebugUnitTest', '-Pizzyds.record=:feature:app:izzyDsRunRecordDebugAndroidTest'],
      );
    });

    for (const [name, s] of [
      ['a completed run', {}],
      ['a failed run', { jvmExit: 1 }],
    ] as const) {
      it(`${name} without the record says the plugin may be missing or the kit older than the CLI`, async () => {
        const root = project();
        const f = fakeRunner(root, { jvm: { units: fullUnits('pr'), gallery: galleryOf() }, record: null, ...s });
        const out = await runAndroidRendered(ctx(root), { run: f.run, env: CI, runId: 'r1' });
        expect(out.length).toBeGreaterThan(0);
        expect(out.every((u) => u.outcome === 'error' && /may not apply agency\.izzy\.ds\.android, or the installed kit is older than the CLI/.test(u.detail!))).toBe(true);
      });
    }

    it('a record of another module, or with a build folder outside the repository, is an error', async () => {
      for (const rec of [{ module: ':other' }, { buildDir: '../elsewhere/build' }]) { // test inputs
        const root = project();
        const f = fakeRunner(root, { jvm: { units: fullUnits('pr'), gallery: galleryOf() }, emu: { units: fullUnits('pr') }, record: rec });
        const out = await runAndroidRendered(ctx(root), { run: f.run, env: CI, runId: 'r1' });
        expect(out.some((u) => u.outcome === 'pass')).toBe(false);
        expect(out[0]!.detail).toMatch(/names the module :other|build folder .* not a folder inside the repository/);
      }
    });

    it('an emulator run that writes no record of its own is an emulator error, though the JVM run wrote one', async () => {
      const root = project();
      const f = fakeRunner(root, { jvm: { units: fullUnits('pr'), gallery: galleryOf() }, emu: { units: fullUnits('pr') }, emuRecord: null });
      const out = byId(await runAndroidRendered(ctx(root), { run: f.run, env: CI, runId: 'r1' }));
      expect(out.get(id('Button', 'default', PR_KEY, 'a11y'))).toMatchObject({ outcome: 'error', detail: expect.stringMatching(/wrote no .*module\.json/) });
      expect(out.get(id('Button', 'default', PR_KEY, 'screenshot'))?.outcome).toBe('pass');
    });

    it("an earlier variant's answers with this run id are never read", async () => {
      const root = project();
      const f = fakeRunner(root, {
        jvm: { units: fullUnits('pr'), gallery: galleryOf() }, emu: { units: [], planned: fullUnits('pr') },
        emuExtra: (dir, run) => writeRun(root, dir.replace('debugAndroidTest', 'releaseAndroidTest'), run, 'emulator', fullUnits('pr'), undefined),
      });
      const out = byId(await runAndroidRendered(ctx(root), { run: f.run, env: CI, runId: 'r1' }));
      expect(out.get(id('Button', 'default', PR_KEY, 'a11y'))).toMatchObject({ outcome: 'error', detail: expect.stringMatching(/planned.*no result/) });
    });

    it('two device folders holding this run are an emulator error', async () => {
      const root = project();
      const f = fakeRunner(root, {
        jvm: { units: fullUnits('pr'), gallery: galleryOf() }, emu: { units: fullUnits('pr') },
        emuExtra: (dir, run) => writeRun(root, dir.replace('emulator-5554', 'Pixel_9_API_35'), run, 'emulator', fullUnits('pr'), undefined),
      });
      const out = byId(await runAndroidRendered(ctx(root), { run: f.run, env: CI, runId: 'r1' }));
      expect(out.get(id('Button', 'default', PR_KEY, 'a11y'))).toMatchObject({ outcome: 'error', detail: expect.stringMatching(/2 device folders/) });
    });
  });
});

// Issue #173. The core turns a `fail` unit whose findings are all excepted into `pass`, so a unit with another reason not
// to pass must not be a `fail` by its findings alone. Each case goes through runCheck, with a spec's own exception.
describe('a rendered finding a spec excepts (#173)', () => {
  const UNIT = id('Button', 'default', PR_KEY, 'a11y');
  const SHOT = id('Button', 'default', PR_KEY, 'screenshot');
  // test input: one too small target, as ATF reports it
  const SMALL: AtfResult = { check: 'TouchTargetSizeCheck', type: 'ERROR', id: 3, element: 'open-link', elementOrAncestorNotEnabled: false, elementAgainstScrollableEdge: false, elementFullSize: null, ...NAMELESS_ELEMENT, message: 'test input: 30dp x 30dp', elementName: { name: 'open-link', count: 1 }, elementKind: 'name', elementPlace: 1, elementWindow: 1, elementUnplaced: null };
  const UNDONE: AtfResult = { ...SMALL, elementName: null, elementPlace: null, check: 'TextContrastCheck', type: 'NOT_RUN', id: 9, element: 'class:android.view.View#5', elementKind: 'class', message: 'test input: no capture' };
  const UNREAD: AtfResult = { ...UNDONE, check: 'WindowNotRead', id: 0, element: 'window 2', elementPlace: null, elementWindow: 2 };
  const units = fullUnits('pr');
  const isIt = (u: Unit) => u.state === 'default' && u.key === PR_KEY;
  const having = (over: Partial<RenderUnitResult>) => units.map((u) => (isIt(u) ? { ...u, over } : u));
  /** Both runs whole; the emulator's result of the unit is [over]. */
  const scene = (over: Partial<RenderUnitResult> = { a11y: [SMALL] }, more: Partial<Scenario> = {}): Scenario => ({ jvm: { units, gallery: galleryOf() }, emu: { units: having(over) }, ...more });

  const entry = (rule: string, elements: string) => [
    'rendered-exceptions: # test input', '  - platform: android', `    rule: ${rule}`, '    states: [default, disabled]', '    configurations: all', `    elements: ${elements}`,
    "    reason: 'IZZY (2026-12-24): test input'", '    evidence: [https://example.com/test-input]',
  ];
  async function check(s: Scenario, exception: string[] = entry('android/a11y.TouchTargetSizeCheck', 'all'), how: { env?: NodeJS.ProcessEnv; deps?: Partial<Parameters<typeof runAndroidRendered>[1]>; opts?: Parameters<typeof ctx>[1]; baseline?: Baseline; policy?: object } = {}) {
    const project_ = project();
    const rendered = await runAndroidRendered(ctx(project_, how.opts), { run: fakeRunner(project_, s).run, env: how.env ?? CI, runId: 'r1', ...how.deps });
    const button = readFileSync('test/fixtures/specs/components/button.md', 'utf8').replace(/^states: .*$/m, 'states: [default, disabled]');
    const root = await makeRepo({
      '.izzy-ds/config.json': JSON.stringify({
        version: 1, role: 'both', prefix: 'izzy', sourceLocale: 'en', locales: ['en'], a11yLevel: 'AA', core: { level: 'observe' },
        platforms: { android: { level: 'strict', source: ['app/**/*.kt'], ...how.policy } }, outputs: ['android'],
      }),
      'tokens-dist/registry.json': JSON.stringify(testRegistry(['color.action.primary', 'space.inline.md'])),
      'specs/components/button.md': button.replace(/^fixtures: /m, [...exception, 'fixtures: '].join('\n')),
    });
    if (how.baseline !== undefined) await saveBaseline(root, how.baseline);
    const adapter: Adapter = { ...stubAdapter('android', { run: (stage) => (stage === 'rendered' ? rendered : []) }), renderedExceptionRules: androidAdapter.renderedExceptionRules! };
    const report = await runCheck({ root, tier: 'pr', scope: { all: true }, stages: ['rendered'] }, {
      readOnly: true, builds: true, host: 'linux', env: {}, deps: { adapters: [adapter], coreChecks: [], compat: { izzyDs: '0.0.0', tools: {} } },
    });
    const unit = (u: string) => report.results.find((x) => x.unit === u)!;
    return { report, unit, root, text: formatHuman(report), before: byId(rendered) };
  }

  it('passes when the excepted finding was its only reason to fail', async () => {
    const { report, unit, before } = await check(scene());
    expect(before.get(UNIT)!.outcome).toBe('fail');
    expect(unit(UNIT)).toMatchObject({ outcome: 'pass', findings: [] });
    expect(report.suppressions.map((f) => [f.rule, f.render?.element])).toEqual([['android/a11y.TouchTargetSizeCheck', 'open-link']]);
    expect(report.exceptions).toEqual([expect.objectContaining({ status: 'matched' })]);
  });

  it("a failing unit's warnings are advice whose words hold beside its failure", async () => {
    const { text } = await check(scene({ a11y: [SMALL, { ...SMALL, type: 'WARNING', element: 'class:android.view.View#6', elementKind: 'class', elementName: null }] }), entry('android/a11y.TouchTargetSizeCheck', '[nothing]'), { opts: { options: { a11yFailOn: 'error' } } });
    expect(text).toMatch(/^FAIL +android\/a11y\.TouchTargetSizeCheck/m);
    const advice = text.split('\n').filter((l) => l.startsWith('ADVICE') && l.includes(UNIT));
    expect(advice).toEqual([expect.stringContaining('1 accessibility warning below the threshold (1 TouchTargetSizeCheck): platforms.android.options.a11yFailOn "error" makes no finding of a warning, "warning" does')]);
    expect(advice[0]).not.toMatch(/pass/); // the unit fails
  });

  it.each([['in CI', CI], ["on a developer's machine", LOCAL]])('%s a measured text that is too weak can be excepted by its name (#167)', async (_where, env) => {
    const CONTRAST = id('Button', 'default', PR_KEY, 'contrast');
    const weak = { ...MEASURED.texts[0]!, ratio: 3, elementName: { name: 'open-link', count: 1, texts: 1 } };
    const other = { ...weak, text: 'Other', element: 'row at 1,2 (3x4 px)', elementName: { name: 'row', count: 1, texts: 2 } };
    const drawn = (...texts: MeasuredText[]) => scene({}, { jvm: { units: having({ textContrast: { ...MEASURED, texts } }), gallery: galleryOf() } });
    const alone = await check(drawn(weak), entry('android/text-contrast', '[open-link]'), { env });
    expect(alone.before.get(CONTRAST)!.outcome).toBe('fail');
    expect(alone.unit(CONTRAST)).toMatchObject({ outcome: 'pass', findings: [] });
    const both = await check(drawn(weak, other), entry('android/text-contrast', '[open-link, row]'), { env });
    expect(both.unit(CONTRAST)).toMatchObject({ outcome: 'fail', findings: [{ render: { element: other.element } }] });
    expect(both.text).toMatch(/^FAIL .*no exception can name this element: 2 texts of the screen go by the name row; give this text a Modifier\.testTag of its own/m);
    expect((await check(drawn(weak, other), entry('android/text-contrast', 'all'), { env })).unit(CONTRAST).outcome).toBe('pass');
  });

  const twice = (dir: string) => cpSync(path.join(dir, resultFile('Button', 'default', PR_KEY)), path.join(dir, 'results/again.json'));
  const limits = { ...RUN_LIMITS };
  // set while the emulator runs: the JVM's files are read by then, and of its own only the plan and a few more
  const cut = (runDir: string) => { limits.entries = readdirSync(runDir, { recursive: true }).length + 3; };
  it.each<{ why: string; s: Scenario; says: RegExp; kept: boolean; deps?: Partial<Parameters<typeof runAndroidRendered>[1]> }>([
    { why: 'a check that could not be done', s: scene({ a11y: [UNDONE, SMALL] }), says: /NOT_RUN for TextContrastCheck 9/, kept: true },
    { why: 'a window ATF could not read', s: scene({ a11y: [SMALL, UNREAD], a11yCompleted: false }), says: /window 2 could not be read/, kept: true },
    { why: 'an ATF run that did not complete', s: scene({ a11y: [SMALL], a11yCompleted: false }), says: /ATF did not complete/, kept: true },
    { why: 'no check run', s: scene({ a11y: [SMALL], a11yChecksRun: 0 }), says: /ATF ran no check/, kept: true },
    { why: 'a capture that failed after the audit', s: scene({ a11y: [SMALL], error: 'test input: no capture' }), says: /rendering failed: test input/, kept: true },
    { why: 'a pseudo-locale that was not applied', s: scene({ a11y: [SMALL], pseudoApplied: false }), says: /pseudo-locale ar-XB was not applied/, kept: false },
    { why: 'an emulator run that failed after it wrote every result', s: scene(undefined, { emuEnds: { code: 1, timedOut: false } }), says: /emulator accessibility run failed.*exited with 1/, kept: false },
    { why: 'an emulator run that timed out', s: scene(undefined, { emuEnds: { code: null, timedOut: true } }), says: /timed out/, kept: false },
    { why: 'a JVM run that failed', s: scene(undefined, { jvmExit: 1 }), says: /the JVM render run failed/, kept: false },
    { why: 'a planned unit without a result', s: scene(undefined, { emu: { units: units.filter((u) => !isIt(u)), planned: units } }), says: /planned it, but the device holds no result for it/, kept: false, deps: { copyAgain: { ...COPY_AGAIN, pauseMs: 0 } } },
    { why: 'a result nobody planned', s: scene(undefined, { emu: { units: having({ a11y: [SMALL] }), planned: units.filter((u) => !isIt(u)) } }), says: /without planning it/, kept: false },
    { why: 'a second result file for the unit', s: scene(undefined, { emuExtra: twice }), says: /not where the kit writes this unit's result/, kept: false, deps: { copyAgain: { ...COPY_AGAIN, pauseMs: 0 } } },
    { why: 'a run cut by its read budget', s: scene(undefined, { onConnected: cut }), says: /read budget stopped the scan of the emulator run/, kept: false, deps: { limits } },
  ])('never passes with another reason not to: $why', async ({ s, says, kept, deps }) => {
    const { report, unit, text, before } = await check(s, undefined, { ...(deps === undefined ? {} : { deps }) });
    expect(before.get(UNIT)).toMatchObject({ outcome: 'error', detail: expect.stringMatching(new RegExp(says.source, 's')) });
    expect(unit(UNIT)).toMatchObject({ outcome: 'error', findings: [] });
    expect(report.evaluation.exitCode).toBe(2);
    expect(report.suppressions.map((f) => f.rule)).toEqual(kept ? ['android/a11y.TouchTargetSizeCheck'] : []);
    expect(/^SUPPRESS android\/a11y\.TouchTargetSizeCheck /m.test(text)).toBe(kept);
  });

  // issue #258: Gradle's copy from the device loses files and Gradle succeeds
  const lose = (dir: string) => rmSync(path.join(dir, 'results'), { recursive: true });
  const DROPPED: ProcessResult = { code: 1, stdout: '', stderr: 'adb: error: failed to get feature set: device offline', timedOut: false, cut: [] }; // test input
  const clean = () => scene({ a11y: [] }, { lose });

  it('results lost in the copy are copied again, the run passes, and it says so on a line of its own', async () => {
    const { report, text, before } = await check(clean(), []);
    expect(before.get(UNIT)!.outcome).toBe('pass');
    expect(report.evaluation.exitCode).toBe(0);
    const line = text.split('\n').filter((l) => l.startsWith('ADVICE') && l.includes(EMULATOR_UNIT));
    expect(line).toEqual([expect.stringMatching(new RegExp(`lost ${units.length} of ${units.length} results of the emulator run, though Gradle succeeded; izzy-ds copied`))]);
    expect(report.results.find((u) => u.unit === EMULATOR_UNIT)).toMatchObject({ outcome: 'pass', detail: expect.stringContaining('copied the run\'s folder again') });
    // and nothing is said, or asked of the device, when the copy is whole
    const whole = await check(scene({ a11y: [] }), []);
    expect(whole.text).not.toContain(EMULATOR_UNIT);
  });

  describe('what it asks of the device', () => {
    const ran = async (more: Partial<Scenario>) => {
      const root = project();
      const f = fakeRunner(root, scene({ a11y: [] }, more));
      const out = await runAndroidRendered(ctx(root), { run: f.run, env: CI, runId: 'r1' });
      return { out: byId(out), copies: f.calls.filter((c) => c.args[2] === 'pull').length, left: existsSync(path.join(root, RENDERED_CACHE, 'r1')) };
    };
    it('nothing for a whole copy', async () => {
      expect((await ran({})).copies).toBe(0);
    });
    it('nothing for a file that is no planned item: an error of the run, as it is without a second copy', async () => {
      const odd = await ran({ lose: (dir) => writeFileSync(path.join(dir, 'results/odd.json'), '{') });
      expect(odd.copies).toBe(0);
      expect(odd.out.get(EMULATOR_UNIT)).toMatchObject({ outcome: 'error', detail: expect.stringContaining('odd.json: not valid JSON') });
    });
    it('one copy for a result that is cut short, which goes with the run\'s folder', async () => {
      const cut = await ran({ lose: (dir) => {
        const file = path.join(dir, 'results', readdirSync(path.join(dir, 'results')).sort()[0]!);
        writeFileSync(file, readFileSync(file).subarray(0, 100));
      } });
      expect(cut.copies).toBe(1);
      expect(cut.out.get(EMULATOR_UNIT)).toMatchObject({ outcome: 'pass' });
      expect(cut.out.get(UNIT)!.outcome).toBe('pass');
      expect(cut.left).toBe(false);
    });
  });

  it('the line of the copy stands beside an error of the emulator run too', async () => {
    const { before } = await check(scene({ a11y: [] }, { lose, emuExtra: (dir) => writeFileSync(path.join(dir, 'results/odd.json'), '{') }), []);
    expect(before.get(EMULATOR_UNIT)).toMatchObject({ outcome: 'error', detail: expect.stringMatching(/odd\.json: not valid JSON[^]*copied the run's folder again/) });
  });

  it('results that cannot be copied again are a lost copy, said once with the counts, and never an audit that wrote nothing', async () => {
    const { report, before, text } = await check({ ...clean(), pull: DROPPED }, [], { deps: { copyAgain: { ...COPY_AGAIN, pauseMs: 0 } } });
    expect(report.evaluation.exitCode).toBe(2);
    expect(before.get(UNIT)).toMatchObject({ outcome: 'error', detail: expect.stringContaining(`its result did not reach the host; the device has a file of that name, so why is not known (${EMULATOR_UNIT} has the counts`) });
    expect(before.get(EMULATOR_UNIT)!.detail).toMatch(new RegExp(`of ${units.length} planned results 0 can be read and ${units.length} are missing.*device offline.*Of ${units.length} missing results emulator-5554 has a file of that name for ${units.length} `, 's'));
    expect(text.match(/device offline/g)).toHaveLength(1);
    expect(text).not.toMatch(/wrote no result/);
  });

  const RULE = 'android/a11y.TouchTargetSizeCheck';
  // test input: three too small targets with one label. One has a name of its own, one shares its name, one has none
  const TWIN: AtfResult = { ...SMALL, element: 'row', elementName: { name: 'row', count: 3 }, elementPlace: 2 };
  const NAMELESS: AtfResult = { ...SMALL, element: 'class:android.view.View#7', elementKind: 'class', elementName: null, elementPlace: null };

  it('covers the one element it names and nothing else; each other finding says why no exception can name it', async () => {
    const { report, unit, text } = await check(scene({ a11y: [{ ...SMALL, element: 'open-link', elementWindow: 2 }, TWIN, NAMELESS] }), entry(RULE, '[open-link]'));
    expect(report.suppressions.map((f) => f.render)).toEqual([expect.objectContaining({ element: 'window 2: open-link', exceptable: { name: 'open-link' } })]);
    expect(unit(UNIT)).toMatchObject({ outcome: 'fail' });
    expect(unit(UNIT).findings.map((f) => f.render?.element)).toEqual(['row (2)', 'class:android.view.View#7']);
    expect(text).toMatch(/^SUPPRESS android\/a11y\.TouchTargetSizeCheck .*an exception names this element open-link/m);
    expect(text).toMatch(/^FAIL .*row \(2\).*no exception can name this element: 3 elements of the screen have the name row/m);
    expect(text).toMatch(/^FAIL .*View#7.*no exception can name this element: it has no test tag/m);
  });

  // Seen on an emulator: a test tag is also the printed name, so rows that share one gave findings of one id, and the core
  // makes such a unit an error that says nothing of the tag
  // test input: the [place]th element of the screen printed as `row`, as the kit counts them
  const ROW = (elementPlace: number, over: Partial<AtfResult> = {}): AtfResult => ({ ...SMALL, element: 'row', elementName: { name: 'row', count: Math.max(2, elementPlace) }, elementPlace, ...over });
  const printed = async (a11y: AtfResult[], rule = RULE) => (await check(scene({ a11y }), entry(rule, '[nothing]'))).before.get(UNIT)!.findings.map((f) => f.render?.element);

  it('elements that share their printed name give findings of their own, numbered, each saying that the name is shared', async () => {
    const { unit, text, before } = await check(scene({ a11y: [ROW(1), ROW(2), ROW(1, { check: 'SpeakableTextPresentCheck', id: 4 })] }), entry(RULE, '[row]'));
    expect(before.get(UNIT)!.findings.map((f) => [f.rule, f.render?.element])).toEqual([[RULE, 'row'], [RULE, 'row (2)'], ['android/a11y.SpeakableTextPresentCheck', 'row']]);
    expect(unit(UNIT)).toMatchObject({ outcome: 'fail' });
    expect(text.match(/^FAIL .*TouchTargetSizeCheck .*2 elements of the screen have the name row; give each one a Modifier\.testTag of its own/gm)).toHaveLength(2);
    expect(text).toMatch(/^EXCEPT .*it can't name row: 2 elements of the screen have the name row/m);
  });

  // review 1 of #219, finding 8. test input: two elements whose test tag is literally `row (2)`; the exception lists `row`
  it('an exception that lists row is told nothing of elements whose own tag is row (2)', async () => {
    const literal: AtfResult = { ...SMALL, element: 'row (2)', elementName: { name: 'row (2)', count: 2 }, elementPlace: 1 };
    const { unit, text } = await check(scene({ a11y: [literal] }), entry(RULE, '[row]'));
    expect(unit(UNIT).findings.map((f) => f.render?.element)).toEqual(['"row (2)"']);
    expect(text).toMatch(/^EXCEPT /m);
    expect(text).not.toContain("it can't name");
  });

  // review 1 of #212, finding 3: the number was the turn among the failing results, so a baseline moved to another element
  it("the number of a shared name is the element's place on the screen, whichever of them fail", async () => {
    expect(await printed([ROW(2)])).toEqual(['row (2)']); // the first one stopped failing
    expect(await printed([ROW(1, { type: 'INFO' }), ROW(2)])).toEqual(['row (2)']);
    expect(await printed([ROW(2), ROW(1)])).toEqual(['row (2)', 'row']); // reported in another order
    expect(await printed([ROW(3, { elementWindow: 2 })])).toEqual(['window 2: row (3)']);
    // a screen and its dialog that both hold `row`: each is the first of its own window
    expect(await printed([ROW(1), ROW(1, { elementWindow: 2 })])).toEqual(['row', 'window 2: row']);
    // the count is over both windows, so no exception can name either
    const both = await check(scene({ a11y: [ROW(1), ROW(1, { elementWindow: 2 })] }), entry(RULE, '[row]'));
    expect(both.report.suppressions).toEqual([]);
  }, limit(30_000));

  // Issue #214, cases 2 and 4: a tag can hold any text, also one written like a name izzy-ds makes. test input: an element
  // whose own tag is [tag]
  const TAGGED = (tag: string, over: Partial<AtfResult> = {}): AtfResult => ({ ...SMALL, element: tag, elementName: { name: tag, count: 1 }, ...over });

  it.each<{ tag: string; made: AtfResult; as: string }>([
    { tag: 'window 2: row', made: TAGGED('row', { elementWindow: 2 }), as: 'window 2: row' },
    { tag: 'row (2)', made: ROW(2), as: 'row (2)' },
    { tag: 'window 2: row (2)', made: ROW(2, { elementWindow: 2 }), as: 'window 2: row (2)' },
    { tag: 'class:android.view.View#7', made: NAMELESS, as: 'class:android.view.View#7' },
    { tag: '"row (2)"', made: TAGGED('row (2)'), as: '"row (2)"' },
  ])('a tag written like a made name is another element than the one with that name: $tag', async ({ tag, made, as }) => {
    const literal = TAGGED(tag, { message: 'test input: the literal tag' });
    for (const a11y of [[literal, made], [made, literal]]) {
      const { before, report, unit } = await check(scene({ a11y }), entry(RULE, JSON.stringify([tag])));
      expect(before.get(UNIT)!.findings.map((f) => f.render?.element).sort()).toEqual([as, `"${tag}"`].sort());
      // the exception names the tag, and covers the element that has it alone
      expect(report.suppressions.map((f) => [f.render?.element, f.render?.exceptable])).toEqual([[`"${tag}"`, { name: tag }]]);
      expect(unit(UNIT)).toMatchObject({ outcome: 'fail', findings: [{ render: { element: as } }] });
    }
  });

  it('a printed name that is no tag of the element covers nothing, and says which name does', async () => {
    const { report, text } = await check(scene({ a11y: [TAGGED('row (2)')] }), entry(RULE, `['"row (2)"']`));
    expect(report.suppressions).toEqual([]);
    expect(text).toMatch(/^EXCEPT .*it can't name "row \(2\)": an exception names this element row \(2\)/m);
  });

  it('only a name written like a made one is quoted', async () => {
    const plain = ['row', 'ds.button', 'com.example:id/window', 'window 2', 'window two: row', 'row (two)', 'row (2) ', 'row(2)', 'services.card'];
    expect(await printed(plain.map((tag) => TAGGED(tag)))).toEqual(plain);
    expect(await printed(['none', 'class:x', 'a (10)', '"'].map((tag) => TAGGED(tag)))).toEqual(['"none"', '"class:x"', '"a (10)"', '"""']);
  });

  it('the number for a place is the place, however large it is and whatever the other names are', async () => {
    expect(await printed([ROW(2147483647), TAGGED('row (2147483647)', { type: 'INFO' })])).toEqual(['row (2147483647)']);
  });

  // cases 1 and 3: the kit matches the framework's element with a live one, or says that none is it. test input
  const REASONS: { why: NonNullable<AtfResult['elementUnplaced']>; unplaced: RegExp; advice?: RegExp }[] = [
    { why: 'virtual', unplaced: /part that a view draws itself, and another element of its window has the name row too.*give each one a name of its own/ },
    { why: 'element-changed', unplaced: /described itself differently when it was read again .*let it stand still in this preview/ },
    { why: 'tree-changed', unplaced: /^its place is not known; this unit's own line says why, for window 2$/, advice: /^no element of window 2 could be told from another: its accessibility tree had other elements, .* when it was read again\. Run the check again; if it says the same, / },
    { why: 'tree-unread', unplaced: /^its place is not known; this unit's own line says why, for window 2$/, advice: /^no element of window 2 could be told from another: its accessibility tree could not be read a second time\. Run the check again; / },
    { why: 'windows-changed', unplaced: /^its place is not known; this unit's own line says why$/, advice: /^no element of this unit could be told from another: a window opened or closed while the screen was judged\. Run the check again; / },
  ];
  // two elements named row in window 2, neither placed; the count says one, so that nothing but the place refuses it
  const lostRow = (elementUnplaced: AtfResult['elementUnplaced'], elementId = 7): AtfResult =>
    ({ ...ROW(1), elementName: { name: 'row', count: 1 }, elementWindow: 2, elementPlace: null, elementUnplaced, elementId });

  it.each(REASONS)('an element nobody can place keeps a finding of its own, held by no baseline entry and no exception that names it: $why', async ({ why, unplaced, advice }) => {
    const two = [lostRow(why), { ...lostRow(why, 9), message: 'test input: the other' }];
    const { before, report, unit, text } = await check(scene({ a11y: two }), entry(RULE, '[row]'));
    const found = before.get(UNIT)!.findings;
    expect(found.map((f) => f.render)).toEqual([7, 9].map((n) => expect.objectContaining({ element: `window 2: row (place not known, element ${n})`, unplaced: expect.stringMatching(unplaced), exceptable: { refused: 'its place is not known' } })));
    expect(unit(UNIT)).toMatchObject({ outcome: 'fail', findings: [{}, {}] });
    expect(report.suppressions).toEqual([]);
    expect(text.match(/^FAIL .*no baseline entry can hold this finding: /gm)).toHaveLength(2);
    // the reason of a whole window is printed once, whatever number of its elements fail; the reason of one element once for each
    if (advice === undefined) expect(before.get(UNIT)!.advice).toBeUndefined();
    else expect(before.get(UNIT)!.advice).toMatch(advice);
    const sentence = advice === undefined ? (why === 'virtual' ? /a view draws itself/g : /described itself differently/g) : /could be told from another/g;
    expect(text.match(sentence)).toHaveLength(advice === undefined ? 2 : 1);
    // an entry or an exception written with the printed form holds nothing
    for (const f of found) expect(() => withAccepted({ version: 1, entries: [] }, [{ ...f, ...fingerprintAll([f]).get(f)!, baselined: false }], 'test: input', '2026-12-25')).toThrow(BaselineError);
    expect((await check(scene({ a11y: two }), entry(RULE, JSON.stringify(found.map((f) => f.render!.element))))).report.suppressions).toEqual([]);
    // one for all elements names none, so it needs no place: as the core has it for every platform (rendered-exceptions.ts, covers)
    expect((await check(scene({ a11y: two }), entry(RULE, 'all'))).report.suppressions).toHaveLength(2);
  }, limit(30_000));

  // review 2 of #233, finding 1. test input: a View and a part another view draws, of one resource name; and an element without a
  // name beside one whose tag is its class label, letter for letter
  it('what a label is comes from its kind alone: a part of a shared resource name has its suffix, and a tag like the class label has its quotes', async () => {
    const own = { ...SMALL, element: 'android:id/button1', elementName: { name: 'android:id/button1', count: 2 }, elementPlace: 1, elementId: 6 };
    const part: AtfResult = { ...own, elementPlace: null, elementUnplaced: 'virtual', elementId: 7 };
    const label = 'class:android.view.View#8';
    const twin: AtfResult = { ...NAMELESS, element: label, elementId: 8 };
    const { unit } = await check(scene({ a11y: [own, part, twin, { ...TAGGED(label), elementId: 9 }] }), entry(RULE, '[nothing]'));
    expect(unit(UNIT).findings.map((f) => f.render?.element)).toEqual(['android:id/button1', 'android:id/button1 (place not known, element 7)', label, `"${label}"`]);
  });

  // review 2 of #233, finding 7. test input: each way a unit ends without a pass or a fail, with a window no element of which is known
  it.each<{ how: string; over: Partial<RenderUnitResult> }>([
    { how: 'the capture failed', over: { error: 'test input: no capture' } },
    { how: 'a window was not read', over: { a11yCompleted: false } },
    { how: 'no check ran', over: { a11yChecksRun: 0 } },
    { how: 'a check was not done', over: { a11y: [lostRow('tree-changed'), UNDONE] } },
    { how: 'all was suppressed', over: { a11y: [{ ...lostRow('tree-changed'), type: 'SUPPRESSED' }] } },
  ])('the reason of a window is said once, however the unit ends: $how', async ({ over }) => {
    const { before, text } = await check(scene({ a11y: [lostRow('tree-changed'), lostRow('tree-changed', 9)], ...over }), entry(RULE, '[nothing]'));
    expect(['error', 'not-run']).toContain(before.get(UNIT)!.outcome);
    expect(text.split('\n').filter((l) => l.includes(UNIT) && l.includes('no element of window 2 could be told from another'))).toHaveLength(1);
    expect(text.match(/no element of window 2 could be told from another/g)).toHaveLength(1);
  });

  // review 1 of #233, findings 2 and 11. test input: a baseline with an entry for the second row, and one somebody wrote by
  // hand with the printed form and the id of the finding on the element without a place
  it.each(['virtual', 'element-changed', 'tree-changed', 'tree-unread', 'windows-changed'] as const)('an element without a place (%s): no entry of its printed form holds its finding, and --update-baseline keeps the entries of its rule in its configuration alone', async (elementUnplaced) => {
    const rule = entry(RULE, '[nothing]');
    const lost: AtfResult = { ...ROW(1), elementPlace: null, elementUnplaced, elementId: 7 };
    const other: AtfResult = { ...ROW(1), check: 'SpeakableTextPresentCheck' };
    const first = (await check(scene({ a11y: [ROW(2), other] }), rule)).report.findings;
    const now = (await check(scene({ a11y: [lost] }), rule)).report.findings;
    expect([...first, ...now].map((f) => f.render?.element).sort()).toEqual(['row', 'row (2)', 'row (place not known, element 7)']);
    const { unplaced, ...render } = now[0]!.render!;
    expect(unplaced).toBeTypeOf('string');
    const baseline = withAccepted({ version: 1, entries: [] }, [...first, { ...now[0]!, render }], 'test: input', '2026-12-25');
    expect(baseline.entries.map((e) => e.id)).toContain(now[0]!.id);

    const { report, root } = await check(scene({ a11y: [lost] }), rule, { baseline });
    expect(report.findings.map((f) => [f.id, f.baselined])).toEqual([[now[0]!.id, false]]);
    expect(report.evaluation.exitCode).toBe(1);
    const removed = async (r: typeof report, at: string) => (await updateBaseline(at, r)).map((e) => (e.identity.kind === 'rendered' ? `${e.identity.rule} ${e.identity.element}` : '')).sort();
    expect(await removed(report, root)).toEqual(['android/a11y.SpeakableTextPresentCheck row']);
    // with every element placed, all that is not found goes
    const placed = await check(scene({ a11y: [ROW(1)] }), rule, { baseline });
    expect(await removed(placed.report, placed.root)).toEqual(['android/a11y.SpeakableTextPresentCheck row', `${RULE} row (2)`, `${RULE} row (place not known, element 7)`]);
  }, limit(30_000));

  // Issue #235. test inputs: one element's real results by the kit before it and by the kit of today, and the baseline izzy-ds
  // wrote then (test/fixtures/android/rendered/names)
  it('a baseline entry that has the class of an element with a tag holds nothing any more: its finding is new, and --update-baseline removes the entry', async () => {
    const saved = <T>(name: string): T => JSON.parse(readFileSync(`test/fixtures/android/rendered/names/${name}.json`, 'utf8')) as T;
    const baseline = saved<Baseline>('baseline');
    const elements = (entries: Baseline['entries']) => entries.map((e) => (e.identity.kind === 'rendered' ? [e.identity.rule, e.identity.element] : []));
    const old = [[RULE, 'class:android.view.View#5'], ['android/a11y.DuplicateSpeakableTextCheck', 'class:android.view.View#5']];
    expect(elements(baseline.entries)).toEqual(old);
    const { report, root } = await check(scene({ a11y: saved<AtfResult[]>('after') }), entry(RULE, '[nothing]'), { baseline });
    expect(report.findings.map((f) => [f.rule, f.render?.element, f.baselined])).toEqual(expect.arrayContaining([[RULE, 'alone', false]]));
    expect(report.findings.filter((f) => f.baselined || f.render?.element !== 'alone')).toEqual([]);
    expect(report.evaluation.exitCode).toBe(1);
    expect(elements((await loadBaseline(root)).entries).sort()).toEqual([...old].sort());
    expect(elements(await updateBaseline(root, report))).toEqual(old);
    expect((await loadBaseline(root)).entries).toEqual([]); // the file, not only what the update says of it
    // and the results of the kit before it are not judged beside that baseline: they ask for an update
    expect((await check(scene({ a11y: saved<AtfResult[]>('before') }), entry(RULE, '[nothing]'), { baseline })).text).toMatch(/older than this izzy-ds; run .* update/);
  });

  // review 1 of #233, finding 2: the first `android:id/button2` is a View, the other a button that a view draws. test input:
  // the kit's results of its previews FixtureNames and FixtureDrawnTwice
  it('a placed element, two unplaced ones and a tag that looks like one of them, all of one name, are four findings of one failing unit', async () => {
    const own = { element: 'android:id/button2', elementName: { name: 'android:id/button2', count: 3 } };
    const lost = { ...SMALL, ...own, elementPlace: null, elementUnplaced: 'virtual' as const };
    const literal = TAGGED('android:id/button2 (place not known, element 9)');
    const { unit, report } = await check(scene({ a11y: [{ ...SMALL, ...own, elementPlace: 1, elementId: 6 }, { ...lost, elementId: 7 }, { ...lost, elementId: 9 }, literal] }), entry(RULE, '[nothing]'));
    expect(unit(UNIT).outcome).toBe('fail');
    expect(unit(UNIT).findings.map((f) => f.render?.element).sort()).toEqual(['"android:id/button2 (place not known, element 9)"', 'android:id/button2', 'android:id/button2 (place not known, element 7)', 'android:id/button2 (place not known, element 9)']);
    expect(report.evaluation.exitCode).toBe(1);
  });

  // where nothing of the window is known, an element without a name is told so too, and a tag written like it is still another
  // element. test input
  it('an element without a name and a tag written like its class stay two, placed or not', async () => {
    const lost = { elementPlace: null, elementUnplaced: 'tree-changed' as const };
    expect(await printed([NAMELESS, TAGGED(NAMELESS.element)])).toEqual(['class:android.view.View#7', '"class:android.view.View#7"']);
    expect(await printed([{ ...NAMELESS, ...lost, elementId: 7 }, TAGGED(NAMELESS.element, { ...lost, elementId: 8 })]))
      .toEqual(['class:android.view.View#7 (place not known, element 7)', '"class:android.view.View#7" (place not known, element 8)']);
  });

  // review 1 of #233, finding 14. test input
  it('two tags are never printed alike: a character that does not print, and the same typed out', async () => {
    const tags = ['a\nb', 'a\\u{000A}b', 'a\\\\u{000A}b', 'a\u202Eb', 'a\\u{202E}b'];
    const { text, report } = await check(scene({ a11y: tags.map((tag) => TAGGED(tag)) }), entry(RULE, JSON.stringify([tags[1]])));
    const shown = text.split('\n').filter((l) => /^(?:FAIL|SUPPRESS) .*TouchTargetSizeCheck/.test(l)).map((l) => / @\S+ (\S+)  /.exec(l)![1]);
    expect(new Set(shown)).toEqual(new Set(['a\\u{000A}b', 'a\\\\u{000A}b', 'a\\\\\\\\u{000A}b', 'a\\u{202E}b', 'a\\\\u{202E}b']));
    expect(report.suppressions.map((f) => f.render?.exceptable)).toEqual([{ name: tags[1] }]); // the tag itself, as it is
  });

  it('the local summary counts each element by itself', async () => {
    const units_ = having({ a11y: [ROW(1), ROW(2), ROW(2), ROW(1, { elementWindow: 2 })] });
    const { before } = await check(scene(undefined, { jvm: { units: units_, gallery: galleryOf() } }), entry(RULE, '[nothing]'), { env: {} });
    expect(before.get(UNIT)!.detail).toContain('local JVM ATF: 1 ERROR TouchTargetSizeCheck at row; 2 ERROR TouchTargetSizeCheck at row (2); 1 ERROR TouchTargetSizeCheck at window 2: row');
  });

  // what a team accepts is held by its id alone, which is made of the printed name (baseline.ts). test input
  it('a baseline entry holds the one element it was accepted for: of a name, of a window, or with a tag that looks like either', async () => {
    const found = async (...a11y: AtfResult[]) => {
      const { before } = await check(scene({ a11y }), entry(RULE, '[nothing]'));
      const { findings } = before.get(UNIT)!;
      const ids = fingerprintAll(findings);
      return findings.map((f) => ({ ...f, ...ids.get(f)!, baselined: false }));
    };
    const elements = [
      ROW(1), ROW(2), ROW(3), TAGGED('row', { elementWindow: 2 }), ROW(2, { elementWindow: 2 }), TAGGED('row (2)'), TAGGED('window 2: row'),
      TAGGED('window 2: row (2)'), TAGGED('"row (2)"'), NAMELESS, TAGGED(NAMELESS.element), { ...NAMELESS, elementWindow: 2 }, TAGGED(NAMELESS.element, { elementWindow: 2 }),
    ];
    const all = await found(...elements);
    expect(new Set(all.map((f) => f.id)).size).toBe(elements.length);
    // each alone has the id it has beside the others: an entry for it holds it, and none of them, whatever else fails
    for (const [i, a] of elements.entries()) expect((await found(a)).map((f) => f.id), a.element).toEqual([all[i]!.id]);
    const none = { version: 1 as const, entries: [] };
    expect(withAccepted(none, [all[1]!], 'test: input', '2026-12-25').entries.map((e) => e.id)).toEqual([all[1]!.id]);
    const [unknown] = await found({ ...ROW(1), elementPlace: null, elementUnplaced: 'virtual' });
    expect(() => withAccepted(none, [unknown!], 'test: input', '2026-12-25')).toThrow(BaselineError);
  }, limit(30_000));

  it('an element the kit placed says nothing of a baseline', async () => {
    const { before } = await check(scene({ a11y: [ROW(1), ROW(2), NAMELESS] }), entry(RULE, '[nothing]'));
    expect(before.get(UNIT)!.findings.map((f) => [f.render?.element, f.render?.numbered, f.render?.unplaced])).toEqual([['row', undefined, undefined], ['row (2)', 'row', undefined], ['class:android.view.View#7', undefined, undefined]]);
  });

  it("a summary's names say the window too", async () => {
    const { before } = await check(scene({ a11y: [ROW(1, { elementWindow: 2 })] }), entry(RULE, '[nothing]'));
    expect(before.get(UNIT)!.findings[0]!.message).toMatch(/ERROR at window 2: row: /);
  });

  it('two results of one check on one element are one finding with both messages, in either order', async () => {
    const two = [ROW(2, { message: 'test input: b' }), ROW(2, { message: 'test input: a' })];
    for (const a11y of [two, [...two].reverse()]) {
      const { before } = await check(scene({ a11y }), entry(RULE, '[nothing]'));
      expect(before.get(UNIT)!.findings.map((f) => [f.render?.element, f.message.replace(/^.*?: /, '')])).toEqual([
        ['row (2)', 'TouchTargetSizeCheck ERROR at row (2): test input: a; ERROR at row (2): test input: b'],
      ]);
    }
  });

  const OLDER_KIT = `the installed kit does not say all that this izzy-ds needs to judge its results: the kit in this project is older than this izzy-ds; run npx izzy-ds@${kitVersion()} update, then check again`;

  // review 1 of #233, findings 4 and 5: an older kit's counts let an exception for a hidden view cover a part another view
  // draws, and its names collided. test input: results without the four keys, in one unit or in the other engine's run
  it('results of an older kit are not judged at all: the run says once to update the kit', async () => {
    const older = (over: Partial<AtfResult> = {}) => {
      const { elementKind: _k, elementWindow: _w, elementUnplaced: _u, elementId: _i, ...old } = { ...SMALL, ...over };
      return old as AtfResult; // test input: not one of this kit's
    };
    const twins = [older({ element: 'window 2: row', elementPlace: 1 }), older({ element: 'window 2: row', elementPlace: 2 })];
    const drawn = older({ element: 'android:id/button3', elementName: { name: 'android:id/button3', count: 1 } });
    const inJvm: Scenario = { ...scene({ a11y: [] }), jvm: { units: having({ a11y: twins }), gallery: galleryOf() } };
    for (const s of [scene({ a11y: twins }), scene({ a11y: [drawn, SMALL] }), inJvm]) {
      const { before, report, text } = await check(s, entry(RULE, '[android:id/button3]'));
      expect([...before.values()]).toEqual([expect.objectContaining({
        unit: JVM_UNIT, outcome: 'error', findings: [], detail: OLDER_KIT,
      })]);
      expect(report.suppressions).toEqual([]);
      expect(report.findings.filter((f) => f.rule === RULE)).toEqual([]);
      expect(text.match(/older than this izzy-ds/g)).toHaveLength(1);
    }
    // review 2 of #233, finding 3: no policy excuses it, nor a gap for its unit
    const gap = { unit: JVM_UNIT, reason: 'test input: known' };
    for (const policy of [{ level: 'strict' }, { level: 'observe' }, { level: 'baseline', gaps: [gap] }]) {
      const { report, text } = await check(scene({ a11y: twins }), entry(RULE, '[nothing]'), { policy });
      expect([policy.level, report.evaluation.exitCode]).toEqual([policy.level, 2]);
      expect(text).toMatch(/^ERROR .*older than this izzy-ds; run .* update/m);
    }
  }, limit(30_000));

  // review 2 of #233, finding 3. test input: an entry of the core's whose finding is gone, in a run where core's check completed
  it('with results of an older kit, or of another ATF, --update-baseline removes nothing, in no scope', async () => {
    const { elementKind: _k, elementWindow: _w, elementUnplaced: _u, elementId: _i, ...old } = SMALL;
    const gone = { rule: 'core/test-input', scope: 'core' as const, stage: 'source' as const, file: 'a.css', symbol: 'a', snippet: 'a', message: 'test input' };
    const baseline = withAccepted({ version: 1, entries: [] }, [{ ...gone, ...fingerprintAll([gone]).get(gone)!, baselined: false }], 'test: input', '2026-12-25');
    const prune = async (a11y: AtfResult[], emuRecord: RunRecord = {}) => {
      const { report, root } = await check(scene({ a11y }, { emuRecord }), entry(RULE, '[nothing]'), { baseline });
      return (await updateBaseline(root, { ...report, complete: ['core:source'] })).length;
    };
    expect([await prune([]), await prune([old as AtfResult]), await prune([], { atf: LIBRARY }), await prune([], { atf: null })]).toEqual([1, 0, 0, 0]);
  });

  // Issue #178: the judge reads ATF's results by a table made from one version. test inputs: the kit's records of a run whose
  // classpath resolved another, as IzzyDsModesTest gets them from Gradle; no ATF newer than 4.1.1 exists
  const OTHER = '4.1.2-test-input';
  const refusal = (engine: string, asked: string) =>
    `the ${engine} run used version ${OTHER} of Google's Accessibility Test Framework (ATF), ${asked}. izzy-ds reads ATF's results by a table made from version 4.1.1, so it judges nothing of this run. ` +
    `Where this project's own build asks for ${OTHER}, let it ask for 4.1.1. Where a library does, izzy-ds does not judge that version yet: say so at https://github.com/IZZY-Agency/izzy-ds/issues`;
  const LIBRARY: RunAtf = { version: OTHER, requestedBy: ['test.input:atf-user:1.0'] };
  // where no dependency asks, the command that shows what sets the version; IzzyDsModesTest runs it in a forced fixture
  const unasked = (module: string, configuration: string, run: string) =>
    `which no dependency asks for by that number, so a version range or a rule of the build sets it: \`./gradlew ${module}:dependencyInsight --configuration ${configuration} --dependency accessibility-test-framework ${run}\`, run in the Gradle project's folder, shows which`;
  // both properties, as the connected invocation passes them: a build's rule may hang on either
  const DEVICE_RUN = '-Pandroid.testInstrumentationRunnerArguments.izzyds.run=why -Pizzyds.run=why';

  it("results of another ATF than the table's are not judged at all: the run says once which it was, who asked for it and what to do", async () => {
    const inCi = scene(undefined, { emuRecord: { atf: LIBRARY } });
    const local = scene(undefined, { jvm: { units: having({ a11y: [SMALL] }), gallery: galleryOf() }, record: { atf: LIBRARY } });
    for (const [s, env, unit, engine] of [[inCi, CI, EMULATOR_UNIT, 'emulator'], [local, LOCAL, JVM_UNIT, 'JVM']] as const) {
      const { before, report, text } = await check(s, entry(RULE, 'all'), { env });
      expect([...before.values()]).toEqual([expect.objectContaining({ unit, outcome: 'error', findings: [], detail: refusal(engine, 'asked for by test.input:atf-user:1.0') })]);
      expect([...before.values()][0]!.requires).toBeUndefined(); // no "run it in CI": it blocks here too
      expect([report.suppressions, report.findings.filter((f) => f.rule === RULE)]).toEqual([[], []]);
      expect(text.split(OTHER)).toHaveLength(3); // said once: the version that ran, and the advice
      for (const policy of [{ level: 'strict' }, { level: 'observe' }, { level: 'baseline', gaps: [{ unit, reason: 'test input: known' }] }]) {
        expect([policy.level, (await check(s, entry(RULE, 'all'), { env, policy })).report.evaluation.exitCode]).toEqual([policy.level, 2]);
      }
    }
  }, limit(30_000));

  it('names each that asked for the version, or says that none did', async () => {
    const said = async (atf: RunAtf) => [...(await check(scene(undefined, { emuRecord: { atf } }))).before.values()].map((u) => u.detail);
    const names = ['com.example:a:1', 'com.example:b:2', 'com.example:c:3', 'com.example:d:4', 'project :app'];
    expect(await said({ version: OTHER, requestedBy: ['project :app'] })).toEqual([refusal('emulator', 'asked for by project :app')]);
    expect(await said({ version: OTHER, requestedBy: names.slice(0, 3) })).toEqual([refusal('emulator', 'asked for by com.example:a:1, com.example:b:2, com.example:c:3')]);
    expect(await said({ version: OTHER, requestedBy: names })).toEqual([refusal('emulator', 'asked for by com.example:a:1, com.example:b:2, com.example:c:3 and 2 more')]);
    expect(await said({ version: OTHER, requestedBy: [] })).toEqual([refusal('emulator', unasked(':app', 'debugAndroidTestRuntimeClasspath', DEVICE_RUN))]);
    // a project's name and a version may hold a character that turns the line around: it is written out
    expect(await said({ version: `${OTHER}\u202E`, requestedBy: ['project :a\u202E'] })).toEqual([
      refusal('emulator', 'asked for by project :a\\u{202E}').replaceAll(OTHER, `${OTHER}\\u{202E}`),
    ]);
    expect(await said({ version: null, requestedBy: [] })).toEqual([
      "the emulator run does not say which version of Google's Accessibility Test Framework (ATF) it used: Gradle found no com.google.android.apps.common.testing.accessibility.framework:accessibility-test-framework on its classpath. " +
      "izzy-ds reads ATF's results by a table made from version 4.1.1, so it judges nothing of this run. If this project's build excludes or replaces that library, take that out",
    ]);
  });

  it("the command is of the engine's own configuration, in the module and variant that ran", async () => {
    const root = project();
    const atf: RunAtf = { version: OTHER, requestedBy: [] };
    const rec = { module: ':feature:app', projectDir: 'mobile/app', buildDir: 'mobile/app/out', atf }; // test input
    const f = fakeRunner(root, { jvm: { units: fullUnits('pr'), gallery: galleryOf() }, record: rec });
    const out = await runAndroidRendered(ctx(root, { options: { module: ':feature:app', variant: 'paidDebug' } }), { run: f.run, env: LOCAL, runId: 'r1' });
    expect(out.map((u) => u.detail)).toEqual([refusal('JVM', unasked(':feature:app', 'paidDebugUnitTestRuntimeClasspath', '-Pizzyds.run=why'))]);
  });

  it("an older ATF is refused as a newer one is, and the table's own changes nothing", async () => {
    // a requester's version is spelled as Gradle takes it, and is no reason to refuse the run
    const spelled = { ...ATF, requestedBy: ['com.example:lib:1.2.0~rc1'] };
    const [plain, same, older, odd] = await Promise.all([undefined, { atf: ATF }, { atf: { ...ATF, version: '4.1.0' } }, { atf: spelled }].map((emuRecord) => check(scene(undefined, emuRecord === undefined ? {} : { emuRecord }))));
    expect([...same!.before]).toEqual([...plain!.before]);
    expect([...odd!.before]).toEqual([...plain!.before]);
    expect(plain!.before.get(UNIT)!.outcome).toBe('fail');
    expect([...older!.before.values()].map((u) => [u.unit, u.outcome])).toEqual([[EMULATOR_UNIT, 'error']]);
  });

  it("in CI only the emulator's ATF is judged, so the JVM's own is not refused", async () => {
    const { before } = await check(scene(undefined, { record: { atf: LIBRARY }, emuRecord: {} }));
    expect(before.get(UNIT)).toMatchObject({ outcome: 'fail', findings: [{ rule: RULE }] });
  });

  it('a run record without the ATF is one of an older kit, on either engine', async () => {
    for (const s of [scene(undefined, { record: { atf: null }, emuRecord: {} }), scene(undefined, { emuRecord: { atf: null } })]) {
      expect([...(await check(s)).before.values()]).toEqual([expect.objectContaining({ unit: JVM_UNIT, outcome: 'error', findings: [], detail: OLDER_KIT })]);
    }
  });

  it("a run that failed says its own failure, not the ATF's version", async () => {
    const { before } = await check(scene(undefined, { emuRecord: { atf: LIBRARY }, emu: undefined }));
    expect(before.get(UNIT)!.detail).toMatch(/no plan of this run can be read: .*holds no folder of this run.*whether the connected test ran for this run id is not known/s);
    const local = await check({ jvm: { units, skipPlanned: true }, record: { atf: LIBRARY } }, undefined, { env: LOCAL });
    expect([...local.before.values()].map((u) => u.detail).join('\n')).toMatch(/the test task did not run for this run id/);
    expect([...local.before.values()].map((u) => u.detail).join('\n')).not.toContain(OTHER);
  });

  it('does not follow a name to another element: a shared name, or one printed by place, covers nothing', async () => {
    const { report, text } = await check(scene({ a11y: [TWIN, NAMELESS] }), entry(RULE, "[row, 'class:android.view.View#7']"));
    expect(report.suppressions).toEqual([]);
    expect(report.findings.filter((f) => f.rule === RULE)).toHaveLength(2);
    expect(text).toMatch(/^EXCEPT .*class:android\.view\.View#7: it has no test tag/m);
  });

  it("a target izzy-ds judged by its full size at a scrollable edge is ATF's rule, and the same exception covers it", async () => {
    const cut: AtfResult = { ...SMALL, type: 'NOT_RUN', elementAgainstScrollableEdge: true, elementFullSize: { width: 30, height: 30, cut: true } };
    const { unit, report } = await check(scene({ a11y: [cut] }), entry(RULE, '[open-link]'));
    expect(unit(UNIT).outcome).toBe('pass');
    expect(report.suppressions.map((f) => f.message)).toEqual([expect.stringContaining('full size is 30×30 dp')]);
  });

  it.each(['android/screenshot-changed', 'android/a11y.ClickableSpanCheck', 'android/a11y.TouchTargetSize'])('an exception for %s is refused with why, and covers nothing', async (rule) => {
    const changed = { screenshot: { path: `shots/Button/default/${PR_KEY}.png`, roborazzi: robo('changed', 2) } };
    const { report, text } = await check(scene(undefined, { jvm: { units: having(changed), gallery: galleryOf() } }), entry(rule, 'all'));
    expect(report.exceptions).toEqual([expect.objectContaining({ status: 'refused' })]);
    const verdict = androidAdapter.renderedExceptionRules!(rule);
    expect(text).toContain(verdict.allowed ? 'allowed' : verdict.why);
    expect(report.suppressions).toEqual([]);
  });

  // The adapter resolves no dependencies, so nothing of a run comes back later. Results from before this change carry no
  // `exceptable`, and an exception would match them by their printed name: the day this changes, they need a version.
  it('no Android rendered result is ever stored', async () => {
    expect(await androidAdapter.dependencies({} as Parameters<typeof androidAdapter.dependencies>[0], [])).toBeNull();
  });

  it('a screenshot that differs beside it still fails, in its own unit', async () => {
    const changed = { screenshot: { path: `shots/Button/default/${PR_KEY}.png`, roborazzi: robo('changed', 2) } };
    const { unit } = await check(scene(undefined, { jvm: { units: having(changed), gallery: galleryOf() } }));
    expect([unit(UNIT).outcome, unit(SHOT).outcome, unit(SHOT).findings.map((f) => f.rule)]).toEqual(['pass', 'fail', ['android/screenshot-changed']]);
  });

  it('another finding beside it still fails the unit', async () => {
    const { unit } = await check(scene({ a11y: [SMALL, { ...SMALL, check: 'SpeakableTextPresentCheck', id: 4 }] }));
    expect(unit(UNIT)).toMatchObject({ outcome: 'fail', findings: [{ rule: 'android/a11y.SpeakableTextPresentCheck' }] });
  });

  it('on a developer\'s machine the unit stays not run, whatever the JVM found', async () => {
    const { unit, report } = await check({ jvm: { units: having({ a11y: [SMALL] }), gallery: galleryOf() } }, undefined, { env: LOCAL });
    expect(unit(UNIT)).toMatchObject({ outcome: 'not-run', requires: 'ci-environment' });
    expect(report.suppressions).toEqual([]);
  });
});
