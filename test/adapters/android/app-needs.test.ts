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
  it('an app without it: a problem that names the file, the attribute to add, what was read and what was not', async () => {
    expect(await rtl(copyFixture())).toEqual([
      {
        status: 'problem',
        message:
          `${MANIFEST}: its <application> has no android:supportsRtl="true", so Android never mirrors this app's layout, and every right-to-left configuration of the rendered checks would show it left to right. ` +
          `Add \`android:supportsRtl="true"\` to that <application>. izzy-ds read the module's own manifests for debug (${MANIFEST}); a library's manifest is merged in only by a build and was not read.`,
      },
    ]);
  });

  it('every render matrix has a right-to-left direction, whatever the locales are, so the note depends on no setting', () => {
    const set = { brands: ['a'], appearances: ['light'], defaultPermutation: { brand: 'a', appearance: 'light' }, permutations: [] };
    const matrix = buildRenderMatrix(set, androidProjectConfig(), { prAppearances: ['light'], appearanceMode: { light: 'light' } } as never);
    expect(matrix.configs.some((c) => c.config.direction === 'rtl' && c.tiers.includes('pr'))).toBe(true);
  });

  it('"true" in the main manifest, or in the debug one, is enough', async () => {
    const main = copyFixture();
    withRtl(main);
    expect(await rtl(main)).toEqual([]);
    const debug = copyFixture();
    write(debug, DEBUG_MANIFEST, debugManifest('android:supportsRtl="true"'));
    expect(await rtl(debug)).toEqual([]);
  });

  it('the attribute is read by its namespace, and one in a comment is not there', async () => {
    const other = copyFixture();
    edit(other, MANIFEST, (t) => t.replaceAll('android:', 'a:').replace('xmlns:android', 'xmlns:a').replace('<application', '<application a:supportsRtl="true"'));
    expect(await rtl(other)).toEqual([]);
    const comment = copyFixture();
    edit(comment, MANIFEST, (t) => t.replace('<application', '<!-- android:supportsRtl="true" -->\n    <application'));
    expect((await rtl(comment)).map((n) => n.status)).toEqual(['problem']);
  });

  it('"false" is a problem at its line, and the debug manifest decides over the main one', async () => {
    const root = copyFixture();
    withRtl(root, 'false');
    const [said] = await rtl(root);
    expect(said).toMatchObject({ status: 'problem' });
    expect(said!.message).toContain(`${MANIFEST}, line 4: its <application> sets android:supportsRtl="false"`);
    expect(said!.message).toContain('Write `android:supportsRtl="true"` there');
    const both = copyFixture();
    withRtl(both);
    write(both, DEBUG_MANIFEST, debugManifest('android:supportsRtl="false" tools:replace="android:supportsRtl"'));
    expect((await rtl(both))[0]!.message).toContain(`${DEBUG_MANIFEST}, line 2: `);
  });

  it("a flavour's variant reads the flavour's manifests too, and names what it read", async () => {
    const options = { ...OPTIONS, variant: 'freeDebug' };
    const root = copyFixture();
    expect((await rtl(root, options))[0]!.message).toContain('manifests for freeDebug');
    write(root, 'android/app/src/free/AndroidManifest.xml', debugManifest('android:supportsRtl="true"'));
    expect(await rtl(root, options)).toEqual([]);
    expect((await rtl(root))[0]!.status).toBe('problem');
  });

  it.each([
    ['a resource', (r: string) => withRtl(r, '@bool/rtl'), /android:supportsRtl="@bool\/rtl"/],
    ['a placeholder', (r: string) => withRtl(r, '${rtl}'), /android:supportsRtl="\$\{rtl\}"/],
    ['tools:remove in the debug manifest', (r: string) => { withRtl(r); write(r, DEBUG_MANIFEST, debugManifest('tools:remove="android:supportsRtl"')); }, /tools:remove/],
    ['tools:node replace in the debug manifest', (r: string) => { withRtl(r); write(r, DEBUG_MANIFEST, debugManifest('tools:node="replace"')); }, /tools:node/],
    ['a manifest that is not XML', (r: string) => write(r, MANIFEST, '<manifest'), /can't be read as XML/],
    ['a manifest that is a link', (r: string) => { rmSync(path.join(r, MANIFEST)); link(r, MANIFEST, '../../build.gradle.kts'); }, /is a link/],
    ['no manifest', (r: string) => rmSync(path.join(r, MANIFEST)), /there is none/],
    ['a source set with a manifest elsewhere', (r: string) => edit(r, BUILD, (t) => t.replace('    buildFeatures {', '    sourceSets { getByName("main") { manifest.srcFile("other.xml") } }\n    buildFeatures {')), /build\.gradle\.kts, line \d+ sets where a manifest is/],
    ['a flavour of a combined variant that has it', (r: string) => write(r, 'android/app/src/free/AndroidManifest.xml', debugManifest('android:supportsRtl="true"')), /src\/free\/AndroidManifest\.xml/, { ...OPTIONS, variant: 'freeStagingDebug' }],
  ] as [string, (r: string) => void, RegExp, Record<string, unknown>?][])('%s: it could not tell, says why, and refuses nothing', async (_n, change, why, options) => {
    const root = copyFixture();
    change(root);
    const said = await rtl(root, options);
    expect(said.map((n) => n.status)).toEqual(['info']);
    expect(said[0]!.message).toMatch(/^could not tell whether :app mirrors its layout right to left/);
    expect(said[0]!.message).toMatch(why);
    expect(said[0]!.message).toContain('add `android:supportsRtl="true"`');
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
