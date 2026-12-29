// `check --tier edit` over the Android adapter, through runCheck (review 2 S4): an edited strings.xml, with the tools
// there, reaches its copy unit. The adapter is androidAdapter with the dependencies src/adapters/android/index.ts hands
// it replaced by controlled ones (test inputs): the pinned tool list is small stand-ins pinned by their own digests (as
// source.test.ts passes them through SourceDeps.tools), so the cache check runs for real; the JDK is a fake answered by a
// fake runner, which starts nothing. Issue #145: with the tools absent (no JDK, an empty tools cache, an empty PATH) every
// file the stage checks without a tool is still checked, alone and beside a Kotlin file that is refused.
import { chmodSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { parse as parseYaml } from 'yaml';
import type { Runner } from '../../../src/adapters/android/exec.js';
import { androidAdapter } from '../../../src/adapters/android/index.js';
import { javaLauncherName } from '../../../src/adapters/android/java.js';
import { runAndroidSource } from '../../../src/adapters/android/source.js';
import type { ExternalTool } from '../../../src/adapters/android/tools.js';
import { androidToolVersions } from '../../../src/adapters/android/versions.js';
import { formsAreOne } from '../../support/unicode.js';
import { runCheck } from '../../../src/check/run.js';
import { loadCompat } from '../../../src/core/compat.js';
import { sha256 } from '../../../src/core/safe-fs.js';
import type { Stage, Tier } from '../../../src/core/types.js';
import { tempDir } from '../../helpers/temp.js';
import { testRegistry } from '../../support/fixtures.js';
import { fixtureRoles } from './fixtures.js';

// test input: each pinned tool replaced by a small file pinned by its own digest, its version kept
const stand = (t: ExternalTool) => Buffer.from(`test input: ${t.id} ${t.engine} ${t.version}`);
vi.mock('../../../src/adapters/android/tools.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../src/adapters/android/tools.js')>();
  const bytes = (t: ExternalTool) => Buffer.from(`test input: ${t.id} ${t.engine} ${t.version}`);
  const { sha256: digest } = await import('../../../src/core/safe-fs.js');
  return {
    ...real,
    ANDROID_EXTERNAL_TOOLS: real.ANDROID_EXTERNAL_TOOLS.map((t) => ({ ...t, file: `fake-${t.file}`, size: bytes(t).length, sha256: digest(bytes(t)) })),
  };
});

const FILE = 'app/src/main/res/values-fr/strings.xml';

const KT = 'app/src/main/kotlin/demo/Screen.kt';
const LAYOUT = 'app/src/main/res/layout/main.xml';
const COLORS = 'app/src/main/res/values/colors.xml';
const DRAWABLE = 'app/src/main/res/drawable/shape.xml';
const WIDE = ['app/**/*', 'gradle/**/*', 'scripts/**/*', '*.kts']; // test input: globs that reach every kind of file, as a team may write them

interface Edit {
  files?: string[];
  tools?: 'there' | 'absent' | 'no detekt 2'; // the last: the JDK and detekt 1 are there, detekt 2 is not
  options?: Record<string, unknown>; // platforms.android.options
  detekt?: 'answers'; // detekt 1's fake writes the reports the real one writes for files with no finding; absent: it fails
  tier?: Tier;
  source?: string[];
  generated?: string[];
  prepare?: (root: string) => void;
}

// test input: what detekt 1.23.8 leaves for files with no finding, its SARIF report (test/fixtures/android/reports/real) and
// the list the kit's listener writes of the files it analysed, at the path the stage's yml names
function detektAnswers(args: string[], cwd: string): void {
  const flag = (name: string) => args[args.indexOf(name) + 1]!;
  const driver = { name: 'detekt', version: '1.23.8', semanticVersion: '1.23.8', rules: [] };
  writeFileSync(path.resolve(cwd, flag('--report').slice('sarif:'.length)), JSON.stringify({ version: '2.1.0', runs: [{ results: [], tool: { driver } }] }));
  const yml = parseYaml(readFileSync(path.resolve(cwd, flag('--config')), 'utf8')) as { IzzyDs: { analysedFilesReport: string } };
  const files = flag('--input').split(',').map((f) => path.join(cwd, f));
  writeFileSync(yml.IzzyDs.analysedFilesReport, JSON.stringify({ version: 1, engine: 'detekt-v1', rules: ['DsTokenUse', 'DsRawValue', 'DsHardcodedText', 'DsUnparsableSource'], files }));
}

async function edit({ files = [FILE], tools = 'there', source = ['app/src/main/kotlin/**/*.kt'], generated = [], options = {}, detekt, tier = 'edit', prepare }: Edit = {}) {
  const root = realpathSync(tempDir('izzy-android-check-edit-'));
  const cache = realpathSync(tempDir('izzy-android-check-edit-cache-'));
  const jdk = realpathSync(tempDir('izzy-android-check-edit-jdk-'));
  const write = (base: string, rel: string, text: string | Uint8Array) => {
    mkdirSync(path.dirname(path.join(base, rel)), { recursive: true });
    writeFileSync(path.join(base, rel), text);
  };
  const { ANDROID_EXTERNAL_TOOLS } = await import('../../../src/adapters/android/tools.js');
  for (const t of ANDROID_EXTERNAL_TOOLS) {
    expect(t.sha256).toBe(sha256(stand(t))); // the stand-ins are in place
    if (tools === 'there' || (tools === 'no detekt 2' && t.engine === 'v1')) write(cache, `tools/${t.file}`, stand(t));
  }
  mkdirSync(path.join(cache, 'tools'), { recursive: true });
  chmodSync(cache, 0o700);
  chmodSync(path.join(cache, 'tools'), 0o700);
  write(jdk, `bin/${javaLauncherName()}`, '#!/bin/sh\nexit 1\n'); // never run: the fake runner answers for it
  chmodSync(path.join(jdk, 'bin', javaLauncherName()), 0o755);
  // test input: the kit catalog at compat.json's versions, so only the source tools are in question
  const pins = (await loadCompat()).tools;
  const catalogKeys = ['roborazzi', 'robolectric', 'accessibility-test-framework', 'composable-preview-scanner', 'kotlin', 'android-gradle-plugin-api'];
  write(root, '.izzy-ds/android/gradle/libs.versions.toml', `[versions]\n${catalogKeys.map((k) => `${k} = "${pins[k]}"`).join('\n')}\n`);
  const android = { level: 'strict', source, generated, translations: ['app/src/main/res/values*/strings*.xml'], options };
  write(root, '.izzy-ds/config.json', JSON.stringify({ version: 1, role: 'home', prefix: 'izzy', sourceLocale: 'en', locales: ['en', 'fr'], a11yLevel: 'AA', core: { level: 'observe' }, platforms: { android }, outputs: ['android'] }));
  write(root, 'tokens-dist/registry.json', JSON.stringify(testRegistry(['color.text.default'])));
  write(root, 'tokens-dist/android/izzy-ds-material-roles.json', JSON.stringify(fixtureRoles()));
  write(root, KT, 'package demo\n\nfun screen() = Unit\n');
  write(root, LAYOUT, '<LinearLayout xmlns:tools="http://schemas.android.com/tools" tools:ignore="HardcodedText" />\n'); // test input: a marker with no reason
  write(root, COLORS, '<resources xmlns:tools="http://schemas.android.com/tools">\n    <color name="a" tools:ignore="HardcodedText">#000000</color>\n</resources>\n'); // the same
  write(root, DRAWABLE, '<shape xmlns:tools="http://schemas.android.com/tools" tools:ignore="HardcodedText" />\n'); // the same
  write(root, 'gradle/libs.versions.toml', '[versions]\n');
  write(root, 'app/src/main/java/demo/Old.java', 'package demo;\n');
  write(root, 'app/src/main/kotlin/demo/Upper.KT', 'package demo\n');
  write(root, 'scripts/tool.kts', 'println("test input")\n');
  write(root, 'app/build.gradle', 'plugins { }\n');
  write(root, 'build.gradle.kts', 'plugins { }\n');
  write(root, 'app/src/main/assets/note.txt', 'test input\n');
  write(root, FILE, '<resources>\n    <string name="saved">Enregistré !</string>\n</resources>\n'); // test input: a copy tell

  prepare?.(root);

  const calls: string[][] = [];
  const run: Runner = async (cmd, args, { cwd }) => {
    calls.push([path.basename(cmd), ...args]);
    if (args[0] === '-version') return { code: 0, stdout: '', stderr: 'openjdk version "21.0.5" 2024-10-15\n', timedOut: false, cut: [] };
    if (args[0] === '-jar' && detekt === 'answers') {
      detektAnswers(args, cwd);
      return { code: 0, stdout: '', stderr: '', timedOut: false, cut: [] };
    }
    return { code: 1, stdout: '', stderr: 'test input: nothing else is started here', timedOut: false, cut: [] };
  };
  const env = { IZZY_DS_CACHE_DIR: cache, PATH: '', ...(tools === 'absent' ? {} : { IZZY_DS_JAVA_HOME: jdk }) };
  const trusted = async () => false;
  // how often the check asks the adapter each of its questions before the stage runs
  const asked = { links: 0, files: 0, versions: 0 };
  const forTools: string[] = []; // the files it says go to a tool
  const adapter = {
    ...androidAdapter,
    sourceLinkUnits: (ctx: Parameters<NonNullable<typeof androidAdapter.sourceLinkUnits>>[0]) => (asked.links++, androidAdapter.sourceLinkUnits!(ctx)),
    filesForTools: async (...args: Parameters<NonNullable<typeof androidAdapter.filesForTools>>) => {
      asked.files++;
      const files = await androidAdapter.filesForTools!(...args);
      forTools.push(...files);
      return files;
    },
    toolVersions: (r: string, stages?: readonly Stage[], tier?: Tier) => (asked.versions++, androidToolVersions(r, { env, run, trusted }, stages, tier)),
    run: (ctx: Parameters<typeof androidAdapter.run>[0], stage: Parameters<typeof androidAdapter.run>[1]) => {
      if (stage !== 'source') throw new Error(`test input: the ${stage} stage is not expected at edit`);
      return runAndroidSource(ctx, { run, env, rulesJar: async (e) => path.join(cache, `izzy-ds-detekt-rules-${e}.jar`), trusted });
    },
  };
  const report = await runCheck({ root, tier, ...(tier === 'edit' ? {} : { stages: ['source'] }), scope: { all: false, files, components: [] } }, { readOnly: true, host: 'darwin', env: {}, deps: { adapters: [adapter], coreChecks: [] } });
  const units = report.results.filter((r) => r.scope === 'android');
  return { units, results: units.map((r): [string, string] => [r.unit, r.outcome]), calls, asked, forTools, exitCode: report.evaluation.exitCode };
}

const REFUSED: [string, string][] = [['android:compat:detekt', 'error'], ['android:compat:detekt-2', 'error'], ['android:compat:java', 'error']];
// test input: a file of a scenario's own
const put = (root: string, rel: string, text: string) => {
  mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  writeFileSync(path.join(root, rel), text);
};
const LEFT_OUT: [string, string] = ['android:source:left-out', 'pass'];

describe('a changed file the source stage leaves out, on Android (issue #328)', () => {
  const PSEUDO = 'app/src/main/res/values-en-rXA/strings.xml';
  const there = (file: string) => (root: string) => put(root, file, '<resources />\n'); // test input
  const NEVER = 'it lies in a node_modules folder, which the check never enters';
  const KIND = 'it is no Kotlin (.kt, .kts) or XML (.xml) file';
  const rows: [string, string, string[] | undefined, string][] = [ // the file, `source` when not the default here, the reason
    ["a pseudo-locale's file", PSEUDO, undefined, "it is in a folder named for a pseudo-locale (en-XA, ar-XB), which the copy checks skip"],
    ['a file under node_modules', 'node_modules/pkg/a.xml', ['**/*'], NEVER],
    ["a file of git's own folder", '.git/a.xml', ['.git/**/*'], 'it lies in a .git folder, which the check never enters'],
    ['a Java file', 'app/src/main/java/demo/Old.java', WIDE, KIND],
    ['a Groovy build file', 'app/build.gradle', WIDE, KIND],
    ["the project's version catalog", 'gradle/libs.versions.toml', WIDE, KIND],
    ['an asset', 'app/src/main/assets/note.txt', WIDE, KIND],
    ['a generated file', 'app/src/main/gen/A.kt', WIDE, 'platforms.android.generated leaves it out'],
    ["a file of the kit's folder", '.izzy-ds/a.xml', ['.izzy-ds/**/*'], "it lies in .izzy-ds or tokens-dist/android, the kit's own folders, which the check skips"],
    ["a file of the kit's output", 'tokens-dist/android/a.xml', ['**/*'], "it lies in .izzy-ds or tokens-dist/android, the kit's own folders, which the check skips"],
  ];
  it.each(rows)('%s alone: it is named with the reason, no tool is asked for, exit 0; beside a file the stage reads both are said', async (_kind, file, source, why) => {
    const over = { tools: 'absent' as const, generated: ['app/src/main/gen/**'], prepare: there(file), ...(source ? { source } : {}) };
    const alone = await edit({ ...over, files: [file] });
    expect(alone.results).toEqual([LEFT_OUT]);
    expect(alone.units[0]!.advice).toBe(`the source stage leaves these changed files out, so it checked none of them by itself: "${file}" (${why})`);
    expect([alone.asked.versions, alone.calls, alone.exitCode]).toEqual([0, [], 0]);
    const both = await edit({ ...over, files: [file, FILE] });
    expect(both.results).toContainEqual(LEFT_OUT);
    expect(both.results).toContainEqual([`android:source:copy:${FILE}`, 'fail']);
  });

  it('a file one of the two walks takes is not left out, whatever the other says', async () => {
    const r = await edit({ tools: 'absent', files: [PSEUDO], source: WIDE, prepare: there(PSEUDO) });
    expect([r.results, r.exitCode]).toEqual([[[`android:source:suppressions:${PSEUDO}`, 'pass']], 0]);
  });

  // review 1 of #357, finding 2
  it('a layout at the path of an excluded folder is one the stage reads: its finding, and it is not called left out', async () => {
    const r = await edit({ tools: 'absent', files: [LAYOUT], source: ['app/src/main/res/layout*/**/*.xml'], generated: [`${LAYOUT}/**`] });
    expect([r.results, r.exitCode]).toEqual([[[`android:source:suppressions:${LAYOUT}`, 'fail']], 1]);
  });

  // finding 4
  it('a folder named like a file is not left out: it keeps its answer, which names it', async () => {
    const r = await edit({ tools: 'absent', files: ['app/notes.md'], source: WIDE, prepare: (root) => put(root, 'app/notes.md/a.txt', 'test input\n') });
    expect([r.results, r.units[0]!.detail, r.exitCode]).toEqual([[['android:source:none', 'not-run']], 'adapter returned no results for these changed paths: "app/notes.md"', 1]);
  });
});

// The globs `izzy-ds add android` writes (install.ts), over clean files of each kind they match: an ordinary edit fails no hook
describe('a clean file under the installed globs at edit, on Android (issue #328)', () => {
  const INSTALLED = ['app/src/{main,debug}/**/*.kt', 'app/src/main/res/layout*/**/*.xml', 'app/src/main/**/*.kt'];
  const STRINGS = 'app/src/main/res/values/strings.xml';
  const clean = (root: string) => {
    put(root, LAYOUT, '<LinearLayout />\n'); // test input
    put(root, STRINGS, '<resources>\n    <string name="saved">Saved</string>\n</resources>\n'); // test input
  };
  const run = (file: string, tools: 'there' | 'absent') => edit({ tools, detekt: 'answers', files: [file], source: INSTALLED, generated: ['tokens-dist/android/**'], prepare: clean });

  it.each(['there', 'absent'] as const)('a layout, the tools %s: a pass that says what was looked for, exit 0', async (tools) => {
    const { units, calls, exitCode } = await run(LAYOUT, tools);
    expect(units).toEqual([{
      unit: `android:source:suppressions:${LAYOUT}`, scope: 'android', stage: 'source', outcome: 'pass', findings: [],
      detail: 'read for suppression markers, and it has none; Android Lint does not run at the edit tier',
    }]);
    expect([calls, exitCode]).toEqual([[], 0]);
  });
  it.each(['there', 'absent'] as const)('a strings file, the tools %s: its copy unit passes, exit 0', async (tools) => {
    expect(await run(STRINGS, tools)).toMatchObject({ results: [[`android:source:copy:${STRINGS}`, 'pass']], exitCode: 0 });
  });
  it('a Kotlin file: detekt passes it; without the tools it is refused', async () => {
    const there = await run(KT, 'there');
    expect([there.results.every(([, o]) => o === 'pass'), there.results.length > 0, there.exitCode]).toEqual([true, true, 0]);
    expect(await run(KT, 'absent')).toMatchObject({ results: REFUSED, exitCode: 2 });
  });
});

describe('a deleted file at edit, on Android (issue #295)', () => {
  it.each([FILE, KT, LAYOUT])('%s alone is named and fails nothing, and no tool is asked for', async (file) => {
    const { units, asked, calls, exitCode } = await edit({ tools: 'absent', files: [file], source: WIDE, prepare: (root) => rmSync(path.join(root, file)) });
    expect(units.map((u) => [u.unit, u.outcome])).toEqual([['android:source:deleted', 'pass']]);
    expect(units[0]!.advice).toContain(`: "${file}"`);
    expect([asked.versions, calls, exitCode]).toEqual([0, [], 0]);
  });

  it('beside a changed file both are said', async () => {
    const { results } = await edit({ tools: 'absent', files: [KT, FILE], prepare: (root) => rmSync(path.join(root, KT)) });
    expect(results).toEqual([['android:source:deleted', 'pass'], [`android:source:copy:${FILE}`, 'fail']]);
  });
});

describe('check --tier edit on a Compose app (review 2 S4)', () => {
  it('an edited strings.xml alone reaches its copy unit when the tools are there; no tool is probed', async () => {
    const { results, calls } = await edit();
    expect(results).toEqual([[`android:source:copy:${FILE}`, 'fail']]);
    expect(calls).toEqual([]);
  });
});

// Issue #286: at edit detekt alone runs, and it reads nothing of the kit's Gradle catalog. That the kit is old is doctor's
// and update's to say. At pr the same stage starts Gradle's Lint with the kit, so there its versions are compared.
describe("an edited Kotlin file and the kit's own versions (issue #286)", () => {
  const CATALOG = '.izzy-ds/android/gradle/libs.versions.toml';
  const KIT = ['accessibility-test-framework', 'android-gradle-plugin-api', 'composable-preview-scanner', 'compose-lint-checks', 'kotlin', 'robolectric', 'roborazzi'];
  const options = { composeLints: true }; // the one option that adds a version from the catalog
  const KITS: [string, (root: string) => void][] = [
    ['missing', (root) => rmSync(path.join(root, CATALOG))],
    ['older', (root) => writeFileSync(path.join(root, CATALOG), `[versions]\n${KIT.map((k) => `${k} = "0.0.1"`).join('\n')}\n`)], // test input
  ];

  it.each(KITS)('kit %s, at edit: detekt checks the file, and nothing is said of the kit; exit 0', async (_kit, prepare) => {
    const { results, calls, exitCode } = await edit({ files: [KT], options, detekt: 'answers', prepare });
    expect(results).toEqual([[`android:source:detekt:${KT}`, 'pass']]);
    expect(calls.map((c) => c[1])).toContain('-jar');
    expect(exitCode).toBe(0);
  });

  it.each(KITS)('kit %s, at edit, without what detekt needs: those refusals alone; exit 2', async (_kit, prepare) => {
    const { results, calls, exitCode } = await edit({ tools: 'absent', files: [KT], options, prepare });
    expect(results).toEqual([['android:compat:detekt', 'error'], ['android:compat:detekt-2', 'error'], ['android:compat:java', 'error']]);
    expect(calls).toEqual([]);
    expect(exitCode).toBe(2);
  });

  it.each(KITS)('kit %s, at pr: each of its versions still refuses the platform, and neither detekt nor Gradle starts; exit 2', async (_kit, prepare) => {
    const { results, calls, exitCode } = await edit({ files: [KT], options, detekt: 'answers', tier: 'pr', prepare });
    expect(results.filter(([u]) => u.startsWith('android:compat:'))).toEqual(KIT.map((k) => [`android:compat:${k}`, 'error']));
    expect(calls.filter((c) => c[1] !== '-version')).toEqual([]);
    expect(exitCode).toBe(2);
  });
});

describe('check --tier edit with the Android tools absent (issue #145)', () => {

  it('an edited strings.xml alone: its copy finding, no refusal, exit 1', async () => {
    const { units, results, calls, exitCode } = await edit({ tools: 'absent' });
    expect(results).toEqual([[`android:source:copy:${FILE}`, 'fail']]);
    expect(units[0]!.findings.map((f) => f.rule)).toEqual(['android/copy-exclamation']);
    expect(calls).toEqual([]);
    expect(exitCode).toBe(1);
  });

  it('a Kotlin file beside it: the refusals, the Kotlin file named as not checked, and the copy finding; exit 2', async () => {
    const { units, results, calls, exitCode } = await edit({ tools: 'absent', files: [KT, FILE] });
    expect(results).toEqual([...REFUSED, ['android:source:not-checked', 'error'], [`android:source:copy:${FILE}`, 'fail']]);
    const detail = units.find((u) => u.unit === 'android:source:not-checked')!.detail!;
    expect(detail).toContain(KT);
    expect(detail).toContain('compatibility checks of the platform failed (detekt, detekt-2, java)');
    expect(detail).not.toContain(FILE);
    expect(calls).toEqual([]);
    expect(exitCode).toBe(2);
  });

  it('a Kotlin file alone: the refusals and nothing else, as before', async () => {
    expect(await edit({ tools: 'absent', files: [KT] })).toMatchObject({ results: REFUSED, calls: [], exitCode: 2 });
  });

  // Kotlin the stage would not take (its own exclusions; a deleted file: issue #295 above) needs no tool and is not held back
  const NOT_TAKEN: [string, string, Edit][] = [
    ['under platforms.android.generated', KT, { generated: ['app/src/main/kotlin/demo/**'] }],
    ["in the kit's own folder", '.izzy-ds/android/build.gradle.kts', { source: ['.izzy-ds/**/*.kts'] }],
    ['in the generated tokens', 'tokens-dist/android/Tokens.kt', {}],
    ['in node_modules', 'app/node_modules/x/A.kt', {}],
    ['a folder of that name', 'scripts.kts', { prepare: (root) => mkdirSync(path.join(root, 'scripts.kts')) }],
  ];
  it.each(NOT_TAKEN)('Kotlin that is %s: no refusal; it is said to be left out (issue #328), but for a folder, which no walk returns, and the file beside it has its copy finding', async (_why, file, over) => {
    const prepare = (root: string) => {
      if (file !== KT && file !== 'scripts.kts') {
        mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
        writeFileSync(path.join(root, file), 'package demo\n');
      }
      over.prepare?.(root);
    };
    const { results, calls, exitCode } = await edit({ tools: 'absent', source: ['**/*.{kt,kts}'], files: [file, FILE], ...over, prepare });
    expect(results).toEqual([...(file === 'scripts.kts' ? [] : [LEFT_OUT]), [`android:source:copy:${FILE}`, 'fail']]);
    expect(calls).toEqual([]);
    expect(exitCode).toBe(1);
  });

  // review 2 of #284: the files that need a tool are those the stage's own walk gives to detekt, not those a glob names
  const ON_THE_FOLDER = { source: ['app/**/*.kt'], generated: [`${KT}/**`] }; // test input: takes out the folder Screen.kt, and Screen.kt is a file
  it('a Kotlin file at the path of an excluded folder is one the stage takes: held back, and no detekt starts', async () => {
    const { units, results, calls, exitCode } = await edit({ tools: 'no detekt 2', files: [KT, FILE], ...ON_THE_FOLDER });
    expect(calls.filter((c) => c.includes('-jar'))).toEqual([]);
    expect(results).toEqual([['android:compat:detekt-2', 'error'], ['android:source:not-checked', 'error'], [`android:source:copy:${FILE}`, 'fail']]);
    expect(units[1]!.detail).toContain(KT);
    expect(exitCode).toBe(2);
    expect((await edit({ tools: 'absent', files: [KT, FILE], ...ON_THE_FOLDER })).results).toEqual([...REFUSED, ['android:source:not-checked', 'error'], [`android:source:copy:${FILE}`, 'fail']]);
  });

  // issue #296: git names a changed file in one Unicode form, the folder lists the other
  it.runIf(formsAreOne()).each([['E\u0301cran', '\u00c9cran'], ['\u00c9cran', 'E\u0301cran']])('a Kotlin file listed as %j and changed as %j is checked under the listed name, and held back under the changed one', async (disk, named) => {
    const [listed, changed] = [disk, named].map((n) => KT.replace('Screen.kt', `${n}.kt`)) as [string, string];
    const prepare = (root: string) => renameSync(path.join(root, KT), path.join(root, listed));
    const checked = await edit({ files: [changed, FILE], detekt: 'answers', prepare });
    expect(checked.results).toContainEqual([`android:source:detekt:${listed}`, 'pass']);
    expect(checked.forTools).toEqual([changed]);
    const refused = await edit({ tools: 'absent', files: [changed, FILE], prepare });
    expect(refused.results).toEqual([...REFUSED, ['android:source:not-checked', 'error'], [`android:source:copy:${FILE}`, 'fail']]);
    expect(refused.units.find((u) => u.unit === 'android:source:not-checked')!.detail).toContain(changed);
  });

  it('a Kotlin file below a linked folder: the stage takes none, so it names the link, with no refusal and nothing held back', async () => {
    const linked = 'app/src/main/linked/Screen.kt';
    const prepare = (root: string) => {
      mkdirSync(path.join(root, 'elsewhere'));
      renameSync(path.join(root, KT), path.join(root, 'elsewhere/Screen.kt'));
      symlinkSync('../../../elsewhere', path.join(root, path.dirname(linked)));
    };
    expect(await edit({ tools: 'absent', files: [linked, FILE], source: ['app/**/*.kt'], prepare })).toMatchObject({
      results: [[`android:source:link:${path.dirname(linked)}`, 'error'], [`android:source:copy:${FILE}`, 'fail']], calls: [], exitCode: 2,
    });
  });

  // a folder that can be entered and not listed; root lists it all the same
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('a Kotlin file in a folder that cannot be listed: the stage says which folder, and no tool is asked for', async () => {
    const folder = path.dirname(KT);
    let locked = '';
    const prepare = (root: string) => chmodSync((locked = path.join(root, folder)), 0o311);
    try {
      const { results, calls, exitCode } = await edit({ tools: 'absent', files: [KT, FILE], prepare });
      expect(results).toEqual([[`android:source:unread:${folder}`, 'error'], [`android:source:copy:${FILE}`, 'fail']]);
      expect(calls).toEqual([]);
      expect(exitCode).toBe(2);
    } finally {
      chmodSync(locked, 0o755);
    }
  });

  // every kind of file the stage's globs can reach. Without a tool at edit: XML (its suppression markers and its strings
  // are read by izzy-ds itself; Lint, which would need Gradle, does not run at edit) and what the stage never takes (a
  // Groovy build file, a version catalog, Java, an asset, `.KT`: the stage knows Kotlin by its lower-case extension). With one: Kotlin, `.kts` build files too, since detekt judges both.
  it.each([
    ['a strings file', FILE, [[`android:source:suppressions:${FILE}`, 'pass'], [`android:source:copy:${FILE}`, 'fail']]], // read for both
    ['a layout', LAYOUT, [[`android:source:suppressions:${LAYOUT}`, 'fail']]],
    ['another values file', COLORS, [[`android:source:suppressions:${COLORS}`, 'fail']]],
    ['a drawable', DRAWABLE, [[`android:source:suppressions:${DRAWABLE}`, 'fail']]],
    ["the project's version catalog", 'gradle/libs.versions.toml', [LEFT_OUT]],
    ['a Java file', 'app/src/main/java/demo/Old.java', [LEFT_OUT]],
    ['a file ending in .KT', 'app/src/main/kotlin/demo/Upper.KT', [LEFT_OUT]],
    ['a Groovy build file', 'app/build.gradle', [LEFT_OUT]],
    ['an asset', 'app/src/main/assets/note.txt', [LEFT_OUT]],
  ] as [string, string, [string, string][]][])('%s needs no tool: the real stage starts nothing and misses nothing', async (_kind, file, expected) => {
    expect(await edit({ tools: 'absent', files: [file], source: WIDE })).toMatchObject({ results: expected, calls: [] });
  });

  it.each([['a Kotlin file', KT], ['a Kotlin build file', 'build.gradle.kts'], ['a Kotlin script on its own', 'scripts/tool.kts']])('%s needs the tools: refused, and no other Kotlin file of the project is named', async (_kind, file) => {
    expect(await edit({ tools: 'absent', files: [file], source: WIDE })).toMatchObject({ results: REFUSED, forTools: [file] });
  });

  // Where issue #145 meets issue #252: a link is no file the stage gives to a tool, so its unit needs none. The linked
  // folder is the harder one: no glob matches its own path, only the stage's walk knows that the source lies behind it.
  describe.skipIf(process.platform === 'win32')('a changed link', () => {
    const LINKED_FILE = 'app/src/main/kotlin/demo/Linked.kt';
    const LINKED_FOLDER = 'app/src/main/kotlin/linked';
    const LINKED_STRINGS = 'app/src/main/res/values-de/strings.xml';
    const prepare = (root: string) => {
      mkdirSync(path.join(root, 'elsewhere'));
      writeFileSync(path.join(root, 'elsewhere/Other.kt'), 'package demo\n');
      writeFileSync(path.join(root, 'elsewhere/strings.xml'), '<resources />\n');
      mkdirSync(path.dirname(path.join(root, LINKED_STRINGS)), { recursive: true });
      symlinkSync(path.join(root, 'elsewhere/Other.kt'), path.join(root, LINKED_FILE));
      symlinkSync(path.join(root, 'elsewhere'), path.join(root, LINKED_FOLDER));
      symlinkSync(path.join(root, 'elsewhere/strings.xml'), path.join(root, LINKED_STRINGS));
    };
    const LINKS = [['a linked Kotlin file', LINKED_FILE], ['a linked folder', LINKED_FOLDER], ['a linked strings file', LINKED_STRINGS]];

    it.each(LINKS)('%s alone: its unit, and no tool is asked for; exit 2', async (_kind, file) => {
      const { units, results, calls, asked, exitCode } = await edit({ tools: 'absent', files: [file], prepare });
      expect(results).toEqual([[`android:source:link:${file}`, 'error']]);
      expect(units[0]!.detail).toContain('does not follow links');
      expect(calls).toEqual([]);
      expect(asked).toEqual({ links: 1, files: 1, versions: 0 });
      expect(exitCode).toBe(2);
    });

    it.each(LINKS)('%s beside a Kotlin file: the refusals, the Kotlin file as not checked, and the unit of the link; exit 2', async (_kind, file) => {
      const { units, results, calls, asked, exitCode } = await edit({ tools: 'absent', files: [KT, file], prepare });
      expect(results).toEqual([...REFUSED, ['android:source:not-checked', 'error'], [`android:source:link:${file}`, 'error']]);
      const { detail } = units.find((u) => u.unit === 'android:source:not-checked')!;
      expect(detail).toContain(KT);
      expect(detail).not.toContain(file);
      expect(calls).toEqual([]);
      expect(asked).toEqual({ links: 1, files: 1, versions: 1 });
      expect(exitCode).toBe(2);
    });

    it('one the stage leaves out, beside a Kotlin file: the refusals alone, as for the Kotlin file by itself', async () => {
      const { results, asked, exitCode } = await edit({ tools: 'absent', files: [KT, LINKED_FILE], generated: [LINKED_FILE], prepare });
      expect(results).toEqual(REFUSED);
      expect(asked).toEqual({ links: 1, files: 1, versions: 1 });
      expect(exitCode).toBe(2);
    });
  });
});
