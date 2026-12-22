// Issue #143: an install refusal that a platform option settles says which option, with a value to show in the retry,
// and is worded for both states: with a config on disk it names the key in .izzy-ds/config.json (as it always did); on a
// first setup, where that file doesn't exist yet, it names the key alone (setup then prints the command with --option).
// Every project here is a copy of the fixture app edited to a shape: test input.
import { cpSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { androidInstallSteps, AndroidInstallError } from '../../../src/adapters/android/install.js';
import { androidProjectConfig, context, copyFixture, edit, write } from './install-helpers.js';
import { KIT_DIR } from './install-helpers.js';
import { renameSync, rmSync, symlinkSync } from 'node:fs';

const SETTINGS = 'android/settings.gradle.kts';
const APP = 'android/app/build.gradle.kts';
const IN_CONFIG = ' in .izzy-ds/config.json';

async function refused(root: string, options: Record<string, unknown>): Promise<AndroidInstallError> {
  const err = await androidInstallSteps(context(root, {}, androidProjectConfig(options)), KIT_DIR).then(
    () => null,
    (e: unknown) => e,
  );
  expect(err, 'the install should refuse').toBeInstanceOf(AndroidInstallError);
  return err as AndroidInstallError;
}

describe('the Android refusals that name an option, in both states', () => {
  it('no included project applies com.android.application: module, for example ":app"', async () => {
    const root = copyFixture();
    edit(root, APP, (t) => t.replace('    alias(libs.plugins.android.application)\n', ''));
    const e = await refused(root, { gradleRoot: 'android' });
    const said = (where: string) =>
      `no project that ${SETTINGS} includes applies com.android.application. izzy-ds installs into one module and does not guess: set platforms.android.options.module${where} (for example ":app").`;
    expect(e.message).toBe(said(IN_CONFIG));
    expect(e.firstSetup).toBe(said(''));
    // review codex-1 #2: no app module identified, so the value is the developer's to choose
    expect(e.option).toEqual({ key: 'module', placeholder: '<module>', means: `the Gradle path of the app module, one of the projects ${SETTINGS} includes (:app)` });
  });

  // review codex-1 #2: the app is in an independent build under another folder, so the retry names that build's folder
  it('no app module, and another Gradle build under the root: gradleRoot, with that build\'s folder as the example', async () => {
    const root = copyFixture();
    edit(root, APP, (t) => t.replace('    alias(libs.plugins.android.application)\n', ''));
    write(root, 'android/mobile/settings.gradle.kts', 'include(":app")\n'); // test input
    write(root, 'android/mobile/app/build.gradle.kts', 'plugins {\n    id("com.android.application")\n}\n'); // test input
    const e = await refused(root, { gradleRoot: 'android' });
    const said = (where: string) =>
      `no project that ${SETTINGS} includes applies com.android.application. izzy-ds installs into one module and does not guess: set platforms.android.options.module${where} (for example ":app"). android/mobile/settings.gradle.kts is the settings file of another Gradle build, which ${SETTINGS} does not include: if the app is there, set platforms.android.options.gradleRoot${where} to its folder.`;
    expect(e.message).toBe(said(IN_CONFIG));
    expect(e.firstSetup).toBe(said(''));
    expect(e.option).toEqual({ key: 'gradleRoot', example: 'android/mobile' });
  });

  // review codex-1 #2, found by the real run: another build that holds no app (a convention plugins' build-logic) is no
  // gradleRoot to run with; the module stays the developer's to choose
  it('no app module, and another Gradle build with no app in it: module, the developer\'s to choose', async () => {
    const root = copyFixture();
    edit(root, APP, (t) => t.replace('    alias(libs.plugins.android.application)\n', ''));
    write(root, 'android/build-logic/settings.gradle.kts', 'include(":convention")\n'); // test input
    write(root, 'android/build-logic/convention/build.gradle.kts', 'plugins {\n    `kotlin-dsl`\n}\n'); // test input
    const e = await refused(root, { gradleRoot: 'android' });
    const said = (where: string) =>
      `no project that ${SETTINGS} includes applies com.android.application. izzy-ds installs into one module and does not guess: set platforms.android.options.module${where} (for example ":app"). android/build-logic/settings.gradle.kts is the settings file of another Gradle build, which ${SETTINGS} does not include: if the app is there, set platforms.android.options.gradleRoot${where} to its folder.`;
    expect(e.message).toBe(said(IN_CONFIG));
    expect(e.firstSetup).toBe(said(''));
    expect(e.option).toEqual({ key: 'module', placeholder: '<module>', means: `the Gradle path of the app module, one of the projects ${SETTINGS} includes (:app)` });
  });

  it('two included app modules: module, with the first of them as the example', async () => {
    const root = copyFixture();
    cpSync(path.join(root, 'android/app'), path.join(root, 'android/demo'), { recursive: true });
    edit(root, SETTINGS, (t) => t.replace('include(":app")', 'include(":app")\ninclude(":demo")'));
    const e = await refused(root, { gradleRoot: 'android' });
    const said = (where: string) =>
      `2 projects that ${SETTINGS} includes apply com.android.application (:app, :demo). izzy-ds installs into one module and does not guess: set platforms.android.options.module${where} (for example ":app").`;
    expect(e.message).toBe(said(IN_CONFIG));
    expect(e.firstSetup).toBe(said(''));
    expect(e.option).toEqual({ key: 'module', example: ':app' });
  });

  // review codex-1 #2: the example is the app module izzy-ds identifies, never the first include whatever it is
  it('a module the settings do not include: module, with the identified app module as the example', async () => {
    const root = copyFixture();
    edit(root, SETTINGS, (t) => t.replace('include(":app")', 'include(":lib")\ninclude(":app")'));
    write(root, 'android/lib/build.gradle.kts', 'plugins {\n    id("com.android.library")\n}\n'); // test input
    const e = await refused(root, { gradleRoot: 'android', module: ':sample' });
    const said = `platforms.android.options.module is :sample, which ${SETTINGS} does not include (its include statements name :lib, :app). Set the option to the app module, or include it in the settings.`;
    expect(e.message).toBe(said);
    expect(e.firstSetup).toBe(said);
    expect(e.option).toEqual({ key: 'module', example: ':app' });
  });

  it('a build file that may shape the variants: variant, for example "debug"', async () => {
    const root = copyFixture();
    edit(root, APP, (t) => t.replace('android {\n', 'android {\n    flavorDimensions += "tier"\n'));
    const e = await refused(root, { gradleRoot: 'android' });
    const said = (where: string) =>
      `${APP}, line 8 uses flavorDimensions, which may add flavors, move the tests to another build type or turn variants off, so izzy-ds cannot tell which variant the checks run on. Set platforms.android.options.variant${where} (for example "debug" or "freeDebug").`;
    expect(e.message).toBe(said(IN_CONFIG));
    expect(e.firstSetup).toBe(said(''));
    // review codex-1 #3: a flavoured app's debug variant is not "debug", so the value is the developer's to choose
    expect(e.option).toEqual({ key: 'variant', placeholder: '<variant>', means: `the debug variant of :app as Gradle lists it (debug, or <flavour>Debug for an app with flavours)` });
  });

  it('a supplied variant that is not a debug variant: "debug" only where the build file shapes no variant', async () => {
    const plain = copyFixture();
    const said = `platforms.android.options.variant "release" is not a debug variant: the kit's gallery, and the checks, run on "debug" or a flavour's "<flavour>Debug".`;
    const e = await refused(plain, { gradleRoot: 'android', module: ':app', variant: 'release' });
    expect([e.message, e.firstSetup]).toEqual([said, said]);
    expect(e.option).toEqual({ key: 'variant', example: 'debug' });
    const flavoured = copyFixture();
    edit(flavoured, APP, (t) => t.replace('android {\n', 'android {\n    flavorDimensions += "tier"\n'));
    const f = await refused(flavoured, { gradleRoot: 'android', module: ':app', variant: 'release' });
    expect([f.message, f.firstSetup]).toEqual([said, said]);
    expect(f.option).toEqual({ key: 'variant', placeholder: '<variant>', means: `the debug variant of :app as Gradle lists it (debug, or <flavour>Debug for an app with flavours)` });
  });

  // review codex-1 #8: a link is settled by the gradleRoot option only where the link is the Gradle root or above it
  it('a link: the gradleRoot option only for the Gradle root itself; a linked .gitignore says to replace the link', async () => {
    const ignore = copyFixture();
    write(ignore, 'real-ignore', 'x\n'); // test input
    symlinkSync(path.join(ignore, 'real-ignore'), path.join(ignore, '.gitignore'));
    const e = await refused(ignore, { gradleRoot: 'android', module: ':app', variant: 'debug' });
    const said = '.gitignore is a link: izzy-ds installs into files and folders of the repository itself, never through a link. Replace .gitignore by the real file or folder and run it again.';
    expect([e.message, e.firstSetup]).toEqual([said, said]);
    expect(e.option).toBeUndefined();
    const linked = copyFixture();
    renameSync(path.join(linked, 'android'), path.join(linked, 'android.real'));
    symlinkSync(path.join(linked, 'android.real'), path.join(linked, 'android'));
    const r = await refused(linked, { gradleRoot: 'android' });
    const rootSaid =
      'android is a link: izzy-ds installs into files and folders of the repository itself, never through a link. Replace android by the real file or folder (or point the install at the real Gradle root with platforms.android.options.gradleRoot) and run it again.';
    expect([r.message, r.firstSetup]).toEqual([rootSaid, rootSaid]);
    expect(r.option).toEqual({ key: 'gradleRoot', placeholder: '<folder>', means: 'the real folder of the Gradle build, inside the repository and not reached through a link' });
  });

  it('two Gradle roots at one depth: gradleRoot, with the first as the example', async () => {
    const root = copyFixture();
    cpSync(path.join(root, 'android'), path.join(root, 'mobile'), { recursive: true });
    const e = await refused(root, {});
    const said = (where: string) =>
      `Gradle settings files are in android and mobile: izzy-ds will not guess which is the project. Set platforms.android.options.gradleRoot${where} to the one to install into.`;
    expect(e.message).toBe(said(IN_CONFIG));
    expect(e.firstSetup).toBe(said(''));
    expect(e.option).toEqual({ key: 'gradleRoot', example: 'android' });
  });

  it('no Gradle root near the top: gradleRoot, with a placeholder (there is nothing to take an example from)', async () => {
    const root = copyFixture();
    rmSync(path.join(root, SETTINGS));
    const e = await refused(root, {});
    const said = (where: string) => `no settings.gradle(.kts) is in the repository root or two levels below it. Set platforms.android.options.gradleRoot${where} to the folder that holds it.`;
    expect(e.message).toBe(said(IN_CONFIG));
    expect(e.firstSetup).toBe(said(''));
    expect(e.option).toEqual({ key: 'gradleRoot', placeholder: '<folder>', means: 'the folder that holds the settings.gradle(.kts) of the Android build' });
  });

  it('a refusal that names no option carries none, and its first-setup text is its message', async () => {
    const root = copyFixture();
    write(root, 'android/settings.gradle.kts', 'include(":app")\n'); // test input: no pluginManagement block
    edit(root, APP, (t) => t.replace('plugins {', 'plugins {{'));
    const e = await refused(root, { gradleRoot: 'android', module: ':app' });
    expect(e.option).toBeUndefined();
    expect(e.firstSetup).toBe(e.message);
  });
});
