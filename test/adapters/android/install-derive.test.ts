// What the Android install derives from a project's Gradle files (review codex-1: M05 modules, M06 catalogs, M07
// versions, M02 Roborazzi under the module, M09 variants, M14 globs). izzy-ds reads Gradle files, it does not evaluate
// them: a fact is proved from the files, or it is a `next` line when being wrong is harmless, or a refusal naming the
// file or the option. Every project here is a copy of the fixture app edited to a shape: test input.
import { describe, expect, it } from 'vitest';
import type { PlanStep } from '../../../src/core/seams.js';
import { androidInstallSteps, AndroidInstallError } from '../../../src/adapters/android/install.js';
import { androidProjectConfig, context, copyFixture, edit, GROOVY_FIXTURE, KIT_DIR, write } from './install-helpers.js';

const SETTINGS = 'android/settings.gradle.kts';
const APP = 'android/app/build.gradle.kts';
const ROOT_BUILD = 'android/build.gradle.kts';
const CATALOG = 'android/gradle/libs.versions.toml';

const ROOT_ONLY = { gradleRoot: 'android' };
const plan = (root: string, options: Record<string, unknown> = ROOT_ONLY) => androidInstallSteps(context(root, {}, androidProjectConfig(options)), KIT_DIR);
async function refusal(root: string, options: Record<string, unknown> = ROOT_ONLY): Promise<string> {
  const err = await plan(root, options).then(
    () => null,
    (e: unknown) => e,
  );
  expect(err, 'the install should refuse').toBeInstanceOf(AndroidInstallError);
  return (err as Error).message;
}
const nextOf = (list: PlanStep[]): string[] => list.flatMap((s) => (s.kind === 'set-platform-config' ? (s.next ?? []) : []));
const patchOf = (list: PlanStep[]) => list.find((s): s is Extract<PlanStep, { kind: 'set-platform-config' }> => s.kind === 'set-platform-config')!.patch;
const integrated = (list: PlanStep[], file: string) => list.find((s): s is Extract<PlanStep, { kind: 'integrate' }> => s.kind === 'integrate' && s.path === file);

// a second app module the settings file does not include (test input)
const SAMPLE_APP = 'plugins {\n    id("com.android.application") version "8.0.0"\n}\nandroid {\n    namespace = "com.example.sample"\n}\n';

describe('M05: the modules are what the settings file includes by literal include statements', () => {
  it('a folder with its own settings file is another build: never walked into, never offered as a module', async () => {
    const root = copyFixture();
    // test input: a root Gradle build that does not include android/, which is a build of its own
    write(root, 'settings.gradle.kts', 'rootProject.name = "mono"\n');
    write(root, 'build.gradle.kts', '// test input\n');
    const message = await refusal(root, {});
    expect(message).toMatch(/android\/settings\.gradle\.kts/);
    expect(message).toMatch(/gradleRoot/);
  });

  it('a nested build under the chosen root is not scanned: its old Android Gradle plugin and its app are no concern', async () => {
    const root = copyFixture();
    write(root, 'android/samples/other/settings.gradle.kts', 'rootProject.name = "other"\ninclude(":app")\n');
    write(root, 'android/samples/other/app/build.gradle.kts', SAMPLE_APP);
    const list = await plan(root);
    expect(integrated(list, APP)).toBeDefined();
  });

  it('an app folder the settings do not include is no second module, and its versions are not checked', async () => {
    const root = copyFixture();
    write(root, 'android/sample/build.gradle.kts', SAMPLE_APP);
    const list = await plan(root);
    expect(patchOf(list).options).toMatchObject({ module: ':app' });
  });

  it('two included app modules are refused with the option to set; an included nested path is a module of its own', async () => {
    const root = copyFixture();
    edit(root, SETTINGS, (t) => t.replace('include(":app")', 'include(":app", ":apps:main")'));
    write(root, 'android/apps/main/build.gradle.kts', SAMPLE_APP.replace(' version "8.0.0"', ''));
    expect(await refusal(root)).toMatch(/:app, :apps:main[^]*platforms\.android\.options\.module/);
    const list = await plan(root, { gradleRoot: 'android', module: ':apps:main' });
    expect(integrated(list, 'android/apps/main/build.gradle.kts')).toBeDefined();
  });

  it('a module option the settings do not include is refused', async () => {
    const root = copyFixture();
    write(root, 'android/sample/build.gradle.kts', SAMPLE_APP);
    expect(await refusal(root, { gradleRoot: 'android', module: ':sample' })).toMatch(/:sample[^]*android\/settings\.gradle\.kts[^]*include/);
  });

  it('an include that is not a literal: the module cannot be derived, an explicit module with its build file where Gradle looks is accepted', async () => {
    const root = copyFixture();
    edit(root, SETTINGS, (t) => t.replace('include(":app")', 'listOf(":app").forEach { include(it) }'));
    expect(await refusal(root)).toMatch(/android\/settings\.gradle\.kts[^]*platforms\.android\.options\.module/);
    const list = await plan(root, { gradleRoot: 'android', module: ':app' });
    expect(integrated(list, APP)).toBeDefined();
  });

  it('projectDir or buildFileName in the settings: accepted for an explicit module the settings say nothing else about, refused otherwise', async () => {
    const root = copyFixture();
    edit(root, SETTINGS, (t) => t.replace('include(":app")', 'include(":app", ":lib")\nproject(":lib").projectDir = file("libs/lib")'));
    expect(await refusal(root)).toMatch(/projectDir[^]*platforms\.android\.options\.module/);
    expect(integrated(await plan(root, { gradleRoot: 'android', module: ':app' }), APP)).toBeDefined();

    const moved = copyFixture();
    edit(moved, SETTINGS, (t) => `${t}project(":app").buildFileName = "app.gradle.kts"\n`);
    expect(await refusal(moved, { gradleRoot: 'android', module: ':app' })).toMatch(/android\/settings\.gradle\.kts[^]*:app[^]*buildFileName|buildFileName[^]*:app/);
  });

  it('Groovy: include with several literal paths', async () => {
    const root = copyFixture(GROOVY_FIXTURE);
    edit(root, 'android/settings.gradle', (t) => t.replace("include ':app'", "include ':app', ':lib'"));
    write(root, 'android/lib/build.gradle', "plugins {\n    id 'com.android.library'\n}\n");
    const list = await plan(root);
    expect(patchOf(list).options).toMatchObject({ module: ':app' });
  });
});

describe('M06: the default libs catalog', () => {
  const TOOLS = 'dependencyResolutionManagement {\n    versionCatalogs {\n        create("tools") {\n            from(files("gradle/tools.versions.toml"))\n        }\n    }\n}\n';

  it('stays readable when the settings only add another catalog: the app is found and its BOM read', async () => {
    const root = copyFixture();
    edit(root, SETTINGS, (t) => t + TOOLS);
    write(root, 'android/gradle/tools.versions.toml', '# test input\n[versions]\nx = "1"\n');
    const list = await plan(root);
    expect(patchOf(list).options).toMatchObject({ module: ':app' });
    expect(integrated(list, APP)!.after).toContain('androidTestImplementation(platform(libs.androidx.compose.bom))');
  });

  it('is unreadable when the settings create a catalog named libs or rename the default one: the alias is named', async () => {
    const root = copyFixture();
    edit(root, SETTINGS, (t) => t + TOOLS.replace('"tools"', '"libs"'));
    expect(await refusal(root)).toMatch(/libs\.plugins\.android\.application[^]*android\/app\/build\.gradle\.kts|android\/app\/build\.gradle\.kts[^]*libs\.plugins\.android\.application/);
    const renamed = copyFixture();
    edit(renamed, SETTINGS, (t) => t.replace('    repositoriesMode', '    defaultLibrariesExtensionName.set("deps")\n    repositoriesMode'));
    expect(await refusal(renamed)).toMatch(/libs\.plugins\.android\.application/);
  });

  it('an alias of another catalog is named in a next line when the module is set', async () => {
    const root = copyFixture();
    edit(root, SETTINGS, (t) => t + TOOLS);
    edit(root, APP, (t) => t.replace('    alias(libs.plugins.kotlin.compose)\n', '    alias(libs.plugins.kotlin.compose)\n    alias(tools.plugins.lint)\n'));
    const list = await plan(root, { gradleRoot: 'android', module: ':app' });
    expect(nextOf(list).join('\n')).toMatch(/tools\.plugins\.lint/);
  });
});

describe('M07: versions are checked only where they can reach the module', () => {
  it('an unused catalog entry with an old Android Gradle plugin is no refusal', async () => {
    const root = copyFixture();
    edit(root, CATALOG, (t) => t.replace('[plugins]\n', '[plugins]\nold-library = { id = "com.android.library", version = "8.1.0" }\n').replace('[libraries]\n', '[libraries]\nold-agp = "com.android.tools.build:gradle:8.0.0"\n'));
    expect(integrated(await plan(root), APP)).toBeDefined();
  });

  it('the version on the request goes before the catalog: also the dotted .version(...)', async () => {
    const root = copyFixture();
    edit(root, ROOT_BUILD, (t) => t.replace('alias(libs.plugins.android.application) apply false', 'alias(libs.plugins.android.application) version "8.5.0" apply false'));
    expect(await refusal(root)).toMatch(/8\.5\.0/);
    const dotted = copyFixture();
    edit(dotted, ROOT_BUILD, (t) => t.replace('alias(libs.plugins.android.application) apply false', 'id("com.android.application").version("8.6.0") apply false'));
    expect(await refusal(dotted)).toMatch(/8\.6\.0/);
  });

  it("the settings' pluginManagement plugins are checked where a request without a version takes them (N06)", async () => {
    const root = copyFixture();
    edit(root, SETTINGS, (t) => t.replace('pluginManagement {\n', 'pluginManagement {\n    plugins {\n        id("com.android.application") version "8.2.0"\n    }\n'));
    edit(root, ROOT_BUILD, (t) => t.replace('alias(libs.plugins.android.application) apply false', 'id("com.android.application") apply false'));
    edit(root, APP, (t) => t.replace('alias(libs.plugins.android.application)', 'id("com.android.application")'));
    expect(await refusal(root)).toMatch(/android\/settings\.gradle\.kts[^]*8\.2\.0/);
  });

  it('a version izzy-ds cannot find is a next line with the command that shows it', async () => {
    const root = copyFixture();
    edit(root, ROOT_BUILD, (t) => t.replace('    alias(libs.plugins.android.application) apply false\n', ''));
    edit(root, APP, (t) => t.replace('alias(libs.plugins.android.application)', 'id("com.android.application")'));
    const list = await plan(root);
    expect(nextOf(list).join('\n')).toMatch(/Android Gradle plugin[^]*:app:buildEnvironment/);
  });
});

describe("M02: the kit applied to the module, against the module's own Gradle descendants", () => {
  const ROBO = 'plugins {\n    id("com.android.library")\n    id("io.github.takahirom.roborazzi") version "1.77.0"\n}\n';

  it('a child of the module that asks for Roborazzi with a version is refused, naming both declarations', async () => {
    const root = copyFixture();
    edit(root, SETTINGS, (t) => t.replace('include(":app")', 'include(":app")\ninclude(":app:feature")'));
    write(root, 'android/app/feature/build.gradle.kts', ROBO);
    const message = await refusal(root);
    expect(message).toMatch(/android\/app\/feature\/build\.gradle\.kts, line 3/);
    expect(message).toMatch(/android\/app\/build\.gradle\.kts/);
  });

  it('a sibling module with a versioned Roborazzi is no conflict', async () => {
    const root = copyFixture();
    edit(root, SETTINGS, (t) => t.replace('include(":app")', 'include(":app", ":feature")'));
    write(root, 'android/feature/build.gradle.kts', ROBO);
    expect(integrated(await plan(root), APP)).toBeDefined();
  });
});

describe('M09: the variant', () => {
  it.each([
    ['testBuildType', '    testBuildType = "staging"\n'],
    ['androidComponents', '}\nandroidComponents {\n    beforeVariants { }\n'],
    ['variantFilter', '    variantFilter { }\n'],
  ])('without a variant option, a module that mentions %s is refused, naming the option', async (_name, piece) => {
    const root = copyFixture();
    edit(root, APP, (t) => t.replace('    compileSdk = 37\n', `    compileSdk = 37\n${piece}`));
    expect(await refusal(root)).toMatch(/platforms\.android\.options\.variant/);
  });

  it('a plugin izzy-ds cannot read is a next line with the command that lists the variant tasks', async () => {
    const root = copyFixture();
    edit(root, APP, (t) => t.replace('    alias(libs.plugins.kotlin.compose)\n', '    alias(libs.plugins.kotlin.compose)\n    id("com.example.convention.android")\n'));
    const list = await plan(root);
    expect(nextOf(list).join('\n')).toMatch(/com\.example\.convention\.android[^]*:app:tasks --all/);
  });

  it("an explicit <flavor>Debug adds the flavor's source sets; one that can't be split is a next line", async () => {
    const root = copyFixture();
    const one = patchOf(await plan(root, { gradleRoot: 'android', module: ':app', variant: 'freeDebug' }));
    expect(one.source).toContain('android/app/src/{main,debug,free,freeDebug}/**/*.kt');
    const two = await plan(root, { gradleRoot: 'android', module: ':app', variant: 'freeProdDebug' });
    expect(patchOf(two).source).toContain('android/app/src/{main,debug,freeProd,freeProdDebug}/**/*.kt');
    expect(nextOf(two).join('\n')).toMatch(/freeProdDebug[^]*src\/<flavor>/);
  });
});

describe('M14: the globs written into the config', () => {
  it('a folder with glob characters becomes a literal prefix the config accepts and the matcher matches only there', async () => {
    const { parseConfig } = await import('../../../src/core/config.js');
    const { expandRepoGlobs } = await import('../../../src/core/glob.js');
    const fs = await import('node:fs');
    const root = copyFixture();
    fs.mkdirSync(`${root}/client@2`);
    fs.renameSync(`${root}/android`, `${root}/client@2/android`);
    write(root, 'client@2/android/app/src/main/kotlin/A.kt', '// test input\n');
    write(root, 'client2/android/app/src/main/kotlin/B.kt', '// test input: what an unescaped @ could also match\n');
    const list = await plan(root, { gradleRoot: 'client@2/android', module: ':app', variant: 'debug' });
    const patch = patchOf(list);
    const config = androidProjectConfig({ gradleRoot: 'client@2/android', module: ':app', variant: 'debug' });
    // the merged patch goes through the full config parser, as setup's merge does
    expect(() => parseConfig(JSON.stringify({ ...config, platforms: { android: { ...config.platforms.android, ...patch } } }))).not.toThrow();
    const matched = await expandRepoGlobs(root, patch.source!);
    expect(matched).toContain('client@2/android/app/src/main/kotlin/A.kt');
    expect(matched.every((f) => f.startsWith('client@2/android/app/'))).toBe(true);
  });

  it('a folder name a glob cannot hold is refused before any step', async () => {
    const fs = await import('node:fs');
    const root = copyFixture();
    fs.renameSync(`${root}/android`, `${root}/and{x}`);
    expect(await refusal(root, { gradleRoot: 'and{x}', module: ':app', variant: 'debug' })).toMatch(/and\{x\}[^]*platforms\.android\.source/);
  });
});
