// Configs, specs, repo files, adapter results, tool versions and compat pins below are test inputs.
import { chmodSync, mkdirSync, promises as fsPromises, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { mkdir, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CACHE_DIR } from '../../src/check/cache.js';
import { canonicalJson, createDigester } from '../../src/check/digest.js';
import { affectedComponents, getGraph, type DigestExtras } from '../../src/check/graph.js';
import { prepareAdapters } from '../../src/check/prepare.js';
import { runRenderedStage, stateCoverage, type RenderedStageInput } from '../../src/check/rendered.js';
import type { CheckReport } from '../../src/check/report.js';
import { runCheck, type RunCheckExtras } from '../../src/check/run.js';
import { renderedUnitId } from '../../src/check/units.js';
import type { Compat } from '../../src/core/compat.js';
import { loadConfig } from '../../src/core/config.js';
import { readTextSafe, sha256 } from '../../src/core/safe-fs.js';
import type { CheckScope, RunCheckOptions, Spec } from '../../src/core/seams.js';
import type { CheckUnitResult, Finding, Platform, RenderConfig, Tier } from '../../src/core/types.js';
import { loadSpecs } from '../../src/spec/load.js';
import { testRegistry, testSpec } from '../support/fixtures.js';
import { git, initRepo, isolateGit } from '../support/git.js';
import { makeRepo, removeRepo, writeRepoFile } from '../support/repo.js';
import { stubAdapter, type StubAdapter, type StubInit } from '../support/stub-adapter.js';
import { tempDir } from '../helpers/temp.js';
import { formsAreOne } from '../support/unicode.js';

// The real getGraph, wrapped so a test can make one call reject.
vi.mock(import('../../src/check/graph.js'), async (importOriginal) => {
  const mod = await importOriginal();
  return { ...mod, getGraph: vi.fn(mod.getGraph) };
});

const modesHold = process.platform !== 'win32' && process.getuid?.() !== 0; // chmod 000 keeps a non-root user out
const WEB = { level: 'strict', source: ['src/**/*.{ts,tsx}'], components: ['src/components/*.tsx'], translations: ['src/locales/*.json'] };
const IOS = { level: 'strict', source: ['ios/**/*.swift'], components: ['ios/Components/*.swift'] };
const REGISTRY = testRegistry(['color.action.primary']);
// the @playwright/test pin as compat.json has it
const TOOLS = { '@playwright/test': '1.64.1' };
const COMPAT: Compat = { izzyDs: '0.0.0', tools: TOOLS };
const LIGHT: RenderConfig = { brand: 'izzy', appearance: 'light', direction: 'ltr', textSize: 'default', locale: 'en' };
const STATES = ['default', 'disabled'];
const ALL_WEB = ['Button', 'Card', 'FormRow', 'Icon'];
const ALL_IOS = ['Card', 'Icon'];
const ROUTE = 'web:rendered:route-home';
// the web stub's dependencies(): Button imports Icon; the home page (the route) imports its data file
const WEB_DEPS = { 'src/components/Button.tsx': ['src/components/Icon.tsx'], 'src/app/page.tsx': ['src/data/home.json'] };
// every web source file (sourceFiles.web): what a scope-all call passes when some component came from the cache
const WEB_SOURCES = ['src/app/page.tsx', 'src/components/Button.tsx', 'src/components/Card.tsx', 'src/components/Icon.tsx', 'src/patterns/FormRow.tsx'];

const SPECS: Spec[] = [
  testSpec({
    name: 'Icon', platforms: ['web', 'ios'], tokens: { web: [], ios: [] }, states: STATES,
    implementations: { web: 'src/components/Icon.tsx', ios: 'ios/Components/Icon.swift' }, file: 'specs/components/icon.md',
  }),
  testSpec({
    name: 'Button', builtFrom: ['Icon'], tokens: { web: [] }, states: STATES, implementations: { web: 'src/components/Button.tsx' },
    file: 'specs/components/button.md',
  }),
  testSpec({
    kind: 'pattern', name: 'FormRow', builtFrom: ['Button'], tokens: { web: [] }, states: STATES,
    implementations: { web: 'src/patterns/FormRow.tsx' }, file: 'specs/patterns/form-row.md',
  }),
  testSpec({
    name: 'Card', platforms: ['web', 'ios'], tokens: { web: [], ios: [] }, states: STATES,
    implementations: { web: 'src/components/Card.tsx', ios: 'ios/Components/Card.swift' }, file: 'specs/components/card.md',
  }),
];

function specText(s: Spec): string {
  const minTarget = { web: '24px', ios: '44pt', android: '48dp' };
  return [
    '---',
    `spec: ${s.kind === 'component' ? 'izzy-ds/component@1' : 'izzy-ds/pattern@1'}`,
    `name: ${s.name}`,
    `status: ${s.status}`,
    `platforms: [${s.platforms.join(', ')}]`,
    `built-from: [${s.builtFrom.join(', ')}]`,
    'tokens:',
    ...Object.entries(s.tokens).map(([p, names]) => `  ${p}: [${(names ?? []).join(', ')}]`),
    `states: [${s.states.join(', ')}]`,
    ...(s.kind === 'component' ? ['a11y:', '  role: button', `  min-target: { ${s.platforms.map((p) => `${p}: ${minTarget[p]}`).join(', ')} }`] : []),
    'i18n:',
    '  expansion: 40%',
    '  rtl: mirror-icon-only',
    'implementations:',
    ...Object.entries(s.implementations).map(([p, v]) => `  ${p}: ${v}`),
    'fixtures: []',
    '---',
    '',
    `# ${s.name}`,
    '',
    ...['Purpose', 'Anatomy', 'Variants and states', 'Accessibility', 'Internationalisation', 'Platform mapping', "Do's and don'ts"].flatMap(
      (h) => [`## ${h}`, '', `${[s.name, ...s.builtFrom, ...s.states].join(' ')} text`, ''],
    ),
  ].join('\n');
}

function configText(platforms: Record<string, unknown> = { web: WEB }): string {
  return JSON.stringify({
    version: 1, role: 'both', prefix: 'izzy', sourceLocale: 'en', locales: ['en', 'fr'], a11yLevel: 'AA',
    core: { level: 'observe' }, platforms, outputs: Object.keys(platforms),
  });
}

const FILES: Record<string, string> = {
  '.izzy-ds/config.json': configText(),
  'tokens-dist/registry.json': JSON.stringify(REGISTRY),
  'src/components/Icon.tsx': 'export const Icon = 1;\n',
  'src/components/Button.tsx': 'import { Icon } from "./Icon";\n',
  'src/components/Card.tsx': 'export const Card = 1;\n',
  'src/patterns/FormRow.tsx': 'import { Button } from "../components/Button";\n',
  'src/app/page.tsx': 'export default function Home() { return null; }\n',
  'src/data/home.json': '{"title":"Home"}\n',
  'src/locales/en.json': '{"ok":"OK"}\n',
  'src/locales/fr.json': '{"ok":"D\'accord"}\n',
  'tokens/color.tokens.json': '{"color":{"action":{"primary":{"$type":"color","$value":"#0a5cff"}}}}\n',
  'ios/Components/Icon.swift': 'struct Icon {}\n',
  'ios/Components/Card.swift': 'struct Card {}\n',
  ...Object.fromEntries(SPECS.map((s) => [s.file, specText(s)])),
};

const cleanup: string[] = [];
// null leaves a file out
async function repo(over: Record<string, string | null> = {}): Promise<string> {
  const files = { ...FILES, ...over };
  const root = await makeRepo(Object.fromEntries(Object.entries(files).filter((e): e is [string, string] => e[1] !== null)));
  cleanup.push(root);
  return root;
}
afterEach(async () => {
  await Promise.all(cleanup.splice(0).map(removeRepo));
  vi.mocked(getGraph).mockClear();
});

const pass = (unit: string, p: Platform, over: Partial<CheckUnitResult> = {}): CheckUnitResult => ({
  unit, scope: p, stage: 'rendered', outcome: 'pass', findings: [], ...over,
});
const stateUnit = (p: Platform, component: string, state: string) => pass(renderedUnitId(p, component, state, LIGHT), p);

/**
 * The gallery stub: one pass unit per requested state at izzy,light,ltr,default,en, plus the route unit on web when
 * `files` is non-empty or `all`. `edit` rewrites (or, returning null, drops) a unit.
 */
function gallery(p: Platform, edit: (u: CheckUnitResult) => CheckUnitResult | null = (u) => u): StubInit['run'] {
  const names = p === 'web' ? ALL_WEB : ALL_IOS;
  return (stage, scope) => {
    if (stage === 'source') return [];
    const requested = scope.all ? names : scope.components;
    const units = requested.flatMap((c) => STATES.map((s) => stateUnit(p, c, s)));
    if (p === 'web' && (scope.all || scope.files.length > 0)) units.push(pass(ROUTE, 'web'));
    return units.map(edit).filter((u): u is CheckUnitResult => u !== null);
  };
}
const webStub = (init: StubInit = {}): StubAdapter => stubAdapter('web', { dependencies: WEB_DEPS, toolVersions: TOOLS, run: gallery('web'), ...init });

function go(root: string, opts: Partial<RunCheckOptions> = {}, extras: RunCheckExtras = {}): Promise<CheckReport> {
  return runCheck(
    { root, tier: 'pr', scope: { all: true }, stages: ['rendered'], ...opts },
    { readOnly: false, host: 'darwin', env: {}, ...extras, deps: { adapters: [], coreChecks: [], compat: COMPAT, ...extras.deps } },
  );
}
const renderedCalls = (a: StubAdapter): (CheckScope | undefined)[] => a.calls.filter((c) => c.method === 'run' && c.stage === 'rendered').map((c) => c.scope);
const units = (r: CheckReport) => r.results.map((x) => x.unit);
const byUnit = (r: CheckReport, u: string) => r.results.find((x) => x.unit === u);
const coverageUnits = (r: CheckReport) => units(r).filter((u) => u.includes(':coverage:'));
// every unit the gallery stub renders for these components, plus the route, in code-unit order
const expectedUnits = (p: Platform, names: string[], route = p === 'web'): string[] =>
  [...names.flatMap((c) => STATES.map((s) => renderedUnitId(p, c, s, LIGHT))), ...(route ? [ROUTE] : [])].sort();

// The cache entries on disk, as their decoded keys: ['rendered', platform, subject, tier].
async function cacheKeys(root: string): Promise<string[][]> {
  let names: string[];
  try {
    names = await readdir(path.join(root, CACHE_DIR, 'rendered'));
  } catch {
    return [];
  }
  const keys: string[][] = [];
  for (const n of names) keys.push(JSON.parse((JSON.parse(await readTextSafe(root, `${CACHE_DIR}/rendered/${n}`)) as { key: string }).key) as string[]);
  return keys.sort((a, b) => (a.join() < b.join() ? -1 : a.join() > b.join() ? 1 : 0));
}
async function cacheEntryFile(root: string, subject: string): Promise<string | undefined> {
  for (const n of await readdir(path.join(root, CACHE_DIR, 'rendered'))) {
    const file = `${CACHE_DIR}/rendered/${n}`;
    const entry = JSON.parse(await readTextSafe(root, file)) as { key: string };
    if ((JSON.parse(entry.key) as string[])[2] === subject) return file;
  }
  return undefined;
}
async function cacheEntry(root: string, subject: string): Promise<{ results: CheckUnitResult[] } | undefined> {
  const file = await cacheEntryFile(root, subject);
  return file === undefined ? undefined : (JSON.parse(await readTextSafe(root, file)) as { results: CheckUnitResult[] });
}
const keysOf = (p: Platform, names: string[], tier: Tier): string[][] =>
  [...names, '@platform'].map((n) => ['rendered', p, n, tier]).sort((a, b) => (a.join() < b.join() ? -1 : a.join() > b.join() ? 1 : 0));

// issues #277 and #296: a name in two Unicode forms (NFC \u00f4, NFD o\u0302). A change named in the other form than the disk's
// selected no component and nothing platform-wide, so a changed component was never rendered
describe.runIf(formsAreOne()).each([
  ['NFD', 'NFC', 'Ico\u0302ne', 'Ic\u00f4ne'],
  ['NFC', 'NFD', 'Ic\u00f4ne', 'Ico\u0302ne'],
])('a file listed in %s and changed, or matched by a glob, in %s', (_d, _o, disk, other) => {
  const FULL = ['Button', 'FormRow', 'Icon'];
  const pr = async (root: string, files: string[], deps: Record<string, string[]>) => {
    const web = webStub({ dependencies: deps });
    const r = await go(root, { scope: { all: false, files, components: [] } }, { deps: { adapters: [web] } });
    return { affected: r.coverage.affected, calls: renderedCalls(web) };
  };
  const icon = `src/components/${disk}.tsx`;
  // the spec names the file in either form, as a person typed it
  it.each([['the disk', disk], ['the change', other]])('a changed implementation, its spec in the form of %s, selects the component and who is built from it', async (_what, typed) => {
    const spec = testSpec({ ...SPECS[0]!, implementations: { ...SPECS[0]!.implementations, web: `src/components/${typed}.tsx` } });
    const root = await repo({ 'src/components/Icon.tsx': null, [icon]: 'export const Icon = 1;\n', [spec.file]: specText(spec) });
    const out = await pr(root, [`src/components/${other}.tsx`], { 'src/components/Button.tsx': [icon] });
    expect(out.affected).toEqual({ web: FULL });
    expect(out.calls).toEqual([{ all: false, files: [`src/components/${other}.tsx`, 'src/components/Button.tsx'].sort(), components: FULL }]);
  });
  it('a changed data file reaches the source file that imports it', async () => {
    const root = await repo({ [`src/data/${disk}.json`]: '{}\n' });
    const out = await pr(root, [`src/data/${other}.json`], { 'src/app/page.tsx': [`src/data/${disk}.json`] });
    expect(out.calls).toEqual([{ all: false, files: ['src/app/page.tsx'], components: [] }]);
  });
  it('a gallery glob in the other form finds the gallery file, and its change selects the component', async () => {
    const web = { ...WEB, galleries: [`gallery/${other}/<component>.stories.tsx`] };
    const made = () => repo({ '.izzy-ds/config.json': configText({ web }), [`gallery/${disk}/Card.stories.tsx`]: 'export default {};\n' });
    for (const form of [disk, other]) {
      const file = `gallery/${form}/Card.stories.tsx`;
      expect(await pr(await made(), [file], {})).toEqual({ affected: { web: ['Card'] }, calls: [{ all: false, files: [file], components: ['Card'] }] });
      const graph = await vi.mocked(getGraph).mock.results.at(-1)!.value;
      expect(graph.components.Card!.inputs.web!.galleries).toEqual([`gallery/${disk}/Card.stories.tsx`]);
    }
    const root = await made();
    await rm(path.join(root, `gallery/${disk}/Card.stories.tsx`)); // deleted: only the glob tells whose it was
    expect((await pr(root, [`gallery/${disk}/Card.stories.tsx`], {})).affected).toEqual({ web: ['Card'] });
  });
  it('a global stylesheet, matched by a glob in the other form, touches every component', async () => {
    const config = JSON.stringify({ ...(JSON.parse(configText()) as object), globalStyles: [`styles/${other}/*.css`] });
    const root = await repo({ '.izzy-ds/config.json': config, [`styles/${disk}/a.css`]: 'a {}\n' });
    for (const form of [disk, other]) expect((await pr(root, [`styles/${form}/a.css`], {})).affected).toEqual({ web: ALL_WEB });
  });
  it('what a shared gallery file imports, matched by a glob in the other form, touches every component', async () => {
    const web = { ...WEB, galleries: [`gallery/${other}/index.tsx`] };
    const root = await repo({ '.izzy-ds/config.json': configText({ web }), [`gallery/${disk}/index.tsx`]: 'export {};\n', 'shared/data.json': '{}\n' });
    expect((await pr(root, ['shared/data.json'], { [`gallery/${disk}/index.tsx`]: ['shared/data.json'] })).affected).toEqual({ web: ALL_WEB });
  });
  it('a source file of a platform whose imports are not known, matched by a glob in the other form, affects every component', async () => {
    const root = await repo({ '.izzy-ds/config.json': configText({ web: { ...WEB, source: [`pages/${other}/*.tsx`] } }), [`pages/${disk}/a.tsx`]: 'export {};\n' });
    await go(root, {}, { deps: { adapters: [webStub({ dependencies: null })] } });
    const graph = await vi.mocked(getGraph).mock.results.at(-1)!.value;
    for (const form of [disk, other]) expect(affectedComponents(graph, [`pages/${form}/a.tsx`])).toEqual({ web: ALL_WEB });
  });
  it('a translation, matched by a glob in the other form, touches every component', async () => {
    const web = { ...WEB, translations: [`i18n/${other}/*.json`] };
    const root = await repo({ '.izzy-ds/config.json': configText({ web }), [`i18n/${disk}/en.json`]: '{}\n' });
    for (const form of [disk, other]) expect((await pr(root, [`i18n/${form}/en.json`], {})).affected).toEqual({ web: ALL_WEB });
  });
});

describe('runRenderedStage through runCheck: targets and the adapter scope', () => {
  it("pr with files ['src/components/Icon.tsx'] → run called once with the graph's affected components", async () => {
    const root = await repo();
    const web = webStub();
    const r = await go(root, { scope: { all: false, files: ['src/components/Icon.tsx'], components: [] } }, { deps: { adapters: [web] } });
    // Button.tsx imports Icon.tsx, so it's a source file the change reaches (its closure holds a scope file)
    expect(renderedCalls(web)).toEqual([
      { all: false, files: ['src/components/Button.tsx', 'src/components/Icon.tsx'], components: ['Button', 'FormRow', 'Icon'] },
    ]);
    expect(units(r)).toEqual(expectedUnits('web', ['Button', 'FormRow', 'Icon']));
    expect(r.coverage.affected).toEqual({ web: ['Button', 'FormRow', 'Icon'] });
  });

  it('pr with scope components [Icon, Card] and files [Icon.tsx] → the sorted, unique union', async () => {
    const root = await repo();
    const web = webStub();
    await go(root, { scope: { all: false, files: ['src/components/Icon.tsx'], components: ['Icon', 'Card'] } }, { deps: { adapters: [web] } });
    expect(renderedCalls(web)).toEqual([
      { all: false, files: ['src/components/Button.tsx', 'src/components/Icon.tsx'], components: ['Button', 'Card', 'FormRow', 'Icon'] },
    ]);
  });

  it('a scope component that does not list the platform, or has no spec, is not a target', async () => {
    const root = await repo({ '.izzy-ds/config.json': configText({ web: WEB, ios: IOS }) });
    const web = webStub();
    const ios = stubAdapter('ios', { dependencies: null, run: gallery('ios') });
    const r = await go(root, { scope: { all: false, files: [], components: ['Button', 'Nope'] } }, { deps: { adapters: [web, ios] } });
    // no @platform hit: the platform-wide work comes too, with every source file (PR #10 C2)
    expect(renderedCalls(web)).toEqual([{ all: false, files: WEB_SOURCES, components: ['Button'] }]);
    // ios is unresolved (dependencies() null): nothing narrows it, so it renders everything (PR #10 C4)
    expect(renderedCalls(ios)).toEqual([{ all: true }]);
    expect(units(r).filter((u) => u.startsWith('ios:'))).toEqual(expectedUnits('ios', ALL_IOS));
  });

  it('no target, no file and no @platform hit → the platform-wide work still runs with every source file, never unaffected', async () => {
    const root = await repo({ 'README.md': '# Readme\n' });
    const web = webStub();
    const r = await go(root, { scope: { all: false, files: ['README.md'], components: [] } }, { deps: { adapters: [web] } });
    expect(renderedCalls(web)).toEqual([{ all: false, files: WEB_SOURCES, components: [] }]);
    expect(units(r)).toEqual([ROUTE]);
    expect(r.coverage.affected).toEqual({ web: [] });
    expect(r.evaluation.exitCode).toBe(0);
    expect(await cacheKeys(root)).toEqual([['rendered', 'web', '@platform', 'pr']]);
  });

  it('nothing affected but @platform served from the cache → the cached units stand, no unaffected unit', async () => {
    const root = await repo({ 'README.md': '# Readme\n' });
    const web = webStub();
    await go(root, {}, { deps: { adapters: [web] } });
    const r = await go(root, { scope: { all: false, files: ['README.md'], components: [] } }, { deps: { adapters: [web] } });
    expect(renderedCalls(web)).toEqual([{ all: true }]);
    expect(units(r)).toEqual([ROUTE]);
  });

  it('every target served from the cache, @platform missed and no file → the cached units stand, and the platform-wide work runs', async () => {
    const root = await repo();
    const web = webStub();
    await go(root, {}, { deps: { adapters: [web] } });
    await writeRepoFile(root, 'src/app/page.tsx', 'export default function Home() { return 1; }\n'); // reaches @platform only
    const r = await go(root, { scope: { all: false, files: [], components: ['Card'] } }, { deps: { adapters: [web] } });
    expect(renderedCalls(web)).toEqual([{ all: true }, { all: false, files: WEB_SOURCES, components: [] }]);
    expect(units(r)).toEqual(expectedUnits('web', ['Card']));
    expect(r.coverage.platforms.web!.cached).toEqual(['Card']);
  });

  it("the adapter called and returning nothing → still not-run 'web:rendered:none', never unaffected; exit 1 at strict", async () => {
    const root = await repo();
    const web = webStub({ run: () => [] });
    const r = await go(root, { scope: { all: false, files: ['src/components/Card.tsx'], components: [] } }, { deps: { adapters: [web] } });
    expect(renderedCalls(web)).toEqual([{ all: false, files: ['src/components/Card.tsx'], components: ['Card'] }]);
    expect(units(r)).toEqual(['web:rendered:none']);
    expect(r.evaluation.exitCode).toBe(1);
  });

  it('a narrowed run changing a global input (a token file) → the adapter gets every source file; the route re-runs and is re-cached', async () => {
    const root = await repo();
    const web = webStub();
    await go(root, {}, { deps: { adapters: [web] } });
    await writeRepoFile(root, 'tokens/color.tokens.json', '{"color":{"action":{"primary":{"$type":"color","$value":"#0047cc"}}}}\n');
    const scope: CheckScope = { all: false, files: ['tokens/color.tokens.json'], components: [] };
    const r = await go(root, { scope }, { deps: { adapters: [web] } });
    expect(renderedCalls(web)).toEqual([{ all: true }, { all: false, files: WEB_SOURCES, components: ALL_WEB }]);
    expect(units(r)).toEqual(expectedUnits('web', ALL_WEB));
    // re-cached: the same narrowed run again renders nothing
    const again = await go(root, { scope }, { deps: { adapters: [web] } });
    expect(renderedCalls(web)).toHaveLength(2);
    expect(units(again)).toEqual(units(r));
  });

  it('nightly with a narrowed scope → run called with { all: true }', async () => {
    const root = await repo();
    const web = webStub();
    const r = await go(root, { tier: 'nightly', scope: { all: false, files: ['src/components/Icon.tsx'], components: [] } }, { deps: { adapters: [web] } });
    expect(renderedCalls(web)).toEqual([{ all: true }]);
    expect(units(r)).toEqual(expectedUnits('web', ALL_WEB));
    expect(r.coverage.affected).toBe('all');
  });

  it('two identical nightly runs → run called twice, no unit id twice in the second run, nothing served from the cache', async () => {
    const root = await repo();
    const web = webStub();
    const first = await go(root, { tier: 'nightly' }, { deps: { adapters: [web] } });
    const second = await go(root, { tier: 'nightly' }, { deps: { adapters: [web] } });
    expect(renderedCalls(web)).toEqual([{ all: true }, { all: true }]);
    expect(new Set(units(second)).size).toBe(units(second).length);
    expect(second.results).toEqual(first.results);
    expect(second.coverage.platforms.web!.cached).toEqual([]);
    // nightly writes its own entries, never read
    expect(await cacheKeys(root)).toEqual(keysOf('web', ALL_WEB, 'nightly'));
  });

  it('a nightly run never reads the cache: a unit the previous nightly stored but this one did not render is not reported', async () => {
    const root = await repo();
    await go(root, { tier: 'nightly' }, { deps: { adapters: [webStub()] } });
    // same inputs, but this render leaves out Card/disabled: only a cache read could bring it back
    const dropped = renderedUnitId('web', 'Card', 'disabled', LIGHT);
    const r = await go(root, { tier: 'nightly' }, { deps: { adapters: [webStub({ run: gallery('web', (u) => (u.unit === dropped ? null : u)) })] } });
    expect(units(r)).not.toContain(dropped);
    expect(coverageUnits(r)).toEqual(['web:coverage:Card/disabled']);
  });
});

describe('runRenderedStage through runCheck: errors', () => {
  it("run() throwing on rendered → error 'web:rendered', no coverage units, nothing cached", async () => {
    const root = await repo();
    const web = webStub({ run: (stage) => (stage === 'source' ? [] : new Error('browser did not start')) });
    const r = await go(root, {}, { deps: { adapters: [web] } });
    expect(r.results).toEqual([
      { unit: 'web:rendered', scope: 'web', stage: 'rendered', outcome: 'error', findings: [], detail: 'browser did not start' },
    ]);
    expect(await cacheKeys(root)).toEqual([]);
  });

  it("run() throwing while other components come from the cache → 'web:rendered', and no coverage units for the requested ones", async () => {
    const root = await repo();
    await go(root, {}, { deps: { adapters: [webStub()] } });
    await writeRepoFile(root, 'src/components/Card.tsx', 'export const Card = 2;\n');
    const web = webStub({ run: (stage) => (stage === 'source' ? [] : new Error('browser did not start')) });
    const r = await go(root, {}, { deps: { adapters: [web] } });
    expect(renderedCalls(web)).toEqual([{ all: false, files: WEB_SOURCES, components: ['Card'] }]);
    expect(byUnit(r, 'web:rendered')).toMatchObject({ outcome: 'error', detail: 'browser did not start' });
    expect(coverageUnits(r)).toEqual([]);
    expect(r.coverage.platforms.web!.cached).toEqual(['Button', 'FormRow', 'Icon']);
  });

  it("run() returning [] when components were requested → not-run 'web:rendered:none', no coverage units, nothing cached", async () => {
    const root = await repo();
    const web = webStub({ run: () => [] });
    const r = await go(root, { scope: { all: false, files: [], components: ['Card'] } }, { deps: { adapters: [web] } });
    expect(r.results).toEqual([
      { unit: 'web:rendered:none', scope: 'web', stage: 'rendered', outcome: 'not-run', findings: [], detail: 'adapter returned no results' },
    ]);
    expect(await cacheKeys(root)).toEqual([]);
  });

  it("run() returning [] for files only (no component requested) → pass 'web:rendered:unaffected', exit 0 at strict, also from the cache", async () => {
    const root = await repo();
    const web = webStub({ run: () => [] });
    const scope: CheckScope = { all: false, files: ['src/app/page.tsx'], components: [] };
    const unaffected: CheckUnitResult = {
      unit: 'web:rendered:unaffected', scope: 'web', stage: 'rendered', outcome: 'pass', findings: [], detail: 'no component or route is affected by this change',
    };
    const r = await go(root, { scope }, { deps: { adapters: [web] } });
    expect(renderedCalls(web)).toEqual([{ all: false, files: ['src/app/page.tsx'], components: [] }]);
    expect(r.results).toEqual([unaffected]);
    expect(r.evaluation.exitCode).toBe(0);
    // issue #36: a call that answered nothing at all is never cached under @platform, so the same run again asks again
    expect(await cacheKeys(root)).toEqual([]);
    const again = await go(root, { scope }, { deps: { adapters: [web] } });
    expect(renderedCalls(web)).toHaveLength(2);
    expect(again.results).toEqual([unaffected]);
    expect(again.evaluation.exitCode).toBe(0);
  });

  // Issue #36. Invariant: '@platform' holds only a platform-wide answer some call actually gave. An adapter that answers
  // [] to a files call, where a full call reports a platform-wide not-run, can't make the next full run skip it.
  it('an empty answer to a files call is not cached as the platform-wide result, so a full run still asks for it', async () => {
    const root = await repo();
    const setup = { unit: 'web:rendered:setup', scope: 'web' as const, stage: 'rendered' as const, outcome: 'not-run' as const, findings: [], detail: 'no browser (test input)' };
    const states = gallery('web')!;
    const web = webStub({
      run: (stage, scope) => (stage === 'source' ? [] : scope.all ? [setup] : scope.files.length > 0 ? [] : states(stage, scope)),
    });
    await go(root, { scope: { all: false, files: ['src/app/page.tsx'], components: [] } }, { deps: { adapters: [web] } });
    const full = await go(root, {}, { deps: { adapters: [web] } });
    expect(renderedCalls(web).at(-1)).toEqual({ all: true });
    expect(full.results.find((u) => u.unit === 'web:rendered:setup')).toMatchObject({ outcome: 'not-run' });
    expect(full.evaluation.exitCode).toBe(1);
  });

  // PR #47 review W06. A '@platform' entry an earlier format wrote may hold a files call's unanswered []; the format
  // was raised, so such an entry is never read, and a full run still asks for the platform-wide answer.
  it("an empty '@platform' entry in the previous format is never read after the upgrade", async () => {
    const root = await repo();
    const setup = { unit: 'web:rendered:setup', scope: 'web' as const, stage: 'rendered' as const, outcome: 'not-run' as const, findings: [], detail: 'no browser (test input)' };
    const states = gallery('web')!;
    let broken = false;
    const web = webStub({ run: (stage, scope) => (stage === 'source' ? [] : broken && (scope.all || scope.files.length > 0) ? [setup] : states(stage, scope)) });
    await go(root, { scope: { all: false, files: ['src/app/page.tsx'], components: [] } }, { deps: { adapters: [web] } });
    // the entry as format 2 code wrote it for an unanswered files call: the same key and digest, no results (test input)
    const file = (await cacheEntryFile(root, '@platform'))!;
    const old = JSON.parse(await readTextSafe(root, file)) as Record<string, unknown>;
    await writeFile(path.join(root, file), JSON.stringify({ ...old, version: 2, results: [] }));
    broken = true;
    const full = await go(root, {}, { deps: { adapters: [web] } });
    expect(renderedCalls(web).at(-1)).toEqual({ all: true });
    expect(full.results.find((u) => u.unit === 'web:rendered:setup')).toMatchObject({ outcome: 'not-run' });
    expect(full.evaluation.exitCode).toBe(1);
  });

  // PR #47 review W12. A call that owed the platform-wide answer and gave none drops the same-digest '@platform' entry
  // it could not refresh, so a later run that reads the cache asks again instead of reusing it.
  it("a call that owed the platform-wide answer and gave none drops the '@platform' entry, also when the cache isn't read", async () => {
    const root = await repo();
    const setup = { unit: 'web:rendered:setup', scope: 'web' as const, stage: 'rendered' as const, outcome: 'not-run' as const, findings: [], detail: 'no browser (test input)' };
    const states = gallery('web')!;
    let mode: 'ok' | 'silent' | 'broken' = 'ok';
    const web = webStub({
      run: (stage, scope) => (stage === 'source' ? [] : mode === 'silent' && !scope.all && scope.files.length > 0 ? [] : mode === 'broken' && (scope.all || scope.files.length > 0) ? [setup] : states(stage, scope)),
    });
    const files: CheckScope = { all: false, files: ['src/app/page.tsx'], components: [] };
    await go(root, { scope: files }, { deps: { adapters: [web] } });
    expect((await cacheKeys(root)).map((k) => k[2])).toContain('@platform');
    mode = 'silent';
    await go(root, { scope: files }, { env: { CI: 'true' }, deps: { adapters: [web] } }); // CI: written, not read
    expect((await cacheKeys(root)).map((k) => k[2])).not.toContain('@platform');
    mode = 'broken';
    const full = await go(root, {}, { deps: { adapters: [web] } });
    expect(renderedCalls(web).at(-1)).toEqual({ all: true });
    expect(full.evaluation.exitCode).toBe(1);
  });

  it.skipIf(process.platform === 'win32')(
    "a graph input that is a symlink leading outside the repo → error 'web:rendered'; the adapter is not called",
    async () => {
      const outside = tempDir('izzy-ds-outside-');
      cleanup.push(outside);
      await writeFile(path.join(outside, 'Card.tsx'), 'export const Card = 1;\n');
      const root = await repo({ 'src/components/Card.tsx': null });
      await symlink(path.join(outside, 'Card.tsx'), path.join(root, 'src/components/Card.tsx'));
      const web = webStub();
      const r = await go(root, {}, { deps: { adapters: [web] } });
      expect(renderedCalls(web)).toEqual([]);
      expect(r.results).toEqual([
        { unit: 'web:rendered', scope: 'web', stage: 'rendered', outcome: 'error', findings: [], detail: expect.stringContaining('src/components/Card.tsx') },
      ]);
      expect(await cacheKeys(root)).toEqual([]);
    },
  );

  it.skipIf(process.platform === 'win32')(
    'nightly and readOnly (no cache read or write) digest nothing, so the same symlink is not an error there',
    async () => {
      const outside = tempDir('izzy-ds-outside-');
      cleanup.push(outside);
      await writeFile(path.join(outside, 'Card.tsx'), 'export const Card = 1;\n');
      const root = await repo({ 'src/components/Card.tsx': null });
      await symlink(path.join(outside, 'Card.tsx'), path.join(root, 'src/components/Card.tsx'));
      const web = webStub();
      const r = await go(root, { tier: 'nightly' }, { readOnly: true, builds: true, deps: { adapters: [web] } });
      expect(renderedCalls(web)).toEqual([{ all: true }]);
      expect(units(r)).toEqual(expectedUnits('web', ALL_WEB));
    },
  );

  it('the graph failing to build → core:graph error; rendered runs everything with { all: true } and caches nothing', async () => {
    const root = await repo();
    vi.mocked(getGraph).mockRejectedValueOnce(new Error('EMFILE: too many open files'));
    const web = webStub();
    const r = await go(root, { scope: { all: false, files: ['src/components/Icon.tsx'], components: [] } }, { deps: { adapters: [web] } });
    expect(byUnit(r, 'core:graph')).toMatchObject({ outcome: 'error', detail: 'EMFILE: too many open files' });
    expect(renderedCalls(web)).toEqual([{ all: true }]);
    expect(await cacheKeys(root)).toEqual([]);
  });
});

describe('runRenderedStage through runCheck: the cache', () => {
  it('a second identical pr run with scope all → run not called, identical results and findings, every component cached', async () => {
    const root = await repo();
    // Card/disabled fails with a finding, so the cached result carries one
    const contrast: Finding = {
      rule: 'web/axe/color-contrast', scope: 'web', stage: 'rendered', message: 'contrast 3.1:1 is below 4.5:1',
      render: { component: 'Card', state: 'disabled', config: LIGHT, element: 'button.card' },
    };
    const web = webStub({
      run: gallery('web', (u) => (u.unit === renderedUnitId('web', 'Card', 'disabled', LIGHT) ? { ...u, outcome: 'fail', findings: [contrast] } : u)),
    });
    const first = await go(root, {}, { deps: { adapters: [web] } });
    const second = await go(root, {}, { deps: { adapters: [web] } });
    expect(renderedCalls(web)).toEqual([{ all: true }]);
    expect(second.results).toEqual(first.results);
    expect(second.findings).toEqual(first.findings);
    expect(second.findings.map((f) => f.rule)).toEqual(['web/axe/color-contrast']);
    expect(second.evaluation).toEqual(first.evaluation);
    expect(first.coverage.platforms.web!.cached).toEqual([]);
    expect(second.coverage.platforms.web!.cached).toEqual(ALL_WEB);
    expect(second.coverage.platforms.web!.states).toEqual(first.coverage.platforms.web!.states);
    expect(await cacheKeys(root)).toEqual(keysOf('web', ALL_WEB, 'pr'));
  });

  it('editing Icon.tsx between runs → Button, FormRow and Icon re-render; Card comes from the cache', async () => {
    const root = await repo();
    const web = webStub();
    const first = await go(root, {}, { deps: { adapters: [web] } });
    await writeRepoFile(root, 'src/components/Icon.tsx', 'export const Icon = 2;\n');
    const second = await go(root, {}, { deps: { adapters: [web] } });
    expect(renderedCalls(web)).toEqual([{ all: true }, { all: false, files: WEB_SOURCES, components: ['Button', 'FormRow', 'Icon'] }]);
    expect(second.coverage.platforms.web!.cached).toEqual(['Card']);
    expect(units(second)).toEqual(units(first));
  });

  // issue #121: on main the second run served all four components and the route from the cache, and exited 0
  it.skipIf(!modesHold)('a source folder that cannot be listed → an error names it, and no stored result is reused for inputs nobody read', async () => {
    const root = await repo({ 'src/locked/Hero.tsx': 'export const Hero = 1;\n' });
    const locked = path.join(root, 'src/locked');
    chmodSync(locked, 0o000);
    try {
      await go(root, {}, { deps: { adapters: [webStub()] } });
      chmodSync(locked, 0o755);
      await writeRepoFile(root, 'src/locked/Hero.tsx', 'export const Hero = 2;\n');
      chmodSync(locked, 0o000);
      const web = webStub();
      const second = await go(root, {}, { deps: { adapters: [web] } });
      expect(renderedCalls(web)).toEqual([{ all: true }]);
      expect(await cacheKeys(root)).toEqual([]);
      expect(byUnit(second, 'web:dependencies:unread:src/locked')).toMatchObject({ outcome: 'error', scope: 'web', stage: 'spec' });
      expect(second.evaluation.exitCode).toBe(2);
    } finally {
      chmodSync(locked, 0o755);
    }
  });

  // review 1 of #255, finding 17: here every stored result is there to be taken, and no digest changes
  it.skipIf(!modesHold)('a folder that cannot be listed any more → the stored results are not used', async () => {
    const root = await repo();
    const locked = path.join(root, 'src/locked');
    mkdirSync(locked);
    await go(root, {}, { deps: { adapters: [webStub()] } });
    const stored = await cacheKeys(root);
    expect(stored).toEqual(keysOf('web', ALL_WEB, 'pr'));
    const warm = webStub();
    expect((await go(root, {}, { deps: { adapters: [warm] } })).coverage.platforms.web!.cached).toEqual(ALL_WEB);
    expect(renderedCalls(warm)).toEqual([]);
    chmodSync(locked, 0o000);
    try {
      const web = webStub();
      const r = await go(root, {}, { deps: { adapters: [web] } });
      expect(renderedCalls(web)).toEqual([{ all: true }]);
      expect(r.coverage.platforms.web!.cached).toEqual([]);
      expect(await cacheKeys(root)).toEqual(stored);
    } finally {
      chmodSync(locked, 0o755);
    }
  });

  it.skipIf(!modesHold)('a source folder that cannot be listed is said for the platforms the run was asked for', async () => {
    const root = await repo({ '.izzy-ds/config.json': configText({ web: WEB, ios: IOS }), 'src/locked/Hero.tsx': 'export const Hero = 1;\n' });
    const locked = path.join(root, 'src/locked');
    chmodSync(locked, 0o000);
    try {
      const run = (platforms: Platform[]) => go(root, { platforms }, { deps: { adapters: [webStub(), stubAdapter('ios', { toolVersions: {}, run: gallery('ios') })] } });
      expect(units(await run(['ios'])).filter((u) => u.includes(':unread:'))).toEqual([]);
      expect(units(await run(['web', 'ios'])).filter((u) => u.includes(':unread:'))).toEqual(['web:dependencies:unread:src/locked']);
    } finally {
      chmodSync(locked, 0o755);
    }
  });

  it('a tool version change between runs → everything re-renders', async () => {
    const root = await repo();
    await go(root, {}, { deps: { adapters: [webStub()] } });
    // test input: a newer @playwright/test, pinned by a newer compat.json
    const newer = { '@playwright/test': '1.65.0' };
    const web = webStub({ toolVersions: newer });
    const r = await go(root, {}, { deps: { adapters: [web], compat: { izzyDs: '0.0.0', tools: newer } } });
    expect(renderedCalls(web)).toEqual([{ all: true }]);
    expect(r.coverage.platforms.web!.cached).toEqual([]);
  });

  it('the same inputs on another host OS or architecture → a miss; the same host again → a hit', async () => {
    const root = await repo();
    const web = webStub();
    const deps = { adapters: [web] };
    await go(root, {}, { host: 'linux', arch: 'x64', deps });
    await go(root, {}, { host: 'darwin', arch: 'x64', deps });
    await go(root, {}, { host: 'darwin', arch: 'arm64', deps });
    const again = await go(root, {}, { host: 'darwin', arch: 'arm64', deps });
    expect(renderedCalls(web)).toEqual([{ all: true }, { all: true }, { all: true }]);
    expect(again.coverage.platforms.web!.cached).toEqual(ALL_WEB);
  });

  it('pr then nightly → nightly reuses nothing; nightly then pr → pr reuses nothing', async () => {
    const root = await repo();
    const web = webStub();
    await go(root, {}, { deps: { adapters: [web] } });
    const nightly = await go(root, { tier: 'nightly' }, { deps: { adapters: [web] } });
    expect(renderedCalls(web)).toEqual([{ all: true }, { all: true }]);
    expect(nightly.coverage.platforms.web!.cached).toEqual([]);

    const other = await repo();
    const web2 = webStub();
    await go(other, { tier: 'nightly' }, { deps: { adapters: [web2] } });
    const pr = await go(other, {}, { deps: { adapters: [web2] } });
    expect(renderedCalls(web2)).toEqual([{ all: true }, { all: true }]);
    expect(pr.coverage.platforms.web!.cached).toEqual([]);
    expect(await cacheKeys(other)).toEqual([...keysOf('web', ALL_WEB, 'nightly'), ...keysOf('web', ALL_WEB, 'pr')].sort((a, b) => (a.join() < b.join() ? -1 : 1)));
  });

  it('ios with dependencies null → nothing for ios in the cache, and every run renders all ios components', async () => {
    const root = await repo({ '.izzy-ds/config.json': configText({ web: WEB, ios: IOS }) });
    const web = webStub();
    const ios = stubAdapter('ios', { dependencies: null, run: gallery('ios') });
    const adapters = [web, ios];
    await go(root, {}, { deps: { adapters } });
    const second = await go(root, {}, { deps: { adapters } });
    await go(root, { scope: { all: false, files: ['ios/Components/Card.swift'], components: [] } }, { deps: { adapters } });
    expect(renderedCalls(ios)).toEqual([{ all: true }, { all: true }, { all: true }]);
    expect(renderedCalls(web)).toEqual([{ all: true }]); // web is resolved: served from the cache, and Card.swift isn't a web file
    expect(units(second).filter((u) => u.startsWith('ios:'))).toEqual(expectedUnits('ios', ALL_IOS));
    expect(second.coverage.platforms.ios!.cached).toEqual([]);
    expect((await cacheKeys(root)).filter((k) => k[1] === 'ios')).toEqual([]);
  });

  it('web with dependencies null → web never reads or writes the cache', async () => {
    const root = await repo();
    const web = webStub({ dependencies: null });
    await go(root, {}, { deps: { adapters: [web] } });
    await go(root, {}, { deps: { adapters: [web] } });
    expect(renderedCalls(web)).toEqual([{ all: true }, { all: true }]);
    expect(await cacheKeys(root)).toEqual([]);
  });

  it("a component with an error unit isn't cached and re-renders next run", async () => {
    const root = await repo();
    let calls = 0;
    const crashOnce: StubInit['run'] = (stage, scope) => {
      if (stage === 'rendered') calls++;
      return gallery('web', (u) =>
        calls === 1 && u.unit === renderedUnitId('web', 'Card', 'disabled', LIGHT) ? { ...u, outcome: 'error', detail: 'page crashed' } : u,
      )!(stage, scope);
    };
    const web = webStub({ run: crashOnce });
    const first = await go(root, {}, { deps: { adapters: [web] } });
    expect(byUnit(first, renderedUnitId('web', 'Card', 'disabled', LIGHT))).toMatchObject({ outcome: 'error' });
    expect(await cacheKeys(root)).toEqual(keysOf('web', ['Button', 'FormRow', 'Icon'], 'pr'));
    const second = await go(root, {}, { deps: { adapters: [web] } });
    // the route is served from @platform, so no files: only Card renders
    expect(renderedCalls(web)).toEqual([{ all: true }, { all: false, files: [], components: ['Card'] }]);
    expect(byUnit(second, renderedUnitId('web', 'Card', 'disabled', LIGHT))).toMatchObject({ outcome: 'pass' });
    expect(second.coverage.platforms.web!.cached).toEqual(['Button', 'FormRow', 'Icon']);
    expect(units(second)).toEqual(expectedUnits('web', ALL_WEB));
  });

  // review 1 of #355, finding 3: a pass or a fail whose unit left a step out is measured again, as an error is
  it.each(['pass', 'fail'] as const)("a component with a partial %s isn't cached, and the next run measures it whole", async (outcome) => {
    const root = await repo();
    let calls = 0;
    const id = renderedUnitId('web', 'Card', 'disabled', LIGHT);
    const web = webStub({ run: (stage, scope) => {
      if (stage === 'rendered') calls++;
      return gallery('web', (u) => (calls === 1 && u.unit === id ? { ...u, outcome, partial: true } : u))!(stage, scope);
    } });
    expect(byUnit(await go(root, {}, { deps: { adapters: [web] } }), id)).toMatchObject({ outcome, partial: true });
    expect(await cacheKeys(root)).toEqual(keysOf('web', ['Button', 'FormRow', 'Icon'], 'pr'));
    const second = await go(root, {}, { deps: { adapters: [web] } });
    expect(renderedCalls(web)).toEqual([{ all: true }, { all: false, files: [], components: ['Card'] }]);
    expect(byUnit(second, id)).toEqual(pass(id, 'web'));
  });

  // a route judged in part (a long page, one with a dialog open) says nothing of the components: only its own entry is left out
  it('a partial route keeps @platform out of the cache, and the components in it', async () => {
    const root = await repo();
    const web = webStub({ run: (stage, scope) => gallery('web', (u) => (u.unit === ROUTE ? { ...u, partial: true } : u))!(stage, scope) });
    await go(root, {}, { deps: { adapters: [web] } });
    expect(await cacheKeys(root)).toEqual(keysOf('web', ALL_WEB, 'pr').filter((k) => k[2] !== '@platform'));
  });

  it('scope all with no component hit but an @platform hit → the components alone, never { all: true }', async () => {
    const root = await repo();
    let calls = 0;
    // the first render errors on every component state; the route passes, so only @platform is stored
    const failFirst: StubInit['run'] = (stage, scope) => {
      if (stage === 'rendered') calls++;
      return gallery('web', (u) => (calls === 1 && u.unit !== ROUTE ? { ...u, outcome: 'error', detail: 'page crashed' } : u))!(stage, scope);
    };
    const web = webStub({ run: failFirst });
    await go(root, {}, { deps: { adapters: [web] } });
    expect((await cacheKeys(root)).map((k) => k[2])).toEqual(['@platform']);
    const second = await go(root, {}, { deps: { adapters: [web] } });
    expect(renderedCalls(web)).toEqual([{ all: true }, { all: false, files: [], components: ALL_WEB }]);
    expect(units(second)).toEqual(expectedUnits('web', ALL_WEB));
    expect(second.coverage.platforms.web!.cached).toEqual([]);
  });

  it('a cache entry holding units of another component is a miss (an entry is trusted only as this stage writes it)', async () => {
    const root = await repo();
    const web = webStub();
    await go(root, {}, { deps: { adapters: [web] } });
    // test input: Button's entry, key and digest intact, rewritten to hold Card's units
    const button = (await cacheEntryFile(root, 'Button'))!;
    const card = (await cacheEntry(root, 'Card'))!;
    const entry = JSON.parse(await readTextSafe(root, button)) as { results: CheckUnitResult[] };
    await writeRepoFile(root, button, JSON.stringify({ ...entry, results: card.results }));
    const r = await go(root, {}, { deps: { adapters: [web] } });
    expect(renderedCalls(web)).toEqual([{ all: true }, { all: false, files: [], components: ['Button'] }]);
    expect(units(r)).toEqual(expectedUnits('web', ALL_WEB));
    expect(r.coverage.platforms.web!.cached).toEqual(['Card', 'FormRow', 'Icon']);
  });

  it('an empty component entry, or an @platform entry holding a component unit, is a miss', async () => {
    const root = await repo();
    const web = webStub();
    await go(root, {}, { deps: { adapters: [web] } });
    // test inputs: Icon's entry emptied, and Card's units moved into @platform, keys and digests intact
    const card = (await cacheEntry(root, 'Card'))!;
    for (const [subject, results] of [['Icon', []], ['@platform', card.results]] as const) {
      const file = (await cacheEntryFile(root, subject))!;
      await writeRepoFile(root, file, JSON.stringify({ ...(JSON.parse(await readTextSafe(root, file)) as object), results }));
    }
    const r = await go(root, {}, { deps: { adapters: [web] } });
    expect(renderedCalls(web)).toEqual([{ all: true }, { all: false, files: WEB_SOURCES, components: ['Icon'] }]);
    expect(units(r)).toEqual(expectedUnits('web', ALL_WEB));
  });

  it('a component that returned no units is not cached (an empty entry would hide it once the gallery is fixed)', async () => {
    const root = await repo();
    const web = webStub({ run: gallery('web', (u) => (u.unit.includes(':rendered:Card/') ? null : u)) });
    const first = await go(root, {}, { deps: { adapters: [web] } });
    expect(coverageUnits(first)).toEqual(['web:coverage:Card/default', 'web:coverage:Card/disabled']);
    expect((await cacheKeys(root)).map((k) => k[2])).toEqual(['@platform', 'Button', 'FormRow', 'Icon']);
  });

  it('the route unit is cached under @platform and re-runs after src/locales/fr.json changes', async () => {
    const root = await repo();
    const web = webStub();
    await go(root, {}, { deps: { adapters: [web] } });
    expect((await cacheEntry(root, '@platform'))?.results.map((u) => u.unit)).toEqual([ROUTE]);
    const cached = await go(root, {}, { deps: { adapters: [web] } });
    expect(units(cached)).toContain(ROUTE);
    await writeRepoFile(root, 'src/locales/fr.json', '{"ok":"Bien"}\n');
    const after = await go(root, { scope: { all: false, files: ['src/locales/fr.json'], components: [] } }, { deps: { adapters: [web] } });
    // a translation is a global input of web: every component re-renders, and the platform-wide work gets every source file
    expect(renderedCalls(web)).toEqual([{ all: true }, { all: false, files: WEB_SOURCES, components: ALL_WEB }]);
    expect(units(after)).toEqual(expectedUnits('web', ALL_WEB));
  });

  // A gallery entry with no spec (a screen) is platform-wide work: rendered, like the routes, when the call has `all` or
  // files. No digest covers it, so it's never stored, and a call that rendered one never writes @platform either: the
  // next run then misses @platform and renders the routes and the screens again.
  const screenOf = (over: Partial<CheckUnitResult> = {}) => pass(renderedUnitId('web', 'Screen', 'default', LIGHT), 'web', over);
  const withScreen = (screen: CheckUnitResult): StubInit['run'] => (stage, scope) => [
    ...(gallery('web')!(stage, scope) as CheckUnitResult[]),
    ...(stage === 'rendered' && (scope.all || scope.files.length > 0) ? [screen] : []),
  ];

  it('a spec-less screen that passes is never cached, and blocks @platform: the second identical run renders it again', async () => {
    const root = await repo();
    const screen = screenOf();
    const web = webStub({ run: withScreen(screen) });
    const first = await go(root, {}, { deps: { adapters: [web] } });
    expect(units(first)).toContain(screen.unit);
    expect((await cacheKeys(root)).map((k) => k[2])).toEqual(ALL_WEB);
    const second = await go(root, {}, { deps: { adapters: [web] } });
    expect(renderedCalls(web)).toEqual([{ all: true }, { all: false, files: WEB_SOURCES, components: [] }]);
    expect(units(second)).toEqual(units(first));
    expect(second.coverage.platforms.web!.cached).toEqual(ALL_WEB);
  });

  it('a spec-less screen that fails → both identical runs report it and exit 1', async () => {
    const root = await repo();
    const finding: Finding = {
      rule: 'web/axe/color-contrast', scope: 'web', stage: 'rendered', message: 'contrast 3.1:1 is below 4.5:1',
      render: { component: 'Screen', state: 'default', config: LIGHT, element: 'main h1' },
    };
    const screen = screenOf({ outcome: 'fail', findings: [finding] });
    const web = webStub({ run: withScreen(screen) });
    const first = await go(root, {}, { deps: { adapters: [web] } });
    const second = await go(root, {}, { deps: { adapters: [web] } });
    expect(first.evaluation.exitCode).toBe(1);
    expect(second.evaluation.exitCode).toBe(1);
    expect(second.findings.map((f) => f.rule)).toEqual(['web/axe/color-contrast']);
  });

  it('a spec-less screen that errors → nothing is stored for the platform in that run', async () => {
    const root = await repo();
    const web = webStub({ run: withScreen(screenOf({ outcome: 'error', detail: 'page crashed' })) });
    await go(root, {}, { deps: { adapters: [web] } });
    expect(await cacheKeys(root)).toEqual([]);
  });

  it('an adapter that renders more than it was asked → its fresh units replace the cached ones, never duplicated', async () => {
    const root = await repo();
    const web = webStub();
    await go(root, {}, { deps: { adapters: [web] } });
    await writeRepoFile(root, 'src/components/Card.tsx', 'export const Card = 2;\n');
    // ignores the scope: renders every component and the route again
    const greedy = webStub({ run: (stage) => gallery('web')!(stage, { all: true }) });
    const r = await go(root, {}, { deps: { adapters: [greedy] } });
    expect(renderedCalls(greedy)).toEqual([{ all: false, files: WEB_SOURCES, components: ['Card'] }]);
    expect(units(r)).toEqual(expectedUnits('web', ALL_WEB));
    expect(r.coverage.platforms.web!.cached).toEqual([]);
  });

  it('an input edited while the adapter renders → no entry whose inputs changed is written; the next run renders them again', async () => {
    const root = await repo();
    let edits = 0;
    // a developer saves Icon.tsx mid-render: the result may reflect either version, so it can't be keyed to the first
    const editing: StubInit['run'] = (stage, scope) => {
      if (stage === 'rendered' && edits++ === 0) writeFileSync(path.join(root, 'src/components/Icon.tsx'), 'export const Icon = 2;\n');
      return gallery('web')!(stage, scope);
    };
    const web = webStub({ run: editing });
    await go(root, {}, { deps: { adapters: [web] } });
    expect((await cacheKeys(root)).map((k) => k[2])).toEqual(['Card']); // Icon reaches Button, FormRow and @platform
    const second = await go(root, {}, { deps: { adapters: [web] } });
    expect(renderedCalls(web)[1]).toEqual({ all: false, files: WEB_SOURCES, components: ['Button', 'FormRow', 'Icon'] });
    expect(second.coverage.platforms.web!.cached).toEqual(['Card']);
  });

  it('readOnly → nothing written under .izzy-ds/cache/rendered/, and the next run renders everything again', async () => {
    const root = await repo();
    const web = webStub();
    await go(root, {}, { readOnly: true, builds: true, deps: { adapters: [web] } });
    await go(root, {}, { readOnly: true, builds: true, deps: { adapters: [web] } });
    expect(renderedCalls(web)).toEqual([{ all: true }, { all: true }]);
    expect(await cacheKeys(root)).toEqual([]);
  });
});

describe('runRenderedStage through runCheck: platform-wide gaps and inputs', () => {
  const a11yGap = pass('web:rendered:storybook-a11y', 'web', { outcome: 'not-run', detail: 'the Storybook a11y run did not start' });
  // the gallery stub, plus a platform-wide not-run unit on every call
  const withGap = (): StubInit['run'] => (stage, scope) =>
    stage === 'source' ? [] : [...(gallery('web')!(stage, scope) as CheckUnitResult[]), a11yGap];

  it('a platform-wide not-run unit → nothing is cached; an identical second run renders again, reports it and exits 1', async () => {
    const root = await repo();
    const web = webStub({ run: withGap() });
    const first = await go(root, {}, { deps: { adapters: [web] } });
    expect(first.evaluation.exitCode).toBe(1);
    expect(await cacheKeys(root)).toEqual([]);
    const second = await go(root, {}, { deps: { adapters: [web] } });
    expect(renderedCalls(web)).toEqual([{ all: true }, { all: true }]);
    expect(units(second)).toContain(a11yGap.unit);
    expect(second.evaluation.exitCode).toBe(1);
  });

  it('the same with a narrowed scope (Card only): nothing cached, Card renders again, the unit stays, exit 1', async () => {
    const root = await repo();
    const web = webStub({ run: withGap() });
    const scope: CheckScope = { all: false, files: [], components: ['Card'] };
    await go(root, { scope }, { deps: { adapters: [web] } });
    expect(await cacheKeys(root)).toEqual([]);
    const second = await go(root, { scope }, { deps: { adapters: [web] } });
    // no @platform entry is ever stored, so every run owes the platform-wide work too
    const call = { all: false, files: WEB_SOURCES, components: ['Card'] };
    expect(renderedCalls(web)).toEqual([call, call]);
    expect(units(second)).toEqual([...expectedUnits('web', ['Card']), a11yGap.unit].sort());
    expect(second.evaluation.exitCode).toBe(1);
  });

  it('a state missing beside a platform-wide not-run unit still gets its coverage unit', async () => {
    const root = await repo();
    const missing = renderedUnitId('web', 'Button', 'disabled', LIGHT);
    const web = webStub({ run: (stage, scope) => (withGap()!(stage, scope) as CheckUnitResult[]).filter((u) => u.unit !== missing) });
    const r = await go(root, {}, { deps: { adapters: [web] } });
    expect(coverageUnits(r)).toEqual(['web:coverage:Button/disabled']);
  });

  it("a page data file (in a source file's import closure) changing → @platform misses and the route re-runs", async () => {
    const root = await repo();
    const web = webStub();
    await go(root, {}, { deps: { adapters: [web] } });
    await writeRepoFile(root, 'src/data/home.json', '{"title":"Welcome"}\n');
    const r = await go(root, {}, { deps: { adapters: [web] } });
    expect(renderedCalls(web)).toEqual([{ all: true }, { all: false, files: WEB_SOURCES, components: [] }]);
    expect(units(r)).toEqual(expectedUnits('web', ALL_WEB));
    expect(r.coverage.platforms.web!.cached).toEqual(ALL_WEB);
  });

  it('a narrowed PR touching only that data file → the adapter gets the source files importing it, not unaffected', async () => {
    const root = await repo();
    const web = webStub();
    const r = await go(root, { scope: { all: false, files: ['src/data/home.json'], components: [] } }, { deps: { adapters: [web] } });
    expect(renderedCalls(web)).toEqual([{ all: false, files: ['src/app/page.tsx'], components: [] }]);
    expect(units(r)).toEqual([ROUTE]);
  });

  it('editing vite.config.ts, astro.config.mjs, .env or a file astro.config.mjs imports → every web result misses', async () => {
    const root = await repo({
      'vite.config.ts': 'export default {};\n',
      'astro.config.mjs': 'import { locales } from "./src/i18n/locales.mjs";\nexport default { i18n: { locales } };\n',
      'src/i18n/locales.mjs': 'export const locales = ["en", "fr"];\n',
      '.env': 'PUBLIC_SITE_URL=https://example.com\n',
    });
    const web = webStub({ dependencies: { ...WEB_DEPS, 'astro.config.mjs': ['src/i18n/locales.mjs'] } });
    await go(root, {}, { deps: { adapters: [web] } });
    for (const [file, text] of [
      ['vite.config.ts', 'export default { base: "/app/" };\n'],
      ['astro.config.mjs', 'import { locales } from "./src/i18n/locales.mjs";\nexport default { i18n: { locales, defaultLocale: "en" } };\n'],
      ['.env', 'PUBLIC_SITE_URL=https://example.org\n'],
      ['src/i18n/locales.mjs', 'export const locales = ["en", "fr", "de"];\n'],
    ]) {
      const before = renderedCalls(web).length;
      await writeRepoFile(root, file!, text!);
      await go(root, {}, { deps: { adapters: [web] } });
      expect(renderedCalls(web).slice(before), file).toEqual([{ all: true }]);
    }
  });

  it('guards: a Storybook preview edit, an edit in its import closure, and a two-hop import edit or delete each miss', async () => {
    const galleries = ['src/components/<component>.stories.tsx', '.storybook/**'];
    const root = await repo({
      '.izzy-ds/config.json': configText({ web: { ...WEB, galleries } }),
      '.storybook/preview.tsx': 'import "../src/gallery/theme";\n',
      'src/gallery/theme.tsx': 'export const theme = 1;\n',
      'src/components/Icon.tsx': 'import { format } from "../util/format";\n',
      'src/util/format.ts': 'export const format = 1;\n',
    });
    // Button imports Icon, which imports format (two hops); the preview imports the gallery theme
    const deps = {
      ...WEB_DEPS,
      'src/components/Button.tsx': ['src/components/Icon.tsx', 'src/util/format.ts'],
      'src/components/Icon.tsx': ['src/util/format.ts'],
      '.storybook/preview.tsx': ['src/gallery/theme.tsx'],
    };
    const web = webStub({ dependencies: deps });
    await go(root, {}, { deps: { adapters: [web] } });
    // what the run after `edit` asked the adapter for: 'all', the components, or 'no call' (served from the cache)
    const scopes = async (edit: () => Promise<void>) => {
      const before = renderedCalls(web).length;
      await edit();
      await go(root, {}, { deps: { adapters: [web] } });
      const calls = renderedCalls(web).slice(before);
      if (calls.length === 0) return 'no call';
      return calls[0]!.all ? 'all' : calls[0]!.components;
    };
    expect(await scopes(() => writeRepoFile(root, '.storybook/preview.tsx', 'import "../src/gallery/theme";\nexport const p = 1;\n'))).toBe('all');
    expect(await scopes(() => writeRepoFile(root, 'src/gallery/theme.tsx', 'export const theme = 2;\n'))).toBe('all');
    expect(await scopes(() => writeRepoFile(root, 'src/util/format.ts', 'export const format = 2;\n'))).toEqual(['Button', 'FormRow', 'Icon']);
    expect(await scopes(() => rm(path.join(root, 'src/util/format.ts')))).toEqual(['Button', 'FormRow', 'Icon']);
    expect(renderedCalls(web)).toHaveLength(5);
  });
});

describe('runRenderedStage: digest extras', () => {
  const EXTRAS: DigestExtras = { tier: 'pr', tools: TOOLS, compat: sha256(canonicalJson(COMPAT)) };
  async function input(root: string, web: StubAdapter, over: Partial<RenderedStageInput> = {}): Promise<RenderedStageInput> {
    const config = await loadConfig(root);
    const { specs } = await loadSpecs(root);
    const scope: CheckScope = { all: true };
    const { ready } = prepareAdapters({ root, cli: 'npx izzy-ds@0.0.0', config, registry: REGISTRY, specs, tier: 'pr', scope, adapters: [web], host: 'darwin' });
    const graph = await getGraph({ root, config, specs, prepared: ready });
    return { root, tier: 'pr', scope, graph, specs, prepared: ready, digester: createDigester(root), extras: { web: EXTRAS }, readOnly: false, ...over };
  }

  it('the tool versions alone, or the compat digest alone, changing → nothing is reused; the same extras again → everything is', async () => {
    const root = await repo();
    const web = webStub();
    const tools = { web: { ...EXTRAS, tools: { '@playwright/test': '1.65.0' } } }; // test input
    const compat = { web: { ...EXTRAS, compat: sha256(canonicalJson({ ...COMPAT, izzyDs: '0.1.0' })) } }; // test input
    await runRenderedStage(await input(root, web));
    await runRenderedStage(await input(root, web, { extras: tools }));
    await runRenderedStage(await input(root, web, { extras: compat }));
    const again = await runRenderedStage(await input(root, web, { extras: compat }));
    expect(renderedCalls(web)).toEqual([{ all: true }, { all: true }, { all: true }]);
    expect(again.cached).toEqual({ web: ALL_WEB });
    expect(again.affected).toBe('all');
  });

  it('a platform without digest extras neither reads nor writes the cache', async () => {
    const root = await repo();
    const web = webStub();
    await runRenderedStage(await input(root, web, { extras: {} }));
    const second = await runRenderedStage(await input(root, web, { extras: {} }));
    expect(renderedCalls(web)).toEqual([{ all: true }, { all: true }]);
    expect(second.cached).toEqual({ web: [] });
    expect(await cacheKeys(root)).toEqual([]);
  });

  it('results come out in unit-id order, whatever order the adapter used', async () => {
    const root = await repo();
    const web = webStub({ run: (stage, scope) => [...(gallery('web')!(stage, scope) as CheckUnitResult[])].reverse() });
    const out = await runRenderedStage(await input(root, web, { readOnly: true }));
    expect(out.results.map((u) => u.unit)).toEqual(expectedUnits('web', ALL_WEB));
  });
});

describe('stateCoverage', () => {
  const at = (component: string, state: string, over: Partial<CheckUnitResult> = {}) => ({ ...stateUnit('web', component, state), ...over });

  it("Button's 'disabled' state missing → not-run 'web:coverage:Button/disabled' with scope web and stage rendered", () => {
    expect(stateCoverage(SPECS, 'web', ['Button'], [at('Button', 'default')])).toEqual([
      { unit: 'web:coverage:Button/disabled', scope: 'web', stage: 'rendered', outcome: 'not-run', findings: [], detail: 'no rendered unit for this state' },
    ]);
  });

  it("a unit with a non-five-part config text 'web:rendered:Button/disabled@dark-rtl-largest' (test input) covers that state", () => {
    const opaque = pass('web:rendered:Button/disabled@dark-rtl-largest', 'web');
    expect(stateCoverage(SPECS, 'web', ['Button'], [at('Button', 'default'), opaque])).toEqual([]);
  });

  it('any unit for the state covers it, whatever its check, outcome or requires', () => {
    const units = [
      pass(`${renderedUnitId('web', 'Button', 'default', LIGHT)}#screenshot`, 'web', { outcome: 'not-run', requires: 'ci-environment', detail: 'linux only' }),
      at('Button', 'disabled', { outcome: 'error', detail: 'page crashed' }),
    ];
    expect(stateCoverage(SPECS, 'web', ['Button'], units)).toEqual([]);
  });

  it("only the platform's own units cover; components without a spec, and their states, give nothing", () => {
    const ios = stateUnit('ios', 'Card', 'default');
    expect(stateCoverage(SPECS, 'web', ['Card', 'Nope'], [ios]).map((u) => u.unit)).toEqual(['web:coverage:Card/default', 'web:coverage:Card/disabled']);
  });

  it('a non-component not-run unit (no gallery) → no web:coverage:* units', () => {
    const noGallery = pass('web:rendered:gallery', 'web', { outcome: 'not-run', detail: 'no state gallery; see spec §6.3' });
    expect(stateCoverage(SPECS, 'web', ALL_WEB, [noGallery])).toEqual([]);
    const crashed = pass('web:rendered', 'web', { outcome: 'error', detail: 'browser did not start' });
    expect(stateCoverage(SPECS, 'web', ALL_WEB, [crashed])).toEqual([]);
  });

  it('a non-component unit that passed, or is not-run only for the CI environment, does not skip the platform', () => {
    const ci = pass('web:rendered:setup', 'web', { outcome: 'not-run', requires: 'ci-environment', detail: 'runs on linux' });
    const route = pass(ROUTE, 'web');
    expect(stateCoverage(SPECS, 'web', ['Icon'], [ci, route]).map((u) => u.unit)).toEqual(['web:coverage:Icon/default', 'web:coverage:Icon/disabled']);
  });

  it('a non-component not-run unit beside a component unit → a missing state is still a gap (no skip)', () => {
    const a11y = pass('web:rendered:storybook-a11y', 'web', { outcome: 'not-run', detail: 'the Storybook a11y run did not start' });
    expect(stateCoverage(SPECS, 'web', ['Button'], [a11y, at('Button', 'default')]).map((u) => u.unit)).toEqual(['web:coverage:Button/disabled']);
  });

  it('a non-component not-run unit with no component unit at all, fresh or cached → the platform is skipped', () => {
    const a11y = pass('web:rendered:storybook-a11y', 'web', { outcome: 'not-run', detail: 'the Storybook a11y run did not start' });
    expect(stateCoverage(SPECS, 'web', ['Button'], [a11y, pass(ROUTE, 'web')])).toEqual([]);
    // a component unit of another platform doesn't count
    expect(stateCoverage(SPECS, 'web', ['Button'], [a11y, stateUnit('ios', 'Card', 'default')])).toEqual([]);
  });

  it('coverage units already in the results neither cover a state nor skip the platform', () => {
    const earlier = stateCoverage(SPECS, 'web', ['Icon'], []);
    expect(stateCoverage(SPECS, 'web', ['Icon'], earlier)).toEqual(earlier);
  });
});

describe('stateCoverage through runCheck', () => {
  it("Button's 'disabled' state missing from the results → not-run 'web:coverage:Button/disabled'", async () => {
    const root = await repo();
    const missing = renderedUnitId('web', 'Button', 'disabled', LIGHT);
    const web = webStub({ run: gallery('web', (u) => (u.unit === missing ? null : u)) });
    const r = await go(root, {}, { deps: { adapters: [web] } });
    expect(coverageUnits(r)).toEqual(['web:coverage:Button/disabled']);
    expect(byUnit(r, 'web:coverage:Button/disabled')).toEqual({
      unit: 'web:coverage:Button/disabled', scope: 'web', stage: 'rendered', outcome: 'not-run', findings: [], detail: 'no rendered unit for this state',
    });
    expect(r.evaluation.blockingNotRun.map((u) => u.unit)).toEqual(['web:coverage:Button/disabled']);
  });

  it('a non-component not-run unit (no gallery) → no web:coverage:* units', async () => {
    const root = await repo();
    const web = webStub({ run: () => [pass('web:rendered:gallery', 'web', { outcome: 'not-run', detail: 'no state gallery; see spec §6.3' })] });
    const r = await go(root, {}, { deps: { adapters: [web] } });
    expect(units(r)).toEqual(['web:rendered:gallery']);
  });

  it('components served from the cache count for coverage like fresh ones', async () => {
    const root = await repo();
    const missing = renderedUnitId('web', 'Button', 'disabled', LIGHT);
    const web = webStub({ run: gallery('web', (u) => (u.unit === missing ? null : u)) });
    const first = await go(root, {}, { deps: { adapters: [web] } });
    const second = await go(root, {}, { deps: { adapters: [web] } });
    expect(renderedCalls(web)).toEqual([{ all: true }]);
    expect(coverageUnits(second)).toEqual(['web:coverage:Button/disabled']);
    expect(second.results).toEqual(first.results);
  });
});
// PR #10 C2–C4: platform-wide work (routes, spec-less gallery entries) is owed unless '@platform' is a hit, every
// gallery file is an input of '@platform', and a platform without import closures renders everything.
describe('runRenderedStage through runCheck: the platform-wide work owed', () => {
  const STORIES = 'stories/<component>.stories.tsx';
  const SCREEN_FILE = 'stories/Screen.stories.tsx';
  const screenUnit = pass(renderedUnitId('web', 'Screen', 'default', LIGHT), 'web', { outcome: 'fail' }); // no spec: a screen
  // the gallery stub, plus the screen on every call with `all` or files while `screen.on`
  const withScreen = (screen: { on: boolean }): StubInit['run'] => (stage, scope) => [
    ...(gallery('web')!(stage, scope) as CheckUnitResult[]),
    ...(stage === 'rendered' && screen.on && (scope.all || scope.files.length > 0) ? [screenUnit] : []),
  ];

  it('C2: no source files, components cached and @platform withheld by a failing screen → an identical rerun still renders it; both exit 1', async () => {
    const root = await repo({
      '.izzy-ds/config.json': configText({ web: { ...WEB, source: [], galleries: [STORIES] } }),
      'stories/Button.stories.tsx': 'export default {};\n',
      [SCREEN_FILE]: 'export default {};\n',
    });
    const web = webStub({ run: withScreen({ on: true }) });
    const first = await go(root, {}, { deps: { adapters: [web] } });
    const second = await go(root, {}, { deps: { adapters: [web] } });
    expect(first.evaluation.exitCode).toBe(1);
    expect(second.evaluation.exitCode).toBe(1);
    expect(byUnit(second, screenUnit.unit)?.outcome).toBe('fail');
    // no source file to name: the platform-wide work is { all: true }
    expect(renderedCalls(web)).toEqual([{ all: true }, { all: true }]);
  });

  it('C3: a new spec-less gallery file joins the platform digest: behind every component hit, the screen is rendered', async () => {
    const root = await repo({ '.izzy-ds/config.json': configText({ web: { ...WEB, galleries: [STORIES] } }) });
    const screen = { on: false };
    const web = webStub({ run: withScreen(screen) });
    await go(root, {}, { deps: { adapters: [web] } }); // everything cached, @platform included
    await writeRepoFile(root, SCREEN_FILE, 'export default {};\n');
    screen.on = true;
    const r = await go(root, {}, { deps: { adapters: [web] } });
    expect(renderedCalls(web)).toEqual([{ all: true }, { all: false, files: WEB_SOURCES, components: [] }]);
    expect(byUnit(r, screenUnit.unit)?.outcome).toBe('fail');
    expect(r.evaluation.exitCode).toBe(1);
  });

  it('C3: a narrowed run adding a spec-less gallery file → the call includes the file', async () => {
    const root = await repo({ '.izzy-ds/config.json': configText({ web: { ...WEB, galleries: [STORIES] } }) });
    const screen = { on: false };
    const web = webStub({ run: withScreen(screen) });
    await go(root, {}, { deps: { adapters: [web] } });
    await writeRepoFile(root, SCREEN_FILE, 'export default {};\n');
    screen.on = true;
    const r = await go(root, { scope: { all: false, files: [SCREEN_FILE], components: [] } }, { deps: { adapters: [web] } });
    expect(renderedCalls(web)[1]).toEqual({ all: false, files: [SCREEN_FILE], components: [] });
    expect(byUnit(r, screenUnit.unit)?.outcome).toBe('fail');
  });

  it("C3: a file in a spec-less gallery file's import closure changing → @platform misses; a narrowed run names the gallery file", async () => {
    const files = {
      '.izzy-ds/config.json': configText({ web: { ...WEB, galleries: [STORIES] } }),
      [SCREEN_FILE]: 'import data from "../src/data/screen.json";\n',
      'src/data/screen.json': '{"title":"Empty"}\n',
    };
    const dependencies = { ...WEB_DEPS, [SCREEN_FILE]: ['src/data/screen.json'] };
    for (const narrowed of [false, true]) {
      const root = await repo(files);
      const screen = { on: false }; // the story renders nothing yet, so @platform is stored
      const web = webStub({ dependencies, run: withScreen(screen) });
      await go(root, {}, { deps: { adapters: [web] } });
      expect((await cacheKeys(root)).map((k) => k[2])).toContain('@platform');
      await writeRepoFile(root, 'src/data/screen.json', '{"title":"Full"}\n');
      screen.on = true;
      const scope: CheckScope = narrowed ? { all: false, files: ['src/data/screen.json'], components: [] } : { all: true };
      const r = await go(root, { scope }, { deps: { adapters: [web] } });
      expect(renderedCalls(web)[1], String(narrowed)).toEqual({ all: false, files: narrowed ? [SCREEN_FILE] : WEB_SOURCES, components: [] });
      expect(byUnit(r, screenUnit.unit)?.outcome).toBe('fail');
    }
  });

  it('C4: web with dependencies() null → { all: true } for a narrowed run that reaches nothing, or names one component; never unaffected', async () => {
    for (const scope of [
      { all: false, files: ['README.md'], components: [] },
      { all: false, files: [], components: ['Card'] },
    ] satisfies CheckScope[]) {
      const root = await repo({ 'README.md': '# Readme\n' });
      const web = webStub({ dependencies: null });
      const r = await go(root, { scope }, { deps: { adapters: [web] } });
      expect(renderedCalls(web), JSON.stringify(scope)).toEqual([{ all: true }]);
      expect(units(r)).not.toContain('web:rendered:unaffected');
      expect(units(r)).toEqual(expectedUnits('web', ALL_WEB));
      expect(r.coverage.affected).toEqual({ web: ALL_WEB });
    }
  });
});

// PR #10 C1: a cache a repository controls could forge passing results, so only an untracked, local or trusted cache
// is read.
describe('runRenderedStage through runCheck: when the cache is trusted', () => {
  beforeEach(() => isolateGit());
  afterEach(() => vi.unstubAllEnvs());

  // The route fails from now on: a run that renders reports it, one served from the cache doesn't.
  const failingRoute = () => webStub({ run: gallery('web', (u) => (u.unit === ROUTE ? { ...u, outcome: 'fail' } : u)) });
  // Every rendered cache file and its bytes.
  async function cacheFiles(root: string): Promise<Record<string, string>> {
    const dir = `${CACHE_DIR}/rendered`;
    const names = (await readdir(path.join(root, dir))).sort();
    return Object.fromEntries(await Promise.all(names.map(async (n) => [`${dir}/${n}`, await readTextSafe(root, `${dir}/${n}`)] as const)));
  }
  const ignoredUnit = (first: string): CheckUnitResult => ({
    unit: 'core:cache', scope: 'core', stage: 'rendered', outcome: 'not-run', findings: [],
    detail: `cache files are committed to git (${first}); the rendered cache is ignored — remove them from the index`,
  });

  it('rendered cache files committed to git → none is read or written; not-run core:cache names the first one', async () => {
    const root = await repo();
    initRepo(root);
    await go(root, {}, { deps: { adapters: [webStub()] } }); // every result passes, and is cached
    const committed = await cacheFiles(root);
    git(root, 'add', '-f', '--', `${CACHE_DIR}/rendered`); // what a PR could force-add
    git(root, 'commit', '-q', '-m', 'cache');
    const web = failingRoute();
    const r = await go(root, {}, { deps: { adapters: [web] } });
    expect(renderedCalls(web)).toEqual([{ all: true }]);
    expect(r.coverage.platforms.web!.cached).toEqual([]);
    expect(byUnit(r, ROUTE)!.outcome).toBe('fail');
    expect(byUnit(r, 'core:cache')).toEqual(ignoredUnit(Object.keys(committed)[0]!));
    expect(await cacheFiles(root)).toEqual(committed); // nothing written
  });

  // One git repo per test: the three in one test outgrew the default timeout under load.
  it.each([
    { where: 'staged', files: 'only staged' },
    { where: 'nested', files: 'under a nested .izzy-ds/cache/' },
    { where: 'case', files: 'spelled in another letter case' },
    { where: 'long-s', files: 'under .izzy-d\u017f (U+017F, long s), which a case-insensitive disk opens as .izzy-ds' },
  ] as const)('cache files $files → ignored the same way', async ({ where }) => {
    const root = await repo();
    initRepo(root);
    await go(root, {}, { deps: { adapters: [webStub()] } });
    const blob = git(root, 'hash-object', '-w', '.izzy-ds/config.json').trim();
    if (where === 'staged') git(root, 'add', '-f', '--', `${CACHE_DIR}/rendered`);
    // index entries only: a checkout would write them where a case-insensitive file system reads the real cache
    if (where === 'nested') git(root, 'update-index', '--add', '--cacheinfo', `100644,${blob},packages/site/.izzy-ds/cache/rendered/x.json`);
    if (where === 'case') git(root, '-c', 'core.ignorecase=false', 'update-index', '--add', '--cacheinfo', `100644,${blob},.IZZY-DS/Cache/rendered/x.json`);
    if (where === 'long-s') git(root, 'update-index', '--add', '--cacheinfo', `100644,${blob},.izzy-d\u017f/cache/rendered/x.json`);
    const web = failingRoute();
    const r = await go(root, {}, { deps: { adapters: [web] } });
    expect(renderedCalls(web)).toEqual([{ all: true }]);
    expect(byUnit(r, 'core:cache')?.outcome).toBe('not-run');
  });

  it.each([
    { inGit: true, root: 'a git work tree with nothing tracked under .izzy-ds/cache/' },
    { inGit: false, root: 'a root outside git' },
  ])('$root → the cache is used; no core:cache unit', async ({ inGit }) => {
    const root = await repo({ '.gitignore': '**/.izzy-ds/cache/\n' });
    if (inGit) initRepo(root);
    await go(root, {}, { deps: { adapters: [webStub()] } });
    const web = failingRoute();
    const r = await go(root, {}, { deps: { adapters: [web] } });
    expect(renderedCalls(web)).toEqual([]);
    expect(r.coverage.platforms.web!.cached).toEqual(ALL_WEB);
    expect(units(r)).not.toContain('core:cache');
  });

  // Codex re-review: a committed symlink (`.izzy-ds/cache -> ../seed`) passes the git test, since the pathspec
  // matches neither the link nor its target, and the cache would read the forged entries behind it.
  describe.skipIf(process.platform === 'win32')('a symlink anywhere on the cache path → no read, no write; core:cache not-run', () => {
    // Fills the cache with passing results, then moves `moved` to seed/ and links it back: the forged entries a PR
    // could commit. The route then fails, so only a run that renders reports it.
    async function forged(moved: string): Promise<{ root: string; seed: Record<string, string> }> {
      const root = await repo();
      await go(root, {}, { deps: { adapters: [webStub()] } });
      const entry = moved === 'entry' ? (await cacheEntryFile(root, '@platform'))! : moved;
      const target = path.join(root, 'seed', path.basename(entry));
      await mkdir(path.join(root, 'seed'), { recursive: true });
      await rename(path.join(root, entry), target);
      await symlink(path.relative(path.dirname(path.join(root, entry)), target), path.join(root, entry));
      return { root, seed: await snapshot(path.join(root, 'seed')) };
    }
    async function snapshot(dir: string): Promise<Record<string, string>> {
      const out: Record<string, string> = {};
      for (const e of await readdir(dir, { recursive: true, withFileTypes: true })) {
        if (e.isFile()) out[path.relative(dir, path.join(e.parentPath, e.name))] = readFileSync(path.join(e.parentPath, e.name), 'utf8');
      }
      return out;
    }
    const linked = (where: string, remedy = 'replace it with a real directory'): CheckUnitResult => ({
      unit: 'core:cache', scope: 'core', stage: 'rendered', outcome: 'not-run', findings: [],
      detail: `the rendered cache path ${where} is a symlink; the cache is ignored — ${remedy}`,
    });

    for (const [moved, where] of [['.izzy-ds', '.izzy-ds'], ['.izzy-ds/cache', '.izzy-ds/cache'], ['.izzy-ds/cache/rendered', '.izzy-ds/cache/rendered']]) {
      it(`at ${moved} → the adapter renders, the route fails, nothing behind the link is used or written`, async () => {
        const { root, seed } = await forged(moved!);
        const web = failingRoute();
        const r = await go(root, {}, { deps: { adapters: [web] } });
        expect(renderedCalls(web)).toEqual([{ all: true }]);
        expect(r.coverage.platforms.web!.cached).toEqual([]);
        expect(byUnit(r, ROUTE)!.outcome).toBe('fail');
        expect(r.evaluation.exitCode).toBe(1);
        expect(byUnit(r, 'core:cache')).toEqual(linked(where!));
        const after = await snapshot(path.join(root, 'seed'));
        expect(Object.fromEntries(Object.entries(after).filter(([f]) => !f.endsWith('last-report.json')))).toEqual(
          Object.fromEntries(Object.entries(seed).filter(([f]) => !f.endsWith('last-report.json'))),
        );
      });
    }

    it('at one entry file (the @platform entry) → the same', async () => {
      const { root, seed } = await forged('entry');
      const link = (await readdir(path.join(root, CACHE_DIR, 'rendered'), { withFileTypes: true })).find((e) => e.isSymbolicLink())!;
      const web = failingRoute();
      const r = await go(root, {}, { deps: { adapters: [web] } });
      expect(renderedCalls(web)).toEqual([{ all: true }]);
      expect(r.coverage.platforms.web!.cached).toEqual([]);
      expect(byUnit(r, ROUTE)!.outcome).toBe('fail');
      expect(r.evaluation.exitCode).toBe(1);
      expect(byUnit(r, 'core:cache')).toEqual(linked(`${CACHE_DIR}/rendered/${link.name}`, 'delete it'));
      expect(await snapshot(path.join(root, 'seed'))).toEqual(seed);
    });

    it.each([
      { where: 'file', odd: 'a file where a cache directory belongs' },
      { where: 'dir', odd: 'a directory among the entries' },
    ] as const)('$odd → ignored the same way', async ({ where }) => {
      const root = await repo();
      await go(root, {}, { deps: { adapters: [webStub()] } });
      const odd = where === 'dir' ? `${CACHE_DIR}/rendered/sub` : `${CACHE_DIR}/rendered`;
      if (where === 'dir') await mkdir(path.join(root, odd));
      else {
        await rm(path.join(root, odd), { recursive: true });
        writeFileSync(path.join(root, odd), 'not a directory\n');
      }
      const web = failingRoute();
      const r = await go(root, {}, { deps: { adapters: [web] } });
      expect(renderedCalls(web)).toEqual([{ all: true }]);
      expect(byUnit(r, 'core:cache')?.detail).toBe(
        where === 'dir'
          ? `the rendered cache path ${odd} is not a regular file; the cache is ignored — delete it`
          : `the rendered cache path ${odd} is not a directory; the cache is ignored — replace it with a real directory`,
      );
    });
  });

  it("in CI the cache is read only with IZZY_DS_TRUST_CACHE=1, and it's always written", async () => {
    const root = await repo();
    await go(root, {}, { deps: { adapters: [webStub()] } });
    for (const env of [{ CI: 'true' }, { CI: 'true', IZZY_DS_TRUST_CACHE: 'true' }, { CI: '1', IZZY_DS_TRUST_CACHE: '0' }]) {
      const web = failingRoute();
      const r = await go(root, {}, { env, deps: { adapters: [web] } });
      expect(renderedCalls(web), JSON.stringify(env)).toEqual([{ all: true }]);
      expect(byUnit(r, ROUTE)!.outcome).toBe('fail');
      expect(units(r)).not.toContain('core:cache');
    }
    // the untrusted runs still wrote: the cached route is now their failing one
    expect((await cacheEntry(root, '@platform'))!.results.map((u) => u.outcome)).toEqual(['fail']);
    const trusted = webStub();
    const r = await go(root, {}, { env: { CI: 'true', IZZY_DS_TRUST_CACHE: '1' }, deps: { adapters: [trusted] } });
    expect(renderedCalls(trusted)).toEqual([]);
    expect(r.coverage.platforms.web!.cached).toEqual(ALL_WEB);
    expect(byUnit(r, ROUTE)!.outcome).toBe('fail');
  });
});

describe('runRenderedStage through runCheck: concurrent cache writes', () => {
  // A run writes its entries concurrently into a .izzy-ds/cache/rendered none of them has created yet. Under load, one
  // write's realpath of the missing directory failed just before another's mkdir created it; its lstat then found the
  // directory and the write was refused as a path through an unresolvable symlink, so that entry (often '@platform',
  // the last to finish re-digesting) was silently never written and the next run missed it. The stand-in for that
  // timing: once the render has run, the first failed realpath of the directory is followed by the directory appearing.
  it("every entry is written when another entry's write creates the cache directory while it resolves the path", async () => {
    const root = await repo({ 'README.md': '# Readme\n' });
    const dir = path.join(realpathSync.native(root), ...CACHE_DIR.split('/'), 'rendered');
    const render = gallery('web')!;
    let rendered = false;
    let created = false;
    const web = webStub({
      run: (stage, scope) => {
        if (stage === 'rendered') rendered = true;
        return render(stage, scope);
      },
    });
    const fsp = fsPromises as unknown as { realpath: (p: string, ...rest: unknown[]) => Promise<string> };
    const real = fsp.realpath;
    fsp.realpath = async (p, ...rest) => {
      try {
        return await real(p, ...rest);
      } catch (err) {
        if (rendered && !created && String(p) === dir) {
          created = true;
          await mkdir(dir, { recursive: true });
        }
        throw err;
      }
    };
    syncBuiltinESMExports(); // carries the patch to safe-fs's `import * as fsp from 'node:fs/promises'`
    try {
      await go(root, {}, { deps: { adapters: [web] } });
    } finally {
      fsp.realpath = real;
      syncBuiltinESMExports();
    }
    expect(created).toBe(true);
    expect(await cacheKeys(root)).toEqual(keysOf('web', ALL_WEB, 'pr'));
    // the narrowed run that flaked is the full hit it should be
    const r = await go(root, { scope: { all: false, files: ['README.md'], components: [] } }, { deps: { adapters: [web] } });
    expect(renderedCalls(web)).toEqual([{ all: true }]);
    expect(units(r)).toEqual([ROUTE]);
  });
});

describe('test fixtures', () => {
  it('the test specs load without problems', async () => {
    const root = await repo();
    const r = await loadSpecs(root);
    expect(r.problems).toEqual([]);
    expect(r.specs.map((s) => s.name).sort()).toEqual(ALL_WEB);
  });
});
