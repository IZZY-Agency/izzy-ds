// The kit's emulator accessibility test against the format izzy-ds reads and its judge (Plan 6 Task 24): a real connected
// run of the Compose example on a booted API 35 emulator, collected and read by the stage's own code. It needs the
// Android tooling and exactly one emulator (ANDROID_SERIAL names it), so it runs only with IZZY_DS_ANDROID_EMULATOR=1.
// The same run has device-tests/WindowTouchesTest.kt: which windows take the touches of the screen under them (#215),
// and device-tests/ElementOrderDeviceTest.kt: which live node each element is, and their order (#214).
import { randomUUID } from 'node:crypto';
import { existsSync, globSync, lstatSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { ATF_NOT_RUN_TABLE_VERSION, contrastOnInactive, notRunAtScrollableEdge, notRunDoesNotApply, notRunNotAvailable } from '../../../src/adapters/android/atf-not-run.js';
import { lookLine, readEmulatorRun, type EmulatorRun } from '../../../src/adapters/android/copy-again.js';
import { ADDITIONAL_OUTPUT, adbCommand, chooseEmulator, type EmulatorRead } from '../../../src/adapters/android/emulator.js';
import { runProcess } from '../../../src/adapters/android/exec.js';
import { moduleRecordSchema, ReadBudget, type RenderUnitResult } from '../../../src/adapters/android/render-results.js';
import { copyPlaces } from '../../helpers/copy-places.js';
import { keepOutput } from '../../helpers/device-log.js';
import { connectedFailure, deviceClasses } from '../../helpers/device-report.js';
import { CHOOSE_MS, COLLECT_MS, copiesLostFilesAgain, LOST_COPIES_MS } from '../../helpers/lost-copies.js';
import { keepRemoteSettingsOut } from '../../helpers/remote-settings.js';
import { runWithin } from '../../helpers/run-within.js';
import { stopOnDevice } from '../../helpers/stop-on-device.js';
import { tempDir } from '../../helpers/temp.js';

const REPO = path.join(import.meta.dirname, '../../..');
const EXAMPLE = path.join(REPO, 'examples/izzy');
const GRADLE_MS = 29 * 60_000; // 4 x its usual time (434 s, the median of 15 green runs), as the job's own limit in ci.yml (issue #261)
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
  const run = `emulator-contract-${randomUUID().slice(0, 8)}`; // of this invocation alone: no file of an earlier one can stand for it
  let out: string;
  let read: EmulatorRead;
  let results: RenderUnitResult[] = [];
  let files: string[] = []; // what the run left, by its path from the run's folder
  // Gradle's own output folder of its reports: emptied before the run, so what is in it after is of this run, whatever a clock says
  const reports = path.join(EXAMPLE, 'android/app/build/outputs/androidTest-results/connected');

  let copyPlace: () => string; // where a second copy from the device goes (issue #258): a new folder for each read
  /** The run's files as the rendered stage reads them, with what Gradle's copy lacks copied again from the device. */
  const collect = async (): Promise<EmulatorRun> => {
    const device = await chooseEmulator(runProcess, process.env, REPO, CHOOSE_MS);
    if (device.kind !== 'device') throw new Error(device.detail);
    const into = copyPlace();
    return readEmulatorRun({ run: runProcess, env: process.env, cwd: REPO, serial: device.serial }, { root: EXAMPLE, buildDir: 'android/app/build', variant: 'debug', runId: run, into, intact: async () => lstatSync(path.join(EXAMPLE, into)).isDirectory() }, new ReadBudget());
  };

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
    ], { cwd: REPO, timeoutMs: GRADLE_MS, afterTimeout: () => stopOnDevice([APP, `${APP}.test`]), onFailure: async (r) => connectedFailure(reports, `${r.stdout}\n${r.stderr}`, await deviceLog()) });
    copyPlace = copyPlaces(EXAMPLE, 'android/app/build'); // the build made that folder
    const got = await collect();
    for (const said of [got.noPlan, got.summary, got.note]) if (said !== null) process.stdout.write(`izzy-ds emulator copy: ${said}\n`); // Gradle's own copy lost files
    read = got.read;
    results = [...read.results.values()];
    files = globSync('**/*.json', { cwd: path.join(EXAMPLE, read.folder!) }); // now: a test below takes files of that folder away
  }, GRADLE_MS + 60_000 + COLLECT_MS); // a minute for what the setup does beside them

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
  // Gradle's copy of this run are taken away
  it('copies the files that Gradle\'s copy lacks from the device again, byte for byte', async () => {
    const connected = `android/app/build/${ADDITIONAL_OUTPUT}/debugAndroidTest/connected`;
    process.stdout.write(`izzy-ds copied again: ${await copiesLostFilesAgain({ root: EXAMPLE, connected, run, read, collect })}\n`);
  }, LOST_COPIES_MS);

  // the line that asks the device what it holds, which is run only once a copy failed: in the device's own shell
  it('is told by the device which files of the run it holds, and that it holds none of another run', async () => {
    const device = process.env['ANDROID_SERIAL'] ? ['-s', process.env['ANDROID_SERIAL']] : [];
    const look = (id: string) => runProcess(adbCommand(process.env), [...device, 'shell', lookLine(id)], { cwd: REPO, timeoutMs: CHOOSE_MS });
    const held = await look(run);
    const lines = held.stdout.trim().split(/\r?\n/);
    expect({ code: held.code, last: lines.at(-1), stderr: held.stderr }).toEqual({ code: 0, last: 'izzy-ds:held', stderr: '' });
    expect(lines.at(-2)).toBe('izzy-ds:empty'); // after it the files with nothing in them: none
    expect(lines.slice(0, -2).sort()).toEqual(files.map((name) => `./${name}`).sort());
    const other = await look(`${run}-other`);
    expect({ code: other.code, said: other.stdout.trim(), stderr: other.stderr }).toEqual({ code: 0, said: 'izzy-ds:absent', stderr: '' });
  }, 2 * CHOOSE_MS + 60_000);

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
