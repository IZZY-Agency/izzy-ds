// Configs, registries, specs, adapter results, compat pins, baseline entries, reasons, hosts and environments below
// are test inputs.
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { chmod, mkdir, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BaselineError, fingerprintAll, loadBaseline, pruned, saveBaseline, withAccepted, type BaselineEntry,
} from '../../src/check/baseline.js';
import { ranSuccessfullyIn } from '../../src/check/baseline-ops.js';
import { getGraph } from '../../src/check/graph.js';
import { formatHuman } from '../../src/check/format.js';
import { prepareAdapters, selectionOf, type SelectedCoreCheckContext } from '../../src/check/prepare.js';
import { buildCoverage, type CheckReport } from '../../src/check/report.js';
import { LAST_REPORT_PATH, runCheck, stagesFor, type RunCheckExtras } from '../../src/check/run.js';
import { loadCompat, type Compat } from '../../src/core/compat.js';
import { ConfigError } from '../../src/core/config.js';
import { walkRepo } from '../../src/core/glob.js';
import { loadRegistry, RegistryError } from '../../src/core/registry.js';
import { readTextSafe } from '../../src/core/safe-fs.js';
import type { CheckScope, CoreCheck, CoreCheckContext, RunCheckOptions } from '../../src/core/seams.js';
import type { CheckUnitResult, Finding, Platform, RenderConfig, Scope, Stage } from '../../src/core/types.js';
import { loadSpecs } from '../../src/spec/load.js';
import { linksInScope, linkUnits, sourceLinks } from '../../src/check/links.js';
import { testRegistry } from '../support/fixtures.js';
import { makeRepo, removeRepo } from '../support/repo.js';
import { formsAreOne } from '../support/unicode.js';
import { tempDir } from '../helpers/temp.js';
import { stubAdapter, type StubAdapter, type StubInit } from '../support/stub-adapter.js';
import type { AdapterContext } from '../../src/core/adapter.js';
import { webOptionsSchema, type WebOptions } from '../../src/adapters/web/options.js';
import { planUnits, unitResults } from '../../src/adapters/web/rendered/run-rendered.js';
import { failureLines, storyUnits } from '../../src/adapters/web/rendered/storybook-a11y.js';
import { CONTRAST, CONTRAST_URL, matcherMessage } from '../support/addon-a11y-message.js';
import type { ThemesManifest } from '../../src/adapters/web/tokens/output.js';

// Real implementations, wrapped so a test can make one call reject. Every other export stays the original.
vi.mock(import('../../src/spec/load.js'), async (importOriginal) => {
  const mod = await importOriginal();
  return { ...mod, loadSpecs: vi.fn(mod.loadSpecs) };
});
vi.mock(import('../../src/check/graph.js'), async (importOriginal) => {
  const mod = await importOriginal();
  return { ...mod, getGraph: vi.fn(mod.getGraph) };
});

const WEB = { level: 'strict', source: ['src/**/*.css'] };
const IOS = { level: 'strict', source: ['Sources/**/*.swift'] };
const WEB_IOS = { platforms: { web: WEB, ios: IOS }, outputs: ['web', 'ios'] };
const HOME_PIN = { url: 'https://example.com/home.git', ref: 'main', commit: 'a'.repeat(40), digest: `sha256:${'b'.repeat(64)}` };
const REGISTRY = testRegistry(['color.action.primary', 'space.inline.md']);
// the stylelint and swiftlint pins as compat.json has them; no other tool is pinned here
const COMPAT: Compat = { izzyDs: '0.0.0', tools: { stylelint: '17.16.0', swiftlint: '0.65.1' } };
const REASON_OK = 'Jane Doe: legacy colour, wave 3';
const DATE = '2026-10-26';
const BUTTON = readFileSync(new URL('../fixtures/specs/components/button.md', import.meta.url), 'utf8');
const LIGHT: RenderConfig = { brand: 'izzy', appearance: 'light', direction: 'ltr', textSize: 'default', locale: 'en' };

// core is at observe by default, so a run without core checks isn't blocked by evaluate's synthetic 'core:none'
function configText(over: Record<string, unknown> = {}): string {
  return JSON.stringify({
    version: 1, role: 'both', prefix: 'izzy', sourceLocale: 'en', locales: ['en'], a11yLevel: 'AA',
    core: { level: 'observe' }, platforms: { web: WEB }, outputs: ['web'], ...over,
  });
}

// a stub's answer for the changed links, from real walks of the config's globs, as web's and Android's own
const linksOfWalk = (translations = false): StubInit['sourceLinkUnits'] => async ({ root, config, scope }) => {
  const { source = [], generated = [], translations: strings = [] } = config.platforms.web ?? {};
  const walk = async (globs: string[], exclude: string[]) => {
    const { links, linkedFolders } = await walkRepo(root, globs, exclude, { linkedFolders: true });
    return linksInScope(root, sourceLinks(links, linkedFolders), scope, () => true);
  };
  return linkUnits('web', await walk(source, generated), translations ? await walk(strings, []) : []);
};
const cleanup: string[] = [];
async function tracked(files: Record<string, string>): Promise<string> {
  const root = await makeRepo(files);
  cleanup.push(root);
  return root;
}
const repo = (over: Record<string, unknown> = {}, files: Record<string, string> = {}): Promise<string> =>
  tracked({ '.izzy-ds/config.json': configText(over), 'tokens-dist/registry.json': JSON.stringify(REGISTRY), ...files });
afterEach(async () => {
  await Promise.all(cleanup.splice(0).map(removeRepo));
});

const unit = (u: string, scope: Scope, stage: Stage, over: Partial<CheckUnitResult> = {}): CheckUnitResult => ({
  unit: u, scope, stage, outcome: 'pass', findings: [], ...over,
});
const SOURCE_FILE: Record<Platform, string> = { web: 'src/a.css', ios: 'Sources/A.swift', android: 'src/A.kt' };
const sourceUnit = (p: Platform, over: Partial<CheckUnitResult> = {}) => unit(`${p}:source:${SOURCE_FILE[p]}`, p, 'source', over);
const renderedUnit = (p: Platform, over: Partial<CheckUnitResult> = {}) =>
  unit(`${p}:rendered:Button/default@izzy,light,ltr,default,en`, p, 'rendered', over);
const passing = (p: Platform, init: StubInit = {}): StubAdapter =>
  stubAdapter(p, { run: (stage) => [stage === 'source' ? sourceUnit(p) : renderedUnit(p)], ...init });
const sourceFinding = (over: Partial<Finding> = {}): Finding => ({
  rule: 'web/registry-only', scope: 'web', stage: 'source', message: 'raw value 13px in padding',
  file: 'src/a.css', line: 12, symbol: '.button', snippet: 'padding: 13px', ...over,
});
const failing = (findings: Finding[]) => sourceUnit('web', { outcome: 'fail', findings });
const withSource = (units: CheckUnitResult[] | Error): StubInit['run'] => (stage) => (stage === 'source' ? units : [renderedUnit('web')]);

function coreCheck(name: string, stage: 'freshness' | 'spec', result: CheckUnitResult[] | Error = [], seen: CoreCheckContext[] = []): CoreCheck {
  return {
    name,
    stage,
    async run(ctx) {
      seen.push(ctx);
      if (result instanceof Error) throw result;
      return result;
    },
  };
}

function go(root: string, opts: Partial<RunCheckOptions> = {}, extras: RunCheckExtras = {}): Promise<CheckReport> {
  return runCheck(
    { root, tier: 'pr', scope: { all: true }, ...opts },
    { readOnly: true, builds: true, host: 'darwin', env: {}, ...extras, deps: { adapters: [], coreChecks: [], compat: COMPAT, ...extras.deps } },
  );
}
const units = (r: CheckReport) => r.results.map((x) => x.unit);
const byUnit = (r: CheckReport, u: string) => r.results.find((x) => x.unit === u);
const evaluated = (r: CheckReport): CheckUnitResult[] => [
  ...r.evaluation.errors, ...r.evaluation.blockingNotRun, ...r.evaluation.blockingFails, ...r.evaluation.skippedLocally,
];
const runCalls = (a: StubAdapter) => a.calls.filter((c) => c.method === 'run');
const callsOf = (a: StubAdapter, method: string) => a.calls.filter((c) => c.method === method);

// one passing core unit per core stage
const checks = () => [
  coreCheck('fresh', 'freshness', [unit('core:freshness:tokens', 'core', 'freshness')]),
  coreCheck('specs', 'spec', [unit('core:spec:Button', 'core', 'spec')]),
];

async function accept(root: string, findings: Finding[]): Promise<void> {
  const ids = fingerprintAll(findings);
  const fps = findings.map((f) => ({ ...f, ...ids.get(f)!, baselined: false }));
  await saveBaseline(root, withAccepted({ version: 1, entries: [] }, fps, REASON_OK, DATE));
}
// What --update-baseline would remove by `complete` and the units alone: Task 8's `pruned` with Task 12's rule
// (ranSuccessfullyIn), and seen = the ids of report.findings and report.withheld (findings that existed but were
// dropped from the report). updateBaseline also prunes nothing after a run that exits 2.
async function prunedBy(root: string, report: CheckReport): Promise<BaselineEntry[]> {
  const b = await loadBaseline(root);
  return pruned(b, new Set([...report.findings.map((f) => f.id), ...report.withheld]), ranSuccessfullyIn(report)).removed;
}
// A stale allowlist entry (Task 7) on platform p.
const staleSpec = (p: Platform): Finding => ({
  rule: `${p}/spec-token-stale`, scope: p, stage: 'spec', message: 'space.inline.md is allowlisted but unused',
  file: 'specs/components/button.md', symbol: `tokens.${p}`, snippet: 'space.inline.md',
});
// A spec check whose Button unit passes in each scope given.
const passingSpecs = (...scopes: Scope[]): CoreCheck => coreCheck('specs', 'spec', scopes.map((s) => unit(`${s}:spec:Button`, s, 'spec')));

describe('stagesFor', () => {
  it('edit is source only; pr and nightly run all four in order; a request narrows without reordering', () => {
    expect(stagesFor('edit')).toEqual(['source']);
    expect(stagesFor('pr')).toEqual(['freshness', 'spec', 'source', 'rendered']);
    expect(stagesFor('nightly')).toEqual(['freshness', 'spec', 'source', 'rendered']);
    expect(stagesFor('nightly', ['spec', 'freshness'])).toEqual(['freshness', 'spec']);
    expect(stagesFor('edit', ['rendered'])).toEqual([]);
  });
});

describe('runCheck: stages and tiers', () => {
  // review 2 of #255, finding 1
  it('edit with only a rejected path under the source globs asks that adapter, whose empty answer is an answer then and only then', async () => {
    const root = await repo(WEB_IOS, { 'src/a.css': '' });
    const none = { unit: 'web:source:none', scope: 'web', stage: 'source', outcome: 'not-run', findings: [], detail: 'adapter returned no results for these changed paths: "src/a.css"' };
    const edit = async (files: string[], rejected?: string[]) => {
      const web = passing('web', { run: () => [] });
      const ios = passing('ios');
      const r = await go(root, { tier: 'edit', scope: { all: false, files, components: [] }, ...(rejected ? { rejected } : {}) }, { deps: { adapters: [web, ios] } });
      expect(ios.calls).toEqual([]);
      return { asked: web.calls.some((c) => c.method === 'run'), web: r.results.filter((x) => x.scope === 'web' && x.stage === 'source'), code: r.evaluation.exitCode };
    };
    expect(await edit([], ['src/o\\dd.css'])).toEqual({ asked: true, web: [], code: 0 });
    expect(await edit([], ['docs/o\\dd.css'])).toEqual({ asked: false, web: [], code: 0 });
    expect(await edit(['src/a.css'], ['src/o\\dd.css'])).toMatchObject({ asked: true, web: [none], code: 1 });
  });

  it('edit with files [src/a.css] runs only web source with that scope; ios is not evaluated and its toolVersions is never called; exit 0', async () => {
    const root = await repo(WEB_IOS, { 'src/a.css': '' });
    const web = passing('web');
    const ios = passing('ios');
    const scope: CheckScope = { all: false, files: ['src/a.css'], components: [] };
    const r = await go(root, { tier: 'edit', scope }, { deps: { adapters: [web, ios] } });
    expect(r.stages).toEqual(['source']);
    // the adapter stages the run selects, so compat asks only for their tools (W1 Next.js run, L5)
    expect(web.calls).toEqual([{ method: 'toolVersions', stages: ['source'] }, { method: 'run', stage: 'source', scope }]);
    expect(ios.calls).toEqual([]);
    expect(units(r)).toEqual(['web:source:src/a.css']);
    expect(evaluated(r).filter((x) => x.scope === 'ios')).toEqual([]);
    expect(r.evaluation.exitCode).toBe(0);
  });

  // review codex-1 R14: an adapter whose source stage also reads `translations` (iOS's copy units over String Catalogs)
  // runs at edit for an edited catalog; one without the field does not (web's catalogs are named by sourceAlsoReads, issue #285)
  it('edit with only a translations file runs the source stage of the adapter that reads translations, and only it', async () => {
    const catalog = 'Sources/Localizable.xcstrings';
    const root = await repo({ platforms: { web: { ...WEB, translations: ['src/**/*.json'] }, ios: { ...IOS, translations: ['Sources/**/*.xcstrings'] } }, outputs: ['web', 'ios'] });
    const web = passing('web');
    const ios = passing('ios', { sourceReadsTranslations: true });
    const scope: CheckScope = { all: false, files: [catalog], components: [] };
    await go(root, { tier: 'edit', scope }, { deps: { adapters: [web, ios] } });
    expect(ios.calls).toEqual([{ method: 'toolVersions', stages: ['source'] }, { method: 'run', stage: 'source', scope }]);
    expect(web.calls).toEqual([]);
    const webOnly = passing('web');
    await go(root, { tier: 'edit', scope: { all: false, files: ['src/en.json'], components: [] } }, { deps: { adapters: [webOnly, passing('ios', { sourceReadsTranslations: true })] } });
    expect(webOnly.calls).toEqual([]);
  });

  // issue #285: what the source stage reads beside `source`, as the adapter names it: web's catalogs, wherever they are
  it('edit with only a file the adapter says its source stage reads besides starts that stage, and only it', async () => {
    const root = await repo(WEB_IOS);
    const [CATALOG, ODD] = ['locales/fr.json', 'locales/f\\r.json']; // test input
    const named: unknown[] = [];
    const also: NonNullable<StubInit['sourceAlsoReads']> = (_ctx, files) => {
      named.push(files);
      return files.filter((f) => f.startsWith('locales/'));
    };
    const edit = async (files: string[], init: StubInit = {}, opts: Partial<RunCheckOptions> = {}) => {
      const [web, ios] = [stubAdapter('web', { sourceAlsoReads: also, run: () => [], ...init }), passing('ios')];
      const r = await go(root, { tier: 'edit', scope: { all: false, files, components: [] }, ...opts }, { deps: { adapters: [web, ios] } });
      expect(ios.calls).toEqual([]);
      return { units: r.results.map((x) => x.unit), scopes: runCalls(web).map((c) => c.scope), code: r.evaluation.exitCode };
    };
    await writeFile(path.join(root, 'package.json'), '{}');
    await mkdir(path.join(root, 'locales'));
    await writeFile(path.join(root, CATALOG), '{}');
    expect(await edit([CATALOG], { run: withSource([sourceUnit('web')]) })).toEqual({ units: [sourceUnit('web').unit], scopes: [{ all: false, files: [CATALOG], components: [] }], code: 0 });
    expect(await edit([CATALOG])).toMatchObject({ units: ['web:source:none'], code: 1 }); // it is there, so no answer is none
    expect(await edit(['package.json'])).toEqual({ units: [], scopes: [], code: 0 });
    expect(await edit([CATALOG], { sourceAlsoReads: undefined })).toEqual({ units: [], scopes: [], code: 0 });
    // a changed name no path can hold: the stage is asked, and nothing is an answer
    expect(await edit([], {}, { rejected: [ODD] })).toEqual({ units: [], scopes: [{ all: false, files: [], components: [] }], code: 0 });
    expect(named).toContainEqual([ODD]);
    // off its host an adapter is asked nothing
    expect(await edit([CATALOG], { hosts: ['aix'], sourceAlsoReads: () => { throw new Error('test input: asked off its host'); } })).toEqual({ units: [], scopes: [], code: 0 });
  });

  // issue #295
  describe('a changed path that is not there', () => {
    const GONE = ['src/a.css', 'src/b.css'];
    const said = (p: string, ...files: string[]) => ({
      unit: `${p}:source:deleted`, scope: p, stage: 'source', outcome: 'pass', findings: [],
      advice: `these changed paths are not there now (deleted or moved, or never there), so nothing in them was checked: ${files.map((f) => JSON.stringify(f)).join(', ')}`,
    });
    // `there`: the files made. The stage answers for those of them in its scope, as a real one does
    const at = async (files: string[], there: string[] = [], init: StubInit = {}, prepare?: (root: string) => unknown) => {
      const root = await repo(WEB_IOS, Object.fromEntries(there.map((f) => [f, ''])));
      await prepare?.(root);
      const stub = (p: 'web' | 'ios') => stubAdapter(p, { run: (stage, scope) => (scope.all ? [] : scope.files.filter((f) => there.includes(f)).map((f) => unit(`${p}:source:${f}`, p, stage))), ...init });
      const [web, ios] = [stub('web'), stub('ios')];
      const r = await go(root, { tier: 'edit', scope: { all: false, files, components: [] } }, { deps: { adapters: [web, ios] } });
      return { r, web, ios, root };
    };

    it.each(['strict', 'baseline', 'observe'])('alone at %s: it is named, and the run passes', async (level) => {
      const { r } = await at(GONE, [], {}, async (root) => {
        const file = path.join(root, '.izzy-ds/config.json');
        const config = JSON.parse(await readFile(file, 'utf8')) as { platforms: { web: { level: string } } };
        config.platforms.web.level = level;
        await writeFile(file, JSON.stringify(config));
      });
      expect(r.results).toEqual([said('web', ...GONE)]);
      expect(r.evaluation.exitCode).toBe(0);
      expect(formatHuman(r).split('\n').filter((l) => l.includes('src/a.css'))).toEqual([expect.stringMatching(/^ADVICE .*web:source:deleted.*"src\/a\.css", "src\/b\.css"/)]);
    });

    it('beside another file: both are said, and the stage still gets the whole scope', async () => {
      const { r, web } = await at([...GONE, 'src/c.css'], ['src/c.css']);
      expect(r.results).toEqual([said('web', ...GONE), unit('web:source:src/c.css', 'web', 'source')]);
      expect(runCalls(web).map((c) => c.scope)).toEqual([{ all: false, files: [...GONE, 'src/c.css'], components: [] }]);
      expect(r.evaluation.exitCode).toBe(0);
    });

    it('each platform names its own, and a path outside every glob is no one\'s', async () => {
      const { r } = await at(['src/a.css', 'Sources/A.swift', 'docs/x.md']);
      expect(r.results).toEqual([said('web', 'src/a.css'), said('ios', 'Sources/A.swift')]);
    });

    it('what the stage says of such a path stands', async () => {
      const { r } = await at(['src/a.css'], [], { run: (stage) => [unit('web:source:link:src', 'web', stage, { outcome: 'error' })] });
      expect(r.results.map((x) => x.unit)).toEqual(['web:source:deleted', 'web:source:link:src']);
      expect(r.evaluation.exitCode).toBe(2);
    });

    it('a file that is there and that the stage says nothing of is still no result, alone or beside one that is gone', async () => {
      for (const files of [['src/c.css'], ['src/a.css', 'src/c.css']]) {
        const { r } = await at(files, ['src/c.css'], { run: () => [] });
        expect(r.results.map((x) => x.unit)).toContain('web:source:none');
        expect(r.evaluation.exitCode).toBe(1);
      }
    });

    it('a folder of the path that is a file now, and a dangling link', async () => {
      const { r } = await at(['src/c.css/a.css'], ['src/c.css'], { run: () => [] });
      expect(r.results).toEqual([said('web', 'src/c.css/a.css')]);
      if (process.platform === 'win32') return;
      const link = await at(['src/link.css'], [], { run: () => [] }, async (root) => (await mkdir(path.join(root, 'src'), { recursive: true }), symlink('nowhere', path.join(root, 'src/link.css'))));
      expect(link.r.results.map((x) => x.unit)).toEqual(['web:source:none']); // the link is there: the stage has to answer for it
    });

    // only "no such entry" says that a path is gone: a folder that can't be entered says nothing of what it holds
    it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('below a folder that cannot be entered nothing is said to be gone', async () => {
      const { r, root } = await at(['src/locked/a.css'], ['src/locked/a.css'], { run: () => [] }, (root) => chmod(path.join(root, 'src/locked'), 0o000));
      await chmod(path.join(root, 'src/locked'), 0o755);
      expect(r.results.map((x) => x.unit)).toEqual(['web:source:none']);
      expect(r.evaluation.exitCode).toBe(1);
    });

    it('many are named up to 20, then counted; a name is quoted, a control character in it an escape', async () => {
      const many = Array.from({ length: 23 }, (_, i) => `src/${String(i).padStart(2, '0')}.css`);
      const { r } = await at([...many].reverse());
      expect(r.results).toEqual([{ ...said('web'), advice: `${said('web', ...many.slice(0, 20)).advice}, and 3 more` }]);
      expect((await at(many.slice(0, 20))).r.results).toEqual([said('web', ...many.slice(0, 20))]);
      expect((await at(['src/a\u007f, b.css'])).r.results[0]?.advice).toContain(': "src/a\\u007f, b.css"');
    });

    it('a refused tool does not list it among the files not checked', async () => {
      const OLD = { stylelint: '17.15.0' };
      const all = async (ctx: { scope: CheckScope }) => (ctx.scope.all ? [] : ctx.scope.files);
      const beside = await at(['src/a.css', 'src/c.css', 'src/d.css'], ['src/c.css', 'src/d.css'], { toolVersions: OLD, filesForTools: async (ctx) => (await all(ctx)).filter((f) => f !== 'src/d.css') });
      expect(byUnit(beside.r, 'web:source:not-checked')?.detail).toContain('(stylelint): "src/c.css"; fix');
      expect(byUnit(beside.r, 'web:source:deleted')).toEqual(said('web', 'src/a.css'));
      const only = await at(['src/a.css', 'src/d.css'], ['src/d.css'], { toolVersions: OLD, filesForTools: async (ctx) => (await all(ctx)).filter((f) => f !== 'src/d.css') });
      expect(only.r.results.map((x) => x.unit)).toEqual(['web:source:deleted', 'web:compat:stylelint', 'web:source:src/d.css']);
    });

    // a deletion needs no host to be named; what is left of the edit does (review 1 of #327, finding 2)
    describe('of a platform this host cannot run', () => {
      const offHost = async (files: string[], there: string[], env: NodeJS.ProcessEnv, rejected?: string[]) => {
        const root = await repo(WEB_IOS, Object.fromEntries(there.map((f) => [f, ''])));
        const ios = passing('ios', { hosts: ['darwin'], sourceAlsoReads: () => { throw new Error('test input: asked off its host'); } });
        const opts = { tier: 'edit' as const, scope: { all: false as const, files, components: [] }, ...(rejected ? { rejected } : {}) };
        const r = await go(root, opts, { host: 'linux', env, deps: { adapters: [passing('web'), ios] } });
        expect(ios.calls).toEqual([]);
        return r;
      };
      const RUNS_ELSEWHERE = { unit: 'ios:source', scope: 'ios', stage: 'source', outcome: 'not-run', findings: [], detail: 'runs on darwin', requires: 'ci-environment' };

      it.each([['in CI', { CI: '1' }], ['outside CI', {}]])('%s, alone: it is named, and the run passes', async (_where, env) => {
        const r = await offHost(['Sources/A.swift'], [], env);
        expect(r.results).toEqual([said('ios', 'Sources/A.swift')]);
        expect(r.evaluation.exitCode).toBe(0);
      });

      it.each([['in CI', { CI: '1' }, 1], ['outside CI', {}, 0]])('%s, beside a file that is there: both are said', async (_where, env, code) => {
        const r = await offHost(['Sources/A.swift', 'Sources/B.swift'], ['Sources/B.swift'], env);
        expect(r.results).toHaveLength(2);
        expect(r.results).toEqual(expect.arrayContaining([said('ios', 'Sources/A.swift'), RUNS_ELSEWHERE]));
        expect(r.evaluation.exitCode).toBe(code);
      });

      it('a file that is there, or a name no path can hold, keeps the off-host answer alone', async () => {
        expect((await offHost(['Sources/B.swift'], ['Sources/B.swift'], {})).results).toEqual([RUNS_ELSEWHERE]);
        const odd = await offHost(['Sources/A.swift'], [], {}, ['Sources/a\\b.swift']);
        expect(odd.results.filter((x) => x.scope === 'ios')).toEqual(expect.arrayContaining([said('ios', 'Sources/A.swift'), RUNS_ELSEWHERE]));
      });
    });

    // review 2 of #327, finding 4: a file that needs a tool only because a compile may read it is named with that reason
    it('held for a compile, it and any other file are named with the reason, whether or not the stage has other work', async () => {
      const held = (files: string[], compiled: string[] | Error, there = ['src/c.css', 'src/d.css']) => at(files, there, {
        toolVersions: { stylelint: '17.15.0' }, filesForTools: async (ctx) => (ctx.scope.all ? [] : ctx.scope.files.filter((f) => f !== 'src/d.css')),
        filesForCompile: async () => { if (compiled instanceof Error) throw compiled; return compiled; },
      });
      const NAMED = 'web:source:not-checked';
      const detail = async (...args: Parameters<typeof held>) => byUnit((await held(...args)).r, NAMED)?.detail;
      const READ = 'a stylesheet that is compiled may read these paths, so they need the tools: ';
      const FAILED = 'compatibility checks of the platform failed (stylelint)';
      const FIX = '; fix the web:compat errors and run the check again';
      const NOT = `these files in scope were not checked, as ${FAILED}: `;
      expect(await detail(['src/c.css'], ['src/c.css'])).toBe(`${NOT}"src/c.css"; ${READ}"src/c.css"${FIX}`);
      expect(await detail(['src/a.css'], ['src/a.css'])).toBe(`${FAILED}; ${READ}"src/a.css"${FIX}`);
      expect(await detail(['src/c.css', 'src/a.css', 'src/d.css'], ['src/a.css'])).toBe(`${NOT}"src/c.css"; ${READ}"src/a.css"${FIX}`);
      expect(await detail(['src/c.css', 'src/d.css'], [])).toBe(`${NOT}"src/c.css"${FIX}`);
      // the platform's own errors are enough where nothing else holds the file, or where the adapter cannot say
      expect(await detail(['src/c.css'], [])).toBeUndefined();
      expect(await detail(['src/c.css'], new Error('test input: the walk failed'))).toBeUndefined();
      const asked: string[] = [];
      const fine = await at(['src/c.css'], ['src/c.css'], { toolVersions: { stylelint: '17.16.0' }, filesForTools: async () => ['src/c.css'], filesForCompile: async () => (asked.push('asked'), []) });
      expect([fine.r.evaluation.exitCode, asked]).toEqual([0, []]); // no tool is refused, so there is nothing to explain
    });

    it('at pr nothing is said of it', async () => {
      const root = await repo();
      const scope: CheckScope = { all: false, files: ['src/a.css'], components: [] };
      const r = await go(root, { tier: 'pr', scope }, { deps: { adapters: [passing('web')] } });
      expect(r.results.map((x) => x.unit)).not.toContain('web:source:deleted');
    });
  });

  // issue #328
  describe('a changed file that is there and that the source stage leaves out', () => {
    const said = (p: string, names: string) => ({
      unit: `${p}:source:left-out`, scope: p, stage: 'source', outcome: 'pass', findings: [],
      advice: `the source stage leaves these changed paths out, so it checked none of them by itself: ${names}`,
    });
    // test input: the stage takes `.css`, and gives its two reasons as a real adapter does
    const leaves: NonNullable<StubInit['sourceLeavesOut']> = async (ctx) =>
      ctx.scope.all ? [] : ctx.scope.files.filter((f) => !f.endsWith('.css')).map((file) => ({ file, why: file.endsWith('.md') ? 'a note' : 'an asset' }));
    const at = async (files: string[], init: StubInit = {}, there = files, opts: Partial<RunCheckOptions> = {}) => {
      const root = await repo({ ...WEB_IOS, platforms: { ...WEB_IOS.platforms, web: { ...WEB, source: ['src/**/*'] } } }, Object.fromEntries(there.map((f) => [f, ''])));
      const answers = (stage: string, scope: CheckScope) => (scope.all ? [] : scope.files.filter((f) => f.endsWith('.css') && there.includes(f)).map((f) => unit(`web:source:${f}`, 'web', stage as 'source')));
      const web = stubAdapter('web', { sourceLeavesOut: leaves, run: answers, ...init });
      const r = await go(root, { tier: 'edit', scope: { all: false, files, components: [] }, ...opts }, { deps: { adapters: [web, stubAdapter('ios')] } });
      return { r, web, units: r.results.map((x) => x.unit), code: r.evaluation.exitCode };
    };

    it('alone: it is named with the reason, the run passes, and the human report prints it', async () => {
      const { r, code } = await at(['src/a.md']);
      expect(r.results).toEqual([said('web', '"src/a.md" (a note)')]);
      expect(code).toBe(0);
      expect(formatHuman(r).split('\n').filter((l) => l.includes('src/a.md'))).toEqual([expect.stringMatching(/^ADVICE .*web:source:left-out.*"src\/a\.md" \(a note\)/)]);
    });

    it('beside a file the stage reads, and one that is gone: each is said, and the stage still gets the whole scope', async () => {
      const files = ['src/a.md', 'src/c.css', 'src/gone.md'];
      const { r, web, code } = await at(files, {}, ['src/a.md', 'src/c.css']);
      expect(r.results.map((x) => x.unit)).toEqual(['web:source:deleted', 'web:source:left-out', 'web:source:src/c.css']);
      expect(byUnit(r, 'web:source:left-out')).toEqual(said('web', '"src/a.md" (a note)'));
      expect(runCalls(web).map((c) => c.scope)).toEqual([{ all: false, files, components: [] }]);
      expect(code).toBe(0);
    });

    it('files of one reason stand together, 20 are named over every reason, and the rest counted', async () => {
      const notes = Array.from({ length: 12 }, (_, i) => `src/${String(i).padStart(2, '0')}.md`);
      const pngs = Array.from({ length: 11 }, (_, i) => `src/${String(i).padStart(2, '0')}.png`);
      const q = (fs: string[]) => fs.map((f) => JSON.stringify(f)).join(', ');
      expect((await at([...pngs, ...notes].reverse())).r.results).toEqual([said('web', `${q(notes.slice(0, 10))} (a note); ${q(pngs.slice(0, 10))} (an asset), and 3 more`)]);
      expect((await at([...notes, ...pngs.slice(0, 8)])).r.results).toEqual([said('web', `${q(notes)} (a note); ${q(pngs.slice(0, 8))} (an asset)`)]);
      expect((await at(['src/a\u007f, b.md'])).r.results).toEqual([said('web', '"src/a\\u007f, b.md" (a note)')]);
    });

    // the general rule: only a reason makes no answer an answer
    it('a file the adapter gives no reason for is still no result, alone or beside one that is left out', async () => {
      expect(await at(['src/c.css'], { run: () => [] })).toMatchObject({ units: ['web:source:none'], code: 1 });
      expect(await at(['src/a.md', 'src/c.css'], { run: () => [] })).toMatchObject({ units: ['web:source:left-out', 'web:source:none'], code: 1 });
      expect(await at(['src/a.md'], { sourceLeavesOut: undefined })).toMatchObject({ units: ['web:source:none'], code: 1 });
    });

    it('an adapter that fails to say is an error, beside a file the stage reads too', async () => {
      const sourceLeavesOut = async () => { throw new Error('test input: no answer'); };
      const alone = await at(['src/a.md'], { sourceLeavesOut });
      expect(alone).toMatchObject({ units: ['web:source:left-out', 'web:source:none'], code: 2 });
      expect(alone.r.results[0]).toEqual(unit('web:source:left-out', 'web', 'source', { outcome: 'error', detail: 'test input: no answer' }));
      expect(await at(['src/a.md', 'src/c.css'], { sourceLeavesOut })).toMatchObject({ units: ['web:source:left-out', 'web:source:src/c.css'], code: 2 });
    });

    it('what the stage says besides stands', async () => {
      const gap = () => [unit('web:source:unread:src', 'web', 'source', { outcome: 'error' })];
      expect(await at(['src/a.md'], { run: gap })).toMatchObject({ units: ['web:source:left-out', 'web:source:unread:src'], code: 2 });
    });

    it('the adapter is asked of the files a glob matches, that are there, are no link and that it does not read besides', async () => {
      const asked: unknown[] = [];
      const files = ['src/a.md', 'src/gone.md', 'src/fr.json', 'docs/x.md'];
      const { units: ids } = await at(files, {
        sourceAlsoReads: (_ctx, fs) => fs.filter((f) => f.endsWith('.json')),
        sourceLeavesOut: async (ctx) => (asked.push(ctx.scope), []),
      }, ['src/a.md', 'src/fr.json', 'docs/x.md']);
      expect(asked).toEqual([{ all: false, files: ['src/a.md'], components: [] }]);
      expect(ids).toEqual(['web:source:deleted', 'web:source:none']);
      asked.length = 0;
      await at(['docs/x.md'], { sourceLeavesOut: async (ctx) => (asked.push(ctx.scope), []) });
      expect(asked).toEqual([]);
    });

    it.skipIf(process.platform === 'win32')('a changed link is not one of them', async () => {
      const root = await repo({ ...WEB_IOS, platforms: { ...WEB_IOS.platforms, web: { ...WEB, source: ['src/**/*'] } } }, { 'src/a.md': '' });
      symlinkSync('a.md', path.join(root, 'src/b.md'));
      const web = stubAdapter('web', { sourceLeavesOut: leaves, sourceLinkUnits: async () => [], run: () => [] });
      const r = await go(root, { tier: 'edit', scope: { all: false, files: ['src/a.md', 'src/b.md'], components: [] } }, { deps: { adapters: [web, stubAdapter('ios')] } });
      expect(r.results).toEqual([said('web', '"src/a.md" (a note)')]);
    });

    // web: a file of no kind the walk takes, that a compile may read through an import
    it('one a refused tool holds back is not checked, and not left out as well; with the tools it is said', async () => {
      const init: StubInit = { filesForTools: async (ctx) => (ctx.scope.all ? [] : ctx.scope.files.filter((f) => f === 'src/a.md')), filesForCompile: async () => ['src/a.md'] };
      const refused = await at(['src/a.md', 'src/b.md'], { ...init, toolVersions: { stylelint: '17.15.0' } });
      expect(refused).toMatchObject({ units: ['web:compat:stylelint', 'web:source:not-checked', 'web:source:left-out'], code: 2 });
      expect(byUnit(refused.r, 'web:source:left-out')).toEqual(said('web', '"src/b.md" (a note)'));
      expect((await at(['src/a.md'], init)).r.results).toEqual([said('web', '"src/a.md" (a note)')]);
    });

    // web: no stylesheet imports Tailwind, so there is no compile to name (review 1 of #357, finding 6)
    it('one a refused tool holds back is named as not checked where it is the only file and no compile is the reason', async () => {
      const filesForTools: StubInit['filesForTools'] = async (ctx) => (ctx.scope.all ? [] : ctx.scope.files);
      const refused = await at(['src/a.md'], { filesForTools, toolVersions: { stylelint: '17.15.0' } });
      expect(refused).toMatchObject({ units: ['web:compat:stylelint', 'web:source:not-checked'], code: 2 });
      expect(byUnit(refused.r, 'web:source:not-checked')!.detail).toContain(': "src/a.md"; fix');
      // one that has no reason to be left out: the refusal is the whole answer, as before
      expect((await at(['src/c.css'], { filesForTools, toolVersions: { stylelint: '17.15.0' } })).units).toEqual(['web:compat:stylelint']);
    });

    // review 1 of #357, finding 2: whatever the adapter answers
    it('a file that a unit of the stage names, by its id or in a finding, is not called left out as well', async () => {
      const own = (f: string) => () => [unit(`web:source:copy:${f}`, 'web', 'source')];
      expect((await at(['src/a.md'], { run: own('src/a.md') })).units).toEqual(['web:source:copy:src/a.md']);
      const finding: Finding = { rule: 'web/x', scope: 'web', stage: 'source', message: 'test input', file: 'src/a.md', snippet: 'x' };
      expect((await at(['src/a.md', 'src/b.md'], { run: () => [unit('web:source:all', 'web', 'source', { outcome: 'fail', findings: [finding] })] })).r.results[0]).toEqual(said('web', '"src/b.md" (a note)'));
      expect((await at(['src/a.md'], { run: own('lib/src/a.md') })).units).toEqual(['web:source:left-out', 'web:source:copy:lib/src/a.md']); // another file
    });
    // the stage names a file as the disk lists it, the edit as it was typed: one entry on macOS, two on most Linux volumes
    it.each([['caf\u00e9', 'cafe\u0301'], ['cafe\u0301', 'caf\u00e9']])('a file typed as %j that the stage names as %j is not called left out where the two are one', async (typed, listed) => {
      const [edited, named] = [`src/${typed}.md`, `src/${listed}.md`];
      const finding: Finding = { rule: 'web/x', scope: 'web', stage: 'source', message: 'test input', file: named, snippet: 'x' };
      for (const said of [unit(`web:source:copy:${named}`, 'web', 'source'), unit('web:source:all', 'web', 'source', { outcome: 'fail', findings: [finding] })]) {
        const { units } = await at([edited], { run: () => [said] }, [edited, named]);
        expect(units).toEqual([...(formsAreOne() ? [] : ['web:source:left-out']), said.unit]);
      }
    });
    // review 2 of #357, finding 1
    it("a unit of another platform or another stage names no file of this platform's source stage", async () => {
      for (const other of [unit('ios:source:copy:src/a.md', 'ios', 'source'), unit('web:rendered:src/a.md', 'web', 'rendered')]) {
        expect((await at(['src/a.md'], { run: () => [other] })).r.results[0]).toEqual(said('web', '"src/a.md" (a note)'));
      }
    });
    it.skipIf(process.platform === 'win32')('a unit of a file whose name holds a colon names that file alone', async () => {
      const r = await at(['src/x:src/a.md', 'src/a.md'], { run: () => [unit('web:source:copy:src/x:src/a.md', 'web', 'source')] });
      expect(r.r.results[0]).toEqual(said('web', '"src/a.md" (a note)'));
    });

    // review 1 of #357, finding 7: UTF-16 puts U+10000 (a surrogate pair) before U+E000
    it('the paths are in code-point order before the list is cut', async () => {
      const ascii = Array.from({ length: 19 }, (_, i) => `src/${String(i).padStart(2, '0')}.md`);
      const [bmp, astral] = ['src/\u{e000}.md', 'src/\u{10000}.md'];
      const advice = (await at([astral, bmp, ...ascii])).r.results[0]!.advice!;
      expect([advice.includes(JSON.stringify(bmp)), advice.includes(JSON.stringify(astral)), advice.endsWith(', and 1 more')]).toEqual([true, false, true]);
      const none = (await at([astral, bmp, ...ascii], { sourceLeavesOut: undefined })).r.results[0]!.detail!;
      expect([none.includes(JSON.stringify(bmp)), none.includes(JSON.stringify(astral)), none.endsWith(', and 1 more')]).toEqual([true, false, true]);
    });

    // review 2 of #357, finding 5: the reasons' order is the other way round than their files'
    it('the list is cut by path and then grouped by reason, the reasons in the order of their first file', async () => {
      const files = Array.from({ length: 21 }, (_, i) => `src/${String(i).padStart(2, '0')}.md`);
      const why = (file: string) => (file === 'src/00.md' || file === 'src/02.md' ? 'z note' : 'a note');
      const { r } = await at([...files].reverse(), { sourceLeavesOut: async (ctx) => (ctx.scope.all ? [] : ctx.scope.files.map((file) => ({ file, why: why(file) }))) });
      const rest = files.slice(0, 20).filter((f) => why(f) === 'a note').map((f) => `"${f}"`).join(', ');
      expect(r.results).toEqual([said('web', `"src/00.md", "src/02.md" (z note); ${rest} (a note), and 1 more`)]);
    });

    // review 1 of #357, finding 5: it is the line that stops an agent's edit
    it('no result names the changed files that no reason covers, and only those', async () => {
      const detail = async (files: string[], init: StubInit = {}, there = files) => byUnit((await at(files, { run: () => [], ...init }, there)).r, 'web:source:none')?.detail;
      expect(await detail(['src/a.md', 'src/d.css', 'src/c.css', 'src/gone.css', 'docs/x.css'], {}, ['src/a.md', 'src/d.css', 'src/c.css', 'docs/x.css']))
        .toBe('adapter returned no results for these changed paths: "src/c.css", "src/d.css"');
      expect(await detail(['src/a.md'], { sourceLeavesOut: undefined })).toBe('adapter returned no results for these changed paths: "src/a.md"');
    });

    // review 1 of #357, finding 4
    it('a folder named like a file is not asked about, and keeps its answer', async () => {
      const root = await repo({ ...WEB_IOS, platforms: { ...WEB_IOS.platforms, web: { ...WEB, source: ['src/**/*'] } } }, { 'src/README.md/a.css': '' });
      const web = stubAdapter('web', { sourceLeavesOut: async () => { throw new Error('test input: asked'); }, run: () => [] });
      const r = await go(root, { tier: 'edit', scope: { all: false, files: ['src/README.md'], components: [] } }, { deps: { adapters: [web, stubAdapter('ios')] } });
      expect([r.results.map((u) => [u.unit, u.detail]), r.evaluation.exitCode]).toEqual([[['web:source:none', 'adapter returned no results for these changed paths: "src/README.md"']], 1]);
    });
    // no edit of such a file could ever pass otherwise, as the stage follows no link at any tier
    it.skipIf(process.platform === 'win32')('a file below a linked folder is left out for the link, wherever that leads, and the adapter is not asked of it', async () => {
      const root = await repo({ ...WEB_IOS, platforms: { ...WEB_IOS.platforms, web: { ...WEB, source: ['src/**/*'] } } }, { 'shared/deep/b.md': '', 'src/a.md': '' });
      const outside = tempDir('izzy-ds-run-outside-');
      writeFileSync(path.join(outside, 'b.md'), ''); // test input
      symlinkSync('../shared', path.join(root, 'src/inside'));
      symlinkSync(outside, path.join(root, 'src/outside'));
      const asked: string[] = [];
      const spy: NonNullable<StubInit['sourceLeavesOut']> = async (ctx) => (asked.push(...(ctx.scope.all ? ['all'] : ctx.scope.files)), leaves(ctx));
      const edit = async (files: string[], init: StubInit = {}) => {
        asked.length = 0;
        return go(root, { tier: 'edit', scope: { all: false, files, components: [] } }, { deps: { adapters: [stubAdapter('web', { sourceLeavesOut: spy, run: () => [], ...init }), stubAdapter('ios')] } });
      };
      for (const [file, link] of [['src/inside/deep/b.md', 'src/inside'], ['src/outside/b.md', 'src/outside']] as const) {
        const why = `"${file}" (it lies below "${link}", a symbolic link, which the walk of the source stage does not follow)`;
        for (const init of [{}, { sourceLinkUnits: async () => [] }, { sourceLeavesOut: undefined }] satisfies StubInit[]) {
          const r = await edit([file], init);
          expect([r.results, r.evaluation.exitCode]).toEqual([[said('web', why)], 0]);
          expect(asked).toEqual([]);
        }
        expect((await edit([file, 'src/a.md'])).results).toEqual([said('web', `"src/a.md" (a note); ${why}`)]);
        expect(asked).toEqual(['src/a.md']);
        // where the stage names the link, that is the answer
        const named = () => [unit(`web:source:link:${link}`, 'web', 'source', { outcome: 'error' })];
        expect((await edit([file], { run: named })).results.map((u) => u.unit)).toEqual([`web:source:link:${link}`]);
      }
      // the first link on the way; what is gone is gone; a changed link is not told, wherever it is
      symlinkSync('deep', path.join(root, 'shared/again'));
      symlinkSync('b.md', path.join(root, 'shared/deep/l.md'));
      const r = await edit(['src/inside/again/b.md', 'src/inside/gone.md', 'src/inside/deep/l.md'], { sourceLinkUnits: async () => [] });
      expect(r.results.map((u) => u.unit)).toEqual(['web:source:deleted', 'web:source:left-out']);
      expect(r.results[1]).toEqual(said('web', '"src/inside/again/b.md" (it lies below "src/inside", a symbolic link, which the walk of the source stage does not follow)'));
    });
    it.skipIf(process.platform === 'win32')('a changed link itself is not asked about, also of an adapter that names no links', async () => {
      const root = await repo({ ...WEB_IOS, platforms: { ...WEB_IOS.platforms, web: { ...WEB, source: ['src/**/*'] } } }, { 'src/a.md': '' });
      symlinkSync('a.md', path.join(root, 'src/l.md'));
      const r = await go(root, { tier: 'edit', scope: { all: false, files: ['src/l.md'], components: [] } }, { deps: { adapters: [stubAdapter('web', { sourceLeavesOut: leaves, run: () => [] }), stubAdapter('ios')] } });
      expect([r.results.map((u) => u.unit), r.evaluation.exitCode]).toEqual([['web:source:none'], 1]);
    });
    it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('a file that can not be looked at is not asked about', async () => {
      const root = await repo({ ...WEB_IOS, platforms: { ...WEB_IOS.platforms, web: { ...WEB, source: ['src/**/*'] } } }, { 'src/shut/a.md': '' });
      chmodSync(path.join(root, 'src/shut'), 0);
      try {
        const r = await go(root, { tier: 'edit', scope: { all: false, files: ['src/shut/a.md'], components: [] } }, { deps: { adapters: [stubAdapter('web', { sourceLeavesOut: leaves, run: () => [] }), stubAdapter('ios')] } });
        expect([r.results.map((u) => u.unit), r.evaluation.exitCode]).toEqual([['web:source:none'], 1]);
      } finally {
        chmodSync(path.join(root, 'src/shut'), 0o755);
      }
    });
    it('where a refused tool stops the whole stage, a file left out is still said', async () => {
      const r = await at(['src/a.md', 'src/c.css'], { toolVersions: { stylelint: '17.15.0' } });
      expect(r).toMatchObject({ units: ['web:compat:stylelint', 'web:source:left-out'], code: 2 });
    });
    it.skipIf(process.platform === 'win32')('an adapter that fails to say is one unit, beside a file below a link too', async () => {
      const root = await repo({ ...WEB_IOS, platforms: { ...WEB_IOS.platforms, web: { ...WEB, source: ['src/**/*'] } } }, { 'src/a.md': '', 'shared/b.md': '' });
      symlinkSync('../shared', path.join(root, 'src/linked'));
      const web = stubAdapter('web', { sourceLeavesOut: async () => { throw new Error('test input: no answer'); }, run: () => [] });
      const r = await go(root, { tier: 'edit', scope: { all: false, files: ['src/a.md', 'src/linked/b.md'], components: [] } }, { deps: { adapters: [web, stubAdapter('ios')] } });
      expect(r.results.map((u) => [u.unit, u.outcome, u.detail])).toEqual([
        ['web:source:left-out', 'error', 'test input: no answer'],
        ['web:source:none', 'not-run', 'adapter returned no results for these changed paths: "src/a.md", "src/linked/b.md"'],
      ]);
    });
    it('a file that goes before the adapter is asked is said as deleted', async () => {
      const root = await repo({ ...WEB_IOS, platforms: { ...WEB_IOS.platforms, web: { ...WEB, source: ['src/**/*'] } } }, { 'src/a.md': '', 'src/b.md': '' });
      // test input: it is asked this after the check has looked which files are there
      const sourceAlsoReads: StubInit['sourceAlsoReads'] = () => (rmSync(path.join(root, 'src/a.md'), { force: true }), []);
      const web = stubAdapter('web', { sourceLeavesOut: leaves, sourceAlsoReads, run: () => [] });
      const r = await go(root, { tier: 'edit', scope: { all: false, files: ['src/a.md', 'src/b.md'], components: [] } }, { deps: { adapters: [web, stubAdapter('ios')] } });
      expect([r.results.map((u) => u.unit), r.evaluation.exitCode]).toEqual([['web:source:deleted', 'web:source:left-out'], 0]);
      expect(r.results[0]!.advice).toContain(': "src/a.md"');
      expect(r.results[1]).toEqual(said('web', '"src/b.md" (a note)'));
    });

    it('off its host the adapter is not asked, and at pr nothing is said', async () => {
      const never: NonNullable<StubInit['sourceLeavesOut']> = async () => { throw new Error('test input: asked'); };
      expect((await at(['src/a.md'], { hosts: ['aix'], sourceLeavesOut: never })).units).toEqual(['web:source']);
      const pr = await at(['src/a.md'], { run: withSource([sourceUnit('web')]) }, ['src/a.md'], { tier: 'pr' });
      expect(pr.units).not.toContain('web:source:left-out');
    });
  });

  // issue #252: git names a changed link to a folder by the link's own path, which no file glob matches
  it.skipIf(process.platform === 'win32')('edit with only a link to a folder a source glob could match below runs the source stage of the adapter that names such links, and only it', async () => {
    const root = await repo(WEB_IOS);
    for (const dir of ['src/real', 'docs', 'Sources', 'shared']) mkdirSync(path.join(root, dir), { recursive: true });
    for (const link of ['src/linkeddir', 'docs/linkeddir', 'Sources/linkeddir']) symlinkSync('../shared', path.join(root, link));
    const edit = async (...files: string[]) => {
      const [web, ios] = [stubAdapter('web', { sourceLinkUnits: linksOfWalk() }), passing('ios')];
      const r = await go(root, { tier: 'edit', scope: { all: false, files, components: [] } }, { deps: { adapters: [web, ios] } });
      expect(ios.calls).toEqual([]);
      return { asked: web.calls.some((c) => c.method === 'run'), units: r.results.length, code: r.evaluation.exitCode };
    };
    expect(await edit('src/linkeddir')).toEqual({ asked: true, units: 0, code: 0 }); // the adapter's answer, nothing here, stands
    expect(await edit('src/real', 'src/gone')).toMatchObject({ asked: false });
    expect(await edit('docs/linkeddir', 'Sources/linkeddir')).toMatchObject({ asked: false });
  });

  // review 1 of #283, finding 4: a stage started for nothing asks for tools the project may not have, and the run exits 2
  it.skipIf(process.platform === 'win32')('edit with a changed link starts the source stage only where the stage would name it', async () => {
    const root = await repo({
      platforms: { web: { ...WEB, source: ['src/**/*.css'], generated: ['src/gen/**', 'src/gen.css', 'i18n/en.json'], translations: ['i18n/**/*.json'] }, ios: { ...IOS, source: ['src/**/*.css'], generated: ['src/gen.css'] } },
      outputs: ['web', 'ios'],
    });
    for (const dir of ['src', 'i18n', 'shared/below']) mkdirSync(path.join(root, dir), { recursive: true });
    writeFileSync(path.join(root, 'shared/a.txt'), '');
    const links = { 'src/linked.css': 'shared/a.txt', 'src/dir': 'shared', 'src/gone': 'nowhere', 'src/README': 'shared/a.txt', 'src/gen': 'shared', 'src/gen.css': 'shared/a.txt', 'src/node_modules': 'shared', 'i18n/fr': 'shared', 'i18n/en.json': 'shared/a.txt' };
    for (const [at, target] of Object.entries(links)) symlinkSync(path.join(root, target), path.join(root, at));
    const started = async (file: string, init: StubInit = {}) => {
      const [web, ios] = [stubAdapter('web', { sourceLinkUnits: linksOfWalk(init.sourceReadsTranslations), ...init }), passing('ios')];
      const r = await go(root, { tier: 'edit', scope: { all: false, files: [file], components: [] } }, { deps: { adapters: [web, ios] } });
      return [web.calls.length > 0, r.results.some((x) => x.unit === 'web:source:none'), ios.calls.length > 0];
    };
    // [web asked, its empty answer refused, iOS asked]: iOS names no folder link, and is asked by its globs alone, as before
    for (const file of ['src/dir', 'src/gone']) expect(await started(file), file).toEqual([true, false, false]);
    expect(await started('src/linked.css')).toEqual([true, false, true]);
    for (const file of ['src/README', 'src/gen', 'src/node_modules', 'i18n/fr', 'i18n/en.json']) expect(await started(file), file).toEqual([false, false, false]);
    expect(await started('src/gen.css')).toEqual([false, false, true]);
    // `generated` takes nothing out of translations, for an adapter that reads them
    for (const file of ['i18n/fr', 'i18n/en.json']) expect(await started(file, { sourceReadsTranslations: true }), file).toEqual([true, false, false]);
    // a path a glob matches starts the stage whatever its name; it is no result only where something is there (issue #295)
    mkdirSync(path.join(root, 'src/real/node_modules'), { recursive: true });
    writeFileSync(path.join(root, 'src/real/node_modules/a.css'), '');
    expect(await started('src/real/node_modules/a.css')).toEqual([true, true, true]);
    expect(await started('src/deleted.css')).toEqual([true, false, true]);
  });

  it.skipIf(process.platform === 'win32')('edit with a changed link starts the source stage when the adapter cannot tell, and asks nothing of an adapter off its host', async () => {
    const root = await repo();
    mkdirSync(path.join(root, 'src'), { recursive: true });
    symlinkSync('nowhere', path.join(root, 'src/dir'));
    const fails = () => Promise.reject(new Error('EIO: test input'));
    const scope: CheckScope = { all: false, files: ['src/dir'], components: [] };
    const web = stubAdapter('web', { sourceLinkUnits: fails, run: withSource(new Error('EIO: test input')) });
    const r = await go(root, { tier: 'edit', scope }, { deps: { adapters: [web] } });
    expect(r.results.map((x) => [x.unit, x.detail])).toEqual([['web:source', 'EIO: test input']]);
    const away = stubAdapter('web', { sourceLinkUnits: fails, hosts: ['darwin'] });
    expect((await go(root, { tier: 'edit', scope }, { host: 'linux', deps: { adapters: [away] } })).results).toEqual([]);
    expect(away.calls).toEqual([]);
  });

  it('pr records call order: freshness check, spec check, web source with {all:true}, web rendered with the graph-selected scope', async () => {
    const root = await repo();
    const log: string[] = [];
    const fresh: CoreCheck = { name: 'fresh', stage: 'freshness', run: async () => (log.push('freshness check'), []) };
    const specs: CoreCheck = { name: 'specs', stage: 'spec', run: async () => (log.push('spec check'), []) };
    const web = stubAdapter('web', {
      run: (stage, scope) => {
        log.push(`web ${stage} ${JSON.stringify(scope)}`);
        return [stage === 'source' ? sourceUnit('web') : renderedUnit('web')];
      },
    });
    // a narrowed scope: pr still runs the source rules over everything; rendered gets the graph's selection (Task 11):
    // no spec, so no component, and the scope's web files
    const scope: CheckScope = { all: false, files: ['src/a.css'], components: [] };
    const r = await go(root, { scope }, { deps: { adapters: [web], coreChecks: [specs, fresh] } });
    expect(log).toEqual(['freshness check', 'spec check', 'web source {"all":true}', 'web rendered {"all":false,"files":["src/a.css"],"components":[]}']);
    expect(r).toMatchObject({ version: 1, tier: 'pr', stages: ['freshness', 'spec', 'source', 'rendered'], scope });
    expect(r.evaluation.exitCode).toBe(0);
  });

  it('a core check that throws → error core:<name>, exit 2', async () => {
    const root = await repo();
    const boom = coreCheck('tokens-freshness', 'freshness', new Error('tokens-dist/registry.json differs from the tokens'));
    const r = await go(root, {}, { deps: { adapters: [passing('web')], coreChecks: [boom] } });
    expect(byUnit(r, 'core:tokens-freshness')).toEqual({
      unit: 'core:tokens-freshness', scope: 'core', stage: 'freshness', outcome: 'error', findings: [],
      detail: 'tokens-dist/registry.json differs from the tokens',
    });
    expect(r.evaluation.exitCode).toBe(2);
  });

  it('core checks receive root, config, registry, specs, tier, scope and the selection', async () => {
    const root = await repo(WEB_IOS, { 'specs/components/button.md': BUTTON });
    const seen: CoreCheckContext[] = [];
    const scope: CheckScope = { all: false, files: ['src/a.css'], components: ['Button'] };
    await go(root, { tier: 'nightly', scope }, {
      host: 'linux', deps: { adapters: [passing('web'), passing('ios')], coreChecks: [coreCheck('specs', 'spec', [], seen)] },
    });
    const ctx = seen[0] as SelectedCoreCheckContext;
    expect(ctx.root).toBe(root);
    expect(Object.keys(ctx.config.platforms)).toEqual(['web', 'ios']);
    expect(ctx.registry).toEqual(REGISTRY);
    expect(ctx.specs.map((s) => s.name)).toEqual(['Button']);
    expect(ctx.tier).toBe('nightly');
    expect(ctx.scope).toEqual(scope);
    expect(ctx.selection).toEqual({ platforms: ['web', 'ios'], host: 'linux' });
    expect(selectionOf(ctx)).toEqual({ platforms: ['web', 'ios'], host: 'linux' });
  });

  it('run() throwing on source → error web:source, exit 2; rendered still runs', async () => {
    const root = await repo();
    const web = passing('web', { run: withSource(new Error('stylelint exited 2')) });
    const r = await go(root, {}, { deps: { adapters: [web] } });
    expect(byUnit(r, 'web:source')).toEqual({
      unit: 'web:source', scope: 'web', stage: 'source', outcome: 'error', findings: [], detail: 'stylelint exited 2',
    });
    expect(units(r)).toContain('web:rendered:Button/default@izzy,light,ltr,default,en');
    expect(r.evaluation.exitCode).toBe(2);
  });

  it('an adapter returning [] for source → not-run web:source:none; exit 1 at strict and 0 at observe', async () => {
    const run = withSource([]);
    const strict = await go(await repo(), {}, { deps: { adapters: [stubAdapter('web', { run })] } });
    expect(byUnit(strict, 'web:source:none')).toEqual({
      unit: 'web:source:none', scope: 'web', stage: 'source', outcome: 'not-run', findings: [], detail: 'adapter returned no results',
    });
    expect(strict.evaluation.exitCode).toBe(1);
    const observe = await go(await repo({ platforms: { web: { ...WEB, level: 'observe' } } }), {}, { deps: { adapters: [stubAdapter('web', { run })] } });
    expect(units(observe)).toContain('web:source:none');
    expect(observe.evaluation.exitCode).toBe(0);
  });

  it('rendered follows the same rules: a throw → error web:rendered; [] → not-run web:rendered:none', async () => {
    const root = await repo();
    const throwing = stubAdapter('web', { run: (stage) => (stage === 'source' ? [sourceUnit('web')] : new Error('browser did not start')) });
    const r = await go(root, {}, { deps: { adapters: [throwing] } });
    expect(byUnit(r, 'web:rendered')).toEqual({
      unit: 'web:rendered', scope: 'web', stage: 'rendered', outcome: 'error', findings: [], detail: 'browser did not start',
    });
    const empty = stubAdapter('web', { run: (stage) => (stage === 'source' ? [sourceUnit('web')] : []) });
    const r2 = await go(root, {}, { deps: { adapters: [empty] } });
    expect(byUnit(r2, 'web:rendered:none')).toEqual({
      unit: 'web:rendered:none', scope: 'web', stage: 'rendered', outcome: 'not-run', findings: [], detail: 'adapter returned no results',
    });
  });

  it("stages ['freshness'] in pr (what doctor runs) → no adapter preparation, no toolVersions call and no synthetic not-run for built platforms", async () => {
    const root = await repo(WEB_IOS);
    // no ios adapter is registered: preparing adapters would report ios:adapter
    const web = passing('web');
    const fresh = coreCheck('fresh', 'freshness', [unit('core:freshness:tokens', 'core', 'freshness')]);
    const r = await go(root, { stages: ['freshness'] }, { deps: { adapters: [web], coreChecks: [fresh] } });
    expect(units(r)).toEqual(['core:freshness:tokens']);
    expect(web.calls).toEqual([]);
    expect(evaluated(r)).toEqual([]);
    expect(r.coverage.platforms).toEqual({});
    expect(r.evaluation.exitCode).toBe(0);
    // with 'spec' in the stages, the adapters are prepared
    const withSpec = await go(root, { stages: ['freshness', 'spec'] }, { deps: { adapters: [web], coreChecks: [fresh] } });
    expect(units(withSpec)).toContain('ios:adapter');
  });
});

describe('runCheck: compat', () => {
  it("toolVersions { stylelint: '17.15.0' } against 17.16.0 → error web:compat:stylelint; web run() never called; exit 2", async () => {
    const root = await repo();
    const web = passing('web', { toolVersions: { stylelint: '17.15.0' } });
    const r = await go(root, {}, { deps: { adapters: [web] } });
    expect(byUnit(r, 'web:compat:stylelint')).toEqual({
      unit: 'web:compat:stylelint', scope: 'web', stage: 'source', outcome: 'error', findings: [],
      detail: 'stylelint 17.15.0 installed, compat.json requires 17.16.0; install it in .: npm install --save-dev --save-exact stylelint@17.16.0',
    });
    expect(runCalls(web)).toEqual([]);
    expect(r.evaluation.exitCode).toBe(2);
  });

  it('a null or empty version reads as not installed', async () => {
    const root = await repo();
    const web = passing('web', { toolVersions: { swiftlint: '', stylelint: null } });
    const r = await go(root, {}, { deps: { adapters: [web] } });
    expect(r.results.filter((x) => x.unit.startsWith('web:compat')).map((x) => [x.unit, x.detail])).toEqual([
      ['web:compat:stylelint', 'stylelint is not installed; compat.json requires 17.16.0; install it in .: npm install --save-dev --save-exact stylelint@17.16.0'],
      ['web:compat:swiftlint', 'swiftlint is not installed; compat.json requires 0.65.1; install it in .: npm install --save-dev --save-exact swiftlint@0.65.1'],
    ]);
    expect(runCalls(web)).toEqual([]);
  });

  it("toolVersions { foo: '1.0.0' } with foo absent from compat.tools → error web:compat:foo; exit 2", async () => {
    const root = await repo();
    const web = passing('web', { toolVersions: { foo: '1.0.0', stylelint: '17.16.0' } });
    const r = await go(root, {}, { deps: { adapters: [web] } });
    expect(r.results.filter((x) => x.unit.startsWith('web:compat'))).toEqual([
      { unit: 'web:compat:foo', scope: 'web', stage: 'source', outcome: 'error', findings: [], detail: 'foo is not pinned in compat.json' },
    ]);
    expect(runCalls(web)).toEqual([]);
    expect(r.evaluation.exitCode).toBe(2);
  });

  it('toolVersions throwing → error web:compat; web run() never called', async () => {
    const root = await repo();
    const web = passing('web', { toolVersions: new Error('npx exited 1') });
    const r = await go(root, {}, { deps: { adapters: [web] } });
    expect(byUnit(r, 'web:compat')).toEqual({
      unit: 'web:compat', scope: 'web', stage: 'source', outcome: 'error', findings: [], detail: 'npx exited 1',
    });
    expect(runCalls(web)).toEqual([]);
    expect(r.evaluation.exitCode).toBe(2);
  });

  // issue #145: at edit the adapter says which files its source stage checks with no tool; a refused tool holds back the rest
  describe('files the source stage checks without a tool (Adapter.filesForTools)', () => {
    const CATALOG = 'src/fr.xml'; // test input
    const CODE = ['src/b.css', 'src/a.css'];
    const wide = { platforms: { web: { ...WEB, source: ['src/**/*'] } } };
    // as an adapter's own stage chooses its files: a walk of the globs, then the scope. All but XML goes to a tool
    const forTools: NonNullable<StubInit['filesForTools']> = async ({ root, config, scope }) => {
      const { files } = await walkRepo(root, config.platforms.web?.source ?? [], [], { keep: (f) => !f.endsWith('.xml') });
      return scope.all ? files : files.filter((f) => scope.files.includes(f));
    };
    const run = (stage: Stage, scope: CheckScope) => (scope.all ? [sourceUnit('web')] : scope.files.map((f) => unit(`web:source:${f}`, 'web', stage)));
    const OLD = { stylelint: '17.15.0' };
    // the files in scope are there, but those `prepare` takes away or puts in another form
    const at = async (files: string[], init: StubInit, opts: Partial<RunCheckOptions> = {}, prepare?: (root: string) => Promise<unknown>) => {
      const root = await repo(wide, Object.fromEntries(files.map((f) => [f, ''])));
      await prepare?.(root);
      const web = stubAdapter('web', { run, filesForTools: forTools, ...init });
      const r = await go(root, { tier: 'edit', scope: { all: false, files, components: [] }, ...opts }, { deps: { adapters: [web] } });
      return { web, r, asked: callsOf(web, 'toolVersions').length };
    };

    it('only such files: no tool version is asked for and the stage runs', async () => {
      const { r, asked } = await at([CATALOG], { toolVersions: OLD });
      expect(asked).toBe(0);
      expect(units(r)).toEqual([`web:source:${CATALOG}`]);
      expect(r.evaluation.exitCode).toBe(0);
    });

    it("another platform's changed file, or one of no platform, does not make this one ask for its tools", async () => {
      const { r, asked } = await at([CATALOG, 'app/A.kt'], { toolVersions: OLD });
      expect(asked).toBe(0);
      expect(units(r)).toContain(`web:source:${CATALOG}`);
      expect(units(r)).not.toContain('web:source:not-checked');
    });

    it('a refused tool: its error, the files held back named once, and the stage over the others only; exit 2', async () => {
      const { web, r } = await at([...CODE, CATALOG], { toolVersions: OLD });
      expect(units(r)).toEqual(['web:compat:stylelint', 'web:source:not-checked', `web:source:${CATALOG}`]);
      expect(byUnit(r, 'web:source:not-checked')).toEqual({
        unit: 'web:source:not-checked', scope: 'web', stage: 'source', outcome: 'error', findings: [],
        detail: "these files in scope were not checked, as compatibility checks of the platform failed (stylelint): \"src/a.css\", \"src/b.css\"; fix the web:compat errors and run the check again",
      });
      expect(runCalls(web).map((c) => c.scope)).toEqual([{ all: false, files: [CATALOG], components: [] }]);
      expect(r.evaluation.exitCode).toBe(2);
    });

    it('one file with a comma in its name does not read as two', async () => {
      const list = async (...files: string[]) => byUnit((await at([...files, CATALOG], { toolVersions: OLD })).r, 'web:source:not-checked')?.detail;
      expect(await list('src/a.css, b.css')).toContain(': "src/a.css, b.css"; fix');
      expect(await list('src/a.css', 'src/b.css')).toContain(': "src/a.css", "src/b.css"; fix');
    });

    // an error, as every other thing a check could not look at: printed whatever the policy, and no gap can excuse it
    it.each([
      ['strict', { level: 'strict' }],
      ['observe', { level: 'observe' }],
      ['baseline with a gap for it', { level: 'baseline', gaps: [{ unit: 'web:source:not-checked', reason: 'test input: known' }] }],
    ])('the human report names the files held back at %s', async (_name, policy) => {
      const root = await repo({ platforms: { web: { ...WEB, source: ['src/**/*'], ...policy } } }, { 'src/a.css': '', [CATALOG]: '' });
      const web = stubAdapter('web', { run, filesForTools: forTools, toolVersions: OLD });
      const r = await go(root, { tier: 'edit', scope: { all: false, files: ['src/a.css', CATALOG], components: [] } }, { deps: { adapters: [web] } });
      const lines = formatHuman(r).split('\n').filter((l) => l.includes('web:source:not-checked'));
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatch(/^ERROR .*"src\/a\.css"/);
      expect(r.evaluation.exitCode).toBe(2);
    });

    it('the tool versions failing as a whole hold the same files back, with no tool to name', async () => {
      const { r } = await at(['src/a.css', CATALOG], { toolVersions: new Error('npx exited 1') });
      expect(units(r)).toEqual(['web:compat', 'web:source:not-checked', `web:source:${CATALOG}`]);
      expect(byUnit(r, 'web:source:not-checked')?.detail).toBe(
        "these files in scope were not checked, as the compatibility check of the platform failed: \"src/a.css\"; fix the web:compat errors and run the check again",
      );
    });

    // what is no file now is nothing a tool could check: the stage takes none of these, so none asks for a tool or is held back
    it.each([
      ['a deleted file', (abs: string) => rm(abs)],
      ['a folder', (abs: string) => rm(abs).then(() => mkdir(abs))],
      ['a link', (abs: string) => rm(abs).then(() => symlink('fr.xml', abs))],
    ])('%s with the name of a file that needs the tools needs none', async (_what, turn) => {
      const { web, r, asked } = await at(['src/a.css', CATALOG], { toolVersions: OLD }, {}, (root) => turn(path.join(root, 'src/a.css')));
      expect(asked).toBe(0);
      expect(units(r).filter((u) => u.includes('compat') || u.includes('not-checked'))).toEqual([]);
      expect(runCalls(web).map((c) => c.scope)).toEqual([{ all: false, files: ['src/a.css', CATALOG], components: [] }]); // the stage still hears of it
      const beside = await at(['src/a.css', 'src/b.css', CATALOG], { toolVersions: OLD }, {}, (root) => turn(path.join(root, 'src/a.css')));
      expect(byUnit(beside.r, 'web:source:not-checked')?.detail).toContain(': "src/b.css";');
    });

    // the stage says itself what it could not look at, so it runs for such a path or name also when all else is held back
    it('beside a file held back, the stage still hears of a path that is no file now, and of a name no path can hold', async () => {
      const gone = await at(['src/a.css', 'src/b.css'], { toolVersions: OLD }, {}, (root) => rm(path.join(root, 'src/b.css')));
      expect(runCalls(gone.web).map((c) => c.scope)).toEqual([{ all: false, files: ['src/b.css'], components: [] }]);
      expect(byUnit(gone.r, 'web:source:not-checked')?.detail).toContain(': "src/a.css";');
      const named = await at(['src/a.css'], { toolVersions: OLD }, { rejected: ['src/f\\r.xml'] });
      expect(runCalls(named.web).map((c) => c.scope)).toEqual([{ all: false, files: [], components: [] }]);
      expect(byUnit(named.r, 'web:source:not-checked')?.detail).toContain(': "src/a.css";');
    });

    it('the adapter is asked once, with the context of the run', async () => {
      const seen: unknown[] = [];
      const ask: StubInit['filesForTools'] = async (ctx) => (seen.push([existsSync(path.join(ctx.root, 'src/a.css')), ctx.config.platforms.web?.source, ctx.scope, ctx.tier, ctx.rejected, Object.keys(ctx.registry.tokens).length > 0, 'noTools' in ctx]), []);
      await at(['src/a.css'], { toolVersions: OLD, filesForTools: ask }, { rejected: ['src/a\\b.css'] });
      expect(seen).toEqual([[true, ['src/**/*'], { all: false, files: ['src/a.css'], components: [] }, 'edit', ['src/a\\b.css'], true, false]]);
    });

    // Where it meets Adapter.sourceLinkUnits (issue #252). No glob matches a link's own path here, so only the adapter's
    // answer brings the stage to it, and both the gate and the split need that answer
    it.skipIf(process.platform === 'win32')('beside a file held back, a changed link the stage names still reaches it, and each platform is asked each question once', async () => {
      const root = await repo(WEB_IOS, { 'src/a.css': '', 'Sources/A.swift': '' });
      const files = ['Sources/A.swift', 'Sources/dir', 'src/a.css', 'src/dir'];
      for (const link of ['Sources/dir', 'src/dir']) symlinkSync('nowhere', path.join(root, link));
      const asked: string[] = [];
      const stub = (p: 'web' | 'ios', code: string, answer: StubInit['sourceLinkUnits']) => stubAdapter(p, {
        toolVersions: new Error('test input: no tool'),
        filesForTools: async () => (asked.push(`${p} files`), [code]),
        sourceLinkUnits: async (ctx) => (asked.push(`${p} links`), answer!(ctx)),
        run: (stage, scope) => (scope.all ? [] : scope.files.filter((f) => f.endsWith('dir')).map((f) => unit(`${p}:source:link:${f}`, p, stage, { outcome: 'error' }))),
      });
      const web = stub('web', 'src/a.css', async () => [unit('web:source:link:src/dir', 'web', 'source')]);
      const ios = stub('ios', 'Sources/A.swift', () => Promise.reject(new Error('EIO: test input'))); // it cannot tell: the stage does
      const r = await go(root, { tier: 'edit', scope: { all: false, files, components: [] } }, { deps: { adapters: [web, ios] } });
      expect(units(r)).toEqual(expect.arrayContaining(['web:source:not-checked', 'web:source:link:src/dir', 'ios:source:not-checked', 'ios:source:link:Sources/dir']));
      expect(byUnit(r, 'web:source:not-checked')?.detail).toContain(': "src/a.css";');
      expect([...asked].sort()).toEqual(['ios files', 'ios links', 'web files', 'web links']);
      expect([...runCalls(web), ...runCalls(ios)].map((c) => c.noTools)).toEqual([true, true]);
      expect(r.evaluation.exitCode).toBe(2);
    });

    // AdapterContext.noTools: with no comparison behind it, the stage must start no tool, whatever it finds in its scope
    it('the stage is told when no compatibility check stands behind it, and only then', async () => {
      const told = async (files: string[], stylelint: string, init: StubInit = {}) => runCalls((await at(files, { toolVersions: { stylelint }, ...init })).web).map((c) => c.noTools);
      expect(await told([CATALOG], '17.16.0')).toEqual([true]); // none was asked for
      expect(await told(['src/a.css', CATALOG], '17.15.0')).toEqual([true]); // it refused
      expect(await told(['src/a.css', CATALOG], '17.16.0')).toEqual([undefined]);
      expect(await told(['src/a.css', CATALOG], '17.16.0', { filesForTools: undefined })).toEqual([undefined]);
    });

    it('a selection that fails holds nothing back: the tools are compared, and a refusal stops the platform', async () => {
      const filesForTools = async () => Promise.reject(new Error('test input: the walk failed'));
      const { web, r, asked } = await at(['src/a.css', CATALOG], { toolVersions: OLD, filesForTools });
      expect(asked).toBe(1);
      expect(units(r)).toEqual(['web:compat:stylelint']);
      expect(runCalls(web)).toEqual([]);
      expect(runCalls((await at([CATALOG], { toolVersions: { stylelint: '17.16.0' }, filesForTools })).web).map((c) => c.noTools)).toEqual([undefined]);
    });

    it('a stage with nothing to say of the others adds no "no results" unit beside the refusal', async () => {
      const { r } = await at(['src/a.css', CATALOG], { toolVersions: OLD, run: () => [] });
      expect(units(r)).toEqual(['web:compat:stylelint', 'web:source:not-checked']);
    });

    it('the tools in order: one run over the whole scope', async () => {
      const { web, r, asked } = await at(['src/a.css', CATALOG], { toolVersions: { stylelint: '17.16.0' } });
      expect(asked).toBe(1);
      expect(runCalls(web).map((c) => c.scope)).toEqual([{ all: false, files: ['src/a.css', CATALOG], components: [] }]);
      expect(r.evaluation.exitCode).toBe(0);
    });

    it.each([
      ['every file in scope needs the tools', ['src/a.css'], {}],
      ['the adapter does not say (web today)', ['src/a.css', CATALOG], { filesForTools: undefined }],
      ['a file outside the globs needs none', ['src/a.css', 'docs/x.xml'], {}],
    ] as [string, string[], StubInit][])('a refusal stops the platform as before when %s', async (_why, files, init) => {
      const { web, r } = await at(files, { toolVersions: OLD, ...init });
      expect(units(r)).toEqual(['web:compat:stylelint']);
      expect(runCalls(web)).toEqual([]);
    });

    // no walk gives such a name to a stage, so none reaches a tool whatever its ending; the stage answers for it by itself
    it.each(['src/f\\r.xml', 'src/a\\b.css'])('a changed name no path can hold (%s) asks for no tool: the stage answers for it', async (name) => {
      const { web, asked } = await at([], { toolVersions: OLD }, { rejected: [name] });
      expect(asked).toBe(0);
      expect(runCalls(web)).toHaveLength(1);
      const { r, asked: beside } = await at([CATALOG], { toolVersions: OLD }, { rejected: [name] });
      expect(beside).toBe(0);
      expect(units(r)).toEqual([`web:source:${CATALOG}`]);
    });

    // these stages check the whole project whatever the scope names, so the tools are always asked for
    it.each([
      ['pr', { tier: 'pr' }],
      ['nightly', { tier: 'nightly' }],
      ['edit over everything', { tier: 'edit', scope: { all: true } }],
    ] as [string, Partial<RunCheckOptions>][])('%s: unchanged, the refusal stops the platform', async (_name, opts) => {
      const { web, r, asked } = await at([CATALOG], { toolVersions: OLD }, { stages: ['source'], ...opts });
      expect(asked).toBe(1);
      expect(units(r).filter((u) => u.startsWith('web:'))).toEqual(['web:compat:stylelint']);
      expect(runCalls(web)).toEqual([]);
    });
  });

  it('toolVersions is called once per platform, though source and rendered both run', async () => {
    const root = await repo();
    const web = passing('web', { toolVersions: { stylelint: '17.16.0' } });
    await go(root, {}, { deps: { adapters: [web] } });
    expect(callsOf(web, 'toolVersions')).toHaveLength(1);
    expect(runCalls(web).map((c) => c.stage)).toEqual(['source', 'rendered']);
  });

  it("without deps.compat, the package's compat.json is the pin", async () => {
    const real = await loadCompat();
    const pinned = real.tools['stylelint']!;
    const root = await repo();
    const run = (web: StubAdapter) =>
      runCheck({ root, tier: 'pr', scope: { all: true } }, { readOnly: true, host: 'darwin', env: {}, deps: { adapters: [web], coreChecks: [] } });
    const ok = await run(passing('web', { toolVersions: { stylelint: pinned } }));
    expect(units(ok).filter((u) => u.startsWith('web:compat'))).toEqual([]);
    const off = await run(passing('web', { toolVersions: { stylelint: '0.0.1' } }));
    expect(byUnit(off, 'web:compat:stylelint')?.detail).toBe(`stylelint 0.0.1 installed, compat.json requires ${pinned}; install it in .: npm install --save-dev --save-exact stylelint@${pinned}`);
  });
});

describe('runCheck: inputs', () => {
  it('a registry file that is not valid JSON → error core:registry with the RegistryError message; exit 2', async () => {
    const root = await repo({}, { 'tokens-dist/registry.json': '{ not json' });
    const expected = await loadRegistry(root).then(() => null, (e: unknown) => e);
    expect(expected).toBeInstanceOf(RegistryError);
    const seen: CoreCheckContext[] = [];
    const r = await go(root, {}, { deps: { adapters: [passing('web')], coreChecks: [coreCheck('specs', 'spec', [], seen)] } });
    expect(byUnit(r, 'core:registry')).toMatchObject({ scope: 'core', outcome: 'error', findings: [], detail: (expected as Error).message });
    expect(seen[0]!.registry).toBeNull();
    expect(r.evaluation.exitCode).toBe(2);
  });

  it('a registry path that cannot be read (a directory) → error core:registry', async () => {
    const root = await tracked({ '.izzy-ds/config.json': configText(), 'tokens-dist/registry.json/x': '' });
    const r = await go(root, {}, { deps: { adapters: [passing('web')] } });
    expect(byUnit(r, 'core:registry')).toMatchObject({ outcome: 'error' });
    expect(r.evaluation.exitCode).toBe(2);
  });

  it('no registry file (ENOENT) → no core:registry unit, and the core checks receive registry null', async () => {
    const root = await tracked({ '.izzy-ds/config.json': configText() });
    const seen: CoreCheckContext[] = [];
    const r = await go(root, {}, { deps: { adapters: [passing('web')], coreChecks: [coreCheck('specs', 'spec', [], seen)] } });
    expect(units(r)).not.toContain('core:registry');
    expect(seen[0]!.registry).toBeNull();
  });

  it('a malformed spec → fail core:spec-file:<file> with one core/spec-format finding', async () => {
    const root = await repo({}, { 'specs/components/button.md': 'no frontmatter here\n' });
    const [problem] = (await loadSpecs(root)).problems;
    expect(problem).toBeDefined();
    const r = await go(root, {}, { deps: { adapters: [passing('web')] } });
    const u = byUnit(r, 'core:spec-file:specs/components/button.md');
    expect(u).toMatchObject({ scope: 'core', stage: 'spec', outcome: 'fail' });
    expect(u!.findings).toHaveLength(1);
    expect(u!.findings[0]).toMatchObject({
      rule: 'core/spec-format', scope: 'core', stage: 'spec', file: 'specs/components/button.md', line: problem!.line,
      symbol: problem!.field, snippet: problem!.message, message: problem!.message,
    });
  });

  it('a run of the rendered stage alone reports a dropped spec, for the platform asked for, and a strict core blocks', async () => {
    const root = await repo({ core: { level: 'strict' } }, { 'specs/components/button.md': 'no frontmatter here\n' });
    const r = await go(root, { stages: ['rendered'], platforms: ['web'] }, { deps: { adapters: [passing('web')] } });
    expect(units(r).filter((u) => u.startsWith('core:spec-file:'))).toEqual(['core:spec-file:specs/components/button.md']);
    expect(r.evaluation.newFindings.map((f) => f.rule)).toEqual(['core/spec-format']);
    expect(r.evaluation.exitCode).toBe(1);
  });

  it('spec-file units belong to the spec and rendered stages: a run without either reports none', async () => {
    const root = await repo({}, { 'specs/components/button.md': 'no frontmatter here\n' });
    const edit = await go(root, { tier: 'edit' }, { deps: { adapters: [passing('web')] } });
    expect(units(edit).filter((u) => u.startsWith('core:spec-file:'))).toEqual([]);
    const sourceOnly = await go(root, { stages: ['source'] }, { deps: { adapters: [passing('web')] } });
    expect(units(sourceOnly).filter((u) => u.startsWith('core:spec-file:'))).toEqual([]);
  });

  it('loadSpecs rejecting → error core:specs, and the core checks receive no specs', async () => {
    const root = await repo({}, { 'specs/components/button.md': BUTTON });
    vi.mocked(loadSpecs).mockRejectedValueOnce(new Error('EMFILE: too many open files'));
    const seen: CoreCheckContext[] = [];
    const r = await go(root, {}, { deps: { adapters: [passing('web')], coreChecks: [coreCheck('specs', 'spec', [], seen)] } });
    expect(byUnit(r, 'core:specs')).toMatchObject({ scope: 'core', outcome: 'error', detail: 'EMFILE: too many open files' });
    expect(seen[0]!.specs).toEqual([]);
    expect(r.evaluation.exitCode).toBe(2);
  });

  it('role consumer reads specs from .izzy-ds/home/specs and the registry from .izzy-ds/home/tokens-dist/registry.json', async () => {
    const root = await tracked({
      '.izzy-ds/config.json': configText({ role: 'consumer', home: HOME_PIN, outputs: [] }),
      '.izzy-ds/home/tokens-dist/registry.json': JSON.stringify(REGISTRY),
      '.izzy-ds/home/specs/components/button.md': BUTTON,
      '.izzy-ds/home/specs/components/broken.md': 'no frontmatter here\n',
      // not the consumer's spec directory: never read
      'specs/components/card.md': 'no frontmatter here\n',
    });
    const seen: CoreCheckContext[] = [];
    const r = await go(root, {}, { deps: { adapters: [passing('web')], coreChecks: [coreCheck('specs', 'spec', [], seen)] } });
    expect(seen[0]!.specs.map((s) => s.file)).toEqual(['.izzy-ds/home/specs/components/button.md']);
    expect(seen[0]!.registry).toEqual(REGISTRY);
    expect(units(r).filter((u) => u.startsWith('core:spec-file:'))).toEqual(['core:spec-file:.izzy-ds/home/specs/components/broken.md']);
    expect(units(r).filter((u) => u.endsWith(':registry'))).toEqual([]);
  });

  it("a consumer's .izzy-ds/home symlinked outside the repo → error core:registry, and the registry outside is never used", async () => {
    const outside = await tracked({ 'tokens-dist/registry.json': JSON.stringify(REGISTRY) });
    const root = await tracked({ '.izzy-ds/config.json': configText({ role: 'consumer', home: HOME_PIN, outputs: [] }) });
    await symlink(outside, path.join(root, '.izzy-ds/home'));
    const seen: CoreCheckContext[] = [];
    const r = await go(root, {}, { deps: { adapters: [passing('web')], coreChecks: [coreCheck('specs', 'spec', [], seen)] } });
    expect(byUnit(r, 'core:registry')?.detail).toContain('resolves outside the root');
    expect(seen[0]!.registry).toBeNull();
    expect(r.evaluation.exitCode).toBe(2);
  });

  it('invalid config rejects with ConfigError; an invalid baseline rejects with BaselineError', async () => {
    const badConfig = await tracked({ '.izzy-ds/config.json': '{"version":2}' });
    await expect(go(badConfig)).rejects.toBeInstanceOf(ConfigError);
    const badBaseline = await repo({}, { '.izzy-ds/baseline.json': '{"version":1,"entries":[{}]}' });
    await expect(go(badBaseline, {}, { deps: { adapters: [passing('web')] } })).rejects.toBeInstanceOf(BaselineError);
  });

  it('a config that cannot be read for another reason → error core:config; no adapter is called', async () => {
    const root = await tracked({ '.izzy-ds/config.json/x': '' });
    const web = passing('web');
    const r = await go(root, {}, { deps: { adapters: [web] } });
    expect(units(r)).toEqual(['core:config']);
    expect(byUnit(r, 'core:config')).toMatchObject({ scope: 'core', outcome: 'error' });
    expect(web.calls).toEqual([]);
    expect(r.evaluation.exitCode).toBe(2);
  });

  it('a baseline that cannot be read for another reason → error core:baseline; the rest still runs', async () => {
    const root = await repo({}, { '.izzy-ds/baseline.json/x': '' });
    const web = passing('web');
    const r = await go(root, {}, { deps: { adapters: [web] } });
    expect(byUnit(r, 'core:baseline')).toMatchObject({ scope: 'core', outcome: 'error' });
    expect(runCalls(web).map((c) => c.stage)).toEqual(['source', 'rendered']);
    expect(r.evaluation.exitCode).toBe(2);
  });
});

describe('runCheck: findings and the baseline', () => {
  it("an adapter finding with file '/abs/a.css' → its unit is an error and the path is never stored; exit 2", async () => {
    const root = await repo();
    const web = passing('web', { run: withSource([failing([sourceFinding({ file: '/abs/a.css' })])]) });
    const r = await go(root, {}, { deps: { adapters: [web] } });
    expect(byUnit(r, 'web:source:src/a.css')).toEqual({
      unit: 'web:source:src/a.css', scope: 'web', stage: 'source', outcome: 'error', findings: [],
      detail: 'finding path is not repo-relative POSIX: /abs/a.css',
    });
    expect(r.findings).toEqual([]);
    expect(r.evaluation.exitCode).toBe(2);
  });

  it("a reasonless suppression → its message starts with 'suppressed without a reason: ' and its id is fingerprintAll's for the original", async () => {
    const root = await repo();
    const quiet = sourceFinding({ suppression: { marker: 'stylelint-disable' } });
    const blank = sourceFinding({ line: 20, suppression: { marker: 'stylelint-disable', reason: '  ' } });
    const other = sourceFinding({ line: 30 });
    const web = passing('web', { run: withSource([failing([quiet, blank, other])]) });
    const r = await go(root, {}, { deps: { adapters: [web] } });
    const ids = fingerprintAll([quiet, blank, other]);
    expect(r.findings.map((f) => [f.message, f.id])).toEqual([
      ['suppressed without a reason: raw value 13px in padding', ids.get(quiet)!.id],
      ['suppressed without a reason: raw value 13px in padding', ids.get(blank)!.id],
      ['raw value 13px in padding', ids.get(other)!.id],
    ]);
    expect(r.suppressions).toEqual([]);
    expect(r.evaluation.exitCode).toBe(1);
  });

  it('a reasoned suppression is reported under suppressions with its id and never fails', async () => {
    const root = await repo();
    const f = sourceFinding({ suppression: { marker: 'stylelint-disable', reason: 'legacy grid' } });
    const web = passing('web', { run: withSource([failing([f])]) });
    const r = await go(root, {}, { deps: { adapters: [web] } });
    expect(r.suppressions).toEqual([{ ...f, ...fingerprintAll([f]).get(f)!, baselined: false }]);
    expect(r.findings).toEqual([]);
    expect(byUnit(r, 'web:source:src/a.css')).toMatchObject({ outcome: 'pass', findings: [] });
    expect(r.evaluation.exitCode).toBe(0);
  });

  it('a finding whose id is in the baseline → baselined, exit 0 at strict; a new one → 1 at baseline; at observe → 0 and observed', async () => {
    const f = sourceFinding();
    const run = withSource([failing([f])]);
    const accepted = await repo();
    await accept(accepted, [f]);
    const r = await go(accepted, {}, { deps: { adapters: [stubAdapter('web', { run })] } });
    expect(r.findings.map((x) => x.baselined)).toEqual([true]);
    expect(r.evaluation.newFindings).toEqual([]);
    expect(r.evaluation.exitCode).toBe(0);

    const fresh = await go(await repo({ platforms: { web: { ...WEB, level: 'baseline' } } }), {}, { deps: { adapters: [stubAdapter('web', { run })] } });
    expect(fresh.findings.map((x) => x.baselined)).toEqual([false]);
    expect(fresh.evaluation.newFindings).toEqual(fresh.findings);
    expect(fresh.evaluation.newFindings[0]).toHaveProperty('id', fresh.findings[0]!.id);
    expect(fresh.evaluation.exitCode).toBe(1);

    const observe = await go(await repo({ platforms: { web: { ...WEB, level: 'observe' } } }), {}, { deps: { adapters: [stubAdapter('web', { run })] } });
    expect(observe.evaluation.observed).toEqual(observe.findings);
    expect(observe.evaluation.exitCode).toBe(0);
  });

  it("two findings identical apart from their line, one gaining a suppression reason: the other's id doesn't change", async () => {
    const root = await repo();
    const before = await go(root, {}, {
      deps: { adapters: [passing('web', { run: withSource([failing([sourceFinding({ line: 10 }), sourceFinding({ line: 20 })])]) })] },
    });
    const idBefore = before.findings.find((f) => f.line === 20)!.id;
    const reasoned = sourceFinding({ line: 10, suppression: { marker: 'stylelint-disable', reason: 'legacy grid' } });
    const after = await go(root, {}, {
      deps: { adapters: [passing('web', { run: withSource([failing([reasoned, sourceFinding({ line: 20 })])]) })] },
    });
    expect(after.suppressions.map((f) => f.line)).toEqual([10]);
    expect(after.findings.map((f) => [f.line, f.id])).toEqual([[20, idBefore]]);
  });

  it('two findings with one id in one run → their units become errors (an adapter with a coarse render.element); exit 2', async () => {
    const root = await repo();
    const contrast = (element?: string): Finding => ({
      rule: 'web/a11y-contrast', scope: 'web', stage: 'rendered', message: 'contrast 3.1:1 is below 4.5:1',
      render: { component: 'Button', state: 'default', config: LIGHT, check: 'a11y', ...(element ? { element } : {}) },
    });
    const at = (check: string, findings: Finding[]) =>
      unit(`web:rendered:Button/default@izzy,light,ltr,default,en#${check}`, 'web', 'rendered', { outcome: 'fail', findings });
    const adapter = (rendered: CheckUnitResult[]) => stubAdapter('web', { run: (stage) => (stage === 'source' ? [sourceUnit('web')] : rendered) });

    const same = await go(root, {}, { deps: { adapters: [adapter([at('a11y', [contrast(), contrast()])])] } });
    const sample = contrast();
    const sharedId = fingerprintAll([sample]).get(sample)!.id;
    const u = byUnit(same, 'web:rendered:Button/default@izzy,light,ltr,default,en#a11y')!;
    expect(u).toMatchObject({ outcome: 'error', findings: [] });
    expect(u.detail).toContain(sharedId);
    expect(u.detail).toContain('render.element');
    expect(same.findings).toEqual([]);
    expect(same.evaluation.exitCode).toBe(2);

    // across two units: both become errors
    const across = await go(root, {}, { deps: { adapters: [adapter([at('a11y', [contrast()]), at('targets', [contrast()])])] } });
    expect(across.results.filter((x) => x.stage === 'rendered').map((x) => x.outcome)).toEqual(['error', 'error']);

    // distinct elements: two findings, two ids, no error
    const distinct = await go(root, {}, { deps: { adapters: [adapter([at('a11y', [contrast('#save'), contrast('#cancel')])])] } });
    expect(new Set(distinct.findings.map((f) => f.id)).size).toBe(2);
    expect(distinct.evaluation.exitCode).toBe(1);
  });

  it('an element-less rendered finding is reported with an id and never throws for the run', async () => {
    const root = await repo();
    const f: Finding = {
      rule: 'web/a11y-contrast', scope: 'web', stage: 'rendered', message: 'contrast 3.1:1 is below 4.5:1',
      render: { component: 'Button', state: 'default', config: LIGHT, check: 'a11y' },
    };
    const web = stubAdapter('web', { run: (stage) => (stage === 'source' ? [sourceUnit('web')] : [renderedUnit('web', { outcome: 'fail', findings: [f] })]) });
    const r = await go(root, {}, { deps: { adapters: [web] } });
    expect(r.findings).toHaveLength(1);
    expect(r.findings[0]!.identity).toMatchObject({ kind: 'rendered', element: '' });
    expect(r.evaluation.exitCode).toBe(1);
  });
});

describe('runCheck: complete, pruning and the last report', () => {

  it("complete holds 'core:spec' and 'web:source' after a clean pr run, drops 'web:source' when a web source unit is an error, and is [] in edit", async () => {
    const root = await repo();
    const clean = await go(root, {}, { deps: { adapters: [passing('web')], coreChecks: checks() } });
    expect(clean.complete).toEqual(['core:freshness', 'core:spec', 'web:source']);
    expect(clean.withheld).toEqual([]);

    const failingRun = await go(root, {}, { deps: { adapters: [passing('web', { run: withSource([failing([sourceFinding()])]) })], coreChecks: checks() } });
    expect(failingRun.complete).toContain('web:source');

    const broken = [sourceUnit('web'), unit('web:source:src/b.css', 'web', 'source', { outcome: 'error', detail: 'stylelint crashed' })];
    const withError = await go(root, {}, { deps: { adapters: [passing('web', { run: withSource(broken) })], coreChecks: checks() } });
    expect(withError.complete).toEqual(['core:freshness', 'core:spec']);

    const edit = await go(root, { tier: 'edit' }, { deps: { adapters: [passing('web')], coreChecks: checks() } });
    expect(edit.complete).toEqual([]);
  });

  it('readOnly creates nothing under .izzy-ds/; otherwise .izzy-ds/cache/last-report.json parses to the returned report', async () => {
    const root = await repo();
    const tree = async () => (await readdir(path.join(root, '.izzy-ds'), { recursive: true })).sort();
    const web = () => passing('web', { run: withSource([failing([sourceFinding()])]) });
    await go(root, {}, { readOnly: true, deps: { adapters: [web()], coreChecks: checks() } });
    expect(await tree()).toEqual(['config.json']);
    const r = await go(root, {}, { readOnly: false, deps: { adapters: [web()], coreChecks: checks() } });
    expect(JSON.parse(await readTextSafe(root, LAST_REPORT_PATH))).toEqual(r);
    expect(r.findings).toHaveLength(1);
  });

  it('issue #172: a readOnly run without builds never calls the rendered stage: its unit is not-run and needs a build', async () => {
    const root = await repo();
    for (const opts of [{}, { stages: ['rendered'] }, { tier: 'nightly' }] satisfies Partial<RunCheckOptions>[]) {
      const web = passing('web');
      const r = await go(root, opts, { readOnly: true, builds: undefined, deps: { adapters: [web], coreChecks: checks() } });
      expect(runCalls(web).filter((c) => c.stage === 'rendered')).toEqual([]);
      expect(r.results.filter((u) => u.stage === 'rendered')).toEqual([{
        unit: 'web:rendered', scope: 'web', stage: 'rendered', outcome: 'not-run', findings: [], requires: 'build',
        detail: expect.stringMatching(/^the rendered checks build the project, which writes into it, and this run writes nothing there; run npx izzy-ds@\S+ check$/),
      }]);
    }
    const web = passing('web');
    const r = await go(root, {}, { readOnly: true, builds: true, deps: { adapters: [web], coreChecks: checks() } });
    expect(runCalls(web).filter((c) => c.stage === 'rendered')).toHaveLength(1);
    expect(r.results.filter((u) => u.requires === 'build')).toEqual([]);
  });

  it('issue #172: a core check is told as well that the run writes nothing', async () => {
    const root = await repo();
    const seen = async (extras: RunCheckExtras): Promise<unknown[]> => {
      const got: CoreCheckContext[] = [];
      await go(root, {}, { ...extras, deps: { adapters: [passing('web')], coreChecks: [coreCheck('specs', 'spec', [], got)] } });
      return got.map((c) => ('readOnly' in c ? c.readOnly : 'absent'));
    };
    expect(await seen({ readOnly: true, builds: undefined })).toEqual([true]);
    expect(await seen({ readOnly: true, builds: true })).toEqual(['absent']);
    expect(await seen({ readOnly: false })).toEqual(['absent']);
  });

  it('issue #172: a readOnly run tells every adapter context it writes nothing; builds: true, or a run that writes, does not', async () => {
    const root = await repo();
    const seen = async (extras: RunCheckExtras): Promise<unknown[]> => {
      const web = passing('web');
      const run = web.run.bind(web);
      const flags: unknown[] = [];
      web.run = (ctx, stage) => {
        flags.push([stage, 'readOnly' in ctx ? ctx.readOnly : 'absent']);
        return run(ctx, stage);
      };
      await go(root, {}, { ...extras, deps: { adapters: [web], coreChecks: checks() } });
      return flags;
    };
    expect(await seen({ readOnly: true, builds: undefined })).toEqual([['source', true]]); // no rendered stage: the next test
    expect(await seen({ readOnly: true, builds: true })).toEqual([['source', 'absent'], ['rendered', 'absent']]);
    expect(await seen({ readOnly: false })).toEqual([['source', 'absent'], ['rendered', 'absent']]);
  });

  it('dependencies() throwing → exactly one web:dependencies error unit, even when a spec check builds the graph as Task 6 does', async () => {
    const root = await repo();
    const web = passing('web', { dependencies: new Error('tsc crashed') });
    // shares runCheck's graph entry: same config object, same ready on-host platforms
    const graphUser: CoreCheck = {
      name: 'graph-user',
      stage: 'spec',
      async run(ctx) {
        const { platforms, host } = selectionOf(ctx);
        const { ready } = prepareAdapters({ ...ctx, cli: 'npx izzy-ds@0.0.0', adapters: [web], platforms, host }); // cli: test input
        await getGraph({ root: ctx.root, config: ctx.config, specs: ctx.specs, prepared: ready });
        return [];
      },
    };
    const r = await go(root, {}, { deps: { adapters: [web], coreChecks: [graphUser] } });
    expect(r.results.filter((x) => x.unit === 'web:dependencies')).toEqual([
      { unit: 'web:dependencies', scope: 'web', stage: 'spec', outcome: 'error', findings: [], detail: 'tsc crashed' },
    ]);
    expect(callsOf(web, 'dependencies')).toHaveLength(1);
  });

  it("dependencies() returning null for web in a clean pr run → complete lacks 'web:spec' and keeps 'web:source', so --update-baseline keeps web's spec-stage entries", async () => {
    const stale = staleSpec('web');
    const specs = passingSpecs('core', 'web');

    const resolved = await repo();
    await accept(resolved, [stale]);
    const control = await go(resolved, {}, { deps: { adapters: [passing('web')], coreChecks: [specs] } });
    expect(control.complete).toEqual(['core:spec', 'web:spec', 'web:source']);
    expect((await prunedBy(resolved, control)).map((e) => e.identity.rule)).toEqual(['web/spec-token-stale']);

    const unresolved = await repo();
    await accept(unresolved, [stale]);
    const r = await go(unresolved, {}, { deps: { adapters: [passing('web', { dependencies: null })], coreChecks: [specs] } });
    expect(r.complete).toEqual(['core:spec', 'web:source']);
    expect(await prunedBy(unresolved, r)).toEqual([]);
  });

  it("ios dependencies() returning null (its v1 design) in a clean pr run on a web+ios repo → complete has 'ios:spec', and a stale ios spec-stage entry is pruned", async () => {
    const root = await repo(WEB_IOS);
    await accept(root, [staleSpec('ios')]);
    const specs = passingSpecs('core', 'web', 'ios');
    const r = await go(root, {}, { deps: { adapters: [passing('web'), passing('ios', { dependencies: null })], coreChecks: [specs] } });
    expect(r.complete).toEqual(['core:spec', 'web:spec', 'web:source', 'ios:spec', 'ios:source']);
    expect((await prunedBy(root, r)).map((e) => e.identity.rule)).toEqual(['ios/spec-token-stale']);
  });

  it('getGraph rejecting → error core:graph, and no closure platform counts its spec stage complete', async () => {
    const root = await repo();
    vi.mocked(getGraph).mockRejectedValueOnce(new Error('EMFILE: too many open files'));
    const specs = coreCheck('specs', 'spec', [unit('web:spec:Button', 'web', 'spec')]);
    const r = await go(root, {}, { deps: { adapters: [passing('web')], coreChecks: [specs] } });
    expect(byUnit(r, 'core:graph')).toMatchObject({ scope: 'core', outcome: 'error', detail: 'EMFILE: too many open files' });
    expect(r.complete).not.toContain('web:spec');
    expect(r.evaluation.exitCode).toBe(2);
  });

  // F1: a platform that isn't ready gets its allowlist skipped (Task 7) and runs no adapter stage, so its spec units
  // can pass with the allowlist findings never computed. Its spec, source and rendered pairs are never complete.
  describe("a selected platform that isn't ready never has its spec or source stage complete", () => {
    it('ios:options (options its schema refuses) → complete lacks ios:spec and ios:source; the stale ios entry is kept', async () => {
      const root = await repo({ ...WEB_IOS, platforms: { web: WEB, ios: { ...IOS, options: { simulator: 'iPhone 17' } } } });
      await accept(root, [staleSpec('ios')]);
      const r = await go(root, {}, { deps: { adapters: [passing('web'), passing('ios')], coreChecks: [passingSpecs('core', 'web', 'ios')] } });
      expect(units(r)).toContain('ios:options');
      expect(r.complete).toEqual(['core:spec', 'web:spec', 'web:source']);
      expect(await prunedBy(root, r)).toEqual([]);
    });

    it('ios:adapter (no ios adapter registered) → complete lacks ios:spec and ios:source; the stale ios entry is kept', async () => {
      const root = await repo(WEB_IOS);
      await accept(root, [staleSpec('ios')]);
      const r = await go(root, {}, { deps: { adapters: [passing('web')], coreChecks: [passingSpecs('core', 'web', 'ios')] } });
      expect(units(r)).toContain('ios:adapter');
      expect(r.complete).toEqual(['core:spec', 'web:spec', 'web:source']);
      expect(await prunedBy(root, r)).toEqual([]);
    });

    it('no registry file (every platform gets <p>:registry) → no platform spec or source pair is complete; stale entries are kept', async () => {
      const root = await tracked({ '.izzy-ds/config.json': configText(WEB_IOS) });
      await accept(root, [staleSpec('web'), staleSpec('ios')]);
      const r = await go(root, {}, { deps: { adapters: [passing('web'), passing('ios')], coreChecks: [passingSpecs('core', 'web', 'ios')] } });
      expect(units(r)).toEqual(expect.arrayContaining(['web:registry', 'ios:registry']));
      expect(r.complete).toEqual(['core:spec']);
      expect(await prunedBy(root, r)).toEqual([]);
    });
  });

  // F2: no spec check saw the specs or the registry, so no spec stage is complete in any scope.
  it('loadSpecs rejecting (core:specs) → no <scope>:spec pair is complete; the stale web spec-stage entry is kept', async () => {
    const root = await repo({}, { 'specs/components/button.md': BUTTON });
    await accept(root, [staleSpec('web')]);
    vi.mocked(loadSpecs).mockRejectedValueOnce(new Error('EMFILE: too many open files'));
    const r = await go(root, {}, { deps: { adapters: [passing('web')], coreChecks: [passingSpecs('core', 'web')] } });
    expect(units(r)).toContain('core:specs');
    expect(r.complete).toEqual(['web:source']);
    expect(await prunedBy(root, r)).toEqual([]);
  });

  // PR #10 C7: rendered entries are pruned only on a platform whose platform-wide rendered work all passed or failed.
  it("renderedComplete: ['web'] after a clean pr run; [] beside a platform-wide not-run or a spec-less error, in edit, and without a graph", async () => {
    const root = await repo({}, { 'specs/components/button.md': BUTTON });
    const withRendered = (...extra: CheckUnitResult[]) =>
      stubAdapter('web', { run: (stage) => (stage === 'source' ? [sourceUnit('web')] : [renderedUnit('web'), ...extra]) });
    const screen = (outcome: CheckUnitResult['outcome']) => unit('web:rendered:Screen/default@izzy,light,ltr,default,en', 'web', 'rendered', { outcome });
    // Button's other states get coverage units: they don't count
    expect((await go(root, {}, { deps: { adapters: [withRendered(screen('pass'))] } })).renderedComplete).toEqual(['web']);
    expect((await go(root, {}, { deps: { adapters: [withRendered(unit('web:rendered:route-home', 'web', 'rendered', { outcome: 'not-run' }))] } })).renderedComplete).toEqual([]);
    expect((await go(root, {}, { deps: { adapters: [withRendered(screen('error'))] } })).renderedComplete).toEqual([]);
    expect((await go(root, { tier: 'edit', scope: { all: false, files: ['src/a.css'], components: [] } }, { deps: { adapters: [withRendered()] } })).renderedComplete).toEqual([]);
    vi.mocked(getGraph).mockRejectedValueOnce(new Error('EMFILE: too many open files'));
    expect((await go(root, {}, { deps: { adapters: [withRendered()] } })).renderedComplete).toEqual([]);
  });

  // PR #10 C6: a spec loadSpecs excluded was never checked, so its spec-stage entries can't be judged fixed.
  it('a spec loadSpecs excludes (a missing required heading) → no <scope>:spec pair is complete; the stale entry is kept', async () => {
    const root = await repo({}, {
      'specs/components/button.md': BUTTON,
      'specs/components/card.md': BUTTON.replace('name: Button', 'name: Card').replace('## Anatomy\n', '## Anatomie\n'),
    });
    await accept(root, [staleSpec('web')]);
    const r = await go(root, {}, { deps: { adapters: [passing('web')], coreChecks: [passingSpecs('core', 'web')] } });
    expect(units(r)).toContain('core:spec-file:specs/components/card.md');
    expect(r.complete).toEqual(['web:source']);
    expect(await prunedBy(root, r)).toEqual([]);
  });

  it('an unreadable registry (core:registry) → no <scope>:spec pair is complete; the stale core spec-stage entry is kept', async () => {
    const root = await repo({}, { 'tokens-dist/registry.json': '{ not json' });
    const unknown: Finding = {
      rule: 'core/spec-token-unknown', scope: 'core', stage: 'spec', message: 'color.action.secondary is not in the registry',
      file: 'specs/components/button.md', symbol: 'tokens.web', snippet: 'color.action.secondary',
    };
    await accept(root, [unknown]);
    const r = await go(root, {}, { deps: { adapters: [passing('web')], coreChecks: [passingSpecs('core', 'web')] } });
    expect(units(r)).toContain('core:registry');
    expect(r.complete).toEqual([]);
    expect(await prunedBy(root, r)).toEqual([]);
  });

  // F3: a finding dropped by the shared-id or path rule existed. Its id is withheld (pruning counts it as seen), and its
  // own scope's stage is never complete, whichever unit held it.
  it('a duplicated web spec finding held by a core unit (P3b) → web:spec is not complete, its id is withheld, and its entry is kept', async () => {
    const root = await repo();
    const stale = staleSpec('web');
    await accept(root, [stale]);
    // the spec check reports one finding object twice, under the core unit
    const specs = coreCheck('specs', 'spec', [
      unit('core:spec:Button', 'core', 'spec', { outcome: 'fail', findings: [stale, stale] }), unit('web:spec:Button', 'web', 'spec'),
    ]);
    const r = await go(root, {}, { deps: { adapters: [passing('web')], coreChecks: [specs] } });
    expect(byUnit(r, 'core:spec:Button')).toMatchObject({ outcome: 'error', findings: [] });
    expect(r.complete).toEqual(['web:source']);
    expect(r.withheld).toEqual([fingerprintAll([stale]).get(stale)!.id]);
    expect(await prunedBy(root, r)).toEqual([]);
  });

  it("a duplicated Button rendered finding held by a Card unit (P3d) → its id is withheld, so its entry is kept though Button's units passed", async () => {
    const root = await repo();
    const contrast = (): Finding => ({
      rule: 'web/a11y-contrast', scope: 'web', stage: 'rendered', message: 'contrast 3.1:1 is below 4.5:1',
      render: { component: 'Button', state: 'default', config: LIGHT, check: 'a11y', element: '#save' },
    });
    const accepted = contrast();
    await accept(root, [accepted]);
    const card = unit('web:rendered:Card/default@izzy,light,ltr,default,en#a11y', 'web', 'rendered', {
      outcome: 'fail', findings: [contrast(), contrast()],
    });
    // renderedUnit('web') is Button/default in the same configuration, and it passes
    const web = stubAdapter('web', { run: (stage) => (stage === 'source' ? [sourceUnit('web')] : [renderedUnit('web'), card]) });
    const r = await go(root, {}, { deps: { adapters: [web] } });
    expect(byUnit(r, card.unit)).toMatchObject({ outcome: 'error', findings: [] });
    expect(r.withheld).toEqual([fingerprintAll([accepted]).get(accepted)!.id]);
    expect(await prunedBy(root, r)).toEqual([]);
  });

  // Regression pin (PR #60): a nightly pass under forced colours repeated the normal axe run, so one violation came back
  // from two units with one id and made both errors (exit 2). The web adapter's real planUnits and unitResults build the
  // units here; the gallery, themes and axe result are test inputs.
  it('at nightly, one axe violation on a states-page component state is one finding and exit 1', async () => {
    const root = await repo();
    const themes: ThemesManifest = {
      v: 1, prefix: 'izzy', brands: ['izzy'], appearances: ['light'], default: { brand: 'izzy', appearance: 'light' },
      projection: { brand: 'izzy', appearance: 'light' }, tailwind: {},
    };
    const options = webOptionsSchema.parse({
      rendered: {
        build: null, serve: ['node', 'serve.mjs', '4391'], baseUrl: 'http://127.0.0.1:4391', routes: [],
        gallery: { kind: 'states-route', index: '/izzy-ds/states/index.json', page: '/{locale}/izzy-ds/states/{component}/{state}/?brand={brand}&theme={appearance}' },
      },
    });
    const ctx = { root, config: { sourceLocale: 'en' }, options, tier: 'nightly', scope: { all: true } } as unknown as AdapterContext<WebOptions>;
    const { units: planned } = planUnits(ctx, themes, [LIGHT], [{ component: 'Button', state: 'default' }], [], 'http://127.0.0.1:4391');
    const axe = [{ rule: 'image-alt', impact: 'critical', target: 'img', help: 'Images must have alternative text' }];
    const results = planned.flatMap((u) => unitResults(u, { id: u.id, axe, motion: [], visual: { status: 'match' } }, undefined, true, 'izzy-ds web update-screenshots'));
    const web = stubAdapter('web', { run: (stage) => (stage === 'source' ? [sourceUnit('web')] : results) });
    const r = await go(root, { tier: 'nightly' }, { deps: { adapters: [web] } });
    expect(r.results.filter((x) => x.outcome === 'error')).toEqual([]);
    expect(r.findings.map((f) => f.rule)).toEqual(['web/axe/image-alt']);
    expect(r.evaluation.exitCode).toBe(1);
  });

  // A Storybook gallery has no '#forced-colors' units. Nothing a project recorded against one is left to act: an
  // addon-a11y finding names no element, so it can never have been accepted, and a gap on the unit matches nothing
  it("a gap on a '#forced-colors' unit no run makes is ignored in silence, and an addon-a11y finding of one can't be accepted", async () => {
    const gone = 'web:rendered:Button/default@izzy,light,ltr,default,en#forced-colors';
    const root = await repo({ platforms: { web: { ...WEB, level: 'observe', gaps: [{ unit: gone, reason: REASON_OK }] } } });
    // test input: the finding such a unit held
    const forced: Finding = {
      rule: 'web/storybook-a11y', scope: 'web', stage: 'rendered', message: 'test input',
      render: { component: 'Button', state: 'default', config: LIGHT, check: 'forced-colors' },
    };
    await expect(accept(root, [forced])).rejects.toThrow(/names no element, so it can't be accepted/);
    const r = await go(root, {}, { deps: { adapters: [passing('web')] } });
    expect(r.evaluation.exitCode).toBe(0);
    expect(r.findings).toEqual([]);
    expect(units(r)).not.toContain(gone);
  });

  // PR #60, bug 2: addon-a11y's failure message names each violation of a story once per element. The messages are
  // test inputs in the matcher's exact format (test/support/addon-a11y-message.ts).
  const STORY = { id: 'button--muted', name: 'Muted', importPath: './src/Button.stories.tsx', exportName: 'Muted' };
  const storyFindings = (messages: string[]): Finding[] => [...storyUnits({
    stories: [{ entry: { component: 'Button', state: 'default', storyId: STORY.id }, story: STORY }],
    result: { ran: new Set([STORY.id]), failed: new Map([[STORY.id, failureLines(messages)]]), other: new Map() },
    overrides: new Map(), preview: null, config: LIGHT, fileOf: () => 'src/Button.stories.tsx', why: 'test input',
  }).values()].flatMap((x) => ('findings' in x ? x.findings : []));
  const storyRun = (root: string, findings: Finding[]) =>
    go(root, {}, { deps: { adapters: [stubAdapter('web', { run: (stage) => (stage === 'source' ? [sourceUnit('web')] : [renderedUnit('web', { outcome: 'fail', findings })]) })] } });
  const contrastAt = (target: string) => ({ id: 'color-contrast', help: CONTRAST, url: CONTRAST_URL, nodes: [{ target, html: '<b>test input</b>' }] });

  it('two violations of one Storybook story are two findings with two ids: the unit fails with exit 1', async () => {
    const root = await repo();
    const message = matcherMessage([
      { ...contrastAt('button'), nodes: [{ target: 'button', html: '<button>Save</button>' }, { target: 'a', html: '<a href="/x">More</a>' }] },
      { id: 'label', help: 'Form elements must have labels', nodes: [{ target: 'input', html: '<input>' }] },
      { id: 'button-name', help: 'Buttons must have discernible text', nodes: [{ target: 'button', html: '<button>Save</button>' }] },
    ]);
    const found = storyFindings([message, message]);
    expect(found.map((f) => [f.rule, f.render?.element])).toEqual([
      ['web/storybook-a11y/color-contrast', 'button'], ['web/storybook-a11y/color-contrast', 'a'],
      ['web/storybook-a11y/label', 'input'], ['web/storybook-a11y/button-name', 'button'],
    ]);
    const r = await storyRun(root, found);
    expect(r.results.filter((x) => x.outcome === 'error')).toEqual([]);
    expect(r.findings).toHaveLength(4);
    expect(r.evaluation.exitCode).toBe(1);

    // naming its element, a Storybook violation can now be accepted like a states-page one: the run passes
    await accept(root, [found[0]!]);
    const after = await storyRun(root, [found[0]!]);
    expect(after.findings.map((f) => [f.rule, f.baselined])).toEqual([['web/storybook-a11y/color-contrast', true]]);
    expect(after.evaluation.exitCode).toBe(0);

    // a message it can't read fails closed: one web/storybook-a11y finding with the message's text, never dropped
    const bare = storyFindings([message.replace(/Expected the HTML found at /g, 'Found at ')]);
    expect(bare.map((f) => [f.rule, f.render?.element])).toEqual([['web/storybook-a11y', undefined]]);
    expect(bare[0]!.snippet).toContain('Buttons must have discernible text (button-name)');
  });

  // review 2, F1: an accepted axe finding never hides another failure of the same story test
  it('a story whose axe finding is accepted still fails when its test failed for another reason too', async () => {
    const root = await repo();
    const both = storyFindings([matcherMessage([contrastAt('button')]), 'Error: afterEach threw (test input)\n    at story.tsx:3']);
    expect(both.map((f) => f.rule)).toEqual(['web/storybook-a11y/color-contrast', 'web/storybook-a11y']);
    await accept(root, [both[0]!]);
    const r = await storyRun(root, both);
    expect(r.findings.map((f) => [f.rule, f.baselined])).toEqual([['web/storybook-a11y/color-contrast', true], ['web/storybook-a11y', false]]);
    expect(r.evaluation.exitCode).toBe(1);
    await expect(accept(root, [both[1]!])).rejects.toThrow(/names no element, so it can't be accepted/);
  });

  // A states page has no '#forced-colors' units either (PR #60). A baseline entry accepted from one names its element and
  // no check (identity has none), so it is the same violation in the normal unit: it keeps it accepted there, and
  // --update-baseline prunes it once that unit runs without the violation. No note is needed.
  it("a baseline entry accepted from a states page's '#forced-colors' unit matches the violation in the normal unit", async () => {
    const root = await repo();
    // test input: the axe finding such a unit held
    const forced: Finding = {
      rule: 'web/axe/image-alt', scope: 'web', stage: 'rendered', message: 'test input',
      render: { component: 'Button', state: 'default', config: LIGHT, element: 'img', check: 'forced-colors' },
    };
    await accept(root, [forced]);
    const { check: _, ...normalRender } = forced.render!;
    const still = renderedUnit('web', { outcome: 'fail', findings: [{ ...forced, render: normalRender }] });
    const r = await go(root, {}, { deps: { adapters: [stubAdapter('web', { run: (stage) => (stage === 'source' ? [sourceUnit('web')] : [still]) })] } });
    expect(r.evaluation.exitCode).toBe(0);
    expect(r.findings.map((f) => [f.rule, f.baselined])).toEqual([['web/axe/image-alt', true]]);
    expect(await prunedBy(root, r)).toEqual([]);
    const fixed = await go(root, {}, { deps: { adapters: [passing('web')] } });
    expect((await prunedBy(root, fixed)).map((e) => e.identity)).toMatchObject([{ rule: 'web/axe/image-alt', element: 'img' }]);
  });

  it("a unit dropped by the path rule → every one of its findings' ids is withheld, and their scopes' stages are not complete", async () => {
    const root = await repo();
    const stale = staleSpec('web');
    await accept(root, [stale]);
    const outside: Finding = {
      rule: 'core/spec-token-unknown', scope: 'core', stage: 'spec', message: 'color.action.secondary is not in the registry',
      file: '/abs/specs/components/button.md', symbol: 'tokens.web', snippet: 'color.action.secondary',
    };
    const specs = coreCheck('specs', 'spec', [
      unit('core:spec:Button', 'core', 'spec', { outcome: 'fail', findings: [stale, outside] }), unit('web:spec:Button', 'web', 'spec'),
    ]);
    const r = await go(root, {}, { deps: { adapters: [passing('web')], coreChecks: [specs] } });
    expect(byUnit(r, 'core:spec:Button')).toMatchObject({ outcome: 'error', detail: 'finding path is not repo-relative POSIX: /abs/specs/components/button.md' });
    const ids = fingerprintAll([stale, outside]);
    expect(r.withheld).toEqual([ids.get(stale)!.id, ids.get(outside)!.id].sort());
    expect(r.complete).toEqual(['web:source']);
    expect(await prunedBy(root, r)).toEqual([]);
  });
});

describe('runCheck: platform selection and hosts', () => {
  it("platforms ['ios'] on a web+ios repo → no web call, unit or evaluated unit; ios source and rendered run; core checks get the selection", async () => {
    const root = await repo(WEB_IOS);
    const web = passing('web');
    const ios = passing('ios');
    const seen: CoreCheckContext[] = [];
    const specs = coreCheck('specs', 'spec', [
      unit('core:spec:Button', 'core', 'spec'), unit('web:spec:Button', 'web', 'spec'), unit('ios:spec:Button', 'ios', 'spec'),
    ], seen);
    const r = await go(root, { platforms: ['ios'] }, { host: 'darwin', deps: { adapters: [web, ios], coreChecks: [specs] } });
    expect(web.calls).toEqual([]);
    expect(r.results.filter((x) => x.scope === 'web')).toEqual([]);
    expect(evaluated(r).filter((x) => x.scope === 'web')).toEqual([]);
    expect(runCalls(ios).map((c) => c.stage)).toEqual(['source', 'rendered']);
    expect((seen[0] as SelectedCoreCheckContext).selection).toEqual({ platforms: ['ios'], host: 'darwin' });
    expect(units(r)).toContain('ios:spec:Button');
    expect(r.coverage.platforms.web).toBeUndefined();
    // no web:* pair: --update-baseline --platform ios never prunes a web entry
    expect(r.complete).toEqual(['core:spec', 'ios:spec', 'ios:source']);
    expect(r.evaluation.exitCode).toBe(0);
  });

  it('a unit an adapter reports under an unselected platform never makes that platform active (its observe level never applies)', async () => {
    const root = await repo({ platforms: { web: { ...WEB, level: 'observe' }, ios: IOS }, outputs: ['web', 'ios'] });
    // an adapter bug: the ios adapter reports a web unit
    const stray = unit('web:source:src/a.css', 'web', 'source', { outcome: 'fail', findings: [sourceFinding()] });
    const ios = stubAdapter('ios', { run: (stage) => (stage === 'source' ? [sourceUnit('ios'), stray] : [renderedUnit('ios')]) });
    const r = await go(root, { platforms: ['ios'] }, { deps: { adapters: [passing('web'), ios] } });
    expect(r.evaluation.observed).toEqual([]);
    expect(r.evaluation.newFindings).toHaveLength(1);
    expect(r.evaluation.exitCode).toBe(1);
  });

  it('platforms [] → only the core checks run: no stub call, every result is core, and no <p>:none is evaluated', async () => {
    const root = await repo({ ...WEB_IOS, core: { level: 'strict' } });
    const web = passing('web');
    const ios = passing('ios');
    const r = await go(root, { platforms: [] }, { deps: { adapters: [web, ios], coreChecks: checks() } });
    expect(web.calls).toEqual([]);
    expect(ios.calls).toEqual([]);
    expect(new Set(r.results.map((x) => x.scope))).toEqual(new Set(['core']));
    expect(evaluated(r)).toEqual([]);
    expect(r.evaluation.exitCode).toBe(0);
  });

  it("platforms ['android'] on a web+ios repo → error android:platform; exit 2", async () => {
    const root = await repo(WEB_IOS);
    const web = passing('web');
    const r = await go(root, { platforms: ['android'] }, { deps: { adapters: [web, passing('ios')] } });
    expect(byUnit(r, 'android:platform')).toEqual({
      unit: 'android:platform', scope: 'android', stage: 'source', outcome: 'error', findings: [],
      detail: 'not configured in .izzy-ds/config.json',
    });
    expect(web.calls).toEqual([]);
    expect(r.evaluation.exitCode).toBe(2);
  });

  describe("host 'linux', an ios adapter whose hosts is ['darwin']", () => {
    const linux = async (opts: Partial<RunCheckOptions>, env: NodeJS.ProcessEnv) => {
      const root = await repo(WEB_IOS);
      const web = passing('web');
      // a version mismatch the run must never see: an off-host adapter's tools are never compared
      const ios = passing('ios', { hosts: ['darwin'], toolVersions: { swiftlint: '0.0.1' } });
      const r = await go(root, opts, { host: 'linux', env, deps: { adapters: [web, ios] } });
      return { r, web, ios };
    };

    it('ios toolVersions and run are never called; ios:source and ios:rendered are not-run for the CI environment; no ios:compat unit; web runs', async () => {
      const { r, web, ios } = await linux({}, {});
      expect(ios.calls).toEqual([]);
      expect(byUnit(r, 'ios:source')).toEqual({
        unit: 'ios:source', scope: 'ios', stage: 'source', outcome: 'not-run', findings: [], detail: 'runs on darwin', requires: 'ci-environment',
      });
      expect(byUnit(r, 'ios:rendered')).toEqual({
        unit: 'ios:rendered', scope: 'ios', stage: 'rendered', outcome: 'not-run', findings: [], detail: 'runs on darwin', requires: 'ci-environment',
      });
      expect(units(r).filter((u) => u.startsWith('ios:compat'))).toEqual([]);
      expect(runCalls(web).map((c) => c.stage)).toEqual(['source', 'rendered']);
      // no ios:source: it didn't run here, so --update-baseline keeps every ios source entry
      expect(r.complete).toEqual(['web:source']);
    });

    it("with CI 'true' and ios strict → exit 1, never 2; locally → 0 with both ios units skipped; with platforms ['web'] → 0 and no ios unit", async () => {
      const ci = await linux({}, { CI: 'true' });
      expect(ci.r.evaluation.errors).toEqual([]);
      expect(ci.r.evaluation.blockingNotRun.map((x) => x.unit)).toEqual(['ios:source', 'ios:rendered']);
      expect(ci.r.evaluation.exitCode).toBe(1);

      const local = await linux({}, {});
      expect(local.r.evaluation.skippedLocally.map((x) => x.unit)).toEqual(['ios:source', 'ios:rendered']);
      expect(local.r.evaluation.exitCode).toBe(0);

      const webOnly = await linux({ platforms: ['web'] }, { CI: 'true' });
      expect(webOnly.r.results.filter((x) => x.scope === 'ios')).toEqual([]);
      expect(webOnly.ios.calls).toEqual([]);
      expect(webOnly.r.evaluation.exitCode).toBe(0);
    });
  });
});

describe('buildCoverage', () => {
  const results: CheckUnitResult[] = [
    sourceUnit('web'),
    unit('web:source:src/b.css', 'web', 'source', { outcome: 'fail', findings: [sourceFinding({ file: 'src/b.css' })] }),
    unit('web:source:src/c.css', 'web', 'source', { outcome: 'error', detail: 'stylelint crashed' }),
    unit('web:rendered:Button/default@izzy,light,ltr,default,en', 'web', 'rendered'),
    unit('web:rendered:Button/default@izzy,dark,ltr,default,en#a11y', 'web', 'rendered', { outcome: 'fail', findings: [] }),
    unit('web:rendered:Button/disabled@izzy,light,ltr,default,en', 'web', 'rendered'),
    unit('web:rendered:route-home', 'web', 'rendered'),
    unit('web:rendered:Card/default@izzy,light,ltr,default,en', 'web', 'rendered', { outcome: 'error', detail: 'browser crashed' }),
    unit('web:coverage:Card/disabled', 'web', 'rendered', { outcome: 'not-run', detail: 'no rendered unit for this state' }),
    unit('ios:source', 'ios', 'source', { outcome: 'not-run', detail: 'runs on darwin', requires: 'ci-environment' }),
    unit('core:spec:Button', 'core', 'spec'),
  ];

  it('counts what ran per platform: source units, states, configurations, other rendered units, and the not-run ids', () => {
    expect(buildCoverage(results, ['source', 'rendered'])).toEqual({
      stages: ['source', 'rendered'],
      affected: 'all',
      platforms: {
        web: {
          sourceUnits: 2,
          states: ['Button/default', 'Button/disabled'],
          configs: ['izzy,dark,ltr,default,en', 'izzy,light,ltr,default,en'],
          other: ['web:rendered:route-home'],
          cached: [],
          notRun: ['web:coverage:Card/disabled'],
        },
        ios: { sourceUnits: 0, states: [], configs: [], other: [], cached: [], notRun: ['ios:source'] },
      },
    });
  });

  it('takes affected and cached from the rendered stage', () => {
    const c = buildCoverage(results, ['rendered'], { affected: { web: ['Button'] }, cached: { web: ['Card', 'Button'] } });
    expect(c.affected).toEqual({ web: ['Button'] });
    expect(c.platforms.web!.cached).toEqual(['Button', 'Card']);
  });

  it('a run report carries the coverage of its results', async () => {
    const root = await repo();
    const r = await go(root, {}, { deps: { adapters: [passing('web')] } });
    expect(r.coverage).toEqual(buildCoverage(r.results, r.stages));
    expect(r.coverage.platforms.web).toMatchObject({ sourceUnits: 1, states: ['Button/default'], configs: ['izzy,light,ltr,default,en'] });
  });
});
