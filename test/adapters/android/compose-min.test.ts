// The Compose version the kit's test sources need (issue #211), read without a build. Every project is the Compose example,
// or a copy of a fixture app whose Compose version the test changes: test input. The versions are Google's own: Compose BOM
// 2026.03.01 has ui-test 1.10.6, and 2026.04.01 has 1.11.0.
import { cpSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { androidSetupNotes } from '../../../src/adapters/android/app-needs.js';
import { androidInstallSteps } from '../../../src/adapters/android/install.js';
import { AGP_MIN, COMPOSE_MIN } from '../../../src/adapters/android/install-project.js';
import { loadConfig } from '../../../src/core/config.js';
import { packageRoot } from '../../../src/core/package-root.js';
import { androidProjectConfig, applyFileSteps, context, copyFixture, edit, GROOVY_FIXTURE, KIT_DIR, tempDir, write } from './install-helpers.js';

const BUILD = 'android/app/build.gradle.kts';
const GROOVY_BUILD = 'android/app/build.gradle';
const TOML = 'android/gradle/libs.versions.toml';
const APP_BOM = '    implementation(platform(libs.androidx.compose.bom))\n';
const TEST_BOM = '    androidTestImplementation(platform(libs.androidx.compose.bom))\n';
const BOM_LINE = APP_BOM + TEST_BOM; // both, as an installed app has them
const UNIT = '`./gradlew :app:dependencyInsight --configuration debugUnitTestCompileClasspath --dependency ui-test-junit4 -Pizzyds.run=check`';
const INSTRUMENTED = '`./gradlew :app:dependencyInsight --configuration debugAndroidTestRuntimeClasspath --dependency ui-test-junit4 -Pandroid.testInstrumentationRunnerArguments.izzyds.run=check`';
const OPTIONS = { gradleRoot: 'android', module: ':app', variant: 'debug' };

const wire = (root: string, file = BUILD) => edit(root, file, (t) => t.replace('plugins {\n', `plugins {\n    ${file === BUILD ? 'id("agency.izzy.ds.android")' : "id 'agency.izzy.ds.android'"}\n`));
const wired = (from?: string): string => {
  const root = copyFixture(from);
  const file = from === GROOVY_FIXTURE ? GROOVY_BUILD : BUILD;
  wire(root, file);
  edit(root, file, (t) => (file === BUILD ? t.replace(APP_BOM, BOM_LINE) : t.replace(/( {4})implementation (platform.*\n)/, '$1implementation $2$1androidTestImplementation $2')));
  write(root, 'android/gradlew', '#!/bin/sh\n'); // test input: only its presence is read
  return root;
};
const bom = (root: string, version: string) => edit(root, TOML, (t) => t.replace(/composeBom = ".*"/, `composeBom = "${version}"`));
// `line` in place of both BOM lines: what the app's tests have of Compose is what it says
const dependency = (root: string, line: string) => edit(root, BUILD, (t) => t.replace(BOM_LINE, line));
// the same declaration for the app and for the instrumented tests
const both = (line: string) => line + line.replace(/( +)implementation\(/g, '$1androidTestImplementation(').replace(/ +val .*\n/, '');
const compose = async (root: string, options: Record<string, unknown> = OPTIONS) => (await androidSetupNotes(root, androidProjectConfig(options))).filter((n) => /ui-test-junit4/.test(n.message));
const next = async (root: string) => (await androidInstallSteps(context(root), KIT_DIR)).flatMap((s) => (s.kind === 'set-platform-config' ? (s.next ?? []) : [])).filter((l) => /ui-test-junit4/.test(l));
const NO_V2 = "with an older one the kit's own test files do not compile (`Unresolved reference 'v2'`)";
const NEED = 'androidx.compose.ui:ui-test-junit4 1.11.0 or later, which the Compose BOM (androidx.compose:compose-bom) has from 2026.04.01 on';

describe("the example's own files, with another Compose BOM", () => {
  const example = (version: string) => {
    const root = tempDir();
    for (const f of ['.izzy-ds/config.json', 'android/settings.gradle.kts', 'android/build.gradle.kts', BUILD, TOML, 'android/gradlew', 'android/app/src/main/AndroidManifest.xml']) cpSync(path.join(packageRoot(), 'examples/izzy', f), path.join(root, f));
    if (version !== '2026.09.00') bom(root, version);
    return root;
  };
  const said = async (root: string) => androidSetupNotes(root, await loadConfig(path.join(packageRoot(), 'examples/izzy')));

  it.each(['2026.09.00', '2026.04.01', '2026.12.00', '2027.01.00'])('%s is enough: nothing to say', async (version) => {
    expect(await said(example(version))).toEqual([]);
  });

  it.each(['2026.03.01', '2025.12.01'])('%s is too old: the file, the line, the version, the minimum and the change', async (version) => {
    const line = readFileSync(path.join(packageRoot(), 'examples/izzy', TOML), 'utf8').split('\n').findIndex((l) => l.startsWith('composeBom')) + 1;
    const [note, ...rest] = await said(example(version));
    expect(rest).toEqual([]);
    expect(note!.status).toBe('info');
    expect(note!.message).toContain(`${TOML}, line ${line} sets androidx.compose:compose-bom to ${version} (taken at ${BUILD}, line `);
    expect(note!.message.match(/ sets /g)).toHaveLength(1); // the app's BOM and the instrumented tests' are one version line
    expect(note!.message).toContain(`and for :app's unit and instrumented tests the kit needs ${NEED}: ${NO_V2}. Change ${version} to 2026.04.01 or later in ${TOML}, line ${line}. `);
    expect(note!.message).toContain('only when another dependency of :app brings a newer Compose UI');
  });
});

describe('versions izzy-ds can read', () => {
  it.each([
    ['a BOM written in the build file', '    implementation(platform("androidx.compose:compose-bom:2026.03.01"))\n', '2026.03.01 to 2026.04.01'],
    ['an enforced BOM', '    implementation(enforcedPlatform("androidx.compose:compose-bom:2026.03.01"))\n', '2026.03.01 to 2026.04.01'],
    ["the documentation's form, a BOM in a value", '    val composeBom = platform("androidx.compose:compose-bom:2026.03.01")\n    implementation(composeBom)\n', '2026.03.01 to 2026.04.01'],
    ['a BOM on debugImplementation', '    debugImplementation(platform("androidx.compose:compose-bom:2026.03.01"))\n', '2026.03.01 to 2026.04.01'],
    ['a BOM through add', '    add("implementation", platform("androidx.compose:compose-bom:2026.03.01"))\n', '2026.03.01 to 2026.04.01'],
    ['ui-test given directly', '    testImplementation("androidx.compose.ui:ui-test-junit4:1.10.6")\n    androidTestImplementation("androidx.compose.ui:ui-test-junit4:1.10.6")\n', '1.10.6 to 1.11.0'],
    ['Compose UI given directly', '    implementation("androidx.compose.ui:ui:1.10.6")\n', '1.10.6 to 1.11.0'],
  ])('%s, too old: the line to change', async (_n, line, change) => {
    const root = wired();
    dependency(root, both(line));
    const said = await compose(root);
    expect(said).toHaveLength(1);
    expect(said[0]!.message).toContain(`Change ${change} or later in ${BUILD}, line `);
  });

  it.each([
    ['a BOM written in the build file', '    implementation(platform("androidx.compose:compose-bom:2026.04.01"))\n'],
    ["the documentation's form, a BOM in a value", '    val composeBom = platform(libs.androidx.compose.bom)\n    implementation(composeBom)\n'],
    ['a BOM on api', '    api(platform(libs.androidx.compose.bom))\n'],
    ['dependencies.platform', '    implementation(dependencies.platform(libs.androidx.compose.bom))\n'],
    ['an old BOM under a newer Compose UI, which decides ui-test', '    implementation(platform("androidx.compose:compose-bom:2026.03.01"))\n    implementation("androidx.compose.ui:ui:1.11.0")\n'],
    ['an old BOM under a newer ui-test on both kinds of test', '    implementation(platform("androidx.compose:compose-bom:2026.03.01"))\n    testImplementation("androidx.compose.ui:ui-test-junit4:1.12.1")\n    androidTestImplementation("androidx.compose.ui:ui-test-junit4:1.12.1")\n'],
    ['the alpha BOM of a later date', '    implementation(platform("androidx.compose:compose-bom-alpha:2026.05.00"))\n'],
  ])('%s, enough: nothing to say', async (_n, line) => {
    const root = wired();
    dependency(root, `${line}${/androidTest/.test(line) ? '' : TEST_BOM}`);
    expect(await compose(root)).toEqual([]);
  });

  it('a bundle of the catalog that holds a newer Compose UI is enough', async () => {
    const root = wired();
    bom(root, '2026.03.01');
    edit(root, TOML, (t) => t.replace('[plugins]', 'ui-new = "androidx.compose.ui:ui:1.11.0"\n\n[bundles]\ncompose-ui = ["ui-new"]\n\n[plugins]'));
    dependency(root, `${BOM_LINE}    implementation(libs.bundles.compose.ui)\n`);
    expect(await compose(root)).toEqual([]);
  });

  it("a flavour's own configuration counts for its variant", async () => {
    const root = wired();
    dependency(root, `    freeImplementation(platform("androidx.compose:compose-bom:2026.09.00"))\n${TEST_BOM}`);
    expect(await compose(root, { ...OPTIONS, variant: 'freeDebug' })).toEqual([]);
    expect((await compose(root))[0]!.message).toMatch(/^could not tell .*on freeImplementation, which izzy-ds cannot tell reaches these tests/);
  });

  it('a Groovy build file', async () => {
    const root = wired(GROOVY_FIXTURE);
    expect(await compose(root)).toEqual([]);
    edit(root, GROOVY_BUILD, (t) => t.replaceAll('2026.09.00', '2026.03.01'));
    expect((await compose(root))[0]!.message).toContain(`Change 2026.03.01 to 2026.04.01 or later in ${GROOVY_BUILD}, line `);
  });

  it('one version line taken twice is one line to change; two lines are two', async () => {
    const root = wired();
    bom(root, '2026.03.01');
    expect((await compose(root))[0]!.message.match(/Change .*?\. /)![0]).toMatch(/^Change 2026\.03\.01 to 2026\.04\.01 or later in android\/gradle\/libs\.versions\.toml, line \d+\. $/);
    edit(root, BUILD, (t) => t.replace('androidTestImplementation(platform(libs.androidx.compose.bom))', 'androidTestImplementation(platform("androidx.compose:compose-bom:2025.12.01"))'));
    expect((await compose(root))[0]!.message).toMatch(/Change 2026\.03\.01 to .*libs\.versions\.toml, line \d+, and 2025\.12\.01 to 2026\.04\.01 or later in android\/app\/build\.gradle\.kts, line \d+\. /);
  });
});

describe('what only a build tells: could not tell, as information', () => {
  it.each([
    ['a version in a property', '    implementation(platform("androidx.compose:compose-bom:$composeVersion"))\n', /androidx\.compose:compose-bom, whose version izzy-ds cannot read/],
    ['a dynamic version', '    implementation(platform("androidx.compose:compose-bom:2026.+"))\n', /androidx\.compose:compose-bom 2026\.\+/],
    ['a pre-release of the minimum', '    implementation("androidx.compose.ui:ui:1.11.0-beta01")\n', /androidx\.compose\.ui:ui 1\.11\.0-beta01/],
    ['the alpha BOM of an earlier date, which had ui-test 1.11.0-beta02', '    implementation(platform("androidx.compose:compose-bom-alpha:2026.03.01"))\n', /compose-bom-alpha 2026\.03\.01/],
    ['a platform of another catalog', '    implementation(platform(androidx.compose.bom))\n', /platform\(androidx\.compose\.bom\), which izzy-ds cannot resolve and may be a Compose BOM/],
    ['no BOM in the module, one in the catalog', '', /found no Compose BOM .*libs\.versions\.toml, line \d+ has the Compose BOM 2026\.09\.00, and nothing izzy-ds read gives it to :app/],
  ])('%s', async (_n, line, says) => {
    const root = wired();
    dependency(root, both(line));
    const said = line === '' ? (await next(root)).map((message) => ({ status: 'info', message })) : await compose(root);
    expect(said).toHaveLength(1);
    expect(said[0]!.status).toBe('info');
    expect(said[0]!.message).toMatch(/^could not tell whether :app's unit and instrumented tests have the Compose the kit needs/);
    expect(said[0]!.message).toMatch(says);
    expect(said[0]!.message).toContain(`run ${UNIT} and ${INSTRUMENTED} in android`);
  });

  it('a rich version in the catalog', async () => {
    const root = wired();
    edit(root, TOML, (t) => t.replace(/composeBom = ".*"/, 'composeBom = { strictly = "2026.03.01" }'));
    expect((await compose(root))[0]!.message).toMatch(/sets androidx\.compose:compose-bom to 2026\.03\.01 strictly .*Change 2026\.03\.01 to 2026\.04\.01 or later/);
    edit(root, TOML, (t) => t.replace('strictly', 'prefer'));
    expect((await compose(root))[0]!.message).toMatch(/^could not tell .*androidx\.compose:compose-bom, whose version izzy-ds cannot read/);
  });

  it('a catalog the settings replace: it says why the catalog was not read', async () => {
    const root = wired();
    edit(root, 'android/settings.gradle.kts', (t) => `${t}\ndependencyResolutionManagement {\n    versionCatalogs {\n        create("libs") {\n            from(files("other.toml"))\n        }\n    }\n}\n`);
    expect((await compose(root))[0]!.message).toMatch(/^could not tell .*creates or imports a version catalog named libs/);
  });

  it("another library's BOM is no Compose BOM", async () => {
    const root = wired();
    dependency(root, `${BOM_LINE}    implementation(platform("com.google.firebase:firebase-bom:34.0.0"))\n`);
    expect(await compose(root)).toEqual([]);
    bom(root, '2026.03.01');
    expect((await compose(root))[0]!.message).toMatch(/^android\/gradle\/libs\.versions\.toml, line \d+ sets /);
  });
});

describe('where it is said', () => {
  it("a module without the kit's plugin compiles none of the kit's files: nothing to say", async () => {
    const root = copyFixture();
    bom(root, '2026.03.01');
    expect(await compose(root)).toEqual([]);
  });

  it('the install refuses nothing for it, and says the same next line as doctor, before any build', async () => {
    const root = copyFixture();
    bom(root, '2026.03.01');
    write(root, 'android/gradlew', '#!/bin/sh\n');
    const steps = await androidInstallSteps(context(root), KIT_DIR);
    const lines = await next(root);
    expect(lines).toHaveLength(1);
    applyFileSteps(root, steps); // a next line is read after the apply: its line numbers are those of the files then
    expect(lines).toEqual((await compose(root)).map((n) => n.message));
    expect(await next(copyFixture())).toEqual([]);
  });

  it('a module whose files cannot be read: the one line names this too', async () => {
    const root = wired();
    write(root, BUILD, 'plugins {\n');
    expect((await compose(root)).map((n) => n.message)).toEqual([expect.stringContaining('ui-test-junit4 1.11.0 or later')]);
  });

  it.each(['skills/izzy-ds/playbooks/init.md', 'skills/izzy-ds/playbooks/adopt.md', 'README.md', 'docs/design/2026-10-26-izzy-ds-design.md'])('%s names the minimums the code checks', (file) => {
    const text = readFileSync(path.join(packageRoot(), file), 'utf8');
    expect(text).toContain(`Compose BOM ${COMPOSE_MIN.bom}`);
    expect(text).toContain(`Compose UI ${COMPOSE_MIN.uiTest}`);
    // the skill names no build tool, so no step runs one by hand (test/repo/skill.test.ts)
    if (!file.startsWith('docs/')) expect(text).toContain(`${file === 'README.md' ? 'Android Gradle plugin' : 'Android plugin'} ${AGP_MIN}`);
  });
});

// What Gradle 9.7.1 and the Android Gradle plugin 9.4.1 resolved for each of these, on the example with the kit's two runs
// on, is the reason for the verdict beside it (review 1 of #217). O is the BOM 2026.03.01, N is 2026.04.01.
const O = '"androidx.compose:compose-bom:2026.03.01"';
const N = '"androidx.compose:compose-bom:2026.04.01"';
const UI_TEST = 'androidx.compose.ui:ui-test-junit4';
const lines = (...l: string[]) => l.map((x) => `    ${x}\n`).join('');
const saidFor = async (declared: string, options?: Record<string, unknown>) => {
  const root = wired();
  dependency(root, declared);
  return (await compose(root, options)).map((n) => n.message);
};

describe('the unit tests and the instrumented tests are judged apart (finding 1)', () => {
  it("the app's BOM versions nothing on the instrumented tests' runtime classpath: the line to add, for those tests only", async () => {
    const said = await saidFor(lines(`implementation(platform(${N}))`));
    expect(said).toHaveLength(1);
    expect(said[0]).toContain("nothing izzy-ds read gives :app's instrumented tests a version of androidx.compose.ui:ui-test-junit4");
    expect(said[0]).toContain("`androidTestImplementation(platform(<the app's Compose BOM>))`");
    expect(said[0]).toContain(INSTRUMENTED);
    expect(said[0]).not.toContain(UNIT);
  });

  it('the install counts the BOM its own plan puts on androidTestImplementation', async () => {
    const root = copyFixture();
    expect(await next(root)).toEqual([]);
  });

  it('a newer BOM on testImplementation helps the unit tests alone', async () => {
    const said = await saidFor(lines(`implementation(platform(${O}))`, `testImplementation(platform(${N}))`, `androidTestImplementation(platform(${O}))`));
    expect(said).toHaveLength(1);
    expect(said[0]).toContain("for :app's instrumented tests");
    expect(said[0]).not.toContain(UNIT);
  });

  it.each([
    ['an older BOM on the instrumented tests, under the newer one of the app (ui-test 1.11.0)', lines(`implementation(platform(${N}))`, `androidTestImplementation(platform(${O}))`)],
    ['an older constraint there', lines(`implementation(platform(${N}))`, `constraints { androidTestImplementation("${UI_TEST}:1.10.6") }`)],
  ])('%s: nothing to say', async (_n, declared) => {
    expect(await saidFor(declared)).toEqual([]);
  });

  it("a newer BOM on the instrumented tests against the app's older one, which the plugin pins there: Gradle resolves neither", async () => {
    const said = await saidFor(lines(`implementation(platform(${O}))`, `testImplementation(platform(${N}))`, `androidTestImplementation(platform(${N}))`));
    expect(said).toHaveLength(1);
    expect(said[0]).toContain('to 2026.03.01');
    expect(said[0]).toContain('to 2026.04.01');
    expect(said[0]).toContain('disagree');
    expect(said[0]).toContain(INSTRUMENTED);
  });
});

describe('an enforced platform or a strict pin is never silenced by a newer request (finding 2)', () => {
  const OLD_AND_NEW = lines(`implementation(platform(${N}))`, `androidTestImplementation(platform(${N}))`);
  it.each([
    ['an enforced old BOM and a newer ui (ui-test 1.10.6)', lines(`implementation(enforcedPlatform(${O}))`, 'implementation("androidx.compose.ui:ui:1.11.0")', `androidTestImplementation(enforcedPlatform(${O}))`)],
    ['a new BOM and a strict pin in a version block (ui-test 1.10.6)', `${OLD_AND_NEW}${lines(`testImplementation("${UI_TEST}") { version { strictly("1.10.6") } }`)}`],
    ['a new BOM and a strict pin written !!', `${OLD_AND_NEW}${lines(`testImplementation("${UI_TEST}:1.10.6!!")`)}`],
    ['a new BOM and a strict pin in a constraint', `${OLD_AND_NEW}${lines(`constraints { testImplementation("${UI_TEST}") { version { strictly("1.10.6") } } }`)}`],
    ['a new BOM and a strict pin izzy-ds cannot read', `${OLD_AND_NEW}${lines(`testImplementation("${UI_TEST}") { version { strictly(pinned) } }`)}`],
  ])('%s: both declarations, and the classpath to look at', async (_n, declared) => {
    const said = await saidFor(declared);
    expect(said.length).toBeGreaterThan(0);
    expect(said[0]).toMatch(/strict/);
    expect(said[0]).toContain('disagree');
    expect(said[0]).toContain(UNIT);
  });

  it('a strict version of the catalog, under a newer request', async () => {
    const root = wired();
    edit(root, TOML, (t) => t.replace(/composeBom = ".*"/, 'composeBom = { strictly = "2026.03.01" }'));
    dependency(root, `${BOM_LINE}    implementation("androidx.compose.ui:ui:1.11.0")\n`);
    expect((await compose(root))[0]!.message).toMatch(/to 2026\.03\.01 strictly.*disagree/);
  });

  it('an enforced BOM that is new enough is enough', async () => {
    expect(await saidFor(lines(`implementation(enforcedPlatform(${N}))`, `testImplementation(platform(${O}))`, `androidTestImplementation(platform(${N}))`))).toEqual([]);
  });
});

describe('only what reaches the selected variant counts (finding 3)', () => {
  const FLAVOURS = '    flavorDimensions += "tier"\n    productFlavors {\n        create("free") { dimension = "tier" }\n        create("paid") { dimension = "tier" }\n    }\n';
  const FREE = { ...OPTIONS, variant: 'freeDebug' };
  const flavoured = async (declared: string, options = FREE) => {
    const root = wired();
    edit(root, BUILD, (t) => t.replace('    buildFeatures {', `${FLAVOURS}    buildFeatures {`));
    dependency(root, declared);
    return (await compose(root, options)).map((n) => n.message);
  };

  it.each(['paidImplementation', 'freeReleaseImplementation', 'releaseImplementation', 'paidDebugImplementation'])('%s is not of freeDebug: neither a line to change, nor enough', async (on) => {
    expect(await flavoured(lines(`implementation(platform(${N}))`, `${on}(platform(${O}))`, `androidTestImplementation(platform(${N}))`))).toEqual([]);
    const said = await flavoured(lines(`implementation(platform(${O}))`, `${on}(platform(${N}))`, `androidTestImplementation(platform(${O}))`));
    expect(said).toHaveLength(1);
    expect(said[0]).toContain('Change 2026.03.01 to 2026.04.01 or later');
    expect(said[0]).not.toContain('sets androidx.compose:compose-bom to 2026.04.01');
  });

  it("the variant's own test configurations are read", async () => {
    expect(await flavoured(lines(`"testFreeDebugImplementation"(platform(${N}))`, `freeImplementation(platform(${N}))`, `"androidTestFreeDebugImplementation"(platform(${N}))`))).toEqual([]);
    const said = await flavoured(lines(`implementation(platform(${O}))`, `"testFreeDebugImplementation"(platform(${N}))`, `"androidTestFreeImplementation"(platform(${O}))`));
    expect(said).toHaveLength(1);
    expect(said[0]).toContain("for :app's instrumented tests");
    expect(said[0]).toContain('--configuration freeDebugAndroidTestRuntimeClasspath');
  });

  it('a flavour of a combined variant cannot be told: no line to change', async () => {
    const said = await flavoured(lines(`freeImplementation(platform(${O}))`, `androidTestImplementation(platform(${O}))`), { ...OPTIONS, variant: 'freeStagingDebug' });
    expect(said[0]).toMatch(/^could not tell /);
    expect(said[0]).not.toContain('Change ');
  });

  it("a variant option that is no variant's name", async () => {
    expect((await compose(wired(), { ...OPTIONS, variant: 'x; y' }))[0]!.message).toMatch(/^could not tell .*platforms\.android\.options\.variant "x; y" is not a variant's name/);
  });
});

describe('constraints (finding 4)', () => {
  it('a newer constraint is a request like another (ui-test 1.11.0)', async () => {
    expect(await saidFor(lines(`implementation(platform(${O}))`, `androidTestImplementation(platform(${O}))`, `constraints {\n        implementation("${UI_TEST}:1.11.0")\n    }`))).toEqual([]);
  });

  it.each(['implementation(other.compose.ui)', 'implementation("$composeUi:1.11.0")', 'implementation(composeUi)'])('%s, which izzy-ds cannot read, leaves no line to change', async (constraint) => {
    const said = await saidFor(lines(`implementation(platform(${O}))`, `androidTestImplementation(platform(${O}))`, `constraints { ${constraint} }`));
    expect(said[0]).toMatch(/^could not tell .*a constraint izzy-ds cannot read/);
    expect(said[0]).not.toContain('Change ');
  });

  it("another library's constraint changes nothing", async () => {
    const said = await saidFor(lines(`implementation(platform(${O}))`, `androidTestImplementation(platform(${O}))`, 'constraints { implementation("com.squareup.okio:okio:3.9.0") }'));
    expect(said[0]).toContain('Change 2026.03.01 to 2026.04.01');
  });
});

it.each([
  ['a classifier and an extension', '"androidx.compose.ui:ui-android:1.11.0:sources@jar"'],
  ['an extension', '"androidx.compose.ui:ui-android:1.11.0@aar"'],
  ['an artifact block', '"androidx.compose.ui:ui:1.11.0") { artifact { type = "pom" } }; println("x"'],
  ['no transitive dependencies', '"androidx.compose.ui:ui:1.11.0") { isTransitive = false }; println("x"'],
])('%s in the declaration is no evidence of a version (finding 5)', async (_n, what) => {
  const said = await saidFor(lines(`implementation(platform(${O}))`, `androidTestImplementation(platform(${O}))`, `implementation(${what})`));
  expect(said[0]).toMatch(/^could not tell .*only an artifact/);
});

it('a declaration in a form izzy-ds does not read leaves no line to change', async () => {
  const said = await saidFor(lines(`implementation(platform(${O}))`, `androidTestImplementation(platform(${O}))`, 'implementation(group = "androidx.compose.ui", name = "ui", version = "1.11.0")'));
  expect(said[0]).toMatch(/^could not tell /);
});

// docs.gradle.org, "Declaring Versions and Ranges", version ordering: "Extra Numeric Part: A version with an additional
// numeric part is higher, even if it's zero: `1.1 < 1.1.0`." So 1.11 is below 1.11.0; Google publishes no such version.
describe('a verdict needs a whole version (finding 8)', () => {
  it.each(['1.11', '1', '1.11.0.1', '01.11.0', '1.11.0-rc01', '1.+', '[1.11.0,)'])('ui %s: could not tell', async (version) => {
    expect((await saidFor(both(lines(`implementation("androidx.compose.ui:ui:${version}")`))))[0]).toMatch(/^could not tell /);
  });
  it.each(['2026.4.1', '2026.04', '2026.04.01.1', '26.04.01'])('BOM %s: could not tell', async (version) => {
    expect((await saidFor(both(lines(`implementation(platform("androidx.compose:compose-bom:${version}"))`))))[0]).toMatch(/^could not tell /);
  });
  it.each(['1.11.0', '1.11.4', '1.12.0-alpha01', '2.0.0'])('ui %s is enough', async (version) => {
    expect(await saidFor(both(lines(`implementation("androidx.compose.ui:ui:${version}")`)))).toEqual([]);
  });
});

describe('where izzy-ds found nothing to read (finding 10)', () => {
  const nothing = () => {
    const root = wired();
    dependency(root, '');
    return root;
  };
  it('doctor says one short sentence, the command first', async () => {
    expect((await compose(nothing())).map((n) => n.message)).toEqual([
      `run ${UNIT} and ${INSTRUMENTED} in android, and check that each shows ${UI_TEST} 1.11.0 or later (Compose BOM 2026.04.01 or later): izzy-ds found no Compose version in ${BUILD}.`,
    ]);
  });
  it('the install says what it read', async () => {
    const [said] = await next(nothing());
    expect(said).toMatch(/^could not tell .*found no Compose BOM .*libs\.versions\.toml, line \d+ has the Compose BOM 2026\.09\.00/);
  });
  it('without a wrapper the command is gradle', async () => {
    const root = nothing();
    rmSync(path.join(root, 'android/gradlew'));
    expect((await compose(root))[0]!.message).toMatch(/^run `gradle :app:dependencyInsight /);
  });
});
