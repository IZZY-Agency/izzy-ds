// The Android install steps (Plan 6 Task 11): what is refused first, then the plan on the fixture app, its edits of the
// project's Gradle files, and that a second run changes nothing. Every project is the fixture app edited to the shape a
// test needs (test input); the kit is the real native/android/kit.
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadCompat } from '../../../src/core/compat.js';
import { kitFiles, renderKitCatalog } from '../../../src/adapters/android/kit-catalog.js';
import { lexGradle } from '../../../src/adapters/android/gradle-script.js';
import { scanTokens } from '../../../src/adapters/android/install-project.js';
import { AndroidInstallError, androidInstallSteps } from '../../../src/adapters/android/install.js';
import type { PlanStep } from '../../../src/core/seams.js';
import { walkRepo } from '../../../src/core/glob.js';
import { androidProjectConfig, applyFileSteps, context, copyFixture, edit, GROOVY_FIXTURE, KIT_DIR, read, tempDir, write } from './install-helpers.js';

const SETTINGS = 'android/settings.gradle.kts';
const APP = 'android/app/build.gradle.kts';
const ROOT_BUILD = 'android/build.gradle.kts';
const CATALOG = 'android/gradle/libs.versions.toml';

async function refusal(root: string, over: Parameters<typeof context>[1] = {}, config = androidProjectConfig()): Promise<string> {
  try {
    await androidInstallSteps(context(root, over, config), KIT_DIR);
  } catch (err) {
    expect(err).toBeInstanceOf(AndroidInstallError);
    return (err as Error).message;
  }
  throw new Error('the install was not refused');
}
const steps = (root: string, config = androidProjectConfig()) => androidInstallSteps(context(root, {}, config), KIT_DIR);
const integrates = (list: PlanStep[]) => list.filter((s): s is Extract<PlanStep, { kind: 'integrate' }> => s.kind === 'integrate');
const integrateOf = (list: PlanStep[], file: string) => integrates(list).find((s) => s.path === file);

describe('androidInstallSteps: a project it must not touch is refused, naming the file and the change to make', () => {
  it('finds no Gradle root, or two, or a settings file in both languages', async () => {
    const empty = tempDir();
    write(empty, 'README.md', 'x');
    expect(await refusal(empty, {}, androidProjectConfig({}))).toMatch(/platforms\.android\.options\.gradleRoot/);
    const two = copyFixture();
    write(two, 'android2/settings.gradle', "rootProject.name = 'y'\n");
    expect(await refusal(two, {}, androidProjectConfig({}))).toMatch(/platforms\.android\.options\.gradleRoot/);
    const both = copyFixture();
    write(both, 'android/settings.gradle', "rootProject.name = 'x'\n");
    expect(await refusal(both)).toMatch(/settings\.gradle and android\/settings\.gradle\.kts|both/);
  });

  it('finds no module, or two modules, that request com.android.application, and refuses the root project', async () => {
    const none = copyFixture();
    edit(none, APP, (s) => s.replace('alias(libs.plugins.android.application)', 'alias(libs.plugins.kotlin.compose)').replace('    alias(libs.plugins.kotlin.compose)\n    alias(libs.plugins.kotlin.compose)', '    alias(libs.plugins.kotlin.compose)'));
    expect(await refusal(none, {}, androidProjectConfig({ gradleRoot: 'android' }))).toMatch(/platforms\.android\.options\.module/);
    const two = copyFixture();
    write(two, 'android/second/build.gradle.kts', 'plugins {\n    id("com.android.application")\n}\n');
    edit(two, SETTINGS, (s) => s.replace('include(":app")', 'include(":app", ":second")'));
    expect(await refusal(two, {}, androidProjectConfig({ gradleRoot: 'android' }))).toMatch(/:app[^]*:second[^]*platforms\.android\.options\.module/);
    const rootModule = copyFixture();
    expect(await refusal(rootModule, {}, androidProjectConfig({ gradleRoot: 'android', module: ':' }))).toMatch(/root project/);
  });

  it('refuses a settings file that moves a project directory, and a flavoured module with no variant option', async () => {
    const moved = copyFixture();
    edit(moved, SETTINGS, (s) => `${s}project(":app").projectDir = file("../elsewhere")\n`);
    expect(await refusal(moved)).toMatch(/android\/settings\.gradle\.kts[^]*projectDir/);
    const flavours = copyFixture();
    edit(flavours, APP, (s) => s.replace('    buildFeatures {', '    flavorDimensions += "tier"\n    productFlavors {\n        create("free") { dimension = "tier" }\n    }\n    buildFeatures {'));
    expect(await refusal(flavours, {}, androidProjectConfig({ gradleRoot: 'android', module: ':app' }))).toMatch(/platforms\.android\.options\.variant/);
    // with the variant named, the install goes on
    expect((await steps(flavours, androidProjectConfig({ gradleRoot: 'android', module: ':app', variant: 'freeDebug' }))).length).toBeGreaterThan(0);
    expect(await refusal(copyFixture(), {}, androidProjectConfig({ gradleRoot: 'android', module: ':app', variant: 'release' }))).toMatch(/variant/);
  });

  it('refuses a namespace it cannot read as one literal', async () => {
    const missing = copyFixture();
    edit(missing, APP, (s) => s.replace('    namespace = "com.example.app"\n', ''));
    expect(await refusal(missing)).toMatch(/android\/app\/build\.gradle\.kts[^]*namespace/);
    const computed = copyFixture();
    edit(computed, APP, (s) => s.replace('namespace = "com.example.app"', 'namespace = "com.example.${name}"'));
    expect(await refusal(computed)).toMatch(/namespace/);
    const digit = copyFixture();
    edit(digit, APP, (s) => s.replace('namespace = "com.example.app"', 'namespace = "com.example.1app"'));
    expect(await refusal(digit)).toMatch(/namespace/);
    const twice = copyFixture();
    edit(twice, APP, (s) => `${s}android {\n    namespace = "other"\n}\n`);
    expect(await refusal(twice)).toMatch(/namespace/);
  });

  describe('versions the kit does not work with', () => {
    it('an Android Gradle plugin older than 9.2.0 or from 10, in a catalog or a build file', async () => {
      for (const agp of ['8.7.0', '9.1.9', '10.0.0']) {
        const root = copyFixture();
        edit(root, CATALOG, (s) => s.replace('agp = "9.4.1"', `agp = "${agp}"`));
        const message = await refusal(root);
        expect(message).toMatch(/android\/gradle\/libs\.versions\.toml/);
        expect(message).toMatch(/9\.2\.0/);
      }
      const direct = copyFixture();
      edit(direct, ROOT_BUILD, (s) => `buildscript {\n    dependencies { classpath("com.android.tools.build:gradle:8.5.0") }\n}\n${s}`);
      expect(await refusal(direct)).toMatch(/android\/build\.gradle\.kts[^]*8\.5\.0/);
      const plugin = copyFixture();
      edit(plugin, ROOT_BUILD, (s) => `${s}\n// the root also asks for the old one\n`);
      edit(plugin, APP, (s) => s.replace('alias(libs.plugins.android.application)', 'id("com.android.application") version "8.1.0"'));
      expect(await refusal(plugin)).toMatch(/android\/app\/build\.gradle\.kts[^]*8\.1\.0/);
    });

    it('a Roborazzi older than the kit', async () => {
      const root = copyFixture();
      edit(root, CATALOG, (s) => s.replace('[libraries]', 'roborazzi = "1.40.0"\n\n[libraries]') + 'roborazzi = { id = "io.github.takahirom.roborazzi", version.ref = "roborazzi" }\n');
      edit(root, ROOT_BUILD, (s) => s.replace('apply false\n}', 'apply false\n    alias(libs.plugins.roborazzi) apply false\n}'));
      const message = await refusal(root);
      expect(message).toMatch(/android\/gradle\/libs\.versions\.toml[^]*1\.40\.0[^]*1\.77\.0/);
      const inline = copyFixture();
      edit(inline, APP, (s) => s.replace('alias(libs.plugins.kotlin.compose)', 'alias(libs.plugins.kotlin.compose)\n    id("io.github.takahirom.roborazzi") version "1.59.0"'));
      expect(await refusal(inline)).toMatch(/android\/app\/build\.gradle\.kts[^]*1\.59\.0/);
    });

    it('a version it cannot read is no refusal: the plan says what to check', async () => {
      const root = copyFixture();
      edit(root, CATALOG, (s) => s.replace('agp = "9.4.1"', 'agp = { strictly = "9.4.1" }'));
      const list = await steps(root);
      const config = list.find((s) => s.kind === 'set-platform-config');
      expect(config?.kind === 'set-platform-config' ? config.next?.join('\n') : '').toMatch(/android\/gradle\/libs\.versions\.toml[^]*Android Gradle plugin[^]*9\.2\.0/);
    });
  });

  describe("the kit's id outside the module's own plugins block (the K01 shapes)", () => {
    const versioned = 'plugins {\n    id("io.github.takahirom.roborazzi") version "1.77.0"\n}\n';
    it('a catalog entry, a buildscript, or a string anywhere else is refused', async () => {
      const catalog = copyFixture();
      edit(catalog, CATALOG, (s) => `${s}izzy = { id = "agency.izzy.ds.android" }\n`);
      expect(await refusal(catalog)).toMatch(/android\/gradle\/libs\.versions\.toml[^]*agency\.izzy\.ds\.android/);
      const elsewhere = copyFixture();
      edit(elsewhere, APP, (s) => `${s}// agency.izzy.ds.android is applied below\nval izzy = "agency.izzy.ds.android"\n`);
      expect(await refusal(elsewhere)).toMatch(/android\/app\/build\.gradle\.kts[^]*agency\.izzy\.ds\.android/);
    });

    it("a comment is no mention of the kit's id", async () => {
      const root = copyFixture();
      edit(root, ROOT_BUILD, (s) => `// agency.izzy.ds.android goes in the app only\n${s}`);
      expect((await steps(root)).length).toBeGreaterThan(0);
    });

    it("the kit at the root with Roborazzi's version in a child project: Gradle refuses it (K01 shape 3), so does the install", async () => {
      const root = copyFixture();
      edit(root, ROOT_BUILD, (s) => s.replace('apply false\n}', 'apply false\n    id("agency.izzy.ds.android") apply false\n}'));
      write(root, 'android/feature/build.gradle.kts', `plugins {\n    id("com.android.library")\n    id("io.github.takahirom.roborazzi") version "1.77.0"\n}\n`);
      edit(root, SETTINGS, (s) => s.replace('include(":app")', 'include(":app", ":feature")'));
      const message = await refusal(root);
      expect(message).toMatch(/android\/build\.gradle\.kts[^]*agency\.izzy\.ds\.android[^]*io\.github\.takahirom\.roborazzi/);
      expect(message).toMatch(/android\/feature\/build\.gradle\.kts/);
    });

    it("the kit at the root where AGP is declared only in the modules: Gradle refuses it (the kit cannot see AGP's classes)", async () => {
      const root = copyFixture();
      edit(root, ROOT_BUILD, () => 'plugins {\n    id("agency.izzy.ds.android") apply false\n}\n');
      const message = await refusal(root);
      expect(message).toMatch(/android\/build\.gradle\.kts[^]*agency\.izzy\.ds\.android/);
      expect(message).toMatch(/Android Gradle plugin/);
    });

    it('the kit at the root next to AGP, and no versioned Roborazzi in any module: it configures, and is not applied twice', async () => {
      const root = copyFixture();
      edit(root, ROOT_BUILD, (s) => s.replace('apply false\n}', 'apply false\n    id("agency.izzy.ds.android") apply false\n}'));
      const list = await steps(root);
      expect(integrateOf(list, APP)?.after).toContain('    id("agency.izzy.ds.android")\n');
      expect(integrateOf(list, ROOT_BUILD)).toBeUndefined();
    });

    it('Roborazzi with a version in a child while the module declares none, with no kit at the root, is the install shape Gradle takes (shape 1)', async () => {
      const root = copyFixture();
      write(root, 'android/feature/build.gradle.kts', `plugins {\n    id("com.android.library")\n}\n${versioned}`);
      edit(root, SETTINGS, (s) => s.replace('include(":app")', 'include(":app", ":feature")'));
      expect((await steps(root)).length).toBeGreaterThan(0);
    });
  });

  describe('the settings file', () => {
    it('two pluginManagement blocks, or one that is nested', async () => {
      const two = copyFixture();
      edit(two, SETTINGS, (s) => `${s}pluginManagement {\n}\n`);
      expect(await refusal(two)).toMatch(/android\/settings\.gradle\.kts[^]*pluginManagement[^]*includeBuild\("\.\.\/\.izzy-ds\/android"\)/);
      const nested = copyFixture();
      edit(nested, SETTINGS, (s) => `if (true) {\n${s}}\n`);
      expect(await refusal(nested)).toMatch(/android\/settings\.gradle\.kts/);
    });

    it("another string that names the kit's folder is refused, a commented one is not presence", async () => {
      const other = copyFixture();
      edit(other, SETTINGS, (s) => s.replace('pluginManagement {\n', 'pluginManagement {\n    includeBuild(file("../.izzy-ds/android"))\n'));
      expect(await refusal(other)).toMatch(/android\/settings\.gradle\.kts[^]*includeBuild/);
      const commented = copyFixture();
      edit(commented, SETTINGS, (s) => s.replace('pluginManagement {\n', 'pluginManagement {\n    // includeBuild("../.izzy-ds/android")\n    val s = "includeBuild(\\"../.izzy-ds/android\\")"\n'));
      expect(integrateOf(await steps(commented), SETTINGS)?.after.match(/^\s*includeBuild\("\.\.\/\.izzy-ds\/android"\)$/m)).not.toBeNull();
    });

    it('a script it cannot read for certain', async () => {
      const root = copyFixture();
      edit(root, SETTINGS, (s) => `${s}val broken = "never closed\n`);
      expect(await refusal(root)).toMatch(/android\/settings\.gradle\.kts[^]*line \d+/);
      // a Groovy-only project (review M21): the slash's own message, not the two-settings-files refusal
      const groovy = copyFixture(GROOVY_FIXTURE);
      edit(groovy, 'android/settings.gradle', (t) => t.replace("include ':app'", "def half = 4 / 2\ninclude ':app'"));
      expect(await refusal(groovy)).toMatch(/android\/settings\.gradle, line \d+: a "\/" outside a comment or string[^]*slashy string/);
    });
  });

  describe("the module's build file", () => {
    it('no top-level plugins block, or two: the install is refused whole', async () => {
      const none = copyFixture();
      edit(none, APP, (s) => s.replace(/plugins \{[^}]*\}\n/, 'apply(plugin = "com.android.application")\n'));
      expect(await refusal(none, {}, androidProjectConfig({ gradleRoot: 'android', module: ':app' }))).toMatch(/android\/app\/build\.gradle\.kts[^]*plugins/);
      const two = copyFixture();
      edit(two, APP, (s) => `${s}plugins {\n}\n`);
      expect(await refusal(two)).toMatch(/android\/app\/build\.gradle\.kts[^]*plugins/);
      const inside = copyFixture();
      edit(inside, APP, (s) => s.replace(/plugins \{[^}]*\}\n/, 'subprojects {\n    plugins {\n        id("com.android.application")\n    }\n}\n'));
      expect(await refusal(inside, {}, androidProjectConfig({ gradleRoot: 'android', module: ':app' }))).toMatch(/plugins/);
    });

    it('the kit applied with a version or `apply false`, an izzyDs block that is not one top-level block', async () => {
      const version = copyFixture();
      edit(version, APP, (s) => s.replace('alias(libs.plugins.kotlin.compose)', 'alias(libs.plugins.kotlin.compose)\n    id("agency.izzy.ds.android") version "1.0"'));
      expect(await refusal(version)).toMatch(/android\/app\/build\.gradle\.kts[^]*agency\.izzy\.ds\.android/);
      const noApply = copyFixture();
      edit(noApply, APP, (s) => s.replace('alias(libs.plugins.kotlin.compose)', 'alias(libs.plugins.kotlin.compose)\n    id("agency.izzy.ds.android") apply false'));
      expect(await refusal(noApply)).toMatch(/apply false/);
      const izzy = copyFixture();
      edit(izzy, APP, (s) => `${s}izzyDs {\n}\nizzyDs {\n}\n`);
      expect(await refusal(izzy)).toMatch(/izzyDs/);
      const call = copyFixture();
      edit(call, APP, (s) => `${s}project.izzyDs.previewPackages.set(listOf("a"))\n`);
      expect(await refusal(call)).toMatch(/izzyDs/);
    });

    it('two Compose BOMs in the implementation dependencies', async () => {
      const root = copyFixture();
      edit(root, APP, (s) => s.replace('    implementation(libs.androidx.compose.ui)\n', '    implementation(platform("androidx.compose:compose-bom:2025.01.00"))\n    implementation(libs.androidx.compose.ui)\n'));
      expect(await refusal(root)).toMatch(/android\/app\/build\.gradle\.kts[^]*Compose BOM/);
    });

    it('a module with no Compose BOM is installed, and the plan says to add the line', async () => {
      const root = copyFixture();
      edit(root, APP, (s) => s.replace('    implementation(platform(libs.androidx.compose.bom))\n', ''));
      const list = await steps(root);
      expect(integrateOf(list, APP)?.after).not.toContain('androidTestImplementation(platform');
      const config = list.find((s) => s.kind === 'set-platform-config');
      expect(config?.kind === 'set-platform-config' ? config.next?.join('\n') : '').toMatch(/android\/app\/build\.gradle\.kts[^]*androidTestImplementation\(platform\(/);
    });
  });

  describe('shapes it cannot edit safely: the whole install is refused, naming the lines to add by hand', () => {
    // (one-line pluginManagement, plugins and dependencies blocks are edited since review M04: install-edits.test.ts)

    it('a debug manifest with no application end tag, or two', async () => {
      const none = copyFixture();
      write(none, 'android/app/src/debug/AndroidManifest.xml', '<manifest xmlns:android="http://schemas.android.com/apk/res/android">\n    <application android:name=".Dbg" />\n</manifest>\n');
      expect(await refusal(none)).toMatch(/android\/app\/src\/debug\/AndroidManifest\.xml[^]*application/);
      const two = copyFixture();
      write(two, 'android/app/src/debug/AndroidManifest.xml', '<manifest xmlns:android="http://schemas.android.com/apk/res/android">\n<application>\n</application>\n<application>\n</application>\n</manifest>\n');
      expect(await refusal(two)).toMatch(/android\/app\/src\/debug\/AndroidManifest\.xml/);
      const commented = copyFixture();
      write(commented, 'android/app/src/debug/AndroidManifest.xml', '<manifest xmlns:android="http://schemas.android.com/apk/res/android">\n<!-- </application> -->\n<application>\n</application>\n</manifest>\n');
      expect(integrateOf(await steps(commented), 'android/app/src/debug/AndroidManifest.xml')?.after).toContain('IzzyDsGalleryActivity');
    });

    it('a module folder with both build files, a module option that is no module path, a build file it cannot read', async () => {
      const both = copyFixture();
      write(both, 'android/app/build.gradle', "plugins { id 'com.android.application' }\n");
      expect(await refusal(both)).toMatch(/android\/app[^]*both[^]*platforms\.android\.options\.module/);
      expect(await refusal(copyFixture(), {}, androidProjectConfig({ gradleRoot: 'android', module: 'app' }))).toMatch(/module path/);
      const broken = copyFixture();
      edit(broken, APP, (s) => `${s}val half = "never closed\n`);
      expect(await refusal(broken)).toMatch(/android\/app\/build\.gradle\.kts[^]*line \d+/);
    });

    it('a plugin applied through a catalog alias of another catalog, when the module is not named in the options', async () => {
      const root = copyFixture();
      edit(root, SETTINGS, (t) => t.replace('include(":app")', 'include(":app", ":other")'));
      write(root, 'android/other/build.gradle.kts', 'plugins {\n    alias(tools.plugins.android)\n}\n');
      expect(await refusal(root, {}, androidProjectConfig({ gradleRoot: 'android' }))).toMatch(/android\/other\/build\.gradle\.kts, line 2[^]*tools\.plugins\.android[^]*platforms\.android\.options\.module/);
    });

    // review 2: a helper of the module's own that only has the name `alias`
    it('an alias(…) outside a plugins block asks for no plugin: the app is found, and nothing is left unresolved', async () => {
      const root = copyFixture();
      edit(root, APP, (s) => `${s.replace('alias(libs.plugins.android.application)', 'id("com.android.application")')}\nfun alias(name: String) = name\nval label = alias("release")\n`);
      expect((await steps(root, androidProjectConfig({ gradleRoot: 'android', variant: 'debug' }))).length).toBeGreaterThan(0);
    });

    it("the scanner takes an alias(…) for a plugin request in a module's plugins block and in pluginManagement's, and nowhere else", () => {
      const script = 'pluginManagement {\n    plugins {\n        alias(a.plugins.one)\n    }\n}\nplugins {\n    alias(a.plugins.two)\n}\nfun alias(name: String) = name\nval label = alias("release")\ndependencies {\n    alias(a.plugins.three)\n}\n';
      expect(scanTokens('settings.gradle.kts', lexGradle(script, 'kotlin'), null).unresolved.map((u) => u.expr)).toEqual(['a.plugins.one', 'a.plugins.two']);
    });

    it('a file that is too large for izzy-ds to read is refused whole', async () => {
      const root = copyFixture();
      edit(root, APP, (s) => `${s}// ${'x'.repeat(4 * 1024 * 1024)}\n`);
      expect(await refusal(root)).toMatch(/android\/app\/build\.gradle\.kts[^]*larger than/);
    });
  });

  describe('links: a Gradle root, a module folder, a build file or a folder the install writes into, reached through a link', () => {
    const swap = (root: string, rel: string) => {
      renameSync(path.join(root, rel), path.join(root, `${rel}.real`));
      symlinkSync(path.join(root, `${rel}.real`), path.join(root, rel));
    };
    it.each([
      ['the module folder', 'android/app', /android\/app[^]*link/],
      ['the module build file', APP, /android\/app\/build\.gradle\.kts[^]*link/],
      ['the settings file', SETTINGS, /android\/settings\.gradle\.kts[^]*link/],
      ['the Gradle root', 'android', /android[^]*link/],
    ])('%s', async (_name, rel, message) => {
      const root = copyFixture();
      swap(root, rel);
      expect(await refusal(root)).toMatch(message);
    });

    it('.izzy-ds, .github and .gitignore', async () => {
      const ds = copyFixture();
      symlinkSync(path.join(ds, 'android'), path.join(ds, '.izzy-ds'));
      expect(await refusal(ds)).toMatch(/\.izzy-ds[^]*link/);
      const github = copyFixture();
      symlinkSync(path.join(github, 'android'), path.join(github, '.github'));
      expect(await refusal(github)).toMatch(/\.github[^]*link/);
      const ignore = copyFixture();
      write(ignore, 'real-ignore', 'x\n');
      symlinkSync(path.join(ignore, 'real-ignore'), path.join(ignore, '.gitignore'));
      expect(await refusal(ignore)).toMatch(/\.gitignore[^]*link/);
    });
  });
});

describe('androidInstallSteps: the plan on the fixture app', () => {
  it('the steps in order, with the kinds the plan lists', async () => {
    const root = copyFixture();
    const list = await steps(root);
    const kinds = list.map((s) => s.kind).filter((k, i, all) => k !== all[i - 1]);
    expect(kinds).toEqual(['create', 'integrate', 'create', 'set-platform-config', 'run', 'managed-block']);
    expect(list.filter((s) => s.kind === 'set-platform-config')).toHaveLength(1);
    expect(list.some((s) => s.kind === 'integrate' && s.path.endsWith('.izzy-ds/config.json'))).toBe(false);
    expect(integrates(list).map((s) => s.path)).toEqual([SETTINGS, APP]);
  });

  it("every kit file is created at .izzy-ds/android/<path> from the kit's own bytes, the catalog is rendered", async () => {
    const root = copyFixture();
    const list = await steps(root);
    const files = await kitFiles(KIT_DIR);
    for (const f of files) {
      const step = list.find((s) => s.kind === 'create' && s.path === `.izzy-ds/android/${f}`);
      expect(step, f).toMatchObject({ kind: 'create', owner: 'kit', source: `native-dist/android/kit/${f}` });
      expect(step?.kind === 'create' ? step.contents : '').toBe(readFileSync(path.join(KIT_DIR, f), 'utf8'));
    }
    const catalog = list.find((s) => s.kind === 'create' && s.path === '.izzy-ds/android/gradle/libs.versions.toml');
    expect(catalog).toMatchObject({ kind: 'create', owner: 'kit' });
    expect(catalog && 'source' in catalog ? catalog.source : undefined).toBeUndefined();
    expect(catalog?.kind === 'create' ? catalog.contents : '').toBe(renderKitCatalog(await loadCompat()));
    expect(catalog?.kind === 'create' ? catalog.contents : '').toContain('roborazzi = "1.77.0"');
  });

  it("the settings edit puts includeBuild first in the project's own pluginManagement block and changes nothing else", async () => {
    const root = copyFixture();
    const step = integrateOf(await steps(root), SETTINGS)!;
    expect(step.before).toBe(read(root, SETTINGS));
    expect(step.after).toBe(step.before.replace('pluginManagement {\n', 'pluginManagement {\n    includeBuild("../.izzy-ds/android")\n'));
  });

  it('a settings file without pluginManagement gets a block of its own before the first statement', async () => {
    const root = copyFixture();
    edit(root, SETTINGS, (s) => s.replace(/pluginManagement \{[^]*?\n\}\n/, ''));
    const step = integrateOf(await steps(root), SETTINGS)!;
    expect(step.after.startsWith('// test input')).toBe(true);
    expect(step.after).toMatch(/\npluginManagement \{\n {4}includeBuild\("\.\.\/\.izzy-ds\/android"\)\n\}\n/);
    expect(step.after.replace(/pluginManagement \{\n {4}includeBuild\("\.\.\/\.izzy-ds\/android"\)\n\}\n/, '')).toBe(step.before);
  });

  it("the module edit: the plugin in its plugins block, izzyDs at the end, the app's own BOM for the instrumented tests", async () => {
    const root = copyFixture();
    const step = integrateOf(await steps(root), APP)!;
    expect(step.before).toBe(read(root, APP));
    expect(step.after).toContain('    alias(libs.plugins.kotlin.compose)\n    id("agency.izzy.ds.android")\n}');
    expect(step.after).toContain('    debugImplementation(libs.androidx.compose.ui.tooling.preview)\n    androidTestImplementation(platform(libs.androidx.compose.bom))\n}');
    expect(step.after.endsWith(
      '\nizzyDs {\n' +
        '    tokensDir.set(layout.projectDirectory.dir("../../tokens-dist/android/kotlin"))\n' +
        '    renderMatrix.set(layout.projectDirectory.file("../../tokens-dist/android/izzy-ds-render-matrix.json"))\n' +
        '    previewPackages.set(listOf("com.example.app"))\n' +
        '    packageDir.set(layout.projectDirectory.dir("../.."))\n' +
        '}\n',
    )).toBe(true);
  });

  it('a consumer points at the synced home, and packageDir web at <rel>/web', async () => {
    const root = copyFixture();
    const home = { url: 'https://example.com/home.git', ref: 'main', commit: 'a'.repeat(40), digest: `sha256:${'b'.repeat(64)}` }; // test input
    const consumer = androidProjectConfig(undefined, { role: 'consumer', home, outputs: [], packageDir: 'web' });
    const step = integrateOf(await steps(root, consumer), APP)!;
    expect(step.after).toContain('dir("../../.izzy-ds/home/tokens-dist/android/kotlin")');
    expect(step.after).toContain('file("../../.izzy-ds/home/tokens-dist/android/izzy-ds-render-matrix.json")');
    expect(step.after).toContain('packageDir.set(layout.projectDirectory.dir("../../web"))');
  });

  it('the debug manifest and the gallery object are created, or the manifest integrated when it exists', async () => {
    const root = copyFixture();
    const list = await steps(root);
    const manifest = list.find((s) => s.kind === 'create' && s.path === 'android/app/src/debug/AndroidManifest.xml');
    expect(manifest?.kind === 'create' ? manifest.contents : '').toContain('android:name="agency.izzy.ds.kit.IzzyDsGalleryActivity"');
    expect(manifest?.kind === 'create' ? manifest.contents : '').toContain('android:name="izzyds.gallery"');
    expect(manifest?.kind === 'create' ? manifest.contents : '').toContain('android:value="com.example.app.izzyds.AppGallery"');
    expect(manifest).toMatchObject({ owner: 'project' });
    const gallery = list.find((s) => s.kind === 'create' && s.path === 'android/app/src/debug/kotlin/com/example/app/izzyds/AppGallery.kt');
    expect(gallery).toMatchObject({ owner: 'project' });
    expect(gallery?.kind === 'create' ? gallery.contents : '').toContain('object AppGallery : DsGallery');
    expect(gallery?.kind === 'create' ? gallery.contents : '').toContain('package com.example.app.izzyds');

    write(root, 'android/app/src/debug/AndroidManifest.xml', '<manifest xmlns:android="http://schemas.android.com/apk/res/android">\n    <application android:name=".Dbg">\n    </application>\n</manifest>\n');
    const second = await steps(root);
    const edited = integrateOf(second, 'android/app/src/debug/AndroidManifest.xml')!;
    expect(edited.after).toContain('IzzyDsGalleryActivity');
    expect(edited.after.indexOf('IzzyDsGalleryActivity')).toBeLessThan(edited.after.indexOf('</application>'));
  });

  it('the config patch, the run step and the ignore block', async () => {
    const root = copyFixture();
    const list = await steps(root);
    const config = list.find((s) => s.kind === 'set-platform-config')!;
    if (config.kind !== 'set-platform-config') throw new Error('unreachable');
    expect(config.platform).toBe('android');
    expect(config.patch.options).toEqual({ gradleRoot: 'android', module: ':app', variant: 'debug' });
    expect(config.patch.source).toEqual(['android/app/src/{main,debug}/**/*.kt', 'android/**/src/main/res/layout*/**/*.xml', 'android/**/src/main/**/*.kt']);
    expect(config.patch.generated).toEqual(['tokens-dist/android/**']);
    expect(config.patch.components).toEqual(['android/app/src/main/**/ui/components/*.kt']);
    expect(config.patch.galleries?.at(-1)).toBe('android/app/src/test/screenshots/**');
    expect(config.patch.galleries?.[0]).toBe('android/app/src/debug/kotlin/**/<component>Previews.kt');
    expect(config.patch.translations).toEqual(['android/app/src/main/res/values*/strings*.xml', 'android/**/src/main/res/values*/strings.xml']);
    expect(list.find((s) => s.kind === 'run')).toMatchObject({ command: ['izzy-ds', 'tools', 'fetch', 'android'] });
    const last = list.at(-1)!;
    expect(last).toEqual({ kind: 'managed-block', path: '.gitignore', marker: 'izzy-ds-android', block: '.izzy-ds/android/build/\n.izzy-ds/android/.gradle/\n.izzy-ds/android/.kotlin/' });
  });

  // R17 ruling: with no lists in the config, every module of the build under the Gradle root is checked (a feature
  // module's screens), a second app outside it is not. Review F5: a source or translations list the project wrote stays
  // exactly as it is, on init, adopt and update; only an empty one is filled.
  describe('source and translations reach every module of the build, and only it', () => {
    const patchOf = async (root: string, config = androidProjectConfig()) => {
      const s = (await steps(root, config)).find((x) => x.kind === 'set-platform-config')!;
      if (s.kind !== 'set-platform-config') throw new Error('unreachable');
      return s.patch;
    };
    const layout = (root: string) => {
      // test inputs: a feature module inside the Gradle root, a second app outside it, build logic inside it
      for (const dir of ['android/feature/home', 'web-shell/android/app']) {
        write(root, `${dir}/src/main/kotlin/Screen.kt`, 'class Screen\n');
        write(root, `${dir}/src/main/res/values/strings.xml`, '<resources/>\n');
        write(root, `${dir}/src/main/res/layout/screen.xml`, '<LinearLayout/>\n');
      }
      write(root, 'android/app/src/main/res/layout/main.xml', '<LinearLayout/>\n');
      write(root, 'android/build-logic/convention/src/main/kotlin/Convention.kt', 'class Convention\n');
    };

    it('a config with no lists gets the app module and every module under the Gradle root', async () => {
      const root = copyFixture();
      layout(root);
      const patch = await patchOf(root);
      // the module-wide layout glob covers the app's own, so the app's is not listed beside it
      expect(patch.source).toEqual(['android/app/src/{main,debug}/**/*.kt', 'android/**/src/main/res/layout*/**/*.xml', 'android/**/src/main/**/*.kt']);
      expect(patch.translations).toEqual(['android/app/src/main/res/values*/strings*.xml', 'android/**/src/main/res/values*/strings.xml']);
      const { files: source } = await walkRepo(root, patch.source!);
      expect(source).toContain('android/feature/home/src/main/kotlin/Screen.kt');
      expect(source).toContain('android/build-logic/convention/src/main/kotlin/Convention.kt');
      expect(source).toContain('android/feature/home/src/main/res/layout/screen.xml');
      expect(source).toContain('android/app/src/main/res/layout/main.xml');
      expect(source.filter((f) => f.startsWith('web-shell/'))).toEqual([]);
      const { files: translations } = await walkRepo(root, patch.translations!);
      expect(translations).toContain('android/feature/home/src/main/res/values/strings.xml');
      expect(translations.filter((f) => f.startsWith('web-shell/'))).toEqual([]);
    });

    it.each(['init', 'adopt'] as const)('a source and a translations list the project wrote stay exactly as they are (%s)', async (mode) => {
      const root = copyFixture();
      layout(root);
      const config = androidProjectConfig(undefined);
      // test inputs: lists that name one feature only
      config.platforms.android!.source = ['android/feature/home/src/main/**/*.kt'];
      config.platforms.android!.translations = ['android/feature/home/src/main/res/values/strings.xml'];
      const s = (await androidInstallSteps(context(root, { mode }, config), KIT_DIR)).find((x) => x.kind === 'set-platform-config')!;
      if (s.kind !== 'set-platform-config') throw new Error('unreachable');
      expect(s.patch.source).toEqual(['android/feature/home/src/main/**/*.kt']);
      expect(s.patch.translations).toEqual(['android/feature/home/src/main/res/values/strings.xml']);
      // the kit's own entries are still added to the lists it needs
      expect(s.patch.generated).toEqual(['tokens-dist/android/**']);
    });

    it('lists it filled itself come back unchanged on the next install (an update at the same version plans nothing)', async () => {
      const root = copyFixture();
      layout(root);
      const first = await patchOf(root);
      const config = androidProjectConfig(undefined);
      config.platforms.android!.source = first.source!;
      config.platforms.android!.translations = first.translations!;
      const again = await patchOf(root, config);
      expect(again.source).toEqual(first.source);
      expect(again.translations).toEqual(first.translations);
    });
  });

  it('the workflow is created as a kit file', async () => {
    const list = await steps(copyFixture());
    expect(list.find((s) => s.kind === 'create' && s.path === '.github/workflows/izzy-ds-android.yml')).toMatchObject({ owner: 'kit' });
  });

  it('every path of every step is a repo-relative POSIX path', async () => {
    const { isRepoPath } = await import('../../../src/core/safe-fs.js');
    for (const s of await steps(copyFixture())) if ('path' in s) expect(isRepoPath(s.path), s.path).toBe(true);
  });

  it('reads a file an earlier step of the plan will write before the one on disk', async () => {
    const root = copyFixture();
    const planned = read(root, APP).replace('com.example.app"', 'com.example.planned"').replace('applicationId = "com.example.app"', 'applicationId = "com.example.planned"');
    const list = await androidInstallSteps(context(root, { plannedFiles: new Map([[APP, planned]]) }), KIT_DIR);
    expect(integrateOf(list, APP)?.before).toBe(planned);
    expect(integrateOf(list, APP)?.after).toContain('listOf("com.example.planned")');
  });
});

describe('androidInstallSteps: line endings, byte-order marks, other shapes', () => {
  it('keeps CRLF and a byte-order mark of both edited files', async () => {
    const root = copyFixture();
    for (const f of [SETTINGS, APP]) write(root, f, `﻿${read(root, f).replaceAll('\n', '\r\n')}`);
    const list = await steps(root);
    for (const f of [SETTINGS, APP]) {
      const s = integrateOf(list, f)!;
      expect(s.after.startsWith('﻿')).toBe(true);
      expect(s.after.replaceAll('\r\n', '')).not.toContain('\n');
      expect(s.after.replace(/\r\n/g, '\n').length).toBeGreaterThan(s.before.replace(/\r\n/g, '\n').length);
    }
  });

  it('a Groovy project: includeBuild and id in single quotes, a Groovy izzyDs block', async () => {
    const root = tempDir(); // a project of its own: Groovy files only (the Groovy forms are test inputs; real Gradle accepted each, see the evidence)
    write(root, 'android/settings.gradle', "pluginManagement {\n    repositories {\n        google()\n        mavenCentral()\n    }\n}\nrootProject.name = 'g'\ninclude ':app'\n");
    write(root, 'android/app/build.gradle', "plugins {\n    id 'com.android.application'\n    id 'org.jetbrains.kotlin.plugin.compose'\n}\n\nandroid {\n    namespace 'com.example.g'\n    compileSdk 37\n}\n\ndependencies {\n    implementation platform('androidx.compose:compose-bom:2026.09.00')\n}\n");
    const list = await steps(root);
    const settings = integrateOf(list, 'android/settings.gradle')!;
    expect(settings.after).toContain("pluginManagement {\n    includeBuild '../.izzy-ds/android'\n    repositories {");
    const app = integrateOf(list, 'android/app/build.gradle')!;
    expect(app.after).toContain("    id 'org.jetbrains.kotlin.plugin.compose'\n    id 'agency.izzy.ds.android'\n}");
    expect(app.after).toContain("    implementation platform('androidx.compose:compose-bom:2026.09.00')\n    androidTestImplementation platform('androidx.compose:compose-bom:2026.09.00')\n}");
    expect(app.after).toContain("izzyDs {\n    tokensDir.set(layout.projectDirectory.dir('../../tokens-dist/android/kotlin'))");
    expect(app.after).toContain("previewPackages.set(['com.example.g'])");
  });
});

describe('androidInstallSteps: the Groovy fixture app (a real `gradle help` accepted it as it is)', () => {
  it('gets the Groovy forms in both files, and a second run changes nothing', async () => {
    const root = copyFixture(GROOVY_FIXTURE);
    const list = await steps(root);
    expect(integrateOf(list, 'android/settings.gradle')?.after).toContain("pluginManagement {\n    includeBuild '../.izzy-ds/android'\n    repositories {");
    const app = integrateOf(list, 'android/app/build.gradle')!;
    expect(app.after).toContain("    id 'org.jetbrains.kotlin.plugin.compose'\n    id 'agency.izzy.ds.android'\n}");
    expect(app.after).toContain("    implementation 'androidx.activity:activity-compose:1.13.0'\n    androidTestImplementation platform('androidx.compose:compose-bom:2026.09.00')\n}");
    expect(app.after).toContain("previewPackages.set(['com.example.groovy'])");
    applyFileSteps(root, list);
    expect(integrates(await steps(root))).toEqual([]);
  });
});

describe('androidInstallSteps: running the steps twice changes nothing', () => {
  it('on an installed project no integrate is planned and every create is identical to the file on disk', async () => {
    const root = copyFixture();
    const first = await steps(root);
    applyFileSteps(root, first);
    const second = await steps(root);
    expect(integrates(second)).toEqual([]);
    for (const s of second) if (s.kind === 'create') expect(read(root, s.path), s.path).toBe(s.contents);
    // the steps a second run always emits: the creates above, the config patch and the run step
    expect(second.map((s) => s.kind).filter((k, i, all) => k !== all[i - 1])).toEqual(['create', 'set-platform-config', 'run']);
    // and applying them again leaves every byte
    const before = read(root, APP);
    applyFileSteps(root, second);
    expect(read(root, APP)).toBe(before);
  });

  it('the ignore block is planned until the file holds it whole, as the iOS install plans its own', async () => {
    const root = copyFixture();
    applyFileSteps(root, await steps(root));
    const whole = read(root, '.gitignore');
    const planned = async () => (await steps(root)).filter((s) => s.kind === 'managed-block').length;
    expect(await planned()).toBe(0);
    write(root, '.gitignore', whole.replaceAll('\n', '\r\n')); // a checkout with Windows line ends
    expect(await planned()).toBe(0);
    write(root, '.gitignore', whole.replace('.izzy-ds/android/.kotlin/\n', '')); // a block of an older kit
    expect(await planned()).toBe(1);
    write(root, '.gitignore', 'node_modules/\n');
    expect(await planned()).toBe(1);
    // a broken block: the plan still says so, as a conflict, so the step stays
    write(root, '.gitignore', whole.replace(/^# izzy-ds.*end.*$/m, ''));
    expect(read(root, '.gitignore')).not.toBe(whole);
    expect(await planned()).toBe(1);
  });

  it('the first plan leaves nothing half done: the installed module applies the plugin the kit provides', async () => {
    const root = copyFixture();
    applyFileSteps(root, await steps(root));
    expect(read(root, APP)).toContain('id("agency.izzy.ds.android")');
    expect(read(root, SETTINGS)).toContain('includeBuild("../.izzy-ds/android")');
  });
});

describe('a version catalog or Gradle file the install cannot read (issue #209)', () => {
  const folder = (r: string, file: string) => { rmSync(path.join(r, file)); mkdirSync(path.join(r, file)); };
  const locked = (r: string, file: string) => chmodSync(path.join(r, file), 0o000);
  const catalogs = (r: string, text: string) => edit(r, SETTINGS, (t) => `${t}\ndependencyResolutionManagement {\n    ${text}\n}\n`);
  // the settings build `libs` from another file, and nothing is at the default catalog's place
  const imported = (): string => {
    const root = copyFixture();
    renameSync(path.join(root, CATALOG), path.join(root, 'android/gradle/other.versions.toml'));
    catalogs(root, 'versionCatalogs {\n        create("libs") {\n            from(files("gradle/other.versions.toml"))\n        }\n    }');
    return root;
  };

  it.skipIf(process.getuid?.() === 0).each([
    ['the default catalog, a folder in its place', CATALOG, folder, 'is a directory'],
    ['the default catalog, no permission to read it', CATALOG, locked, 'EACCES'],
    ['the root build file, no permission to read it', ROOT_BUILD, locked, 'EACCES'],
    ['the settings file, no permission to read it', SETTINGS, locked, 'EACCES'],
    ["the module's build file, no permission to read it", APP, locked, 'EACCES'],
    ['a build file no script names, no permission to read it', 'android/archive/old.gradle.kts', locked, 'EACCES'],
  ])('%s: a refusal that names the file, why, and what to do', async (_n, file, change, why) => {
    const root = copyFixture();
    if (file === ROOT_BUILD || file.includes('archive')) write(root, file, '');
    change(root, file);
    const said = await refusal(root);
    expect(said.startsWith(`${file} could not be read (`)).toBe(true);
    expect(said).toContain(why);
    expect(said).toContain('izzy-ds reads every Gradle file and version catalog of this build to decide its edits');
    expect(said).toContain(`Make ${file} a file you can read, or move it out of the build's folder, and run the install again.`);
    expect(said).not.toContain(root);
  });

  // Gradle 9.7.1 reads the default catalog wherever it exists, so it is read here whatever the settings add (review 1)
  it('a catalog of another file goes on where nothing is at the default place, and is refused where a folder is', async () => {
    const root = imported();
    expect(integrateOf(await steps(root), APP)).toBeDefined();
    mkdirSync(path.join(root, CATALOG));
    expect((await refusal(root)).startsWith(`${CATALOG} could not be read (`)).toBe(true);
  });

  it('a renamed accessor is still the default catalog: a link in its place is refused, and its aliases stay unresolved (review 1)', async () => {
    const root = copyFixture();
    catalogs(root, 'defaultLibrariesExtensionName.set("deps")');
    edit(root, APP, (t) => t.replaceAll('libs.', 'deps.'));
    const next = (await steps(root)).flatMap((s) => (s.kind === 'set-platform-config' ? (s.next ?? []) : []));
    expect(next.join('\n')).toContain('could not resolve the plugin alias deps.plugins.android.application');
    // review 2: the refusal to choose a module names that limit, not a catalog left unread
    const chosen = await refusal(root, {}, androidProjectConfig({ gradleRoot: 'android', variant: 'debug' }));
    expect(chosen).toContain('(defaultLibrariesExtensionName): izzy-ds reads gradle/libs.versions.toml, but does not resolve aliases written with another accessor than libs)');
    renameSync(path.join(root, CATALOG), path.join(root, 'shared.toml'));
    symlinkSync('../../shared.toml', path.join(root, CATALOG));
    expect(await refusal(root)).toContain(`${CATALOG} is a link`);
  });

  it.skipIf(process.getuid?.() === 0)('while other builds are looked at for a suggestion, one that cannot be read is no candidate, and the search goes on (review 1)', async () => {
    const root = copyFixture();
    renameSync(path.join(root, 'android/app'), path.join(root, 'moved'));
    write(root, APP, 'plugins { }\n');
    for (const build of ['closed', 'mobile']) {
      write(root, `android/${build}/settings.gradle.kts`, 'include(":app")\n');
      write(root, `android/${build}/app/build.gradle.kts`, 'plugins {\n    id("com.android.application")\n}\n');
    }
    locked(root, 'android/closed/settings.gradle.kts');
    const err = await androidInstallSteps(context(root, {}, androidProjectConfig({ gradleRoot: 'android', variant: 'debug' })), KIT_DIR).then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(AndroidInstallError);
    expect((err as AndroidInstallError).option).toEqual({ key: 'gradleRoot', example: 'android/mobile' });
  });
});
