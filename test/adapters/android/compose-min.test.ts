// The Compose version the kit's test sources need (issue #211), read without a build. Every project is the Compose example,
// or a copy of a fixture app whose Compose version the test changes: test input. The versions are Google's own: Compose BOM
// 2026.03.01 has ui-test 1.10.6, and 2026.04.01 has 1.11.0.
import { cpSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { androidSetupNotes } from '../../../src/adapters/android/app-needs.js';
import { androidInstallSteps } from '../../../src/adapters/android/install.js';
import { AGP_MIN, COMPOSE_MIN } from '../../../src/adapters/android/install-project.js';
import { loadConfig } from '../../../src/core/config.js';
import { packageRoot } from '../../../src/core/package-root.js';
import { androidProjectConfig, context, copyFixture, edit, GROOVY_FIXTURE, KIT_DIR, tempDir, write } from './install-helpers.js';

const BUILD = 'android/app/build.gradle.kts';
const GROOVY_BUILD = 'android/app/build.gradle';
const TOML = 'android/gradle/libs.versions.toml';
const BOM_LINE = '    implementation(platform(libs.androidx.compose.bom))\n';
const OPTIONS = { gradleRoot: 'android', module: ':app', variant: 'debug' };

const wire = (root: string, file = BUILD) => edit(root, file, (t) => t.replace('plugins {\n', `plugins {\n    ${file === BUILD ? 'id("agency.izzy.ds.android")' : "id 'agency.izzy.ds.android'"}\n`));
const wired = (from?: string): string => {
  const root = copyFixture(from);
  wire(root, from === GROOVY_FIXTURE ? GROOVY_BUILD : BUILD);
  return root;
};
const bom = (root: string, version: string) => edit(root, TOML, (t) => t.replace(/composeBom = ".*"/, `composeBom = "${version}"`));
const dependency = (root: string, line: string) => edit(root, BUILD, (t) => t.replace(BOM_LINE, line));
const compose = async (root: string, options: Record<string, unknown> = OPTIONS) => (await androidSetupNotes(root, androidProjectConfig(options))).filter((n) => /ui-test-junit4/.test(n.message));
const next = async (root: string) => (await androidInstallSteps(context(root), KIT_DIR)).flatMap((s) => (s.kind === 'set-platform-config' ? (s.next ?? []) : [])).filter((l) => /ui-test-junit4/.test(l));
const NO_V2 = "with an older one the kit's own test files do not compile (`Unresolved reference 'v2'`)";
const NEED = 'androidx.compose.ui:ui-test-junit4 1.11.0 or later, which the Compose BOM (androidx.compose:compose-bom) has from 2026.04.01 on';

describe("the example's own files, with another Compose BOM", () => {
  const example = (version: string) => {
    const root = tempDir();
    for (const f of ['.izzy-ds/config.json', 'android/settings.gradle.kts', 'android/build.gradle.kts', BUILD, TOML, 'android/app/src/main/AndroidManifest.xml']) cpSync(path.join(packageRoot(), 'examples/izzy', f), path.join(root, f));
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
    expect(note!.message).toContain(`and the kit needs ${NEED}: ${NO_V2}. Change ${version} to 2026.04.01 or later in ${TOML}, line ${line}. `);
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
    ['ui-test given directly', '    testImplementation("androidx.compose.ui:ui-test-junit4:1.10.6")\n', '1.10.6 to 1.11.0'],
    ['Compose UI given directly', '    implementation("androidx.compose.ui:ui:1.10.6")\n', '1.10.6 to 1.11.0'],
  ])('%s, too old: the line to change', async (_n, line, change) => {
    const root = wired();
    dependency(root, line);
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
    dependency(root, line);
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
    dependency(root, '    freeImplementation(platform("androidx.compose:compose-bom:2026.09.00"))\n');
    expect(await compose(root, { ...OPTIONS, variant: 'freeDebug' })).toEqual([]);
    expect((await compose(root))[0]!.message).toMatch(/^could not tell .*on a configuration izzy-ds does not follow/);
  });

  it('a Groovy build file', async () => {
    const root = wired(GROOVY_FIXTURE);
    expect(await compose(root)).toEqual([]);
    edit(root, GROOVY_BUILD, (t) => t.replace('2026.09.00', '2026.03.01'));
    expect((await compose(root))[0]!.message).toContain(`Change 2026.03.01 to 2026.04.01 or later in ${GROOVY_BUILD}, line `);
  });

  it('one version line taken twice is one line to change; two lines are two', async () => {
    const root = wired();
    bom(root, '2026.03.01');
    dependency(root, `${BOM_LINE}    androidTestImplementation(platform(libs.androidx.compose.bom))\n`);
    expect((await compose(root))[0]!.message.match(/Change .*?\. /)![0]).toMatch(/^Change 2026\.03\.01 to 2026\.04\.01 or later in android\/gradle\/libs\.versions\.toml, line \d+\. $/);
    dependency(root, `${BOM_LINE}`.replace('\n', ' // the app\n'));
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
    dependency(root, line);
    const said = await compose(root);
    expect(said).toHaveLength(1);
    expect(said[0]!.status).toBe('info');
    expect(said[0]!.message).toMatch(/^could not tell whether :app has the Compose the kit needs/);
    expect(said[0]!.message).toMatch(says);
    expect(said[0]!.message).toContain('`:app:dependencies --configuration debugRuntimeClasspath`');
  });

  it('a rich version in the catalog', async () => {
    const root = wired();
    edit(root, TOML, (t) => t.replace(/composeBom = ".*"/, 'composeBom = { strictly = "2026.03.01" }'));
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
    const lines = await next(root);
    wire(root);
    expect(lines).toEqual((await compose(root)).map((n) => n.message.replace(/(taken at \S+ line )(\d+)/, (_m, at: string, n: string) => `${at}${Number(n) - 1}`)));
    expect(lines).toHaveLength(1);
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

const saidFor = async (declared: string) => {
  const root = wired();
  dependency(root, declared);
  return (await compose(root)).map((n) => n.message);
};

// docs.gradle.org, "Declaring Versions and Ranges", version ordering: "Extra Numeric Part: A version with an additional
// numeric part is higher, even if it's zero: `1.1 < 1.1.0`." So 1.11 is below 1.11.0; Google publishes no such version.
describe('a verdict needs a whole version (finding 8)', () => {
  it.each(['1.11', '1', '1.11.0.1', '01.11.0', '1.11.0-rc01', '1.+', '[1.11.0,)'])('ui %s: could not tell', async (version) => {
    expect((await saidFor(`    implementation("androidx.compose.ui:ui:${version}")\n`))[0]).toMatch(/^could not tell /);
  });
  it.each(['2026.4.1', '2026.04', '2026.04.01.1', '26.04.01'])('BOM %s: could not tell', async (version) => {
    expect((await saidFor(`    implementation(platform("androidx.compose:compose-bom:${version}"))\n`))[0]).toMatch(/^could not tell /);
  });
  it.each(['1.11.0', '1.11.4', '1.12.0-alpha01', '2.0.0'])('ui %s is enough', async (version) => {
    expect(await saidFor(`    implementation("androidx.compose.ui:ui:${version}")\n`)).toEqual([]);
  });
});
