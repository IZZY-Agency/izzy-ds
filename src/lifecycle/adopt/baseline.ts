// `izzy-ds adopt --baseline --reason "<who>: <why>"` (Plan 3 Task 23, spec §7.1, §9.2 step 3): the plan that records
// the findings of today's tree as the baseline and moves every scope at observe to baseline. One project `create` of
// .izzy-ds/baseline.json and one `integrate` on the config. The check runs with izzy-ds writing nothing (no cache, no last
// report) and the project's builds allowed (issue #172): a baseline without the findings of a check that needs one (Android
// Lint, the iOS String Catalog gate, the rendered stage) would fail on them in the next check. Such a build writes its
// output, and izzy-ds its run folders under .izzy-ds/cache/.
//
// Only the findings of the scopes the plan moves are recorded: the reason given is for adopting those scopes, so a
// scope already past observe keeps failing on what it fails on, and a note says how many that is. A finding's scope must
// be its unit's, which is what the unit's level judges. A baseline that exists is never replaced: after the first one,
// findings enter it one at a time (`check --accept`) and leave it by pruning (`check --update-baseline`).
import { BASELINE_PATH, BaselineError, parseBaseline, serializeBaseline, withAccepted, type FingerprintedFinding } from '../../check/baseline.js';
import type { CheckReport } from '../../check/report.js';
import { runCheck } from '../../check/run.js';
import { CONFIG_PATH, policiesOf, type Config, type LevelChange } from '../../core/config.js';
import { isCI } from '../../core/env.js';
import { evaluate } from '../../core/outcomes.js';
import type { Scope } from '../../core/types.js';
import { cliCommand } from '../package.js';
import { assertPlanningAllowed, finalizePlan } from '../plan/finalize.js';
import { PlanError, type ApplyStep, type Plan } from '../plan/types.js';
import { SCOPES, assertReason, baselineState, brokenBaseline, changedText, loadedAfter, readLevelConfig, where } from './levels.js';

export interface BaselinePlanDeps {
  runCheck?: typeof runCheck; // always run with readOnly and builds
  pkgRoot?: string;
  env?: NodeJS.ProcessEnv; // for the check, and to locate the per-user folder; default process.env
  createdAt?: string; // the planning run's time (the CLI's planningTime); default now
}

const levelOf = (config: Config, scope: Scope) => (scope === 'core' ? config.core.level : config.platforms[scope]?.level);

// the scopes the baseline is for: those at observe, in the order the config names them. None: refused before any check.
function observed(config: Config, cli: string): Scope[] {
  const scopes = SCOPES.filter((s) => levelOf(config, s) === 'observe');
  if (scopes.length > 0) return scopes;
  throw new PlanError(
    'invalid',
    `no scope is at observe: adopt --baseline records the findings of the scopes at observe and moves them to baseline. To accept one finding of a scope past observe, run ${cli} check, then ${cli} check --accept <id> --reason "<who>: <why>"`,
  );
}

const again = (cli: string) => `run ${cli} adopt --baseline --reason "<who>: <why>" again`;

// the whole check, with the project's builds allowed, and the baseline that holds what it found in `scopes`
async function snapshot(root: string, scopes: readonly Scope[], reason: string, date: string, run: typeof runCheck, env: NodeJS.ProcessEnv, cli: string): Promise<{ text: string; report: CheckReport }> {
  const report = await run({ root, tier: 'pr', scope: { all: true } }, { readOnly: true, builds: true, env });
  const errors = report.results.filter((r) => r.outcome === 'error').map((r) => r.unit);
  if (errors.length > 0) {
    throw new PlanError('invalid', `the baseline can't be recorded while checks error: ${errors.join(', ')}. Fix what each one reports (run ${cli} check to see why), then ${again(cli)}`);
  }
  // selection goes by the unit's scope and the entry stores the finding's: they are one at every producer, and a report
  // where they aren't is recorded under neither
  const odd = report.results.find((r) => r.findings.some((f) => f.scope !== r.scope));
  if (odd !== undefined) {
    throw new PlanError('invalid', `internal error: unit ${odd.unit} (${odd.scope}) holds a finding of another scope, so the baseline can't tell whose it is; no baseline is planned`);
  }
  const found = report.results.filter((r) => scopes.includes(r.scope)).flatMap((r) => r.findings.map((f) => ({ unit: r.unit, finding: f as FingerprintedFinding })));
  // a rendered finding is held by the element it is on (Plan 2): without one the baseline can't hold it
  const loose = found.filter(({ finding: f }) => f.identity.kind === 'rendered' && (!f.render?.element || f.identity.element === ''));
  if (loose.length > 0) {
    const listed = loose.map(({ unit, finding: f }) => `${f.rule} at ${f.render?.component}/${f.render?.state} (${unit})`);
    throw new PlanError('invalid', `the baseline can't hold these rendered findings, which name no element: ${listed.join(', ')}. Fix each one (run ${cli} check to see them), then ${again(cli)}`);
  }
  const unplaced = found.filter(({ finding: f }) => f.render?.unplaced !== undefined);
  if (unplaced.length > 0) {
    const listed = unplaced.map(({ unit, finding: f }) => `${f.rule} (${unit}): ${f.render!.unplaced!}`);
    throw new PlanError('invalid', `the baseline can't hold these rendered findings, whose element is not known: ${listed.join('; ')}. Do what each one says, then ${again(cli)}`);
  }
  try {
    const text = serializeBaseline(withAccepted({ version: 1, entries: [] }, found.map((x) => x.finding), reason, date));
    parseBaseline(text); // what apply writes is what check loads
    return { text, report };
  } catch (e) {
    if (e instanceof BaselineError) throw new PlanError('invalid', `the baseline can't be recorded (${e.field}: ${e.message})`);
    throw e;
  }
}

/** The text of the baseline `adopt --baseline` would record now (see the header). Plans and records nothing. */
export async function baselineSnapshot(root: string, reason: string, date: string, run: typeof runCheck = runCheck, env: NodeJS.ProcessEnv = process.env): Promise<string> {
  assertReason(reason);
  const { config } = await readLevelConfig(root, undefined);
  const cli = await cliCommand(root, config.packageDir);
  return (await snapshot(root, observed(config, cli), reason, date, run, env, cli)).text;
}

// what the plan leaves for the reader: findings it does not record, and units that fail at baseline all the same
function notesFor(config: Config, next: Config, scopes: readonly Scope[], report: CheckReport, env: NodeJS.ProcessEnv, cli: string): string[] {
  const notes: string[] = [];
  const left = SCOPES.filter((s) => !scopes.includes(s)).flatMap((s) => {
    const n = report.results.filter((r) => r.scope === s).reduce((sum, r) => sum + r.findings.length, 0);
    return n > 0 ? [`${s} (${levelOf(config, s)}): ${n} finding${n === 1 ? '' : 's'}`] : [];
  });
  if (left.length > 0) notes.push(`left out of the baseline, which holds only the findings of the scopes this plan moves: ${left.join(', ')}. They still fail there`);
  // every finding of the moved scopes counts as baselined here: what still blocks is what a baseline can't hold
  const ev = evaluate(report.results, policiesOf(next), () => true, { ci: isCI(env) });
  const still = [...new Set([...ev.blockingNotRun, ...ev.blockingFails].filter((r) => scopes.includes(r.scope)).map((r) => r.unit))];
  if (still.length > 0) {
    notes.push(`after apply, check still fails on these units, which a baseline can't hold: ${still.join(', ')}. Fix what each one reports (run ${cli} check); a unit that did not run can instead be listed with its reason in the scope's gaps`);
  }
  return notes;
}

/**
 * The plan of `adopt --baseline` (see the header). PlanError('invalid') for a reason that isn't `<who decided>: <why>`,
 * for anything already at the baseline's path and when no scope is at observe (each before any check runs), while a
 * check errors, and for a rendered finding of a moved scope that names no element.
 */
export async function planAdoptBaseline(root: string, opts: { reason: string; date: string }, deps: BaselinePlanDeps = {}): Promise<Plan> {
  assertReason(opts.reason);
  const { text, config } = await readLevelConfig(root, deps.pkgRoot);
  const env = deps.env ?? process.env;
  const cli = await cliCommand(root, config.packageDir, deps.pkgRoot);
  const recorded = await baselineState(root);
  if (recorded.state === 'broken') throw brokenBaseline(recorded.why, cli);
  if (recorded.state === 'loads') throw new PlanError('invalid', `a baseline exists; prune it with ${cli} check --update-baseline`);
  const scopes = observed(config, cli);
  await assertPlanningAllowed(root, env, () => Promise.resolve(cli)); // before the check runs the project's tools
  const { text: baseline, report } = await snapshot(root, scopes, opts.reason, opts.date, deps.runCheck ?? runCheck, env, cli);
  let after = text;
  for (const scope of scopes) {
    const entry: LevelChange = { scope, from: 'observe', to: 'baseline', reason: opts.reason, date: opts.date };
    after = changedText(after, scope, 'baseline', entry);
  }
  const next = loadedAfter(after);
  const steps: ApplyStep[] = [
    { kind: 'create', path: BASELINE_PATH, contents: baseline, owner: 'project' },
    { kind: 'integrate', path: CONFIG_PATH, before: text, after, description: `raise ${scopes.map((s) => `${where(s)}.level`).join(', ')} from observe to baseline (${opts.reason})` },
  ];
  const notes = notesFor(config, next, scopes, report, env, cli);
  const draft = { command: 'adopt' as const, phase: 'baseline', createdAt: deps.createdAt ?? new Date().toISOString(), packageDir: config.packageDir };
  return finalizePlan(root, { ...draft, steps, notes }, deps.pkgRoot, deps.env);
}
