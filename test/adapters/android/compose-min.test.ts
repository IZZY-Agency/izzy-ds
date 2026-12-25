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
import { androidProjectConfig, applyFileSteps, context, copyFixture, edit, GROOVY_FIXTURE, KIT_DIR, read, tempDir, write } from './install-helpers.js';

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
    ['a version in a property', '    implementation(platform("androidx.compose:compose-bom:$composeVersion"))\n', /androidx\.compose:compose-bom, whose version izzy-ds cannot read as one plain version/],
    ['a dynamic version', '    implementation(platform("androidx.compose:compose-bom:2026.+"))\n', /androidx\.compose:compose-bom 2026\.\+/],
    ['a pre-release of the minimum', '    implementation("androidx.compose.ui:ui:1.11.0-beta01")\n', /androidx\.compose\.ui:ui 1\.11\.0-beta01/],
    ['the alpha BOM of an earlier date, which had ui-test 1.11.0-beta02', '    implementation(platform("androidx.compose:compose-bom-alpha:2026.03.01"))\n', /compose-bom-alpha 2026\.03\.01/],
    ['a platform of another catalog', '    implementation(platform(androidx.compose.bom))\n', /platform\(androidx\.compose\.bom\), which izzy-ds cannot read/],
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
    expect((await compose(root))[0]!.message).toMatch(/^could not tell .*androidx\.compose:compose-bom, whose version izzy-ds cannot read as one plain version/);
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

  it('with no app BOM to copy it names the minimum and the whole line (review 2, finding 7)', async () => {
    const said = await saidFor(lines('debugImplementation("androidx.compose.ui:ui:1.11.0")'));
    expect(said).toHaveLength(1);
    expect(said[0]).toContain('`androidTestImplementation(platform("androidx.compose:compose-bom:2026.04.01"))` or a later BOM');
    expect(said[0]).not.toContain("<the app's Compose BOM>");
  });
});

// The rule (review 2): silence only for a plain request that is new enough and nothing special beside it, a line to change
// only when every plain request is too old and nothing special is there, and "could not tell" for all else. Special is a
// constraint, a strict or rich version, an enforced platform, or what izzy-ds can't read. Beside each input is what Gradle
// 9.7.1 with the Android Gradle plugin 9.4.1 gave ui-test-junit4 on the unit and on the instrumented classpath: `new` 1.11.0,
// `old` 1.10.6, `fails` when it did not resolve there.
describe('what Gradle resolved, and what is said', () => {
  type Said = 'silence' | 'change' | 'add' | 'could not tell';
  const [app, unit, inst] = ['implementation', 'testImplementation', 'androidTestImplementation'];
  const bomOf = (on: string, v: string) => `${on}(platform(${v}))`;
  const enforced = (on: string, v: string) => `${on}(enforcedPlatform(${v}))`;
  const ui = (on: string, v: string) => `${on}("androidx.compose.ui:ui:${v}")`;
  const uiTest = (on: string, v: string) => `${on}("${UI_TEST}:${v}")`;
  const pin = (on: string, what: string) => `${on}("${what}") {\n        version {\n            strictly("1.10.6")\n        }\n    }`;
  const saidOf = (all: string[], kind: 'unit' | 'instrumented'): Said => {
    const mine = all.filter((m) => m.includes(kind === 'unit' ? UNIT : INSTRUMENTED));
    expect(mine.length).toBeLessThan(2);
    const [m] = mine;
    if (m === undefined) return 'silence';
    return m.startsWith('could not tell') ? 'could not tell' : m.includes('Change ') ? 'change' : 'add';
  };

  it.each([
    [[bomOf(app, N)], 'new silence', 'fails add'],
    [[bomOf(app, N), bomOf(inst, O)], 'new silence', 'new silence'],
    [[enforced(app, O), ui(app, '1.11.0'), enforced(inst, O), uiTest(inst, '1.11.0')], 'old could not tell', 'old could not tell'],
    [[bomOf(app, N), pin(unit, UI_TEST), bomOf(inst, N), uiTest(inst, '1.10.6!!')], 'old could not tell', 'old could not tell'],
    [[bomOf(app, O), bomOf(inst, O), `constraints { ${uiTest(app, '1.11.0')}; ${uiTest(inst, '1.11.0')} }`], 'new could not tell', 'new could not tell'],
    [[bomOf(app, O), `${app}("androidx.compose.ui:ui-android:1.11.0:sources@jar")`, bomOf(inst, O)], 'new could not tell', 'new could not tell'],
    [[bomOf(app, O), bomOf(inst, O), uiTest(inst, '1.11.0')], 'old change', 'new could not tell'],
    [[bomOf(app, O), ui(app, '1.11.0'), bomOf(inst, O)], 'new silence', 'new silence'],
    [[bomOf(app, N), enforced(inst, O)], 'new silence', 'fails could not tell'],
    [[enforced(app, N), bomOf(unit, O), bomOf(inst, N)], 'new could not tell', 'new could not tell'],
    [[bomOf(app, N), enforced(unit, O), bomOf(inst, N)], 'fails could not tell', 'new silence'],
    [[bomOf(app, O), bomOf(app, N), bomOf(inst, O), ui(inst, '1.11.0')], 'new silence', 'new silence'],
    [[bomOf(app, O), bomOf(inst, N)], 'old change', 'fails could not tell'],
    [[bomOf(app, O), bomOf(inst, O), ui(inst, '1.11.0')], 'old change', 'fails could not tell'],
    [[ui(app, '1.10.6'), uiTest(inst, '1.11.0'), uiTest(unit, '1.11.0')], 'new silence', 'new could not tell'],
    [[bomOf(app, O), bomOf(unit, N)], 'new silence', 'fails change'],
    [[bomOf(app, O), ui(unit, '1.11.0')], 'new silence', 'fails change'],
    [[bomOf(app, O), `constraints { ${ui(app, '1.11.0')} }`, bomOf(inst, O)], 'new could not tell', 'new could not tell'],
    [[bomOf(app, N), ui(inst, '1.10.6')], 'new silence', 'new silence'],
    [[bomOf(app, N), `constraints { ${uiTest(inst, '1.10.6')} }`], 'new silence', 'new could not tell'],
    [[bomOf(app, O), uiTest(unit, '1.11')], 'fails could not tell', 'fails change'],
    [[bomOf(app, N), pin(app, 'androidx.compose.ui:ui'), bomOf(inst, N)], 'new could not tell', 'new could not tell'],
    [[bomOf(app, O), 'runtimeOnly("androidx.compose.ui:ui:1.11.0")', bomOf(inst, O)], 'old could not tell', 'new could not tell'],
    [[bomOf(app, O), `${app}("androidx.compose.ui:ui:1.11.0") { isTransitive = false }`, bomOf(inst, O)], 'new could not tell', 'new could not tell'],
  ])('%j: %s; %s', async (declared, onUnit, onInstrumented) => {
    const all = await saidFor(lines(...declared));
    for (const [kind, both] of [['unit', onUnit], ['instrumented', onInstrumented]] as const) {
      const [gradle, ...said] = both.split(' ');
      expect(saidOf(all, kind), kind).toBe(said.join(' '));
      // never a wrong silence, never a wrong edit
      if (gradle !== 'new') expect(said.join(' ')).not.toBe('silence');
      else expect(['change', 'add']).not.toContain(said.join(' '));
    }
  });

  it.each([
    ["1: an app's constraint on ui-test says nothing of the instrumented tests", [bomOf(app, O), bomOf(inst, O), `constraints { ${uiTest(app, '1.11.0')} }`], 'could not tell', 'could not tell'],
    ['2: an enforced platform behind a property', [bomOf(app, N), `${unit}(enforcedPlatform(composeBomCoordinates))`, bomOf(inst, N)], 'could not tell', 'silence'],
    ['3: a strict pin beside an old BOM, which a change of the BOM alone would leave', [bomOf(app, O), uiTest(unit, '1.10.6!!'), bomOf(inst, O)], 'could not tell', 'change'],
    ['6: a strict version on a line of its own', [pin(unit, UI_TEST)], 'could not tell', 'could not tell'],
    ['4: test fixtures do not reach the tests of the kit', [bomOf(app, N), enforced('testFixturesImplementation', O), bomOf(inst, N)], 'silence', 'silence'],
  ] as [string, string[], Said, Said][])('review 2, finding %s', async (_n, declared, onUnit, onInstrumented) => {
    const all = await saidFor(lines(...declared));
    expect([saidOf(all, 'unit'), saidOf(all, 'instrumented')]).toEqual([onUnit, onInstrumented]);
  });

  it('it names each special declaration, by its own line, and prescribes no edit', async () => {
    const root = wired();
    dependency(root, lines(bomOf(app, N), enforced(unit, O), pin(unit, UI_TEST), `constraints { ${uiTest(unit, '1.12.1')} }`, bomOf(inst, N)));
    const at = (text: string) => read(root, BUILD).split('\n').findIndex((l) => l.includes(text)) + 1;
    const [said, ...rest] = (await compose(root)).map((n) => n.message);
    expect(rest).toEqual([]);
    expect(said).toContain(`${BUILD}, line ${at('enforcedPlatform')} has androidx.compose:compose-bom 2026.03.01, enforced`);
    expect(said).toContain(`${BUILD}, line ${at(`testImplementation("${UI_TEST}") {`)} has ${UI_TEST}, with a version block`);
    expect(said).toContain(`${BUILD}, line ${at('constraints')} has ${UI_TEST} 1.12.1, in a constraint`);
    expect(said).not.toContain('Change ');
    expect(said).toContain(UNIT);
  });
});

describe('a build file that shapes its variants (review 2, finding 5)', () => {
  it.each(['testBuildType = "staging"', 'variantFilter { }'])('%s: the instrumented note names no configuration that may not exist', async (shaper) => {
    const root = wired();
    edit(root, BUILD, (t) => t.replace('    buildFeatures {', `    ${shaper}\n    buildFeatures {`));
    dependency(root, lines(`implementation(platform(${O}))`, `androidTestImplementation(platform(${O}))`));
    const said = (await compose(root)).map((n) => n.message).join('\n');
    expect(said).toContain(UNIT);
    expect(said).not.toContain('debugAndroidTestRuntimeClasspath');
    expect(said).toMatch(new RegExp(`uses ${shaper.split(' ')[0]}, which may change the instrumented tests' variant: .*\\./gradlew :app:tasks --all.*connected<Variant>AndroidTest.*--configuration <variant>AndroidTestRuntimeClasspath`));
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
  it.each(['implementation(other.compose.ui)', 'implementation("$composeUi:1.11.0")', 'implementation(composeUi)'])('%s, which izzy-ds cannot read, leaves no line to change', async (constraint) => {
    const said = await saidFor(lines(`implementation(platform(${O}))`, `androidTestImplementation(platform(${O}))`, `constraints { ${constraint} }`));
    expect(said[0]).toMatch(/^could not tell .*a constraint, which izzy-ds cannot read/);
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

// review 2: a call of that name on another receiver, or inside another call's arguments, asks for no artifact
it.each(['because(notes.artifact("ui"))', 'because(artifact("ui"))', 'notes.artifact { }'])('{ %s } beside a version is no artifact request: the line to change is said', async (inside) => {
  const said = await saidFor(lines(`implementation(platform(${O}))`, `androidTestImplementation(platform(${O}))`, `implementation("androidx.compose.ui:ui:1.11.0") { ${inside} }; println("x")`));
  expect(said.join('\n')).not.toContain('only an artifact');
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
