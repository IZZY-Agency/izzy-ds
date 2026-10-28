// The orchestrator behind `izzy-ds check` (spec §7.1), also called by Plan 3's hook and doctor. In order: load the
// inputs, pick the stages for the tier, prepare the selected adapters and compare their tools with compat.json, build
// the dependency graph, run the core checks, the source stage and the rendered stage, then fingerprint every finding,
// apply the baseline and evaluate.
//
// Units this module adds (stage in brackets):
// - core:config, core:baseline, core:registry [freshness]: an input that couldn't be read (ConfigError and
//   BaselineError propagate instead; the CLI exits 2);
// - core:specs [spec]: loadSpecs rejected; core:spec-file:<file> [spec]: one per spec file with a format problem;
// - core:graph [spec]: the dependency graph couldn't be built; core:<check> [its stage]: a core check threw;
// - <p>:platform, <p>:compat, <p>:compat:<tool> [source]; <p>:source, <p>:rendered (a throw) and
//   <p>:<stage>:none (no units); off-host <p>:source and <p>:rendered (not-run, ci-environment).
// Evaluation turns a unit into an error, dropping its findings, when a finding's file isn't a repo path (so no such
// path is ever stored) or when two findings in the run share one baseline id (so one accepted entry can never cover
// another finding: an adapter must set a distinct render.element).
import { adapters as registeredAdapters } from '../adapters/index.js';
import type { Adapter } from '../core/adapter.js';
import { compareTools, loadCompat, type Compat } from '../core/compat.js';
import { ConfigError, loadConfig, policiesOf, type Config } from '../core/config.js';
import { isCI } from '../core/env.js';
import { homeLayout } from '../core/layout.js';
import { evaluate } from '../core/outcomes.js';
import { loadRegistry, RegistryError, type Registry } from '../core/registry.js';
import { isRepoPath, resolveInside, writeFileSafe } from '../core/safe-fs.js';
import type { CheckScope, CoreCheck, RunCheckOptions, Spec } from '../core/seams.js';
import type { CheckUnitResult, Finding, Platform, Scope, ScopePolicy, Stage, Tier } from '../core/types.js';
import { loadSpecs, type SpecProblem } from '../spec/load.js';
import {
  BaselineError, fingerprintAll, loadBaseline, splitSuppressions, type Baseline, type FindingIdentity, type FingerprintedFinding,
} from './baseline.js';
import { coreChecks as registeredCoreChecks } from './core-checks.js';
import { matchesAny } from './files.js';
import { CLOSURE_PLATFORMS, getGraph } from './graph.js';
import {
  builtPlatforms, offHostUnit, PLATFORM_ORDER, prepareAdapters, selectedPlatforms, type PreparedAdapter, type SelectedCoreCheckContext,
} from './prepare.js';
import { buildCoverage, type CheckReport } from './report.js';

export interface RunCheckDeps {
  adapters: readonly Adapter[];
  coreChecks: readonly CoreCheck[];
  compat: Compat;
}
// host defaults to process.platform, env to process.env
export interface RunCheckExtras {
  readOnly?: boolean;
  deps?: Partial<RunCheckDeps>;
  host?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
}

export const LAST_REPORT_PATH = '.izzy-ds/cache/last-report.json';

const ALL_STAGES: readonly Stage[] = ['freshness', 'spec', 'source', 'rendered'];
const CORE_STAGES = ['freshness', 'spec'] as const;
const ADAPTER_STAGES = ['source', 'rendered'] as const;
// The stages `complete` reports on; rendered entries are judged unit by unit (Task 12).
const COMPLETE_STAGES = ['freshness', 'spec', 'source'] as const;
const SCOPE_ORDER: readonly Scope[] = ['core', ...PLATFORM_ORDER];

type AdapterStage = (typeof ADAPTER_STAGES)[number];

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
  const { root, tier, scope } = opts;
  const stages = stagesFor(tier, opts.stages);
  const has = (s: Stage) => stages.includes(s);
  const host = extras.host ?? process.platform;
  const results: CheckUnitResult[] = [];

  // 1. Inputs.
  let config: Config | null = null;
  try {
    config = await loadConfig(root);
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
  const done = (state: { config: Config | null; selection: Platform[]; noSpecClosure: Platform[] }) =>
    finish({ opts, stages, results, baseline, env: extras.env ?? process.env, readOnly: extras.readOnly ?? false, ...state });
  if (config === null) return done({ config, selection: [], noSpecClosure: [] });

  const layout = homeLayout(config);
  const { registry, error: registryError } = await readRegistry(root, layout.registryRoot);
  if (registryError) results.push(registryError);
  let specs: Spec[] = [];
  try {
    const loaded = await loadSpecs(root, layout.specs);
    specs = loaded.specs;
    if (has('spec')) results.push(...specFileUnits(loaded.problems));
  } catch (err) {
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
  if (has('spec') || has('source') || has('rendered')) {
    const prepared = prepareAdapters({
      root, config, registry, specs, tier, scope, adapters: deps.adapters ?? registeredAdapters, platforms: opts.platforms, host,
    });
    ready = prepared.ready;
    results.push(...prepared.errors);
  }
  const sourceGlobs = (p: Platform) => config.platforms[p]?.source ?? [];
  const runsStage = (pa: PreparedAdapter, stage: AdapterStage): boolean => {
    if (!has(stage)) return false;
    if (stage === 'source' && tier === 'edit' && !scope.all) return scope.files.some((f) => matchesAny(f, sourceGlobs(pa.platform)));
    return true;
  };
  const toRun: { pa: PreparedAdapter; stages: AdapterStage[] }[] = [];
  for (const pa of ready) {
    const st = ADAPTER_STAGES.filter((s) => runsStage(pa, s));
    if (st.length === 0) continue;
    // Off-host: none of its methods is called and its tools are never compared.
    if (!pa.onHost) for (const s of st) results.push(offHostUnit(pa, `${pa.platform}:${s}`, s));
    else toRun.push({ pa, stages: st });
  }
  let pinned: Promise<Compat> | undefined;
  const compat = () => (pinned ??= deps.compat ? Promise.resolve(deps.compat) : loadCompat());
  const compared = await Promise.all(toRun.map(({ pa }) => compareCompat(pa, root, compat)));
  // `tools` is also the rendered stage's tool versions (Task 11): toolVersions runs at most once per platform.
  const passed: { pa: PreparedAdapter; stages: AdapterStage[]; tools: Record<string, string | null> }[] = [];
  toRun.forEach((entry, i) => {
    const { tools, errors } = compared[i]!;
    results.push(...errors);
    if (tools && errors.length === 0) passed.push({ ...entry, tools });
  });

  // 4. Graph. Every built platform counts as unresolved when it can't be built: no closure is known.
  let unresolved: Platform[] = [];
  if (has('spec') || has('rendered')) {
    try {
      const graph = await getGraph({ root, config, specs, prepared: ready });
      results.push(...graph.errors);
      unresolved = graph.unresolved;
    } catch (err) {
      results.push(errorUnit('core:graph', 'core', 'spec', messageOf(err)));
      unresolved = builtPlatforms(config);
    }
  }

  // 5. Core checks: freshness, then spec. A unit for a platform outside opts.platforms is dropped.
  const ctx: SelectedCoreCheckContext = { root, config, registry, specs, tier, scope, selection: { platforms: selection, host } };
  const isSelected = (r: CheckUnitResult) => opts.platforms === undefined || r.scope === 'core' || opts.platforms.includes(r.scope);
  for (const stage of CORE_STAGES) {
    if (!has(stage)) continue;
    for (const check of deps.coreChecks ?? registeredCoreChecks) {
      if (check.stage !== stage) continue;
      try {
        const units = [...(await check.run(ctx))];
        results.push(...units.filter(isSelected));
      } catch (err) {
        results.push(errorUnit(`core:${check.name}`, 'core', stage, messageOf(err)));
      }
    }
  }

  // 6–7. Source (the edit scope, or everything), then rendered (everything), on-host platforms that passed compat.
  for (const stage of ADAPTER_STAGES) {
    for (const { pa, stages: st } of passed) {
      if (!st.includes(stage)) continue;
      results.push(...(await runStage(pa, stage, stage === 'source' && tier === 'edit' ? scope : { all: true })));
    }
  }

  return done({ config, selection, noSpecClosure: unresolved.filter((p) => CLOSURE_PLATFORMS.includes(p)) });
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
async function compareCompat(
  pa: PreparedAdapter,
  root: string,
  compat: () => Promise<Compat>,
): Promise<{ tools?: Record<string, string | null>; errors: CheckUnitResult[] }> {
  const p = pa.platform;
  try {
    const installed = await pa.adapter.toolVersions(root);
    const pins = await compat();
    const errors: CheckUnitResult[] = [];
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
      errors.push(errorUnit(`${p}:compat:${issue.tool}`, p, 'source', detail));
    }
    return { tools: installed, errors: errors.sort((a, b) => compare(a.unit, b.unit)) };
  } catch (err) {
    return { errors: [errorUnit(`${p}:compat`, p, 'source', messageOf(err))] };
  }
}

async function runStage(pa: PreparedAdapter, stage: AdapterStage, scope: CheckScope): Promise<CheckUnitResult[]> {
  const p = pa.platform;
  try {
    const units = [...(await pa.adapter.run({ ...pa.ctx, scope }, stage))];
    if (units.length > 0) return units;
    return [{ unit: `${p}:${stage}:none`, scope: p, stage, outcome: 'not-run', findings: [], detail: 'adapter returned no results' }];
  } catch (err) {
    return [errorUnit(`${p}:${stage}`, p, stage, messageOf(err))];
  }
}

function sharedIdDetail(f: Finding, identity: FindingIdentity, id: string, n: number): string {
  const where = identity.kind === 'rendered' ? ` at ${identity.component}/${identity.state}` : identity.file !== '' ? ` in ${identity.file}` : '';
  return `${n} findings have the same id ${id} (${f.rule}${where}); the adapter must tell them apart, a rendered finding by a distinct render.element`;
}

interface FinishInput {
  opts: RunCheckOptions;
  stages: Stage[];
  results: CheckUnitResult[];
  baseline: Baseline;
  config: Config | null;
  selection: Platform[];
  noSpecClosure: Platform[]; // closure platforms (CLOSURE_PLATFORMS) left unresolved: their spec stage is never complete
  env: NodeJS.ProcessEnv;
  readOnly: boolean;
}

// 8–10: fingerprint, apply the baseline, evaluate, record what ran completely, and write the last report.
async function finish(input: FinishInput): Promise<CheckReport> {
  const { opts, stages, config, selection } = input;
  const { tier, scope } = opts;

  // A finding path that isn't repo-relative POSIX is never stored: its unit becomes an error.
  const checked = input.results.map((r) => {
    const bad = r.findings.find((f) => f.file !== undefined && !isRepoPath(f.file));
    return bad ? errorUnit(r.unit, r.scope, r.stage, `finding path is not repo-relative POSIX: ${bad.file}`) : r;
  });

  // Every finding is fingerprinted before suppressions move out, so a suppression gaining a reason never shifts
  // another finding's occurrence index.
  const ids = fingerprintAll(checked.flatMap((r) => r.findings));
  const idOf = (f: Finding) => ids.get(f)!.id;
  const uses = new Map<string, number>();
  for (const r of checked) for (const f of r.findings) uses.set(idOf(f), (uses.get(idOf(f)) ?? 0) + 1);
  const distinct = checked.map((r) => {
    const shared = r.findings.find((f) => uses.get(idOf(f))! > 1);
    if (!shared) return r;
    return errorUnit(r.unit, r.scope, r.stage, sharedIdDetail(shared, ids.get(shared)!.identity, idOf(shared), uses.get(idOf(shared))!));
  });
  const split = splitSuppressions(distinct);

  const accepted = new Set(input.baseline.entries.map((e) => e.id));
  const copies = new Map<Finding, FingerprintedFinding>();
  const fingerprinted = (f: Finding): FingerprintedFinding => {
    let copy = copies.get(f);
    if (copy === undefined) {
      const { id, identity } = ids.get(f)!;
      copy = { ...f, id, identity, baselined: accepted.has(id) };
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
  const has = (s: Stage) => stages.includes(s);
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
        if (!has(stage)) continue;
        // its spec-stage findings were computed without the import closure
        if (stage === 'spec' && s !== 'core' && input.noSpecClosure.includes(s)) continue;
        const at = results.filter((r) => r.scope === s && r.stage === stage);
        if (at.length > 0 && at.every(ran)) complete.push(`${s}:${stage}`);
      }
    }
  }

  const report: CheckReport = {
    version: 1, tier, stages, scope, results, findings, suppressions, evaluation, coverage: buildCoverage(results, stages), complete,
  };
  if (!input.readOnly) await writeFileSafe(opts.root, LAST_REPORT_PATH, `${JSON.stringify(report, null, 2)}\n`);
  return report;
}
