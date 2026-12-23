// Plan 6 Task 27: the Android pieces the package ships (native/android: two detekt rules JARs and the Gradle test kit)
// are built and tested by ci.yml's `android-native` job, and built for the package by release.yml's `native-android`
// job. The contract every native job of the release meets is test/repo/release.test.ts; what is held here is Android's
// own: the JDK, no cache in a release build, and that ci.yml runs the very commands the release will run.
// One describe per job: another Android job of ci.yml gets a describe of its own.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { ANDROID_ACTION_PINS, KVM_STEP } from '../../src/adapters/android/workflow.js';
import { ACTION_PINS } from '../../src/lifecycle/ci/pins.js';
import { tempDir } from '../helpers/temp.js';

interface Step { id?: string; name?: string; uses?: string; run?: string; if?: unknown; with?: Record<string, unknown>; env?: Record<string, unknown> }
interface Job { needs?: string | string[]; 'runs-on'?: string; permissions?: unknown; environment?: unknown; 'timeout-minutes'?: number; steps?: Step[] }
const workflow = (name: string) => parse(readFileSync(`.github/workflows/${name}`, 'utf8')) as { jobs: Record<string, Job> };
const ci = workflow('ci.yml');
const release = workflow('release.yml');
const compat = JSON.parse(readFileSync('compat.json', 'utf8')) as { tools: Record<string, string> };

/** The job, or an empty one, so that a missing job fails each test and not the whole file. */
const job = (wf: { jobs: Record<string, Job> }, id: string): Job => wf.jobs[id] ?? {};
const runs = (j: Job) => (j.steps ?? []).flatMap((s) => (s.run === undefined ? [] : [s.run.trim()]));
const uses = (j: Job) => (j.steps ?? []).flatMap((s) => (s.uses === undefined ? [] : [s.uses]));
const withOf = (j: Job, pin: string) => (j.steps ?? []).find((s) => s.uses === pin)?.with;

// gradle/actions is one repository at one commit: wrapper-validation is pinned where setup-gradle is
const WRAPPER_VALIDATION = ANDROID_ACTION_PINS.setupGradle.uses.replace('/setup-gradle@', '/wrapper-validation@');
// v7.0.2, the action release.yml's pack job uploads with
const UPLOAD = 'actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9';
const BUILD = 'node scripts/build-native-android.mjs --no-manifest';
const KIT_FIXTURE_TEST = 'native/android/kit/src/test/kotlin/agency/izzy/ds/gradle/KitFixtureTest.kt';
const CHECK = 'node scripts/build-native-android.mjs --check';
const ARCHIVE = 'tar --format=ustar -cf native-android.tar native-dist/android';

describe("ci.yml's android-native job", () => {
  const native = job(ci, 'android-native');

  it('runs on Linux with the measured limit', () => {
    expect(native['runs-on']).toBe('ubuntu-24.04');
    expect(native['timeout-minutes']).toBe(53);
  });

  it('sets up the pinned JDK, a validated Gradle wrapper, Gradle and Node, before any command', () => {
    expect(uses(native)).toEqual([ACTION_PINS.checkout.uses, ANDROID_ACTION_PINS.setupJava.uses, WRAPPER_VALIDATION, ANDROID_ACTION_PINS.setupGradle.uses, ACTION_PINS.setupNode.uses]);
    expect((native.steps ?? []).slice(0, 5).every((s) => s.run === undefined)).toBe(true);
    expect(withOf(native, ACTION_PINS.checkout.uses)).toEqual({ 'persist-credentials': false });
    expect(withOf(native, ANDROID_ACTION_PINS.setupJava.uses)).toEqual({ distribution: 'temurin', 'java-version': '21' });
    expect(compat.tools.java).toBe('21');
    // the action's MIT-licensed cache; without the input it takes its proprietary one
    expect(withOf(native, ANDROID_ACTION_PINS.setupGradle.uses)).toEqual({ 'cache-provider': 'basic' });
    expect(withOf(native, ACTION_PINS.setupNode.uses)).toEqual({ 'node-version-file': '.nvmrc', cache: 'npm' });
  });

  // The payload the tests run on is what the release would ship: built, archived, unpacked and recorded by the release's
  // own commands, so a JAR lost on the way, or an archive the release refuses, fails here and not on a tag.
  it("builds the payload with the release's commands, then tests the unpacked payload", () => {
    expect(runs(native).filter((r) => r !== sdkCheck?.run?.trim())).toEqual([
      'npm ci',
      'npm run build',
      BUILD,
      ARCHIVE,
      'mkdir native-staging && mv native-android.tar native-staging/ && rm -r native-dist',
      'node scripts/unpack-native.mjs native-staging android',
      CHECK,
      'node scripts/write-native-manifest.mjs',
      'node scripts/write-native-manifest.mjs --check',
      'IZZY_DS_ANDROID_E2E=1 IZZY_DS_ANDROID_PAYLOAD=1 npx vitest run test/scripts/build-native-android.e2e.test.ts',
      'native/android/gradlew -p native/android check',
      'native/android/gradlew -p native/android/kit test',
      'node dist/cli/index.js tools fetch android --all',
      'IZZY_DS_REQUIRE_ANDROID_TOOLS=1 npx vitest run test/adapters/android/detekt.real.test.ts test/adapters/android/source.real.test.ts',
      'IZZY_DS_ANDROID_INTEGRATION=1 IZZY_DS_ANDROID_PAYLOAD=1 npx vitest run test/integration/android',
    ]);
  });

  // The kit's tests skip where there is no SDK, or not the platform their fixture apps compile against (KitFixtureTest.kt,
  // needsAndroidSdk), and Gradle still succeeds: the job must stop there instead.
  const steps = native.steps ?? [];
  const kitTests = steps.findIndex((s) => s.run === 'native/android/gradlew -p native/android/kit test');
  const sdkCheck = steps[kitTests - 1];
  it.skipIf(process.platform === 'win32')("fails, right before the kit's tests, without the SDK platform they need", () => {
    const need = /^\s*const val COMPILE_SDK = (\d+)$/m.exec(readFileSync(KIT_FIXTURE_TEST, 'utf8'))?.[1];
    expect(need).toMatch(/^\d+$/);
    const run = (home: Record<string, string>) => spawnSync('bash', ['-e', '-c', sdkCheck?.run ?? 'exit 99'], { encoding: 'utf8', env: { PATH: process.env.PATH, ...home } });
    const check = (folders: string[]) => {
      const sdk = path.join(tempDir('izzy-ds-sdk-'), 'sdk');
      mkdirSync(sdk);
      for (const f of folders) {
        mkdirSync(path.join(sdk, 'platforms', f), { recursive: true });
        writeFileSync(path.join(sdk, 'platforms', f, 'android.jar'), ''); // test input
      }
      return run({ ANDROID_HOME: sdk });
    };
    expect(check([`android-${need}.0`]).status).toBe(0);
    expect(check([`android-${need}`]).status).toBe(0);
    for (const without of [[], ['android-36'], [`android-${need}0`]]) {
      const r = check(without);
      expect(r.status, String(without)).toBe(1);
      expect(r.stdout).toMatch(/^::error::.*platform \d+/m);
    }
    // unset or empty, the path would start at the root of the disk; the kit's tests skip on each of these
    const file = path.join(tempDir('izzy-ds-sdk-'), 'file');
    writeFileSync(file, ''); // test input
    for (const home of [null, '', `${file}-missing`, file]) {
      const r = run(home === null ? {} : { ANDROID_HOME: home });
      expect(r.status, String(home)).toBe(1);
      expect(r.stdout).toMatch(/^::error::ANDROID_HOME names no folder/m);
    }
  });

  it('has no condition and nothing that may fail, on the job or a step', () => {
    expect(native.steps).toBeDefined();
    for (const s of [native, ...steps]) {
      expect(s).not.toHaveProperty('if');
      expect(s).not.toHaveProperty('continue-on-error');
    }
  });
});

// The Compose example is checked as a team's app is: by the steps of the workflow that the installer wrote into it, which
// runs in no repository of ours, with izzy-ds built from this checkout.
describe("ci.yml's android-example job", () => {
  const example = job(ci, 'android-example');
  const steps = example.steps ?? [];
  const installed = (parse(readFileSync('examples/izzy/.github/workflows/izzy-ds-android.yml', 'utf8')) as { jobs: Record<string, Job> }).jobs.android!;
  const emulator = (j: Job) => (j.steps ?? []).find((s) => s.uses === ANDROID_ACTION_PINS.emulatorRunner.uses);
  const upload = (j: Job) => (j.steps ?? []).find((s) => s.uses === ACTION_PINS.uploadArtifact.uses);

  it('runs on Linux with the measured limit', () => {
    expect(example['runs-on']).toBe('ubuntu-24.04');
    expect(example['timeout-minutes']).toBe(50);
  });

  it("sets up what the installed workflow sets up, by the same pins, before any command", () => {
    expect(uses(example)).toEqual(uses(installed));
    expect(steps.slice(0, 4).every((s) => s.run === undefined)).toBe(true);
    for (const pin of [ACTION_PINS.checkout.uses, ANDROID_ACTION_PINS.setupJava.uses, ANDROID_ACTION_PINS.setupGradle.uses]) {
      expect(withOf(example, pin), pin).toEqual(withOf(installed, pin));
    }
    // Node as this repository's other jobs have it: izzy-ds is built here
    expect(withOf(example, ACTION_PINS.setupNode.uses)).toEqual({ 'node-version-file': '.nvmrc', cache: 'npm' });
  });

  it("builds izzy-ds, installs the example's web app, whose records the check reads, and runs what needs no emulator", () => {
    expect(runs(example)).toEqual([
      'npm ci',
      'npm run build',
      'npm run build:native:android',
      'npm ci --prefix examples/izzy/web',
      'node dist/cli/index.js tools fetch android',
      'IZZY_DS_SLOW_TESTS=1 npx vitest run test/adapters/android/gradle.slow.test.ts test/adapters/android/install.real.slow.test.ts',
      'examples/izzy/android/gradlew -p examples/izzy/android :app:testDebugUnitTest -Pizzyds.run=ci',
      KVM_STEP.run,
    ]);
  });

  it("on the installed workflow's emulator, runs the contract test and then the installed check line, at nightly", () => {
    const step = emulator(example);
    const { script, ...device } = (step?.with ?? {}) as { script?: string };
    const { script: line, ...theirs } = emulator(installed)!.with as { script: string };
    const tier = /--tier \$\{\{.*?\}\}/;
    expect(line).toMatch(tier);
    // the paths of the line are the example's; each line of the script has a shell of its own
    expect(device).toEqual({ ...theirs, 'working-directory': 'examples/izzy' });
    expect((script ?? '').trim().split('\n')).toEqual([
      'cd ../.. && IZZY_DS_ANDROID_EMULATOR=1 npx vitest run test/integration/android/kit-emulator-contract.int.test.ts',
      line.replace(tier, '--tier nightly'),
    ]);
    expect(step?.id).toBe('check');
    expect(steps.at(-2)).toBe(step);
  });

  it("uploads what the installed workflow uploads, from the example's folder", () => {
    const theirs = upload(installed)!;
    const paths = String(theirs.with!.path).trim().split('\n').map((p) => `examples/izzy/${p}`);
    const { path: ours, ...rest } = upload(example)?.with ?? {};
    const { path: _, ...theirRest } = theirs.with!;
    expect(String(ours).trim().split('\n')).toEqual(paths);
    expect(rest).toEqual(theirRest);
    expect(upload(example)?.if).toBe(theirs.if);
    expect(steps.at(-1)).toBe(upload(example));
  });

  it('has no condition but the upload\'s, and nothing that may fail', () => {
    expect(example.steps).toBeDefined();
    expect(example).not.toHaveProperty('if');
    for (const s of [example, ...steps]) expect(s).not.toHaveProperty('continue-on-error');
    for (const s of steps.slice(0, -1)) expect(s).not.toHaveProperty('if');
  });
});

describe("release.yml's native-android job", () => {
  const native = job(release, 'native-android');

  it('needs verify, may only read, and has the floor limit of a build with no cache', () => {
    expect([native.needs].flat()).toEqual(['verify']);
    expect(native.permissions).toEqual({ contents: 'read' });
    expect(native['runs-on']).toBe('ubuntu-24.04');
    expect(native['timeout-minutes']).toBe(10);
  });

  it("can't publish: no environment, no identity token, no npm publish", () => {
    expect(native.steps).toBeDefined();
    expect(native).not.toHaveProperty('environment');
    expect(JSON.stringify(native)).not.toMatch(/id-token|npm publish/);
  });

  it('sets up the same pinned tools as ci.yml, with no cache of any kind', () => {
    expect(uses(native)).toEqual([...uses(job(ci, 'android-native')), UPLOAD]);
    expect(withOf(native, ACTION_PINS.checkout.uses)).toEqual({ 'persist-credentials': false });
    expect(withOf(native, ANDROID_ACTION_PINS.setupJava.uses)).toEqual({ distribution: 'temurin', 'java-version': '21' });
    expect(withOf(native, ANDROID_ACTION_PINS.setupGradle.uses)).toEqual({ 'cache-disabled': true });
    expect(withOf(native, ACTION_PINS.setupNode.uses)).toEqual({ 'node-version-file': '.nvmrc', 'package-manager-cache': false });
  });

  it('runs only the build and the archive, each of which ci.yml runs too', () => {
    expect(runs(native)).toEqual([BUILD, ARCHIVE]);
    for (const run of runs(native)) expect(runs(job(ci, 'android-native'))).toContain(run);
  });

  // with archive: false the file's name is the artifact's name (`name` is ignored), and pack downloads native-*.tar
  it('uploads the archive as it is, with no name, as its last step', () => {
    const last = native.steps?.at(-1);
    expect(last?.uses).toBe(UPLOAD);
    expect(last?.with).toEqual({ path: 'native-android.tar', archive: false, 'if-no-files-found': 'error' });
  });

  it('has no condition and nothing that may fail, on the job or a step', () => {
    expect(native.steps).toBeDefined();
    for (const s of [native, ...(native.steps ?? [])]) {
      expect(s).not.toHaveProperty('if');
      expect(s).not.toHaveProperty('continue-on-error');
    }
  });

  // release.test.ts holds that pack expects exactly the archives of the jobs it needs, and where the check stands
  it('is waited for by pack, which checks the payload as ci.yml does', () => {
    expect(job(release, 'pack').needs).toContain('native-android');
    expect(runs(job(release, 'pack')).filter((r) => /android/i.test(r))).toEqual([expect.stringMatching(/^node scripts\/unpack-native\.mjs native-staging .*\bandroid\b/), CHECK]);
    expect(JSON.stringify(job(release, 'publish'))).not.toMatch(/android/i);
  });
});
