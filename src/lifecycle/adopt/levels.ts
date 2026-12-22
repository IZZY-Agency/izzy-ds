// `izzy-ds adopt --level <scope>=<level> --reason "<who>: <why>"` (Plan 3 Tasks 13 and 23, spec §7.1, §9.2): the plan
// that changes one level in .izzy-ds/config.json and records why in its `levelChanges`. One `integrate` on the config,
// cut into the text as it is (sync's pin step does the same), so every other byte of the team's config stays. When the
// scope is ios, the kit's SwiftLint config follows the level (Plan 5 Task 10 step 3): the ios adapter's install steps
// are asked with the new level, and only their kit `create` of .izzy-ds/ios/swiftlint.yml is kept; finalizePlan keeps
// it as a replacement while the file is the kit's own (its manifest digest), drops it when unchanged and reports a
// hand-edited one as a conflict.
//
// A raise takes one step, and only when doctor's `readiness` calls the scope ready: judged on a check without the rendered
// stage (izzy-ds writes nothing; the build a source check needs may run and write its output, so that no level is given
// on work nobody looked at: issue #172) and, for a platform's move to strict, on the last full report (LAST_REPORT_PATH) for its rendered
// units. Nothing ties that report to the present tree. It must be this version's report of a whole check; its findings
// are judged against the baseline as it loads now, and its CI-only units by this run's environment. One committed to
// git, reached through a link, or read in CI without IZZY_DS_TRUST_CACHE=1 is no evidence (spec §7.1). A raise to
// strict empties the scope's gaps, which a config at strict can't hold.
import { lstat } from 'node:fs/promises';
import path from 'node:path';
import { adapters as registeredAdapters } from '../../adapters/index.js';
import type { Adapter } from '../../core/adapter.js';
import { CONFIG_PATH, ConfigError, parseConfig, type Config, type LevelChange } from '../../core/config.js';
import { readTextCapped, readTextSafe, sha256 } from '../../core/safe-fs.js';
import type { Level, Platform, Scope } from '../../core/types.js';
import { BASELINE_PATH, BaselineError, REASON, parseBaseline, type Baseline, type FingerprintedFinding } from '../../check/baseline.js';
import { TRUST_CACHE_ENV, mayReadCache } from '../../check/cache.js';
import { trackedCacheFiles, trackedUnder } from '../../check/git.js';
import { parseStoredReport, type CheckReport, type JudgedReport } from '../../check/report.js';
import { ALL_STAGES, LAST_REPORT_PATH, runCheck } from '../../check/run.js';
import { RENDERED_NOT_RUN, readiness } from '../doctor.js';
import { codeOf, isMissing, pathExists } from '../errno.js';
import { readJsonSpans, type JsonSpan } from '../json.js';
import { cliCommand } from '../package.js';
import { assertPlanningAllowed, finalizePlan } from '../plan/finalize.js';
import { PlanError, type ApplyStep, type Plan } from '../plan/types.js';
import { printShell, printedWord, type PrintShell } from '../shell.js';
import { packageInfo } from '../wire/wire.js';
import { plannedContents } from '../setup.js';
import { setupLine } from './phases.js';

export const SWIFTLINT_CONFIG_PATH = '.izzy-ds/ios/swiftlint.yml';
export const LEVELS: readonly Level[] = ['observe', 'baseline', 'strict'];
export const SCOPES: readonly Scope[] = ['core', 'web', 'ios', 'android'];
// a config is a few kilobytes; one past this is refused rather than read whole
export const MAX_CONFIG_BYTES = 1024 * 1024;

export interface LevelChangeDeps {
  runCheck?: typeof runCheck; // the readiness gate's check run, always read-only
  pkgRoot?: string;
  adapters?: readonly Adapter[]; // default: the registered ones
  env?: NodeJS.ProcessEnv; // locates the per-user folder for finalizePlan's gates; default process.env
  createdAt?: string; // the planning run's time (the CLI's planningTime); default now
}

export const where = (scope: Scope) => (scope === 'core' ? 'core' : `platforms.${scope}`);

// the object member `key` of `span`, or undefined
const memberOf = (span: JsonSpan | undefined, key: string) => (span?.kind === 'object' ? span.members.find((m) => m.key === key) : undefined);

// `value` as JSON at the indent of the line holding `at`, one level deeper for each nested line
function rendered(text: string, at: number, value: unknown, extra = ''): string {
  const lineStart = text.lastIndexOf('\n', at - 1) + 1;
  const indent = /^[ \t]*/.exec(text.slice(lineStart))![0] + extra;
  return JSON.stringify(value, null, 2).split('\n').join(`${eolOf(text)}${indent}`);
}

// the document's own line ending (review 1 B15), as json-edit's styleOf reads it
const eolOf = (text: string): string => (text.includes('\r\n') ? '\r\n' : '\n');

/**
 * The config text with `scope`'s level set to `to` and `entry` appended to levelChanges (with `emptyGaps`, its gaps set
 * to [] too), every other byte kept.
 */
export function changedText(text: string, scope: Scope, to: Level, entry: LevelChange, emptyGaps = false): string {
  const read = readJsonSpans(text);
  if (!read.ok || read.tree.kind !== 'object') throw new PlanError('invalid', `${CONFIG_PATH} isn't a JSON object izzy-ds can edit${read.ok ? '' : ` (${read.reason})`}`);
  const tree = read.tree;
  const holder = scope === 'core' ? memberOf(tree, 'core') : memberOf(memberOf(tree, 'platforms')?.value, scope);
  const level = memberOf(holder?.value, 'level');
  if (level === undefined) throw new PlanError('invalid', `${CONFIG_PATH} has no ${where(scope)}.level to change`);
  const edits: { start: number; end: number; text: string }[] = [{ start: level.value.start, end: level.value.end, text: JSON.stringify(to) }];
  const gaps = emptyGaps ? memberOf(holder?.value, 'gaps') : undefined;
  if (gaps !== undefined) edits.push({ start: gaps.value.start, end: gaps.value.end, text: '[]' });
  const changes = memberOf(tree, 'levelChanges');
  if (changes !== undefined) {
    const list = changes.value;
    if (list.kind !== 'array') throw new PlanError('invalid', `${CONFIG_PATH}: levelChanges isn't a list`);
    const last = list.items.at(-1);
    if (last === undefined) edits.push({ start: list.start, end: list.end, text: rendered(text, changes.start, [entry]) });
    else edits.push({ start: last.end, end: last.end, text: `,${eolOf(text)}${/^[ \t]*/.exec(text.slice(text.lastIndexOf('\n', last.start - 1) + 1))![0]}${rendered(text, last.start, entry)}` });
  } else {
    const last = tree.members.at(-1)!; // a config has members: parseConfig loaded it
    const lineStart = text.lastIndexOf('\n', last.start - 1) + 1;
    const indent = /^[ \t]*/.exec(text.slice(lineStart))![0];
    edits.push({ start: last.value.end, end: last.value.end, text: `,${eolOf(text)}${indent}"levelChanges": ${rendered(text, last.start, [entry])}` });
  }
  let after = text;
  for (const e of edits.sort((a, b) => b.start - a.start)) after = after.slice(0, e.start) + e.text + after.slice(e.end);
  return after;
}

/** `text` after an edit, loaded: a change that would leave a config izzy-ds can't load is refused. */
export function loadedAfter(text: string): Config {
  try {
    return parseConfig(text);
  } catch (e) {
    if (e instanceof ConfigError) throw new PlanError('invalid', `the level change would leave a config izzy-ds can't load: ${e.message}`);
    throw e;
  }
}

/** The config a level is changed in: its text as it is, and what it loads as. PlanError when it can't be edited. */
export async function readLevelConfig(root: string, pkgRoot: string | undefined): Promise<{ text: string; config: Config }> {
  let text: string;
  try {
    const read = await readTextCapped(root, CONFIG_PATH, MAX_CONFIG_BYTES);
    if (read.tooLarge) throw new PlanError('invalid', `${CONFIG_PATH} is larger than ${MAX_CONFIG_BYTES} bytes; izzy-ds doesn't edit it`);
    text = read.text;
  } catch (e) {
    if (!isMissing(e)) throw e;
    const cli = await cliCommand(root, '.', pkgRoot);
    throw new PlanError('invalid', `${CONFIG_PATH} is missing: a level is changed in a project izzy-ds is set up in; plan the setup first: run ${cli} adopt --wire and apply its plan, then ${setupLine(cli, 'import')} (in a consumer, ${setupLine(cli, 'home')})`);
  }
  try {
    return { text, config: parseConfig(text) };
  } catch (e) {
    if (e instanceof ConfigError) throw new PlanError('invalid', `${CONFIG_PATH}: ${e.message}`);
    throw e;
  }
}

/** A reason as every level change records it: `<who decided>: <why>` (Plan 2's REASON). */
export function assertReason(reason: string): void {
  if (!REASON.test(reason)) throw new PlanError('invalid', `--reason must say who decided and why, as "<who>: <why>" (got ${JSON.stringify(reason)})`);
}

const REPORT_PARTS = LAST_REPORT_PATH.split('/');

// the first of .izzy-ds, .izzy-ds/cache and the report that is a symlink (an lstat: seen, not followed)
// (one that can't be inspected is `unreadable`, with the folder that refused: review 1 B14)
async function linkedOnTheWay(root: string): Promise<{ linked: string | null; there: boolean; unreadable?: { path: string; code: string } }> {
  for (let i = 1; i <= REPORT_PARTS.length; i++) {
    try {
      if ((await lstat(path.join(root, ...REPORT_PARTS.slice(0, i)))).isSymbolicLink()) return { linked: REPORT_PARTS.slice(0, i).join('/'), there: true };
    } catch (e) {
      if (isMissing(e)) return { linked: null, there: false };
      const code = codeOf(e);
      if (code === undefined) throw e;
      return { linked: null, there: true, unreadable: { path: REPORT_PARTS.slice(0, Math.max(1, i - 1)).join('/'), code } };
    }
  }
  return { linked: null, there: true };
}

// git's command to untrack a folder of the checkout `dir`, whatever folder it is run from, with a literal pathspec
export const untrack = (dir: string, pathspec: string, shell: PrintShell = printShell()): string =>
  `git -C ${printedWord(dir, shell)} --literal-pathspecs rm -r --cached -- ${printedWord(pathspec, shell)}`;

// the report with its findings judged against the baseline as it loads now (review 1 B02): what the report itself
// counted as new or baselined is the past
function judgedNow(report: JudgedReport, baseline: Baseline | null): JudgedReport {
  const held = new Set(baseline?.entries.map((e) => e.id));
  const findings = report.results.flatMap((r) => r.findings);
  return { ...report, evaluation: { newFindings: findings.filter((f) => !held.has((f as FingerprintedFinding).id)), observed: [] } };
}

/**
 * The last full report as the rendered evidence of a raise to strict: `report` is null when it is absent, unreadable,
 * not this version's report or not of a whole check (every stage, the whole repository); also when this environment
 * reads no cache (CI, untrusted) or it could have come from the repository (committed to git, or reached through a
 * link), and then `refused` says why and what to do.
 */
async function lastReport(root: string, env: NodeJS.ProcessEnv, cli: string): Promise<{ report: JudgedReport | null; refused: string | null }> {
  const none = { report: null, refused: null };
  const refuse = (why: string) => ({ report: null, refused: `${LAST_REPORT_PATH} isn't taken as evidence: ${why}` });
  const { linked, there, unreadable } = await linkedOnTheWay(root);
  if (linked !== null) return refuse(`${linked} is a link, and izzy-ds reads its cache only from real files and folders. Delete the link`);
  if (unreadable !== undefined) return refuse(`${unreadable.path} can't be read (${unreadable.code}). Fix its permissions, then run ${cli} check over the whole repository`);
  if (!there) return none;
  if (!mayReadCache(env)) return refuse(`this is a CI job, which reads no restored cache. Run ${cli} check over the whole repository in this job, then plan the raise with ${TRUST_CACHE_ENV} set to 1`);
  const tracked = (await trackedCacheFiles(root))?.[0];
  if (tracked !== undefined) {
    const folder = /^(.*?\.izzy-ds\/cache)\//i.exec(tracked)?.[1] ?? '.izzy-ds/cache';
    return refuse(`files under .izzy-ds/cache are committed to git (${tracked}), so the report could be anyone's. Remove them from the index with ${untrack(root, folder)}, keep that folder ignored, commit, then run ${cli} check over the whole repository again`);
  }
  // .izzy-ds can be a repository of its own, which the outer index lists as one gitlink (review 1 B07)
  const cacheDir = path.join(root, ...REPORT_PARTS.slice(0, 2));
  const inner = (await trackedUnder(cacheDir))?.[0];
  if (inner !== undefined) {
    return refuse(`files under .izzy-ds/cache are committed to git (${inner}), so the report could be anyone's. Remove them from the index with ${untrack(cacheDir, '.')}, keep that folder ignored, commit, then run ${cli} check over the whole repository again`);
  }
  let report: JudgedReport | null;
  try {
    report = parseStoredReport(await readTextSafe(root, LAST_REPORT_PATH));
  } catch {
    return none;
  }
  const whole = report !== null && report.tier !== 'edit' && report.scope.all === true && ALL_STAGES.every((s) => report.stages.includes(s));
  return whole ? { report, refused: null } : none;
}

export type BaselineState = { state: 'absent' } | { state: 'loads'; baseline: Baseline; text: string } | { state: 'broken'; why: string };

/**
 * What is at the baseline's path, read here rather than inferred from the check's report: nothing, a file that loads
 * ("a baseline exists", as doctor judges it), or something that is there and doesn't load (a folder, a link to nothing,
 * an unreadable or malformed file). `why` holds no absolute path.
 */
export async function baselineState(root: string): Promise<BaselineState> {
  if (!(await pathExists(path.join(root, ...BASELINE_PATH.split('/'))))) return { state: 'absent' };
  try {
    const text = await readTextSafe(root, BASELINE_PATH);
    return { state: 'loads', baseline: parseBaseline(text), text };
  } catch (e) {
    const code = codeOf(e);
    return { state: 'broken', why: e instanceof BaselineError ? `${e.field}: ${e.message}` : code || 'it is not a regular file inside the repository' };
  }
}

/** The refusal of a baseline that is there and doesn't load. */
export const brokenBaseline = (why: string, cli: string) => new PlanError('invalid', `${BASELINE_PATH} is there but doesn't load (${why}). Fix it first, then run ${cli} check`);

// the commands that take a scope from its blockers to a raise, in order
function nextSteps(cli: string, scope: Scope, to: Level, blockers: readonly string[]): string {
  if (blockers.some((b) => b.startsWith('no baseline ('))) {
    return `run ${cli} adopt --baseline --reason "<who>: <why>" and apply its plan (it records the findings and moves every scope at observe to baseline)`;
  }
  const steps: string[] = [];
  if (blockers.some((b) => b.startsWith('error: ') || / failing units?$/.test(b))) {
    // no way to strict goes through accepting more: the design's baseline is to empty there (spec §9.2 step 5)
    const accept = to === 'strict' ? '' : ` (a finding can instead be accepted with ${cli} check --accept <id> --reason "<who>: <why>")`;
    steps.push(`run ${cli} check to list what fails and fix it${accept}`);
  }
  if (blockers.some((b) => b.startsWith('not-run: '))) {
    steps.push(`make each unit that did not run able to run${to === 'strict' ? ' (strict takes no gaps)' : `, or list it with its reason in ${where(scope)}.gaps`}`);
  }
  if (to === 'strict' && scope !== 'core') {
    steps.push(`run ${cli} check over the whole repository (without --files or --changed), which runs the rendered checks and keeps the report adopt reads`);
  }
  steps.push(`run ${cli} adopt --level ${scope}=${to} --reason "<who>: <why>" again`);
  // each later step starts with "then" (the joiner itself holds no word: test/check/hints.test.ts reads a string that
  // starts with "; " and a word as a hint glued on by hand)
  return steps.map((step, i) => (i === 0 ? step : `then ${step}`)).join('; ');
}

// The readiness gate of a raise (spec §9.2 step 5): throws PlanError listing the blockers unless doctor's readiness
// calls the scope ready. The check writes no cache and no last report; the project's builds may run. Returns the plan's notes: on the way to strict, the
// baselined findings that go on passing there (the design says strict once the baseline is empty; the plan's rule lets
// them through, so the reader is told). `read` is what the plan binds, as digests (null: absent): the baseline. The last
// report can't be bound: apply backs up every bound file, and no state path under .izzy-ds/cache may be one.
async function assertReady(root: string, config: Config, scope: Scope, to: Level, deps: LevelChangeDeps): Promise<{ notes: string[]; read: Record<string, string | null> }> {
  const env = deps.env ?? process.env;
  const cli = await cliCommand(root, config.packageDir, deps.pkgRoot);
  const recorded = await baselineState(root);
  if (recorded.state === 'broken') throw brokenBaseline(recorded.why, cli);
  let report: CheckReport;
  try {
    report = await (deps.runCheck ?? runCheck)({ root, tier: 'pr', scope: { all: true }, stages: ['freshness', 'spec', 'source'] }, { readOnly: true, builds: true, env });
  } catch (e) {
    if (e instanceof BaselineError) throw brokenBaseline(`${e.field}: ${e.message}`, cli);
    throw e;
  }
  const evidence = to === 'strict' && scope !== 'core' ? await lastReport(root, env, cli) : { report: null, refused: null };
  const read: Record<string, string | null> = { [BASELINE_PATH]: recorded.state === 'loads' ? sha256(recorded.text) : null };
  const rendered = evidence.report === null ? null : judgedNow(evidence.report, recorded.state === 'loads' ? recorded.baseline : null);
  const found = readiness(config, report, recorded.state === 'loads', rendered, env).find((r) => r.scope === scope)!;
  if (found.ready) {
    if (to !== 'strict') return { notes: [], read };
    // ready for strict means no finding of these units is unbaselined: every one left is baselined
    const units = [
      ...report.results.filter((r) => r.stage !== 'rendered'),
      ...(rendered?.results.filter((r) => r.stage === 'rendered') ?? []),
    ];
    const kept = units.filter((r) => r.scope === scope).reduce((n, r) => n + r.findings.length, 0);
    if (kept === 0) return { notes: [], read };
    const note = `${scope} keeps ${kept} baselined ${kept === 1 ? 'finding, which does' : 'findings, which do'} not fail at strict either. Strict is meant for a scope whose baseline is empty, and this raise does not require that: fix what the baseline holds, then run ${cli} check --update-baseline`;
    return { notes: [note], read };
  }
  const refused = evidence.refused !== null && found.blockers.includes(RENDERED_NOT_RUN) ? ` ${evidence.refused}.` : '';
  throw new PlanError('invalid', `${scope} isn't ready for ${to}: ${found.blockers.join('; ')}.${refused} Next: ${nextSteps(cli, scope, to, found.blockers)}`);
}

/**
 * The plan for one level change (see the header). A same-level change gives an empty plan; a raise of two steps, and a
 * raise of a scope that isn't ready, throw PlanError('invalid'); so does a reason that isn't `<who decided>: <why>`,
 * naming --reason, before any check runs.
 */
export async function planLevelChange(
  root: string,
  change: { scope: Scope; to: Level; reason: string; date: string },
  deps: LevelChangeDeps = {},
): Promise<Plan> {
  assertReason(change.reason);
  const { text, config } = await readLevelConfig(root, deps.pkgRoot);
  const holder = change.scope === 'core' ? config.core : config.platforms[change.scope as Platform];
  if (holder === undefined) throw new PlanError('invalid', `${CONFIG_PATH} doesn't set up ${change.scope}, so it has no level to change`);
  const from = holder.level;
  const draft = { command: 'adopt' as const, phase: 'level', createdAt: deps.createdAt ?? new Date().toISOString(), packageDir: config.packageDir };
  if (from === change.to) return finalizePlan(root, { ...draft, steps: [] }, deps.pkgRoot, deps.env);
  const raising = LEVELS.indexOf(change.to) > LEVELS.indexOf(from);
  let gate: Awaited<ReturnType<typeof assertReady>> = { notes: [], read: {} };
  if (raising) {
    const next = LEVELS[LEVELS.indexOf(from) + 1]!;
    if (change.to !== next) throw new PlanError('invalid', `raise one level at a time: ${change.scope} is ${from}, next is ${next}`);
    // before the gate runs the project's tools
    await assertPlanningAllowed(root, deps.env ?? process.env, () => cliCommand(root, config.packageDir, deps.pkgRoot));
    gate = await assertReady(root, config, change.scope, change.to, deps);
  }

  const entry: LevelChange = { scope: change.scope, from, to: change.to, reason: change.reason, date: change.date };
  const dropped = change.to === 'strict' ? holder.gaps : [];
  const after = changedText(text, change.scope, change.to, entry, dropped.length > 0);
  const next = loadedAfter(after);
  const gaps = dropped.length > 0 ? `, and empty ${where(change.scope)}.gaps (strict takes none)` : '';
  const steps: ApplyStep[] = [
    { kind: 'integrate', path: CONFIG_PATH, before: text, after, description: `${raising ? 'raise' : 'lower'} ${where(change.scope)}.level from ${from} to ${change.to}${gaps} (${change.reason})` },
  ];
  const notes = [...gate.notes, ...(dropped.length > 0 ? [`${where(change.scope)}.gaps is emptied, because strict takes no gaps. Removed: ${dropped.map((g) => `${g.unit} (${g.reason})`).join(', ')}`] : [])];
  if (change.scope === 'ios') {
    const ios = (deps.adapters ?? registeredAdapters).find((a) => a.platform === 'ios');
    // no ios adapter registered (before Plan 5): the config step alone; the kit file, if any, follows on the next update
    if (ios !== undefined) {
      const { pm } = await packageInfo(root, config.packageDir);
      const planned = await ios.installSteps({ root, config: next, mode: 'adopt', only: [SWIFTLINT_CONFIG_PATH], packageManager: pm, plannedFiles: await plannedContents(root, steps) });
      for (const s of planned) if (s.kind === 'create' && s.path === SWIFTLINT_CONFIG_PATH) steps.push(s);
    }
  }
  // apply refuses the plan once the baseline the decision read has changed (review 1 B01)
  const plan = await finalizePlan(root, { ...draft, steps, notes, reads: Object.keys(gate.read) }, deps.pkgRoot, deps.env);
  const moved = Object.keys(gate.read).find((p) => plan.base[p] !== gate.read[p]);
  if (moved !== undefined) throw new PlanError('invalid', `${moved} changed while the raise was planned; plan it again`);
  return plan;
}
