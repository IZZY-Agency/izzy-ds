// `check --tier edit` over the iOS adapter with its tools absent (issue #145), through runCheck: no Xcode, no resolved
// SwiftLint, and an izzy-ds package with no checker in it. A String Catalog needs none of them, so it is checked, alone and
// beside a Swift file that is refused. The adapter is createIosAdapter over deps that find nothing; the exec records what
// is started and starts nothing. Every file here is a test input. Nothing needs Xcode or a Mac.
import { chmodSync, mkdirSync, renameSync, rmSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createIosAdapter } from '../../../../src/adapters/ios/index.js';
import type { IosDeps } from '../../../../src/adapters/ios/deps.js';
import { runIosSource } from '../../../../src/adapters/ios/source/run-source.js';
import { runCheck } from '../../../../src/check/run.js';
import type { Compat } from '../../../../src/core/compat.js';
import type { CheckScope } from '../../../../src/core/seams.js';
import { testRegistry } from '../../../support/fixtures.js';
import { makeRepo } from '../../../support/repo.js';
import { formsAreOne } from '../../../support/unicode.js';
import { tempDir } from '../../../helpers/temp.js';
import { ctx, deps, fakeXcode, OPTIONS, repo, tools } from './support.js';

const SWIFT = 'ios/App/A.swift';
const CATALOG = 'ios/App/Localizable.xcstrings';
const TOKENS = 'ios/Kit/Tokens.swift'; // the registry names it as generated
const COMPAT: Compat = { izzyDs: '0.0.0', tools: { swiftlint: '0.65.1' } };
const CODE = '// test input\nlet a = 1\n';
const TELL = JSON.stringify({ sourceLanguage: 'en', strings: { 'Welcome!': { extractionState: 'extracted_with_value' } }, version: '1.0' }); // a copy tell
const FILES = { [SWIFT]: CODE, [CATALOG]: TELL, [TOKENS]: CODE };

interface Edit {
  files: string[];
  tools?: 'there' | 'absent' | 'no SwiftLint'; // the last: an Xcode is there, SwiftLint is not
  source?: string[];
  generated?: string[];
  translations?: string[];
  more?: Record<string, string>; // files besides FILES
  prepare?: (root: string) => void;
}

async function edit({ files, tools: which = 'absent', source = ['ios/**/*.swift'], generated = [], translations = ['ios/**/*.xcstrings'], more = {}, prepare }: Edit) {
  const ios = { level: 'strict', source, generated, translations, options: OPTIONS };
  const registry = testRegistry(['color.text.default']);
  const root = await (which === 'there' ? repo : makeRepo)({
    '.izzy-ds/config.json': JSON.stringify({ version: 1, role: 'both', prefix: 'izzy', sourceLocale: 'en', locales: ['en'], a11yLevel: 'AA', core: { level: 'observe' }, platforms: { ios }, outputs: ['ios'] }),
    'tokens-dist/registry.json': JSON.stringify({ ...registry, generated: { ...registry.generated, ios: [TOKENS] } }),
    ...FILES,
    ...more,
  });
  prepare?.(root);
  const { exec, calls } = tools();
  const found: Partial<IosDeps> = which === 'there' ? {} : { pkgRoot: tempDir('izzy-ds-ios-no-checker-'), env: { PATH: '', ...(which === 'absent' ? {} : { DEVELOPER_DIR: fakeXcode() }) } };
  const adapter = createIosAdapter(() => deps(exec, found));
  const report = await runCheck({ root, tier: 'edit', scope: { all: false, files, components: [] } }, { readOnly: true, host: 'darwin', env: {}, deps: { adapters: [adapter], coreChecks: [], compat: COMPAT } });
  const units = report.results.filter((r) => r.scope === 'ios');
  return { units, results: units.map((r): [string, string] => [r.unit, r.outcome]), calls, exitCode: report.evaluation.exitCode };
}

const COPY: [string, string] = [`ios:source:copy:${CATALOG}`, 'fail'];
const HELD: [string, string] = ['ios:source:not-checked', 'error'];

const DELETED: [string, string] = ['ios:source:deleted', 'pass'];

const LEFT_OUT: [string, string] = ['ios:source:left-out', 'pass'];

describe('a changed file the source stage leaves out, on iOS (issue #328)', () => {
  const [NO_SWIFT, NO_CATALOG] = ['it is no Swift file (.swift)', 'it is no String Catalog (.xcstrings)'];
  const PRUNED = 'it lies in a folder the Swift checks skip by its name (.izzy-ds, .build, DerivedData, Pods)';
  const rows: [string, string, Partial<Edit>, string][] = [
    ['a .strings file under wide translations', 'ios/App/fr.lproj/Localizable.strings', { translations: ['ios/**/*'] }, NO_CATALOG],
    ['a file neither walk takes', 'ios/App/View.m', { source: ['ios/**/*'], translations: ['ios/**/*'] }, `${NO_SWIFT}, and ${NO_CATALOG}`],
    ['a Swift file under node_modules', 'ios/node_modules/p/B.swift', {}, 'it lies in a node_modules folder, which the check never enters'],
    ['a Swift file under Pods', 'ios/Pods/P/B.swift', {}, PRUNED],
    ['a generated Swift file', 'ios/Gen/B.swift', { generated: ['ios/Gen/**'] }, 'platforms.ios.generated leaves it out'],
    ['a file the registry lists as generated', TOKENS, {}, "the kit's registry lists it as a file izzy-ds writes; if it is not, the registry is stale, which a check at the pr tier tells"],
    ['a file named like a folder the Swift checks skip', 'ios/App/Pods', { source: ['ios/**/*'] }, NO_SWIFT],
    ["a catalog of the kit's folder", 'ios/.izzy-ds/A.xcstrings', { translations: ['ios/.izzy-ds/*.xcstrings', 'ios/**/*.xcstrings'] }, 'it lies in a folder named .izzy-ds, which the catalog checks skip'],
  ];
  it.each(rows)('%s alone: it is named with the reason, no tool is asked for, exit 0; beside a catalog both are said', async (_kind, file, over, why) => {
    const more = { [file]: 'test input\n' };
    const alone = await edit({ ...over, files: [file], more });
    expect(alone.results).toEqual([LEFT_OUT]);
    expect(alone.units[0]!.advice).toBe(`the source stage leaves these changed paths out, so it checked none of them by itself: "${file}" (${why})`);
    expect([alone.calls, alone.exitCode]).toEqual([[], 0]);
    expect((await edit({ ...over, files: [file, CATALOG], more })).results).toEqual([LEFT_OUT, COPY]);
  });
});

describe.skipIf(process.platform === 'win32')('Swift under node_modules below a linked folder (issue #328)', () => {
  it('is left out for the link: the iOS walk would take no such file, so no unit names the link', async () => {
    const prepare = (root: string) => symlinkSync('../shared', path.join(root, 'ios/Linked'));
    const r = await edit({ files: ['ios/Linked/node_modules/B.swift'], more: { 'shared/node_modules/B.swift': CODE }, prepare });
    expect([r.results, r.exitCode]).toEqual([[LEFT_OUT], 0]);
    expect(r.units[0]!.advice).toContain('"ios/Linked/node_modules/B.swift" (it lies below "ios/Linked", a symbolic link, which the walk of the source stage does not follow)');
  });
});

// `ios/**/*.swift` and `ios/**/*.xcstrings` are what `izzy-ds add ios` writes for a project in ios/ (install/steps.ts)
describe('a clean file under the installed globs at edit, on iOS (issue #328)', () => {
  const CLEAN = 'ios/App/Clean.xcstrings';
  const more = { [CLEAN]: JSON.stringify({ sourceLanguage: 'en', strings: { Welcome: { extractionState: 'extracted_with_value' } }, version: '1.0' }) }; // test input
  it.each(['there', 'absent'] as const)('a String Catalog, the tools %s: its copy unit passes, exit 0', async (which) => {
    expect(await edit({ files: [CLEAN], tools: which, more })).toMatchObject({ results: [[`ios:source:copy:${CLEAN}`, 'pass']], exitCode: 0 });
  });
  it('a Swift file: a unit of each tool passes it; without the tools it is refused', async () => {
    const there = await edit({ files: [SWIFT], tools: 'there' });
    expect([there.results.every(([, o]) => o === 'pass'), there.results.length > 0, there.exitCode]).toEqual([true, true, 0]);
    expect(await edit({ files: [SWIFT] })).toMatchObject({ results: [['ios:compat:xcode', 'error']], exitCode: 2 });
  });
});

describe('a deleted file at edit, on iOS (issue #295)', () => {
  const gone = (file: string) => ({ files: [file], prepare: (root: string) => rmSync(path.join(root, file)) });
  it.each([SWIFT, CATALOG])('%s alone is named and fails nothing, and no tool is asked for', async (file) => {
    const { units, results, calls, exitCode } = await edit(gone(file));
    expect(results).toEqual([DELETED]);
    expect(units[0]!.advice).toContain(`: "${file}"`);
    expect([calls, exitCode]).toEqual([[], 0]);
  });

  it.each(['absent', 'there'] as const)('beside a String Catalog both are said, the tools %s', async (which) => {
    const { results, calls } = await edit({ ...gone(SWIFT), files: [SWIFT, CATALOG], tools: which });
    expect(results).toEqual([DELETED, COPY]);
    expect(calls).toEqual([]);
  });
});

describe('check --tier edit with the iOS tools absent (issue #145)', () => {
  it.each(['absent', 'no SwiftLint'] as const)('an edited String Catalog alone (%s): its copy finding, no refusal, exit 1', async (which) => {
    const { units, results, calls, exitCode } = await edit({ tools: which, files: [CATALOG] });
    expect(results).toEqual([COPY]);
    expect(units[0]!.findings.map((f) => f.rule)).toEqual(['ios/copy-exclamation']);
    expect(calls).toEqual([]);
    expect(exitCode).toBe(1);
  });

  it.each([['absent', 'xcode'], ['no SwiftLint', 'swiftlint']] as const)('a Swift file beside it (%s): the refusal, the Swift file named as not checked, and the copy finding; exit 2', async (which, tool) => {
    const { units, results, calls, exitCode } = await edit({ tools: which, files: [SWIFT, CATALOG] });
    expect(results).toEqual([[`ios:compat:${tool}`, 'error'], HELD, COPY]);
    expect(units[1]!.detail).toBe(`these files in scope were not checked, as compatibility checks of the platform failed (${tool}): "${SWIFT}"; fix the ios:compat errors and run the check again`);
    expect(calls).toEqual([]);
    expect(exitCode).toBe(2);
  });

  it('a Swift file alone: the refusal and nothing else, as before', async () => {
    expect(await edit({ files: [SWIFT] })).toMatchObject({ results: [['ios:compat:xcode', 'error']], calls: [], exitCode: 2 });
  });

  it('with the tools there both files are checked in one run', async () => {
    const { results, calls } = await edit({ tools: 'there', files: [SWIFT, CATALOG] });
    expect(results).toEqual([COPY, [`ios:source:${SWIFT}`, 'pass']]);
    expect(calls.length).toBeGreaterThan(0);
  });

  // the stage takes a scoped name for the listed one where the file system finds it by either form (review codex-1, V06; issue
  // #277), so the name it holds back is the scope's; on a volume that keeps the forms apart it names a file that is not there, and nothing is held back
  it('a Swift file whose scoped name is in another Unicode form is held back, by the name the scope gives it', async () => {
    const [listed, scoped] = ['ios/App/\u00c9cran.swift', 'ios/App/E\u0301cran.swift'];
    const { units, results } = await edit({ files: [scoped, CATALOG], more: { [listed]: CODE } });
    if (!formsAreOne()) {
      // two names there, and only the listed one is on disk: the scope names a file that is not there, and is told so
      expect(results).toEqual([DELETED, COPY]);
      expect(units[0]!.advice).toBe(`these changed paths are not there now (deleted or moved, or never there), so nothing in them was checked: "${scoped}"`);
      return;
    }
    expect(results).toEqual([['ios:compat:xcode', 'error'], HELD, COPY]);
    expect(units[1]!.detail).toContain(`: "${scoped}"; fix`);
  });

  // Swift the stage gives to no tool: it is not held back, and the stage says of it what it says with the tools there
  const link = (file: string) => (root: string) => {
    renameSync(path.join(root, SWIFT), path.join(root, 'ios/Real.swift'));
    symlinkSync('../Real.swift', path.join(root, file));
  };
  const linkedFolder = (root: string) => {
    mkdirSync(path.join(root, 'elsewhere'));
    renameSync(path.join(root, SWIFT), path.join(root, 'elsewhere/A.swift'));
    symlinkSync('../elsewhere', path.join(root, 'ios/Linked'));
  };
  it.each([
    ['under platforms.ios.generated', SWIFT, { generated: ['ios/App/A.swift'] }, [LEFT_OUT, COPY]],
    ['a token file the registry names', TOKENS, {}, [LEFT_OUT, COPY]],
    ['in Pods', 'ios/Pods/P.swift', { more: { 'ios/Pods/P.swift': CODE } }, [LEFT_OUT, COPY]],
    ['a folder of that name', 'ios/Dir.swift', { prepare: (root) => mkdirSync(path.join(root, 'ios/Dir.swift')) }, [COPY]],
    ['a link', SWIFT, { prepare: link(SWIFT) }, [COPY, [`ios:source:link:${SWIFT}`, 'error']]],
    ['below a linked folder', 'ios/Linked/A.swift', { prepare: linkedFolder }, [COPY, ['ios:source:link:ios/Linked', 'error']]],
  ] as [string, string, Partial<Edit>, [string, string][]][])('Swift that is %s asks for no tool', async (_what, file, over, said) => {
    const { results, calls } = await edit({ files: [file, CATALOG], ...over });
    expect(results).toEqual(said);
    expect(calls).toEqual([]);
    expect((await edit({ tools: 'there', files: [file, CATALOG], ...over })).results).toEqual(results);
  });

  // a folder that can be entered and not listed; root lists it all the same
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('Swift in a folder that cannot be listed: the stage says which folder, and no tool is asked for', async () => {
    let locked = '';
    try {
      const { results, calls } = await edit({
        files: ['ios/Private/B.swift', CATALOG], more: { 'ios/Private/B.swift': CODE },
        prepare: (root) => chmodSync((locked = path.join(root, 'ios/Private')), 0o311),
      });
      expect(results).toContainEqual(['ios:source:unread:ios/Private', 'error']);
      expect(results).toContainEqual(COPY);
      expect(results.filter(([u]) => u.includes('compat') || u === HELD[0])).toEqual([]);
      expect(calls).toEqual([]);
    } finally {
      chmodSync(locked, 0o755);
    }
  });

  // what a wide glob may reach besides: the stage takes no such file
  it.each(['ios/App/Info.plist', 'ios/App/View.m', 'ios/App/Upper.SWIFT'])('%s needs no tool', async (file) => {
    expect(await edit({ files: [file], source: ['ios/**/*'], more: { [file]: 'test input\n' } })).toMatchObject({ results: [LEFT_OUT], calls: [], exitCode: 0 });
  });
});

// Were the check's choice of files wrong, a Swift file that comes through is an error, never judged by tools nobody
// compared; every tool is there to start
describe('runIosSource with noTools', () => {
  it('starts nothing: a Swift file in scope is an error unit, a link and a String Catalog keep theirs', async () => {
    const root = await repo({ ...FILES });
    symlinkSync('A.swift', path.join(root, 'ios/App/Link.swift'));
    const scope: CheckScope = { all: false, files: [SWIFT, 'ios/App/Link.swift', CATALOG], components: [] };
    const run = async (noTools?: true) => {
      const { exec, calls } = tools();
      const units = await runIosSource({ ...ctx(root, { scope, translations: ['ios/**/*.xcstrings'] }), ...(noTools ? { noTools } : {}) }, deps(exec));
      return { calls: calls.length, results: units.map((u) => [u.unit, u.outcome]), detail: units.find((u) => u.unit === `ios:source:${SWIFT}`)?.detail };
    };
    const linked = ['ios:source:link:ios/App/Link.swift', 'error'];
    expect(await run(true)).toEqual({
      calls: 0, results: [COPY, [`ios:source:${SWIFT}`, 'error'], linked],
      detail: 'SwiftLint and the Swift checker did not check this file: the tools were not compared with compat.json for it; run the check again',
    });
    const free = await run(); // the same call without it starts them
    expect(free.calls).toBeGreaterThan(0);
    expect(free.results).toEqual([COPY, [`ios:source:${SWIFT}`, 'pass'], linked]);
  });
});
