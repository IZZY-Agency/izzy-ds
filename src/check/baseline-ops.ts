// The two ways `check` changes the baseline (spec §7.5): `--update-baseline` only removes, and only entries whose
// scope ran successfully in that run and left nothing unjudged that may be theirs; `--accept <id> --reason "<who decided>: <why>"` adds one finding of the last run.
import { readTextSafe } from '../core/safe-fs.js';
import {
  isExceptionRule, loadBaseline, pruned, REASON, saveBaseline, withAccepted, type BaselineEntry, type FingerprintedFinding,
} from './baseline.js';
import { shortId } from './format.js';
import { entryLeftUnjudged } from './left-unjudged.js';
import type { CheckUnitResult, RenderConfig } from '../core/types.js';
import type { CheckReport } from './report.js';
import { LAST_REPORT_PATH } from './run.js';
import { parseRenderedUnitId, renderedUnitId } from './units.js';

/** A flag or flag value `check` refuses, or an `--accept` that names no single new finding. The CLI exits 2. */
export class CheckUsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CheckUsageError';
  }
}

type RenderedIdentity = Extract<BaselineEntry['identity'], { kind: 'rendered' }>;

const ran = (outcome: string): boolean => outcome === 'pass' || outcome === 'fail';
const stateKey = (platform: string, component: string, state: string, configKey: string): string =>
  JSON.stringify([platform, component, state, configKey]);

/** The stateKey of the units at an entry's place; null for one no unit id can name, which never ran (renderedUnitId throws for a lone surrogate, which encodeURIComponent can't encode). */
function entryKey({ platform, component, state, config }: RenderedIdentity): string | null {
  try {
    const at = parseRenderedUnitId(renderedUnitId(platform, component, state, config)); // the configKey a unit at this configuration carries
    return at === null ? null : stateKey(platform, component, state, at.configKey);
  } catch {
    return null;
  }
}

/**
 * Whether an entry's scope ran successfully in `report`, so its absence means it was fixed. A source-kind entry needs
 * '<scope>:<stage>' in `report.complete`. A rendered entry needs its platform in `report.renderedComplete` (no
 * platform-wide rendered gap), and carries no check (§7.5 identity), so it is judged by every unit at its platform,
 * component, state and configuration, whatever their check: at least one must exist, and all must have passed or
 * failed. A not-run '#screenshot' unit at that state keeps every entry there. So does a finding of the entry's rule at its
 * state and configuration whose element is not known (`render.unplaced`), for that rule alone: it may be the entry's own.
 */
export function ranSuccessfullyIn(report: CheckReport): (e: BaselineEntry) => boolean {
  const complete = new Set(report.complete);
  const renderedComplete = new Set<string>(report.renderedComplete);
  const states = new Map<string, boolean>(); // stateKey → every unit there ran
  for (const r of report.results) {
    const u = parseRenderedUnitId(r.unit);
    if (u === null) continue;
    const key = stateKey(u.platform, u.component, u.state, u.configKey);
    states.set(key, (states.get(key) ?? true) && ran(r.outcome));
  }
  const ruleKey = (rule: string, scope: string, r: { component: string; state: string; config: RenderConfig }): string => {
    const { brand, appearance, direction, textSize, locale } = r.config;
    return JSON.stringify([rule, scope, r.component, r.state, brand, appearance, direction, textSize, locale]);
  };
  const unknown = new Set([...report.findings, ...report.suppressions].flatMap((f) => (f.render?.unplaced === undefined ? [] : [ruleKey(f.rule, f.scope, f.render)])));
  return (e) => {
    if (e.identity.kind !== 'rendered') return complete.has(`${e.scope}:${e.stage}`);
    const { platform, rule } = e.identity;
    if (!renderedComplete.has(platform) || unknown.has(ruleKey(rule, platform, e.identity))) return false;
    const key = entryKey(e.identity);
    return key !== null && (states.get(key) ?? false);
  };
}

/** An entry whose finding is gone from a run that could not judge it: its `element`, or something of its rule there that can't be told from it. */
export interface UnjudgedEntry {
  entry: BaselineEntry;
  by: 'element' | 'rule';
}

/** What the units at an entry's state and configuration left unjudged of it, whatever their check (entryLeftUnjudged). */
function unjudgedIn(report: CheckReport): (e: BaselineEntry) => UnjudgedEntry['by'] | undefined {
  const units = new Map<string, CheckUnitResult[]>(); // stateKey → the units there that left something
  for (const r of report.results) {
    const u = r.unjudged === undefined ? null : parseRenderedUnitId(r.unit);
    if (u === null) continue;
    const key = stateKey(u.platform, u.component, u.state, u.configKey);
    units.set(key, [...(units.get(key) ?? []), r]);
  }
  return ({ identity }) => {
    if (identity.kind !== 'rendered') return undefined;
    const by = (units.get(entryKey(identity) ?? '') ?? []).map((r) => entryLeftUnjudged(identity, r));
    return by.find((b) => b === 'element') ?? by.find((b) => b !== undefined);
  };
}

/**
 * Removes the entries this run shows were fixed and returns them, with those it keeps only because it could not judge them
 * (issue #358); writes the baseline only when it removed any. A finding counts as seen when it is in `report.findings` or
 * `report.withheld` (found, but dropped from the report). A run that had errors (exit code 2) shows nothing fixed: nothing is
 * removed and nothing is read or written.
 */
export async function pruneBaseline(root: string, report: CheckReport): Promise<{ removed: BaselineEntry[]; unjudged: UnjudgedEntry[] }> {
  if (report.evaluation.exitCode === 2) return { removed: [], unjudged: [] };
  const baseline = await loadBaseline(root);
  const seen = new Set([...report.findings.map((f) => f.id), ...report.withheld]);
  const inRun = ranSuccessfullyIn(report);
  const leftBy = unjudgedIn(report);
  // a suppressed finding was found, so its element was judged: the exception has taken it over, and its entry goes as any other
  const judged = new Set([...seen, ...report.suppressions.map((f) => f.id)]);
  const unjudged = pruned(baseline, judged, inRun).removed.flatMap((entry): UnjudgedEntry[] => {
    const by = leftBy(entry);
    return by === undefined ? [] : [{ entry, by }];
  });
  const { baseline: next, removed } = pruned(baseline, new Set([...seen, ...unjudged.map((u) => u.entry.id)]), inRun);
  if (removed.length > 0) await saveBaseline(root, next);
  return { removed, unjudged };
}

/** pruneBaseline, for the removed entries alone. */
export const updateBaseline = async (root: string, report: CheckReport): Promise<BaselineEntry[]> => (await pruneBaseline(root, report)).removed;

const ID_PREFIX = /^(?:sha256:)?([0-9a-f]{8,64})$/;

/** The hex part of an `--accept` value, or a CheckUsageError. Needs no repo, so the CLI checks it with the flags. */
export function acceptedHex(idPrefix: string): string {
  const m = ID_PREFIX.exec(idPrefix.toLowerCase());
  if (m === null) {
    throw new CheckUsageError('--accept takes a finding id: at least 8 of its hex characters, or the whole sha256:<hex> id');
  }
  return m[1]!;
}

/** Throws a CheckUsageError for a reason that isn't '<who decided>: <why>' on one line. */
export function checkReason(reason: string): void {
  if (!REASON.test(reason)) throw new CheckUsageError('--reason must be "<who decided>: <why>" on one line');
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
// What acceptFinding reads before saveBaseline validates the entry: the id, the rule, the scope, the stage, the identity.
const isFindingShaped = (f: unknown): boolean =>
  isObject(f) && isObject(f['identity']) && ['id', 'rule', 'scope', 'stage'].every((k) => typeof f[k] === 'string');

async function lastFindings(root: string, cli: () => Promise<string>): Promise<FingerprintedFinding[]> {
  let text: string;
  try {
    text = await readTextSafe(root, LAST_REPORT_PATH);
  } catch (err) {
    if ((err as NodeJS.ErrnoException | null)?.code === 'ENOENT') throw new CheckUsageError(`no previous run; run ${await cli()} check first`);
    throw err;
  }
  let report: unknown;
  try {
    report = JSON.parse(text);
  } catch {
    report = null;
  }
  // The file is a local cache: enough of its shape is checked to pick a finding, and saveBaseline validates the entry.
  if (
    !isObject(report) ||
    report['version'] !== 1 ||
    !Array.isArray(report['findings']) ||
    !report['findings'].every(isFindingShaped)
  ) {
    throw new CheckUsageError(`${LAST_REPORT_PATH} is not a check report; run ${await cli()} check again`);
  }
  return report['findings'] as FingerprintedFinding[];
}

/**
 * Adds the one finding of the last run whose id starts with `idPrefix` to the baseline, with `reason` and `date`,
 * and returns its entry, with a note when its element is known by a number only. Each refusal is a CheckUsageError: no last run, a bad reason or prefix, no match, more than
 * one match, or a finding already baselined. `cli` gives the izzy-ds a refusal names, in the form printed to the reader
 * (printedCli: the refusal is printed only, never stored); it is called only when a refusal names it.
 */
export async function acceptFinding(root: string, idPrefix: string, reason: string, date: string, cli: () => Promise<string>): Promise<{ entry: BaselineEntry; note?: string }> {
  const findings = await lastFindings(root, cli);
  checkReason(reason);
  const hex = acceptedHex(idPrefix);
  const matches = findings.filter((f) => f.id.startsWith(`sha256:${hex}`));
  if (matches.length === 0) throw new CheckUsageError(`no finding in the last report has an id starting with ${idPrefix}`);
  if (matches.length > 1) {
    throw new CheckUsageError(`${idPrefix} matches ${matches.length} findings in the last report; give more of the id`);
  }
  const finding = matches[0]!;
  if (isExceptionRule(finding.rule)) {
    throw new CheckUsageError(`finding ${shortId(finding.id)} (${finding.rule}) is about a spec's rendered exception and can never be accepted; change the exception in ${finding.file ?? 'its spec'}`);
  }
  const baseline = await loadBaseline(root);
  // The last report may predate an earlier --accept, so the baseline file has the last word.
  // An entry with the id of a finding whose element is not known is another element's: withAccepted says so.
  if (finding.render?.unplaced === undefined && (finding.baselined || baseline.entries.some((e) => e.id === finding.id))) {
    throw new CheckUsageError(`finding ${shortId(finding.id)} (${finding.rule}) is already in the baseline`);
  }
  const next = withAccepted(baseline, [finding], reason, date);
  await saveBaseline(root, next);
  const entry = next.entries.find((e) => e.id === finding.id)!;
  const { element, numbered } = finding.render ?? {};
  if (numbered === undefined) return { entry };
  return {
    entry,
    note: `${element} is the element's place among those printed as ${numbered}, so the entry is as stable as the screen: when an element of that name is added, removed or moved before it, the entry covers another one. An identifier of its own (accessibilityIdentifier on iOS, Modifier.testTag on Android) makes it durable`,
  };
}
