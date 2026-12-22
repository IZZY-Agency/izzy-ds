// A spec's rendered exception end to end on the web (issue #160): runCheck with the real web adapter renders a copy of
// test/fixtures/web-static (its pages are test inputs, labelled in its README) in a real browser. The fixture's
// Button/disabled page draws #777 on #888, so axe reports web/axe/color-contrast there; the copy's Button spec gets an
// exception (a test input) for that rule at that state and the fixture's default configuration.
// Needs `npm run build` first (the copy, inside the package, resolves izzy-ds/web/rendered to dist through the
// package's self-reference) and Playwright's Chromium. The fixture's server listens on its fixed port 4391.
import { cpSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { webAdapter } from '../../src/adapters/web/index.js';
import { formatHuman } from '../../src/check/format.js';
import type { CheckReport } from '../../src/check/report.js';
import { runCheck } from '../../src/check/run.js';
import { renderedUnitId } from '../../src/check/units.js';
import type { RenderConfig } from '../../src/core/types.js';
import { acquirePortLock, answers, materializeKitFiles, PORT_WAIT_MS } from '../adapters/web/helpers.js';
import { tempDir } from '../helpers/temp.js';

const FIXTURE = realpathSync(path.join(import.meta.dirname, '../fixtures/web-static'));
const PACKAGE = realpathSync(path.join(import.meta.dirname, '../..'));
const PORT = 4391;
const DARK_EN: RenderConfig = { brand: 'fx', appearance: 'dark', direction: 'ltr', textSize: 'default', locale: 'en' };
// the pseudo-locale page at the same state, where the fixture's untranslated title is a web/hard-coded-string too
const DARK_XA: RenderConfig = { ...DARK_EN, locale: 'en-XA' };
const REASON = 'IZZY (2026-12-22): test input; the fixture draws #777 on #888 on purpose';
const EXCEPTION = [
  'rendered-exceptions: # test input',
  '  - platform: web',
  '    rule: web/axe/color-contrast',
  '    states: [disabled]',
  "    configurations: ['fx,dark,ltr,default,en', 'fx,dark,ltr,default,en-XA']",
  '    elements: all',
  `    reason: '${REASON}'`,
  '    evidence: [https://github.com/IZZY-Agency/izzy-ds/issues/160]',
].join('\n');

let release: (() => void) | undefined;
let report: CheckReport;

beforeAll(async () => {
  release = await acquirePortLock(PORT, PORT_WAIT_MS);
  if (await answers(`http://127.0.0.1:${PORT}`)) throw new Error(`port ${PORT} already answers: another process holds the fixture's port`);
  const root = tempDir('.rendered-exceptions-', PACKAGE);
  cpSync(FIXTURE, root, { recursive: true });
  const specFile = path.join(root, 'specs/components/button.md');
  const spec = readFileSync(specFile, 'utf8');
  writeFileSync(specFile, spec.replace('implementations:', `${EXCEPTION}\nimplementations:`));
  materializeKitFiles(root);
  report = await runCheck(
    { root, tier: 'pr', scope: { all: true }, stages: ['rendered'], platforms: ['web'] },
    // `builds`: a read-only run renders only with it (issue #172)
    { readOnly: true, builds: true, env: {}, deps: { adapters: [webAdapter], coreChecks: [] } },
  );
}, PORT_WAIT_MS);
afterAll(() => release?.());

describe('a rendered exception on a real web render', () => {
  const at = (f: { render?: { component: string; state: string; config: RenderConfig } }, c: RenderConfig) =>
    f.render?.component === 'Button' && f.render.state === 'disabled' && JSON.stringify(f.render.config) === JSON.stringify(c);
  const selected = (f: { render?: { component: string; state: string; config: RenderConfig } }) => at(f, DARK_EN) || at(f, DARK_XA);

  it('the rendered stage ran', () => {
    expect(report.evaluation.errors.map((u) => `${u.unit}: ${u.detail}`)).toEqual([]);
  });

  it("suppresses axe's color-contrast at Button/disabled in both selected configurations, naming the exception", () => {
    const suppressed = report.suppressions.filter((f) => f.rule === 'web/axe/color-contrast' && selected(f));
    expect(suppressed.filter((f) => at(f, DARK_EN)).length).toBeGreaterThan(0);
    expect(suppressed.filter((f) => at(f, DARK_XA)).length).toBeGreaterThan(0);
    for (const f of suppressed) {
      expect(f.suppression).toEqual({
        marker: 'rendered-exceptions[0] in specs/components/button.md', reason: REASON,
        exception: { file: 'specs/components/button.md', index: 0, evidence: ['https://github.com/IZZY-Agency/izzy-ds/issues/160'] },
      });
    }
    expect(report.suppressions.filter((f) => !selected(f) || f.rule !== 'web/axe/color-contrast')).toEqual([]);
    expect(report.findings.filter((f) => f.rule === 'web/axe/color-contrast' && selected(f))).toEqual([]);
    expect(report.exceptions).toEqual([expect.objectContaining({ status: 'matched', unmatchedStates: [], matched: suppressed.map((f) => f.id).sort() })]);
  });

  // review finding 15: the unit that lost its axe finding still fails by the rule the exception doesn't name
  it('leaves every other finding failing: web/hard-coded-string at the same unit, color-contrast elsewhere', () => {
    const u = report.results.find((r) => r.unit === renderedUnitId('web', 'Button', 'disabled', DARK_XA));
    expect(u?.outcome).toBe('fail');
    expect([...new Set(u?.findings.map((f) => f.rule))]).toEqual(['web/hard-coded-string']);
    const elsewhere = report.findings.filter((f) => f.rule === 'web/axe/color-contrast' && !selected(f));
    expect(elsewhere.length).toBeGreaterThan(0); // the light pages draw the same colours
  });

  it('prints the suppression and the exception', () => {
    const text = formatHuman(report);
    expect(text).toMatch(/^SUPPRESS +web\/axe\/color-contrast +web Button\/disabled @fx,dark,ltr,default,en .*\(exception rendered-exceptions\[0\] in specs\/components\/button\.md; evidence https:/m);
    expect(text).toMatch(/^EXCEPT +web\/axe\/color-contrast +web Button\/disabled +matched \d+ findings?/m);
  });
});
