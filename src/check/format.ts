// The human form of a check report (spec §7.1): what blocks, what was observed or suppressed, what ran, and the exit
// code. `check --json` prints the report itself instead.
import type { Finding } from '../core/types.js';
import type { FingerprintedFinding } from './baseline.js';
import { PLATFORM_ORDER } from './prepare.js';
import type { CheckReport } from './report.js';

/** The first 12 hex characters of a 'sha256:<hex>' id: what `--accept` takes and the human report prints. */
export function shortId(id: string): string {
  return (id.startsWith('sha256:') ? id.slice('sha256:'.length) : id).slice(0, 12);
}

// Every tag is padded to one width, so the fields after it line up.
const tag = (t: string): string => `${t.padEnd(8)} `;
const unitLine = (t: string, u: { unit: string; detail?: string }): string => `${tag(t)}${u.unit}  ${u.detail || '-'}`;

/** Source: 'file:line', 'file' or '-'. Rendered: '<platform> <component>/<state> @<config>' and the element, if any. */
function location(f: Finding): string {
  if (f.render !== undefined) {
    const { component, state, config, element } = f.render;
    const at = `${f.scope} ${component}/${state} @${config.brand},${config.appearance},${config.direction},${config.textSize},${config.locale}`;
    return element ? `${at} ${element}` : at;
  }
  if (!f.file) return '-';
  return f.line !== undefined ? `${f.file}:${f.line}` : f.file;
}

const findingLine = (t: string, f: Finding): string =>
  `${tag(t)}${f.rule}  ${location(f)}  ${f.message}  [${shortId((f as FingerprintedFinding).id)}]`;

export function formatHuman(report: CheckReport): string {
  const ev = report.evaluation;
  const lines = [`izzy-ds check · tier ${report.tier} · stages ${report.stages.join(', ') || '-'}`];
  for (const u of ev.errors) lines.push(unitLine('ERROR', u));
  for (const u of ev.blockingNotRun) lines.push(unitLine('NOT-RUN', u));
  for (const u of ev.blockingFails) lines.push(unitLine('FAIL', u));
  for (const u of ev.skippedLocally) lines.push(unitLine('CI-ONLY', u));
  for (const f of ev.newFindings) lines.push(findingLine('FAIL', f));
  for (const f of ev.observed) lines.push(findingLine('OBSERVE', f));
  for (const f of report.suppressions) lines.push(`${tag('SUPPRESS')}${f.rule}  ${location(f)}  ${f.suppression?.reason ?? '-'}`);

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

  // Every not-run unit, the ci-only ones included; evaluate's synthetic '<scope>:none' units are in no result list.
  const notRunResults = report.results.filter((r) => r.outcome === 'not-run');
  const listed = new Set(notRunResults.map((r) => r.unit));
  const synthetic = [...ev.blockingNotRun, ...ev.skippedLocally].filter((r) => !listed.has(r.unit)).length;
  const baselined = report.findings.filter((f) => f.baselined).length;
  lines.push(
    `${ev.newFindings.length} new · ${baselined} baselined · ${ev.observed.length} observed · ` +
      `${report.suppressions.length} suppressed · ${ev.errors.length} errors · ` +
      `${notRunResults.length + synthetic} not-run (${ev.blockingNotRun.length} blocking) · ` +
      `${ev.skippedLocally.length} ci-only → exit ${ev.exitCode}`,
  );
  return `${lines.join('\n')}\n`;
}
