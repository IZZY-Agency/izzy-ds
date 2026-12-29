// The orchestrator behind `izzy-ds check` (spec §7.1), also called by Plan 3's hook and doctor. In order: load the
// inputs, pick the stages for the tier, prepare the selected adapters and compare their tools with compat.json, build
// the dependency graph, run the core checks, the source stage and the rendered stage, then fingerprint every finding,
// apply the baseline and evaluate.
//
// Units this module adds (stage in brackets):
// - core:config, core:baseline, core:registry [freshness]: an input that couldn't be read (ConfigError, a packageDir
//   spelled other than on disk included, and BaselineError propagate instead; the CLI exits 2);
// - core:specs [spec]: loadSpecs rejected; core:spec-file:<file> [spec]: one per spec file with a format
//   problem, in a run with a spec or a rendered stage;
// - core:graph [spec]: the dependency graph couldn't be built; core:<check> [its stage]: a core check threw;
// - core:cache [rendered]: the rendered cache is ignored this run: git tracks files under it (not-run) or couldn't
//   say whether it does (error) (cache.ts cacheUse);
// - <p>:platform, <p>:compat, <p>:compat:<tool> [source]; <p>:source, <p>:rendered (a throw) and
//   <p>:<stage>:none (no units); off-host <p>:source and <p>:rendered (not-run, ci-environment);
//   <p>:rendered in a read-only run without builds (not-run, build);
//   <p>:source:not-checked (error): at edit, the files in scope a refused tool held back while the stage ran on the
//   others (Adapter.filesForTools);
//   <p>:source:deleted (pass, with an advice): at edit, the changed paths of the platform that are not there (issue #295);
//   <p>:source:left-out (pass, with an advice): at edit, the changed files the source stage leaves out, with the reason
//   (Adapter.sourceLeavesOut, issue #328) or below a link; an error when the adapter fails to say.
// The rendered stage (rendered.ts) adds <p>:rendered for a digest it can't compute and <p>:coverage:<Name>/<state>.
// Evaluation turns a unit into an error, dropping its findings, when a finding's file isn't a repo path (so no such
// path is ever stored) or when two findings in the run share one baseline id (so one accepted entry can never cover
// another finding: an adapter must set a distinct render.element). A dropped finding still existed: its id goes to
// `withheld`, which --update-baseline counts as seen.
//
// `complete` lists the '<scope>:<stage>' pairs --update-baseline may prune, so a pair this run didn't compute in full
// never enters it: the spec, source and rendered pairs of a platform that isn't ready; the spec pair of a closure
// platform left unresolved; every spec pair when the registry couldn't be read or loadSpecs failed or reported any
// problem (a spec it left out was never checked); and the pair of every finding dropped above (its own scope and
// stage, whichever unit held it). Rendered units are never in it: a rendered entry is judged by the units at its state
// (Task 12), and only on a platform in `renderedComplete`, whose platform-wide rendered units (routes, aggregate
// checks, spec-less gallery entries; not a spec'd component's own units or coverage units) all passed or failed. A unit
// served from the cache is a pass or fail of identical inputs, so it counts exactly as the fresh unit it reuses.
// --update-baseline prunes nothing at all after a run that exits 2 (baseline-ops.ts).
import { adapters as registeredAdapters } from '../adapters/index.js';
import type { Adapter, LeftOutFile } from '../core/adapter.js';
import { compareTools, loadCompat, type Compat } from '../core/compat.js';
import { ConfigError, loadConfig, policiesOf, type Config } from '../core/config.js';
import { isCI } from '../core/env.js';
import { quoted, repoPaths, type RepoPaths } from '../core/glob.js';
import { byCodePoint } from '../core/order.js';
import { homeLayout } from '../core/layout.js';
import { evaluate } from '../core/outcomes.js';
import { loadRegistry, RegistryError, type Registry } from '../core/registry.js';
import { isRepoPath, resolveInside, sha256, writeFileSafe } from '../core/safe-fs.js';
import type { CheckScope, CoreCheck, RunCheckOptions, Spec } from '../core/seams.js';
import { ALL_STAGES, type CheckUnitResult, type Finding, type Platform, type Scope, type ScopePolicy, type Stage, type Tier } from '../core/types.js';
import { loadSpecs, type SpecProblem } from '../spec/load.js';
import { isPlainFileAt } from '../lifecycle/home/artifact.js';
import { cliCommand } from '../lifecycle/package.js';
import {
  BaselineError, fingerprintAll, loadBaseline, splitSuppressions, type Baseline, type FindingIdentity, type FingerprintedFinding,
} from './baseline.js';
import { cacheUse } from './cache.js';
import { coreChecks as registeredCoreChecks } from './core-checks.js';
import { copyIntegrityUnits } from './copy-integrity.js';
import { canonicalJson, createDigester } from './digest.js';
import { checkPackageDir } from './files.js';
import { CLOSURE_PLATFORMS, getGraph, type DependencyGraph, type DigestExtras } from './graph.js';
import { gapUnitId } from './gaps.js';
import { withHint } from './hints.js';
import { installHint } from './install-hint.js';
import { goneOf, linkAbove, linksOf } from './links.js';
import {
  applyExceptions, exceptionsOf, isExceptionRule, judgeValidity, misnamed, notJudgedBecause, unmatchedUnit, type ExceptionReport, type InForce, type Validity,
} from './rendered-exceptions.js';
import { ToolRefusals } from './tool-refusals.js';
import {
  builtPlatforms, offHostUnit, PLATFORM_ORDER, prepareAdapters, selectedPlatforms, type PreparedAdapter, type SelectedCoreCheckContext,
} from './prepare.js';
import { runRenderedStage } from './rendered.js';
import { buildCoverage, type CheckReport, type Coverage } from './report.js';
import { parseRenderedUnitId } from './units.js';

export interface RunCheckDeps {
  adapters: readonly Adapter[];
  coreChecks: readonly CoreCheck[];
  compat: Compat;
}
// host defaults to process.platform, arch to process.arch, env to process.env. Host and arch are also part of every
// rendered cache digest: renders differ by OS and architecture, so a cache restored on another host misses.
export interface RunCheckExtras {
  // izzy-ds itself writes nothing: no cache, no last report. The adapters then start no build of the project and write
  // nothing into it either (AdapterContext.readOnly), and no rendered stage is called (its unit is `not-run`, with
  // `requires: 'build'`), unless `builds` is set: the project's builds may run, and write their output and izzy-ds's run
  // folders under .izzy-ds/cache/.
  readOnly?: boolean;
  builds?: true;
  deps?: Partial<RunCheckDeps>;
  host?: NodeJS.Platform;
  arch?: NodeJS.Architecture;
  env?: NodeJS.ProcessEnv;
  // today's UTC date, YYYY-MM-DD: when a spec's rendered exception is past its review-by date
  today?: () => string;
}

const todayUTC = (): string => new Date().toISOString().slice(0, 10);

export const LAST_REPORT_PATH = '.izzy-ds/cache/last-report.json';

export { ALL_STAGES }; // defined in core/types.ts (the Android CI workflow reads it from there)
const CORE_STAGES = ['freshness', 'spec'] as const;
const ADAPTER_STAGES = ['source', 'rendered'] as const;
// The stages `complete` reports on; rendered entries are judged unit by unit (Task 12).
const COMPLETE_STAGES = ['freshness', 'spec', 'source'] as const;
const SCOPE_ORDER: readonly Scope[] = ['core', ...PLATFORM_ORDER];

type AdapterStage = (typeof ADAPTER_STAGES)[number];

/** An edit scope as a platform's tools divide it (Adapter.filesForTools). */
interface ToolSplit {
  held: string[]; // the files of the scope the source stage would give to a tool
  others: boolean; // the scope has something else for the stage
  rest: CheckScope; // the scope without `held`
}

/** edit → source only; pr and nightly → all four. `requested` narrows that list and never reorders it. */
export function stagesFor(tier: Tier, requested?: readonly Stage[]): Stage[] {
  const base: readonly Stage[] = tier === 'edit' ? ['source'] : ALL_STAGES;
  return base.filter((s) => requested === undefined || requested.includes(s));
}

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));
const errorUnit = (unit: string, scope: Scope, stage: Stage, detail: string): CheckUnitResult => ({
  unit, scope, stage, outcome: 'error', findings: [], detail,
});
const ran = (r: CheckUnitResult): boolean => r.outcome === 'pass' || r.outcome === 'fail';

export async function runCheck(opts: RunCheckOptions, extras: RunCheckExtras = {}): Promise<CheckReport> {
  return (await checkRun(opts, extras)).report;
}

/**
 * A run's report and, beside it (never serialized into it), the package folder the run validated (checkPackageDir), or
 * null when no config loaded. The human report reads the run's stored izzy-ds commands with that folder (PR #37 review
 * G04): the config may change while a later stage runs, and a folder read again afterwards wouldn't name the launcher a
 * stored command was written with.
 */
export interface CheckRun {
  report: CheckReport;
  packageDir: string | null;
}

export async function checkRun(opts: RunCheckOptions, extras: RunCheckExtras = {}): Promise<CheckRun> {
  const { root, tier, scope } = opts;
  const stages = stagesFor(tier, opts.stages);
  const has = (s: Stage) => stages.includes(s);
  const host = extras.host ?? process.platform;
  const results: CheckUnitResult[] = [];

  // 1. Inputs. A packageDir whose real path isn't its spelling is a config error too (checkPackageDir).
  let config: Config | null = null;
  try {
    const loaded = await loadConfig(root);
    await checkPackageDir(root, loaded.packageDir);
    config = loaded;
  } catch (err) {
    if (err instanceof ConfigError) throw err;
    results.push(errorUnit('core:config', 'core', 'freshness', messageOf(err)));
  }
  let baseline: Baseline = { version: 1, entries: [] };
  try {
    baseline = await loadBaseline(root);
  } catch (err) {
    if (err instanceof BaselineError) throw err;
    results.push(errorUnit('core:baseline', 'core', 'freshness', messageOf(err)));
  }
  const readOnly = extras.readOnly ?? false;
  const noBuilds = readOnly && extras.builds !== true;
  const today = (extras.today ?? todayUTC)();
  const done = (state: {
    config: Config | null; selection: Platform[]; unrun: string[]; rendered?: RenderedCoverage; specced?: Partial<Record<Platform, string[]>>;
    exceptions?: InForce[]; validity?: Validity;
  }): Promise<CheckRun> =>
    finish({ opts, stages, results, baseline, env: extras.env ?? process.env, readOnly, ...state }).then((report) => ({ report, packageDir: state.config?.packageDir ?? null }));
  if (config === null) return done({ config, selection: [], unrun: [] });

  // this run's own object: what a core check and an adapter verify once per run is keyed on it (CoreCheckContext.run)
  const run = {};
  const layout = homeLayout(config);
  const { registry, error: registryError } = await readRegistry(root, layout.registryRoot);
  if (registryError) results.push(registryError);
  // false once core:registry or core:specs is reported, or loadSpecs has any problem (a spec it excluded, couldn't
  // read or found invalid): no spec check saw every input it checks, so a missing finding proves nothing fixed
  let specInputsRead = registryError === undefined;
  let specs: Spec[] = [];
  try {
    const loaded = await loadSpecs(root, layout.specs);
    specs = loaded.specs;
    if (loaded.problems.length > 0) specInputsRead = false;
    // a run that renders says it too: a spec left out here takes its component, and its rendered exceptions, out of the
    // rendered stage (review 2 of #160, finding 3)
    if (has('spec') || has('rendered')) results.push(...specFileUnits(loaded.problems));
  } catch (err) {
    specInputsRead = false;
    results.push(errorUnit('core:specs', 'core', 'spec', messageOf(err)));
  }

  // 3. Platforms, adapters and compat.
  const deps = extras.deps ?? {};
  const selection = selectedPlatforms(config, opts.platforms);
  for (const p of PLATFORM_ORDER) {
    if (opts.platforms?.includes(p) && config.platforms[p] === undefined) {
      results.push(errorUnit(`${p}:platform`, p, 'source', 'not configured in .izzy-ds/config.json'));
    }
  }
  // A freshness-only run (doctor) prepares nothing, so it reports nothing per platform.
  let ready: PreparedAdapter[] = [];
  let cli = '';
  if (has('spec') || has('source') || has('rendered')) {
    cli = await cliCommand(root, config.packageDir);
    const prepared = prepareAdapters({
      root, cli, config, registry, specs, tier, scope, rejected: opts.rejected, adapters: deps.adapters ?? registeredAdapters, platforms: opts.platforms, host, run,
      readOnly: noBuilds,
    });
    ready = prepared.ready;
    results.push(...prepared.errors);
  }
  // the files a platform's source stage reads: its `source`, and its `translations` when the adapter says so (R14)
  const sourceGlobs = (pa: PreparedAdapter) => {
    const pc = config.platforms[pa.platform];
    return [...(pc?.source ?? []), ...(pa.adapter.sourceReadsTranslations === true ? (pc?.translations ?? []) : [])];
  };
  // Those of `files` the source stage may have something to say of: a glob matches them, or the adapter names them (issue
  // #285). Off its host an adapter is asked nothing
  const forSource = (pa: PreparedAdapter, files: readonly string[]): string[] => {
    const also = new Set(pa.onHost ? pa.adapter.sourceAlsoReads?.(pa.ctx, files) : []);
    return files.filter((f) => also.has(f) || repoPaths(root, run).matches(f, sourceGlobs(pa)));
  };
  const editsSource = (pa: PreparedAdapter, files: readonly string[]) => forSource(pa, files).length > 0;
  // Whether a changed link is a link the source stage names, only that stage's own walk can tell: the adapter is asked, and
  // a link it says nothing of starts nothing. An adapter that can't be asked goes by its globs, as for any file (issue #252)
  const changed = scope.all ? [] : scope.files;
  const asksLinks = (pa: PreparedAdapter) => pa.onHost && pa.adapter.sourceLinkUnits !== undefined;
  const links = new Set(tier === 'edit' && has('source') && ready.some(asksLinks) ? linksOf(root, changed) : []);
  const editedFiles = (pa: PreparedAdapter) => (asksLinks(pa) ? changed.filter((f) => !links.has(f)) : changed);
  const namesLink = async (pa: PreparedAdapter): Promise<boolean> => {
    if (links.size === 0 || !asksLinks(pa)) return false;
    try {
      return (await pa.adapter.sourceLinkUnits!({ ...pa.ctx, scope: { all: false, files: [...links], components: [] } })).length > 0;
    } catch {
      return true; // the stage meets the same failure, and says it
    }
  };
  // asked at most once per platform: the gate and the split by tools (below) both need the answer
  const linkAnswers = new Map<PreparedAdapter, Promise<boolean>>();
  const editsLink = (pa: PreparedAdapter): Promise<boolean> => {
    const answer = linkAnswers.get(pa) ?? namesLink(pa);
    linkAnswers.set(pa, answer);
    return answer;
  };
  // The changed paths that are not there: nothing in them can be checked, which is said and fails no run (issue #295). They stay
  // in the stage's scope, as it may still have something to say: of a link above one, of a file that has lost its import
  const gone = new Set(tier === 'edit' && has('source') ? goneOf(root, changed) : []);
  // whether the source stage has a changed path that is there, or a name no path can hold
  const editsMore = (pa: PreparedAdapter) => editsSource(pa, [...editedFiles(pa).filter((f) => !gone.has(f)), ...(opts.rejected ?? [])]);
  const runsStage = async (pa: PreparedAdapter, stage: AdapterStage): Promise<boolean> => {
    if (!has(stage)) return false;
    if (stage === 'source' && tier === 'edit' && !scope.all) return editsSource(pa, [...editedFiles(pa), ...(opts.rejected ?? [])]) || editsLink(pa);
    return true;
  };
  // At edit over a scope: the files the source stage would give to a tool, as the adapter's own selection finds them, and
  // the rest, which stays with the stage unchanged (issue #145). Undefined everywhere else, where the stage checks the
  // whole project and needs every tool. A selection that fails says nothing, so the tools are then compared as for any scope.
  const splitByTools = async (pa: PreparedAdapter): Promise<ToolSplit | undefined> => {
    if (tier !== 'edit' || scope.all || pa.adapter.filesForTools === undefined) return undefined;
    const named = await pa.adapter.filesForTools({ ...pa.ctx, scope }).then((files) => new Set(files), () => undefined);
    if (named === undefined) return undefined;
    const rest = scope.files.filter((f) => !named.has(f));
    // a changed link is never a file for a tool, and is something else for the stage only where the stage names it
    const others = editsSource(pa, [...editedFiles(pa).filter((f) => !named.has(f)), ...(opts.rejected ?? [])]) || (await editsLink(pa));
    return { held: scope.files.filter((f) => named.has(f)), others, rest: { ...scope, files: rest } };
  };
  // The changed files the source stage leaves out, with its reasons (issue #328). They stay in the stage's scope as well, as
  // a compile may read one through an import. What the paths are is looked at here, right before the adapter is asked. It gets
  // regular files of the project only: one below a link is left out for the link, as no walk follows one (a compile may, for an import), and nothing is said of
  // a changed link or a folder, which `:source:none` then names unless the stage has an answer
  const leftOutOf = async (pa: PreparedAdapter): Promise<{ files: LeftOut[]; error?: CheckUnitResult }> => {
    const matched = changed.filter((f) => repoPaths(root, run).matches(f, sourceGlobs(pa)));
    for (const f of goneOf(root, matched)) gone.add(f);
    const there = matched.filter((f) => !gone.has(f) && linksOf(root, [f]).length === 0);
    const also = new Set(pa.adapter.sourceAlsoReads?.(pa.ctx, there) ?? []);
    const [below, asked]: [LeftOut[], string[]] = [[], []];
    for (const file of there.filter((f) => !also.has(f))) {
      const link = linkAbove(root, file);
      if (link !== undefined) below.push({ file, link, why: `it lies below ${quoted(link)}, a symbolic link, which the walk of the source stage does not follow` });
      else if (await isPlainFileAt(root, file).catch(() => false)) asked.push(file); // one that can't be looked at is a gap of the walk's
    }
    if (asked.length === 0 || pa.adapter.sourceLeavesOut === undefined) return { files: below };
    try {
      return { files: [...below, ...(await pa.adapter.sourceLeavesOut({ ...pa.ctx, scope: { all: false, files: asked, components: [] } }))] };
    } catch (err) {
      // the unit's one answer: none of them is answered for
      return { files: [], error: errorUnit(`${pa.platform}:source:left-out`, pa.platform, 'source', messageOf(err)) };
    }
  };
  const leftOut = new Map<PreparedAdapter, LeftOut[]>();
  const toRun: { pa: PreparedAdapter; stages: AdapterStage[] }[] = [];
  for (const pa of ready) {
    const st: AdapterStage[] = [];
    for (const s of ADAPTER_STAGES) if (await runsStage(pa, s)) st.push(s);
    // before `deleted`: it finds the files that have gone since
    const left = pa.onHost && tier === 'edit' && !scope.all && st.includes('source') ? await leftOutOf(pa) : { files: [] };
    // said on any host: a path that is not there needs none to be named
    const deleted = st.includes('source') ? forSource(pa, [...gone]) : [];
    if (deleted.length > 0) results.push(deletedUnit(pa.platform, deleted));
    // Off-host: none of its methods is called and its tools are never compared. Where every file of the edit is gone, no
    // work is left that needs the host
    if (!pa.onHost) {
      for (const s of st) if (deleted.length === 0 || editsMore(pa)) results.push(offHostUnit(pa, `${pa.platform}:${s}`, s));
      continue;
    }
    leftOut.set(pa, left.files);
    if (left.error) results.push(left.error);
    // The rendered stage is a build: a run that may start none leaves it out here, whoever the caller is (issue #172).
    if (noBuilds && st.includes('rendered')) results.push(notBuiltUnit(pa.platform, cli));
    const allowed = noBuilds ? st.filter((s) => s !== 'rendered') : st;
    if (allowed.length > 0) toRun.push({ pa, stages: allowed });
  }
  let pinned: Promise<Compat> | undefined;
  const compat = () => (pinned ??= deps.compat ? Promise.resolve(deps.compat) : loadCompat());
  const splits = await Promise.all(toRun.map(({ pa }) => splitByTools(pa)));
  const compared = await Promise.all(
    toRun.map(({ pa, stages: st }, i) => (splits[i]?.held.length === 0 ? { tools: {}, errors: [] } : compareCompat(pa, root, compat, st, tier))),
  );
  // Of the files a refused tool holds back, those it is asked for only as a compile may read them. An adapter that fails to
  // say leaves the refusal to stand alone
  const forCompile = await Promise.all(toRun.map(async ({ pa }, i): Promise<string[]> => {
    const held = splits[i]?.held ?? [];
    if (compared[i]!.errors.length === 0 || held.length === 0) return [];
    try {
      return (await pa.adapter.filesForCompile?.({ ...pa.ctx, scope })) ?? [];
    } catch {
      return [];
    }
  }));
  // `tools` is also the rendered stage's tool versions (Task 11): toolVersions runs at most once per platform.
  // `rest`: what the source stage still checks when a refused tool holds the other files back. `noTools`: no comparison
  // stands behind the stage, so it may start no tool (AdapterContext.noTools).
  const passed: { pa: PreparedAdapter; stages: AdapterStage[]; tools: Record<string, string | null>; rest?: CheckScope; noTools?: true }[] = [];
  toRun.forEach((entry, i) => {
    const { tools, errors } = compared[i]!;
    results.push(...errors);
    const split = splits[i];
    // one a refused tool holds back is not checked, whatever its reason: it is said so here, and not as left out
    const refused = new Set(errors.length > 0 ? split?.held : []);
    const [left, kept] = [leftOut.get(entry.pa)!, leftOut.get(entry.pa)!.filter(({ file }) => !refused.has(file))];
    leftOut.set(entry.pa, kept);
    if (split?.held.length === 0) passed.push({ ...entry, tools: {}, noTools: true });
    else if (tools && errors.length === 0) passed.push({ ...entry, tools });
    else if (split !== undefined) {
      const held = split.held.filter((f) => !gone.has(f)); // said above
      const compiled = forCompile[i]!;
      // with no other work the refusal is the whole answer, but where nothing in a path shows why a tool is asked for
      if (compiled.length > 0 || (split.others && held.length > 0) || kept.length < left.length) results.push(notCheckedUnit(entry.pa.platform, held, compiled, errors));
      if (split.others) passed.push({ ...entry, tools: {}, rest: split.rest, noTools: true });
    }
    // with no stage to run, nothing else can name them
    if (passed.at(-1)?.pa !== entry.pa) results.push(...leftOutUnits(entry.pa.platform, kept, [], scope, repoPaths(root, run)));
  });

  // what a run answers for: a unit of a platform outside opts.platforms is dropped
  const isSelected = (r: CheckUnitResult) => opts.platforms === undefined || r.scope === 'core' || opts.platforms.includes(r.scope);
  // 4. Graph. Every built platform counts as unresolved when it can't be built: no closure is known.
  let unresolved: Platform[] = [];
  let graph: DependencyGraph | null = null;
  if (has('spec') || has('rendered')) {
    try {
      graph = await getGraph({ root, config, specs, prepared: ready });
      results.push(...[...graph.errors, ...graph.gaps.map((g) => g.unit)].filter(isSelected));
      unresolved = graph.unresolved;
    } catch (err) {
      results.push(errorUnit('core:graph', 'core', 'spec', messageOf(err)));
      unresolved = builtPlatforms(config);
    }
  }

  // 5. Core checks: freshness, then spec.
  const ctx: SelectedCoreCheckContext = { root, config, registry, specs, tier, scope, selection: { platforms: selection, host }, run, ...(noBuilds ? { readOnly: true } : {}) };
  // the coverage walk meets what the graph has just named: once in the stage is enough (issue #121)
  const said = new Set(graph?.gaps.map(({ platform, gap }) => gapUnitId(`${platform}:spec:coverage`, gap)));
  for (const stage of CORE_STAGES) {
    if (!has(stage)) continue;
    for (const check of deps.coreChecks ?? registeredCoreChecks) {
      if (check.stage !== stage) continue;
      try {
        const units = [...(await check.run(ctx))];
        results.push(...units.filter((u) => isSelected(u) && !said.has(u.unit)));
      } catch (err) {
        results.push(errorUnit(`core:${check.name}`, 'core', stage, messageOf(err)));
      }
    }
  }
  // 5a. Every rendered exception's standing (rendered-exceptions.ts), judged once in any run with a spec or rendered
  // stage: expired, refused, unverified evidence. Its `<p>:spec:rendered-exceptions` units report each one once, and
  // only an exception in force is applied in finish(). An edit run (source only, the hook) neither judges nor lists them.
  const rules: ExceptionRules = new Map(ready.map((pa) => [pa.platform, pa.adapter.renderedExceptionRules]));
  const exceptions = has('spec') || has('rendered') ? exceptionsOf(specs, selection) : [];
  const validity = await judgeValidity({ root, exceptions, today, rules });
  results.push(...validity.units);
  // 5b. Copy integrity where the freshness stage didn't report it: before the adapters, whatever their targets (copy-integrity.ts).
  if (!has('freshness')) results.push(...(await copyIntegrityUnits(root, config, selection, run)));

  // 6. Source (the edit scope, or everything), on-host platforms that passed compat.
  for (const { pa, stages: st, rest, noTools } of passed) {
    if (!st.includes('source')) continue;
    // The changed paths no answer without a unit covers. There are none where the stage is selected only by a changed name no
    // path can hold, or by a changed link: the adapter says whether it would check that file, or what that link leads to, and
    // nothing is an answer (issues #121 and #252). So it is of a file that is gone, and of one left out for a reason. Beside a
    // refusal, which is an answer already, a stage with nothing to say of the rest adds nothing
    const left = leftOut.get(pa)!;
    const answered = new Set([...gone, ...left.map((x) => x.file)]);
    const unanswered = tier !== 'edit' || scope.all ? undefined : rest !== undefined ? [] : forSource(pa, editedFiles(pa).filter((f) => !answered.has(f)));
    const units = await runStage(pa, 'source', rest ?? (tier === 'edit' ? scope : { all: true }), { unanswered, noTools });
    results.push(...leftOutUnits(pa.platform, left, units, scope, repoPaths(root, run)), ...units);
  }
  // 7. Rendered, on the same platforms: the components the graph selects, with cached results reused (rendered.ts).
  // Without a graph nothing is selected or cached: everything renders. Only a resolved platform uses the cache, and
  // only as far as cacheUse trusts it (a committed cache is ignored; CI reads one only when told to).
  let rendered: RenderedCoverage | undefined;
  // the components with a spec on each platform, when the rendered stage ran with a graph (renderedComplete needs them)
  const specced: Partial<Record<Platform, string[]>> = {};
  const renders = passed.filter((x) => x.stages.includes('rendered'));
  if (renders.length > 0 && graph !== null) {
    const g = graph;
    const cacheable = renders.some(({ pa }) => !g.unresolved.includes(pa.platform));
    const trust = await cacheUse(root, extras.env ?? process.env, { read: cacheable && tier !== 'nightly', write: cacheable && !readOnly });
    if (trust.unit) results.push(trust.unit);
    const compatDigest = sha256(canonicalJson(await compat()));
    const digestExtras: Partial<Record<Platform, DigestExtras>> = {};
    const renderHost = { platform: host, arch: extras.arch ?? process.arch };
    for (const { pa, tools } of renders) digestExtras[pa.platform] = { tier, tools, compat: compatDigest, host: renderHost };
    for (const p of g.platforms) specced[p] = Object.values(g.components).filter((c) => c.platforms.includes(p)).map((c) => c.name);
    const out = await runRenderedStage({
      root, tier, scope, graph, specs, prepared: renders.map((x) => x.pa), digester: createDigester(root), extras: digestExtras, readOnly,
      cache: trust.use,
    });
    results.push(...out.results);
    rendered = { affected: out.affected, cached: out.cached };
  } else {
    for (const { pa } of renders) results.push(...(await runStage(pa, 'rendered', { all: true })));
  }

  // Pairs this run didn't compute in full: never complete, so --update-baseline never prunes their entries.
  const unrun: string[] = [];
  for (const p of PLATFORM_ORDER) {
    // Not ready (no adapter, no registry, invalid options), so it's skipped by every adapter stage and by Task 7's
    // allowlist; a stray unit can't make it complete either.
    if (!ready.some((pa) => pa.platform === p)) unrun.push(`${p}:spec`, `${p}:source`, `${p}:rendered`);
    // its spec-stage findings were computed without the import closure
    else if (unresolved.includes(p) && CLOSURE_PLATFORMS.includes(p)) unrun.push(`${p}:spec`);
  }
  if (!specInputsRead) for (const s of SCOPE_ORDER) unrun.push(`${s}:spec`);
  return done({ config, selection, unrun, exceptions, validity, ...(rendered ? { rendered, specced } : {}) });
}

// The registry root is resolved inside the repo first, so a consumer's `.izzy-ds/home` symlinked elsewhere is refused
// rather than read. A missing file (loadRegistry's raw ENOENT) is no registry; anything else is core:registry.
async function readRegistry(root: string, registryRoot: string): Promise<{ registry: Registry | null; error?: CheckUnitResult }> {
  try {
    return { registry: await loadRegistry(await resolveInside(root, registryRoot)) };
  } catch (err) {
    if (!(err instanceof RegistryError) && (err as NodeJS.ErrnoException | null)?.code === 'ENOENT') return { registry: null };
    return { registry: null, error: errorUnit('core:registry', 'core', 'freshness', messageOf(err)) };
  }
}

// The message is the snippet too (part of the baseline identity), so it names no command (pinned2, PR #37 review G06).
function specFileUnits(problems: SpecProblem[]): CheckUnitResult[] {
  const byUnit = new Map<string, CheckUnitResult>();
  for (const p of problems) {
    const finding: Finding = {
      rule: 'core/spec-format', scope: 'core', stage: 'spec', message: p.message, file: p.file,
      ...(p.line !== undefined ? { line: p.line } : {}), symbol: p.field, snippet: p.message,
    };
    const unit = `core:spec-file:${p.file}`;
    const at = byUnit.get(unit);
    if (at) at.findings.push(finding);
    else byUnit.set(unit, { unit, scope: 'core', stage: 'spec', outcome: 'fail', findings: [finding] });
  }
  return [...byUnit.values()];
}

// Every installed tool must be pinned in compat.json at exactly its version; each mismatch is its own error unit.
export async function compareCompat(
  pa: PreparedAdapter,
  root: string,
  compat: () => Promise<Compat>,
  stages: readonly AdapterStage[],
  tier?: Tier,
): Promise<{ tools?: Record<string, string | null>; errors: CheckUnitResult[] }> {
  const p = pa.platform;
  try {
    const errors: CheckUnitResult[] = [];
    let installed: Record<string, string | null>;
    try {
      installed = await pa.adapter.toolVersions(root, stages, tier);
    } catch (err) {
      // a refusal that belongs to one tool is that tool's compat error; the rest are still compared
      if (!(err instanceof ToolRefusals)) throw err;
      installed = { ...err.versions };
      for (const [tool, message] of err.refusals) errors.push(errorUnit(`${p}:compat:${tool}`, p, 'source', message));
    }
    const pins = await compat();
    const pinnedTools: string[] = [];
    for (const tool of Object.keys(installed)) {
      if (Object.hasOwn(pins.tools, tool)) pinnedTools.push(tool);
      else errors.push(errorUnit(`${p}:compat:${tool}`, p, 'source', `${tool} is not pinned in compat.json`));
    }
    for (const issue of compareTools(installed, pins, pinnedTools)) {
      const detail =
        issue.installed === null || issue.installed === ''
          ? `${issue.tool} is not installed; compat.json requires ${issue.expected}`
          : `${issue.tool} ${issue.installed} installed, compat.json requires ${issue.expected}`;
      const hint = await installHint(p, root, pa.ctx.config.packageDir, issue.tool, issue.expected);
      errors.push(errorUnit(`${p}:compat:${issue.tool}`, p, 'source', withHint(detail, hint)));
    }
    return { tools: installed, errors: errors.sort((a, b) => compare(a.unit, b.unit)) };
  } catch (err) {
    return { errors: [errorUnit(`${p}:compat`, p, 'source', messageOf(err))] };
  }
}

// An error, as every other thing a check could not look at: the human report prints it under every policy, and no gap
// excuses it. `errors`: what compareCompat answered; a refusal of one tool names it in its unit id. `compiled`: the paths
// that need a tool only as a compile may read them, deleted ones too (Adapter.filesForCompile)
function notCheckedUnit(p: Platform, files: readonly string[], compiled: readonly string[], errors: readonly CheckUnitResult[]): CheckUnitResult {
  const prefix = `${p}:compat:`;
  const tools = errors.filter((e) => e.unit.startsWith(prefix)).map((e) => e.unit.slice(prefix.length));
  // the checks that failed, not tools the files need: a file may use none of what one of them compares
  const why = tools.length === 0 ? 'the compatibility check of the platform failed' : `compatibility checks of the platform failed (${tools.join(', ')})`;
  const named = (list: readonly string[]) => [...list].sort(compare).map(quoted).join(', ');
  const detail = [
    files.length > 0 ? `these files in scope were not checked, as ${why}: ${named(files)}` : why,
    ...(compiled.length > 0 ? [`a stylesheet that is compiled may read these paths, so they need the tools: ${named(compiled)}`] : []),
  ].join('; ');
  return {
    unit: `${p}:source:not-checked`, scope: p, stage: 'source', outcome: 'error', findings: [],
    detail: withHint(detail, `fix the ${p}:compat errors and run the check again`),
  };
}

const MAX_NAMED = 20; // how many of the paths that are gone, left out or without a result are named, the rest counted
const andMore = (n: number) => (n > MAX_NAMED ? `, and ${n - MAX_NAMED} more` : '');
const someOf = (files: readonly string[]) => [...files].sort(byCodePoint).slice(0, MAX_NAMED).map(quoted).join(', ') + andMore(files.length);

// It passes, as nothing is wrong with a deleted file, and its advice is printed under every policy. Without git, which a hook may
// not have, a path that is gone can't be told from one that never was, so the words hold for both.
function deletedUnit(p: Platform, files: readonly string[]): CheckUnitResult {
  return {
    unit: `${p}:source:deleted`, scope: p, stage: 'source', outcome: 'pass', findings: [],
    advice: `these changed paths are not there now (deleted or moved, or never there), so nothing in them was checked: ${someOf(files)}`,
  };
}

// `link`: the one it lies below, where that is why
type LeftOut = LeftOutFile & { link?: string };

// It passes too: the project's own globs reach a file the stage has no check for. The first of them by path are named, and a
// reason is said once, after its files. A file that a unit of this platform's source stage names is not left out, whatever
// the adapter answered: by its unit id (`<p>:source:…:<path>`, the longest path of the edit where one ends in another) or in a
// finding. The unit of a link speaks for the files below it. The stage names each as the disk lists it, the edit as it was
// typed, so either form counts.
function leftOutUnits(p: Platform, all: readonly LeftOut[], units: readonly CheckUnitResult[], scope: CheckScope, paths: RepoPaths): CheckUnitResult[] {
  if (all.length === 0) return [];
  const find = paths.finder([...(scope.all ? [] : scope.files), ...all.flatMap((x) => x.link ?? [])]);
  // the ends of a unit's id, the longest first
  const ends = (id: string) => id.split(':').slice(1).map((_, i, parts) => parts.slice(i).join(':'));
  const own = units.filter((u) => u.scope === p && u.stage === 'source');
  const named = new Set(own.flatMap((u) => [...(ends(u.unit).map(find).find((of) => of.length > 0) ?? []), ...u.findings.flatMap((f) => find(f.file ?? ''))]));
  const files = all.filter((x) => !named.has(x.file) && !(x.link !== undefined && named.has(x.link)));
  if (files.length === 0) return [];
  const byWhy = Map.groupBy([...files].sort((a, b) => byCodePoint(a.file, b.file)).slice(0, MAX_NAMED), (x) => x.why);
  const names = [...byWhy].map(([why, of]) => `${of.map((x) => quoted(x.file)).join(', ')} (${why})`).join('; ');
  return [{
    unit: `${p}:source:left-out`, scope: p, stage: 'source', outcome: 'pass', findings: [],
    advice: `the source stage leaves these changed paths out, so it checked none of them by itself: ${names}${andMore(files.length)}`,
  }];
}

const notBuiltUnit = (p: Platform, cli: string): CheckUnitResult => ({
  unit: `${p}:rendered`, scope: p, stage: 'rendered', outcome: 'not-run', findings: [], requires: 'build',
  detail: `the rendered checks build the project, which writes into it, and this run writes nothing there; run ${cli} check`,
});

// `unanswered`: the changed paths the stage owes an answer for, so with none of them no unit is an answer too; absent when it
// checks the whole project
async function runStage(pa: PreparedAdapter, stage: AdapterStage, scope: CheckScope, { unanswered, noTools }: { unanswered?: readonly string[]; noTools?: true } = {}): Promise<CheckUnitResult[]> {
  const p = pa.platform;
  try {
    const units = [...(await pa.adapter.run({ ...pa.ctx, scope, ...(noTools ? { noTools } : {}) }, stage))];
    if (units.length > 0 || unanswered?.length === 0) return units;
    const of = unanswered === undefined ? '' : ` for these changed paths: ${someOf(unanswered)}`;
    return [{ unit: `${p}:${stage}:none`, scope: p, stage, outcome: 'not-run', findings: [], detail: `adapter returned no results${of}` }];
  } catch (err) {
    return [errorUnit(`${p}:${stage}`, p, stage, messageOf(err))];
  }
}

function sharedIdDetail(f: Finding, identity: FindingIdentity, id: string, n: number): string {
  const where = identity.kind === 'rendered' ? ` at ${identity.component}/${identity.state}` : identity.file !== '' ? ` in ${identity.file}` : '';
  return `${n} findings have the same id ${id} (${f.rule}${where}); the adapter must tell them apart, a rendered finding by a distinct render.element`;
}

// each ready platform's Adapter.renderedExceptionRules (undefined: it allows none); a platform not ready isn't a key
type ExceptionRules = ReadonlyMap<Platform, Adapter['renderedExceptionRules']>;

type RenderedCoverage = Pick<Coverage, 'affected'> & { cached: Partial<Record<Platform, string[]>> };

interface FinishInput {
  opts: RunCheckOptions;
  stages: Stage[];
  results: CheckUnitResult[];
  baseline: Baseline;
  config: Config | null;
  selection: Platform[];
  unrun: string[]; // '<scope>:<stage>' pairs runCheck knows it didn't compute in full: never complete
  rendered?: RenderedCoverage; // from the rendered stage; absent when it didn't run with a graph
  specced?: Partial<Record<Platform, string[]>>; // with `rendered`: the components with a spec on each platform
  env: NodeJS.ProcessEnv;
  readOnly: boolean;
  exceptions?: InForce[]; // the run's rendered exceptions, with their standings (judgeValidity)
  validity?: Validity;
}

/**
 * Whether platform `p`'s platform-wide rendered work all ran: every rendered unit there that isn't a spec'd component's
 * own or a coverage unit (routes, aggregate checks, spec-less gallery entries) passed or failed, and there is at least
 * one rendered unit. A component unit beside a platform-wide gap proves nothing.
 */
function platformWideRan(results: readonly CheckUnitResult[], p: Platform, specced: ReadonlySet<string>): boolean {
  const at = results.filter((r) => r.scope === p && r.stage === 'rendered');
  const platformWide = at.filter((r) => {
    if (r.unit.startsWith(`${p}:coverage:`)) return false;
    const u = parseRenderedUnitId(r.unit);
    return u === null || u.platform !== p || !specced.has(u.component);
  });
  return at.length > 0 && platformWide.every(ran);
}

// 8–10: fingerprint, apply the baseline, evaluate, record what ran completely, and write the last report.
async function finish(input: FinishInput): Promise<CheckReport> {
  const { opts, stages, config, selection } = input;
  const { tier, scope } = opts;
  const has = (s: Stage) => stages.includes(s);

  // Rendered exceptions (rendered-exceptions.ts), before any id is taken: a covered finding gets the first exception in
  // force that covers it as its suppression (a rendered id never includes one). Which exceptions matched, and which a
  // nightly run shows stale, is judged below from the units that survive validation (review finding 4 of #160).
  const exceptions = input.exceptions ?? [];
  const standings = input.validity?.standings ?? new Map();
  const inForce = exceptions.filter((x) => standings.get(x)?.standing === 'in-force');
  const applied = applyExceptions(input.results, inForce);

  // Every original finding is fingerprinted first: before suppressions move out, so a suppression gaining a reason
  // never shifts another finding's occurrence index; and before the rules below drop any, so a dropped finding has the
  // id its baseline entry carries, and a kept one keeps the id it has once the dropping adapter is fixed.
  const ids = new Map(fingerprintAll(applied.results.flatMap((r) => r.findings)));
  const idOf = (f: Finding) => ids.get(f)!.id;

  // A unit whose findings are dropped becomes an error. Each dropped finding existed: its id is withheld (pruning
  // counts it as seen), and its own scope and stage, whichever unit held it, never count as complete.
  const withheld = new Set<string>();
  const unrun = new Set(input.unrun);
  const dropped = (r: CheckUnitResult, detail: string): CheckUnitResult => {
    for (const f of r.findings) {
      withheld.add(idOf(f));
      unrun.add(`${f.scope}:${f.stage}`);
    }
    return errorUnit(r.unit, r.scope, r.stage, detail);
  };

  // A finding path that isn't repo-relative POSIX is never stored: its unit becomes an error.
  const checked = applied.results.map((r) => {
    const bad = r.findings.find((f) => f.file !== undefined && !isRepoPath(f.file));
    return bad ? dropped(r, `finding path is not repo-relative POSIX: ${bad.file}`) : r;
  });

  const uses = new Map<string, number>();
  for (const r of checked) for (const f of r.findings) uses.set(idOf(f), (uses.get(idOf(f)) ?? 0) + 1);
  const distinct = checked.map((r) => {
    const shared = r.findings.find((f) => uses.get(idOf(f))! > 1);
    if (!shared) return r;
    return dropped(r, sharedIdDetail(shared, ids.get(shared)!.identity, idOf(shared), uses.get(idOf(shared))!));
  });

  // What each exception matched: the suppressed findings that survived validation (a dropped unit's findings match
  // nothing), each counted for every exception in force that covers it, not only the one it prints. Coverage is
  // judged over the same validated units, where a dropped unit is an error that proves nothing.
  const taken = new Map<InForce, Finding[]>(inForce.map((x) => [x, []]));
  for (const r of distinct) for (const f of r.findings) for (const x of applied.coveredBy.get(f) ?? []) taken.get(x)!.push(f);
  const fully = new Set<Platform>();
  if (input.specced) {
    for (const p of PLATFORM_ORDER) {
      if (!input.unrun.includes(`${p}:rendered`) && platformWideRan(distinct, p, new Set(input.specced[p] ?? []))) fully.add(p);
    }
  }
  const judge = { tier, renderedRan: has('rendered'), results: distinct, fully };
  const notJudged = new Map<InForce, string>();
  const stale: CheckUnitResult[] = [];
  const wrongNames = new Map(inForce.map((x) => [x, misnamed(x, distinct)]));
  for (const x of inForce) {
    if (taken.get(x)!.length > 0) continue;
    const why = notJudgedBecause(x, judge);
    if (why === null) stale.push(unmatchedUnit(x, wrongNames.get(x)));
    else notJudged.set(x, why);
  }
  // a stale unit's finding is the kit's own, about one spec entry: its identity is unique, so its id is the one it
  // would have among every finding
  for (const [f, id] of fingerprintAll(stale.flatMap((r) => r.findings))) ids.set(f, id);
  const split = splitSuppressions([...distinct, ...stale]);

  const accepted = new Set(input.baseline.entries.map((e) => e.id));
  const copies = new Map<Finding, FingerprintedFinding>();
  const fingerprinted = (f: Finding): FingerprintedFinding => {
    let copy = copies.get(f);
    if (copy === undefined) {
      const { id, identity } = ids.get(f)!;
      // the kit's own findings about rendered exceptions are never baselined, whatever the file holds; nor is one whose
      // element its adapter could not tell from others of its name, as the entry can be another one's
      copy = { ...f, id, identity, baselined: accepted.has(id) && !isExceptionRule(f.rule) && f.render?.unplaced === undefined };
      if (f.suppression !== undefined && (f.suppression.reason?.trim() ?? '') === '') copy.message = `suppressed without a reason: ${f.message}`;
      copies.set(f, copy);
    }
    return copy;
  };
  const results = split.results.map((r) => ({ ...r, findings: r.findings.map(fingerprinted) }));
  const suppressions = split.suppressed.map(fingerprinted);
  const findings = results.flatMap((r) => r.findings);

  // Active scopes: core when a core stage ran; every selected platform outside edit when an adapter stage ran; every
  // scope with a unit. A platform outside opts.platforms never is.
  const active = new Set<Scope>();
  if (has('freshness') || has('spec')) active.add('core');
  if (tier !== 'edit' && (has('source') || has('rendered'))) for (const p of selection) active.add(p);
  for (const r of results) active.add(r.scope);
  if (opts.platforms !== undefined) for (const s of [...active]) if (s !== 'core' && !opts.platforms.includes(s)) active.delete(s);
  const configured = config ? policiesOf(config) : {};
  const policies: Partial<Record<Scope, ScopePolicy>> = {};
  for (const s of active) if (configured[s]) policies[s] = configured[s];
  const evaluation = evaluate(results, policies, (f) => (f as FingerprintedFinding).baselined, { ci: isCI(input.env) });

  // `--update-baseline` prunes only these. Never in edit.
  const complete: string[] = [];
  if (tier !== 'edit') {
    for (const s of SCOPE_ORDER) {
      if (!active.has(s)) continue;
      for (const stage of COMPLETE_STAGES) {
        if (!has(stage) || unrun.has(`${s}:${stage}`)) continue;
        const at = results.filter((r) => r.scope === s && r.stage === stage);
        if (at.length > 0 && at.every(ran)) complete.push(`${s}:${stage}`);
      }
    }
  }

  // A rendered entry is judged by the units at its state, which prove nothing beside a platform-wide gap: a route, an
  // aggregate check or a spec-less gallery entry that didn't pass or fail. Coverage units name a spec'd component's
  // state (whose entries have no unit to prune by), so they don't count. Without a graph nothing is known to be spec'd.
  const renderedComplete: Platform[] = [];
  if (tier !== 'edit' && has('rendered') && input.specced) {
    for (const p of PLATFORM_ORDER) {
      if (!active.has(p) || unrun.has(`${p}:rendered`)) continue;
      if (platformWideRan(results, p, new Set(input.specced[p] ?? []))) renderedComplete.push(p);
    }
  }

  const exceptionReports: ExceptionReport[] = exceptions.map((x) => {
    const { platform, rule, states } = x.exception;
    const base = { file: x.spec.file, index: x.index, component: x.spec.name, platform, rule, states: [...states] };
    const { standing: st, detail } = standings.get(x)!;
    const found = taken.get(x) ?? [];
    const matched = found.map(idOf).sort(compare);
    if (st === 'expired' || st === 'refused' || st === 'unverified') return { ...base, status: st, detail, matched, unmatchedStates: [] };
    if (st === 'not-ready') return { ...base, status: 'not-judged', detail, matched, unmatchedStates: [] };
    const wrong = wrongNames.get(x);
    const say = (text: string) => withHint(text, wrong ?? '');
    if (found.length > 0) {
      const unmatchedStates = states.filter((s) => !found.some((f) => f.render?.state === s));
      const n = `matched ${found.length} finding${found.length === 1 ? '' : 's'}`;
      return { ...base, status: 'matched', detail: say(unmatchedStates.length > 0 ? `${n}; nothing at ${unmatchedStates.join(', ')}` : n), matched, unmatchedStates };
    }
    const why = notJudged.get(x);
    if (why !== undefined) return { ...base, status: 'not-judged', detail: say(why), matched, unmatchedStates: [] };
    return { ...base, status: 'unmatched', detail: say('matched nothing in a nightly run that rendered every unit it selects'), matched, unmatchedStates: [] };
  });

  const report: CheckReport = {
    version: 1, tier, stages, scope, results, findings, suppressions, evaluation, coverage: buildCoverage(results, stages, input.rendered), complete,
    renderedComplete, withheld: [...withheld].sort(compare), exceptions: exceptionReports,
  };
  if (!input.readOnly) await writeFileSafe(opts.root, LAST_REPORT_PATH, `${JSON.stringify(report, null, 2)}\n`);
  return report;
}
