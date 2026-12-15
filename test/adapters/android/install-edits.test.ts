// The edits of the Android install (review codex-1: M01 statement boundaries, M03 lone CR and multi-dollar strings, M04
// insertion points, M08 messages, M10 an existing test BOM, M11 a second run over an installed izzyDs block). Every
// project is a copy of the fixture app edited to a shape, and every script below is a test input.
import { describe, expect, it } from 'vitest';
import type { PlanStep } from '../../../src/core/seams.js';
import { androidInstallSteps, AndroidInstallError } from '../../../src/adapters/android/install.js';
import { blocksNamed, lexGradle } from '../../../src/adapters/android/gradle-script.js';
import { androidProjectConfig, applyFileSteps, context, copyFixture, edit, KIT_DIR, read, write } from './install-helpers.js';

const SETTINGS = 'android/settings.gradle.kts';
const APP = 'android/app/build.gradle.kts';
const OPTIONS = { gradleRoot: 'android', module: ':app', variant: 'debug' };
const INCLUDE = 'includeBuild("../.izzy-ds/android")';
const KIT = 'id("agency.izzy.ds.android")';

const plan = (root: string) => androidInstallSteps(context(root, {}, androidProjectConfig(OPTIONS)), KIT_DIR);
async function refusal(root: string): Promise<string> {
  const err = await plan(root).then(
    () => null,
    (e: unknown) => e,
  );
  expect(err, 'the install should refuse').toBeInstanceOf(AndroidInstallError);
  return (err as Error).message;
}
const integrated = (list: PlanStep[], file: string) => list.find((s): s is Extract<PlanStep, { kind: 'integrate' }> => s.kind === 'integrate' && s.path === file);
const nextOf = (list: PlanStep[]): string[] => list.flatMap((s) => (s.kind === 'set-platform-config' ? (s.next ?? []) : []));
const count = (text: string, piece: string) => text.split(piece).length - 1;

describe('M01: a block is a statement of its own only when nothing continues into it or out of it', () => {
  it.each([
    ['a receiver across a line break', 'project(":feature").\ndependencies {\n}\n'],
    ['a receiver across a comment', 'project(":feature"). // the feature\n/* still */ dependencies {\n}\n'],
    ['a safe call', 'findProject(":feature")?.\ndependencies {\n}\n'],
    ['a call on the block', 'dependencies {\n}\n.also { }\n'],
    ['a safe call on the block', 'dependencies {\n}\n?.let { }\n'],
    ['an operator before it', 'val x = listOf(1) +\ndependencies {\n}\n'],
    ['an argument position', 'foo(\n    dependencies {\n    })\n'],
    ['a later argument', 'foo(1,\n    dependencies {\n    })\n'],
  ])('%s: no block', (_name, src) => {
    expect(blocksNamed(lexGradle(src, 'kotlin'), 'dependencies')).toEqual([]);
  });

  it('Groovy: a receiver split across lines', () => {
    expect(blocksNamed(lexGradle("project(':feature').\ndependencies {\n}\n", 'groovy'), 'dependencies')).toEqual([]);
    expect(blocksNamed(lexGradle("dependencies {\n}\n", 'groovy'), 'dependencies')).toHaveLength(1);
  });

  it("the app's BOM in another project's dependencies (a receiver on the line above) is not the module's", async () => {
    const root = copyFixture();
    edit(root, APP, (t) =>
      t.replace('dependencies {\n    implementation(platform(libs.androidx.compose.bom))\n', 'project(":feature").\ndependencies {\n    implementation(platform(libs.androidx.compose.bom))\n}\n\ndependencies {\n'),
    );
    const list = await plan(root);
    expect(integrated(list, APP)!.after).not.toContain('androidTestImplementation');
    expect(nextOf(list).join('\n')).toMatch(/no Compose BOM/);
  });
});

describe('M03: what the lexer refuses with a message of its own', () => {
  it('a lone carriage return', () => {
    expect(() => lexGradle("// a comment\rinclude ':app'\n", 'groovy')).toThrow(/carriage return/);
    expect(() => lexGradle('val a = 1\r\nval b = 2\n', 'kotlin')).not.toThrow();
  });

  it("a Kotlin multi-dollar string", () => {
    expect(() => lexGradle('val a = $$"cost: $${x}"\n', 'kotlin')).toThrow(/multi-dollar/);
    expect(() => lexGradle('val a = $$"""raw $$x"""\n', 'kotlin')).toThrow(/multi-dollar/);
  });

  it('a settings file with a lone CR is refused by the install, naming it', async () => {
    const root = copyFixture();
    edit(root, SETTINGS, (t) => t.replace('rootProject.name', '// the name\rrootProject.name'));
    expect(await refusal(root)).toMatch(/android\/settings\.gradle\.kts[^]*carriage return/);
  });
});

describe('M04: insertion points come from the token offsets', () => {
  const BARE = 'rootProject.name = "My Application"\ninclude(":app")\n';

  it('a byte-order mark stays at byte zero', async () => {
    const root = copyFixture();
    write(root, SETTINGS, `\ufeff${BARE}`);
    const after = integrated(await plan(root), SETTINGS)!.after;
    expect(after.startsWith(`\ufeffpluginManagement {\n    ${INCLUDE}\n}\nrootProject.name`)).toBe(true);
  });

  it('a leading comment on the first line stays where it is', async () => {
    const root = copyFixture();
    write(root, SETTINGS, `/* the settings */ ${BARE}`);
    const after = integrated(await plan(root), SETTINGS)!.after;
    expect(after.startsWith(`/* the settings */ pluginManagement {\n    ${INCLUDE}\n}\nrootProject.name`)).toBe(true);
  });

  it('an empty or one-line pluginManagement block is opened over several lines', async () => {
    const root = copyFixture();
    write(root, SETTINGS, `pluginManagement { }\n${BARE}`);
    expect(integrated(await plan(root), SETTINGS)!.after).toMatch(new RegExp(`^pluginManagement \\{\\n    ${INCLUDE.replace(/[().]/g, '\\$&')}\\n`));
    const one = copyFixture();
    write(one, SETTINGS, `pluginManagement { repositories { google() } }\n${BARE}`);
    const after = integrated(await plan(one), SETTINGS)!.after;
    expect(after.startsWith(`pluginManagement {\n    ${INCLUDE}\n`)).toBe(true);
    expect(after).toContain('repositories { google() } }');
  });

  it('a one-line plugins block and a one-line dependencies block get the line on a line of their own', async () => {
    const root = copyFixture();
    edit(root, APP, (t) =>
      t
        .replace('plugins {\n    alias(libs.plugins.android.application)\n    alias(libs.plugins.kotlin.compose)\n}', 'plugins { alias(libs.plugins.android.application); alias(libs.plugins.kotlin.compose) }')
        .replace(/dependencies \{[^]*?\n\}/, 'dependencies { implementation(platform(libs.androidx.compose.bom)) }'),
    );
    const after = integrated(await plan(root), APP)!.after;
    expect(after).toContain(`alias(libs.plugins.kotlin.compose) \n    ${KIT}\n}`);
    expect(after).toContain('implementation(platform(libs.androidx.compose.bom)) \n    androidTestImplementation(platform(libs.androidx.compose.bom))\n}');
  });
});

describe('M08: the messages say what to write and where', () => {
  it('no plugins block: the whole block to add, and where', async () => {
    const root = copyFixture();
    edit(root, APP, (t) => t.replace('plugins {\n    alias(libs.plugins.android.application)\n    alias(libs.plugins.kotlin.compose)\n}', 'apply(plugin = "com.android.application")'));
    const message = await refusal(root);
    expect(message).toContain(`plugins {\n    ${KIT}\n}`);
    expect(message).toMatch(/top of android\/app\/build\.gradle\.kts/);
  });

  it('no literal namespace: the value a convention plugin sets can be repeated in the module', async () => {
    const root = copyFixture();
    edit(root, APP, (t) => t.replace('    namespace = "com.example.app"\n', ''));
    expect(await refusal(root)).toMatch(/convention plugin[^]*namespace = "/);
  });
});

describe('M10: a test BOM already there is recognised by its coordinates', () => {
  const withTestBom = (root: string, line: string) => edit(root, APP, (t) => t.replace('    implementation(libs.androidx.compose.ui)\n', `    implementation(libs.androidx.compose.ui)\n    ${line}\n`));

  it('the same BOM written as a literal: nothing to add', async () => {
    const root = copyFixture();
    withTestBom(root, 'androidTestImplementation(platform("androidx.compose:compose-bom:2026.09.00"))');
    const list = await plan(root);
    expect(count(integrated(list, APP)!.after, 'androidTestImplementation')).toBe(1);
    expect(nextOf(list).join('\n')).not.toMatch(/BOM/);
  });

  it('another version, or one it cannot read: left alone, with a next line', async () => {
    const root = copyFixture();
    withTestBom(root, 'androidTestImplementation(platform("androidx.compose:compose-bom:2025.01.00"))');
    const list = await plan(root);
    expect(count(integrated(list, APP)!.after, 'androidTestImplementation')).toBe(1);
    expect(nextOf(list).join('\n')).toMatch(/2025\.01\.00[^]*2026\.09\.00/);
    const other = copyFixture();
    withTestBom(other, 'androidTestImplementation(platform(tools.compose.bom))');
    const second = await plan(other);
    expect(count(integrated(second, APP)!.after, 'androidTestImplementation')).toBe(1);
    expect(nextOf(second).join('\n')).toMatch(/tools\.compose\.bom/);
  });

  it('no app BOM it can read but a test BOM: no "no BOM" line', async () => {
    const root = copyFixture();
    edit(root, APP, (t) => t.replace('implementation(platform(libs.androidx.compose.bom))', 'androidTestImplementation(platform(libs.androidx.compose.bom))'));
    expect(nextOf(await plan(root)).join('\n')).not.toMatch(/no Compose BOM/);
  });
});

describe('M11: a second run reads the installed izzyDs block, and never edits it', () => {
  async function installed(): Promise<string> {
    const root = copyFixture();
    applyFileSteps(root, await plan(root));
    return root;
  }

  it('a required setting that is missing is a next line with the exact line to write', async () => {
    const root = await installed();
    const line = read(root, APP).split('\n').find((l) => l.includes('renderMatrix.set('))!;
    edit(root, APP, (t) => t.replace(`${line}\n`, ''));
    const list = await plan(root);
    expect(integrated(list, APP)).toBeUndefined();
    expect(nextOf(list).join('\n')).toContain(line.trim());
  });

  it('a setting that holds another path than the install would write now is a next line', async () => {
    const root = await installed();
    const line = read(root, APP).split('\n').find((l) => l.includes('tokensDir.set('))!;
    edit(root, APP, (t) => t.replace(line, '    tokensDir.set(layout.projectDirectory.dir("somewhere/else"))'));
    const list = await plan(root);
    expect(integrated(list, APP)).toBeUndefined();
    expect(nextOf(list).join('\n')).toMatch(new RegExp(`somewhere/else[^]*${line.trim().replace(/[().]/g, '\\$&')}`));
  });

  it('an installed block as the install writes it: no next line about it', async () => {
    const root = await installed();
    expect(nextOf(await plan(root)).join('\n')).not.toMatch(/izzyDs/);
  });
});
