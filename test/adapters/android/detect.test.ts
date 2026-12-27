import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { tempDir } from '../../helpers/temp.js';
import { detectAndroid as detection, findGradleRoot } from '../../../src/adapters/android/detect.js';

// whether an app was found; every folder of these projects can be listed, so a gap would be a wrong one
const detectAndroid = async (root: string): Promise<boolean> => {
  const { found, gaps } = await detection(root);
  expect(gaps).toEqual([]);
  return found;
};
const fixture = (n: string) => path.join(import.meta.dirname, '../../fixtures/android/detect', n);

describe('android detection', () => {
  it('compose-app is detected, with its Gradle root', async () => {
    expect(await detectAndroid(fixture('compose-app'))).toBe(true);
    expect(await findGradleRoot(fixture('compose-app'), [])).toBe('android');
  });
  it('a JVM-only Gradle project is not Android', async () => {
    expect(await findGradleRoot(fixture('jvm-only'), [])).toBe('.');
    expect(await detectAndroid(fixture('jvm-only'))).toBe(false);
  });
  it('an empty directory has neither', async () => {
    expect(await detectAndroid(fixture('empty'))).toBe(false);
    expect(await findGradleRoot(fixture('empty'), [])).toBeNull();
  });

  // Test inputs written per test: Gradle files with commented-out or deep plugin declarations (A23).
  const project = (files: Record<string, string>): string => {
    const dir = tempDir('izzy-detect-');
    for (const [rel, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      writeFileSync(path.join(dir, rel), text);
    }
    return dir;
  };

  it('a commented-out plugin declaration or catalog id is not evidence (A23)', async () => {
    const dir = project({
      'settings.gradle.kts': 'rootProject.name = "jvm"\n',
      'build.gradle.kts': 'plugins {\n  kotlin("jvm")\n  // id("com.android.application")\n  /* id("com.android.library") */\n}\nval note = "see // id(\'com.android.application\')"\n',
      'gradle/libs.versions.toml': '[plugins]\n# android-application = { id = "com.android.application", version = "9.0.0" }\nkotlin = { id = "org.jetbrains.kotlin.jvm", version = "2.2.0" }\n',
    });
    expect(await detectAndroid(dir)).toBe(false);
  });

  const APP_KTS = 'plugins {\n  id("com.android.application")\n  id("org.jetbrains.kotlin.plugin.compose")\n}\n';

  it('every way of applying the application plugin counts, beside the Compose compiler plugin (A23)', async () => {
    for (const [file, text, catalog] of [
      ['app/build.gradle.kts', 'plugins {\n  id("com.android.application")\n  id("org.jetbrains.kotlin.plugin.compose")\n}\n', null],
      ['app/build.gradle', "plugins {\n  id 'com.android.application'\n  id 'org.jetbrains.kotlin.plugin.compose'\n}\n", null],
      ['app/build.gradle', "apply plugin: 'com.android.application'\napply plugin: 'org.jetbrains.kotlin.plugin.compose'\n", null],
      ['app/build.gradle.kts', 'apply(plugin = "com.android.application")\nplugins {\n  kotlin("plugin.compose")\n}\n', null],
      ['app/build.gradle.kts', 'plugins {\n  alias(libs.plugins.android.application)\n  alias(libs.plugins.kotlin.compose)\n}\n',
        '[plugins]\nandroid-application = { id = "com.android.application", version = "9.4.1" }\nkotlin-compose = "org.jetbrains.kotlin.plugin.compose:2.4.21"\n'],
    ] as const) {
      const files: Record<string, string> = { 'settings.gradle.kts': 'include(":app")\n', [file]: text };
      if (catalog !== null) files['gradle/libs.versions.toml'] = catalog;
      expect(await detectAndroid(project(files)), `${file}: ${text}`).toBe(true);
    }
  });

  it('the older buildFeatures switch counts as Compose, in each spelling; compose = false does not', async () => {
    for (const [file, text, want] of [
      ['app/build.gradle.kts', 'plugins { id("com.android.application") }\nandroid {\n  buildFeatures {\n    compose = true\n  }\n}\n', true],
      ['app/build.gradle', "plugins { id 'com.android.application' }\nandroid {\n  buildFeatures {\n    compose true\n  }\n}\n", true],
      ['app/build.gradle.kts', 'plugins { id("com.android.application") }\nandroid.buildFeatures.compose = true\n', true],
      ['app/build.gradle.kts', 'plugins { id("com.android.application") }\nandroid {\n  buildFeatures {\n    compose = false\n    viewBinding = true\n  }\n}\n', false],
      ['app/build.gradle.kts', 'plugins { id("com.android.application") }\nandroid {\n  buildFeatures {\n    // compose = true\n  }\n}\nval compose = true\n', false],
    ] as const) {
      expect(await detectAndroid(project({ 'settings.gradle.kts': 'include(":app")\n', [file]: text })), `${file}: ${text}`).toBe(want);
    }
  });

  it('an Android app without Compose, a Compose library without an app, and a root-only Compose plugin are not claimed', async () => {
    // a Views app
    expect(await detectAndroid(project({ 'settings.gradle.kts': 'include(":app")\n', 'app/build.gradle.kts': 'plugins { id("com.android.application") }\n' }))).toBe(false);
    // a Compose library, no app module
    expect(await detectAndroid(project({ 'settings.gradle.kts': 'include(":lib")\n', 'lib/build.gradle.kts': 'plugins {\n  id("com.android.library")\n  id("org.jetbrains.kotlin.plugin.compose")\n}\n' }))).toBe(false);
    // the Compose plugin declared with apply false at the root, the app module without it
    expect(
      await detectAndroid(
        project({
          'settings.gradle.kts': 'include(":app")\n',
          'build.gradle.kts': 'plugins {\n  id("com.android.application") version "9.4.1" apply false\n  id("org.jetbrains.kotlin.plugin.compose") version "2.4.21" apply false\n}\n',
          'app/build.gradle.kts': 'plugins { id("com.android.application") }\n',
        }),
      ),
    ).toBe(false);
    // an app applied with apply false only
    expect(await detectAndroid(project({ 'settings.gradle.kts': '', 'build.gradle.kts': 'plugins {\n  id("com.android.application") apply false\n  id("org.jetbrains.kotlin.plugin.compose") apply false\n}\n' }))).toBe(false);
  });

  it('a config that names platforms.android is Android, whatever the Gradle files say', async () => {
    const config = JSON.stringify({ version: 1, role: 'home', prefix: 'ds', sourceLocale: 'en', locales: ['en'], a11yLevel: 'AA', core: { level: 'observe' }, outputs: ['android'], platforms: { android: { level: 'observe', source: ['app/**/*.kt'] } } }); // test input
    expect(await detectAndroid(project({ '.izzy-ds/config.json': config }))).toBe(true);
  });

  it('the real templates: React Native, Flutter and Capacitor apps are not Compose apps; Android\'s Compose templates are', async () => {
    const entry = (n: string) => path.join(import.meta.dirname, '../../fixtures/android/detect/entries', n);
    expect(await detectAndroid(entry('react-native'))).toBe(false);
    expect(await detectAndroid(entry('flutter'))).toBe(false);
    expect(await detectAndroid(entry('capacitor'))).toBe(false);
    expect(await detectAndroid(entry('architecture-template'))).toBe(true);
    expect(await detectAndroid(path.join(import.meta.dirname, '../../fixtures/android/install-app'))).toBe(true);
  });

  it('a declaration deeper than four levels below the Gradle root counts: the depth limit is the root search only (A23)', async () => {
    const dir = project({ 'settings.gradle.kts': 'include(":a:b:c:d:e:app")\n', 'a/b/c/d/e/app/build.gradle.kts': APP_KTS });
    expect(await detectAndroid(dir)).toBe(true);
    // the same depth when the settings cannot be read for certain (the walk)
    expect(await detectAndroid(project({ 'settings.gradle.kts': 'include(modules)\n', 'a/b/c/d/e/app/build.gradle.kts': APP_KTS }))).toBe(true);
  });

  // Review F3: detection reads the build files of the projects the settings include, and the root project's; a Compose app
  // in a folder the build does not include is not this build's.
  it('an unreferenced Compose sample under a JVM build is not Android', async () => {
    const dir = project({
      'settings.gradle.kts': 'rootProject.name = "jvm"\ninclude(":lib")\n',
      'build.gradle.kts': 'plugins {\n  kotlin("jvm") version "2.4.21" apply false\n}\n',
      'lib/build.gradle.kts': 'plugins {\n  kotlin("jvm")\n}\n',
      'samples/demo/build.gradle.kts': APP_KTS,
    });
    expect(await detectAndroid(dir)).toBe(false);
    // included, the same sample is the build's Compose app
    expect(await detectAndroid(project({ 'settings.gradle.kts': 'include(":lib", ":samples:demo")\n', 'lib/build.gradle.kts': 'plugins {\n  kotlin("jvm")\n}\n', 'samples/demo/build.gradle.kts': APP_KTS }))).toBe(true);
    // the root project itself
    expect(await detectAndroid(project({ 'settings.gradle.kts': 'rootProject.name = "one"\n', 'build.gradle.kts': APP_KTS }))).toBe(true);
  });

  it('when the settings cannot be read for certain, the walk never enters a nested build or a cache folder', async () => {
    // test inputs: an include izzy-ds cannot read as literal paths, so every script of the build is looked at
    const settings = 'val modules = listOf(":lib")\ninclude(modules)\n';
    expect(await detectAndroid(project({ 'settings.gradle.kts': settings, 'app/build.gradle.kts': APP_KTS }))).toBe(true);
    for (const at of ['samples/demo', '.gradle/x', '.idea/x', '.kotlin/x', 'build/x', 'lib/build/x']) {
      const files: Record<string, string> = { 'settings.gradle.kts': settings, 'lib/build.gradle.kts': 'plugins {\n  kotlin("jvm")\n}\n', [`${at}/build.gradle.kts`]: APP_KTS };
      if (at === 'samples/demo') files['samples/demo/settings.gradle.kts'] = 'rootProject.name = "demo"\n'; // a nested build of its own
      expect(await detectAndroid(project(files)), at).toBe(false);
    }
  });

  // Review F4: a Compose plugin requested with apply false is no evidence, in any of its forms.
  it('a Compose plugin requested with apply false beside an applied application plugin is not Compose', async () => {
    for (const [file, text, catalog] of [
      ['app/build.gradle.kts', 'plugins {\n  id("com.android.application")\n  id("org.jetbrains.kotlin.plugin.compose") apply false\n}\n', null],
      ['app/build.gradle.kts', 'plugins {\n  id("com.android.application")\n  id("org.jetbrains.kotlin.plugin.compose") version "2.4.21" apply false\n}\n', null],
      ['app/build.gradle', "plugins {\n  id 'com.android.application'\n  id 'org.jetbrains.kotlin.plugin.compose' apply false\n}\n", null],
      ['app/build.gradle.kts', 'plugins {\n  id("com.android.application")\n  kotlin("plugin.compose") apply false\n}\n', null],
      ['app/build.gradle.kts', 'plugins {\n  alias(libs.plugins.android.application)\n  alias(libs.plugins.kotlin.compose) apply false\n}\n',
        '[plugins]\nandroid-application = { id = "com.android.application", version = "9.4.1" }\nkotlin-compose = "org.jetbrains.kotlin.plugin.compose:2.4.21"\n'],
    ] as const) {
      const files: Record<string, string> = { 'settings.gradle.kts': 'include(":app")\n', [file]: text };
      if (catalog !== null) files['gradle/libs.versions.toml'] = catalog;
      expect(await detectAndroid(project(files)), `${file}: ${text}`).toBe(false);
    }
  });
});
