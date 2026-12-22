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
import { rmSync } from 'node:fs';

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
    expect(e.option).toEqual({ key: 'module', example: ':app' });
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

  it('a module the settings do not include: module, with an included one as the example', async () => {
    const root = copyFixture();
    const e = await refused(root, { gradleRoot: 'android', module: ':sample' });
    const said = `platforms.android.options.module is :sample, which ${SETTINGS} does not include (its include statements name :app). Set the option to the app module, or include it in the settings.`;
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
    expect(e.option).toEqual({ key: 'variant', example: 'debug' });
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
    expect(e.option).toEqual({ key: 'gradleRoot', example: '<folder>' });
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
