// `izzy-ds update` and the Android CI workflow: the workflow is the kit's own file and has two forms (workflow.ts), chosen
// by whether the kit the package ships has the preview tester. The same project, once with a package whose kit lacks the
// tester and once with one that has it: the update that brings the tester plans the full job. Every repo, package and kit
// here is a labelled test input; the project's Gradle files are test/fixtures/android/install-app.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { androidInstallSteps } from '../../src/adapters/android/install.js';
import { kitFiles } from '../../src/adapters/android/kit-catalog.js';
import { androidOptionsSchema } from '../../src/adapters/android/options.js';
import { CI_RENDERED_SOURCES, PREVIEW_TESTER_SOURCE } from '../../src/adapters/android/versions.js';
import { ANDROID_WORKFLOW_PATH, SOURCE_ONLY_STEP_NAME } from '../../src/adapters/android/workflow.js';
import { CONFIG_PATH } from '../../src/core/config.js';
import { packageRoot } from '../../src/core/package-root.js';
import type { InstallContext } from '../../src/core/seams.js';
import { applyPlan } from '../../src/lifecycle/plan/apply.js';
import { recordPlan } from '../../src/lifecycle/plan/consent.js';
import { writePlan } from '../../src/lifecycle/plan/plan-file.js';
import type { Plan } from '../../src/lifecycle/plan/types.js';
import { planSetup, type SetupOptions } from '../../src/lifecycle/setup.js';
import { planUpdate } from '../../src/lifecycle/update.js';
import { planWire } from '../../src/lifecycle/wire/wire.js';
import { tempDir } from '../helpers/temp.js';
import { copyFixture } from '../helpers/tokens-fixture.js';
import { lifecycleStub } from './helpers/adapter-stub.js';
import { fakeRunner } from './helpers/apply-fixture.js';

const SLOW = 120_000;
const DATE = '2026-12-05'; // test input
const PLANNED = `${DATE}T09:00:00.000Z`; // test input
const LATER = `${DATE}T10:00:00.000Z`; // test input
const OWNER = '@octo-org/design-system'; // test input
const APP = path.join(packageRoot(), 'test/fixtures/android/install-app/android');

const write = (root: string, rel: string, data: string) => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), data);
};
const read = (root: string, rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');

/** A package root (test input): the real package's templates/ and skills/, and a package.json. */
function pkgRoot(): string {
  const dir = tempDir('izzy-ds-pkg-');
  for (const sub of ['templates', 'skills']) fs.cpSync(path.join(packageRoot(), sub), path.join(dir, sub), { recursive: true });
  write(dir, 'package.json', JSON.stringify({ name: 'izzy-ds', version: JSON.parse(read(packageRoot(), 'package.json')).version }, null, 2) + '\n');
  return dir;
}

/** A kit folder (test input): the real kit's shipped files, of its rendered tests (CI_RENDERED_SOURCES) only `sources`. */
async function kit(sources: readonly string[]): Promise<string> {
  const real = path.join(packageRoot(), 'native/android/kit');
  const dir = tempDir('izzy-ds-kit-');
  for (const f of await kitFiles(real)) if (!CI_RENDERED_SOURCES.includes(f)) write(dir, f, read(real, f));
  write(dir, 'kit-files.json', read(real, 'kit-files.json'));
  for (const f of sources) write(dir, f, '// a kit test source (test input)\n');
  return dir;
}

function androidWith(kitDir: string) {
  const stub = lifecycleStub('android', { detect: true });
  stub.installSteps = async (ctx: InstallContext) => androidInstallSteps(ctx, kitDir);
  stub.optionsSchema = androidOptionsSchema; // setup checks the installer's options against it
  return stub;
}

describe('update: the Android workflow follows the kit the package ships', { timeout: SLOW }, () => {
  it('a kit without the tester plans the source-only job; the update that brings the tester plans the full one', async () => {
    const root = await copyFixture('basic');
    fs.rmSync(path.join(root, CONFIG_PATH));
    write(root, 'PRODUCT.md', '# Product (test input)\n');
    write(root, 'package.json', JSON.stringify({ name: '@acme/web-app', version: '1.0.0', private: true }, null, 2) + '\n');
    write(root, 'package-lock.json', '{ "lockfileVersion": 3 }\n');
    const env: NodeJS.ProcessEnv = { XDG_CONFIG_HOME: path.join(tempDir('izzy-ds-user-'), 'config') };
    const pkg = pkgRoot();
    const apply = async (plan: Plan) => {
      expect(plan.conflicts).toEqual([]);
      await recordPlan(root, plan, env);
      await writePlan(root, plan, env, { pkgRoot: pkg });
      const result = await applyPlan(root, { confirmedDigest: plan.digest, consented: true, env, today: () => DATE, runner: fakeRunner().runner, pkgRoot: pkg });
      expect(result.status).toBe('applied');
    };
    await apply(await planWire(root, 'init', { createdAt: PLANNED, agents: ['claude-code'] }, { adapters: [], pkgRoot: pkg, env }));
    const setup: SetupOptions = { createdAt: PLANNED, mode: 'init', role: 'both', locales: ['en'], sourceLocale: 'en', a11y: 'AA', owners: [OWNER], prefix: 'fx', agents: ['claude-code'] };
    const web = lifecycleStub('web', { detect: true });
    await apply(await planSetup(root, setup, { adapters: [web], pkgRoot: pkg, env }));

    // the project becomes an Android one: its Gradle files, the platform in the config, and a token set that maps every
    // Material 3 role (the kit's example set; the basic fixture's has no status or border colours)
    fs.cpSync(APP, path.join(root, 'android'), { recursive: true });
    fs.rmSync(path.join(root, 'tokens'), { recursive: true });
    fs.cpSync(path.join(packageRoot(), 'examples/izzy/tokens'), path.join(root, 'tokens'), { recursive: true });
    fs.rmSync(path.join(root, 'android/README.md'), { force: true });
    const config = JSON.parse(read(root, CONFIG_PATH)) as { platforms: Record<string, unknown>; outputs: string[] };
    config.outputs = [...config.outputs, 'android'];
    config.platforms['android'] = { level: 'strict', source: [], generated: [], components: [], galleries: [], translations: [], options: { gradleRoot: 'android', module: ':app', variant: 'debug' } };
    write(root, CONFIG_PATH, JSON.stringify(config, null, 2) + '\n');

    const stepText = (plan: Plan) => {
      const s = plan.steps.find((x) => x.kind === 'create' && x.path === ANDROID_WORKFLOW_PATH);
      return s !== undefined && s.kind === 'create' ? s.contents : undefined;
    };
    // 1. a package whose kit has no tester: the update creates the source-only job
    const without = await planUpdate(root, { createdAt: LATER }, { adapters: [web, androidWith(await kit([]))], pkgRoot: pkg, env });
    const first = stepText(without);
    expect(first).toContain(SOURCE_ONLY_STEP_NAME);
    expect(first).not.toMatch(/emulator-runner|kvm/i);
    await apply(without);
    expect(read(root, ANDROID_WORKFLOW_PATH)).toBe(first);
    // review F6: update never edits the project's config (review 2 V07); a config with platforms.android and no source gets
    // the note naming the config and the init that fills it
    expect(without.notes).toContainEqual(
      expect.stringMatching(/^android: update leaves the project's own files alone, so it doesn't plan [^;]*\.izzy-ds\/config\.json platforms\.android \(set-platform-config\)[^;]*; to plan them, run \S+(?: \S+)* init --scaffold .*--platforms \S*android\S* and apply its plan$/),
    );
    // which the developer follows: the init fills the lists, and applying it writes them
    const noKitTester = await kit([]);
    await apply(await planSetup(root, { ...setup, createdAt: `${DATE}T10:10:00.000Z`, platforms: ['web', 'android'] }, { adapters: [web, androidWith(noKitTester)], pkgRoot: pkg, env }));
    const lists = (JSON.parse(read(root, CONFIG_PATH)) as { platforms: { android: { source: string[]; translations: string[] } } }).platforms.android;
    expect(lists.source).toEqual(['android/app/src/{main,debug}/**/*.kt', 'android/**/src/main/res/layout*/**/*.xml', 'android/**/src/main/**/*.kt']);
    expect(lists.translations).toEqual(['android/app/src/main/res/values*/strings*.xml', 'android/**/src/main/res/values*/strings.xml']);
    // 1a. R01: an update at the same version, with the same kit, plans nothing: no step, above all no delete of a kit file
    const same = await planUpdate(root, { createdAt: `${DATE}T10:15:00.000Z` }, { adapters: [web, androidWith(noKitTester)], pkgRoot: pkg, env });
    expect(same.steps).toEqual([]);
    expect(same.notes.filter((n) => n.includes('config.json'))).toEqual([]);
    // 1b. the tester alone (Task 22 before Task 24): still the source-only job, or CI would boot an emulator and fail
    const testerOnly = await planUpdate(root, { createdAt: `${DATE}T10:30:00.000Z` }, { adapters: [web, androidWith(await kit([PREVIEW_TESTER_SOURCE]))], pkgRoot: pkg, env });
    expect(testerOnly.steps.some((s) => s.kind === 'create' && s.path === ANDROID_WORKFLOW_PATH && s.contents !== first)).toBe(false);
    // 2. the same project, a package whose kit has the tester: the update plans the full job in its place
    const withTester = await planUpdate(root, { createdAt: `${DATE}T11:00:00.000Z` }, { adapters: [web, androidWith(await kit(CI_RENDERED_SOURCES))], pkgRoot: pkg, env });
    const second = stepText(withTester);
    expect(second).toMatch(/android-emulator-runner/);
    expect(second).not.toContain(SOURCE_ONLY_STEP_NAME);
    expect(withTester.conflicts).toEqual([]);
    await apply(withTester);
    expect(read(root, ANDROID_WORKFLOW_PATH)).toBe(second);
    // 2a. R01 again with the full kit: the next update at the same version plans nothing
    const again = await planUpdate(root, { createdAt: `${DATE}T11:30:00.000Z` }, { adapters: [web, androidWith(await kit(CI_RENDERED_SOURCES))], pkgRoot: pkg, env });
    expect(again.steps).toEqual([]);
    // 3. and the kit's tester source is installed with it
    expect(fs.existsSync(path.join(root, '.izzy-ds/android', PREVIEW_TESTER_SOURCE))).toBe(true);

    // 4. issue #189: the team's choice of Gradle cache is an option, so the file stays the kit's: update writes the
    // changed line, both ways, with no conflict, and then has nothing left to plan
    let hour = 12;
    const updateNow = async () => planUpdate(root, { createdAt: `${DATE}T${hour++}:00:00.000Z` }, { adapters: [web, androidWith(await kit(CI_RENDERED_SOURCES))], pkgRoot: pkg, env });
    const chooseCache = (gradleCache: string) => {
      const c = JSON.parse(read(root, CONFIG_PATH)) as { platforms: { android: { options: Record<string, unknown> } } };
      c.platforms.android.options.gradleCache = gradleCache;
      write(root, CONFIG_PATH, JSON.stringify(c, null, 2) + '\n');
    };
    const enhanced = second!.replace('cache-provider: basic\n', 'cache-provider: enhanced\n');
    expect(enhanced).not.toBe(second);
    for (const [value, text] of [['enhanced', enhanced], ['basic', second!]] as const) {
      chooseCache(value);
      const changed = await updateNow();
      expect(changed.conflicts, value).toEqual([]);
      // the one file, and the fetch of the tools that goes with every plan that changes a file
      expect(changed.steps.map((s) => ('path' in s ? s.path : s.kind)), value).toEqual([ANDROID_WORKFLOW_PATH, 'run']);
      await apply(changed);
      expect(read(root, ANDROID_WORKFLOW_PATH), value).toBe(text);
      expect((await updateNow()).steps, value).toEqual([]);
    }
    // 5. a value that is neither is refused, with the two named, and nothing is planned
    chooseCache('external');
    await expect(updateNow()).rejects.toThrow(/platforms\.android\.options\.gradleCache.*"basic".*"enhanced"/);
    // 6. the same line changed by hand makes the file the team's: update stops at it
    chooseCache('basic');
    write(root, ANDROID_WORKFLOW_PATH, enhanced);
    const edited = await updateNow();
    expect(edited.conflicts).toEqual([expect.objectContaining({ path: ANDROID_WORKFLOW_PATH, reason: expect.stringContaining('modified locally') })]);
    // 7. the line put back as izzy-ds wrote it, then the option, then update: this goes on too
    write(root, ANDROID_WORKFLOW_PATH, second!);
    chooseCache('enhanced');
    const moved = await updateNow();
    expect(moved.conflicts).toEqual([]);
    expect(moved.steps.map((s) => ('path' in s ? s.path : s.kind))).toEqual([ANDROID_WORKFLOW_PATH, 'run']);
    await apply(moved);
    expect(read(root, ANDROID_WORKFLOW_PATH)).toBe(enhanced);
    // and the choice can be taken back
    chooseCache('basic');
    const back = await updateNow();
    expect(back.conflicts).toEqual([]);
    await apply(back);
    expect(read(root, ANDROID_WORKFLOW_PATH)).toBe(second);
    // 8. issue #207, the issue's four steps: 'basic' is installed and recorded; the team changes the line by hand and then
    // sets the option to the same value, with the edit left in place. The file is what izzy-ds writes now, so update records
    // it, with no byte of it changed and no fetch of the tools
    write(root, ANDROID_WORKFLOW_PATH, enhanced);
    chooseCache('enhanced');
    const same2 = await updateNow();
    expect(same2.conflicts).toEqual([]);
    expect(same2.steps).toEqual([expect.objectContaining({ kind: 'record', path: ANDROID_WORKFLOW_PATH })]);
    await apply(same2);
    expect(read(root, ANDROID_WORKFLOW_PATH)).toBe(enhanced);
    expect((await updateNow()).steps).toEqual([]);
    // and the option is taken back with no "modified locally"
    chooseCache('basic');
    const undone = await updateNow();
    expect(undone.conflicts).toEqual([]);
    await apply(undone);
    expect(read(root, ANDROID_WORKFLOW_PATH)).toBe(second);
  });
});
