// What an app needs for the kit's right-to-left renders (issue #170) and the generated Material theme (issue #161), read
// without a build. Every project is the Compose example, or a copy of a fixture app edited by the test: test input.
import { readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { androidSetupNotes, material3Note } from '../../../src/adapters/android/app-needs.js';
import { lexGradle } from '../../../src/adapters/android/gradle-script.js';
import { androidInstallSteps } from '../../../src/adapters/android/install.js';
import { buildRenderMatrix } from '../../../src/adapters/android/tokens/matrix.js';
import { loadConfig } from '../../../src/core/config.js';
import { packageRoot } from '../../../src/core/package-root.js';
import { androidProjectConfig, context, copyFixture, edit, GROOVY_FIXTURE, KIT_DIR, link, read, write } from './install-helpers.js';

const MANIFEST = 'android/app/src/main/AndroidManifest.xml';
const DEBUG_MANIFEST = 'android/app/src/debug/AndroidManifest.xml';
const BUILD = 'android/app/build.gradle.kts';
const M3 = '    implementation(libs.androidx.compose.material3)\n';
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
    ['tools:strict for the attribute', (r: string) => { withRtl(r, 'false'); edit(r, MANIFEST, (t) => t.replace('<application', '<application xmlns:tools="http://schemas.android.com/tools" tools:strict="android:supportsRtl"')); }, /tools:strict/],
    ['a tools:selector, which narrows the directives beside it', (r: string) => write(r, DEBUG_MANIFEST, debugManifest(`android:supportsRtl="true" ${REPLACE} tools:selector="com.example.lib"`)), /tools:selector/],
    ['a debug "true" over a main "false" that no directive settles (review)', (r: string) => { withRtl(r, 'false'); write(r, DEBUG_MANIFEST, debugManifest('android:supportsRtl="true"')); }, /src\/debug\/AndroidManifest\.xml, line 2 sets android:supportsRtl="true" and .*src\/main\/AndroidManifest\.xml, line 4 sets android:supportsRtl="false"/],
    ['a debug "false" over a main "true"', (r: string) => { withRtl(r); write(r, DEBUG_MANIFEST, debugManifest(`android:supportsRtl="false" ${REPLACE}`)); }, /src\/debug\/.* sets android:supportsRtl="false" and /],
    ['a manifest that is not XML', (r: string) => write(r, MANIFEST, '<manifest'), /can't be read as XML/],
    ['a second document element (review)', (r: string) => write(r, MANIFEST, '<manifest/><extra/>'), /is not one <manifest> element/],
    ['two <manifest> elements', (r: string) => write(r, MANIFEST, '<manifest/><manifest/>'), /is not one <manifest> element/],
    ['no manifest', (r: string) => rmSync(path.join(r, MANIFEST)), /there is none/],
    ['a source set with a manifest elsewhere', (r: string) => edit(r, BUILD, (t) => t.replace('    buildFeatures {', '    sourceSets { getByName("main") { manifest.srcFile("other.xml") } }\n    buildFeatures {')), /build\.gradle\.kts, line \d+ sets where a manifest is/],
    // the review's input: sources.gradle.kts sets android.sourceSets.getByName("main").manifest.srcFile("AppManifest.xml")
    ['an applied script, which may move the manifest that says "false"', (r: string) => { withRtl(r, 'false'); edit(r, BUILD, (t) => `${t}\napply(from = "sources.gradle.kts")\n`); }, /build\.gradle\.kts, line \d+ applies a script/],
    ['a library project (review)', (r: string) => edit(r, BUILD, (t) => t.replace('dependencies {\n', 'dependencies {\n    implementation(project(":design"))\n')), /a library's manifest, which only a build merges in, may/],
    ['a flavour of a combined variant that has it', (r: string) => write(r, FREE, debugManifest('android:supportsRtl="true"')), /src\/free\/AndroidManifest\.xml/, COMBINED],
    ['a flavour that replaces the main "false" (review)', (r: string) => { withRtl(r, 'false'); write(r, FREE, debugManifest(`android:supportsRtl="true" ${REPLACE}`)); }, /src\/free\/.* sets android:supportsRtl="true" and .*src\/main\//, COMBINED],
    ['two flavours that disagree', (r: string) => { write(r, FREE, debugManifest(`android:supportsRtl="true" ${REPLACE}`)); write(r, STAGING, debugManifest('android:supportsRtl="false"')); }, /src\/free\/.* and .*src\/staging\//, COMBINED],
  ] as [string, (r: string) => void, RegExp, Record<string, unknown>?][])('%s: it could not tell, says why, and refuses nothing', async (_n, change, why, options) => {
    const root = copyFixture();
    change(root);
    const said = await rtl(root, options);
    expect(said.map((n) => n.status)).toEqual(['info']);
    expect(said[0]!.message).toMatch(/^could not tell whether :app mirrors its layout right to left/);
    expect(said[0]!.message).toMatch(why);
    expect(said[0]!.message).toContain('write `android:supportsRtl="true"` on');
  });
});

describe('Material 3 (issue #161)', () => {
  const without = (from?: string): string => {
    const root = copyFixture(from);
    if (from === undefined) edit(root, BUILD, (t) => t.replace(M3, ''));
    else edit(root, 'android/app/build.gradle', (t) => t.replace("    implementation 'androidx.compose.material3:material3'\n", ''));
    return root;
  };
  // the dependencies block of the app without Material 3, with `line` in it
  const adding = (line: string): string => {
    const root = without();
    edit(root, BUILD, (t) => t.replace('dependencies {\n', `dependencies {\n    ${line}\n`));
    return root;
  };

  it('the fixture apps have it: by a catalog alias, and by coordinates in Groovy', async () => {
    expect(await m3(copyFixture())).toEqual([]);
    expect(await m3(copyFixture(GROOVY_FIXTURE))).toEqual([]);
  });

  it("an app without it: a problem with the line to add, by the catalog's own alias", async () => {
    expect(await m3(without())).toEqual([
      {
        status: 'problem',
        message:
          `${BUILD}: its implementation and api dependencies do not have androidx.compose.material3:material3, which the generated DsMaterialTheme.kt imports. The kit compiles that file into every variant of :app, so the app does not compile, unless another library happens to bring Material 3 in. ` +
          'Add `implementation(libs.androidx.compose.material3)` to its dependencies block.',
      },
    ]);
  });

  it('the line to add is in the dialect of the file, with a version where the app has no Compose BOM', async () => {
    expect((await m3(without(GROOVY_FIXTURE)))[0]!.message).toContain("Add `implementation 'androidx.compose.material3:material3'` to");
    const noAlias = without();
    edit(noAlias, 'android/gradle/libs.versions.toml', (t) => t.replace(/^androidx-compose-material3 = .*\n/m, ''));
    expect((await m3(noAlias))[0]!.message).toContain('Add `implementation("androidx.compose.material3:material3")` to');
    edit(noAlias, BUILD, (t) => t.replace('    implementation(platform(libs.androidx.compose.bom))\n', ''));
    expect((await m3(noAlias))[0]!.message).toContain('Add `implementation("androidx.compose.material3:material3:<version>")` to');
  });

  it("the kit's own fixture app, which has none: the message comes before the compile that fails (IzzyDsGeneratedLintTest)", () => {
    const file = 'build.gradle.kts';
    const text = read(path.join(KIT_DIR, 'src/test/fixtures/minimal-app'), file);
    const settings = read(path.join(KIT_DIR, 'src/test/fixtures/minimal-app'), 'settings.gradle.kts');
    const app = {
      module: ':', gradleRoot: '.', moduleDir: '.', moduleFile: file, moduleText: text, moduleTokens: lexGradle(text, 'kotlin'), variant: 'debug',
      settingsFile: 'settings.gradle.kts', settingsTokens: lexGradle(settings, 'kotlin'), scan: { files: [], otherBuilds: [], libs: null },
    };
    expect(material3Note(app)).toMatchObject({ status: 'problem', message: expect.stringContaining('Add `implementation("androidx.compose.material3:material3")`') });
  });

  it.each([
    ['implementation("androidx.compose.material3:material3:1.4.0")'],
    ['api("androidx.compose.material3:material3")'],
    ['implementation(group = "androidx.compose.material3", name = "material3")'],
    ['"implementation"("androidx.compose.material3:material3")'],
    ['implementation("androidx.compose.material3:material3") { isTransitive = true }'],
  ])('%s is Material 3', async (line) => {
    expect(await m3(adding(line))).toEqual([]);
  });

  it('a catalog bundle that holds it is Material 3', async () => {
    const root = adding('implementation(libs.bundles.compose)');
    edit(root, 'android/gradle/libs.versions.toml', (t) => `${t}\n[bundles]\ncompose = ["androidx-compose-ui", "androidx-compose-material3"]\n`);
    expect(await m3(root)).toEqual([]);
  });

  it.each([
    ['debugImplementation(libs.androidx.compose.material3)', 'debugImplementation'],
    ['compileOnly("androidx.compose.material3:material3")', 'compileOnly'],
  ])('%s is not enough: a problem that names where it is', async (line, where) => {
    const said = await m3(adding(line));
    expect(said.map((n) => n.status)).toEqual(['problem']);
    expect(said[0]!.message).toMatch(new RegExp(`It is on ${where} \\(line \\d+\\) only`));
  });

  it('a commented-out line and a test dependency are not Material 3 for the app', async () => {
    expect((await m3(adding('// implementation("androidx.compose.material3:material3")')))[0]!.status).toBe('problem');
    expect((await m3(adding('androidTestImplementation("androidx.compose.material3:material3")')))[0]!.status).toBe('problem');
  });

  it.each([
    ['a project dependency', 'implementation(project(":design"))', /line \d+ depends on a project/],
    ['a typesafe project accessor', 'implementation(projects.design)', /line \d+ depends on a project/],
    ['a variable', 'implementation(compose3)', /line \d+/],
    ['a library of another catalog', 'implementation(tools.material3)', /line \d+/],
    ['an alias the catalog does not have', 'implementation(libs.nothing.here)', /line \d+/],
    ['a function of the build', 'composeDependencies()', /line \d+/],
    ['a condition', 'if (hasProperty("m3")) implementation("androidx.compose.material3:material3")', /line \d+/],
    ['a flavour', '"freeImplementation"("androidx.compose.material3:material3")', /freeImplementation/],
    ['a library built on Material 3', 'implementation("androidx.compose.material3:material3-adaptive-navigation-suite")', /material3-adaptive-navigation-suite/],
  ])('%s: it could not tell, says why with the line, and refuses nothing', async (_n, line, why) => {
    const said = await m3(adding(line));
    expect(said.map((n) => n.status)).toEqual(['info']);
    expect(said[0]!.message).toMatch(/^could not tell whether :app has Material 3 \(androidx\.compose\.material3:material3\)/);
    expect(said[0]!.message).toMatch(why);
    expect(said[0]!.message).toContain('`implementation(libs.androidx.compose.material3)`');
  });

  it.each([
    ['a convention plugin', (r: string) => edit(r, BUILD, (t) => t.replace('plugins {\n', 'plugins {\n    id("example.android.compose")\n')), /applies example\.android\.compose/],
    ['a plugin alias it cannot resolve', (r: string) => edit(r, BUILD, (t) => t.replace('plugins {\n', 'plugins {\n    alias(libs.plugins.nothing)\n')), /applies libs\.plugins\.nothing/],
    ['a script applied from a file', (r: string) => edit(r, BUILD, (t) => `${t}\napply(from = "compose.gradle")\n`), /line \d+ applies/],
    ['another dependencies block', (r: string) => edit(r, BUILD, (t) => `${t}\nkotlin {\n    dependencies { implementation(libs.androidx.compose.ui) }\n}\n`), /line \d+/],
    ['the root build file adding dependencies', (r: string) => edit(r, 'android/build.gradle.kts', (t) => `${t}\nsubprojects {\n    dependencies { add("implementation", "a:b:1") }\n}\n`), /android\/build\.gradle\.kts, line \d+/],
  ])('%s: it could not tell', async (_n, change, why) => {
    const root = without();
    change(root);
    const said = await m3(root);
    expect(said.map((n) => n.status)).toEqual(['info']);
    expect(said[0]!.message).toMatch(why);
  });
});

describe('where the module itself cannot be read', () => {
  it.each([
    ['no settings file', (r: string) => rmSync(path.join(r, 'android/settings.gradle.kts')), /settings\.gradle/],
    ['settings that do not include the module', (r: string) => edit(r, 'android/settings.gradle.kts', (t) => t.replace('":app"', '":other"')), /does not include :app/],
    ['settings that move the module', (r: string) => edit(r, 'android/settings.gradle.kts', (t) => `${t}\nproject(":app").projectDir = file("elsewhere")\n`), /projectDir/],
    ['a build file izzy-ds cannot read', (r: string) => edit(r, BUILD, (t) => `${t}\n"""`), /build\.gradle\.kts/],
    ['no build file', (r: string) => rmSync(path.join(r, BUILD)), /build\.gradle/],
  ])('%s: one info line for both, and no throw', async (_n, change, why) => {
    const root = copyFixture();
    change(root);
    const said = await notes(root);
    expect(said.map((n) => n.status)).toEqual(['info']);
    expect(said[0]!.message).toMatch(/^could not tell whether :app mirrors its layout right to left \(android:supportsRtl\) or has Material 3/);
    expect(said[0]!.message).toMatch(why);
  });

  it('options the check itself refuses give no second line', async () => {
    expect(await notes(copyFixture(), { nonsense: true })).toEqual([]);
  });
});

describe('the install says the same as next lines, and refuses nothing for them', () => {
  const next = async (root: string) => (await androidInstallSteps(context(root), KIT_DIR)).flatMap((s) => (s.kind === 'set-platform-config' ? (s.next ?? []) : []));

  it('an app with neither gets both messages; one with both gets none', async () => {
    const root = copyFixture();
    edit(root, BUILD, (t) => t.replace(M3, ''));
    const said = (await notes(root)).map((n) => n.message);
    expect(said).toHaveLength(2);
    expect(await next(root)).toEqual(expect.arrayContaining(said));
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
