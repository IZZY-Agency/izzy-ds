// What an app needs for the kit's right-to-left renders (issue #170) and the generated Material theme (issue #161), read
// without a build. Every project is the Compose example, or a copy of a fixture app edited by the test: test input.
import { chmodSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { XMLValidator } from 'fast-xml-parser';
import { describe, expect, it, vi } from 'vitest';
import { androidSetupNotes, material3Note } from '../../../src/adapters/android/app-needs.js';
import { lexGradle } from '../../../src/adapters/android/gradle-script.js';
import { ProjectFiles } from '../../../src/adapters/android/install-io.js';
import { androidInstallSteps } from '../../../src/adapters/android/install.js';
import { buildRenderMatrix } from '../../../src/adapters/android/tokens/matrix.js';
import { loadConfig } from '../../../src/core/config.js';
import { packageRoot } from '../../../src/core/package-root.js';
import { androidProjectConfig, context, copyFixture, edit, GROOVY_FIXTURE, KIT_DIR, link, read, write } from './install-helpers.js';

const MANIFEST = 'android/app/src/main/AndroidManifest.xml';
const DEBUG_MANIFEST = 'android/app/src/debug/AndroidManifest.xml';
const BUILD = 'android/app/build.gradle.kts';
const M3 = '    implementation(libs.androidx.compose.material3)\n';
// the kit's plugin and the instrumented tests' BOM, as the install adds them: the module then compiles the generated Kotlin
const wired = (text: string) =>
  text.replace('plugins {\n', 'plugins {\n    id("agency.izzy.ds.android")\n').replace(/( +)implementation(\(platform\(.*\n)/, '$&$1androidTestImplementation$2');
const OPTIONS = { gradleRoot: 'android', module: ':app', variant: 'debug' };

const notes = (root: string, options: Record<string, unknown> = OPTIONS) => androidSetupNotes(root, androidProjectConfig(options));
const about = async (root: string, what: RegExp, options?: Record<string, unknown>) => (await notes(root, options)).filter((n) => what.test(n.message));
const rtl = (root: string, options?: Record<string, unknown>) => about(root, /supportsRtl/, options);
const m3 = (root: string, options?: Record<string, unknown>) => about(root, /material3/, options);
const withRtl = (root: string, value = 'true', file = MANIFEST) => edit(root, file, (t) => t.replace('<application', `<application\n        android:supportsRtl="${value}"`));
const debugManifest = (attrs: string) => `<manifest xmlns:android="http://schemas.android.com/apk/res/android" xmlns:tools="http://schemas.android.com/tools">\n    <application ${attrs} />\n</manifest>\n`;

describe('the Compose example', () => {
  it('has both, so there is nothing to say', async () => {
    const root = path.join(packageRoot(), 'examples/izzy');
    const config = await loadConfig(root);
    expect(config.platforms.android).toBeDefined();
    expect(await androidSetupNotes(root, config)).toEqual([]);
  });
});

describe('android:supportsRtl (issue #170)', () => {
  const FREE = 'android/app/src/free/AndroidManifest.xml';
  const STAGING = 'android/app/src/staging/AndroidManifest.xml';
  const REPLACE = 'tools:replace="android:supportsRtl"';
  const COMBINED = { ...OPTIONS, variant: 'freeStagingDebug' };

  it('an app without it: could not tell, for a library may supply it; it names what was read and the line to add', async () => {
    expect(await rtl(copyFixture())).toEqual([
      {
        status: 'info',
        message:
          'could not tell whether :app mirrors its layout right to left, which the right-to-left configurations of the rendered checks need: ' +
          `no manifest izzy-ds read for debug (${MANIFEST}) sets android:supportsRtl, and a library's manifest, which only a build merges in, may. ` +
          `If the app's merged manifest does not set it to true, write \`android:supportsRtl="true"\` on the <application> of ${MANIFEST}.`,
      },
    ]);
  });

  it('every render matrix has a right-to-left direction, whatever the locales are, so the note depends on no setting', () => {
    const set = { brands: ['a'], appearances: ['light'], defaultPermutation: { brand: 'a', appearance: 'light' }, permutations: [] };
    const matrix = buildRenderMatrix(set, androidProjectConfig(), { prAppearances: ['light'], appearanceMode: { light: 'light' } } as never);
    expect(matrix.configs.some((c) => c.config.direction === 'rtl' && c.tiers.includes('pr'))).toBe(true);
  });

  it.each([
    ['the main manifest', (r: string) => withRtl(r)],
    ['the debug manifest', (r: string) => write(r, DEBUG_MANIFEST, debugManifest('android:supportsRtl="true"'))],
    ['the main manifest, under another prefix', (r: string) => edit(r, MANIFEST, (t) => t.replaceAll('android:', 'a:').replace('xmlns:android', 'xmlns:a').replace('<application', '<application a:supportsRtl="true"'))],
    ['the main manifest, which replaces what a library says', (r: string) => { withRtl(r); edit(r, MANIFEST, (t) => t.replace('<application', `<application xmlns:tools="http://schemas.android.com/tools" ${REPLACE}`)); }],
    ['both', (r: string) => { withRtl(r); write(r, DEBUG_MANIFEST, debugManifest('android:supportsRtl="true"')); }],
    ['the debug manifest, whose tools:replace settles the main one\'s "false"', (r: string) => { withRtl(r, 'false'); write(r, DEBUG_MANIFEST, debugManifest(`android:supportsRtl="true" ${REPLACE}`)); }],
    ["the flavour's manifest", (r: string) => write(r, FREE, debugManifest('android:supportsRtl="true"')), { ...OPTIONS, variant: 'freeDebug' }],
  ] as [string, (r: string) => void, Record<string, unknown>?][])('"true" in %s: nothing to say', async (_n, change, options) => {
    const root = copyFixture();
    change(root);
    expect(await rtl(root, options)).toEqual([]);
  });

  it('one in a comment is not there', async () => {
    const root = copyFixture();
    edit(root, MANIFEST, (t) => t.replace('<application', '<!-- android:supportsRtl="true" -->\n    <application'));
    expect((await rtl(root)).map((n) => n.status)).toEqual(['info']);
  });

  it('an explicit "false" that nothing read contradicts is the one problem, at its line', async () => {
    const root = copyFixture();
    withRtl(root, 'false');
    expect(await rtl(root)).toEqual([
      {
        status: 'problem',
        message:
          `${MANIFEST}, line 4: its <application> sets android:supportsRtl="false", so Android never mirrors this app's layout, and every right-to-left configuration of the rendered checks would show it left to right. ` +
          'Write `android:supportsRtl="true"` there.',
      },
    ]);
    // the manifest that decides says it, and the other one read says the same
    write(root, DEBUG_MANIFEST, debugManifest(`android:supportsRtl="false" ${REPLACE}`));
    expect(await rtl(root)).toMatchObject([{ status: 'problem', message: expect.stringContaining(`${DEBUG_MANIFEST}, line 2: `) }]);
  });

  it.each([['../../../../outside/Debug'], ['free/../../Debug'], ['..'], ['a\\b']])('a configured variant %s is no variant name: one info, and no path is made of it (review 2)', async (variant) => {
    const root = copyFixture();
    withRtl(root, 'false');
    const text = vi.spyOn(ProjectFiles.prototype, 'text');
    const list = vi.spyOn(ProjectFiles.prototype, 'entries'); // what every listing goes through
    const said = await rtl(root, { ...OPTIONS, variant });
    const asked = [...text.mock.calls, ...list.mock.calls].map(([rel]) => rel);
    vi.restoreAllMocks();
    expect(said.map((n) => n.status)).toEqual(['info']);
    expect(said[0]!.message).toContain(`platforms.android.options.variant ${JSON.stringify(variant)} is not a variant's name`);
    expect(asked.filter((rel) => rel.includes('/src'))).toEqual([]);
  });

  it('a conflict lists every manifest read, names the ones that disagree, and tells nobody to write what is there (review 2)', async () => {
    const root = copyFixture();
    withRtl(root);
    write(root, DEBUG_MANIFEST, debugManifest(`android:supportsRtl="false" ${REPLACE}`));
    write(root, FREE, debugManifest('android:label="x"'));
    expect(await rtl(root, { ...OPTIONS, variant: 'freeDebug' })).toEqual([
      {
        status: 'info',
        message:
          'could not tell whether :app mirrors its layout right to left, which the right-to-left configurations of the rendered checks need: ' +
          `${DEBUG_MANIFEST}, line 2 sets android:supportsRtl="false"; ${FREE} does not set it; ${MANIFEST}, line 4 sets android:supportsRtl="true"; ` +
          `${DEBUG_MANIFEST} and ${MANIFEST} disagree, and only a build tells what they merge to. ` +
          "Before you change a manifest, look for android:supportsRtl in the app's merged manifest (in Android Studio, the Merged Manifest tab of a manifest file).",
      },
    ]);
  });

  const ROOT_BUILD = 'android/build.gradle.kts';
  const plugged = (line: string) => (r: string) => edit(r, BUILD, (t) => t.replace('plugins {\n', `plugins {\n    ${line}\n`));
  const ending = (file: string, text: string) => (r: string) => edit(r, file, (t) => `${t}\n${text}\n`);
  it.each([
    ['a convention plugin of the module (review 2)', plugged('id("example.android.app")'), BUILD, 'example.android.app'],
    ['a plugin alias izzy-ds cannot resolve', plugged('alias(libs.plugins.nothing)'), BUILD, 'libs.plugins.nothing'],
    ['a plugin applied by pluginManager', ending(BUILD, 'pluginManager.apply("example.android.app")'), BUILD, 'something izzy-ds does not follow'],
    // review 1's input: sources.gradle.kts sets android.sourceSets.getByName("main").manifest.srcFile("AppManifest.xml")
    ['a script applied from a file', ending(BUILD, 'apply(from = "sources.gradle.kts")'), BUILD, 'something izzy-ds does not follow'],
    ['a script applied in a block', ending(BUILD, 'apply { from("sources.gradle.kts") }'), BUILD, 'something izzy-ds does not follow'],
    ['a convention plugin of the root project', ending(ROOT_BUILD, 'apply(plugin = "example.android.root")'), ROOT_BUILD, 'example.android.root'],
    ['a script the root project applies to every project', ending(ROOT_BUILD, 'subprojects { apply(from = "sources.gradle.kts") }'), ROOT_BUILD, 'something izzy-ds does not follow'],
    ['a root build file that cannot be read', (r: string) => write(r, ROOT_BUILD, '"""'), ROOT_BUILD, 'could not be read'],
  ] as [string, (r: string) => void, string, string][])('an explicit "false" with %s is an info that names the build file and the manifests read', async (_n, change, file, what) => {
    const root = copyFixture();
    withRtl(root, 'false');
    change(root);
    const said = await rtl(root);
    expect(said.map((n) => n.status)).toEqual(['info']);
    expect(said[0]!.message).toContain(`${MANIFEST}, line 4 sets android:supportsRtl="false"`);
    expect(said[0]!.message).toContain(file);
    expect(said[0]!.message).toContain(what);
    expect(said[0]!.message).toContain('may name another manifest');
  });

  // review 2: a helper of the module's own that only has the name `alias` applies nothing
  it('an alias(…) outside a plugins block is no plugin, so an explicit "false" stays a problem', async () => {
    const root = copyFixture();
    withRtl(root, 'false');
    edit(root, BUILD, (t) => `${t}\nfun alias(name: String) = name\nval label = alias("release")\n`);
    expect((await rtl(root)).map((n) => n.status)).toEqual(['problem']);
  });

  it('plugins izzy-ds knows, and ones declared with apply false, leave an explicit "false" a problem', async () => {
    const root = copyFixture();
    withRtl(root, 'false');
    edit(root, BUILD, wired);
    plugged('id("example.android.app") apply false')(root);
    ending(BUILD, 'apply(plugin = "org.jetbrains.kotlin.plugin.serialization")\nval shown = listOf("a").apply { size }')(root);
    expect((await rtl(root)).map((n) => n.status)).toEqual(['problem']);
  });

  it("the attribute is named as the manifest binds Android's namespace, in a replacement and in an insertion", async () => {
    // the review's input
    const root = copyFixture();
    write(root, MANIFEST, '<manifest xmlns:a="http://schemas.android.com/apk/res/android"><application a:supportsRtl="false"/></manifest>');
    const [said] = await rtl(root);
    expect(said).toMatchObject({ status: 'problem', message: expect.stringContaining('sets a:supportsRtl="false"') });
    expect(said!.message).toContain('Write `a:supportsRtl="true"` there.');
    write(root, MANIFEST, '<manifest xmlns:a="http://schemas.android.com/apk/res/android"><application/></manifest>');
    expect((await rtl(root))[0]!.message).toContain('write `a:supportsRtl="true"` on');
    write(root, MANIFEST, '<manifest><application/></manifest>');
    expect((await rtl(root))[0]!.message).toContain('write `xmlns:android="http://schemas.android.com/apk/res/android" android:supportsRtl="true"` on');
  });

  it.each([
    ['a resource', (r: string) => withRtl(r, '@bool/rtl'), /android:supportsRtl="@bool\/rtl"/],
    ['a placeholder', (r: string) => withRtl(r, '${rtl}'), /android:supportsRtl="\$\{rtl\}"/],
    ['tools:remove in the debug manifest', (r: string) => { withRtl(r); write(r, DEBUG_MANIFEST, debugManifest('tools:remove="android:supportsRtl"')); }, /tools:remove/],
    ['tools:node replace in the debug manifest', (r: string) => { withRtl(r); write(r, DEBUG_MANIFEST, debugManifest('tools:node="replace"')); }, /tools:node/],
    ['"true" on an element that is a removal marker (review)', (r: string) => write(r, DEBUG_MANIFEST, debugManifest('android:supportsRtl="true" tools:node="remove"')), /tools:node="remove"/],
    ['"false" on an element that is a removal marker', (r: string) => write(r, DEBUG_MANIFEST, debugManifest('android:supportsRtl="false" tools:node="remove"')), /tools:node="remove"/],
    ['a main manifest that says "true" beside a directive izzy-ds does not model', (r: string) => { withRtl(r); edit(r, MANIFEST, (t) => t.replace('<application', '<application xmlns:tools="http://schemas.android.com/tools" tools:node="replace"')); }, /tools:node="replace"/],
    ['tools:strict for the attribute', (r: string) => { withRtl(r, 'false'); edit(r, MANIFEST, (t) => t.replace('<application', '<application xmlns:tools="http://schemas.android.com/tools" tools:strict="android:supportsRtl"')); }, /tools:strict/],
    ['a tools:selector, which narrows the directives beside it', (r: string) => write(r, DEBUG_MANIFEST, debugManifest(`android:supportsRtl="true" ${REPLACE} tools:selector="com.example.lib"`)), /tools:selector/],
    ['a debug "true" over a main "false" that no directive settles (review)', (r: string) => { withRtl(r, 'false'); write(r, DEBUG_MANIFEST, debugManifest('android:supportsRtl="true"')); }, /src\/debug\/AndroidManifest\.xml, line 2 sets android:supportsRtl="true"; .*src\/main\/AndroidManifest\.xml, line 4 sets android:supportsRtl="false"/],
    ['a debug "false" over a main "true"', (r: string) => { withRtl(r); write(r, DEBUG_MANIFEST, debugManifest(`android:supportsRtl="false" ${REPLACE}`)); }, /src\/debug\/.* sets android:supportsRtl="false"; .* disagree/],
    ['a manifest that is not XML', (r: string) => write(r, MANIFEST, '<manifest'), /can't be read as XML/],
    ['a second document element (review)', (r: string) => write(r, MANIFEST, '<manifest/><extra/>'), /is not one <manifest> element/],
    ['two <manifest> elements', (r: string) => write(r, MANIFEST, '<manifest/><manifest/>'), /is not one <manifest> element/],
    ['two names for the one attribute', (r: string) => edit(r, MANIFEST, (t) => t.replace('<application', `<application xmlns:b="http://schemas.android.com/apk/res/android" android:supportsRtl="true" b:supportsRtl="false"`)), /line 4: android:supportsRtl and b:supportsRtl name the same attribute/],
    ['no manifest', (r: string) => rmSync(path.join(r, MANIFEST)), /there is none/],
    ['a source set with a manifest elsewhere', (r: string) => edit(r, BUILD, (t) => t.replace('    buildFeatures {', '    sourceSets { getByName("main") { manifest.srcFile("other.xml") } }\n    buildFeatures {')), /build\.gradle\.kts, line \d+ sets where a manifest is/],
    ['a library project (review)', (r: string) => edit(r, BUILD, (t) => t.replace('dependencies {\n', 'dependencies {\n    implementation(project(":design"))\n')), /a library's manifest, which only a build merges in, may/],
    ['a flavour of a combined variant that has it', (r: string) => write(r, FREE, debugManifest('android:supportsRtl="true"')), /src\/free\/AndroidManifest\.xml/, COMBINED],
    ['a flavour that replaces the main "false" (review)', (r: string) => { withRtl(r, 'false'); write(r, FREE, debugManifest(`android:supportsRtl="true" ${REPLACE}`)); }, /src\/free\/.* sets android:supportsRtl="true"; .*src\/main\/.* disagree/, COMBINED],
    ['two flavours that disagree', (r: string) => { write(r, FREE, debugManifest(`android:supportsRtl="true" ${REPLACE}`)); write(r, STAGING, debugManifest('android:supportsRtl="false"')); }, /src\/free\/.* and .*src\/staging\//, COMBINED],
  ] as [string, (r: string) => void, RegExp, Record<string, unknown>?][])('%s: it could not tell, says why, and refuses nothing', async (_n, change, why, options) => {
    const root = copyFixture();
    change(root);
    const said = await rtl(root, options);
    expect(said.map((n) => n.status)).toEqual(['info']);
    expect(said[0]!.message).toMatch(/^could not tell whether :app mirrors its layout right to left/);
    expect(said[0]!.message).toMatch(why);
    const there = (existsSync(path.join(root, MANIFEST)) && /supportsRtl="true"/.test(read(root, MANIFEST))) || / disagree, /.test(said[0]!.message);
    expect(said[0]!.message).toContain(there ? "look for android:supportsRtl in the app's merged manifest" : 'write `android:supportsRtl="true"` on');
  });
});

describe('Material 3 (issue #161)', () => {
  const CATALOG = 'android/gradle/libs.versions.toml';
  const ALIAS_LINE = /^androidx-compose-material3 = .*\n/m;
  const without = (from?: string): string => {
    const root = copyFixture(from);
    if (from === undefined) edit(root, BUILD, (t) => wired(t).replace(M3, ''));
    else edit(root, 'android/app/build.gradle', (t) => t.replace('plugins {\n', "plugins {\n    id 'agency.izzy.ds.android'\n").replace("    implementation 'androidx.compose.material3:material3'\n", ''));
    return root;
  };
  // the dependencies block of the app without Material 3, with `line` in it
  const adding = (line: string): string => {
    const root = without();
    edit(root, BUILD, (t) => t.replace('dependencies {\n', `dependencies {\n    ${line}\n`));
    return root;
  };

  it("an app without it: could not tell, for a dependency may bring it; what was read and the line to add, by the catalog's own alias", async () => {
    expect(await m3(without())).toEqual([
      {
        status: 'info',
        message:
          `could not tell whether :app has Material 3 (androidx.compose.material3:material3), which the generated DsMaterialTheme.kt imports and the kit compiles into every variant: ` +
          `izzy-ds read ${BUILD} and ${CATALOG}, and found no direct declaration of it on implementation or api. A dependency, a plugin or another build file may bring it in, which only a build tells. ` +
          `If the app does not compile without it, add \`implementation(libs.androidx.compose.material3)\` to the dependencies block of ${BUILD}.`,
      },
    ]);
  });

  it.each([
    ['a published library that may export it', 'implementation("com.example:design-system:1.0")'],
    ['a project', 'implementation(project(":design"))'],
    ['a variable', 'implementation(compose3)'],
    ['a condition', 'if (hasProperty("m3")) implementation("androidx.compose.material3:material3")'],
    ['a library built on Material 3', 'implementation("androidx.compose.material3:material3-adaptive-navigation-suite")'],
    ['Kotlin that does not compile', 'val = 42'],
  ])('%s: still an info, never a problem (review)', async (_n, line) => {
    expect((await m3(adding(line))).map((n) => n.status)).toEqual(['info']);
  });

  it.each([
    ['a plugin applied by pluginManager', BUILD, '\npluginManager.apply("company.compose")\n'],
    ['a plugin of the root build file', 'android/build.gradle.kts', '\napply(plugin = "company.android-root")\n'],
    ['a build file with syntax izzy-ds does not know', BUILD, '\nval = 42\n'],
  ])('%s: still an info (review)', async (_n, file, text) => {
    const root = without();
    edit(root, file, (t) => t + text);
    expect((await m3(root)).map((n) => n.status)).toEqual(['info']);
  });

  it('an app without the kit\'s plugin does not compile the generated file, so there is nothing to say (review)', async () => {
    const root = copyFixture();
    edit(root, BUILD, (t) => t.replace(M3, ''));
    expect(await m3(root)).toEqual([]);
    edit(root, BUILD, (t) => t.replace('plugins {\n', 'plugins {\n    id("agency.izzy.ds.android") apply false\n'));
    expect(await m3(root)).toEqual([]);
  });

  // issue #209 case 3: the kit's plugin applied by a team's own rewrite of the line the install adds
  const APPLIED = 'plugins {\n    id("agency.izzy.ds.android")\n';
  it.each(['pluginManager.apply("agency.izzy.ds.android")', 'project.pluginManager.apply("agency.izzy.ds.android")', 'plugins.apply("agency.izzy.ds.android")', 'apply(plugin = "agency.izzy.ds.android")', 'apply { plugin("agency.izzy.ds.android") }', 'project.apply(plugin = "agency.izzy.ds.android")'])('%s applies the kit too: the info is made (issue #209)', async (line) => {
    const root = without();
    edit(root, BUILD, (t) => `${t.replace(APPLIED, 'plugins {\n')}\n${line}\n`);
    expect((await m3(root)).map((n) => n.message)).toEqual([expect.stringMatching(/^could not tell whether :app has Material 3 /)]);
  });

  it.each(["pluginManager.apply 'agency.izzy.ds.android'", "apply plugin: 'agency.izzy.ds.android'", "apply(plugin: 'agency.izzy.ds.android')", "apply from: 'other.gradle', plugin: 'agency.izzy.ds.android'", "apply { plugin 'agency.izzy.ds.android' }"])('so does Groovy, %s', async (line) => {
    const root = without(GROOVY_FIXTURE);
    edit(root, 'android/app/build.gradle', (t) => `${t.replace("    id 'agency.izzy.ds.android'\n", '')}\n${line}\n`);
    expect((await m3(root)).map((n) => n.message)).toEqual([expect.stringMatching(/^could not tell whether :app has Material 3 /)]);
  });

  // review 2: the string only begins the argument, so what is applied is not known
  it.each(['pluginManager.apply("agency.izzy.ds.android".takeIf { wide } ?: "base")', 'apply(plugin = "agency.izzy.ds.android" + suffix)'])('a computed argument, %s: one info that izzy-ds does not follow it, and neither kit note', async (line) => {
    const root = without();
    edit(root, BUILD, (t) => `${t.replace(APPLIED, 'plugins {\n')}\n${line}\n`);
    const said = (await notes(root)).filter((n) => !/supportsRtl/.test(n.message));
    expect(said.map((n) => n.status)).toEqual(['info']);
    expect(said[0]!.message).toMatch(/applies it in a way izzy-ds does not follow/);
  });

  // review 1: only a top-level statement is sure to run
  it.each([
    'if (wide) {\n    pluginManager.apply("agency.izzy.ds.android")\n}',
    'if (wide) pluginManager.apply("agency.izzy.ds.android")',
    'fun kit() {\n    pluginManager.apply("agency.izzy.ds.android")\n}',
    'fun kit() = pluginManager.apply("agency.izzy.ds.android")',
    'if (wide) {\n    apply(plugin = "agency.izzy.ds.android")\n}',
    'fun kit() {\n    apply { plugin("agency.izzy.ds.android") }\n}',
    'apply { if (wide) plugin("agency.izzy.ds.android") }',
  ])('%s: one info that izzy-ds does not follow it, and neither kit note', async (code) => {
    const root = without();
    edit(root, BUILD, (t) => `${t.replace(APPLIED, 'plugins {\n')}\n${code}\n`);
    const said = (await notes(root)).filter((n) => !/supportsRtl/.test(n.message));
    expect(said.map((n) => n.status)).toEqual(['info']);
    expect(said[0]!.message).toMatch(/^could not tell whether :app applies the kit's plugin .*build\.gradle\.kts, line \d+ applies it in a way izzy-ds does not follow/);
  });

  it.each(['pluginManager.apply(kitId)', '// pluginManager.apply("agency.izzy.ds.android")', 'project(":other").pluginManager.apply("agency.izzy.ds.android")', 'pluginManager.withPlugin("agency.izzy.ds.android") { }'])('%s does not say that this module applies it', async (line) => {
    const root = without();
    edit(root, BUILD, (t) => `${t.replace(APPLIED, 'plugins {\n')}\n${line}\n`);
    expect(await m3(root)).toEqual([]);
  });

  const KIT_ALIAS = 'izzy-ds = { id = "agency.izzy.ds.android" }\n';
  const byAlias = (): string => {
    const root = without();
    edit(root, BUILD, (t) => t.replace(APPLIED, 'plugins {\n    alias(libs.plugins.izzy.ds)\n'));
    edit(root, CATALOG, (t) => t.replace('[plugins]\n', `[plugins]\n${KIT_ALIAS}`));
    return root;
  };
  const SETTINGS_LIBS = '\ndependencyResolutionManagement {\n    versionCatalogs {\n        create("libs") {\n            from(files("other.toml"))\n        }\n    }\n}\n';
  it.skipIf(process.getuid?.() === 0).each([
    ['a folder in its place', (r: string) => { rmSync(path.join(r, CATALOG)); mkdirSync(path.join(r, CATALOG)); }, /libs\.versions\.toml could not be read \(.*is a directory/],
    ['no permission to read it', (r: string) => chmodSync(path.join(r, CATALOG), 0o000), /libs\.versions\.toml could not be read \(EACCES\)/],
    ['one the settings replace', (r: string) => edit(r, 'android/settings.gradle.kts', (t) => t + SETTINGS_LIBS), /creates or imports a version catalog named libs/],
  ])('the kit applied by an alias of a catalog izzy-ds cannot read, %s: one info says what was not checked, and why (issue #209)', async (_n, change, why) => {
    const root = byAlias();
    expect((await m3(root)).map((n) => n.message)).toEqual([expect.stringMatching(/^could not tell whether :app has Material 3 /)]); // the alias read
    change(root);
    const said = await m3(root);
    expect(said.map((n) => n.status)).toEqual(['info']);
    expect(said[0]!.message).toMatch(/^could not tell whether :app applies the kit's plugin \(agency\.izzy\.ds\.android\)/);
    expect(said[0]!.message).toMatch(/libs\.plugins\.izzy\.ds \(line \d+\)/);
    expect(said[0]!.message).toMatch(why);
    expect(said[0]!.message).toContain('androidx.compose.ui:ui-test');
    expect(said[0]!.message).toContain('`id("agency.izzy.ds.android")`');
    expect(said[0]!.message).not.toContain(root);
  });

  // review 1: a renamed default catalog, and an alias of it, or a helper that only has the name
  it('the reason names the catalog the alias is of, and an alias(…) outside the plugins block is none', async () => {
    const root = copyFixture();
    edit(root, 'android/settings.gradle.kts', (t) => `${t}\ndependencyResolutionManagement {\n    defaultLibrariesExtensionName.set("deps")\n}\n`);
    edit(root, BUILD, (t) => `${t.replace(/plugins \{[^}]*\}/, 'plugins {\n    id("com.android.application")\n}')}\nfun alias(name: String) = name\nval kind = alias("release")\nval other = alias(deps.plugins.izzy.ds)\n`);
    expect(await about(root, /applies the kit's plugin/)).toEqual([]);
    edit(root, BUILD, (t) => t.replace('plugins {\n', 'plugins {\n    alias(deps.plugins.izzy.ds)\n'));
    const [said, ...more] = await about(root, /applies the kit's plugin/);
    expect(more).toEqual([]);
    expect(said!.message).toMatch(/applies deps\.plugins\.izzy\.ds \(line \d+\), of the version catalog deps, and izzy-ds reads only the default one, by the name libs/);
    expect(said!.message).not.toContain('alias(…)');
  });

  // review 2: a request left open says so whatever the default catalog is
  it.each([
    ['tools.plugins.izzy.ds', /of the version catalog tools, and izzy-ds reads only the default one, by the name libs/],
    ['libs.plugins.izzy.ds', /, which izzy-ds cannot resolve/],
  ])('alias(%s) left open beside a default catalog izzy-ds reads: one info says why', async (alias, why) => {
    const root = without();
    edit(root, 'android/settings.gradle.kts', (t) => `${t}\ndependencyResolutionManagement {\n    versionCatalogs {\n        create("tools") {\n            from(files("tools.toml"))\n        }\n    }\n}\n`);
    edit(root, BUILD, (t) => t.replace(APPLIED, `plugins {\n    alias(${alias})\n`));
    const said = (await notes(root)).filter((n) => !/supportsRtl/.test(n.message));
    expect(said.map((n) => n.status)).toEqual(['info']);
    expect(said[0]!.message).toContain(`applies ${alias} (line `);
    expect(said[0]!.message).toMatch(why);
  });

  it('no such line where no alias is left open: the kit by its id, or every alias with apply false', async () => {
    for (const plugins of ['id("agency.izzy.ds.android")\n    alias(libs.plugins.android.application)', 'alias(libs.plugins.android.application) apply false', 'id("com.android.application")']) {
      const root = copyFixture();
      edit(root, 'android/settings.gradle.kts', (t) => t + SETTINGS_LIBS);
      edit(root, BUILD, (t) => t.replace(/plugins \{[^}]*\}/, `plugins {\n    ${plugins}\n}`));
      expect(await about(root, /applies the kit's plugin/)).toEqual([]);
    }
  });

  it('the line to add is in the dialect of the file, with a place for the version where nothing read gives one', async () => {
    expect((await m3(without(GROOVY_FIXTURE)))[0]!.message).toContain("add `implementation 'androidx.compose.material3:material3'` to");
    const root = without();
    const line = async () => /add `([^`]*)`/.exec((await m3(root))[0]!.message)![1];
    const noBom = () => edit(root, BUILD, (t) => t.replace('    implementation(platform(libs.androidx.compose.bom))\n', ''));
    noBom();
    // the review's input: the catalog's alias has no version, and no BOM gives one
    edit(root, CATALOG, (t) => t.replace(ALIAS_LINE, 'androidx-compose-material3 = { module = "androidx.compose.material3:material3" }\n'));
    expect(await line()).toBe('implementation("androidx.compose.material3:material3:<version>")');
    edit(root, CATALOG, (t) => t.replace(ALIAS_LINE, 'androidx-compose-material3 = { module = "androidx.compose.material3:material3", version.ref = "nowhere" }\n'));
    expect(await line()).toBe('implementation("androidx.compose.material3:material3:<version>")');
    for (const version of ['version = "1.4.0"', 'version = { strictly = "1.4.0" }']) {
      edit(root, CATALOG, (t) => t.replace(ALIAS_LINE, `androidx-compose-material3 = { module = "androidx.compose.material3:material3", ${version} }\n`));
      expect(await line()).toBe('implementation(libs.androidx.compose.material3)');
    }
    const noAlias = without();
    edit(noAlias, CATALOG, (t) => t.replace(ALIAS_LINE, ''));
    expect((await m3(noAlias))[0]!.message).toContain('add `implementation("androidx.compose.material3:material3")` to');
  });

  it("the kit's own fixture app, which has none: the message comes before the compile that fails (IzzyDsGeneratedLintTest)", () => {
    const file = 'build.gradle.kts';
    const text = read(path.join(KIT_DIR, 'src/test/fixtures/minimal-app'), file);
    const app = { module: ':', gradleRoot: '.', moduleDir: '.', moduleFile: file, moduleText: text, moduleTokens: lexGradle(text, 'kotlin'), variant: 'debug', libs: null, libsUnread: null, wired: true };
    expect(material3Note(app)).toMatchObject({ status: 'info', message: expect.stringContaining('add `implementation("androidx.compose.material3:material3")`') });
  });

  it.each([
    ['implementation(libs.androidx.compose.material3)'],
    ['implementation("androidx.compose.material3:material3:1.4.0")'],
    ['implementation("androidx.compose.material3:material3:$material3Version")'],
    ['implementation("androidx.compose.material3:material3:${versions.material3}")'],
    ['api("androidx.compose.material3:material3")'],
    ['add("implementation", "androidx.compose.material3:material3")'],
    ['implementation(group = "androidx.compose.material3", name = "material3")'],
    ['"implementation"("androidx.compose.material3:material3")'],
    ['implementation("androidx.compose.material3:material3") { isTransitive = true }'],
  ])('%s is a direct declaration: nothing to say', async (line) => {
    expect(await m3(adding(line))).toEqual([]);
  });

  it('coordinates in Groovy, and a catalog bundle that holds it, are direct declarations too', async () => {
    const groovy = copyFixture(GROOVY_FIXTURE);
    edit(groovy, 'android/app/build.gradle', (t) => t.replace('plugins {\n', "plugins {\n    id 'agency.izzy.ds.android'\n"));
    expect(await m3(groovy)).toEqual([]);
    const root = adding('implementation(libs.bundles.compose)');
    edit(root, CATALOG, (t) => `${t}\n[bundles]\ncompose = ["androidx-compose-ui", "androidx-compose-material3"]\n`);
    expect(await m3(root)).toEqual([]);
  });

  it.each([
    ['debugImplementation(libs.androidx.compose.material3)', 'debugImplementation'],
    ['compileOnly("androidx.compose.material3:material3")', 'compileOnly'],
    ['"freeImplementation"("androidx.compose.material3:material3")', 'freeImplementation'],
    ['freeImplementation("androidx.compose.material3:material3:$material3Version")', 'freeImplementation'],
    ['testingImplementation("androidx.compose.material3:material3")', 'testingImplementation'],
  ])('%s: an info that says where it is', async (line, where) => {
    const said = await m3(adding(line));
    expect(said.map((n) => n.status)).toEqual(['info']);
    expect(said[0]!.message).toMatch(new RegExp(`on implementation or api; it is on ${where} \\(line \\d+\\)\\. `));
  });

  it.each([
    ['implementation("androidx.compose.material3:material3:1.4.0@pom")'],
    ['implementation("androidx.compose.material3:material3:$material3Version@pom")'],
    ['implementation("androidx.compose.material3:material3:1.4.0:sources")'],
    ['implementation(group = "androidx.compose.material3", name = "material3", version = "1.4.0", ext = "pom")'],
    ['implementation("androidx.compose.material3:material3:1.4.0") { artifact { type = "pom" } }'],
  ])('%s asks for one artifact, which may not be the library: an info (review)', async (line) => {
    const said = await m3(adding(line));
    expect(said.map((n) => n.status)).toEqual(['info']);
    expect(said[0]!.message).toMatch(/line \d+ asks for one artifact of it/);
  });

  it.each([
    ["implementation 'androidx.compose.material3:material3:1.4.0', { artifact { type = 'pom' } }"],
    ["implementation('androidx.compose.material3:material3:1.4.0') { artifact { type = 'pom' } }"],
    ["implementation('androidx.compose.material3:material3:1.4.0') { artifact({ type = 'pom' }) }"], // issue #209 case 4
    ["implementation('androidx.compose.material3:material3:1.4.0', { artifact({ type = 'pom' }) })"],
    ["implementation('androidx.compose.material3:material3:1.4.0') { it.artifact({ type = 'pom' }) }"], // review 2
    ["implementation('androidx.compose.material3:material3:1.4.0') { it.artifact { type = 'pom' } }"],
  ])('so does an artifact block in Groovy, with parentheses or not: %s', async (line) => {
    const root = without(GROOVY_FIXTURE);
    edit(root, 'android/app/build.gradle', (t) => t.replace('dependencies {\n', `dependencies {\n    ${line}\n`));
    expect((await m3(root))[0]?.message).toMatch(/line \d+ asks for one artifact of it/);
  });

  // issue #209 case 2: a configuration of the team's own that implementation extends, one step, written out
  const onUi = (extending: string, declaring = 'ui(libs.androidx.compose.material3)', from?: string): string => {
    const root = without(from);
    edit(root, from === undefined ? BUILD : 'android/app/build.gradle', (t) => `${t.replace('dependencies {\n', `dependencies {\n    ${declaring}\n`)}\n${extending}\n`);
    return root;
  };
  const UI = 'val ui by configurations.creating\n';
  it.each([
    [`${UI}configurations.implementation { extendsFrom(ui) }`],
    [`${UI}configurations.implementation.get().extendsFrom(ui)`],
    [`${UI}configurations.implementation.configure { extendsFrom(ui) }`],
    [`${UI}configurations { implementation { extendsFrom(ui) } }`],
    [`${UI}configurations { implementation.get().extendsFrom(ui) }`],
    [`${UI}configurations { "implementation" { extendsFrom(ui) } }`],
    [`${UI}configurations.api { extendsFrom(ui) }`],
    [`${UI}val other by configurations.creating\nconfigurations.implementation { extendsFrom(other, ui) }`],
    ['val ui = configurations.create("ui")\nconfigurations.getByName("implementation").extendsFrom(ui)'],
    ['configurations.create("ui")\nconfigurations.named("implementation") { extendsFrom(configurations.getByName("ui")) }', '"ui"(libs.androidx.compose.material3)'],
    ['configurations.create("ui")\nconfigurations["implementation"].extendsFrom(configurations["ui"])', 'add("ui", libs.androidx.compose.material3)'],
    [`${UI}val implementation by configurations.getting { extendsFrom(ui) }`],
    ['val ui by configurations.registering\nconfigurations.implementation { extendsFrom(ui) }'],
    ['val ui by configurations.creating { isCanBeResolved = false }\nconfigurations.implementation { extendsFrom(ui) }'],
    ['val ui: Configuration by configurations.creating\nconfigurations.implementation { extendsFrom(ui) }'],
    ['val ui = configurations.register("ui")\nconfigurations.implementation { extendsFrom(ui) }'],
    // review 2: the provider's `.get()` is the same configuration
    ['configurations.create("ui")\nval ui = configurations.named("ui").get()\nconfigurations.implementation { extendsFrom(ui) }', '"ui"(libs.androidx.compose.material3)'],
    ['val ui = configurations.register("ui").get()\nconfigurations.implementation { extendsFrom(ui) }'],
    ['configurations {\n    val ui = create("ui")\n    implementation { extendsFrom(ui) }\n}', '"ui"(libs.androidx.compose.material3)'],
    [`${UI}val implementation by configurations.getting\nimplementation.extendsFrom(ui)`],
    [`${UI}project.configurations.implementation { extendsFrom(configurations.named("ui").get()) }`],
  ])('%s: what is on ui is on implementation too, and there is nothing to say (issue #209)', async (extending, declaring?: string) => {
    expect(await m3(onUi(extending, declaring))).toEqual([]);
  });

  it.each([
    ['configurations { ui; implementation.extendsFrom ui }'],
    ['configurations {\n    ui\n    implementation.extendsFrom(ui)\n}'],
    ['configurations {\n    ui\n    implementation { extendsFrom ui }\n}'],
    ['configurations { ui }\nconfigurations.implementation.extendsFrom(configurations.ui)'],
    ['configurations { ui }\nconfigurations.implementation.extendsFrom configurations.ui'],
    ['configurations {\n    ui { canBeResolved = false }\n    implementation.extendsFrom(ui)\n}'],
    ["def ui = configurations.create('ui')\nconfigurations.implementation.extendsFrom(ui)"],
    ["configurations { ui }\nconfigurations.named('implementation') { extendsFrom(configurations.ui) }"],
  ])('Groovy, %s: nothing to say either', async (extending) => {
    expect(await m3(onUi(extending, "ui 'androidx.compose.material3:material3:1.4.0'", GROOVY_FIXTURE))).toEqual([]);
  });

  it.each([
    ['no extendsFrom', UI],
    ['one in a comment', `${UI}// configurations.implementation { extendsFrom(ui) }`],
    ['the other way round', `${UI}ui.extendsFrom(configurations.implementation.get())`],
    ['another configuration', `${UI}configurations.testImplementation { extendsFrom(ui) }`],
    ['a second step', `${UI}val base by configurations.creating\nbase.extendsFrom(ui)\nconfigurations.implementation { extendsFrom(base) }`],
    ['a name the build works out', `${UI}configurations.named(target) { extendsFrom(ui) }`],
    ['a parent the build works out', `${UI}configurations.implementation { extendsFrom(pick(ui)) }`],
    ['a condition around it', `${UI}if (wide) {\n    configurations.implementation { extendsFrom(ui) }\n}`],
    ['a condition inside it', `${UI}configurations.implementation { if (wide) extendsFrom(ui) }`],
    ['another project', `${UI}subprojects {\n    configurations.implementation { extendsFrom(ui) }\n}`],
    ['another project by its name', `${UI}project(":other").configurations.implementation { extendsFrom(ui) }`],
    // review 1: a variable is followed only where the file binds it to the configuration of the same name
    ['a variable of another configuration', 'val ui = configurations.create("previewUi")\nconfigurations.create("ui")\nconfigurations.implementation { extendsFrom(ui) }', '"ui"(libs.androidx.compose.material3)'],
    ['a dependency on such a variable', 'val ui = configurations.create("previewUi")\nconfigurations.create("ui")\nconfigurations["implementation"].extendsFrom(configurations["ui"])'],
    ['a variable bound by something else', 'val ui = pick()\nconfigurations.implementation { extendsFrom(ui) }'],
    ['a variable bound twice', 'var ui = configurations.create("ui")\nui = configurations.create("previewUi")\nconfigurations.implementation { extendsFrom(ui) }'],
    ['a variable of a call after get()', 'val ui = configurations.named("ui").get().copy()\nconfigurations.implementation { extendsFrom(ui) }', '"ui"(libs.androidx.compose.material3)'],
    ['a variable of a chained call', 'val ui = configurations.create("ui").copy()\nconfigurations.implementation { extendsFrom(ui) }'],
    ['a variable of a function', 'fun f() {\n    val ui = configurations.create("ui")\n}\nconfigurations.implementation { extendsFrom(ui) }'],
    ['a variable nothing binds', 'configurations.implementation { extendsFrom(ui) }'],
    ['a receiver that is another configuration', `${UI}val implementation = configurations.create("other")\nimplementation.extendsFrom(ui)`],
    ['a list that replaces it', `${UI}configurations.implementation { extendsFrom(ui) }\nconfigurations.implementation.get().setExtendsFrom(emptySet())`],
    ['an assignment that replaces it', `${UI}configurations.implementation { extendsFrom(ui) }\nconfigurations.implementation.get().extendsFrom = emptySet()`],
  ] as [string, string, string?][])('%s: still an info that says where it is', async (_n, extending, declaring) => {
    const said = await m3(onUi(extending, declaring));
    expect(said.map((n) => n.status)).toEqual(['info']);
    expect(said[0]!.message).toMatch(/it is on ui \(line \d+\)/);
  });

  // `a b c` is `a(b).c` in Groovy: Gradle 9.7.1 fails the build ("Could not find method implementation()")
  it("Groovy's `implementation extendsFrom ui`, with no dot, is not followed", async () => {
    const said = await m3(onUi('configurations {\n    ui\n    implementation extendsFrom ui\n}', "ui 'androidx.compose.material3:material3:1.4.0'", GROOVY_FIXTURE));
    expect(said[0]?.message).toMatch(/it is on ui \(line \d+\)/);
  });

  it('one artifact of it on such a configuration is still an info', async () => {
    expect((await m3(onUi(`${UI}configurations.implementation { extendsFrom(ui) }`, 'ui("androidx.compose.material3:material3:1.4.0@pom")')))[0]?.message).toMatch(/line \d+ asks for one artifact of it/);
  });

  // review 1: a call of that name on another receiver, or inside another call's arguments
  it.each([
    'implementation(libs.androidx.compose.material3) { because(notes.artifact("ui")) }',
    'implementation(libs.androidx.compose.material3) { because(artifact("ui")) }',
    'implementation(libs.androidx.compose.material3) { notes.artifact { } }',
    'implementation(libs.androidx.compose.material3) { artifact("ui") }',
  ])('%s asks for the library: nothing to say', async (line) => {
    expect(await m3(adding(line))).toEqual([]);
  });

  it('a commented-out line, a constraint and a test dependency are not Material 3 for the app', async () => {
    for (const line of [
      '// implementation("androidx.compose.material3:material3")',
      'constraints { implementation("androidx.compose.material3:material3:1.4.0") }',
      'androidTestImplementation("androidx.compose.material3:material3")',
      'testFreeImplementation("androidx.compose.material3:material3")',
    ]) {
      const said = await m3(adding(line));
      expect(said.map((n) => n.status), line).toEqual(['info']);
      expect(said[0]!.message, line).toContain('on implementation or api. ');
    }
  });

  it('doctor reads the settings, the app\'s build file and manifests and the catalog, and no other Gradle file (review)', async () => {
    const root = without();
    // over the reader's 4 MiB, in a sibling module; and a root build file no Gradle would take
    write(root, 'android/other/build.gradle.kts', `// ${'x'.repeat(4 * 1024 * 1024)}\n`);
    write(root, 'android/build.gradle.kts', '"""');
    const reads = vi.spyOn(ProjectFiles.prototype, 'text');
    const said = await notes(root);
    const files = [...new Set(reads.mock.calls.map(([rel]) => rel))].sort();
    reads.mockRestore();
    expect(said).toHaveLength(2);
    expect(said[1]!.message).toContain('no direct declaration');
    expect(files).toEqual(['android/app/build.gradle', BUILD, DEBUG_MANIFEST, MANIFEST, CATALOG, 'android/settings.gradle', 'android/settings.gradle.kts']);
  });
});

describe('where the module itself cannot be read', () => {
  it.each([
    ['no settings file', (r: string) => rmSync(path.join(r, 'android/settings.gradle.kts')), /settings\.gradle/],
    ['settings that do not include the module', (r: string) => edit(r, 'android/settings.gradle.kts', (t) => t.replace('":app"', '":other"')), /does not include :app/],
    ['settings that move the module', (r: string) => edit(r, 'android/settings.gradle.kts', (t) => `${t}\nproject(":app").projectDir = file("elsewhere")\n`), /projectDir/],
    ['a build file izzy-ds cannot read', (r: string) => edit(r, BUILD, (t) => `${t}\n"""`), /build\.gradle\.kts/],
    ['no build file', (r: string) => rmSync(path.join(r, BUILD)), /build\.gradle/],
  ])('%s: one info line for all of them, and no throw', async (_n, change, why) => {
    const root = copyFixture();
    change(root);
    const said = await notes(root);
    expect(said.map((n) => n.status)).toEqual(['info']);
    expect(said[0]!.message).toMatch(/^could not tell whether :app mirrors its layout right to left \(android:supportsRtl\), has Material 3 .* or has the Compose the kit needs/);
    expect(said[0]!.message).toMatch(why);
  });

  it('options the check itself refuses give no second line', async () => {
    expect(await notes(copyFixture(), { nonsense: true })).toEqual([]);
  });
});

describe('a file that cannot be read costs its own note only (review)', () => {
  const nextOf = async (root: string) => (await androidInstallSteps(context(root), KIT_DIR)).flatMap((s) => (s.kind === 'set-platform-config' ? (s.next ?? []) : []));
  const unreadable: [string, (r: string, file: string) => void, RegExp][] = [
    ['a folder in its place', (r, file) => { rmSync(path.join(r, file)); mkdirSync(path.join(r, file)); }, /is a directory/],
    ['no permission to read it', (r, file) => chmodSync(path.join(r, file), 0o000), /EACCES/],
  ];

  it.skipIf(process.getuid?.() === 0).each(unreadable)('the main manifest, %s: doctor and the install say so, and the Material 3 note is still made', async (_n, change, why) => {
    const root = copyFixture();
    edit(root, BUILD, (t) => t.replace(M3, ''));
    change(root, MANIFEST);
    const next = await nextOf(root);
    edit(root, BUILD, wired);
    const said = await notes(root);
    expect(said.map((n) => n.status)).toEqual(['info', 'info']);
    expect(said[0]!.message).toContain(`${MANIFEST} could not be read (`);
    expect(said[0]!.message).toMatch(why);
    expect(said[0]!.message).not.toContain(root);
    expect(said[1]!.message).toContain('no direct declaration');
    expect(next).toEqual(expect.arrayContaining(said.map((n) => n.message)));
  });

  it.skipIf(process.getuid?.() === 0).each(unreadable)('the catalog, %s: the Material 3 and Compose notes say so, and the right-to-left note is not touched', async (_n, change, why) => {
    const root = copyFixture();
    withRtl(root);
    edit(root, BUILD, wired);
    change(root, 'android/gradle/libs.versions.toml');
    const said = await notes(root);
    expect(said.map((n) => n.status)).toEqual(['info', 'info']);
    expect(said[0]!.message).toMatch(/^could not tell whether :app has Material 3 .*android\/gradle\/libs\.versions\.toml could not be read \(/);
    expect(said[1]!.message).toMatch(/^could not tell whether :app's unit and instrumented tests have the Compose the kit needs .*android\/gradle\/libs\.versions\.toml could not be read \(/);
    for (const { message } of said) {
      expect(message).toMatch(why);
      expect(message).not.toContain(root);
    }
  });

  it('a hint that fails in a way nobody foresaw never costs the install its plan', async () => {
    const root = copyFixture();
    vi.spyOn(XMLValidator, 'validate').mockImplementation(() => {
      throw new Error('test input: unforeseen');
    });
    try {
      const steps = await androidInstallSteps(context(root), KIT_DIR);
      const next = steps.flatMap((s) => (s.kind === 'set-platform-config' ? (s.next ?? []) : []));
      expect(next).toContainEqual('could not tell whether :app mirrors its layout right to left (android:supportsRtl): test input: unforeseen.');
    } finally {
      vi.restoreAllMocks();
    }
  });
});

describe('a folder reached through a link is never looked into (review)', () => {
  // an app outside the checkout, with `builds` as its build files
  const outside = (builds: string[]): string => {
    const dir = path.join(copyFixture(), 'android');
    rmSync(path.join(dir, 'app/build.gradle.kts'));
    for (const b of builds) write(dir, `app/${b}`, 'plugins { }\n');
    return dir;
  };
  const linked = (rel: string, target: string): string => {
    const root = copyFixture();
    rmSync(path.join(root, rel), { recursive: true });
    link(root, rel, target);
    return root;
  };

  it.each([['the module', 'android/app', 'app'], ['the Gradle root', 'android', '']])('%s: one info that names the link, the same whatever the target holds', async (_n, rel, sub) => {
    const said: string[] = [];
    const list = vi.spyOn(ProjectFiles.prototype, 'entries'); // what every listing goes through
    for (const builds of [[], ['build.gradle.kts'], ['build.gradle', 'build.gradle.kts']]) {
      const root = linked(rel, path.join(outside(builds), sub));
      const n = await notes(root);
      expect(n.map((x) => x.status)).toEqual(['info']);
      said.push(n[0]!.message);
    }
    expect(list).not.toHaveBeenCalled();
    list.mockRestore();
    expect(said[0]).toContain(`${rel} is a link`);
    expect(new Set(said).size).toBe(1);
  });

  // issue #209 case 1: a manifest that ranks above the main one, where izzy-ds does not look or cannot
  const FLAVOURED = { ...OPTIONS, variant: 'freeStagingDebug' };
  const REPLACED = debugManifest('android:supportsRtl="true" tools:replace="android:supportsRtl"');
  it.each(['false', 'true'])('a folder of src that is a link and may be a flavour, over a main "%s": an info that names the link, and it is not followed (issue #209)', async (value) => {
    const said: string[] = [];
    for (const text of [REPLACED, debugManifest('android:supportsRtl="false"'), null]) {
      const target = path.join(outside([]), 'free');
      mkdirSync(target);
      if (text !== null) write(target, 'AndroidManifest.xml', text);
      const root = copyFixture();
      withRtl(root, value);
      link(root, 'android/app/src/free', target);
      const n = await rtl(root, FLAVOURED);
      expect(n.map((x) => x.status)).toEqual(['info']);
      said.push(n[0]!.message);
    }
    expect(said[0]).toContain('android/app/src/free is a link');
    expect(said[0]).toContain('which may be a source set of freeStagingDebug');
    expect(said[0]).toContain("look for android:supportsRtl in the app's merged manifest");
    expect(said[0]).not.toContain('write `');
    expect(new Set(said).size).toBe(1);
  });

  // a source set of freeStagingDebug is named by whole words of it (review 1): flavours free and staging, or a build type
  // stagingDebug; `Free` is none, for the first flavour's name begins the variant's as it is written
  it.each([
    ['free', 'info'], ['staging', 'info'], ['Staging', 'info'], ['debug', 'info'], ['freeStaging', 'info'], ['stagingDebug', 'info'], ['freeStagingDebug', 'info'],
    ['ree', 'problem'], ['stag', 'problem'], ['Free', 'problem'], ['freeStag', 'problem'], ['paid', 'problem'],
  ])('src/%s, a link, over a main "false" of freeStagingDebug: %s', async (name, status) => {
    const root = copyFixture();
    withRtl(root, 'false');
    link(root, `android/app/src/${name}`, outside([]));
    expect((await rtl(root, FLAVOURED)).map((n) => n.status)).toEqual([status]);
  });

  // review 2: a digit continues its word, and a run of capitals is one, so neither makes a boundary inside
  it.each([
    ['prod2QaDebug', 'prod2', 'info'], ['prod2QaDebug', 'qa', 'info'], ['prod2QaDebug', 'prod', 'problem'],
    ['paidUSDebug', 'paid', 'info'], ['paidUSDebug', 'US', 'info'], ['paidUSDebug', 's', 'problem'], ['paidUSDebug', 'U', 'problem'],
    ['XMLFreeDebug', 'XML', 'info'], ['XMLFreeDebug', 'free', 'info'], ['free4gPaidDebug', 'free', 'problem'], ['free4gPaidDebug', 'free4g', 'info'],
  ])('%s, src/%s, a link, over a main "false": %s', async (variant, name, status) => {
    const root = copyFixture();
    withRtl(root, 'false');
    link(root, `android/app/src/${name}`, outside([]));
    expect((await rtl(root, { ...OPTIONS, variant })).map((n) => n.status)).toEqual([status]);
  });

  // review 1: a manifest that ranks above the doubt settles the value, for a lower one can only agree or fail the build
  it.each([
    ['debug', 'true', 'free', []],
    ['debug', 'false', 'free', ['problem']],
    ['freeStaging', 'true', 'staging', []],
    ['freeStagingDebug', 'true', 'debug', []],
    ['debug', 'true', 'freeStaging', []],
    ['debug', 'true', 'stagingDebug', ['info']],
    ['debug', 'true', 'freeStagingDebug', ['info']],
    ['freeStaging', 'true', 'debug', ['info']],
  ])('src/%s says "%s" and src/%s is a link: %j', async (says, value, linked2, statuses) => {
    const root = copyFixture();
    write(root, `android/app/src/${says}/AndroidManifest.xml`, debugManifest(`android:supportsRtl="${value}" tools:replace="android:supportsRtl"`));
    link(root, `android/app/src/${linked2}`, outside([]));
    expect((await rtl(root, FLAVOURED)).map((n) => n.status)).toEqual(statuses);
  });

  it.skipIf(process.getuid?.() === 0).each(['false', 'true'])('a src that can be entered and not listed, over a main "%s": an info that says so (issue #209)', async (value) => {
    const root = copyFixture();
    withRtl(root, value);
    write(root, 'android/app/src/free/AndroidManifest.xml', REPLACED);
    const src = path.join(root, 'android/app/src');
    chmodSync(src, 0o300);
    try {
      const said = await rtl(root, FLAVOURED);
      expect(said.map((n) => n.status)).toEqual(['info']);
      expect(said[0]!.message).toContain('the folders of android/app/src could not be listed (EACCES), and one of them may be a source set of freeStagingDebug');
      expect(said[0]!.message).toContain("look for android:supportsRtl in the app's merged manifest");
      expect(said[0]!.message).not.toContain('write `');
      // which folders there are is unknown, so which manifest decides is too: one read by its name settles nothing
      write(root, DEBUG_MANIFEST, REPLACED);
      expect((await rtl(root, FLAVOURED)).map((n) => n.status)).toEqual(['info']);
      rmSync(path.join(root, DEBUG_MANIFEST));
      // a variant of one flavour or none needs no listing: every folder it has is known by its name
      expect((await rtl(root)).map((n) => n.status)).toEqual(value === 'false' ? ['problem'] : []);
    } finally {
      chmodSync(src, 0o700); // so that the temp folder can be removed
    }
  });

  // review 2: `debug` here may be a folder the variant does not use, and `stagingDebug` its build type's
  it.skipIf(process.getuid?.() === 0)('a src that cannot be listed: a "false" in src/debug is no problem of freeStagingDebug', async () => {
    const root = copyFixture();
    write(root, 'android/app/src/stagingDebug/AndroidManifest.xml', debugManifest('android:supportsRtl="true"'));
    write(root, DEBUG_MANIFEST, debugManifest('android:supportsRtl="false"'));
    const src = path.join(root, 'android/app/src');
    chmodSync(src, 0o300);
    try {
      expect((await rtl(root, FLAVOURED)).map((n) => n.status)).toEqual(['info']);
    } finally {
      chmodSync(src, 0o700);
    }
  });

  it("the module's src, for a variant of several flavours: its folders are not listed", async () => {
    const target = path.join(outside([]), 'app/src');
    write(target, 'free/AndroidManifest.xml', debugManifest('android:supportsRtl="false"'));
    const list = vi.spyOn(ProjectFiles.prototype, 'entries'); // what every listing goes through
    const said = await rtl(linked('android/app/src', target), { ...OPTIONS, variant: 'freeStagingDebug' });
    expect(list).not.toHaveBeenCalled();
    list.mockRestore();
    expect(said.map((n) => n.status)).toEqual(['info']);
    expect(said[0]!.message).toContain('android/app/src is a link');
    expect(said[0]!.message).not.toContain('src/free');
  });

  it('a module path that climbs out of the repository is not followed', async () => {
    const root = copyFixture();
    edit(root, 'android/settings.gradle.kts', (t) => t.replace('":app"', '":..:..:elsewhere"'));
    const said = await notes(root, { ...OPTIONS, module: ':..:..:elsewhere' });
    expect(said.map((n) => n.status)).toEqual(['info']);
    expect(said[0]!.message).toContain('is not a folder of the repository');
  });
});

describe('the install says the same as next lines, and refuses nothing for them', () => {
  const next = async (root: string) => (await androidInstallSteps(context(root), KIT_DIR)).flatMap((s) => (s.kind === 'set-platform-config' ? (s.next ?? []) : []));

  it('an app with neither gets both messages; one with both gets none', async () => {
    const root = copyFixture();
    edit(root, BUILD, (t) => t.replace(M3, ''));
    const steps = await next(root); // it applies the kit's plugin itself, so the module will compile the generated file
    edit(root, BUILD, wired);
    const said = (await notes(root)).map((n) => n.message);
    expect(said).toHaveLength(2);
    expect(steps).toEqual(expect.arrayContaining(said));
    const fine = copyFixture();
    withRtl(fine);
    expect((await next(fine)).filter((l) => /supportsRtl|material3/.test(l))).toEqual([]);
  });

  it('a main manifest that is a link is not a refusal: the install never edits that file', async () => {
    const root = copyFixture();
    rmSync(path.join(root, MANIFEST));
    link(root, MANIFEST, '../../build.gradle.kts');
    expect((await next(root)).filter((l) => /could not tell whether :app mirrors/.test(l))).toHaveLength(1);
  });
});

it('reading them writes nothing', async () => {
  const root = copyFixture();
  const list = () => readdirSync(root, { recursive: true }).sort();
  const before = list();
  await notes(root);
  expect(list()).toEqual(before);
});
