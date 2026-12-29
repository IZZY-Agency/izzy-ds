// Issue #252, review 2 of #283, on `izzy-ds check` with the registered Android adapter: what a scoped run says of a link is what
// the whole run says of it. No case has a Kotlin file the stage takes, so no tool runs and an edit asks for none (issue #145);
// `toolVersions` only counts how often a run asks, which a project that lacks the tools would answer with exit 2. The
// string files are test inputs.
import { chmodSync, existsSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { androidAdapter } from '../../../src/adapters/android/index.js';
import { runCheck } from '../../../src/check/run.js';
import type { CheckScope } from '../../../src/core/seams.js';
import { keptToScope } from '../../helpers/scoped-run.js';
import { tempDir } from '../../helpers/temp.js';
import { testRegistry } from '../../support/fixtures.js';

const LOUD = '<resources>\n    <string name="loud">Saved!</string>\n</resources>\n';
const RES = 'app/src/main/res';
let root: string;
let asked: number;
beforeEach(() => {
  root = realpathSync(tempDir('izzy-android-links-'));
  asked = 0;
});
const at = (rel: string) => path.join(root, rel);
const write = (rel: string, text: string) => {
  mkdirSync(path.dirname(at(rel)), { recursive: true });
  writeFileSync(at(rel), text);
};
const link = (target: string, rel: string) => {
  mkdirSync(path.dirname(at(rel)), { recursive: true });
  symlinkSync(at(target), at(rel));
};
const configure = (android: Record<string, unknown>) => {
  write('.izzy-ds/config.json', JSON.stringify({
    version: 1, role: 'both', prefix: 'izzy', sourceLocale: 'en', locales: ['en'], a11yLevel: 'AA', core: { level: 'strict', gaps: [] },
    platforms: { android: { level: 'strict', gaps: [], source: ['app/**/*.kt'], generated: [], options: {}, ...android } },
    outputs: ['android'], outputOptions: {}, globalStyles: [], levelChanges: [],
  }));
  write('tokens-dist/registry.json', JSON.stringify(testRegistry(['color.text.default'])));
};
const adapter = { ...androidAdapter, toolVersions: async () => (asked++, {}) };
const check = (tier: 'pr' | 'edit', scope: CheckScope) =>
  runCheck({ root, tier, scope, stages: ['source'], platforms: ['android'] }, { readOnly: true, env: {}, deps: { adapters: [adapter], coreChecks: [] } });
const edit = (...files: string[]) => check('edit', { all: false, files, components: [] });
const LEFT_OUT = {
  unit: 'android:source:left-out', scope: 'android', stage: 'source', outcome: 'pass', findings: [],
  advice: 'the source stage leaves these changed paths out, so it checked none of them by itself: "node_modules/pkg/strings.xml" (it lies in a node_modules folder, which the check never enters)',
};

// `named`: the ids both runs give. The edit asks for no tool: a link is no file the stage gives to one.
const same = async (files: string[], named: string[]) => {
  const kept = keptToScope((await check('pr', { all: true })).results, files);
  expect(kept.map((u) => u.unit)).toEqual(named);
  asked = 0;
  const r = await edit(...files);
  expect(r.results).toEqual(kept);
  expect(asked).toBe(0);
};

describe.skipIf(process.platform === 'win32')("Android: a scoped run gives the whole run's answer, kept to the scope", () => {
  it('finding 6: a link its own rules leave out starts nothing: a pseudo-locale, the kit\'s folder and its output folder', async () => {
    write('shared/strings.xml', LOUD);
    const pseudo = `${RES}/values-en-rXA/strings.xml`;
    configure({ source: ['**/*.kt', '.izzy-ds/**/*.kt'], translations: [`${RES}/values-en-rXA/*.xml`, `${RES}/values-*/*.xml`] });
    const kit = ['.izzy-ds/Linked.kt', 'tokens-dist/android/Linked.kt'];
    for (const rel of [pseudo, ...kit]) link('shared/strings.xml', rel);
    for (const rel of [pseudo, ...kit]) await same([rel], []);
    link('shared/strings.xml', `${RES}/values-fr/strings.xml`);
    await same([`${RES}/values-fr/strings.xml`], [`android:source:link:${RES}/values-fr/strings.xml`]);
  });

  it.each(['a link', 'a file'])('finding 4: %s whose own name is node_modules is what the walk says it is', async (kind) => {
    configure({ translations: ['res/*'] });
    write('shared/strings.xml', LOUD);
    if (kind === 'a link') link('shared/strings.xml', 'res/node_modules');
    else write('res/node_modules', LOUD);
    await same(['res/node_modules'], [kind === 'a link' ? 'android:source:link:res/node_modules' : 'android:source:copy:res/node_modules']);
  });

  it('a string file is read by the name the folder lists, whichever Unicode form git gives', async () => {
    const [listed, named] = ['res/values/cafe\u0301.xml', 'res/values/caf\u00e9.xml'];
    configure({ translations: ['res/values/*.xml'] });
    write(listed, LOUD);
    if (!existsSync(at(named))) return; // this volume keeps the two forms apart
    await same([named], [`android:source:copy:${listed}`]);
  });

  it('a file below a link both walks reach: the link is said with both keys, as the whole run says it', async () => {
    configure({ translations: ['app/**/strings.xml'] });
    write('shared/strings.xml', LOUD);
    write('shared/A.kt', 'package demo\n'); // test input
    link('shared', 'app/linked');
    await same(['app/linked/strings.xml'], ['android:source:link:app/linked']);
    await same(['app/linked/A.kt'], ['android:source:link:app/linked']);
    expect((await edit('app/linked/A.kt')).results[0]!.detail).toContain('platforms.android.source or platforms.android.translations');
  });

  // the walk stops at the link, so it is neither the node_modules folder nor the kind that leaves the file out (issue #328)
  it('a file below a link and below a node_modules folder in it is the link; one of no kind the stage reads is left out for the link', async () => {
    write('shared/node_modules/A.kt', 'package demo\n'); // test inputs
    write('shared/note.txt', 'test input\n');
    configure({ source: ['app/**/*'] });
    link('shared', 'app/linked');
    await same(['app/linked/node_modules/A.kt'], ['android:source:link:app/linked']);
    const note = await edit('app/linked/note.txt');
    const below = (link: string) => expect.stringMatching(new RegExp(`\\(it lies below "${link}", a symbolic link, which the walk of the source stage does not follow\\)$`));
    expect([note.results.map((u) => [u.unit, u.advice]), note.evaluation.exitCode]).toEqual([[['android:source:left-out', below('app/linked')]], 0]);
    write('elsewhere/A.kt', 'package demo\n');
    link('elsewhere', 'app/node_modules'); // the folder itself is the link: no walk names it
    const inside = await edit('app/node_modules/A.kt');
    expect([inside.results.map((u) => [u.unit, u.advice]), inside.evaluation.exitCode]).toEqual([[['android:source:left-out', below('app/node_modules')]], 0]);
  });

  // issue #292
  it('a link whose name no repository path can hold is an error, named as a file of that name is', async () => {
    configure({ translations: ['res/values/*.xml'] });
    write('shared/A.kt', 'val a = 1\n');
    write('shared/strings.xml', LOUD);
    link('shared/A.kt', 'app/A\\1.kt');
    link('shared', 'app/sh\u0001');
    link('shared/strings.xml', 'res/values/s\\1.xml');
    const said = (key: string, name: string, what: string, it: string) => [`${key}:unread:"${name}"`, `"${name}" has a ${what} in its name, so izzy-ds can't check ${it}; rename it, then check again`];
    const r = await check('pr', { all: true });
    expect(r.results.map((u) => [u.unit, u.detail]).sort()).toEqual([
      said('android:source', 'app/A\\\\1.kt', 'backslash', 'it'),
      said('android:source', 'app/sh\\u0001', 'control character', 'what it holds'),
      said('android:source:copy', 'res/values/s\\\\1.xml', 'backslash', 'it'),
    ].sort());
    expect(r.results.every((u) => u.outcome === 'error')).toBe(true);
    expect(r.evaluation.exitCode).toBe(2);
  });

  // issue #294: [what, source, generated, whether the linked folder counts]
  it.each<[string, string[], string[], boolean]>([
    ['a brace that holds a slash', ['app/{one/src,two/src}/**/*.kt'], [], false],
    ['a brace that holds a slash, and the folder', ['app/{one/src,linked}/**/*.kt'], [], true],
    ['every match generated', ['app/**/*.kt', 'app/**/*.kts'], ['app/linked/**/*.kts', 'app/linked/**/*.kt'], false],
    ['every match generated, of a glob with a brace: not told', ['app/**/*.{kt,kts}'], ['app/linked/**/*.kts', 'app/linked/**/*.kt'], true],
    ['one kind generated', ['app/**/*.{kt,kts}'], ['app/linked/**/*.kt'], true],
    ['a kind the stage does not read', ['app/**/*.java'], [], false],
    ['a kind it reads', ['app/**/*.{java,xml}'], [], true],
  ])('a linked folder and %s', async (_what, source, generated, counts) => {
    write('shared/A.kt', 'val a = 1\n');
    write('res/values/strings.xml', '<resources>\n    <string name="quiet">Saved</string>\n</resources>\n');
    configure({ source, generated, translations: ['res/values/*.xml'] });
    link('shared', 'app/linked');
    const r = await check('pr', { all: true });
    expect(r.results.map((u) => [u.unit, u.outcome])).toEqual([...(counts ? [['android:source:link:app/linked', 'error']] : []), ['android:source:copy:res/values/strings.xml', 'pass']]);
    expect(r.evaluation.exitCode).toBe(counts ? 2 : 0);
  });

  it.skipIf(process.getuid?.() === 0)('a string file in a folder that cannot be listed is not lost: the folder is said', async () => {
    const dir = `${RES}/values-fr`;
    write(`${dir}/strings.xml`, LOUD);
    write(`${RES}/values/strings.xml`, LOUD);
    chmodSync(at(dir), 0o000);
    try {
      configure({ translations: [`${RES}/values*/strings.xml`] });
      await same([`${dir}/strings.xml`], [`android:source:unread:${dir}`]); // the source globs reach the folder too
      configure({ source: ['app/src/main/kotlin/**/*.kt'], translations: [`${RES}/values*/strings.xml`] });
      await same([`${dir}/strings.xml`], [`android:source:copy:unread:${dir}`]);
      await same([`${dir}/strings.xml`, `${RES}/values/strings.xml`], [`android:source:copy:unread:${dir}`, `android:source:copy:${RES}/values/strings.xml`]);
    } finally {
      chmodSync(at(dir), 0o755);
    }
  });

  // a changed path that is there, that the walk does not return and no link covers
  it('a string file in a folder the walk never enters is named and fails nothing (issue #328); one that is gone is named and fails nothing', async () => {
    configure({ translations: ['**/strings.xml'] });
    write('node_modules/pkg/strings.xml', LOUD);
    write('app/real/strings.xml', LOUD);
    const [inside, gone] = ['node_modules/pkg/strings.xml', 'app/gone/strings.xml'];
    const alone = await edit(inside);
    expect([alone.results, alone.evaluation.exitCode]).toEqual([[LEFT_OUT], 0]);
    expect((await edit(inside, 'app/real/strings.xml')).results.map((u) => u.unit)).toEqual(['android:source:left-out', 'android:source:copy:app/real/strings.xml']);
    const deleted = await edit(gone); // issue #295
    expect([deleted.results.map((u) => [u.unit, u.outcome]), deleted.evaluation.exitCode]).toEqual([[['android:source:deleted', 'pass']], 0]);
    expect((await edit(gone, 'app/real/strings.xml')).results.map((u) => u.unit)).toEqual(['android:source:deleted', 'android:source:copy:app/real/strings.xml']);
  });
});
