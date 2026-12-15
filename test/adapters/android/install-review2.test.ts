// The second review of the Android install (review codex-2, N01-N12). Every project is a copy of the fixture app edited
// to a shape, and every script below is a test input.
import { describe, expect, it } from 'vitest';
import type { PlanStep } from '../../../src/core/seams.js';
import { androidInstallSteps, AndroidInstallError } from '../../../src/adapters/android/install.js';
import { blocksNamed, lexGradle, statementsOf } from '../../../src/adapters/android/gradle-script.js';
import { androidProjectConfig, context, copyFixture, edit, KIT_DIR } from './install-helpers.js';

const SETTINGS = 'android/settings.gradle.kts';
const APP = 'android/app/build.gradle.kts';
const OPTIONS = { gradleRoot: 'android', module: ':app', variant: 'debug' };
const INCLUDE = 'includeBuild("../.izzy-ds/android")';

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
