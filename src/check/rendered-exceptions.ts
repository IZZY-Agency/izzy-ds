// Reasoned exceptions for rendered findings, kept in the component's spec (issue #160, design §7.5).
//
// A spec's `rendered-exceptions` names a platform, a rule as the check prints it, the states, the configurations and
// the elements it covers, a reason and its evidence. Matching happens once, here, over every adapter's rendered
// findings, before the baseline ids are taken (a rendered id never includes a suppression, so it is unchanged): a
// matched finding gets a suppression with the exception's reason and moves to `suppressions` like a reasoned inline
// suppression. It is reported, never hidden, and it never fails.
//
// Each exception gets one status per run:
// - expired: its review-by date is past. It no longer applies (its findings fail again), and the spec stage reports
//   `<p>/rendered-exception-expired`;
// - refused: the platform's adapter allows no exception for that rule (Adapter.renderedExceptionRules; an adapter
//   without it allows none). It never applies, and the spec stage reports `<p>/rendered-exception-rule`;
// - unverified: a repo path it gives as evidence is missing (or not a regular file inside the repo). It doesn't apply,
//   and the spec stage reports `<p>/rendered-exception-evidence`, or an error unit when the path couldn't be read;
// - matched: it suppressed at least one finding in this run. States it lists that matched nothing are printed beside it, as
//   (in every status from here on) are the printed names it lists by which no exception can name an element (`misnamed`);
// - unmatched: it suppressed nothing, and every unit it selects was judged in this run, with all it selects in them. Only a nightly run renders
//   every configuration of every component (rendered.ts), so only a nightly run can show that; the run reports
//   `<p>/rendered-exception-unmatched`;
// - not-judged: it suppressed nothing, and this run did not judge every unit it selects (a pr run, a platform-wide
//   rendered gap, a selected state that errored or did not run), or a unit that ran left unjudged what it selects (issue
//   #324, leftUnjudged). Printed with the reason, never failing.
// None of the `<p>/rendered-exception-*` findings can be excepted (they carry no render), baselined or accepted.
import type { RuleVerdict } from '../core/adapter.js';
import type { RenderedException, Spec } from '../core/seams.js';
import type { CheckUnitResult, Finding, Platform, RenderConfig, Tier } from '../core/types.js';
import { ANY_RULE, type UnjudgedItems } from '../core/unjudged.js';
import { implementationExists } from '../spec/integrity.js';
import { withHint } from './hints.js';
import { parseRenderedUnitId } from './units.js';

export type ExceptionRuleKind = 'unmatched' | 'expired' | 'rule' | 'evidence';
export const exceptionRule = (p: Platform, kind: ExceptionRuleKind): string => `${p}/rendered-exception-${kind}`;
// The kit's own findings about exceptions: never excepted, baselined or accepted (defined in baseline.ts, which
// refuses them, so that module needs no import from here).
export { isExceptionRule } from './baseline.js';

export type ExceptionStatus = 'matched' | 'unmatched' | 'not-judged' | 'expired' | 'refused' | 'unverified';

/** One exception's verdict in a run (`report.exceptions`). */
export interface ExceptionReport {
  file: string; // the spec
  index: number; // its place in `rendered-exceptions`
  component: string;
  platform: Platform;
  rule: string;
  states: string[];
  status: ExceptionStatus;
  detail: string; // why, in words
  matched: string[]; // ids of the findings it suppressed, sorted
  unmatchedStates: string[]; // listed states where it suppressed nothing (status matched only)
}

/** What a matched finding's suppression carries besides its marker and reason. */
export interface ExceptionRef {
  file: string;
  index: number;
  evidence: string[];
}

export interface InForce {
  spec: Spec;
  index: number;
  exception: RenderedException;
}

// The five fields of a configuration selector, in the order `check` prints them after '@'.
const CONFIG_FIELDS = ['brand', 'appearance', 'direction', 'textSize', 'locale'] as const;

/**
 * Whether one of `e`'s selectors covers `c`. Each selector field is compared with its named RenderConfig field, literally
 * and case-sensitively, or `*`: never through a joined string, where a comma inside an actual value (a locale `en,GB`)
 * would shift or split the fields. A selector has five comma-free fields (the spec parser refuses any other).
 */
function selectsConfig(e: RenderedException, c: RenderConfig): boolean {
  if (e.configurations === 'all') return true;
  return e.configurations.some((sel) => {
    const fields = sel.split(',');
    return fields.length === CONFIG_FIELDS.length && CONFIG_FIELDS.every((k, i) => fields[i] === '*' || fields[i] === c[k]);
  });
}

/** Whether `e` (in `spec`) speaks of `f`'s place, whatever its element: its rule, platform, component, a listed state and config. */
function placed(spec: Spec, e: RenderedException, f: Finding): f is Finding & { render: NonNullable<Finding['render']> } {
  if (f.stage !== 'rendered' || f.render === undefined || f.scope !== e.platform || f.rule !== e.rule) return false;
  return f.render.component === spec.name && e.states.includes(f.render.state) && selectsConfig(e, f.render.config);
}

/** What an exception calls the element: the name its adapter gives it, else the printed one; undefined when it has none. */
function exceptionName({ element, exceptable }: NonNullable<Finding['render']>): string | undefined {
  if (exceptable === undefined) return element;
  return 'name' in exceptable ? exceptable.name : undefined;
}

/** Whether `e` (in `spec`) covers `f`: a rendered finding of its rule, platform, component, a listed state, config and element. */
export function covers(spec: Spec, e: RenderedException, f: Finding): boolean {
  if (!placed(spec, e, f)) return false;
  if (e.elements === 'all') return true;
  const name = exceptionName(f.render);
  return name !== undefined && e.elements.includes(name);
}

/** What a failing finding says of its element's name in an exception, when that is not the printed one; else undefined. */
export function exceptionNameNote(f: Finding): string | undefined {
  const exceptable = f.render?.exceptable;
  if (exceptable === undefined) return undefined;
  if ('refused' in exceptable) return `no exception can name this element: ${exceptable.refused}`;
  return exceptable.name === f.render!.element ? undefined : `an exception names this element ${exceptable.name}`;
}

/**
 * The printed names `x` lists that are no names for an exception, each with why: someone copied them from a finding, and
 * nothing else would say why the exception does not cover it. Undefined when there are none.
 */
export function misnamed(x: InForce, results: readonly CheckUnitResult[]): string | undefined {
  const { exception: e, spec } = x;
  if (e.elements === 'all') return undefined;
  const said = new Set<string>();
  for (const r of results) {
    for (const f of r.findings) {
      if (!placed(spec, e, f) || covers(spec, e, f) || f.render.element === undefined) continue;
      const { element, exceptable, numbered } = f.render;
      if (exceptable === undefined) continue;
      const refused = 'refused' in exceptable;
      // `row (2)` is the second element named row, for someone who lists row; one with a name of its own is another element.
      // Only its adapter knows that: `row (2)` can be an element's own name too
      const listed = e.elements.includes(element) ? element : refused && numbered !== undefined && e.elements.includes(numbered) ? numbered : undefined;
      if (listed !== undefined) said.add(`${listed}: ${refused ? exceptable.refused : `an exception names this element ${exceptable.name}`}`);
    }
  }
  return said.size === 0 ? undefined : `it can't name ${[...said].sort().join('; ')}`;
}

/** Every exception of `specs` on `platforms`, in spec file order, then list order. */
export function exceptionsOf(specs: readonly Spec[], platforms: readonly Platform[]): InForce[] {
  const out: InForce[] = [];
  for (const spec of [...specs].sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0))) {
    (spec.renderedExceptions ?? []).forEach((exception, index) => {
      if (platforms.includes(exception.platform)) out.push({ spec, index, exception });
    });
  }
  return out;
}

/**
 * An exception's standing in a run, before any finding is matched. Only `in-force` ever suppresses. In order:
 * - expired: its review-by date is past;
 * - refused: its platform is ready and its adapter lets no exception cover the rule;
 * - unverified: a repo path it gives as evidence isn't a regular file inside the repo, or couldn't be read;
 * - not-ready: its platform isn't ready in this run, so whether its rule is allowed is unknown.
 */
export type Standing = 'in-force' | 'expired' | 'refused' | 'unverified' | 'not-ready';

export interface ValidityInput {
  root: string;
  exceptions: readonly InForce[]; // exceptionsOf the run's specs and selected platforms
  today: string; // YYYY-MM-DD
  // the rule predicate of each ready platform's adapter (undefined when it allows none); a platform not here isn't
  // ready, so its rules are not judged
  rules: ReadonlyMap<Platform, ((rule: string) => RuleVerdict) | undefined>;
}

/** An adapter's verdict on `rule`; one without Adapter.renderedExceptionRules allows none. */
export function ruleVerdict(rules: ((rule: string) => RuleVerdict) | undefined, rule: string): RuleVerdict {
  return rules === undefined ? { allowed: false, why: 'its adapter lets no exception cover any rule yet' } : rules(rule);
}

export interface Validity {
  standings: Map<InForce, { standing: Standing; detail: string }>;
  // `<p>:spec:rendered-exceptions` per platform with any exception: its findings for each one expired, refused or
  // unverified
  units: CheckUnitResult[];
}

/**
 * Every exception's standing, judged once per run in any stage selection that applies or judges exceptions (review
 * finding 3 of #160): the same standings decide what suppresses, and the same units report why, so a finding is
 * emitted once whichever of the spec and rendered stages run.
 */
export async function judgeValidity(input: ValidityInput): Promise<Validity> {
  const standings = new Map<InForce, { standing: Standing; detail: string }>();
  const units: CheckUnitResult[] = [];
  const platforms = [...new Set(input.exceptions.map((x) => x.exception.platform))];
  for (const p of platforms) {
    const findings: Finding[] = [];
    for (const x of input.exceptions.filter((y) => y.exception.platform === p)) {
      const { exception: e, spec, index } = x;
      const at = (kind: ExceptionRuleKind, field: string, snippet: string, message: string): Finding => ({
        rule: exceptionRule(p, kind), scope: p, stage: 'spec', file: spec.file, symbol: `rendered-exceptions.${index}.${field}`, snippet,
        message: `${spec.name}: the ${p} exception for ${e.rule} ${message}`,
      });
      const expired = e.reviewBy !== undefined && e.reviewBy < input.today;
      if (expired) {
        findings.push(at('expired', 'review-by', e.reviewBy!, `was to be reviewed by ${e.reviewBy}; it no longer applies. Look at it again: remove it, or renew its review-by with fresh evidence`));
      }
      const ready = input.rules.has(p);
      const verdict = ruleVerdict(input.rules.get(p), e.rule);
      const refused = ready && !verdict.allowed;
      const refusal = verdict.allowed ? '' : `: ${verdict.why}`;
      if (refused) findings.push(at('rule', 'rule', e.rule, `names a rule izzy-ds lets no exception cover on ${p}${refusal}; it never applies`));
      const missing: string[] = [];
      for (const [i, ev] of e.evidence.entries()) {
        if (ev.startsWith('https://')) continue;
        // the rule of a spec's implementation path: it exists, as a regular file inside the repo. The kit never reads or
        // judges what evidence says, so a file it could stat but not open changes nothing it decides.
        let found: Awaited<ReturnType<typeof implementationExists>>;
        try {
          found = await implementationExists(input.root, ev);
        } catch (err) {
          // a read that failed for another reason than a missing file (a parent it can't enter): an error unit naming the
          // platform and the spec entry, so the rest of the run still reports, and the exception doesn't apply
          const why = err instanceof Error ? err.message : String(err);
          units.push({
            unit: `${p}:spec:rendered-exceptions:${spec.file}#${index}`, scope: p, stage: 'spec', outcome: 'error', findings: [],
            detail: `rendered-exceptions[${index}].evidence[${i}] ${ev} couldn't be read: ${why}`,
          });
          missing.push(`${ev} couldn't be read`);
          continue;
        }
        if (found.ok) continue;
        missing.push(`${ev} ${found.why}`);
        findings.push(at('evidence', `evidence.${i}`, ev, `gives evidence ${ev}, which ${found.why}; it doesn't apply until its evidence is there`));
      }
      const standing: Standing = expired ? 'expired' : refused ? 'refused' : missing.length > 0 ? 'unverified' : ready ? 'in-force' : 'not-ready';
      const detail = {
        'expired': `its review-by date ${e.reviewBy} is past; it no longer applies`,
        'refused': `izzy-ds lets no exception cover ${e.rule} on ${p}${refusal}; it never applies`,
        'unverified': `its evidence ${missing.join(', ')}; it doesn't apply until its evidence is there`,
        'not-ready': `${p} isn't ready in this run`,
        'in-force': '',
      }[standing];
      standings.set(x, { standing, detail });
    }
    units.push({ unit: `${p}:spec:rendered-exceptions`, scope: p, stage: 'spec', outcome: findings.length > 0 ? 'fail' : 'pass', findings });
  }
  return { standings, units };
}

const markerOf = (x: InForce): string => `rendered-exceptions[${x.index}] in ${x.spec.file}`;

/**
 * Gives every rendered finding the first in-force exception that covers it as its suppression (one that already has a
 * suppression of its own keeps it). Returns new units and findings where one changed (the input is not modified), and
 * for each suppressed copy every in-force exception that covers it, in order: each of them matched it, whichever one it
 * prints (review finding 7 of #160), so reordering overlapping entries never changes which one a nightly run calls stale.
 */
export function applyExceptions(results: readonly CheckUnitResult[], inForce: readonly InForce[]): {
  results: CheckUnitResult[];
  coveredBy: Map<Finding, InForce[]>;
} {
  const coveredBy = new Map<Finding, InForce[]>();
  const out = results.map((r) => {
    if (r.stage !== 'rendered' || r.findings.length === 0) return r;
    let changed = false;
    const findings = r.findings.map((f) => {
      if (f.suppression !== undefined) return f;
      const all = inForce.filter((c) => covers(c.spec, c.exception, f));
      const x = all[0];
      if (x === undefined) return f;
      changed = true;
      const exception: ExceptionRef = { file: x.spec.file, index: x.index, evidence: [...x.exception.evidence] };
      const copy: Finding = { ...f, suppression: { marker: markerOf(x), reason: x.exception.reason, exception } };
      coveredBy.set(copy, all);
      return copy;
    });
    return changed ? { ...r, findings } : r;
  });
  return { results: out, coveredBy };
}

/** Why an exception isn't judged, and what tells it: an item a unit names, a unit's list that isn't complete, or what the run left out. */
interface NotJudged {
  why: string;
  by: 'name' | 'unlisted' | 'run';
}

/** Which of those that `left` names `e` selects, in words; undefined when it selects none. */
function selects(e: RenderedException, left: UnjudgedItems): string | undefined {
  if (e.elements === 'all') {
    const [first, ...rest] = left.elements;
    if (first !== undefined) return rest.length === 0 && left.more === undefined && left.unnamed === undefined ? first : `${first} and others`;
    return left.unnamed ? 'elements no exception can name' : undefined;
  }
  const named = e.elements;
  return left.elements.find((el) => named.some((n) => n === el || (left.inside === true && el.startsWith(`${n} > `))));
}

/**
 * Why `r`, a unit that ran at a place `e` selects, doesn't show that `e` matches nothing: it left unjudged what `e` selects
 * (issue #324), so the measurement can't tell, and nothing a team accepted is called stale for that. Undefined when it judged
 * all of it. This is the one place that matches the two. An element is told by the name a finding would give it, and with
 * `inside` by that of any element around it too, as a finding names the outermost one that is cut: an exception for a
 * container is so never called stale while anything inside it is unjudged. `unlisted`: no name matched, and it is kept only
 * because the unit's list is not complete.
 */
function leftUnjudged(e: RenderedException, r: CheckUnitResult): NotJudged | undefined {
  const own = (r.unjudged ?? []).filter((left) => left.rule === e.rule || left.rule === ANY_RULE);
  const say = (what: string) => withHint(`${r.unit} could not judge ${what}`, 'the exception may still cover it, so keep it');
  for (const left of own) {
    const what = selects(e, left);
    if (what !== undefined) return { why: say(`${what} for ${e.rule}: ${left.why}`), by: 'name' };
  }
  // others are there that aren't listed, so one of them may be the exception's; the reason beside `more` is not theirs
  return own.some((left) => left.more)
    ? { why: say(`everything for ${e.rule}, and its list of that is not complete: there was more than it holds, or something it has no name for`), by: 'unlisted' }
    : undefined;
}

const ran = (r: CheckUnitResult): boolean => r.outcome === 'pass' || r.outcome === 'fail';

export interface JudgeInput {
  tier: Tier;
  renderedRan: boolean; // the run's stages include rendered
  results: readonly CheckUnitResult[];
  fully: ReadonlySet<Platform>; // platforms whose platform-wide rendered work ran (no rendered gap)
}

/**
 * The rules whose check has rendered units of its own (`…#<check>`), at some of the configurations: only those units show
 * that such a rule was judged somewhere, and they show it of no other rule. The other rules' units are the rest of a
 * state's.
 */
const OWN_CHECK: Readonly<Record<string, string>> = { 'web/reflow': 'reflow', 'web/text-spacing': 'text-spacing' };
const AXE_320 = 'axe-320'; // the check of every web/axe-320/<rule> (issue #270)
const ownCheck = (rule: string): string | undefined => (rule.startsWith(`web/${AXE_320}/`) ? AXE_320 : OWN_CHECK[rule]);
const OWNED: ReadonlySet<string | undefined> = new Set([...Object.values(OWN_CHECK), AXE_320]);

/** notJudgedBecause for one of the states `x` lists. */
function notJudgedAt(x: InForce, state: string, input: JudgeInput): NotJudged | undefined {
  const { platform, rule } = x.exception;
  const own = ownCheck(rule);
  const run = (why: string): NotJudged => ({ why, by: 'run' });
  if (input.results.some((r) => r.unit === `${platform}:coverage:${x.spec.name}/${state}` && !ran(r))) {
    return run(`${x.spec.name}/${state} has a coverage gap on ${platform}`);
  }
  const at = input.results.filter((r) => {
    const u = parseRenderedUnitId(r.unit);
    return u !== null && u.platform === platform && u.component === x.spec.name && u.state === state && (own === undefined ? !OWNED.has(u.check) : u.check === own && u.config !== null && selectsConfig(x.exception, u.config));
  });
  if (own !== undefined && at.length === 0) return run(`no ${rule} unit rendered ${x.spec.name}/${state} at a selected configuration`);
  if (at.length === 0) return run(`no ${platform} unit rendered ${x.spec.name}/${state}`);
  const bad = at.find((r) => {
    const u = parseRenderedUnitId(r.unit)!;
    return !ran(r) && (u.config === null || selectsConfig(x.exception, u.config));
  });
  if (bad !== undefined) return run(`${bad.unit} did not pass or fail`);
  // A unit without a well-formed configuration proves nothing (review finding 5 of #160). One unit judged at a well-formed
  // configuration stands for the state: an adapter leaves an error or not-run unit for every configuration it planned
  // and didn't render (the web adapter's plannedResults), so a selected configuration with no unit isn't in the matrix.
  if (!at.some((r) => ran(r) && parseRenderedUnitId(r.unit)!.config !== null)) return run(`no ${platform} unit with a well-formed configuration rendered ${x.spec.name}/${state}`);
  let unlisted: NotJudged | undefined;
  for (const r of at) {
    const { config } = parseRenderedUnitId(r.unit)!;
    const left = config !== null && selectsConfig(x.exception, config) ? leftUnjudged(x.exception, r) : undefined;
    if (left?.by === 'name') return left;
    unlisted ??= left;
  }
  return unlisted;
}

/**
 * Why an exception that matched nothing can't be called stale in this run, or null when every unit it selects was
 * judged: a nightly run, the platform's rendered stage whole, and at each listed state at least one unit, every unit
 * at a selected configuration passed or failed and left nothing unjudged that it selects, and no coverage gap. For a rule whose check has units of its own (ownCheck) only those count,
 * and for the others none of those. The first reason in the order of the states and units is given, but a list that is only
 * incomplete gives way to a later unit that names an item the exception selects.
 */
export function notJudgedBecause(x: InForce, input: JudgeInput): string | null {
  const { platform } = x.exception;
  if (!input.renderedRan) return 'the rendered stage did not run';
  if (input.tier !== 'nightly') {
    return `a ${input.tier} run renders part of the matrix; only a nightly run renders every configuration, so only a nightly run can find an exception that matches nothing`;
  }
  if (!input.fully.has(platform)) return `${platform}'s rendered stage did not run in full`;
  let unlisted: string | null = null;
  for (const state of x.exception.states) {
    const not = notJudgedAt(x, state, input);
    if (not?.by === 'name' || (not?.by === 'run' && unlisted === null)) return not.why;
    if (not !== undefined) unlisted ??= not.why;
  }
  return unlisted;
}

/** The failing unit for an exception that matched nothing in a run that judged all it selects; `wrongNames` as `misnamed` says it. */
export function unmatchedUnit(x: InForce, wrongNames?: string): CheckUnitResult {
  const { platform, rule, states } = x.exception;
  const finding: Finding = {
    rule: exceptionRule(platform, 'unmatched'),
    scope: platform,
    stage: 'rendered',
    file: x.spec.file,
    symbol: `rendered-exceptions.${x.index}`,
    snippet: `${platform} ${rule} ${states.join(',')}`,
    message: `${x.spec.name}: the ${platform} exception for ${rule} at ${states.join(', ')} matched no finding in a run that rendered all it selects; ${wrongNames ?? 'remove it, or narrow it to what still fails'}`,
  };
  return { unit: `${platform}:rendered-exception:${x.spec.name}/${x.index}`, scope: platform, stage: 'rendered', outcome: 'fail', findings: [finding] };
}
