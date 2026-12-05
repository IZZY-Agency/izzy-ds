// The rendered stage's pure parts (Plan 4 Task 12, round 2, row 9): the plan's units and each outcome's units. The
// project is test/fixtures/web-static (test inputs); the outcomes and themes here are test inputs written in the test.
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AdapterContext } from '../../../src/core/adapter.js';
import { loadConfig } from '../../../src/core/config.js';
import type { Finding, RenderConfig } from '../../../src/core/types.js';
import { renderedUnitId } from '../../../src/check/units.js';
import { webOptionsSchema, type WebOptions } from '../../../src/adapters/web/options.js';
import { renderMatrix } from '../../../src/adapters/web/rendered/matrix.js';
import type { RenderUnit, UnitOutcome } from '../../../src/adapters/web/rendered/plan-file.js';
import { impeccableByUnit, planUnits, unitResults } from '../../../src/adapters/web/rendered/run-rendered.js';
import type { ThemesManifest } from '../../../src/adapters/web/tokens/output.js';
import { STORED_CLI as CLI } from '../../lifecycle/helpers/printed.js';

const root = realpathSync(path.join(import.meta.dirname, '../../fixtures/web-static'));
const BASE = 'http://127.0.0.1:4391';
const DARK_EN: RenderConfig = { brand: 'fx', appearance: 'dark', direction: 'ltr', textSize: 'default', locale: 'en' };

async function ctxOf(tier: 'pr' | 'nightly'): Promise<AdapterContext<WebOptions>> {
  const config = await loadConfig(root);
  // the fields planUnits reads: the config, the options and the tier
  return { root, config, options: webOptionsSchema.parse(config.platforms.web?.options ?? {}), tier, scope: { all: true } } as unknown as AdapterContext<WebOptions>;
}
// test input: a theme whose DESIGN.md projection is high-contrast, which the pr matrix leaves out
const HC_PROJECTION: ThemesManifest = {
  v: 1, prefix: 'fx', brands: ['fx'], appearances: ['dark', 'light', 'high-contrast'], default: { brand: 'fx', appearance: 'dark' },
  projection: { brand: 'fx', appearance: 'high-contrast' }, tailwind: {},
};
// test input: one unit of the plan
const unitWith = (checks: RenderUnit['checks'], extra: Partial<RenderUnit> = {}): RenderUnit => ({
  id: renderedUnitId('web', 'Button', 'default', DARK_EN), component: 'Button', state: 'default', config: DARK_EN, url: `${BASE}/x`, checks,
  forcedColors: false, screenshot: 'Button-default-x', ...extra,
});
const motionFinding = (u: RenderUnit): Finding => ({
  rule: 'web/looping-animation', scope: 'web', stage: 'rendered', message: 'test input', render: { component: u.component, state: u.state, config: u.config, element: 'body > span:nth-of-type(1)' },
});

describe('planUnits', () => {
  it('adds a checks: [] unit at the projection for every entry and route the matrix lacks it for', async () => {
    const ctx = await ctxOf('pr');
    const configs = renderMatrix(HC_PROJECTION, ctx.config, 'en-XA', 'pr');
    const { units, projection } = planUnits(ctx, HC_PROJECTION, configs, [{ component: 'Button', state: 'default' }], ['/{locale}/list/'], BASE);
    expect(projection).toEqual({ ...DARK_EN, appearance: 'high-contrast' });
    expect(configs.some((c) => c.appearance === 'high-contrast' && c.locale === 'en')).toBe(false);
    const entry = units.find((u) => u.id === renderedUnitId('web', 'Button', 'default', projection));
    expect(entry).toMatchObject({ checks: [], forcedColors: false, url: `${BASE}/en/izzy-ds/states/Button/default/?brand=fx&theme=high-contrast&dir=ltr` });
    const route = units.find((u) => u.route === '/{locale}/list/' && u.config.appearance === 'high-contrast');
    expect(route).toMatchObject({ checks: [], state: 'route', component: '/{locale}/list/' });
  });

  it('at nightly gives each entry of a states-route gallery a forced-colours unit, and a Storybook gallery none', async () => {
    const ctx = await ctxOf('nightly');
    const configs = renderMatrix(HC_PROJECTION, ctx.config, 'en-XA', 'nightly');
    const entries = [{ component: 'Button', state: 'default', storyId: 'button--default' }];
    const forced =(c: AdapterContext<WebOptions>) => planUnits(c, HC_PROJECTION, configs, entries, [], BASE).units.filter((u) => u.forcedColors || u.id.endsWith('#forced-colors'));
    expect(forced(ctx)).toMatchObject([{ id: renderedUnitId('web', 'Button', 'default', DARK_EN, 'forced-colors'), checks: ['axe'], forcedColors: true, screenshot: '' }]);
    const storybook = webOptionsSchema.parse({ rendered: { gallery: { kind: 'storybook', configDir: '.storybook', staticDir: 'storybook-static' }, build: null, serve: null, baseUrl: null, routes: [] } });
    expect(forced({ ...ctx, options: storybook })).toEqual([]);
  });

  it('adds none where the matrix has the projection already', async () => {
    const ctx = await ctxOf('pr');
    const themes = { ...HC_PROJECTION, appearances: ['dark', 'light'], projection: { brand: 'fx', appearance: 'light' } };
    const configs = renderMatrix(themes, ctx.config, 'en-XA', 'pr');
    const { units } = planUnits(ctx, themes, configs, [{ component: 'Button', state: 'default' }], [], BASE);
    expect(units.filter((u) => u.checks.length === 0)).toEqual([]);
  });
});

describe('unitResults', () => {
  it("adds the motion pass's notes to the detail and leaves the outcome as the findings make it", () => {
    const u = unitWith(['visual', 'motion']);
    const notes = ['hover scale: stopped at its time budget after judging 3 of 300 elements'];
    const pass: UnitOutcome = { id: u.id, motion: [], motionNotes: notes };
    expect(unitResults(u, pass, undefined, true, CLI).find((r) => r.unit === u.id)).toMatchObject({ outcome: 'pass', detail: notes[0], findings: [] });
    const fail: UnitOutcome = { id: u.id, motion: [motionFinding(u)], motionNotes: notes };
    expect(unitResults(u, fail, undefined, true, CLI).find((r) => r.unit === u.id)).toMatchObject({ outcome: 'fail', detail: notes[0] });
  });

  it("a forced-colours unit says colours weren't judged there, whatever its outcome, and no other unit does", () => {
    const note = "axe color-contrast, color-contrast-enhanced and link-in-text-block not judged under forced colours: the palette is the user's, and axe reads the author's colours";
    const forced = unitWith(['axe'], { forcedColors: true, screenshot: '' });
    expect(unitResults(forced, { id: forced.id, axe: [] }, undefined, true, CLI)).toMatchObject([{ outcome: 'pass', detail: note }]);
    const defect = { rule: 'image-alt', impact: 'critical', target: 'img', help: 'test input' };
    expect(unitResults(forced, { id: forced.id, axe: [defect] }, undefined, true, CLI)).toMatchObject([{ outcome: 'fail', detail: note }]);
    // a unit whose visit failed judged nothing at all: its error stands alone
    expect(unitResults(forced, { id: forced.id, error: 'test input' }, undefined, true, CLI)).toMatchObject([{ outcome: 'error', detail: 'test input' }]);
    const normal = unitWith(['axe'], { screenshot: '' });
    expect(unitResults(normal, { id: normal.id, axe: [] }, undefined, true, CLI)[0]).not.toHaveProperty('detail');
  });

  it('reports a component unit only when it carries a check; a screenshot-only unit is its screenshot unit alone', () => {
    const shotOnly = unitWith(['visual']);
    expect(unitResults(shotOnly, { id: shotOnly.id, visual: { status: 'match' } }, undefined, true, CLI).map((r) => [r.unit, r.outcome])).toEqual([
      [renderedUnitId('web', 'Button', 'default', DARK_EN, 'screenshot'), 'pass'],
    ]);
    const impeccableOnly = unitWith([]);
    expect(unitResults(impeccableOnly, { id: impeccableOnly.id }, { findings: [] }, true, CLI).map((r) => [r.unit, r.outcome])).toEqual([[impeccableOnly.id, 'pass']]);
  });

  // pinned2: a screenshot finding names izzy-ds in the stored form it is given (cliCommand's, no checkout path); check's
  // terminal output rewrites it for the reader
  it('a missing screenshot names the pinned izzy-ds the caller hands it', () => {
    const u = unitWith(['visual']);
    const [shot] = unitResults(u, { id: u.id, visual: { status: 'missing' } }, undefined, true, `${CLI} web update-screenshots`);
    expect(shot!.findings.map((f) => f.message)).toEqual([`no committed screenshot ${u.screenshot}.png; run ${CLI} web update-screenshots on linux (the pinned CI image) and commit it`]);
  });

  it("an HTTP error is the error of each of the unit's units", () => {
    const u = unitWith(['visual', 'axe']);
    const o: UnitOutcome = { id: u.id, error: `${BASE}/x answered HTTP 404` };
    expect(unitResults(u, o, undefined, true, CLI).map((r) => [r.outcome, r.detail, r.findings])).toEqual([
      ['error', `${BASE}/x answered HTTP 404`, []],
      ['error', `${BASE}/x answered HTTP 404`, []],
    ]);
  });
});

describe('impeccableByUnit', () => {
  it("an impeccable error is one web:rendered:impeccable error unit, and the projection units list impeccable as not run", () => {
    const u = unitWith(['visual', 'axe']);
    const mapped = impeccableByUnit([u], { error: 'impeccable timed out after 120 s' }, root);
    expect(mapped.unit).toEqual({ unit: 'web:rendered:impeccable', scope: 'web', stage: 'rendered', outcome: 'error', findings: [], detail: 'impeccable timed out after 120 s' });
    const main = unitResults(u, { id: u.id, axe: [] }, mapped.byId.get(u.id), false, CLI).find((r) => r.unit === u.id);
    expect(main).toMatchObject({ outcome: 'not-run', detail: "impeccable didn't run (web:rendered:impeccable)" });
  });

  it("puts impeccable's findings on the unit whose URL it scanned", () => {
    const u = unitWith([]);
    const raw = [{
      antipattern: 'low-contrast', name: 'Low contrast text', description: 'test input', severity: 'warning', category: 'quality', file: u.url, line: 0,
      snippet: '1.3:1 (need 4.5:1)', selector: 'p',
    }];
    const mapped = impeccableByUnit([u], { raw, failed: [] }, root);
    expect(mapped.unit).toBeNull();
    const findings = (mapped.byId.get(u.id) as { findings: Finding[] }).findings;
    expect(findings.map((f) => [f.rule, f.render?.element, f.stage])).toEqual([['web/impeccable/low-contrast', 'p', 'rendered']]);
  });
});
