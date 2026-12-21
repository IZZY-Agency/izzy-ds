// The install steps on a real Gradle build (Plan 6 Task 11; run with IZZY_DS_SLOW_TESTS=1). The steps are applied to a copy
// of the fixture app with the real kit, tokens come from the adapter's own generator, and Gradle (the kit's wrapper, JDK 21
// and the Android SDK of this machine) configures the project with the kit's plugin applied and runs
// `:app:izzyDsDiagnostics`, a task that needs no device. Each K01 shape the install decides on is proved too: the one
// Gradle refuses is refused by the install as well, the one Gradle takes is installed. Never starts an emulator.
// Skips visibly where nothing is provisioned (no JDK 21, no Android SDK, Windows); IZZY_DS_REAL_OUT=<folder> keeps each
// run's output there.
import { chmodSync, cpSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { androidTokenOutput } from '../../../src/adapters/android/tokens/output.js';
import { runProcess } from '../../../src/adapters/android/exec.js';
import { locateJava, probeJava } from '../../../src/adapters/android/java.js';
import { androidInstallSteps } from '../../../src/adapters/android/install.js';
import { androidOptionsSchema } from '../../../src/adapters/android/options.js';
import { packageRoot } from '../../../src/core/package-root.js';
import { androidProjectConfig, applyFileSteps, context, copyFixture, edit, GROOVY_FIXTURE, KIT_DIR, read, write } from './install-helpers.js';
import { fixtureRoles, fixtureSet, typographyTokens } from './fixtures.js';

const WRAPPER = path.join(packageRoot(), 'native/android/gradlew');

async function provisioning(): Promise<{ java: string; sdk: string } | { skip: string }> {
  if (process.platform === 'win32') return { skip: 'izzy-ds does not run Gradle on Windows' };
  const found = locateJava(androidOptionsSchema.parse({}), process.env);
  if ('problem' in found) return { skip: found.problem };
  const probed = await probeJava(found, process.env, runProcess);
  if ('problem' in probed) return { skip: probed.problem };
  const sdk = process.env.ANDROID_HOME ?? path.join(os.homedir(), 'Library/Android/sdk');
  if (!existsSync(sdk)) return { skip: `no Android SDK at ${sdk} (set ANDROID_HOME)` };
  if (!existsSync(WRAPPER)) return { skip: `${WRAPPER} is missing` };
  return { java: path.dirname(path.dirname(probed.bin)), sdk };
}

const ready = await provisioning();
const title = 'skip' in ready ? `the install on a real Gradle build (skipped: ${ready.skip})` : 'the install on a real Gradle build';

const ROOT_BUILD = 'android/build.gradle.kts';
const SETTINGS = 'android/settings.gradle.kts';
const APP = 'android/app/build.gradle.kts';
const KIT_PLUGIN = '    id("agency.izzy.ds.android") apply false\n';

async function gradle(label: string, root: string): Promise<{ code: number | null; out: string }> {
  const p = ready as { java: string; sdk: string };
  const r = await runProcess(WRAPPER, ['-p', path.join(root, 'android'), ':app:izzyDsDiagnostics', '--no-daemon', '--console=plain', '--stacktrace', '-Pkotlin.compiler.execution.strategy=in-process'], {
    cwd: root,
    env: { ...process.env, JAVA_HOME: p.java, ANDROID_HOME: p.sdk },
    timeoutMs: 14 * 60_000,
  });
  const out = `${r.stdout}\n${r.stderr}`;
  const keep = process.env.IZZY_DS_REAL_OUT;
  if (keep) {
    mkdirSync(keep, { recursive: true });
    writeFileSync(path.join(keep, `${label}.txt`), `exit ${r.code}\n${out}`);
  }
  return { code: r.code, out };
}

// a command a `next` line prints (`<command> <args>` in <folder>), run as it is written
async function printed(label: string, root: string, command: string, dir: string): Promise<{ code: number | null; out: string }> {
  const p = ready as { java: string; sdk: string };
  const [bin, ...args] = command.split(' ');
  const cwd = path.join(root, dir);
  const r = await runProcess(bin === './gradlew' ? path.join(cwd, 'gradlew') : bin!, [...args, '--no-daemon', '--console=plain'], {
    cwd,
    env: { ...process.env, JAVA_HOME: p.java, ANDROID_HOME: p.sdk },
    timeoutMs: 14 * 60_000,
  });
  const out = `${r.stdout}\n${r.stderr}`;
  const keep = process.env.IZZY_DS_REAL_OUT;
  if (keep) {
    mkdirSync(keep, { recursive: true });
    writeFileSync(path.join(keep, `${label}.txt`), `exit ${r.code}\n$ ${command} (in ${dir})\n${out}`);
  }
  return { code: r.code, out };
}

// the project the install is run on, with the tokens the kit's plugin checks for (real, from the adapter's generator)
async function installed(from?: string, prepare?: (root: string) => void): Promise<string> {
  const root = copyFixture(from);
  prepare?.(root);
  const config = androidProjectConfig(undefined, { outputOptions: { android: fixtureRoles() } });
  for (const f of await androidTokenOutput.generate(fixtureSet({ extra: typographyTokens }), config)) {
    write(root, f.path, typeof f.contents === 'string' ? f.contents : Buffer.from(f.contents).toString('latin1'));
  }
  applyFileSteps(root, await androidInstallSteps(context(root, {}, config), KIT_DIR));
  return root;
}

describe.skipIf(!('java' in ready))(title, () => {
  it('configures the installed fixture with the kit applied, and izzyDsDiagnostics prints its JSON line', async () => {
    const root = await installed();
    const { code, out } = await gradle('base', root);
    expect(code, out.slice(-3000)).toBe(0);
    const line = out.split('\n').find((l) => l.startsWith('{"pseudoLocales":'));
    expect(line, out.slice(-2000)).toBeDefined();
    expect(JSON.parse(line!).tokensDir).toContain('tokens-dist/android/kotlin');
    // the steps run again on the project Gradle just built: no edit, and every create is the file already there
    const config = androidProjectConfig(undefined, { outputOptions: { android: fixtureRoles() } });
    const again = await androidInstallSteps(context(root, {}, config), KIT_DIR);
    expect(again.filter((s) => s.kind === 'integrate')).toEqual([]);
    for (const s of again) if (s.kind === 'create') expect(read(root, s.path), s.path).toBe(s.contents);
  }, 15 * 60_000);

  it('configures the installed Groovy fixture too (settings.gradle, build.gradle, app/build.gradle)', async () => {
    const root = await installed(GROOVY_FIXTURE);
    const { code, out } = await gradle('groovy', root);
    expect(code, out.slice(-3000)).toBe(0);
    expect(out).toContain('{"pseudoLocales":');
  }, 15 * 60_000);

  it('shape 3: the kit declared at the root while a child project holds a versioned Roborazzi: Gradle refuses it, so does the install', async () => {
    const child = (r: string) => {
      write(r, 'android/feature/build.gradle.kts', 'plugins {\n    id("com.android.library")\n    id("io.github.takahirom.roborazzi") version "1.77.0"\n}\n\nandroid {\n    namespace = "com.example.feature"\n    compileSdk = 37\n}\n');
      edit(r, SETTINGS, (s) => s.replace('include(":app")', 'include(":app", ":feature")'));
      edit(r, ROOT_BUILD, (s) => s.replace('apply false\n}', `apply false\n${KIT_PLUGIN}}`));
    };
    const project = await installed();
    child(project);
    const run = await gradle('k01-shape3-gradle', project);
    expect(run.code).not.toBe(0);
    expect(run.out).toMatch(/already on the classpath with an unknown version/);
    const clean = copyFixture();
    child(clean);
    await expect(androidInstallSteps(context(clean), KIT_DIR)).rejects.toThrow(/io\.github\.takahirom\.roborazzi/);
  }, 15 * 60_000);

  it('the kit declared at the root where the Android Gradle plugin is declared only in the modules: Gradle refuses it, so does the install', async () => {
    const reshape = (r: string, withKit: boolean) => {
      write(r, ROOT_BUILD, withKit ? 'plugins {\n    id("agency.izzy.ds.android") apply false\n}\n' : read(r, ROOT_BUILD));
    };
    const project = await installed();
    reshape(project, true);
    const run = await gradle('k01-kit-root-no-agp-gradle', project);
    expect(run.code).not.toBe(0);
    const clean = copyFixture();
    reshape(clean, true);
    await expect(androidInstallSteps(context(clean), KIT_DIR)).rejects.toThrow(/Android Gradle plugin/);
  }, 15 * 60_000);

  it('the kit declared apply false at a root that declares the Android Gradle plugin, no versioned Roborazzi anywhere: Gradle takes it, and the install', async () => {
    const withKit = (r: string) => edit(r, ROOT_BUILD, (s) => s.replace('apply false\n}', `apply false\n${KIT_PLUGIN}}`));
    const clean = copyFixture();
    withKit(clean);
    const config = androidProjectConfig(undefined, { outputOptions: { android: fixtureRoles() } });
    for (const f of await androidTokenOutput.generate(fixtureSet({ extra: typographyTokens }), config)) {
      write(clean, f.path, typeof f.contents === 'string' ? f.contents : Buffer.from(f.contents).toString('latin1'));
    }
    applyFileSteps(clean, await androidInstallSteps(context(clean, {}, config), KIT_DIR));
    const run = await gradle('k01-kit-root-with-agp-gradle', clean);
    expect(run.code, run.out.slice(-3000)).toBe(0);
    expect(run.out).toContain('{"pseudoLocales":');
  }, 15 * 60_000);

  // review codex-1, M02: the kit applied to :app brings its Roborazzi onto the classpath :app's own subprojects inherit
  const roborazziChild = (dir: string, namespace: string) =>
    `plugins {\n    id("com.android.library")\n    id("io.github.takahirom.roborazzi") version "1.77.0"\n}\n\nandroid {\n    namespace = "${namespace}"\n    compileSdk = 37\n}\n`;

  it('M02: a child of the module with a versioned Roborazzi: Gradle refuses the installed kit, so does the install', async () => {
    const child = (r: string) => {
      write(r, 'android/app/feature/build.gradle.kts', roborazziChild('android/app/feature', 'com.example.feature'));
      edit(r, SETTINGS, (s) => s.replace('include(":app")', 'include(":app", ":app:feature")'));
    };
    const project = await installed();
    child(project);
    const run = await gradle('m02-child-gradle', project);
    expect(run.code).not.toBe(0);
    expect(run.out).toMatch(/already on the classpath with an unknown version/);
    const clean = copyFixture();
    child(clean);
    await expect(androidInstallSteps(context(clean), KIT_DIR)).rejects.toThrow(/android\/app\/feature\/build\.gradle\.kts, line 3 asks for Roborazzi/);
  }, 15 * 60_000);

  it('M02: a sibling module with a versioned Roborazzi (K01 shape 1): Gradle takes the installed kit, and the install', async () => {
    const sibling = (r: string) => {
      write(r, 'android/feature/build.gradle.kts', roborazziChild('android/feature', 'com.example.feature'));
      edit(r, SETTINGS, (s) => s.replace('include(":app")', 'include(":app", ":feature")'));
    };
    const project = await installed(undefined, sibling);
    const run = await gradle('m02-sibling-gradle', project);
    expect(run.code, run.out.slice(-3000)).toBe(0);
    expect(run.out).toContain('{"pseudoLocales":');
  }, 15 * 60_000);

  // review codex-1, M04-M07: ordinary shapes the install must take without a refusal, and Gradle with them
  it('ordinary shapes: a byte-order mark, another catalog beside libs, an app folder and builds not included, an unused old AGP entry, a one-line plugins block', async () => {
    const shapes = (r: string) => {
      edit(r, SETTINGS, (s) => `\ufeff${s.replace('    repositoriesMode', '    versionCatalogs {\n        create("tools") {\n            from(files("gradle/tools.versions.toml"))\n        }\n    }\n    repositoriesMode')}`);
      write(r, 'android/gradle/tools.versions.toml', '# test input: a second catalog\n[versions]\ntoolsVersion = "1.0"\n');
      edit(r, 'android/gradle/libs.versions.toml', (s) => s.replace('[libraries]\n', '[libraries]\nold-agp = "com.android.tools.build:gradle:8.0.0"\n'));
      write(r, 'android/sample/build.gradle.kts', 'plugins {\n    id("com.android.application") version "8.0.0"\n}\n');
      write(r, 'android/samples/other/settings.gradle.kts', 'rootProject.name = "other"\ninclude(":app")\n');
      write(r, 'android/samples/other/app/build.gradle.kts', 'plugins {\n    id("com.android.application") version "8.0.0"\n}\n');
      edit(r, APP, (s) => s.replace('plugins {\n    alias(libs.plugins.android.application)\n    alias(libs.plugins.kotlin.compose)\n}', 'plugins { alias(libs.plugins.android.application); alias(libs.plugins.kotlin.compose) }'));
    };
    const project = await installed(undefined, shapes);
    expect(read(project, SETTINGS).startsWith('\ufeff// test input')).toBe(true);
    const run = await gradle('ordinary-shapes-gradle', project);
    expect(run.code, run.out.slice(-3000)).toBe(0);
    expect(run.out).toContain('{"pseudoLocales":');
  }, 15 * 60_000);

  // review codex-2, N08: the commands the `next` lines print, run as printed, answer what the lines say they answer
  it("N08: a plugin version from buildSrc: the printed buildSrc command shows it where buildEnvironment does not, the printed tasks --all lists the variant's tasks", async () => {
    let steps: Awaited<ReturnType<typeof androidInstallSteps>> = [];
    const shape = (r: string) => {
      // the Gradle root gets a wrapper (the kit's own), so the lines print ./gradlew
      cpSync(WRAPPER, path.join(r, 'android/gradlew'));
      chmodSync(path.join(r, 'android/gradlew'), 0o755);
      cpSync(path.join(path.dirname(WRAPPER), 'gradle/wrapper'), path.join(r, 'android/gradle/wrapper'), { recursive: true });
      // test input: the Android Gradle plugin's version comes from buildSrc, which izzy-ds does not read for versions
      write(r, 'android/buildSrc/build.gradle.kts', 'plugins {\n    java\n}\n\nrepositories {\n    google()\n    mavenCentral()\n}\n\ndependencies {\n    implementation("com.android.tools.build:gradle:9.4.1")\n}\n');
      edit(r, ROOT_BUILD, (x) => x.replace('alias(libs.plugins.android.application) apply false', 'id("com.android.application") apply false'));
      // test input: a plugin izzy-ds cannot read (Gradle's own jacoco) beside the Android one
      edit(r, APP, (x) => x.replace('    alias(libs.plugins.android.application)\n', '    id("com.android.application")\n    id("jacoco")\n'));
    };
    const root = copyFixture();
    shape(root);
    const config = androidProjectConfig(undefined, { outputOptions: { android: fixtureRoles() } });
    for (const f of await androidTokenOutput.generate(fixtureSet({ extra: typographyTokens }), config)) {
      write(root, f.path, typeof f.contents === 'string' ? f.contents : Buffer.from(f.contents).toString('latin1'));
    }
    steps = await androidInstallSteps(context(root, {}, config), KIT_DIR);
    applyFileSteps(root, steps);
    const next = steps.flatMap((s) => (s.kind === 'set-platform-config' ? (s.next ?? []) : []));
    const command = (pattern: RegExp) => {
      const line = next.find((l) => pattern.test(l));
      expect(line, next.join('\n')).toBeDefined();
      const m = /`(\.\/gradlew [^`]+)` in (\S+?)(?=[ .,])/.exec(line!);
      expect(m, line).not.toBeNull();
      return { command: m![1]!, dir: m![2]! };
    };
    const env = command(/found no version of the Android Gradle plugin/);
    expect(env.command).toBe('./gradlew :app:buildEnvironment');
    const envRun = await printed('n08-build-environment', root, env.command, env.dir);
    expect(envRun.code, envRun.out.slice(-3000)).toBe(0);
    // buildEnvironment lists the kit's included build, not what buildSrc puts on the classpath: the line says so and
    // prints the command that lists it
    expect(envRun.out).toContain("project ':android'");
    expect(envRun.out).not.toMatch(/com\.android\.tools\.build:gradle:9\.4\.1/);
    const fromBuildSrc = /`(\.\/gradlew :buildSrc:dependencies --configuration runtimeClasspath)` in (\S+?)\)/.exec(next.find((l) => l.includes('found no version of the Android Gradle plugin'))!);
    expect(fromBuildSrc).not.toBeNull();
    const srcRun = await printed('n08-buildsrc-dependencies', root, fromBuildSrc![1]!, fromBuildSrc![2]!);
    expect(srcRun.code, srcRun.out.slice(-3000)).toBe(0);
    expect(srcRun.out).toMatch(/com\.android\.tools\.build:gradle:9\.4\.1/);
    const tasks = command(/applies jacoco/);
    expect(tasks.command).toBe('./gradlew :app:tasks --all');
    const tasksRun = await printed('n08-tasks-all', root, tasks.command, tasks.dir);
    expect(tasksRun.code, tasksRun.out.slice(-3000)).toBe(0);
    expect(tasksRun.out).toMatch(/^testDebugUnitTest\b/m);
    expect(tasksRun.out).toMatch(/^connectedDebugAndroidTest\b/m);
  }, 30 * 60_000);
});
