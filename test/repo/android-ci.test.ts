// Plan 6 Task 27: the Android pieces the package ships (native/android: two detekt rules JARs and the Gradle test kit)
// are built and tested by ci.yml's `android-native` job, and built for the package by release.yml's `native-android`
// job. The contract every native job of the release meets is test/repo/release.test.ts; what is held here is Android's
// own: the JDK, no cache in a release build, and that ci.yml runs the very commands the release will run.
// One describe per job: another Android job of ci.yml gets a describe of its own.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { ANDROID_ACTION_PINS, KVM_STEP } from '../../src/adapters/android/workflow.js';
import { ACTION_PINS } from '../../src/lifecycle/ci/pins.js';
import { tempDir } from '../helpers/temp.js';

interface Step { id?: string; name?: string; uses?: string; run?: string; if?: unknown; with?: Record<string, unknown>; env?: Record<string, unknown> }
interface Job { env?: Record<string, unknown>; needs?: string | string[]; 'runs-on'?: string; permissions?: unknown; environment?: unknown; 'timeout-minutes'?: number; steps?: Step[] }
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
// v6.1.0 (MIT): restore and save are one repository at one commit
const RESTORE = 'actions/cache/restore@55cc8345863c7cc4c66a329aec7e433d2d1c52a9';
const SAVE = 'actions/cache/save@55cc8345863c7cc4c66a329aec7e433d2d1c52a9';
const OURS = [RESTORE, SAVE];
// The one condition of the jobs' own that a step may have, on the save: a push to main, and a key that had no entry. It names
// no status function, so GitHub adds success(): a failed job saves nothing
const SAVES = "github.event_name == 'push' && github.ref == 'refs/heads/main' && steps.downloads.outputs.cache-hit != 'true'";
// Gradle's own retry of a failed download (never of a test), more patient than its 3 tries: 6, over 62 seconds
const RETRY = '-Dorg.gradle.internal.repository.max.tentatives=6 -Dorg.gradle.internal.repository.initial.backoff=2000';
const BUILD = 'node scripts/build-native-android.mjs --no-manifest';
const KIT_FIXTURE_TEST = 'native/android/kit/src/test/kotlin/agency/izzy/ds/gradle/KitFixtureTest.kt';
const CHECK = 'node scripts/build-native-android.mjs --check';
const ARCHIVE = 'tar --format=ustar -cf native-android.tar native-dist/android';

/** The tracked files that a pattern of hashFiles matches (`**` is any depth, `*` one name). */
const tracked = spawnSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).stdout.split('\0').filter(Boolean);
const matching = (pattern: string) => {
  const re = new RegExp(`^${pattern.split('**/').map((p) => p.replace(/[.+()]/g, '\\$&').replaceAll('*', '[^/]*')).join('(?:.*/)?')}$`);
  return tracked.filter((f) => re.test(f));
};
const GRADLE_FILES = ['native/android', 'examples/izzy/android', 'examples/izzy/.izzy-ds/android'];
const ROBOLECTRIC_SDK = 'native/android/kit/src/main/kotlin/agency/izzy/ds/gradle/IzzyDsAndroidPlugin.kt';
const DOWNLOADS = ['~/.gradle/caches/modules-2', '~/.gradle/wrapper', '~/.m2/repository/org/robolectric', '~/.cache/izzy-ds/tools'];

// Issue #194: what a run of these jobs downloads is kept from one run to the next, by one step per job.
describe.each([
  { id: 'android-native', folders: ['native/android/kit/build/testkit/caches/modules-2'], tests: ['native/android/kit/src/test/kotlin/', 'test/integration/android/'] },
  { id: 'android-example', folders: [], tests: ['test/adapters/android/gradle.slow.test.ts', 'test/adapters/android/install.real.slow.test.ts', 'test/integration/android/kit-emulator-contract.int.test.ts'] },
])("ci.yml's $id job keeps its downloads", ({ id, folders, tests }) => {
  const steps = job(ci, id).steps ?? [];
  const caches = steps.filter((s) => s.uses?.startsWith('actions/cache'));
  const step = caches[0];
  const key = String(step?.with?.key);
  const patterns = [...key.matchAll(/'([^']+)'/g)].map((m) => m[1]!);
  const hashed = new Set(patterns.flatMap(matching));

  it('in one cache of its own, restored before any command', () => {
    expect(caches.map((s) => s.uses)).toEqual(OURS);
    expect(step?.id).toBe('downloads');
    expect(step).not.toHaveProperty('if');
    expect(Object.keys(step!.with!).sort()).toEqual(['key', 'path', 'restore-keys']);
    expect(steps.indexOf(step!)).toBeLessThan(steps.findIndex((s) => s.run !== undefined));
    // never the enhanced cache, which is proprietary: with cache-disabled the action loads no cache at all
    expect(withOf(job(ci, id), ANDROID_ACTION_PINS.setupGradle.uses)).toEqual({ 'cache-disabled': true });
  });

  // what a pull request saved would push main's entry out of the repository's room
  it('saved as the last step, under the restored key, by a green push to main that had no entry for it', () => {
    const save = steps.at(-1)!;
    expect(save).toEqual({ if: SAVES, uses: SAVE, with: { path: step?.with?.path, key: '${{ steps.downloads.outputs.cache-primary-key }}' } });
  });

  it("holds the folders of downloads: Gradle's, the wrapper's, Robolectric's, izzy-ds's tools, and the kit tests' Gradle home", () => {
    expect(String(step?.with?.path).trim().split('\n').sort()).toEqual([...DOWNLOADS, ...folders].sort());
  });

  it("has a key of the job's own, and a changed key starts from the job's last entry", () => {
    expect(key).toMatch(new RegExp(`^${id}-\\$\\{\\{ hashFiles\\([^)]*\\) \\}\\}$`));
    expect(step?.with?.['restore-keys']).toBe(`${id}-`);
  });

  it.skipIf(process.platform === 'win32')('ends with a list of what this run downloaded beside it, which a green job on a full cache leaves empty', () => {
    const last = steps.at(-2)!;
    expect(last.name).toBe('What this run downloaded beside what the cache held');
    const root = tempDir('izzy-ds-downloads-');
    const cwd = path.join(root, 'repo');
    const file = (name: string, time: number) => {
      mkdirSync(path.dirname(name), { recursive: true });
      writeFileSync(name, ''); // test input
      utimesSync(name, time, time);
    };
    // in every folder the cache holds: one file it restored, with the time of an earlier run, and one of this run
    const held = String(step?.with?.path).trim().split('\n').map((p) => (p.startsWith('~/') ? path.join(root, p.slice(2)) : path.join(cwd, p)));
    file(path.join(cwd, '.nvmrc'), 2000);
    const run = () => spawnSync('bash', ['-e', '-c', last.run!], { cwd, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: root } });
    expect(run()).toMatchObject({ status: 0, stdout: 'downloaded in this run: 0 files\n' }); // no such folder: it only reports
    for (const dir of held) file(path.join(dir, 'a/old.jar'), 1000);
    expect(run()).toMatchObject({ status: 0, stdout: 'downloaded in this run: 0 files\n' });
    for (const dir of held) file(path.join(dir, 'a/new.jar'), 3000);
    const { status, stdout } = run();
    expect(status).toBe(0);
    expect(stdout).toContain(`downloaded in this run: ${held.length} files\n`);
    for (const dir of held) expect(stdout).toContain(path.basename(path.dirname(dir)));
  });

  it('hashes every file that decides what is downloaded, and no pattern that matches nothing', () => {
    expect(patterns.filter((p) => matching(p).length === 0)).toEqual([]);
    const gradle = tracked.filter((f) => GRADLE_FILES.some((d) => f.startsWith(`${d}/`)) && /(?:^|\/)(?:gradle-wrapper\.properties|libs\.versions\.toml|[^/]+\.gradle\.kts)$/.test(f));
    expect(gradle.length).toBeGreaterThan(10);
    // the tests that write builds of their own name versions too
    const versions = /version \\?"\d|"\d+\.\d+\.\d+\\?"|[\w.-]+:[\w.-]+:\d+\.\d/;
    const own = tracked.filter((f) => tests.some((t) => f.startsWith(t)) && versions.test(readFileSync(f, 'utf8')));
    const need = [...gradle, ...own, 'native/android/external-tools.json', ROBOLECTRIC_SDK];
    expect(need.filter((f) => !hashed.has(f))).toEqual([]);
    expect(readFileSync(ROBOLECTRIC_SDK, 'utf8')).toMatch(/DEFAULT_ROBOLECTRIC_SDK = \d+/);
  });
});

// The names are internal to Gradle (read in the source of 9.7.1): a Gradle without them goes back to its 3 tries.
describe('a failed download is tried again by Gradle itself', () => {
  it.each([
    { file: 'ci.yml', wf: ci, id: 'android-native' },
    { file: 'ci.yml', wf: ci, id: 'android-example' },
    { file: 'release.yml', wf: release, id: 'native-android' },
  ])('in the job $id of $file', ({ wf, id }) => {
    expect(job(wf, id).env).toEqual({ GRADLE_OPTS: RETRY });
    // the property names were read in this version's source
    expect(readFileSync('native/android/gradle/wrapper/gradle-wrapper.properties', 'utf8')).toContain('/gradle-9.7.1-bin.zip');
  });

  it("and the download of Gradle itself by the repository's wrapper", () => {
    const wrapper = readFileSync('native/android/gradle/wrapper/gradle-wrapper.properties', 'utf8');
    expect(wrapper).toMatch(/^retries=5$/m);
    expect(wrapper).toMatch(/^retryBackOffMs=2000$/m);
  });

  // GRADLE_OPTS doesn't reach the builds that TestKit starts; their Gradle home's gradle.properties does
  it.skipIf(process.platform === 'win32')("and in the builds of the kit's tests, by their own Gradle home", () => {
    const steps = job(ci, 'android-native').steps ?? [];
    const at = steps.findIndex((s) => s.run?.includes('testkit/gradle.properties'));
    expect(at).toBeGreaterThan(-1);
    expect(at).toBeLessThan(steps.findIndex((s) => s.run === 'native/android/gradlew -p native/android/kit test'));
    const cwd = tempDir('izzy-ds-testkit-');
    expect(spawnSync('bash', ['-e', '-c', steps[at]!.run!], { cwd, env: { PATH: process.env.PATH, GRADLE_OPTS: RETRY } }).status).toBe(0);
    expect(readFileSync(path.join(cwd, 'native/android/kit/build/testkit/gradle.properties'), 'utf8')).toBe(
      'systemProp.org.gradle.internal.repository.max.tentatives=6\nsystemProp.org.gradle.internal.repository.initial.backoff=2000\n',
    );
  });
});

describe("ci.yml's android-native job", () => {
  const native = job(ci, 'android-native');

  it('runs on Linux with the measured limit', () => {
    expect(native['runs-on']).toBe('ubuntu-24.04');
    expect(native['timeout-minutes']).toBe(53);
  });

  it('sets up the pinned JDK, a validated Gradle wrapper, Gradle and Node, before any command', () => {
    expect(uses(native)).toEqual([ACTION_PINS.checkout.uses, ANDROID_ACTION_PINS.setupJava.uses, WRAPPER_VALIDATION, ANDROID_ACTION_PINS.setupGradle.uses, RESTORE, ACTION_PINS.setupNode.uses, SAVE]);
    expect((native.steps ?? []).slice(0, 6).every((s) => s.run === undefined)).toBe(true);
    expect(withOf(native, ACTION_PINS.checkout.uses)).toEqual({ 'persist-credentials': false });
    expect(withOf(native, ANDROID_ACTION_PINS.setupJava.uses)).toEqual({ distribution: 'temurin', 'java-version': '21' });
    expect(compat.tools.java).toBe('21');
    expect(withOf(native, ACTION_PINS.setupNode.uses)).toEqual({ 'node-version-file': '.nvmrc', cache: 'npm' });
  });

  // The payload the tests run on is what the release would ship: built, archived, unpacked and recorded by the release's
  // own commands, so a JAR lost on the way, or an archive the release refuses, fails here and not on a tag.
  it("builds the payload with the release's commands, then tests the unpacked payload", () => {
    expect(runs(native).filter((r) => r !== sdkCheck?.run?.trim() && !r.includes('testkit/gradle.properties') && r !== steps.at(-2)?.run?.trim())).toEqual([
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

  it("has no condition but the save's, and nothing that may fail, on the job or a step", () => {
    expect(native.steps).toBeDefined();
    for (const s of [native, ...steps]) {
      if (s !== steps.at(-1)) expect(s).not.toHaveProperty('if');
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
    // but for the cache: this repository's own, not the one of the installed workflow's setup-gradle
    expect(uses(example).filter((u) => !OURS.includes(u))).toEqual(uses(installed));
    expect(steps.slice(0, 5).every((s) => s.run === undefined)).toBe(true);
    for (const pin of [ACTION_PINS.checkout.uses, ANDROID_ACTION_PINS.setupJava.uses]) {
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
      steps.at(-2)?.run?.trim(),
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
    expect(steps.at(-4)).toBe(step);
  });

  it("uploads what the installed workflow uploads, from the example's folder", () => {
    const theirs = upload(installed)!;
    const paths = String(theirs.with!.path).trim().split('\n').map((p) => `examples/izzy/${p}`);
    const { path: ours, ...rest } = upload(example)?.with ?? {};
    const { path: _, ...theirRest } = theirs.with!;
    expect(String(ours).trim().split('\n')).toEqual(paths);
    expect(rest).toEqual(theirRest);
    expect(upload(example)?.if).toBe(theirs.if);
    expect(steps.at(-3)).toBe(upload(example));
  });

  it('has no condition but the upload\'s and the save\'s, and nothing that may fail', () => {
    expect(example.steps).toBeDefined();
    expect(example).not.toHaveProperty('if');
    for (const s of [example, ...steps]) expect(s).not.toHaveProperty('continue-on-error');
    for (const s of steps.filter((s) => s !== upload(example) && s.uses !== SAVE)) expect(s).not.toHaveProperty('if');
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
    expect(uses(native)).toEqual([...uses(job(ci, 'android-native')).filter((u) => !OURS.includes(u)), UPLOAD]);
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
