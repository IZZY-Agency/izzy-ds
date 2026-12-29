// The human form of a check report (spec §7.1): what blocks, what was observed or suppressed, what ran, and the exit
// code. `check --json` prints the report itself instead.
import { escapeControls } from '../core/escape.js';
import type { Finding, Platform } from '../core/types.js';
import type { FingerprintedFinding } from './baseline.js';
import type { UnjudgedEntry } from './baseline-ops.js';
import { withHint } from './hints.js';
import { PLATFORM_ORDER } from './prepare.js';
import type { CheckReport } from './report.js';
import { exceptionNameNote } from './rendered-exceptions.js';

export { escapeControls };

/** The first 12 hex characters of a 'sha256:<hex>' id: what `--accept` takes and the human report prints. */
export function shortId(id: string): string {
  return (id.startsWith('sha256:') ? id.slice('sha256:'.length) : id).slice(0, 12);
}

// Every tag is padded to one width, so the fields after it line up.
const tag = (t: string): string => `${t.padEnd(8)} `;
type Text = (s: string) => string;
const unitLine = (t: string, u: { unit: string; detail?: string }, text: Text): string =>
  `${tag(t)}${escapeControls(u.unit)}  ${u.detail ? text(escapeControls(u.detail)) : '-'}`;

/**
 * Source: 'file:line', 'file' or '-'. Rendered: '<platform> <component>/<state> @<config>' and the element, if any.
 * Escaped: every part but the separators comes from the finding.
 */
function location(f: Finding): string {
  return escapeControls(rawLocation(f));
}
function renderedAt(scope: string, { component, state, config, element }: Pick<NonNullable<Finding['render']>, 'component' | 'state' | 'config' | 'element'>): string {
  const at = `${scope} ${component}/${state} @${config.brand},${config.appearance},${config.direction},${config.textSize},${config.locale}`;
  return element ? `${at} ${element}` : at;
}
function rawLocation(f: Finding): string {
  if (f.render !== undefined) {
    return renderedAt(f.scope, f.render);
  }
  if (!f.file) return '-';
  return f.line !== undefined ? `${f.file}:${f.line}` : f.file;
}

const findingLine = (t: string, f: Finding, text: Text): string => {
  // how, or why not, a spec's exception can name the element, when the line's name isn't it; and why no baseline can hold it
  const unplaced = f.render?.unplaced;
  const notes = [exceptionNameNote(f), unplaced === undefined ? undefined : `no baseline entry can hold this finding: ${unplaced}`];
  const said = notes.map((n) => (n === undefined ? '' : `  (${text(escapeControls(n))})`)).join('');
  return `${tag(t)}${escapeControls(f.rule)}  ${location(f)}  ${text(escapeControls(f.message))}${said}  [${shortId((f as FingerprintedFinding).id)}]`;
};

const MAX_NAMED = 3; // how many of the entries kept for one reason are named, the rest counted
const WHY_KEPT: Readonly<Record<UnjudgedEntry['by'], string>> = {
  element: 'the unit could not judge the element',
  rule: "the unit could not judge all of the rule there, and what it left can't be told from the entry's element",
};

/** What `--update-baseline` says of the entries it kept only because the run could not judge them, by reason; '' without one. */
export function keptUnjudged(kept: readonly UnjudgedEntry[]): string {
  if (kept.length === 0) return '';
  const one = kept.length === 1;
  const groups = (['element', 'rule'] as const).flatMap((by) => {
    const all = kept.filter((k) => k.by === by);
    if (all.length === 0) return [];
    const named = all.slice(0, MAX_NAMED).map(({ entry: { id, identity } }) => `${identity.rule} ${identity.kind === 'rendered' ? `${renderedAt(identity.platform, identity)} ` : ''}[${shortId(id)}]`);
    return [`${all.length} as ${WHY_KEPT[by]} (${named.join(', ')}${all.length > MAX_NAMED ? `, and ${all.length - MAX_NAMED} more` : ''})`];
  });
  return withHint(
    `baseline: kept ${kept.length} ${one ? 'entry' : 'entries'} whose finding is gone, but not shown to be fixed: ${groups.join('; ')}`,
    `a later run that can judge ${one ? 'it removes it if it is' : 'them removes those that are'} fixed`,
  );
}

/**
 * What the run was asked for that the report doesn't record: `platforms` as passed to runCheck ([] = core only). `text`
 * turns a finding's message or a unit's detail, as the report stores it (an izzy-ds command in cliCommand's form), into
 * what the reader's terminal shows: the check command passes printedTexts' rewrite; absent, the stored text.
 */
export interface FormatOptions {
  platforms?: readonly Platform[];
  text?: Text;
}

// ' (M by exception)' when the run had any rendered exception; '' otherwise, so a run without one reads as before
function byException(report: CheckReport): string {
  if ((report.exceptions ?? []).length === 0) return '';
  return ` (${report.suppressions.filter((f) => f.suppression?.exception !== undefined).length} by exception)`;
}

export function formatHuman(report: CheckReport, run: FormatOptions = {}): string {
  const ev = report.evaluation;
  const coreOnly = run.platforms !== undefined && run.platforms.length === 0 ? ' · core only' : '';
  const text = run.text ?? ((s: string) => s);
  const lines = [`izzy-ds check · tier ${report.tier} · stages ${report.stages.join(', ') || '-'}${coreOnly}`];
  for (const u of ev.errors) lines.push(unitLine('ERROR', u, text));
  for (const u of ev.blockingNotRun) lines.push(unitLine('NOT-RUN', u, text));
  // GAP is the config's own word: a not-run unit a gap excused, with the gap's reason, so a passing check still says what did not run.
  // The reason is the developer's own config text, shown as written: never rewritten by `text` (pinned2)
  for (const g of ev.excused) lines.push(unitLine('GAP', { unit: g.unit, detail: g.reason }, (s) => s));
  for (const u of ev.blockingFails) lines.push(unitLine('FAIL', u, text));
  for (const u of ev.skippedLocally) lines.push(unitLine('CI-ONLY', u, text));
  // what a judged unit asks of the reader: the one line a passing unit can have, and beside a failing unit's findings
  for (const u of report.results) if ((u.outcome === 'pass' || u.outcome === 'fail') && u.advice !== undefined) lines.push(unitLine('ADVICE', { unit: u.unit, detail: u.advice }, text));
  for (const f of ev.newFindings) lines.push(findingLine('FAIL', f, text));
  for (const f of ev.observed) lines.push(findingLine('OBSERVE', f, text));
  for (const f of report.suppressions) {
    const reason = f.suppression?.reason;
    const ex = f.suppression?.exception;
    // a spec's rendered exception names itself and its evidence (issue #160): suppressed, never hidden
    const by = ex ? `  (exception ${escapeControls(f.suppression!.marker)}; evidence ${escapeControls(ex.evidence.join(', '))})` : '';
    // the same words as on a FAIL line: a team that narrows `elements: all` reads the name here
    const note = exceptionNameNote(f);
    const named = note === undefined ? '' : `  (${text(escapeControls(note))})`;
    lines.push(`${tag('SUPPRESS')}${escapeControls(f.rule)}  ${location(f)}  ${reason ? escapeControls(reason) : '-'}${named}${by}`);
  }
  // every rendered exception of the run, with its status: matched, unmatched, not-judged (and why), expired, refused
  const exceptions = report.exceptions ?? [];
  for (const e of exceptions) {
    const where = `${e.platform} ${e.component}/${e.states.join(',')}`;
    const verdict = e.status === 'matched' ? e.detail : `${e.status}: ${e.detail}`;
    lines.push(`${tag('EXCEPT')}${escapeControls(e.rule)}  ${escapeControls(where)}  ${escapeControls(verdict)}  [rendered-exceptions[${e.index}] in ${escapeControls(e.file)}]`);
  }

  for (const p of PLATFORM_ORDER) {
    const c = report.coverage.platforms[p];
    if (c === undefined) continue;
    // 'Component/state' entries; a component name never contains '/'
    const components = new Set([...c.states.map((s) => s.slice(0, s.indexOf('/'))), ...c.cached]).size;
    lines.push(
      `coverage ${p}  ${c.sourceUnits} source units · ${components} components, ${c.states.length} states, ` +
        `${c.configs.length} configurations (${c.cached.length} cached) · ${c.other.length} other units`,
    );
  }

  // Every distinct not-run unit the lines above name, the ci-only and excused ones included: evaluate's synthetic
  // '<scope>:none' units are in no result list, whether they block or a gap excuses them (issue #34).
  const notRun = new Set([
    ...report.results.filter((r) => r.outcome === 'not-run').map((r) => r.unit),
    ...[...ev.blockingNotRun, ...ev.skippedLocally, ...ev.excused].map((r) => r.unit),
  ]);
  const baselined = report.findings.filter((f) => f.baselined).length;
  lines.push(
    `${ev.newFindings.length} new · ${baselined} baselined · ${ev.observed.length} observed · ` +
      `${report.suppressions.length} suppressed${byException(report)} · ${ev.errors.length} errors · ` +
      `${notRun.size} not-run (${ev.blockingNotRun.length} blocking) · ` +
      `${ev.skippedLocally.length} ci-only → exit ${ev.exitCode}`,
  );
  return `${lines.join('\n')}\n`;
}
