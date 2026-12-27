// `izzy-ds doctor` (spec §9.5, Plan 3 Task 22): read-only. One runCheck call with `readOnly: true`, then one report per
// area. That call starts no build of the project unless --rendered allows them: a source check that needs one (Android
// Lint, the iOS String Catalog gate) is then listed as not verified and counted, never `ok` (issue #172). Nothing here writes: every file is read through safe-fs, the trust record through verifyTrust, the home's tags
// through listHomeTags (a `git ls-remote`). An area that can't run (no config, no registry, no manifest, a file that
// doesn't parse) is one `problem` item naming why, and every other area still reports.
//
// Every message is stored text: an izzy-ds command in it is cliCommand's form (`npx izzy-ds@<version>` or the project's
// launcher), which the CLI rewrites for the reader's terminal (printedTexts).
import { lstat, realpath } from 'node:fs/promises';
import path from 'node:path';
import semver from 'semver';
import { BASELINE_PATH, loadBaseline } from '../check/baseline.js';
import { withHint } from '../check/hints.js';
import type { CheckReport, JudgedReport } from '../check/report.js';
import { runCheck } from '../check/run.js';
import type { Adapter } from '../core/adapter.js';
import { CONFIG_PATH, ConfigError, FILE_FIELD, loadConfig, type Config } from '../core/config.js';
import { isCI } from '../core/env.js';
import { homeLayout } from '../core/layout.js';
import { evaluate } from '../core/outcomes.js';
import { loadRegistry, REGISTRY_PATH } from '../core/registry.js';
import { readBytesStable, readTextCapped, resolveInside, sha256 } from '../core/safe-fs.js';
import { requiredStandardTokens } from '../core/standard-tokens.js';
import type { CheckUnitResult, Evaluation, Finding, Gap, Level, Platform, Scope, ScopePolicy, Stage } from '../core/types.js';
import { isMissing, pathExists, readTextOptional } from './errno.js';
import { listHomeTagCommits, type GitRunner } from './home/git.js';
import { checkImpeccableRecord, hookFields, hooksGoneMessage, IMPECCABLE_RELEASES, IMPECCABLE_SKILL_FILES, impeccableHooks, type ImpeccableHooks } from './impeccable.js';
import { cliCommand, kitVersion } from './package.js';
import { kitVersionVerdict } from './kit-version.js';
import { findBlock } from './plan/blocks.js';
import { journalRefusal, pendingRefusal } from './plan/apply.js';
import { JOURNAL_PATH } from './plan/paths.js';
import { PlanError } from './plan/types.js';
import { loadManifest, MANIFEST_PATH, type KitManifest } from './plan/manifest.js';
import { HOOK_HOSTS, KIT_THROUGH_LINK_WHY, kitPathTrusted } from './plan/ownership.js';
import { assertPackageDir } from './detect.js';
import { printedExe, printShell } from './shell.js';
import { HOOK_HOST_MAX, izzyHookListing, kitHookState, TOO_LARGE, type HookAgent } from './wire/hooks.js';
import type { AgentId } from './plan/types.js';
import { groupTrustReasons } from './trust/group.js';
import { KIT_CHANGED, verifyTrust } from './trust/store.js';
import { PRODUCT_FACTS_MARKER, PRODUCT_PATH, productFactsBlock } from './wire/product-facts.js';

export type DoctorArea = 'outputs' | 'specs' | 'platforms' | 'tokens' | 'versions' | 'hooks' | 'trust' | 'home' | 'styling' | 'readiness' | 'kit' | 'product' | 'ci-only';
export interface DoctorItem {
  area: DoctorArea;
  status: 'ok' | 'problem' | 'info';
  message: string;
}
export interface Readiness {
  scope: Scope;
  level: Level;
  next: Level | null;
  ready: boolean;
  blockers: string[];
}
export interface DoctorOptions {
  rendered: boolean;
  offline: boolean;
}
export interface DoctorDeps {
  runCheck?: typeof runCheck;
  adapters: readonly Adapter[];
  git?: GitRunner;
  pkgRoot?: string;
  env?: NodeJS.ProcessEnv; // the trust lookup's and the CI test's environment; default process.env
}
export interface Diagnosis {
  items: DoctorItem[];
  // the config the run read (null when it can't be read) and whether runCheck threw: the CLI's exit code 2
  config: Config | null;
  packageDir: string; // the config's, when the lifecycle rules accept it, else '.': what the printer reads commands with
  checkFailed: boolean;
  leftOut: number; // the checks a read-only run did not run, for their build or for the temp folder
}

// The order the areas are reported in: the plan's (Task 22).
export const DOCTOR_AREAS: readonly DoctorArea[] = ['outputs', 'specs', 'platforms', 'tokens', 'versions', 'hooks', 'trust', 'home', 'styling', 'readiness', 'kit', 'product', 'ci-only'];

const NEXT: Record<Level, Level | null> = { observe: 'baseline', baseline: 'strict', strict: null };
// readinessArea adds the command whose result doctor reads: `doctor --rendered` (review 1 D19)
export const RENDERED_NOT_RUN = 'rendered checks not run';
// A kit file larger than this is not one izzy-ds wrote: it reads as modified, never in full.
const KIT_FILE_MAX = 16 * 1024 * 1024;
// Never `to.push(...from)` where `from` grows with the project: a large enough report is more arguments than a call takes
// (review 2 Y10).
function append<T>(to: T[], from: Iterable<T>): void {
  for (const x of from) to.push(x);
}
const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

// The units one judgement blocks on, each in one list: a unit that errored, one that did not run, any other that fails.
interface Blocking {
  failing: Set<string>;
  errors: string[];
  notRun: string[];
}

// The kit's own evaluator over `units` of `scope` at `policy` (review 1 D11): a finding counts as baselined when
// `report`, which holds the units, didn't count it new or observed; a scope with no units is `<scope>:none`.
function judge(units: readonly CheckUnitResult[], scope: Scope, policy: ScopePolicy, report: JudgedReport, ci: boolean): Blocking {
  const unbaselined = new Set([...report.evaluation.newFindings, ...report.evaluation.observed].map(idOf).filter((id) => id !== undefined));
  const isBaselined = (f: Finding) => {
    const id = idOf(f);
    return id !== undefined && !unbaselined.has(id);
  };
  const ev = evaluate([...units], { [scope]: policy }, isBaselined, { ci });
  const failing = failingUnits(ev, units);
  const errors = ev.errors.map((r) => r.unit);
  const notRun = ev.blockingNotRun.map((r) => r.unit);
  for (const u of [...errors, ...notRun]) failing.delete(u);
  return { failing, errors, notRun };
}

// `scope`'s rendered units in `evidence` as a check at strict judges them here, or null when `evidence` says nothing
// about them. `ci` is this run's, never the report's: a unit that runs only in CI doesn't block outside CI, and its
// findings count either way.
function judgeRendered(evidence: JudgedReport | null, scope: Platform, ci: boolean): Blocking | null {
  if (evidence === null || evidence.tier === 'edit' || evidence.scope.all !== true || !evidence.stages.includes('rendered')) return null;
  const units = evidence.results.filter((r) => r.scope === scope && r.stage === 'rendered');
  // a stage listed with no unit for this platform is no evidence for it (review 1 D12)
  if (units.length === 0) return null;
  return judge(units, scope, { level: 'strict', gaps: [] }, evidence, ci);
}

// Blockers as printed: `<n> failing unit(s)`, `error: <unit>`, `not-run: <unit>`; a unit two judgements see counts once.
function blockerTexts(found: readonly Blocking[]): string[] {
  const failing = new Set(found.flatMap((b) => [...b.failing]));
  const errors = new Set(found.flatMap((b) => b.errors));
  const notRun = new Set(found.flatMap((b) => b.notRun));
  for (const u of [...errors, ...notRun]) failing.delete(u);
  const out = failing.size > 0 ? [plural(failing.size, 'failing unit')] : [];
  append(out, [...errors].map((u) => `error: ${u}`));
  append(out, [...notRun].map((u) => `not-run: ${u}`));
  return out;
}

/**
 * The blockers the rendered stage puts on a platform's move to strict (spec §9.2 step 5: galleries that exist and
 * render): `rendered checks not run` unless `evidence` is a whole-repo run past the edit tier that ran the rendered
 * stage and holds a rendered unit of `scope`; else what a check at strict would fail on among those units: an error, a
 * unit that did not run (unless it runs only in CI and `env` isn't CI), a fail or a finding the report didn't count as
 * baselined. At strict this holds whatever the scope's gaps say.
 */
export function renderedBlockers(evidence: JudgedReport | null, scope: Platform, env: NodeJS.ProcessEnv): string[] {
  const found = judgeRendered(evidence, scope, isCI(env));
  return found === null ? [RENDERED_NOT_RUN] : blockerTexts([found]);
}

// A finding's identity in the report: its fingerprint id (every finding in a report's results is fingerprinted).
const idOf = (f: Finding): string | undefined => (f as { id?: unknown }).id as string | undefined;

// The units an evaluation fails on: a new finding of theirs, a fail with nothing to show, a not-run that blocks.
function failingUnits(ev: Evaluation, units: readonly CheckUnitResult[]): Set<string> {
  const newOnes = new Set(ev.newFindings);
  const failing = new Set<string>([...ev.blockingFails, ...ev.blockingNotRun].map((r) => r.unit));
  for (const r of units) if (r.findings.some((f) => newOnes.has(f))) failing.add(r.unit);
  return failing;
}

/**
 * How ready each scope is to move up one level (spec §9.2 step 5), from a whole-repo report.
 * Both moves are Plan 0's evaluate of the scope's units at the next level, as check would judge them there (a finding
 * counts as baselined when the report didn't count it new or observed; a scope with no units is `<scope>:none`):
 * - observe → baseline: a baseline was loaded (`baselineExists`), at `{ level: 'baseline', gaps: <the scope's gaps> }`;
 * - baseline → strict: at `{ level: 'strict', gaps: [] }`, and, for a platform, its rendered units in
 *   `renderedEvidence` judged the same way (renderedBlockers); a unit both see counts once.
 * `env` is the one runCheck got (review 1 D13): CI is read from it, never from process.env.
 * Blockers: `<n> failing unit(s)`, `error: <unit>`, `not-run: <unit>`; a unit two rules see is listed once.
 * A unit this run left out itself (leftOut) blocks either move, whatever the gaps say: a gap accepts that a unit does
 * not run, and here nobody knows what it finds when it does (review 1 of #172, 7).
 */
export function readiness(config: Config, report: CheckReport, baselineExists: boolean, renderedEvidence: JudgedReport | null, env: NodeJS.ProcessEnv): Readiness[] {
  const scopes: { scope: Scope; level: Level; gaps: readonly Gap[] }[] = [{ scope: 'core', level: config.core.level, gaps: config.core.gaps }];
  for (const p of ['web', 'ios', 'android'] as const) {
    const pc = config.platforms[p];
    if (pc !== undefined) scopes.push({ scope: p, level: pc.level, gaps: pc.gaps });
  }
  return scopes.map(({ scope, level, gaps }) => {
    const next = NEXT[level];
    if (next === null) return { scope, level, next, ready: false, blockers: [] };
    const units = report.results.filter((r) => r.scope === scope);
    const blockers: string[] = [];
    if (next === 'baseline' && !baselineExists) blockers.push(`no baseline (${BASELINE_PATH})`);
    const policy = next === 'baseline' ? { level: next, gaps: [...gaps] } : { level: next, gaps: [] };
    const found = [judge(units, scope, policy, report, isCI(env)), { failing: new Set<string>(), errors: [], notRun: units.filter(leftOut).map((r) => r.unit) }];
    const needsRendered = next === 'strict' && scope !== 'core';
    const rendered = needsRendered ? judgeRendered(renderedEvidence, scope, isCI(env)) : null;
    if (rendered !== null) found.push(rendered);
    append(blockers, blockerTexts(found));
    if (needsRendered && rendered === null) blockers.push(RENDERED_NOT_RUN);
    return { scope, level, next, ready: blockers.length === 0, blockers };
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// the areas

const item = (area: DoctorArea, status: DoctorItem['status'], message: string): DoctorItem => ({ area, status, message });

// One line from a unit: its findings' messages and its detail (a unit may carry both), else its outcome.
function unitText(r: CheckUnitResult): string {
  const said = [...r.findings.map((f) => f.message), ...(r.detail === undefined ? [] : [r.detail])];
  return `${r.unit}: ${said.length > 0 ? said.join('; ') : r.outcome}`;
}
const isCompatUnit = (u: string): boolean => /^(web|ios|android):compat(:|$)/.test(u);
const STAGE_AREA: Partial<Record<Stage, DoctorArea>> = { freshness: 'outputs', spec: 'specs' };
// The area a unit's error belongs to: a compat unit's is the versions area, a freshness or spec unit's its stage's, and
// every other (a platform's adapter options, a source file it can't read, the rendered stage) the platforms area.
const errorArea = (r: CheckUnitResult): DoctorArea => (isCompatUnit(r.unit) ? 'versions' : (STAGE_AREA[r.stage] ?? 'platforms'));
// The areas whose every item comes from the check's report, and the ones that need the config: when the check, or the
// config, couldn't be read, each says so once, so a reader of --json can tell "nothing to report" from "not looked at".
const CHECK_AREAS: readonly DoctorArea[] = ['outputs', 'specs', 'platforms', 'readiness', 'ci-only'];
const CONFIG_AREAS: readonly DoctorArea[] = ['tokens', 'home', 'styling', 'product'];
const NOT_CHECKED = 'not checked: the check could not run';
const CONFIG_UNREAD = `not checked: ${CONFIG_PATH} can't be read`;
// A report that holds a core:config error: runCheck returned before it ran any stage.
const checkDidNotRun = (report: CheckReport): CheckUnitResult | undefined => report.results.find((r) => r.unit === 'core:config' && r.outcome === 'error');

// A check a read-only run left out because it needs a build of the project: neither a failure nor ok.
const needsBuild = (r: CheckUnitResult): boolean => leftOut(r) && r.requires === 'build';
// Every check a read-only run left out itself, for its build or for the temp folder: `check` runs it.
const leftOut = (r: CheckUnitResult): boolean => r.outcome === 'not-run' && (r.requires === 'build' || r.requires === 'temp-folder') && r.findings.length === 0;
/** `<n> check(s) need(s) the project's build and was/were not run`: what doctor prints about needsBuild's units. */
const notBuiltText = (n: number): string => (n === 1 ? "1 check needs the project's build and was not run" : `${n} checks need the project's build and were not run`);

function checkAreas(report: CheckReport, rendered: boolean, cli: string): DoctorItem[] {
  const out: DoctorItem[] = [];
  const bad = (r: CheckUnitResult) => r.outcome === 'fail' || r.outcome === 'error' || r.findings.length > 0;
  const ciOnly = new Set(report.evaluation.skippedLocally.map((u) => u.unit));
  const unverified = (r: CheckUnitResult) => `${r.unit}: not verified (${r.detail ?? 'not run'})`;
  for (const [stage, area] of Object.entries(STAGE_AREA) as [Stage, DoctorArea][]) {
    const units = report.results.filter((r) => r.stage === stage && !isCompatUnit(r.unit));
    const problems = units.filter(bad);
    const notRun = units.filter((r) => r.outcome === 'not-run' && !bad(r) && !ciOnly.has(r.unit));
    append(out, problems.map((r) => item(area, 'problem', unitText(r))));
    append(out, notRun.map((r) => item(area, 'info', unverified(r))));
    if (units.length === 0) out.push(item(area, 'info', `not verified: the check ran no ${stage} unit`));
    else if (problems.length === 0 && notRun.length === 0) {
      out.push(item(area, 'ok', stage === 'freshness' ? 'the generated outputs are up to date' : 'the specs name only tokens and files that exist'));
    }
  }
  // every other unit that errored, in its area, with its own detail (adapter options, an unsupported file, a build)
  for (const r of report.results) if (r.outcome === 'error' && STAGE_AREA[r.stage] === undefined) out.push(item(errorArea(r), 'problem', unitText(r)));
  // a platform unit that didn't run (and isn't CI-only): asked for with --rendered, a rendered one the evaluation blocks
  // on is a problem; one the level's policy excuses (a configured gap, observe) is unverified coverage (review 2 Y04)
  const blocked = new Set(report.evaluation.blockingNotRun.map((r) => r.unit));
  for (const r of report.results) {
    if (STAGE_AREA[r.stage] !== undefined || isCompatUnit(r.unit) || r.outcome !== 'not-run' || ciOnly.has(r.unit)) continue;
    if (rendered && r.stage === 'rendered' && blocked.has(r.unit)) out.push(item('platforms', 'problem', `${r.unit}: the rendered stage could not run: ${r.detail ?? 'not run'}`));
    else out.push(item('platforms', 'info', unverified(r)));
  }
  const notBuilt = report.results.filter(needsBuild);
  if (notBuilt.length > 0) out.push(item('platforms', 'info', `${notBuiltText(notBuilt.length)}; run ${cli} doctor --rendered to run them, or ${cli} check`));
  if (rendered && !report.stages.includes('rendered')) out.push(item('platforms', 'problem', 'the rendered stage did not run'));
  // doctor doesn't list the findings, but never says "no problems" where check fails at the current levels (review 2 Y01)
  // (a check this run left out is not one: whether it fails is not known here)
  const failingNow = failingUnits(report.evaluation, report.results);
  for (const r of report.results.filter(leftOut)) failingNow.delete(r.unit);
  const failing = failingNow.size;
  if (failing > 0) {
    const units = failing === 1 ? '1 unit fails or blocks' : `${failing} units fail or block`;
    out.push(item('platforms', 'problem', `the check fails at this project's levels: ${units}; run ${cli} check for the findings`));
  }
  for (const u of report.evaluation.skippedLocally) out.push(item('ci-only', 'info', `${u.unit} runs in CI only`));
  return out;
}

async function tokensArea(root: string, config: Config, cli: string): Promise<DoctorItem[]> {
  const at = path.posix.join(homeLayout(config).registryRoot, REGISTRY_PATH).replace(/^\.\//, '');
  let names: Set<string>;
  try {
    // inside the checkout, as runCheck resolves it (review 1 D08): a link that leaves it is the problem runCheck reports
    names = new Set((await loadRegistry(await resolveInside(root, homeLayout(config).registryRoot))).tokens.map((t) => t.name));
  } catch (e) {
    if (isMissing(e)) {
      const fix = config.role === 'consumer' ? `run ${cli} sync` : `run ${cli} build`;
      return [item('outputs', 'problem', `no token registry at ${at}; ${fix}`)];
    }
    return [item('tokens', 'problem', `the registry can't be read: ${messageOf(e)}`)];
  }
  const missing = requiredStandardTokens(config.outputs).filter((t) => !names.has(t.name));
  if (missing.length === 0) return [item('tokens', 'ok', 'the registry holds every required standard token')];
  return missing.map((t) => item('tokens', 'problem', `required standard token ${t.name} is missing from the registry (${t.purpose})`));
}

async function readManifest(root: string): Promise<{ manifest: KitManifest | null; problem: string | null }> {
  try {
    if (!(await pathExists(path.join(root, ...MANIFEST_PATH.split('/'))))) return { manifest: null, problem: null };
    return { manifest: await loadManifest(root), problem: null };
  } catch (e) {
    return { manifest: null, problem: messageOf(e) };
  }
}

async function versionsArea(root: string, manifest: KitManifest, cli: string, packageDir: string, pkgRoot: string | undefined, update: UpdateAdvice): Promise<DoctorItem[]> {
  const out: DoctorItem[] = [];
  for (const f of await checkImpeccableRecord(root, manifest, cli, packageDir)) {
    if (f.state === 'drift' && f.message !== null) out.push(item('versions', 'problem', f.message));
    else if (f.state === 'unrecorded' && f.message !== null) out.push(item('versions', 'info', f.message));
  }
  const running = kitVersion(pkgRoot);
  const recorded = manifest.kit;
  const verdict = kitVersionVerdict(recorded, running);
  if (verdict.kind === 'invalid') out.push(item('versions', 'problem', verdict.why));
  else if (verdict.kind === 'older') out.push(item('versions', 'problem', `the kit files are from izzy-ds ${recorded} and izzy-ds ${running} is running; ${update.text}`));
  else if (verdict.kind === 'newer') {
    out.push(item('versions', 'problem', `the kit files are from izzy-ds ${recorded}, newer than the running izzy-ds ${running}; install izzy-ds ${recorded} in this project`));
  } else out.push(item('versions', 'ok', `the kit files match the running izzy-ds ${running}`));
  return out;
}

/**
 * The advice to run `update`, the one answer every area prints: only where update's own checks let it run (review 1 D14, D20;
 * issue #207: its config, its package folder and nothing pending, too); otherwise what update needs first. `blocked`: what
 * refuses any planning (planningBlocked). `manifest` null: izzy-ds hasn't set the repo up (init does); a manifest that can't be read is the kit area's.
 */
interface UpdateAdvice {
  runs: boolean; // whether `text` is `run <cli> update`
  text: string;
}
function updateAdvice(manifest: KitManifest | null, manifestProblem: string | null, config: 'unread' | 'bad-package-dir' | 'ok', blocked: string | null, running: string, cli: string): UpdateAdvice {
  const not = (text: string): UpdateAdvice => ({ runs: false, text });
  if (manifestProblem !== null) return not(`update can't run until ${MANIFEST_PATH} can be read`);
  if (manifest === null) return not(`izzy-ds hasn't set up this repo, so update can't run; run ${cli} init`);
  if (config === 'unread') return not(`update can't run until ${CONFIG_PATH} can be read`);
  if (config === 'bad-package-dir') return not(`update can't run until the packageDir of ${CONFIG_PATH} is one izzy-ds can use`);
  if (blocked !== null) return not(`update can't run yet: ${blocked}`);
  const verdict = kitVersionVerdict(manifest.kit, running);
  if (verdict.kind === 'same' || verdict.kind === 'older') return { runs: true, text: `run ${cli} update` };
  if (verdict.kind === 'newer') return not(`update needs izzy-ds ${manifest.kit} or newer; install it in this project first`);
  return not(`update can't run until ${MANIFEST_PATH} records the exact izzy-ds version that set up this repo: restore it from version control`);
}

async function readJson(root: string, rel: string): Promise<{ doc: unknown } | { missing: true } | { problem: string }> {
  let text: string | null;
  try {
    text = await readTextOptional(root, rel);
  } catch (e) {
    return { problem: `${rel} can't be read: ${messageOf(e)}` };
  }
  if (text === null) return { missing: true };
  try {
    return { doc: JSON.parse(text) as unknown };
  } catch (e) {
    return { problem: `${rel} can't be read as JSON: ${messageOf(e)}` };
  }
}

// The kit's hook hosts, by the agent whose hook each holds.
const HOOK_AGENTS: readonly HookAgent[] = ['claude-code', 'codex'];

// `kitHook`: whether some host holds the izzy-ds hook, or can't be read well enough to say it doesn't.
async function hooksArea(root: string, manifest: KitManifest | null, cli: string, packageDir: string, update: UpdateAdvice): Promise<{ items: DoctorItem[]; kitHook: boolean }> {
  const out: DoctorItem[] = [];
  let hosts = 0;
  let kitHook = false;
  for (const agent of HOOK_AGENTS) {
    const host = izzyHookListing(agent).file;
    let text: string | typeof TOO_LARGE;
    try {
      const read = await readTextCapped(root, host, HOOK_HOST_MAX);
      text = read.tooLarge ? TOO_LARGE : read.text;
    } catch (e) {
      if (isMissing(e)) continue;
      hosts++;
      kitHook = true;
      out.push(item('hooks', 'problem', `${host} can't be read: ${messageOf(e)}`));
      continue;
    }
    hosts++;
    // update's own recognition of its handler (review 1 D06); the hook command is a stub in this version, so an ok host is
    // described as configured, never as checking anything
    const state = kitHookState(agent, text, packageDir);
    if (state.kind !== 'missing') kitHook = true;
    if (state.kind === 'unmergeable') out.push(item('hooks', 'problem', `${host}: ${state.why}`));
    else if (state.kind === 'missing') out.push(item('hooks', 'problem', `${host} has no izzy-ds hook; ${update.runs ? `${update.text} to add it again` : update.text}`));
    else if (state.kind === 'wrong-event') {
      out.push(item('hooks', 'problem', `${host}: the izzy-ds hook is under another event than ${izzyHookListing(agent).event}, so it doesn't run after an edit; move it there by hand (update keeps it as the team set it)`));
    } else if (state.kind === 'stale') {
      const fix = state.updateFixes && update.runs ? `${update.text} to set it` : `set it by hand to ${state.command}`;
      out.push(item('hooks', 'problem', `${host}: the izzy-ds hook runs another command than this repo's (an old package folder?); ${fix}`));
    } else out.push(item('hooks', 'ok', `${host} has the izzy-ds hook configured${state.changed.length === 0 ? '' : `, with the team's changes (${state.changed.join(', ')})`}`));
  }
  if (hosts === 0) out.push(item('hooks', 'info', `no agent hook file (${HOOK_HOSTS.join(', ')}): no agent has the izzy-ds hook configured here`));
  // impeccable's own hooks, from its release table, for each agent the manifest records an install for
  const record = manifest?.impeccable;
  const release = record === undefined ? undefined : IMPECCABLE_RELEASES[record.installer];
  if (record !== undefined && release === undefined) {
    out.push(item('hooks', 'info', `impeccable ${record.installer}'s hook files aren't known to this izzy-ds, so they aren't checked`));
  }
  const states = new Map<AgentId, ImpeccableHooks | null>();
  if (release !== undefined) for (const agent of Object.keys(release.hooks) as AgentId[]) states.set(agent, await impeccableHooks(root, agent, release.version));
  // impeccable's own repair writes every agent's file, so it is advised only where the team changed no hook in any of them
  const ownRepair = [...states.values()].every((s) => s?.kind !== 'there' || s.ownRepair);
  for (const agent of Object.keys(record?.bundles ?? {}) as AgentId[]) {
    const state = states.get(agent);
    if (state === undefined || state === null) continue;
    if (state.kind === 'gone') out.push(item('hooks', 'problem', hooksGoneMessage(state.file, agent, cli, packageDir)));
    else if (state.kind === 'unread') {
      const read = await readJson(root, state.file);
      if (!('problem' in read)) out.push(item('hooks', 'problem', `${state.file} doesn't have a hook file's form (or is over 1 MiB), so impeccable's hooks can't be checked in it`));
      // a hook host of the kit's that can't be read is a problem of its own above
      else if (!HOOK_AGENTS.some((a) => izzyHookListing(a).file === state.file)) out.push(item('hooks', 'problem', read.problem));
    } else {
      for (const l of state.edited) out.push(item('hooks', 'info', `${state.file}: impeccable's ${l.event} hook runs another command than impeccable's installer writes; izzy-ds leaves it as the team set it`));
      const script = `${path.posix.dirname(IMPECCABLE_SKILL_FILES[agent])}/scripts/impeccable${printShell() === 'powershell' ? '.cmd' : ''}`;
      for (const l of state.missing) {
        const fix = ownRepair
          ? `to put it back, run ${printedExe(script)} hooks on from the repo's root (it also turns impeccable's hooks on where they were switched off)`
          : `add it there by hand (${hookFields(l)}), as impeccable's own repair (hooks on) would also reset or repeat the hooks the team set`;
        out.push(item('hooks', 'problem', `${state.file} is missing impeccable's ${l.event} hook; ${fix}`));
      }
    }
  }
  return { items: dedupe(out), kitHook };
}

function dedupe(items: DoctorItem[]): DoctorItem[] {
  const seen = new Set<string>();
  return items.filter((i) => {
    const key = JSON.stringify(i);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// Trust only lets the izzy-ds agent hook run, on this machine: with no hook, or in CI, it isn't this project's problem
// (review 2 Y05).
async function trustArea(root: string, env: NodeJS.ProcessEnv, cli: string, packageDir: string, kitHook: boolean): Promise<DoctorItem[]> {
  if (isCI(env)) return [item('trust', 'info', 'not checked in CI: trust is kept per machine, for the agent hooks run on it')];
  if (!kitHook) return [item('trust', 'info', 'not checked: trust lets the izzy-ds agent hook run, and no agent hook file here has it')];
  const advice = `to let the agent hooks run here, run ${cli} trust in a terminal`;
  // trust snapshots the kit installed under packageDir (computeTrustSnapshot), so a kit not there (none, or hoisted to a
  // workspace root, issue #31) is named first (review 1 D15)
  const installed = path.posix.join(packageDir, 'node_modules', 'izzy-ds');
  if (!(await pathExists(path.join(root, ...installed.split('/'))))) {
    // installed above the package folder, inside the checkout (a workspace's hoist): reinstalling would only hoist it
    // again, so say what is there (review 2 Y06)
    for (let dir = packageDir; dir !== '.'; ) {
      dir = path.posix.dirname(dir);
      const above = path.posix.join(dir, 'node_modules', 'izzy-ds');
      if (await pathExists(path.join(root, ...above.split('/')))) {
        return [item('trust', 'problem', `izzy-ds is installed at ${above}, above the package folder, but trust looks for it at ${installed}: this layout (a hoisted install) isn't supported yet (issue #31)`)];
      }
    }
    return [item('trust', 'problem', `izzy-ds isn't installed at ${installed}, where trust looks for it; install the project's dependencies there, then run ${cli} trust in a terminal`)];
  }
  // one verifyTrust call: it hashes the installed kit, about a second on a real project
  const status = await verifyTrust(root, env);
  if (status.trusted) return [item('trust', 'ok', 'this repo is trusted on this machine, so the agent hooks run here')];
  // checkout-relative labels (review 1 D16): verifyTrust names the checkout and its files by their absolute real paths
  const realRoot = await realpath(root).catch(() => root);
  const relabel = (t: string) => t.split(`${realRoot}${path.sep}`).join('').split(realRoot).join('this repo');
  // more than 10 of one kind under one folder are one line, naming the command that lists each (group.ts); what a launch
  // starts now stays on its own line. The command follows `run`, so the CLI prints it for the reader's folder as it does
  // the trust command on the same line (review 2 S2)
  const each = groupTrustReasons(status.reasons, new Set(status.starts));
  const folded = new Set(each.lines.filter((l) => !status.reasons.includes(l)));
  const listed = each.lines.map((l) => (folded.has(l) ? `${l} (to list each, run ${cli} trust --status --all)` : l));
  const reasons = listed.length > 0 ? listed.map(relabel) : ['this repo is not trusted on this machine'];
  // the installed kit changed: trust's own line about where the change came from, before the advice to run it
  if (status.kitChanged === true) return reasons.map((r) => item('trust', 'problem', `${r}. ${KIT_CHANGED} Then, ${advice}`));
  return reasons.map((r) => item('trust', 'problem', `${r}; ${advice}`));
}

const HOME_TAG = /^izzy-ds-home@(.+)$/;
async function homeArea(root: string, config: Config, opts: DoctorOptions, cli: string, git: GitRunner | undefined): Promise<DoctorItem[]> {
  if (config.role !== 'consumer' || config.home === undefined) return [];
  if (opts.offline) return [item('home', 'info', 'not checked (--offline)')];
  const pinned = HOME_TAG.exec(config.home.ref)?.[1];
  if (pinned === undefined || semver.valid(pinned) === null) {
    return [item('home', 'info', `pinned to ${config.home.ref}, which isn't a release tag (izzy-ds-home@<version>), so izzy-ds can't tell whether it is behind`)];
  }
  let commits: Map<string, string>;
  try {
    commits = await listHomeTagCommits(root, config.home.url, git);
  } catch (e) {
    return [item('home', 'problem', `the home's releases can't be listed: ${messageOf(e)}; once the home can be reached, run ${cli} doctor again, or ${cli} doctor --offline to skip this check`)];
  }
  const tags = [...commits.keys()];
  const versions = tags.map((t) => HOME_TAG.exec(t)?.[1]).filter((v): v is string => v !== undefined && semver.valid(v) !== null);
  // current only when the pin is one of the home's tags and no release is newer (review 1 D09); otherwise say which
  const newest = versions.sort(semver.rcompare)[0];
  // each cause has its next step (review 2 Y11); no command of the kit tags a home release
  if (newest === undefined) {
    return [item('home', 'problem', `pinned to ${config.home.ref}, and the home has no release tags (izzy-ds-home@<version>); in the home repository, tag the release izzy-ds-home@<version> and push the tag`)];
  }
  const tag = `izzy-ds-home@${newest}`;
  // the pinned tag names another commit than the one synced (review 2 Y07): plain sync refuses that; --ref takes it
  const now = commits.get(config.home.ref);
  const out: DoctorItem[] = [];
  if (now !== undefined && now !== config.home.commit) {
    out.push(item('home', 'problem', `the home's tag ${config.home.ref} moved since the sync: pinned commit ${config.home.commit}, now ${now}, so plain sync refuses it; find out why it moved, then, to take the new commit on purpose, run ${cli} sync --ref ${config.home.ref}`));
  }
  if (semver.gt(newest, pinned)) {
    out.push(item('home', 'problem', `behind its home: pinned to ${config.home.ref}, and the home has ${tag}; run ${cli} sync --ref ${tag}`));
    return out;
  }
  if (out.length > 0) return out; // a moved tag is there, so nothing below applies
  if (!tags.includes(config.home.ref)) {
    return [item('home', 'problem', `pinned to ${config.home.ref}, which isn't among the home's tags; its newest release is ${tag}; to change the pin to it on purpose, run ${cli} sync --ref ${tag}`)];
  }
  return [item('home', 'ok', `pinned to ${config.home.ref}, the home's newest release`)];
}

async function stylingArea(root: string, config: Config, adapters: readonly Adapter[]): Promise<DoctorItem[]> {
  const out: DoctorItem[] = [];
  for (const adapter of adapters) {
    if (config.platforms[adapter.platform] === undefined) continue;
    if (adapter.scanNotBuilt) {
      out.push(item('styling', 'info', `${adapter.platform}: unsupported styling isn't reported: this version has no ${adapter.platform} scan`));
      continue;
    }
    try {
      const scan = await adapter.scan(root);
      for (const u of scan.unsupported) out.push(item('styling', 'info', `${adapter.platform}: ${u}${u.includes(' ') ? '' : " isn't checked by izzy-ds in this version"}`)); // a name, or already a sentence (ScanSection)
    } catch (e) {
      out.push(item('styling', 'problem', `${adapter.platform}: the scan for unsupported styling failed: ${messageOf(e)}`));
    }
  }
  return out;
}

// What each configured platform's adapter reads in the project's own files that its generated code or checks need
// (Adapter.setupNotes: files only, no build). One that throws is that platform's problem, and the others still report.
// `problems` counts each platform's, for its readiness.
async function setupArea(root: string, config: Config, adapters: readonly Adapter[], problems: Map<Scope, number>): Promise<DoctorItem[]> {
  const out: DoctorItem[] = [];
  for (const adapter of adapters) {
    if (config.platforms[adapter.platform] === undefined || adapter.setupNotes === undefined) continue;
    const from = out.length;
    try {
      append(out, (await adapter.setupNotes(root, config)).map((n) => item('platforms', n.status, `${adapter.platform}: ${n.message}`)));
    } catch (e) {
      out.push(item('platforms', 'problem', `${adapter.platform}: what its project files must hold couldn't be checked: ${messageOf(e)}`));
    }
    problems.set(adapter.platform, out.slice(from).filter((i) => i.status === 'problem').length);
  }
  return out;
}

function readinessArea(config: Config, report: CheckReport, setupProblems: ReadonlyMap<Scope, number>, baselineExists: boolean, rendered: boolean, env: NodeJS.ProcessEnv, cli: string): DoctorItem[] {
  return readiness(config, report, baselineExists, rendered ? report : null, env).map((r) => {
    if (r.next === null) return item('readiness', 'info', `${r.scope}: at ${r.level}, the highest level`);
    const move = `${r.scope}: ${r.level} → ${r.next}`;
    const setup = setupProblems.get(r.scope) ?? 0;
    if (r.ready && setup === 0) return item('readiness', 'info', `${move} ready`);
    // what this run left out, and the one command that settles all of it
    const left = report.results.filter((u) => u.scope === r.scope && leftOut(u)).length + (!rendered && r.blockers.includes(RENDERED_NOT_RUN) ? 2 : 0);
    const settle = left === 0 ? '' : `run ${cli} doctor --rendered to run ${left === 1 ? 'it' : 'them'}`;
    return item('readiness', 'info', withHint(`${move} not ready: ${[...(setup === 0 ? [] : [`${setup} setup problem${setup === 1 ? '' : 's'} (see platforms)`]), ...r.blockers].join('; ')}`, settle));
  });
}

// What is pending, as the planners classify it (the journal, this user's per-user record, the staging folders), with the way
// out the engine names for it; null when nothing is. The kit area reports it, and update can't run before it is settled.
async function planningBlocked(root: string, env: NodeJS.ProcessEnv, cli: string, pkgRoot: string | undefined): Promise<string | null> {
  try {
    const pending = await pendingRefusal(root, env, cli, pkgRoot);
    if (pending !== null) return pending.message;
    // a journal that doesn't load is no "nothing pending" (review 2 Y03). A system error names the file by its absolute
    // path, so only its code is kept
    const unread = await journalRefusal(root, cli, pkgRoot);
    if (unread === null) return null;
    return unread instanceof PlanError ? unread.message : `${JOURNAL_PATH} can't be read (${(unread as NodeJS.ErrnoException).code ?? 'error'})`;
  } catch (e) {
    return `what is pending can't be read: ${messageOf(e)}`;
  }
}

async function kitArea(root: string, manifest: KitManifest | null, manifestProblem: string | null, cli: string, update: UpdateAdvice, blocked: string | null): Promise<DoctorItem[]> {
  const out: DoctorItem[] = [];
  if (manifestProblem !== null) out.push(item('kit', 'problem', manifestProblem));
  else if (manifest === null) out.push(item('kit', 'problem', `no izzy-ds manifest (${MANIFEST_PATH}): izzy-ds hasn't set up this repo; run ${cli} init`));
  else {
    for (const [p, entry] of Object.entries(manifest.files).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
      try {
        // the kit's by the ownership rules apply uses (review 1 D17): no link on its folders (the documented agent-folder
        // links excepted), the leaf a file, never a link; its digest from a bounded read
        if (!(await kitPathTrusted(root, p))) {
          out.push(item('kit', 'problem', `${p}: ${KIT_THROUGH_LINK_WHY}`));
          continue;
        }
        if ((await lstat(path.join(await resolveInside(root, '.'), ...p.split('/'))).catch(() => null))?.isSymbolicLink()) {
          out.push(item('kit', 'problem', `${p} is a link; izzy-ds set it up as a file, and apply refuses a link there`));
          continue;
        }
        const { bytes, tooLarge } = await readBytesStable(root, p, KIT_FILE_MAX);
        // issue #207: a file that holds what izzy-ds writes now reads the same as an edited one here, since doctor renders no
        // kit file; update tells them apart, so it is named wherever it can run. It records or replaces the file, reports a
        // conflict, or, for one this version no longer produces, leaves it with a note
        if (tooLarge || sha256(bytes) !== entry.digest) {
          out.push(item('kit', 'problem', `${p} modified locally${update.runs ? `; ${update.text}: it shows whether izzy-ds can take the file as its own again; one that update leaves as it is needs a look by hand` : ''}`));
        }
      } catch (e) {
        out.push(item('kit', 'problem', isMissing(e) ? `${p} is missing (izzy-ds set it up)` : `${p} can't be read: ${messageOf(e)}`));
      }
    }
  }
  if (blocked !== null) out.push(item('kit', 'problem', blocked));
  if (out.length === 0) out.push(item('kit', 'ok', 'every kit file is as izzy-ds set it up, and no apply is pending'));
  return out;
}

async function productArea(root: string, config: Config, update: UpdateAdvice): Promise<DoctorItem[]> {
  const fix = update.text;
  if (config.role === 'consumer') return []; // its PRODUCT.md is the home's copy, which sync verifies
  let text: string | null;
  try {
    text = await readTextOptional(root, PRODUCT_PATH);
  } catch (e) {
    return [item('product', 'problem', `${PRODUCT_PATH} can't be read: ${messageOf(e)}`)];
  }
  if (text === null) return [item('product', 'problem', `there is no ${PRODUCT_PATH}; ${fix}`)];
  let found;
  try {
    found = findBlock(text, PRODUCT_PATH, PRODUCT_FACTS_MARKER);
  } catch (e) {
    return [item('product', 'problem', `${PRODUCT_PATH}'s product-facts block can't be read: ${messageOf(e)}`)];
  }
  if (found === null) return [item('product', 'problem', `${PRODUCT_PATH} has no product-facts block; ${fix}`)];
  if (found.content !== productFactsBlock(config)) return [item('product', 'problem', `${PRODUCT_PATH}'s product facts don't match .izzy-ds/config.json; ${fix}`)];
  return [item('product', 'ok', `${PRODUCT_PATH}'s product facts match .izzy-ds/config.json`)];
}

// ---------------------------------------------------------------------------------------------------------------------

// "A baseline exists" is a baseline that loads (review 1 D11): a file at its path that parses, never a folder there.
const baselineLoaded = async (root: string): Promise<boolean> =>
  (await pathExists(path.join(root, ...BASELINE_PATH.split('/')))) && (await loadBaseline(root).then(() => true, () => false));

const configText = (e: unknown): string => {
  if (e instanceof ConfigError) {
    if (e.field === FILE_FIELD) return e.message;
    const prefix = `${e.field}: `;
    return `config error at ${e.field}: ${e.message.startsWith(prefix) ? e.message.slice(prefix.length) : e.message}`;
  }
  const field = (e as { field?: unknown }).field;
  return typeof field === 'string' && e instanceof Error && e.name === 'BaselineError' ? `baseline error at ${field}: ${e.message}` : messageOf(e);
};

/** Every area's items, in DOCTOR_AREAS order, with the config read and whether runCheck threw (the CLI's exit code 2). */
export async function diagnose(root: string, opts: DoctorOptions, deps: DoctorDeps): Promise<Diagnosis> {
  const env = deps.env ?? process.env;
  const items: DoctorItem[] = [];
  const guard = async (area: DoctorArea, f: () => Promise<DoctorItem[]> | DoctorItem[]) => {
    try {
      append(items, await f());
    } catch (e) {
      items.push(item(area, 'problem', `${area} couldn't be checked: ${messageOf(e)}`));
    }
  };

  let config: Config | null = null;
  try {
    config = await loadConfig(root);
  } catch {
    // runCheck reads it again and throws the same error, which the outputs area reports once
  }
  // a packageDir the lifecycle rules refuse is a problem of its own, and no advised command is built from it (review 1 D07)
  let packageDir = config?.packageDir ?? '.';
  let packageDirProblem: string | null = null;
  try {
    assertPackageDir(packageDir, CONFIG_PATH);
  } catch (e) {
    packageDirProblem = messageOf(e);
    packageDir = '.';
  }
  let cli: string;
  try {
    cli = await cliCommand(root, packageDir, deps.pkgRoot);
  } catch {
    cli = `npx izzy-ds@${kitVersion(deps.pkgRoot)}`;
  }

  let report: CheckReport | null = null;
  let checkFailed = false;
  const stages: Stage[] = ['freshness', 'spec', 'source', ...(opts.rendered ? (['rendered'] as Stage[]) : [])];
  try {
    report = await (deps.runCheck ?? runCheck)({ root, tier: 'pr', scope: { all: true }, stages }, { readOnly: true, ...(opts.rendered ? { builds: true } : {}), env });
  } catch (e) {
    checkFailed = true;
    items.push(item('outputs', 'problem', `the check could not run: ${configText(e)}`));
  }
  const unstarted = report === null ? undefined : checkDidNotRun(report);
  if (unstarted !== undefined) {
    checkFailed = true;
    report = null;
    items.push(item('outputs', 'problem', `the check could not run: ${unstarted.detail ?? 'error'}`));
  }
  if (report !== null) append(items, checkAreas(report, opts.rendered, cli));
  else for (const a of CHECK_AREAS) if (a !== 'outputs') items.push(item(a, 'info', NOT_CHECKED));
  if (config === null) for (const a of CONFIG_AREAS) items.push(item(a, 'info', CONFIG_UNREAD));

  const { manifest, problem: manifestProblem } = await readManifest(root);
  if (config !== null) {
    const c = config;
    await guard('tokens', () => tokensArea(root, c, cli));
  }
  const blocked = await planningBlocked(root, env, cli, deps.pkgRoot);
  const usable = config === null ? 'unread' : packageDirProblem !== null ? 'bad-package-dir' : 'ok';
  const update = updateAdvice(manifest, manifestProblem, usable, blocked, kitVersion(deps.pkgRoot), cli);
  if (manifest !== null) await guard('versions', () => versionsArea(root, manifest, cli, packageDir, deps.pkgRoot, update));
  let kitHook = true; // unknown until the hooks area says otherwise: trust is then checked
  await guard('hooks', async () => {
    const hooks = await hooksArea(root, manifest, cli, packageDir, update);
    kitHook = hooks.kitHook;
    return hooks.items;
  });
  await guard('trust', () => trustArea(root, env, cli, packageDir, kitHook));
  if (config !== null) {
    const c = config;
    await guard('home', () => homeArea(root, c, opts, cli, deps.git));
    const setupProblems = new Map<Scope, number>();
    await guard('platforms', () => setupArea(root, c, deps.adapters, setupProblems));
    await guard('styling', () => stylingArea(root, c, deps.adapters));
    if (report !== null) {
      const r = report;
      await guard('readiness', async () => readinessArea(c, r, setupProblems, await baselineLoaded(root), opts.rendered, env, cli));
    }
  }
  await guard('kit', () => kitArea(root, manifest, manifestProblem, cli, update, blocked));
  if (config !== null) {
    const c = config;
    await guard('product', () => productArea(root, c, update));
  }

  if (packageDirProblem !== null) items.push(item('kit', 'problem', packageDirProblem));
  const order = (a: DoctorArea) => DOCTOR_AREAS.indexOf(a);
  items.sort((a, b) => order(a.area) - order(b.area)); // stable: each area keeps its own order
  return { items, config, packageDir, checkFailed, leftOut: report === null ? 0 : report.results.filter(leftOut).length };
}

/** Every area's items (spec §9.5). Read-only. */
export async function runDoctor(root: string, opts: DoctorOptions, deps: DoctorDeps): Promise<DoctorItem[]> {
  return (await diagnose(root, opts, deps)).items;
}
