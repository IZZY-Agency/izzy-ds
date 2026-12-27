// Issue #252, review 2 of #283, on `izzy-ds check` with the registered Android adapter: what a scoped run says of a link is what
// the whole run says of it. No case has a Kotlin file, so no tool runs; `toolVersions` only counts how often a run asks for the
// tools, which a project that lacks them would answer with exit 2. The string files are test inputs.
import { chmodSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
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
const NONE = { unit: 'android:source:none', scope: 'android', stage: 'source', outcome: 'not-run', findings: [], detail: 'adapter returned no results' };

// `named`: the ids both runs give. An edit the whole run says nothing of a link of asks for no tool.
const same = async (files: string[], named: string[]) => {
  const kept = keptToScope((await check('pr', { all: true })).results, files);
  expect(kept.map((u) => u.unit)).toEqual(named);
  asked = 0;
  const r = await edit(...files);
  expect(r.results).toEqual(kept);
  expect(asked).toBe(named.length > 0 ? 1 : 0);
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
});
