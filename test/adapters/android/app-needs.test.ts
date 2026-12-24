// What an app needs for the kit's right-to-left renders (issue #170), read without a build. Every project is the Compose example, or a copy of a fixture app edited by the test: test input.
import { readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { androidSetupNotes } from '../../../src/adapters/android/app-needs.js';
import { androidInstallSteps } from '../../../src/adapters/android/install.js';
import { buildRenderMatrix } from '../../../src/adapters/android/tokens/matrix.js';
import { loadConfig } from '../../../src/core/config.js';
import { packageRoot } from '../../../src/core/package-root.js';
import { androidProjectConfig, context, copyFixture, edit, KIT_DIR, link, write } from './install-helpers.js';

const MANIFEST = 'android/app/src/main/AndroidManifest.xml';
const DEBUG_MANIFEST = 'android/app/src/debug/AndroidManifest.xml';
const BUILD = 'android/app/build.gradle.kts';
const OPTIONS = { gradleRoot: 'android', module: ':app', variant: 'debug' };

const notes = (root: string, options: Record<string, unknown> = OPTIONS) => androidSetupNotes(root, androidProjectConfig(options));
const about = async (root: string, what: RegExp, options?: Record<string, unknown>) => (await notes(root, options)).filter((n) => what.test(n.message));
const rtl = (root: string, options?: Record<string, unknown>) => about(root, /supportsRtl/, options);
const withRtl = (root: string, value = 'true', file = MANIFEST) => edit(root, file, (t) => t.replace('<application', `<application\n        android:supportsRtl="${value}"`));
const debugManifest = (attrs: string) => `<manifest xmlns:android="http://schemas.android.com/apk/res/android" xmlns:tools="http://schemas.android.com/tools">\n    <application ${attrs} />\n</manifest>\n`;

describe('the Compose example', () => {
  it('has it, so there is nothing to say', async () => {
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

describe('where the module itself cannot be read', () => {
  it.each([
    ['no settings file', (r: string) => rmSync(path.join(r, 'android/settings.gradle.kts')), /settings\.gradle/],
    ['settings that do not include the module', (r: string) => edit(r, 'android/settings.gradle.kts', (t) => t.replace('":app"', '":other"')), /does not include :app/],
    ['settings that move the module', (r: string) => edit(r, 'android/settings.gradle.kts', (t) => `${t}\nproject(":app").projectDir = file("elsewhere")\n`), /projectDir/],
    ['a build file izzy-ds cannot read', (r: string) => edit(r, BUILD, (t) => `${t}\n"""`), /build\.gradle\.kts/],
    ['no build file', (r: string) => rmSync(path.join(r, BUILD)), /build\.gradle/],
  ])('%s: one info line, and no throw', async (_n, change, why) => {
    const root = copyFixture();
    change(root);
    const said = await notes(root);
    expect(said.map((n) => n.status)).toEqual(['info']);
    expect(said[0]!.message).toMatch(/^could not tell whether :app mirrors its layout right to left \(android:supportsRtl\): /);
    expect(said[0]!.message).toMatch(why);
  });

  it('options the check itself refuses give no second line', async () => {
    expect(await notes(copyFixture(), { nonsense: true })).toEqual([]);
  });
});

describe('the install says the same as next lines, and refuses nothing for them', () => {
  const next = async (root: string) => (await androidInstallSteps(context(root), KIT_DIR)).flatMap((s) => (s.kind === 'set-platform-config' ? (s.next ?? []) : []));

  it('an app without it gets the message; one with it gets none', async () => {
    const root = copyFixture();
    const said = (await notes(root)).map((n) => n.message);
    expect(said).toHaveLength(1);
    expect(await next(root)).toEqual(expect.arrayContaining(said));
    const fine = copyFixture();
    withRtl(fine);
    expect((await next(fine)).filter((l) => /supportsRtl/.test(l))).toEqual([]);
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
