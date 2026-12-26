// The kit's emulator accessibility test against the format izzy-ds reads and its judge (Plan 6 Task 24): a real connected
// run of the Compose example on a booted API 35 emulator, collected and read by the stage's own code. It needs the
// Android tooling and exactly one emulator (ANDROID_SERIAL names it), so it runs only with IZZY_DS_ANDROID_EMULATOR=1.
// The same run has device-tests/WindowTouchesTest.kt: which windows take the touches of the screen under them (#215),
// and device-tests/ElementOrderDeviceTest.kt: which live node each element is, and their order (#214).
import { existsSync, globSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ATF_NOT_RUN_TABLE_VERSION, contrastOnInactive, notRunAtScrollableEdge, notRunDoesNotApply, notRunNotAvailable } from '../../../src/adapters/android/atf-not-run.js';
import { readEmulatorRun, type EmulatorRun } from '../../../src/adapters/android/copy-again.js';
import { adbCommand, chooseEmulator, type EmulatorRead } from '../../../src/adapters/android/emulator.js';
import { runProcess } from '../../../src/adapters/android/exec.js';
import { moduleRecordSchema, ReadBudget, type RenderUnitResult } from '../../../src/adapters/android/render-results.js';
import { keepOutput } from '../../helpers/device-log.js';
import { connectedFailure, deviceClasses } from '../../helpers/device-report.js';
import { keepRemoteSettingsOut } from '../../helpers/remote-settings.js';
import { runWithin } from '../../helpers/run-within.js';
import { stopOnDevice } from '../../helpers/stop-on-device.js';
import { tempDir } from '../../helpers/temp.js';

const REPO = path.join(import.meta.dirname, '../../..');
const EXAMPLE = path.join(REPO, 'examples/izzy');
const APP = 'agency.izzy.ds.example'; // the instrumentation runs in the app's process
const MATRIX = JSON.parse(readFileSync(path.join(EXAMPLE, 'tokens-dist/android/izzy-ds-render-matrix.json'), 'utf8')) as {
  configs: { key: string; tiers: string[]; config: { locale: string } }[];
};
// Button has the inactive states, Card the one link; nightly has the French configurations the pr tier lacks. The services
// screen, which has no spec, is a list the edge of the screen cuts.
const STATES = [...['Button', 'Card'].flatMap((name) => {
  const text = readFileSync(path.join(EXAMPLE, 'specs/components', `${name.toLowerCase()}.md`), 'utf8');
  return /^states: \[(.*)\]$/m.exec(text)![1]!.split(',').map((s) => [name, s.trim()] as const);
}), ['ServicesList', 'default'] as const];
const localeOf = (key: string) => MATRIX.configs.find((c) => c.key === key)!.config.locale;

describe.runIf(process.env['IZZY_DS_ANDROID_EMULATOR'] === '1')('the kit emulator test on the Compose example', () => {
  const run = 'emulator-contract';
  let out: string;
  let read: EmulatorRead;
  let results: RenderUnitResult[] = [];
  // Gradle's own output folder of its reports: emptied before the run, so what is in it after is of this run, whatever a clock says
  const reports = path.join(EXAMPLE, 'android/app/build/outputs/androidTest-results/connected');

  // where a second copy from the device goes (issue #258): below the app's build folder, a new folder for each read
  const copies = 'android/app/build/izzy-ds-copies';
  let reads = 0;
  /** The run's files as the rendered stage reads them, with what Gradle's copy lacks copied again from the device. */
  const collect = async (): Promise<EmulatorRun> => {
    const device = await chooseEmulator(runProcess, process.env, REPO);
    if (device.kind !== 'device') throw new Error(device.detail);
    const into = `${copies}/${++reads}`;
    mkdirSync(path.join(EXAMPLE, into), { recursive: true });
    return readEmulatorRun({ run: runProcess, env: process.env, cwd: REPO, serial: device.serial }, { root: EXAMPLE, buildDir: 'android/app/build', variant: 'debug', runId: run, into }, new ReadBudget());
  };
  afterAll(() => rmSync(path.join(EXAMPLE, copies), { recursive: true, force: true }));

  const logcat = (...args: string[]): string[] => [...(process.env['ANDROID_SERIAL'] ? ['-s', process.env['ANDROID_SERIAL']] : []), 'logcat', ...args];
  /**
   * The device's log, whole, kept beside the reports, which CI uploads when the run fails; gives its end. With the events,
   * where the system says which window it gives the focus of the input, and why (issue #244).
   */
  const deviceLog = (): Promise<string> =>
    keepOutput(adbCommand(process.env), logcat('-b', 'main,system,crash,kernel,events', '-d'), { file: path.join(reports, 'logcat.txt'), timeoutMs: 30_000 });

  beforeAll(async () => {
    out = tempDir('izzy-ds-emulator-');
    rmSync(reports, { recursive: true, force: true });
    expect(existsSync(reports)).toBe(false);
    // a buffer of the device's log that is full loses its beginning: room for the whole run
    await runProcess(adbCommand(process.env), logcat('-b', 'main,system,crash,events', '-G', '16M'), { cwd: REPO, timeoutMs: 15_000 });
    await keepRemoteSettingsOut(); // or the launcher may start again between two tests, and hide every app (issue #244)
    const p = '-Pandroid.testInstrumentationRunnerArguments.';
    // By package, the kit's and this repository's below it: AGP 9.4.1 hands the runner an argument only up to its first comma,
    // so of a list of classes the first alone would run, and nothing would say so
    await runWithin(path.join(EXAMPLE, 'android/gradlew'), [
      '-p', path.join(EXAMPLE, 'android'), '--no-daemon', '--console=plain', '--init-script', path.join(import.meta.dirname, 'device-tests.init.gradle'), ':app:connectedDebugAndroidTest',
      `${p}package=agency.izzy.ds.kit`, `${p}notClass=agency.izzy.ds.kit.IzzyDsEmulatorCapabilityTest`, `${p}izzyds.tier=nightly`, `${p}izzyds.components=Button:Card:ServicesList`, `${p}izzyds.run=${run}`,
      `-Pizzyds.run=${run}`, `-Pizzyds.out=${out}`, '-Pizzyds.record=:app:izzyDsRunRecordDebugAndroidTest', // as izzy-ds itself asks: the run's record
    ], { cwd: REPO, timeoutMs: 14 * 60_000, afterTimeout: () => stopOnDevice([APP, `${APP}.test`]), onFailure: async (r) => connectedFailure(reports, `${r.stdout}\n${r.stderr}`, await deviceLog()) });
    rmSync(path.join(EXAMPLE, copies), { recursive: true, force: true });
    const got = await collect();
    for (const said of [got.noPlan, got.summary, got.note]) if (said !== null) process.stdout.write(`izzy-ds emulator copy: ${said}\n`); // Gradle's own copy lost files
    read = got.read;
    results = [...read.results.values()];
  }, 15 * 60_000);

  // issue #178: the androidTest's own classpath, where Compose's test library asks for ATF beside the kit
  it('wrote which ATF the device tests ran with, and who asked for it', () => {
    const record = moduleRecordSchema.parse(JSON.parse(readFileSync(path.join(out, run, 'module.json'), 'utf8')));
    console.log(`izzy-ds run record atf ${JSON.stringify(record.atf)}`); // in the job's log on a green run too
    // the version the example's Compose BOM gives; written apart, as this file asks for no download and so is no part of the key
    // of the job's download cache (android-ci.test.ts)
    const compose = ['androidx.compose.ui:ui-test-junit4-accessibility-android', '1.12.1'].join(':');
    expect(record.atf).toEqual({ version: ATF_NOT_RUN_TABLE_VERSION, requestedBy: [compose, 'project :app'] });
  });

  // A class that was not asked for fails no Gradle run: the device tests' own report has to say that each ran (review 1 of #233, finding 13)
  it("ran this repository's own device tests, none of them skipped", () => {
    const files = globSync('**/TEST-*.xml', { cwd: reports });
    expect(files).toHaveLength(1);
    const classes = deviceClasses(readFileSync(path.join(reports, files[0]!), 'utf8'));
    // in the job's log on a green run too: which classes ran, and how many of their tests
    const ran = classes.map((c) => `${c.name}: ${c.passed} of ${c.tests} passed`);
    console.log(`izzy-ds device report\n${ran.join('\n')}`);
    for (const name of ['IzzyDsGalleryA11yTest', 'repo.ElementOrderDeviceTest', 'repo.WindowTouchesTest']) {
      const own = classes.find((c) => c.name === `agency.izzy.ds.kit.${name}`);
      expect(own, `${name}, where the report has ${ran.join('; ')}`).toBeDefined();
      expect(own!.passed, name).toBe(own!.tests);
    }
  });

  it('plans and answers every gallery state in every nightly configuration, with no file the reader refuses', () => {
    const keys = MATRIX.configs.filter((c) => c.tiers.includes('nightly')).map((c) => c.key);
    const expected = STATES.flatMap(([component, state]) => keys.map((key) => JSON.stringify([component, state, key]))).sort();
    expect(read.problems).toEqual([]);
    expect([...read.unitProblems]).toEqual([]);
    expect([...read.planned!].sort()).toEqual(expected);
    expect(results.map((x) => JSON.stringify([x.component, x.state, x.matrixKey])).sort()).toEqual(expected);
    for (const x of results) {
      expect(x, `${x.component}/${x.state} ${x.matrixKey}`).toMatchObject({ run, engine: 'emulator', error: null, a11yCompleted: true });
      expect(x.pseudoApplied).toBe(['en-XA', 'ar-XB'].includes(localeOf(x.matrixKey)) ? true : null);
    }
  });

  // Issue #258: Gradle's copy can lose files and still succeed. The loss itself cannot be brought about here, so files of
  // Gradle's copy of this run are taken away: a block of names, as the real loss was, and one cut short; then everything
  it('copies the files that Gradle\'s copy lacks from the device again, byte for byte', async () => {
    const names = globSync('**/*.json', { cwd: path.join(EXAMPLE, read.folder!) }).sort();
    const whole = new Map(names.map((name) => [name, readFileSync(path.join(EXAMPLE, read.folder!, name))]));
    const planned = read.planned!.size;
    expect(names).toHaveLength(planned + 1); // the plan, and a result for each unit
    const [gradles] = globSync(`android/app/build/outputs/connected_android_test_additional_output/debugAndroidTest/connected/*/izzy-ds/${run}`, { cwd: EXAMPLE });
    expect(gradles, "Gradle's own copy of this run").toBeDefined();
    const host = path.join(EXAMPLE, gradles!);
    const same = (got: EmulatorRun) => {
      expect(got).toMatchObject({ noPlan: null, summary: null });
      expect(got.lost.size).toBe(0);
      expect(got.read.folder!.startsWith(`${copies}/`)).toBe(true);
      expect(globSync('**/*.json', { cwd: path.join(EXAMPLE, got.read.folder!) }).sort()).toEqual(names);
      for (const [name, bytes] of whole) expect(readFileSync(path.join(EXAMPLE, got.read.folder!, name)).equals(bytes), name).toBe(true);
    };
    const results_ = names.filter((name) => name.startsWith('results'));
    for (const name of results_.slice(8, 82)) rmSync(path.join(host, name), { force: true });
    writeFileSync(path.join(host, results_[0]!), whole.get(results_[0]!)!.subarray(0, 1_000));
    const lost = results_.filter((name) => !existsSync(path.join(host, name))).length + 1; // 74 and the one cut short, unless Gradle lost more itself
    expect(lost).toBeGreaterThanOrEqual(75);
    const block = await collect();
    same(block);
    expect(block.note).toContain(`lost ${lost} of ${planned} results`);
    rmSync(host, { recursive: true });
    const all = await collect();
    same(all);
    expect(all.note).toContain("lost the run's plan");
    process.stdout.write(`izzy-ds copied again: ${block.note}\n`);
  }, 60_000);

  it('every NOT_RUN does not apply, is what Compose text never gives ATF or is of an element the edge cuts, and nothing is found but the inactive labels\' contrast', () => {
    const at = (x: RenderUnitResult, a: { check: string; id: number }) => `${x.component}/${x.state}@${x.matrixKey}: ${a.check} ${a.id}`;
    expect(results.flatMap((x) => (x.a11y ?? []).filter((a) => a.type === 'NOT_RUN' && !notRunDoesNotApply(a) && notRunNotAvailable(a) === null && !notRunAtScrollableEdge(a)).map((a) => at(x, a)))).toEqual([]);
    expect(results.flatMap((x) => (x.a11y ?? []).filter((a) => (a.type === 'ERROR' || a.type === 'WARNING') && !contrastOnInactive(a)).map((a) => at(x, a)))).toEqual([]);
  });

  it('gives the full size of each element the edge of the services list cuts: a target of 48 dp or more, or a text', () => {
    const cut = results.flatMap((x) => (x.a11y ?? []).filter(notRunAtScrollableEdge).map((a) => ({ unit: `${x.component}/${x.state}`, a })));
    expect(new Set(cut.map((c) => c.unit))).toEqual(new Set(['ServicesList/default']));
    // the services screen cuts a card's link in some configurations and a card's title in others
    expect(new Set(cut.map((c) => c.a.check))).toEqual(new Set(['TouchTargetSizeCheck', 'TextContrastCheck']));
    for (const { a } of cut) expect(a).toMatchObject({ elementAgainstScrollableEdge: true, elementFullSize: { cut: true } });
  });

  // What a spec's exception calls an element (#173): the services screen's list has a test tag of its own, its cards share one
  it("gives each element's own name with how many elements of the screen have it, also those off the screen", () => {
    const cards = readFileSync(path.join(EXAMPLE, 'android/app/src/main/kotlin/agency/izzy/ds/example/ui/services/ServiceCatalog.kt'), 'utf8').match(/^\s+ServiceEntry\(/gm)!.length;
    expect(cards).toBeGreaterThan(1);
    const names = results.filter((x) => x.component === 'ServicesList').flatMap((x) => (x.a11y ?? []).map((a) => a.elementName));
    expect(names).not.toContain(undefined); // the kit always writes the key
    const counts = (name: string) => [...new Set(names.filter((n) => n?.name === name).map((n) => n!.count))];
    expect({ list: counts('services.list'), cards: counts('services.card') }).toEqual({ list: [1], cards: [cards] });
  // each card is printed by the tag they share, and says which of them it is
  const places = results.filter((x) => x.component === 'ServicesList').flatMap((x) => (x.a11y ?? []).filter((a) => a.element === 'services.card').map((a) => a.elementPlace!));
  expect(places.length).toBeGreaterThan(0);
  expect(places.filter((p) => !(Number.isInteger(p) && p >= 1 && p <= cards))).toEqual([]);
  });

  // Issue #235: a tag is the printed name, whether or not `testTagsAsResourceId` makes it the resource name: the gallery's screen has that
  // on, the JVM's previews have not (kit-results-contract.int.test.ts asks the same of those)
  it('prints every element that has a name by that name', () => {
    const named = results.flatMap((x) => (x.a11y ?? []).filter((a) => a.elementName !== null).map((a) => ({ unit: `${x.component}/${x.state}@${x.matrixKey}`, a })));
    expect(named.filter(({ a }) => a.elementKind !== 'name' || a.element !== a.elementName!.name).map(({ unit, a }) => `${unit}: ${a.element} is ${a.elementName!.name}`)).toEqual([]);
    expect(new Set(named.map(({ a }) => a.element).filter((n) => n.startsWith('services.')))).toEqual(new Set(['services.list', 'services.card']));
  });

  // Issue #214: which live node an element is, by the identity of its accessibility node. A tagged element that is no live
  // node counts beside the nodes with its tag, and its place is then not known (LiveTree.kt)
  it('places every element among those of its name, in the order of the tree, and tells the one window it is in', () => {
    const all = results.flatMap((x) => (x.a11y ?? []).map((a) => ({ unit: `${x.component}/${x.state}@${x.matrixKey}`, a })));
    expect(all.filter(({ a }) => a.elementUnplaced !== null || a.elementWindow !== 1).map(({ unit, a }) => `${unit}: ${a.element} ${a.elementUnplaced}`)).toEqual([]);
    for (const x of results.filter((r) => r.component === 'ServicesList')) {
      const cards = (x.a11y ?? []).filter((a) => a.check === 'TouchTargetSizeCheck' && a.element === 'services.card').map((a) => a.elementPlace);
      expect(cards, x.matrixKey).toEqual([...new Set(cards)].sort((a, b) => a! - b!));
    }
    // for CI's log: the numbers of the elements without a name, which are the framework's own, on this engine
    const nameless = [...new Set(all.filter(({ a }) => a.elementKind === 'class').map(({ unit, a }) => `${unit.split('@')[0]} ${a.element}`))].sort();
    process.stdout.write(`elements printed by class: ${JSON.stringify(nameless)}\n`);
  });

  // The text by which an estimate of ATF is matched with the kit's measurement (text-contrast.ts, measuredEstimates; #167)
  it('gives the text of the element, and how many elements say it, on each contrast result about a text, and on no other result', () => {
    const all = results.flatMap((x) => (x.a11y ?? []).map((a) => ({ unit: `${x.component}/${x.state}@${x.matrixKey}`, a })));
    const contrast = all.filter(({ a }) => a.check === 'TextContrastCheck' && !(a.type === 'NOT_RUN' && notRunDoesNotApply(a)));
    const texts = [...new Set(contrast.map(({ a }) => a.elementText))];
    // written past Vitest, which prints no console line of a passing test: CI's log shows what the emulator's ATF gave
    process.stdout.write(`TextContrastCheck results about a text: ${contrast.length}, with the element's text: ${contrast.filter(({ a }) => a.elementText != null).length}; the texts: ${JSON.stringify(texts)}\n`);
    expect(contrast.filter(({ a }) => a.elementText == null).map(({ unit, a }) => `${unit}: ${a.element} ${a.id}`)).toEqual([]);
    expect(contrast.filter(({ a }) => !(a.elementTextCount! >= 1)).map(({ unit, a }) => `${unit}: ${a.elementText}`)).toEqual([]);
    expect(texts).toEqual(expect.arrayContaining(['SUBSCRIBE', 'VIEW DETAILS']));
    expect(all.filter(({ a }) => a.check !== 'TextContrastCheck' && (a.elementText !== null || a.elementTextCount !== null)).map(({ unit, a }) => `${unit}: ${a.check}`)).toEqual([]);
  });

  it('records an element inside a control that is not enabled as such, and only on the inactive states', () => {
    const inactive = new Set(results.filter((x) => (x.a11y ?? []).some((a) => a.elementOrAncestorNotEnabled)).map((x) => `${x.component}/${x.state}`));
    expect([...inactive].sort()).toEqual(['Button/disabled', 'Button/loading']);
  });

  it("ATF reads each configuration's locale, not the device's: its English-only link check is off exactly where the locale is not English", () => {
    const englishOnly = (x: RenderUnitResult) => (x.a11y ?? []).some((a) => a.check === 'LinkPurposeUnclearCheck' && a.type === 'NOT_RUN' && a.id === 1);
    const off = new Set(results.filter(englishOnly).map((x) => localeOf(x.matrixKey)));
    const on = new Set(results.filter((x) => !englishOnly(x)).map((x) => localeOf(x.matrixKey)));
    expect([...off].sort()).toEqual(['ar-XB', 'fr']);
    expect([...on].sort()).toEqual(['en', 'en-XA']);
  });
});
