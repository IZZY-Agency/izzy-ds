// Issue #291: an iOS source or String Catalog that is a symbolic link, or lies below a linked folder, is an error that names
// the link, in the words web and Android use; before, only a linked Swift file was. Through runCheck with createIosAdapter over
// controlled deps: the exec is a fake, so this runs on Linux too. The links are real, and every file is a test input.
import { mkdirSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { IosDeps } from '../../../../src/adapters/ios/deps.js';
import { createIosAdapter } from '../../../../src/adapters/ios/index.js';
import { runIosSource } from '../../../../src/adapters/ios/source/run-source.js';
import { runCheck } from '../../../../src/check/run.js';
import type { CheckScope } from '../../../../src/core/seams.js';
import { keptToScope } from '../../../helpers/scoped-run.js';
import { tempDir } from '../../../helpers/temp.js';
import { testRegistry } from '../../../support/fixtures.js';
import { formsAreOne } from '../../../support/unicode.js';
import { ctx, deps, OPTIONS, repo, tools } from './support.js';

const CODE = '// test input\nlet a = 1\n';
const CATALOG = JSON.stringify({ sourceLanguage: 'en', strings: { Hello: { extractionState: 'extracted_with_value' } }, version: '1.0' });
const FILES = { 'ios/App/A.swift': CODE, 'Shared/B.swift': CODE, 'Shared/Words.xcstrings': CATALOG };
const PASSED = ['ios:source:ios/App/A.swift', 'pass'];

interface Project {
  links: Record<string, string>; // link → its target, both from the root
  source?: string[];
  generated?: string[];
  translations?: string[];
  files?: Record<string, string>;
}

/** A project with its links, and `check` over it: the units of a run at the edit tier, and what the run asked of the tools. */
async function project({ links, source = ['ios/**/*.swift'], generated = [], translations = [], files = FILES }: Project) {
  const ios = { level: 'strict', source, generated, translations, options: OPTIONS };
  const root = await repo({
    '.izzy-ds/config.json': JSON.stringify({ version: 1, role: 'both', prefix: 'izzy', sourceLocale: 'en', locales: ['en'], a11yLevel: 'AA', core: { level: 'observe' }, platforms: { ios }, outputs: ['ios'] }),
    'tokens-dist/registry.json': JSON.stringify(testRegistry(['color.text.default'])),
    ...files,
  });
  for (const [link, target] of Object.entries(links)) {
    mkdirSync(path.dirname(path.join(root, link)), { recursive: true });
    symlinkSync(path.join(root, target), path.join(root, link));
  }
  const check = async (scope: CheckScope, absent = false) => {
    const { exec, calls } = tools();
    const missing: Partial<IosDeps> = absent ? { pkgRoot: tempDir('izzy-ds-ios-no-checker-'), env: { PATH: '' } } : {};
    const made = createIosAdapter(() => deps(exec, missing));
    let asked = 0;
    const adapter: typeof made = { ...made, toolVersions: (...args) => (asked++, made.toolVersions(...args)) };
    const report = await runCheck({ root, tier: 'edit', scope }, { readOnly: true, host: 'darwin', env: {}, deps: { adapters: [adapter], coreChecks: [], compat: { izzyDs: '0.0.0', tools: { swiftlint: '0.65.1' } } } });
    return { units: report.results.filter((r) => r.scope === 'ios'), asked: asked + calls.length, exitCode: report.evaluation.exitCode };
  };
  return { root, whole: () => check({ all: true }), edit: (files: string[], absent = false) => check({ all: false, files, components: [] }, absent) };
}

const short = (units: { unit: string; outcome: string }[]) => units.map((u) => [u.unit, u.outcome]);
const said = (link: string, leaveOut: string, keys = 'platforms.ios.source') =>
  `${link} is a symbolic link: izzy-ds does not follow links, so what it leads to is not checked through this link; leave the link out (${leaveOut}), and if what it leads to belongs to the project, keep that in the repository under a glob of ${keys}, then check again`;

const CATALOGS = ['ios/**/*.xcstrings'];
const NARROW = 'narrow platforms.ios.translations';
const COPY = 'platforms.ios.translations';
// [what, the project, the link's unit, its words, a file the globs take below the link]
const LINKS: [string, Project, string, string, string?][] = [
  ['a linked Swift file', { links: { 'ios/App/L.swift': 'Shared/B.swift' } }, 'ios:source:link:ios/App/L.swift', said('ios/App/L.swift', 'add ios/App/L.swift to platforms.ios.generated')],
  ['a linked folder below a glob', { links: { 'ios/App/Shared': 'Shared' } }, 'ios:source:link:ios/App/Shared', said('ios/App/Shared', 'add ios/App/Shared/** to platforms.ios.generated'), 'ios/App/Shared/B.swift'],
  ['a glob whose start folder is the link', { links: { 'mac/Kit': 'Shared' }, source: ['ios/**/*.swift', 'mac/Kit/**/*.swift'] }, 'ios:source:link:mac/Kit', said('mac/Kit', 'add mac/Kit/** to platforms.ios.generated'), 'mac/Kit/B.swift'],
  // a link to a file and one to a folder have one id, whatever the link is named
  ['a folder link named like a Swift file', { links: { 'ios/App/Dir.swift': 'Shared' } }, 'ios:source:link:ios/App/Dir.swift', said('ios/App/Dir.swift', 'add ios/App/Dir.swift and ios/App/Dir.swift/** to platforms.ios.generated'), 'ios/App/Dir.swift/B.swift'],
  ['a linked String Catalog', { links: { 'ios/App/Words.xcstrings': 'Shared/Words.xcstrings' }, translations: CATALOGS }, 'ios:source:link:ios/App/Words.xcstrings', said('ios/App/Words.xcstrings', NARROW, COPY)],
  ['a linked folder of String Catalogs', { links: { 'strings/Shared': 'Shared' }, translations: ['strings/**/*.xcstrings'] }, 'ios:source:link:strings/Shared', said('strings/Shared', NARROW, COPY), 'strings/Shared/Words.xcstrings'],
  ['a linked folder both keys reach', { links: { 'ios/App/Shared': 'Shared' }, translations: CATALOGS }, 'ios:source:link:ios/App/Shared',
    said('ios/App/Shared', 'add ios/App/Shared/** to platforms.ios.generated, and narrow platforms.ios.translations', 'platforms.ios.source or platforms.ios.translations'), 'ios/App/Shared/B.swift'],
];

describe.skipIf(process.platform === 'win32')('an iOS source or catalog that is a symbolic link (issue #291)', () => {
  // issue #277: the glob, the catalogs' glob and the changed file hold the other Unicode form than the disk lists the link under
  it.runIf(formsAreOne()).each([['ios/Caf\u00e9', 'ios/Cafe\u0301'], ['ios/Cafe\u0301', 'ios/Caf\u00e9']])('a linked folder typed as %j and listed as %j is an error of the edit, under the listed name', async (typed, listed) => {
    const both = await project({ links: { [listed]: 'Shared' }, source: ['ios/App/*.swift', `${typed}/**/*.swift`], translations: [`${typed}/**/*.xcstrings`] });
    const link = [`ios:source:link:${listed}`, 'error'];
    for (const name of [typed, listed]) {
      for (const file of ['B.swift', 'Words.xcstrings']) {
        const { units, exitCode } = await both.edit([`${name}/${file}`, 'ios/App/A.swift']);
        expect([short(units), exitCode]).toEqual([[PASSED, link], 2]);
      }
    }
    const { units, exitCode } = await both.whole();
    expect([short(units), exitCode]).toEqual([[PASSED, link], 2]);
  });

  it.each(LINKS)('%s is an error that names it, beside the checked files, and exits 2', async (_what, made, unit, words) => {
    const { units, exitCode } = await (await project(made)).whole();
    expect(units.filter((u) => u.outcome === 'error').map((u) => [u.unit, u.detail])).toEqual([[unit, words]]);
    expect(short(units)).toContainEqual(PASSED);
    expect(exitCode).toBe(2);
  });

  // issue #292
  it('a link whose name no repository path can hold is an error, named as a file of that name is', async () => {
    const links = { 'ios/App/L\\1.swift': 'Shared/B.swift', 'ios/App/Sh\u0001': 'Shared', 'ios/App/W\\1.xcstrings': 'Shared/Words.xcstrings' };
    const { units, exitCode } = await (await project({ links, translations: ['ios/**/*.xcstrings'] })).whole();
    const said = (key: string, name: string, what: string, it: string) => [`${key}:unread:"${name}"`, `"${name}" has a ${what} in its name, so izzy-ds can't check ${it}; rename it, then check again`];
    expect(units.filter((u) => u.outcome === 'error').map((u) => [u.unit, u.detail]).sort()).toEqual([
      said('ios:source', 'ios/App/L\\\\1.swift', 'backslash', 'it'),
      said('ios:source', 'ios/App/Sh\\u0001', 'control character', 'what it holds'),
      said('ios:source:copy', 'ios/App/W\\\\1.xcstrings', 'backslash', 'it'),
    ].sort());
    expect(short(units)).toContainEqual(PASSED);
    expect(exitCode).toBe(2);
  });

  // issue #294: [what, source, generated, translations, whether the linked folder counts]
  it.each<[string, string[], string[], string[], boolean]>([
    ['a brace that holds a slash', ['ios/App/*.swift', 'ios/{One/A,Two/B}/**/*.swift'], [], [], false],
    ['a brace that holds a slash, and the folder', ['ios/App/*.swift', 'ios/{One/A,Linked}/**/*.swift'], [], [], true],
    ['every match generated', ['ios/**/*.swift'], ['ios/Linked/**/*.swift'], [], false],
    ['a part generated', ['ios/**/*.swift'], ['ios/Linked/*.swift'], [], true],
    ['a kind the stage does not read', ['ios/App/*.swift', 'ios/**/*.h'], [], ['ios/**/*.strings'], false],
    ['a kind it reads as a catalog only', ['ios/App/*.swift', 'ios/**/*.h'], [], ['ios/**/*.xcstrings'], true],
  ])('a linked folder and %s', async (_what, source, generated, translations, counts) => {
    const { units, exitCode } = await (await project({ links: { 'ios/Linked': 'Shared' }, source, generated, translations })).whole();
    expect([short(units), exitCode]).toEqual(counts ? [[PASSED, ['ios:source:link:ios/Linked', 'error']], 2] : [[PASSED], 0]);
  });

  // the whole run's answer, kept to the scope; and no tool is asked for the sake of a link
  it.each(LINKS)('%s, at edit: the changed link, and a changed file below it, give the same unit, the tools there or absent', async (_what, made, unit, _words, below) => {
    const p = await project(made);
    const kept = (await p.whole()).units.filter((u) => u.unit === unit);
    expect(kept).toHaveLength(1);
    const link = Object.keys(made.links)[0]!;
    for (const file of below === undefined ? [link] : [link, below]) {
      for (const absent of [false, true]) expect(await p.edit([file], absent), `${file}, absent: ${absent}`).toEqual({ units: kept, asked: 0, exitCode: 2 });
    }
  });

  it('at edit, a link beside a Swift file: the file is checked, or held back where the tools are absent, and the link keeps its unit', async () => {
    const p = await project({ links: { 'ios/App/Shared': 'Shared' } });
    const linked = ['ios:source:link:ios/App/Shared', 'error'];
    expect(short((await p.edit(['ios/App/A.swift', 'ios/App/Shared'])).units)).toEqual([PASSED, linked]);
    expect(short((await p.edit(['ios/App/A.swift', 'ios/App/Shared'], true)).units)).toEqual([['ios:compat:xcode', 'error'], ['ios:source:not-checked', 'error'], linked]);
    expect(short((await p.edit(['ios/App/A.swift'])).units)).toEqual([PASSED]); // a link that is not in scope is not said
  });

  it('left out as the message says, a link is no error, and an edit of it starts nothing', async () => {
    const links = { 'ios/App/L.swift': 'Shared/B.swift', 'ios/App/Shared': 'Shared', 'ios/App/Dir.swift': 'Shared' };
    const p = await project({ links, generated: ['ios/App/L.swift', 'ios/App/Shared/**', 'ios/App/Dir.swift', 'ios/App/Dir.swift/**'] });
    expect(short((await p.whole()).units)).toEqual([PASSED]);
    for (const link of Object.keys(links)) expect(await p.edit([link]), link).toMatchObject({ units: [], asked: 0 });
  });

  it('a link in a folder the stage never reads, or named like one, is no error', async () => {
    const links = { 'ios/Pods/Shared': 'Shared', 'ios/App/Pods': 'Shared', 'ios/.build/L.swift': 'Shared/B.swift', 'strings/.izzy-ds': 'Shared', 'strings/node_modules': 'Shared' };
    const p = await project({ links, source: ['ios/**/*.swift', 'ios/.build/*.swift'], translations: ['strings/**/*.xcstrings', 'strings/.izzy-ds/*.xcstrings'] });
    expect(short((await p.whole()).units)).toEqual([PASSED]);
    for (const link of Object.keys(links)) expect(await p.edit([link]), link).toMatchObject({ units: [], asked: 0 });
  });

  it('several links in one scope are each said once, as the whole run says them', async () => {
    const p = await project({ links: { 'ios/App/L.swift': 'Shared/B.swift', 'ios/App/Shared': 'Shared', 'ios/App/Words.xcstrings': 'Shared/Words.xcstrings' }, translations: CATALOGS });
    const files = ['ios/App/L.swift', 'ios/App/Shared', 'ios/App/Shared/B.swift', 'ios/App/Shared/Words.xcstrings', 'ios/App/Words.xcstrings'];
    const kept = keptToScope((await p.whole()).units, files);
    expect(kept).toHaveLength(3);
    expect((await p.edit(files)).units).toEqual(kept);
  });

  // the gate has no catalog to build for, and the copy rules of the same stage name the link
  it('at pr, a linked String Catalog alone is its error, and nothing is built', async () => {
    const root = await repo(FILES);
    symlinkSync('../../Shared/Words.xcstrings', path.join(root, 'ios/App/Words.xcstrings'));
    const { exec } = tools(); // throws on any spawn but SwiftLint and the checker
    const units = await runIosSource(ctx(root, { tier: 'pr', translations: CATALOGS }), deps(exec));
    expect(short(units)).toEqual([PASSED, ['ios:source:link:ios/App/Words.xcstrings', 'error']]);
  });

  it('without any Swift file or a tool, the links are still said', async () => {
    const p = await project({ links: { 'ios/App': 'Shared' }, files: { 'Shared/B.swift': CODE } });
    const { units } = await p.whole();
    expect(short(units)).toContainEqual(['ios:source:link:ios/App', 'error']);
  });
});
