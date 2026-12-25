// The runner's report → check units (Plan 5 Task 8, step 10). Every planned unit gets an answer from what this run
// proved: the expected units come from the plan, never from the report; a report entry nobody planned is an error; an
// answer that contradicts the plan (a skipped comparison that was asked for, an audit type not judged) is an error.
import { renderedUnitId } from '../../../check/units.js';
import type { CheckUnitResult, Finding, RenderConfig } from '../../../core/types.js';
import { PINNED_XCODE } from '../toolchain.js';
import { iosExceptionRules } from './exception-rules.js';
import type { Issue, RunReport, UnitReport } from './run-plan.js';

export interface PlannedUnit { id: string; component: string; state: string; config: RenderConfig }

export interface ReportContext {
  compare: boolean; // the plan's snapshot.compare
  record: 'never' | 'missing' | 'all'; // the plan's snapshot.record
  xcode: string; // this machine's Xcode version
  simulator: { device: string; runtime: string };
  cli: string; // cliCommand's form, for the command a reason names
}

export const REPORT_UNIT = 'ios:rendered:report';
export const NOT_REPORTED = 'runner did not report this unit';
export const STOPPED = 'the runner stopped during this unit';
const SNAPSHOT = 'snapshot';
const CANVAS = 'izzy-ds.canvas'; // how the identifier starts that the gallery gives its canvas (CanvasIdentifier.swift)

// The audit types a unit at each size must have judged (Task 7: `largest` pins the size, so dynamic-type is left out).
const AUDITS = ['contrast', 'element-detection', 'hit-region', 'sufficient-element-description', 'dynamic-type', 'text-clipped', 'trait'];
const auditsFor = (c: RenderConfig) => (c.textSize === 'largest' ? AUDITS.filter((a) => a !== 'dynamic-type') : AUDITS);
const RULE = /^ios\/[a-z0-9-]+$/;

const result = (unit: string, outcome: CheckUnitResult['outcome'], findings: Finding[], detail?: string): CheckUnitResult => ({
  unit, scope: 'ios', stage: 'rendered', outcome, findings, ...(detail === undefined ? {} : { detail }),
});
export const renderedError = (unit: string, detail: string): CheckUnitResult => result(unit, 'error', [], detail);
const withCrash = (text: string, crash: string | null) => (crash === null ? text : `${text} (${crash})`);

/** Both units of a planned unit as `error` with one detail. */
export function bothError(u: PlannedUnit, detail: string): CheckUnitResult[] {
  return [renderedError(u.id, detail), renderedError(snapshotUnitId(u), detail)];
}

export function snapshotUnitId(u: PlannedUnit): string {
  return renderedUnitId('ios', u.component, u.state, u.config, SNAPSHOT);
}

/**
 * The component unit's findings. An element the runner could not name (it no longer resolves) comes as "". Nothing tells
 * two such elements apart, or knows one again on the next run, so those of one rule are one finding that says how many
 * there were and every message, sorted. It keeps the empty element, by which a baseline refuses it; and as `check` drops
 * every finding of a unit in which two have one id, it is one and not several.
 *
 * Two elements can have one name (buttons without identifier or label are all `button:`): `distinctNames`.
 */
function componentFindings(u: PlannedUnit, issues: Issue[], cli: string): Finding[] {
  const own = distinctNames(issues.filter((i) => !isSnap(i)));
  const unnamed = (rule: string) => own.filter((i) => i.element === '' && i.rule === rule);
  return own.flatMap((i) => {
    if (i.element !== '') return [finding(u, i, cli)];
    const all = unnamed(i.rule);
    if (all[0] !== i) return []; // said with the first
    if (all.length === 1) return [finding(u, i, cli)];
    return [finding(u, { ...i, message: `${all.length} elements that could not be named: ${all.map((x) => x.message).sort().join('; ')}` }, cli)];
  });
}

/**
 * The issues, in which the second and later of one rule on elements of one name carry their number among them: the name
 * is `button: (2)`. The report has no frame, so its order counts: a target size's is the element tree's, depth first,
 * the same on every run of an unchanged screen; an audit's is the one XCTest raised the issues in, taken to be as steady
 * but not measured. A name that another issue of the rule has itself is passed over.
 */
function distinctNames(issues: Issue[]): Issue[] {
  const key = (rule: string, element: string) => JSON.stringify([rule, element]);
  const reported = new Set(issues.map((i) => key(i.rule, i.element)));
  const used = new Set<string>();
  return issues.map((i) => {
    let element = i.element;
    if (element === '') return i;
    for (let n = 2; used.has(key(i.rule, element)) || (element !== i.element && reported.has(key(i.rule, element))); n += 1) element = `${i.element} (${n})`;
    used.add(key(i.rule, element));
    return element === i.element ? i : { ...i, element };
  });
}

/**
 * What a spec's exception may call the element of an audit's finding (review 1 of #206). A label, or a number among equal
 * names, can be another control's on the next run, and the exception would then cover what nobody looked at. So only the
 * element's own accessibility identifier will do, when the trees read before and after that audit call both show this very
 * element and no other one with it (AuditRecorder.swift): each unit is judged by its own trees, and what they did not show
 * is refused. No form of an identifier is: apps do have `tab:home` or `cell:3`.
 */
function exceptable(i: Issue, cli: string): NonNullable<NonNullable<Finding['render']>['exceptable']> {
  const { identifier, identifierCount: n, lookalikeCount: lookalikes } = i;
  if (i.element === '') return { refused: 'the runner could not read which element it is' };
  // a copy without lookalikeCount counted in one tree only, after the audit
  if (identifier === undefined || n === undefined || lookalikes === undefined) return { refused: `this project's copy of the test kit is older than this izzy-ds and doesn't show that an accessibilityIdentifier is this element's alone; run ${cli} update` };
  if (identifier === '') return { refused: 'it has no accessibilityIdentifier; give it one that no other element of the screen has' };
  if (identifier.trim() === '') return { refused: 'its accessibilityIdentifier is only white space; give it one that no other element of the screen has' };
  if (identifier.startsWith(CANVAS)) return { refused: "it is the gallery's canvas, the whole screen" };
  if (n === 0) return { refused: "the screen's tree did not show this very element both before and after it was judged: it came, went or moved meanwhile" };
  if (n > 1) return { refused: `${n} elements of the screen have its accessibilityIdentifier; give each one of its own` };
  if (lookalikes > 0) return { refused: lookalikeText(identifier, lookalikes) };
  return { name: identifier };
}

/**
 * Why the identifier `button:Open` is no name while an element without one is printed as it (#208): a list copied from the
 * other one's finding would cover this element. A printed name is `<type>:<label>`, and no type has a colon.
 */
function lookalikeText(identifier: string, n: number): string {
  const colon = identifier.indexOf(':');
  const which = `(${identifier.slice(0, colon)}, label ${JSON.stringify(identifier.slice(colon + 1))})`;
  const others = n === 1 ? `an element without one ${which} is` : `${n} elements without one ${which} are`;
  return `this element has the accessibilityIdentifier ${identifier}, and ${others} printed as ${identifier} too; give ${n === 1 ? 'that one' : 'those'} an accessibilityIdentifier, or rename this one's`;
}

function finding(u: PlannedUnit, i: Issue, cli: string): Finding {
  const names = iosExceptionRules(i.rule).allowed ? { exceptable: exceptable(i, cli) } : {}; // no other rule has an exception to name it
  return { rule: i.rule, scope: 'ios', stage: 'rendered', message: i.message, render: { component: u.component, state: u.state, config: u.config, element: i.element, ...names } };
}

const snapshotFinding = (u: PlannedUnit, i: Issue): Finding => ({
  rule: i.rule, scope: 'ios', stage: 'rendered', message: i.message, render: { component: u.component, state: u.state, config: u.config, element: SNAPSHOT, check: SNAPSHOT },
});

// The runner launches a state again when its picture misses the reference by a hair, and records what launches 1 and 2
// both drew, or else the rendering seen most often in five (SnapshotLaunches.swift): a unit that took more launches than
// the usual one or two says so.
// From this launch on a match asks for a new reference. The less common rendering came in 23% of 292 launches (iOS 27.0),
// so a good reference gets here in about 1% of comparisons (5% from launch 3), and one that shows the less common
// rendering in 47%: 19% match on launch 4 or 5 and carry the advice, 29% never match and fail with the same words.
const ADVISE_FROM_LAUNCH = 4;
function compared(id: string, launches: number, snaps: Finding[]): CheckUnitResult {
  if (snaps.length > 0) return result(id, 'fail', snaps, launches > 1 ? `compared on ${launches} launches` : undefined); // the finding's message says the rest
  if (launches <= 1) return result(id, 'pass', snaps);
  const detail = `matched on launch ${launches}`;
  const pass = result(id, 'pass', snaps, detail);
  return launches < ADVISE_FROM_LAUNCH ? pass : { ...pass, advice: `${detail}: the reference may show the less common rendering; record it again` };
}
const recordedDetail = (launches: number) => (launches <= 2
  ? 'snapshot recorded; run again to compare'
  : `snapshot recorded: ${launches} launches drew it a hair apart, and the rendering seen most often was written; run again to compare`);

const isSnap = (i: Issue) => i.rule.startsWith('ios/snapshot-');
const notOurRule = (i: Issue) => `the runner reported an issue with rule ${JSON.stringify(i.rule)}, which is not an ios/ rule`;

/** What the runner notes about a unit (a text field judged through its container), after the detail it already has. */
const withNotes = (r: UnitReport, detail?: string) => (r.notes.length === 0 ? detail : [detail, ...r.notes].filter((t) => t !== undefined).join('; '));

const nobodysRule = (r: UnitReport): string | undefined => {
  const bad = r.issues.find((i) => !RULE.test(i.rule));
  return bad === undefined ? undefined : notOurRule(bad);
};

/**
 * A unit that is an error whatever it found: the runner ended it with one, or its answer can't be right. Both units say
 * so, each with the findings it reported all the same (an audit call that threw, or a type not judged, undoes no other's).
 */
function erredUnits(u: PlannedUnit, r: UnitReport, cli: string, detail?: string): CheckUnitResult[] {
  const text = [detail, nobodysRule(r)].filter((t) => t !== undefined).join('; ');
  const known = r.issues.filter((i) => RULE.test(i.rule));
  return [
    result(u.id, 'error', componentFindings(u, known, cli), withNotes(r, text)),
    result(snapshotUnitId(u), 'error', known.filter(isSnap).map((i) => snapshotFinding(u, i)), text),
  ];
}

function ranUnits(u: PlannedUnit, r: UnitReport, ctx: ReportContext): CheckUnitResult[] {
  const missing = auditsFor(u.config).filter((a) => !r.audits.includes(a));
  if (missing.length > 0) return erredUnits(u, r, ctx.cli, `the runner says this unit ran, but these audit types were not judged: ${missing.join(', ')}`);
  if (nobodysRule(r) !== undefined) return erredUnits(u, r, ctx.cli);
  const component = componentFindings(u, r.issues, ctx.cli);
  const snaps = r.issues.filter(isSnap).map((i) => snapshotFinding(u, i));
  const first = result(u.id, component.length > 0 ? 'fail' : 'pass', component, withNotes(r));
  const id = snapshotUnitId(u);
  let snap: CheckUnitResult;
  if (!ctx.compare) {
    snap = r.snapshot === 'skipped' && snaps.length === 0
      ? { ...result(id, 'not-run', [], `snapshots compare only on Xcode ${PINNED_XCODE} with ${ctx.simulator.device} ${ctx.simulator.runtime}; this machine has Xcode ${ctx.xcode}`), requires: 'ci-environment' }
      : { ...renderedError(id, `the plan asked not to compare snapshots, but the runner says ${r.snapshot}`), requires: 'ci-environment' };
  } else if (r.snapshot === 'compared' && ctx.record !== 'all') {
    // `all` records every reference without comparing (Task 7), so a comparison under it is a contradiction
    snap = compared(id, r.launches, snaps);
  } else if (r.snapshot === 'recorded' && snaps.length === 0 && ctx.record !== 'never') {
    snap = result(id, 'not-run', [], recordedDetail(r.launches));
  } else if (r.snapshot !== 'skipped' && (r.snapshot === 'compared' || ctx.record === 'never')) {
    snap = renderedError(id, `the plan's recording mode is ${ctx.record}, but the runner says ${r.snapshot}`);
  } else {
    snap = renderedError(id, `the plan asked to compare snapshots, but the runner says ${r.snapshot}${snaps.length > 0 ? ` with ${snaps.length} snapshot issue(s)` : ''}`);
  }
  return [first, snap];
}

/**
 * Two units per planned unit, in the planned order: the component unit (every issue but `ios/snapshot-*`) and the
 * `…#snapshot` unit. `crashDetail` says how the runner ended when that matters (an unreported or stopped unit).
 */
export function reportToResults(units: PlannedUnit[], report: RunReport | null, crashDetail: string | null, ctx: ReportContext): CheckUnitResult[] {
  const byId = new Map<string, UnitReport[]>();
  for (const r of report?.units ?? []) byId.set(r.id, [...(byId.get(r.id) ?? []), r]);
  const planned = new Set(units.map((u) => u.id));
  const out: CheckUnitResult[] = [];
  for (const u of units) {
    const entries = byId.get(u.id) ?? [];
    if (entries.length === 0) {
      out.push(...bothError(u, withCrash(NOT_REPORTED, crashDetail)));
    } else if (entries.length > 1) {
      out.push(...bothError(u, `the runner reported this unit twice (${entries.length} entries)`));
    } else if (entries[0]!.status === 'error') {
      const detail = entries[0]!.detail ?? 'the runner reported an error without a detail';
      const { launches } = entries[0]!;
      const stopped = launches > 0 ? `${STOPPED}, in launch ${launches}` : STOPPED; // 0: before the first
      out.push(...erredUnits(u, entries[0]!, ctx.cli, detail === STOPPED ? withCrash(stopped, crashDetail) : detail));
    } else {
      out.push(...ranUnits(u, entries[0]!, ctx));
    }
  }
  const stray = [...byId.keys()].filter((id) => !planned.has(id));
  if (stray.length > 0) out.push(renderedError(REPORT_UNIT, `the runner reported ${stray.length} unit(s) nobody planned: ${stray.slice(0, 5).join(', ')}${stray.length > 5 ? ', …' : ''}`));
  return out;
}
