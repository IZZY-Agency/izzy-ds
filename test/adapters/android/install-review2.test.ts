// The second review of the Android install (review codex-2, N01-N12). Every project is a copy of the fixture app edited
// to a shape, and every script below is a test input.
import { describe, expect, it } from 'vitest';
import type { PlanStep } from '../../../src/core/seams.js';
import { androidInstallSteps, AndroidInstallError } from '../../../src/adapters/android/install.js';
import { blocksNamed, lexGradle, statementsOf } from '../../../src/adapters/android/gradle-script.js';
import { androidProjectConfig, applyFileSteps, context, copyFixture, edit, KIT_DIR, read, write } from './install-helpers.js';

const SETTINGS = 'android/settings.gradle.kts';
const APP = 'android/app/build.gradle.kts';
const OPTIONS = { gradleRoot: 'android', module: ':app', variant: 'debug' };
const INCLUDE = 'includeBuild("../.izzy-ds/android")';
const ROOT_BUILD = 'android/build.gradle.kts';
const NO_MODULE = { gradleRoot: 'android', variant: 'debug' };
const VERSIONED_ROBORAZZI = 'plugins {\n    id("io.github.takahirom.roborazzi") version "1.77.0"\n}\n';

const plan = (root: string, options: Record<string, unknown> = OPTIONS) => androidInstallSteps(context(root, {}, androidProjectConfig(options)), KIT_DIR);
async function refusal(root: string, options: Record<string, unknown> = OPTIONS): Promise<string> {
  const err = await plan(root, options).then(
    () => null,
    (e: unknown) => e,
  );
  expect(err, 'the install should refuse').toBeInstanceOf(AndroidInstallError);
  return (err as Error).message;
}
const integrated = (list: PlanStep[], file: string) => list.find((s): s is Extract<PlanStep, { kind: 'integrate' }> => s.kind === 'integrate' && s.path === file);
const nextOf = (list: PlanStep[]): string[] => list.flatMap((s) => (s.kind === 'set-platform-config' ? (s.next ?? []) : []));

describe('N01: the body of an unbraced if, else, for, while or `->` is never a statement of its own', () => {
  it.each([
    ['an if on the line above', 'if (x)\ndependencies {\n}\n'],
    ['an else on the line above', 'if (x) foo()\nelse\ndependencies {\n}\n'],
    ['an else if', 'if (x) foo()\nelse if (y)\n    dependencies {\n    }\n'],
    ['a for', 'for (p in ps)\n    dependencies {\n    }\n'],
    ['a while', 'while (x)\n    dependencies {\n    }\n'],
    ['a when branch', 'when (x) {\n    1 ->\n        dependencies {\n        }\n}\n'],
  ])('Kotlin, %s: no block', (_name, src) => {
    expect(blocksNamed(lexGradle(src, 'kotlin'), 'dependencies')).toEqual([]);
  });

  it('Groovy: an if on the line above, and a switch case', () => {
    expect(blocksNamed(lexGradle('if (x)\ndependencies {\n}\n', 'groovy'), 'dependencies')).toEqual([]);
    expect(blocksNamed(lexGradle("switch (x) {\n    case 'a':\n        dependencies {\n        }\n}\n", 'groovy'), 'dependencies')).toEqual([]);
  });

  it.each([
    ['after a whole if statement', 'if (x) foo()\ndependencies {\n}\n'],
    ['after a braced if', 'if (x) {\n    foo()\n}\ndependencies {\n}\n'],
    ['after a do-while', 'do {\n    foo()\n} while (x)\ndependencies {\n}\n'],
    ['after a call', 'foo(1)\ndependencies {\n}\n'],
  ])('Kotlin, %s: the block is a statement', (_name, src) => {
    expect(blocksNamed(lexGradle(src, 'kotlin'), 'dependencies')).toHaveLength(1);
  });

  it('an if and its unbraced body are one statement of the block', () => {
    const tokens = lexGradle('pluginManagement {\n    if (p)\n        includeBuild("x")\n    else\n        foo()\n    repositories { }\n}\n', 'kotlin');
    const [pm] = blocksNamed(tokens, 'pluginManagement');
    expect(statementsOf(tokens, pm!).map(([a]) => tokens[a]!.text)).toEqual(['if', 'repositories']);
  });

  it.each([
    ['an unbraced if', `pluginManagement {\n    if (providers.gradleProperty("useKit").isPresent)\n        ${INCLUDE}\n    repositories {`],
    ['a braced if', `pluginManagement {\n    if (providers.gradleProperty("useKit").isPresent) {\n        ${INCLUDE}\n    }\n    repositories {`],
    ['a when branch', `pluginManagement {\n    when (providers.gradleProperty("useKit").isPresent) {\n        true -> ${INCLUDE}\n        else -> {}\n    }\n    repositories {`],
  ])("a conditional includeBuild of the kit (%s) is refused with the line to make unconditional", async (_name, piece) => {
    const root = copyFixture();
    edit(root, SETTINGS, (t) => t.replace('pluginManagement {\n    repositories {', piece));
    const message = await refusal(root);
    expect(message).toContain(`${SETTINGS}, line 5`); // the fixture's two comment lines, pluginManagement, the condition
    expect(message).toMatch(/of line 4\)/);
    expect(message).toMatch(/conditional/);
    expect(message).toContain(`Make it unconditional: \`${INCLUDE}\` as the first line of pluginManagement`);
  });

  it('a conditional dependencies block is not the block the test BOM goes in', async () => {
    const root = copyFixture();
    edit(root, APP, (t) =>
      t.replace('dependencies {\n    implementation(platform(libs.androidx.compose.bom))\n', 'if (System.getenv("CI") == null)\ndependencies {\n    implementation(platform(libs.androidx.compose.bom))\n}\n\ndependencies {\n'),
    );
    const list = await plan(root);
    expect(integrated(list, APP)!.after).not.toContain('androidTestImplementation');
    expect(nextOf(list).join('\n')).toMatch(/no Compose BOM/);
  });

  it('a conditional izzyDs block is not the block to read: refused, never a second one', async () => {
    const root = copyFixture();
    edit(root, APP, (t) => `${t}\nif (System.getenv("CI") == null)\n    izzyDs {\n    }\n`);
    expect(await refusal(root)).toMatch(/izzyDs is written other than as one top-level/);
  });
});

describe("N02: a trailing comma in Kotlin's include(…)", () => {
  it.each([
    ['on one line', 'include(":app",)'],
    ['over several lines', 'include(\n    ":app",\n)'],
  ])('%s: the module is derived without the option', async (_name, line) => {
    const root = copyFixture();
    edit(root, SETTINGS, (t) => t.replace('include(":app")', line));
    const list = await plan(root, { gradleRoot: 'android', variant: 'debug' });
    expect(integrated(list, 'android/app/build.gradle.kts')).toBeDefined();
  });
});

describe('N03: an explicit module is taken only when the settings name neither it nor a project it is inside', () => {
  it('a parent moved by projectDir: the child cannot be placed, refused naming the parent', async () => {
    const root = copyFixture();
    edit(root, SETTINGS, (t) => t.replace('include(":app")', 'include(":apps")\nproject(":apps").projectDir = file("mobile")\ninclude(":apps:phone")'));
    write(root, 'android/apps/phone/build.gradle.kts', read(root, APP)); // where Gradle would look without the move
    write(root, 'android/mobile/phone/build.gradle.kts', read(root, APP)); // where the move puts it
    const message = await refusal(root, { gradleRoot: 'android', module: ':apps:phone', variant: 'debug' });
    expect(message).toMatch(/line 26 names :apps, a project :apps:phone is inside/);
  });
});

describe('N04: an included build file izzy-ds cannot read makes the choice of the module uncertain', () => {
  const sample = "// test input: a sample app whose build file holds a division\nplugins {\n    id 'com.android.application'\n}\ndef half = 4 / 2\n";
  it('without the option: refused, naming that file and why', async () => {
    const root = copyFixture();
    edit(root, SETTINGS, (t) => t.replace('include(":app")', 'include(":app")\ninclude(":sample")'));
    write(root, 'android/sample/build.gradle', sample);
    const message = await refusal(root, NO_MODULE);
    expect(message).toContain('android/sample/build.gradle, line 5: a "/" outside a comment or string');
    expect(message).toMatch(/platforms\.android\.options\.module/);
  });
  it('with the option: the other project is no obstacle', async () => {
    const root = copyFixture();
    edit(root, SETTINGS, (t) => t.replace('include(":app")', 'include(":app")\ninclude(":sample")'));
    write(root, 'android/sample/build.gradle', sample);
    expect(integrated(await plan(root), APP)).toBeDefined();
  });
});

describe('N05: a request with apply false never makes its project an app', () => {
  it('an unresolved alias with apply false at the root: the module is derived, the version check keeps its line', async () => {
    const root = copyFixture();
    edit(root, ROOT_BUILD, (t) => t.replace('    alias(libs.plugins.kotlin.compose) apply false\n', '    alias(libs.plugins.kotlin.compose) apply false\n    alias(tools.plugins.spotless) apply false\n'));
    const list = await plan(root, NO_MODULE);
    expect(integrated(list, APP)).toBeDefined();
    expect(nextOf(list).join('\n')).toMatch(/could not resolve the plugin alias tools\.plugins\.spotless/);
  });
  it('an unresolved alias without apply false still makes the choice uncertain', async () => {
    const root = copyFixture();
    edit(root, ROOT_BUILD, (t) => t.replace('    alias(libs.plugins.kotlin.compose) apply false\n', '    alias(libs.plugins.kotlin.compose) apply false\n    alias(tools.plugins.spotless)\n'));
    expect(await refusal(root, NO_MODULE)).toMatch(/tools\.plugins\.spotless: izzy-ds cannot resolve it/);
  });
});

describe('N06: a version in pluginManagement { plugins { } } is a default for requests without one', () => {
  const withDefault = (root: string) =>
    edit(root, SETTINGS, (t) => t.replace('pluginManagement {\n    repositories {', 'pluginManagement {\n    plugins {\n        id("com.android.application") version "8.5.0"\n    }\n    repositories {'));
  it('overridden by the requests own versions: no refusal', async () => {
    const root = copyFixture();
    withDefault(root);
    expect(integrated(await plan(root), APP)).toBeDefined();
  });
  it('consumed by requests without a version: refused on the default', async () => {
    const root = copyFixture();
    withDefault(root);
    edit(root, ROOT_BUILD, (t) => t.replace('alias(libs.plugins.android.application) apply false', 'id("com.android.application") apply false'));
    edit(root, APP, (t) => t.replace('    alias(libs.plugins.android.application)\n', '    id("com.android.application")\n'));
    expect(await refusal(root)).toMatch(/android\/settings\.gradle\.kts, line 5: the Android Gradle plugin 8\.5\.0/);
  });
});

describe('N07: a project inside the module that the settings move gets a next line, never a guess', () => {
  it('the moved child is not looked for at its default folder, and the line says what Gradle says', async () => {
    const root = copyFixture();
    edit(root, SETTINGS, (t) => t.replace('include(":app")', 'include(":app")\ninclude(":app:feature")\nproject(":app:feature").projectDir = file("features/payments")'));
    write(root, 'android/features/payments/build.gradle.kts', VERSIONED_ROBORAZZI);
    write(root, 'android/app/feature/build.gradle.kts', VERSIONED_ROBORAZZI); // a stale file where the child no longer is
    const list = await plan(root);
    expect(integrated(list, APP)).toBeDefined();
    const line = nextOf(list).find((l) => l.includes(':app:feature'));
    expect(line).toMatch(/android\/settings\.gradle\.kts, line 27 names :app:feature/);
    expect(line).toMatch(/did not look/);
    expect(line).toContain('already on the classpath with an unknown version');
  });
});

describe('N08: printed Gradle commands use the wrapper only when the Gradle root has it', () => {
  const versionless = (root: string) => edit(root, 'android/gradle/libs.versions.toml', (t) => t.replace('android-application = { id = "com.android.application", version.ref = "agp" }', 'android-application = { id = "com.android.application" }'));
  const convention = (root: string) => edit(root, APP, (t) => t.replace('    alias(libs.plugins.kotlin.compose)\n', '    alias(libs.plugins.kotlin.compose)\n    id("com.example.convention")\n'));
  it('no gradlew: `gradle …`', async () => {
    const root = copyFixture();
    versionless(root);
    convention(root);
    const next = nextOf(await plan(root)).join('\n');
    expect(next).toContain('`gradle :app:buildEnvironment` in android');
    expect(next).toContain('`gradle :app:tasks --all` in android');
    expect(next).not.toContain('./gradlew');
  });
  it('gradlew there: `./gradlew …`', async () => {
    const root = copyFixture();
    versionless(root);
    convention(root);
    write(root, 'android/gradlew', '#!/bin/sh\n# test input: a wrapper script\n');
    const next = nextOf(await plan(root)).join('\n');
    expect(next).toContain('`./gradlew :app:buildEnvironment` in android');
    expect(next).toContain('`./gradlew :app:tasks --all` in android');
    expect(next).not.toContain('buildSrc');
  });
  it('a buildSrc: buildEnvironment does not list its classpath (a real run shows it), so the line adds the command that does', async () => {
    const root = copyFixture();
    versionless(root);
    write(root, 'android/gradlew', '#!/bin/sh\n# test input: a wrapper script\n');
    write(root, 'android/buildSrc/build.gradle.kts', 'plugins {\n    java\n}\n'); // test input
    const line = nextOf(await plan(root)).find((l) => l.includes('found no version of the Android Gradle plugin'));
    expect(line).toContain('`./gradlew :app:buildEnvironment` in android');
    expect(line).toContain('`./gradlew :buildSrc:dependencies --configuration runtimeClasspath` in android');
  });
});

const GALLERY_KT = 'android/app/src/debug/kotlin/com/example/app/izzyds/AppGallery.kt';
const MANIFEST = 'android/app/src/debug/AndroidManifest.xml';
const galleryObject = 'package com.example.app.izzyds\n\n// test input: the gallery object, moved by the developer\nobject AppGallery\n';
const createdAt = (list: PlanStep[], file: string) => list.find((s) => s.kind === 'create' && s.path === file);

describe('N09: the gallery is looked for in every source set the selected variant compiles', () => {
  const FREE = { gradleRoot: 'android', module: ':app', variant: 'freeDebug' };
  it.each([['src/freeDebug/kotlin'], ['src/free/kotlin'], ['src/free/java']])('freeDebug, declared under %s: no second gallery object', async (dir) => {
    const root = copyFixture();
    write(root, `android/app/${dir}/com/example/app/izzyds/AppGallery.kt`, galleryObject);
    expect(createdAt(await plan(root, FREE), GALLERY_KT)).toBeUndefined();
  });
  it('freeDebug, declared only under src/paid/kotlin (not compiled by freeDebug): the gallery object is created', async () => {
    const root = copyFixture();
    write(root, 'android/app/src/paid/kotlin/com/example/app/izzyds/AppGallery.kt', galleryObject);
    expect(createdAt(await plan(root, FREE), GALLERY_KT)).toBeDefined();
  });
});

describe('N10: a previewPackages that is provably empty gets a next line with the expected setting', () => {
  async function installedWith(previewLine: string | null): Promise<string[]> {
    const root = copyFixture();
    applyFileSteps(root, await plan(root));
    if (previewLine !== null) edit(root, APP, (t) => t.replace(/previewPackages\.set\([^\n]*\)\n/, `${previewLine}\n`));
    return nextOf(await plan(root));
  }
  it.each([['previewPackages.set(emptyList())'], ['previewPackages.set(listOf())'], ['previewPackages.set(emptyList<String>())'], ['previewPackages.set(listOf<String>())']])('%s', async (line) => {
    const next = (await installedWith(line)).join('\n');
    expect(next).toMatch(/previewPackages is empty/);
    expect(next).toContain('previewPackages.set(listOf("com.example.app"))');
  });
  it('a filled list is the developer’s: no line', async () => {
    expect((await installedWith('previewPackages.set(listOf("com.example.other"))')).join('\n')).not.toMatch(/previewPackages/);
    expect((await installedWith(null)).join('\n')).not.toMatch(/previewPackages/);
  });
});

describe('N11, N12: manifest attributes are matched by namespace and local name, in the scope of their element', () => {
  async function wired(): Promise<{ root: string; xml: string; activity: string }> {
    const root = copyFixture();
    const step = (await plan(root)).find((s): s is Extract<PlanStep, { kind: 'create' }> => s.kind === 'create' && s.path === MANIFEST);
    expect(step, 'the fixture has no debug manifest: the install creates it').toBeDefined();
    const activity = /<activity[^>]*android:name="([^"]+)"/.exec(step!.contents)![1]!;
    return { root, xml: step!.contents, activity };
  }
  const activities = (xml: string) => xml.split('<activity').length - 1;

  it('N11: the gallery activity written with a prefix its own element binds is recognised: no second one', async () => {
    const { root, xml } = await wired();
    const start = xml.indexOf('<activity');
    const end = xml.indexOf('</activity>') + '</activity>'.length;
    const local = xml.slice(start, end).replaceAll('android:', 'a:').replace('<activity', '<activity xmlns:a="http://schemas.android.com/apk/res/android"');
    write(root, MANIFEST, xml.slice(0, start) + local + xml.slice(end));
    const list = await plan(root);
    expect(list.find((s) => 'path' in s && s.path === MANIFEST)).toBeUndefined();
  });

  it('N12: the class name in another attribute does not wire the activity: the gallery activity is added once', async () => {
    const { root, xml, activity } = await wired();
    write(root, MANIFEST, `<?xml version="1.0" encoding="utf-8"?>\n<!-- test input -->\n<manifest xmlns:android="http://schemas.android.com/apk/res/android">\n    <application>\n        <activity android:name="com.example.app.Other" android:label="${activity}" />\n    </application>\n</manifest>\n`);
    const step = integrated(await plan(root), MANIFEST);
    expect(step, xml).toBeDefined();
    expect(activities(step!.after)).toBe(2);
  });

  it('N12: a prefix the activity binds to another namespace does not wire it: the gallery activity is added once', async () => {
    const { root, activity } = await wired();
    write(root, MANIFEST, `<?xml version="1.0" encoding="utf-8"?>\n<!-- test input -->\n<manifest xmlns:android="http://schemas.android.com/apk/res/android">\n    <application>\n        <activity xmlns:a="https://example.com/not-android" a:name="${activity}" android:name="com.example.app.Other" />\n    </application>\n</manifest>\n`);
    const step = integrated(await plan(root), MANIFEST);
    expect(step).toBeDefined();
    expect(activities(step!.after)).toBe(2);
  });

  it('N12: the class name in an attribute of another namespace does not wire it either', async () => {
    const { root, activity } = await wired();
    write(root, MANIFEST, `<?xml version="1.0" encoding="utf-8"?>\n<!-- test input -->\n<manifest xmlns:android="http://schemas.android.com/apk/res/android" xmlns:other="https://example.com/other">\n    <application>\n        <activity other:name="${activity}" android:name="com.example.app.Other" />\n    </application>\n</manifest>\n`);
    const step = integrated(await plan(root), MANIFEST);
    expect(step).toBeDefined();
    expect(activities(step!.after)).toBe(2);
  });
});
