// The kit's JVM preview tester against the format izzy-ds reads (Plan 6 Task 22): a real Gradle run of the Compose
// example writes the files, and the strict schemas of render-results.ts read them. It needs the Android tooling (a JDK 21
// in JAVA_HOME, the SDK in ANDROID_HOME) and minutes, so it runs only with IZZY_DS_ANDROID_INTEGRATION=1.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ATF_NOT_RUN_TABLE_VERSION, contrastOnInactive, notRunDoesNotApply, notRunNotAvailable } from '../../../src/adapters/android/atf-not-run.js';
import {
  galleryListSchema, moduleRecordSchema, plannedRunSchema, renderUnitResultSchema, resultFile, type RenderUnitResult,
} from '../../../src/adapters/android/render-results.js';
import { runWithin } from '../../helpers/run-within.js';
import { tempDir } from '../../helpers/temp.js';

const REPO = path.join(import.meta.dirname, '../../..');
const EXAMPLE = path.join(REPO, 'examples/izzy');
const MATRIX = JSON.parse(readFileSync(path.join(EXAMPLE, 'tokens-dist/android/izzy-ds-render-matrix.json'), 'utf8')) as {
  configs: { key: string; tiers: string[]; screenshotEngine: string; config: { locale: string } }[];
};

/** The one-line `states: [a, b]` of a spec's front matter. */
const specStates = (name: string): string[] => {
  const text = readFileSync(path.join(EXAMPLE, 'specs/components', `${name.toLowerCase()}.md`), 'utf8');
  const line = /^states: \[(.*)\]$/m.exec(text)![1]!;
  return line.split(',').map((s) => s.trim());
};

const readJson = (file: string): unknown => JSON.parse(readFileSync(file, 'utf8'));

describe.runIf(process.env['IZZY_DS_ANDROID_INTEGRATION'] === '1')('the kit preview tester on the Compose example', () => {
  it('writes a plan, a gallery and one result per Button state, and the services screen, and PR key, each read by the strict schemas', async () => {
    const out = tempDir('izzy-ds-contract-');
    const run = 'contract';
    const gradlew = path.join(EXAMPLE, 'android/gradlew');
    await runWithin(gradlew, [
      '-p', path.join(EXAMPLE, 'android'), '--no-daemon', '--console=plain', ':app:compareRoborazziDebug',
      '-Pizzyds.tier=pr', '-Pizzyds.components=Button,ServicesList', `-Pizzyds.run=${run}`, '-Pizzyds.a11y=jvm', `-Pizzyds.out=${out}`, '-Pizzyds.record=:app:izzyDsRunRecordDebugUnitTest',
    ], { cwd: REPO, timeoutMs: 14 * 60_000 });
    const dir = path.join(out, run);

    // issue #178: which ATF Gradle resolved for these tests and who asked for it, as coordinates and project paths
    expect(moduleRecordSchema.parse(readJson(path.join(dir, 'module.json'))).atf).toEqual({ version: ATF_NOT_RUN_TABLE_VERSION, requestedBy: ['project :app'] });

    const top = readdirSync(dir);
    const plans = top.filter((f) => /^planned-.*\.json$/.test(f));
    const galleries = top.filter((f) => /^gallery-.*\.json$/.test(f));
    expect(plans.length).toBeGreaterThan(0);
    expect(galleries.length).toBeGreaterThan(0);
    const planned = new Set<string>();
    for (const f of plans) {
      const plan = plannedRunSchema.parse(readJson(path.join(dir, f)));
      expect(plan).toMatchObject({ run, engine: 'jvm' });
      for (const p of plan.planned) planned.add(JSON.stringify([p.component, p.state, p.matrixKey]));
    }
    for (const f of galleries) {
      const gallery = galleryListSchema.parse(readJson(path.join(dir, f)));
      expect(gallery.run).toBe(run);
      expect(gallery.entries.length).toBeGreaterThan(0);
    }

    const keys = new Set(MATRIX.configs.map((c) => c.key));
    const prJvm = MATRIX.configs.filter((c) => c.tiers.includes('pr') && c.screenshotEngine === 'jvm').map((c) => c.key);
    const states = [...specStates('Button').map((state) => ['Button', state]), ['ServicesList', 'default']];
    const expected = new Set(states.flatMap((s) => prJvm.map((key) => JSON.stringify([...s, key]))));
    expect([...planned].sort()).toEqual([...expected].sort());

    const results: RenderUnitResult[] = [];
    for (const f of readdirSync(path.join(dir, 'results'))) {
      const result = renderUnitResultSchema.parse(readJson(path.join(dir, 'results', f)));
      expect(`results/${f}`).toBe(resultFile(result.component, result.state, result.matrixKey));
      expect(keys.has(result.matrixKey)).toBe(true);
      expect(result).toMatchObject({ run, engine: 'jvm', error: null, a11yCompleted: true });
      expect(result.screenshot).not.toBeNull();
      expect(existsSync(path.join(dir, result.screenshot!.path))).toBe(true);
      results.push(result);
    }
    expect(results.map((x) => JSON.stringify([x.component, x.state, x.matrixKey])).sort()).toEqual([...expected].sort());

    // issue #235: a tag is the printed name, though a preview does not ask Compose to make it the resource name, as the gallery's
    // screen on the emulator does (kit-emulator-contract.int.test.ts asks the same there)
    const named = results.flatMap((x) => (x.a11y ?? []).filter((a) => a.elementName !== null));
    expect(named.filter((a) => a.elementKind !== 'name' || a.element !== a.elementName!.name).map((a) => `${a.element} is ${a.elementName!.name}`)).toEqual([]);
    expect(new Set(named.map((a) => a.element).filter((n) => n.startsWith('services.')))).toEqual(new Set(['services.list', 'services.card']));

    const button = results.filter((x) => x.component === 'Button');
    // the NOT_RUN ruling on real output: every NOT_RUN of a component the example ships does not apply, or is one of
    // what Compose text never gives ATF (TextContrastCheck 4, TextSizeCheck 6)
    const unexplained = button.flatMap((x) => (x.a11y ?? [])
      .filter((a) => a.type === 'NOT_RUN' && !notRunDoesNotApply(a) && notRunNotAvailable(a) === null)
      .map((a) => `${x.state}@${x.matrixKey}: ${a.check} ${a.id}`));
    expect(unexplained).toEqual([]);
    // no ERROR or WARNING on the Button, except the label's estimated contrast on a disabled or loading one
    const findings = button.flatMap((x) => (x.a11y ?? [])
      .filter((a) => (a.type === 'ERROR' || a.type === 'WARNING') && !contrastOnInactive(a))
      .map((a) => `${x.state}@${x.matrixKey}: ${a.type} ${a.check} ${a.id} at ${a.element}`));
    expect(findings).toEqual([]);
    const inactive = new Set(button.filter((x) => (x.a11y ?? []).some(contrastOnInactive)).map((x) => x.state));
    expect([...inactive].sort()).toEqual(['disabled', 'loading']);
  }, 15 * 60_000);
});
