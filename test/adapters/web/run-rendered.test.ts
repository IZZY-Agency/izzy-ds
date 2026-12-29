// The rendered stage's pure parts (Plan 4 Task 12, round 2, row 9): the plan's units and each outcome's units. The
// project is test/fixtures/web-static (test inputs); the outcomes and themes here are test inputs written in the test.
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AdapterContext } from '../../../src/core/adapter.js';
import { loadConfig } from '../../../src/core/config.js';
import { evaluate } from '../../../src/core/outcomes.js';
import type { Finding, Level, RenderConfig } from '../../../src/core/types.js';
import { fingerprintAll } from '../../../src/check/baseline.js';
import { parseRenderedUnitId, renderedUnitId } from '../../../src/check/units.js';
import { webOptionsSchema, type WebOptions } from '../../../src/adapters/web/options.js';
import { renderMatrix } from '../../../src/adapters/web/rendered/matrix.js';
import { AXE_RULES, type RenderUnit, type UnitOutcome } from '../../../src/adapters/web/rendered/plan-file.js';
import { impeccableByUnit, plannedResults, planUnits, unitResults } from '../../../src/adapters/web/rendered/run-rendered.js';
import { axeUnjudged } from '../../../src/adapters/web/rendered/suite.js';
import { cacheKey, readCache, writeCache } from '../../../src/check/cache.js';
import { UNJUDGED_MOST, unjudgedItems, unjudgedSize } from '../../../src/core/unjudged.js';
import type { ThemesManifest } from '../../../src/adapters/web/tokens/output.js';
import { makeRepo, removeRepo } from '../../support/repo.js';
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
  screenshot: 'Button-default-x', ...extra,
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
    expect(entry).toMatchObject({ checks: [], url: `${BASE}/en/izzy-ds/states/Button/default/?brand=fx&theme=high-contrast&dir=ltr` });
    const route = units.find((u) => u.route === '/{locale}/list/' && u.config.appearance === 'high-contrast');
    expect(route).toMatchObject({ checks: [], state: 'route', component: '/{locale}/list/' });
  });

  it('at nightly plans no forced-colours unit, for a states-route gallery or a Storybook one (PR #60)', async () => {
    const ctx = await ctxOf('nightly');
    const configs = renderMatrix(HC_PROJECTION, ctx.config, 'en-XA', 'nightly');
    const entries = [{ component: 'Button', state: 'default', storyId: 'button--default' }];
    const forced =(c: AdapterContext<WebOptions>) => planUnits(c, HC_PROJECTION, configs, entries, [], BASE).units.filter((u) => u.id.endsWith('#forced-colors'));
    expect(forced(ctx)).toEqual([]);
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

describe('planUnits with the default looks', () => {
  it('adds one reflow and one text spacing unit per entry and route and look, beside the matrix, and none without looks (issues #125, #126)', async () => {
    const ctx = await ctxOf('pr');
    const themes = { ...HC_PROJECTION, appearances: ['dark', 'light'], projection: { brand: 'fx', appearance: 'dark' } };
    const configs = renderMatrix(themes, ctx.config, 'en-XA', 'pr');
    const plan = (looks: RenderConfig[]) => planUnits(ctx, themes, configs, [{ component: 'Button', state: 'default' }], ['/{locale}/list/'], BASE, looks).units;
    const extra = plan([DARK_EN]).filter((u) => !plan([]).some((v) => v.id === u.id));
    expect(extra.map((u) => [u.id, u.checks, u.screenshot, u.config])).toEqual([
      [renderedUnitId('web', 'Button', 'default', DARK_EN, 'reflow'), ['reflow'], '', DARK_EN],
      ['web:rendered:route:/{locale}/list/@fx,dark,ltr,default,en#reflow', ['reflow'], '', DARK_EN],
      [renderedUnitId('web', 'Button', 'default', DARK_EN, 'text-spacing'), ['text-spacing'], '', DARK_EN],
      ['web:rendered:route:/{locale}/list/@fx,dark,ltr,default,en#text-spacing', ['text-spacing'], '', DARK_EN],
      // a state's alone: axe judges no route (#79), at 320 px either (issue #270)
      [renderedUnitId('web', 'Button', 'default', DARK_EN, 'axe-320'), ['axe-320'], '', DARK_EN],
    ]);
    const urls = plan([]).filter((u) => u.config.appearance === 'dark' && u.config.locale === 'en' && u.config.textSize === 'default').map((u) => u.url);
    expect(extra.map((u) => u.url)).toEqual([...urls, ...urls, urls[0]]);
  });

  it("asks for no axe at 320 px in a Storybook gallery, whose axe is Storybook's addon (issue #270)", async () => {
    const ctx = await ctxOf('pr');
    const storybook = { ...ctx, options: webOptionsSchema.parse({ ...ctx.options, rendered: { ...ctx.options.rendered, serve: null, baseUrl: null, gallery: { kind: 'storybook', configDir: '.storybook', staticDir: 'storybook-static' } } }) };
    const { units } = planUnits(storybook, HC_PROJECTION, [], [{ component: 'Button', state: 'default', storyId: 'button--default' }], [], BASE, [DARK_EN]);
    expect(units.filter((u) => u.checks.length > 0).map((u) => [u.checks, u.gallery])).toEqual([[['reflow'], 'storybook'], [['text-spacing'], 'storybook']]);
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

  // review finding 1 of #160: a fail unit holds only its findings, so suppressing or baselining every one of them can't
  // hide a check that didn't run beside them
  it('a check that did not run beside a finding is its own not-run unit; the fail unit holds only the findings', () => {
    const XA: RenderConfig = { ...DARK_EN, locale: 'en-XA' };
    const u = unitWith(['visual', 'axe', 'pseudo'], { id: renderedUnitId('web', 'Button', 'default', XA), config: XA });
    const axe = [{ rule: 'color-contrast', impact: 'serious', target: 'button', help: 'test input' }];
    const o: UnitOutcome = { id: u.id, axe, pseudo: { wired: false, hardCoded: [] }, visual: { status: 'match' } };
    const out = unitResults(u, o, undefined, true, CLI);
    expect(out.map((r) => [r.unit, r.outcome, r.detail, r.findings.map((f) => f.rule)])).toEqual([
      [u.id, 'fail', undefined, ['web/axe/color-contrast']],
      [renderedUnitId('web', 'Button', 'default', XA, 'pseudo-locale'), 'not-run', 'pseudo-locale not loaded on this page', []],
      [renderedUnitId('web', 'Button', 'default', XA, 'screenshot'), 'pass', undefined, []],
    ]);
    // impeccable that didn't run beside an axe finding: its own unit too
    const imp = unitResults(unitWith(['axe']), { id: u.id, axe }, { error: 'test input' }, true, CLI);
    expect(imp.map((r) => [r.unit, r.outcome])).toEqual([
      [renderedUnitId('web', 'Button', 'default', DARK_EN), 'fail'],
      [renderedUnitId('web', 'Button', 'default', DARK_EN, 'impeccable'), 'not-run'],
    ]);
    // a route's sibling unit takes the route unit's id with the check
    const route = unitWith(['axe', 'pseudo'], { id: `web:rendered:route:/x@fx,dark,ltr,default,en-XA`, route: '/x', config: XA });
    expect(unitResults(route, { ...o, id: route.id }, undefined, true, CLI).map((r) => r.unit)).toEqual([route.id, `${route.id}#pseudo-locale`]);
  });

  it('a check that did not run with no finding beside it leaves the unit not-run, as before', () => {
    const u = unitWith(['axe', 'pseudo']);
    expect(unitResults(u, { id: u.id, axe: [], pseudo: { wired: false, hardCoded: [] } }, undefined, true, CLI)).toEqual([
      { unit: u.id, scope: 'web', stage: 'rendered', outcome: 'not-run', findings: [], detail: 'pseudo-locale not loaded on this page' },
    ]);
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

// review finding 5 of #160: the ground the core's exception judgement stands on. In a nightly run, every planned
// configuration of every entry leaves a unit; one whose render is missing is an error there, never silence.
describe('plannedResults', () => {
  it('at nightly, every planned (component, state, configuration) has a unit, and a missing render is an error', async () => {
    const ctx = await ctxOf('nightly');
    const configs = renderMatrix(HC_PROJECTION, ctx.config, 'en-XA', 'nightly');
    const entries = [{ component: 'Button', state: 'default' }, { component: 'Button', state: 'disabled' }];
    const { units } = planUnits(ctx, HC_PROJECTION, configs, entries, [], BASE);
    const lost = units.find((u) => u.config.appearance === 'high-contrast' && u.state === 'disabled')!;
    const outcomes = new Map(units.map((u) => [u.id, u === lost ? null : { id: u.id, axe: [], pseudo: { wired: true, hardCoded: [] }, motion: [], visual: { status: 'match' as const } }]));
    const out = plannedResults(units, outcomes, () => 'test input: Playwright wrote no result for this unit', new Map(), true, CLI);
    for (const e of entries) {
      for (const c of configs) {
        const at = out.filter((r) => {
          const u = parseRenderedUnitId(r.unit);
          return u?.component === e.component && u.state === e.state && JSON.stringify(u.config) === JSON.stringify(c);
        });
        expect(at.length, `${e.component}/${e.state} @${JSON.stringify(c)}`).toBeGreaterThan(0);
      }
    }
    expect(out.filter((r) => r.unit.startsWith(lost.id)).map((r) => [r.outcome, r.detail])).toEqual([
      ['error', 'test input: Playwright wrote no result for this unit'],
      ['error', 'test input: Playwright wrote no result for this unit'],
    ]);
  });
});

// issue #270: axe at 320 px, a visit and a unit of its own
describe('axe at 320 px', () => {
  const node = (rule: string, target: string) => ({ rule, impact: 'serious', target, help: 'test input' });
  const state = unitWith(['visual', 'axe']);
  const own = unitWith(['axe-320'], { id: renderedUnitId('web', 'Button', 'default', DARK_EN, 'axe-320'), screenshot: '' });
  const NARROW: UnitOutcome = { id: own.id, axe: [node('target-size', 'a'), node('image-alt', 'img')] };
  const judge = (units: RenderUnit[], ...outcomes: UnitOutcome[]) => {
    const by = new Map<string, UnitOutcome | null>(units.map((u) => [u.id, outcomes.find((o) => o.id === u.id) ?? null]));
    return plannedResults(units, by, () => 'test input: no result', new Map(), true, CLI).find((r) => r.unit === own.id)!;
  };
  const rules = (r: { findings: Finding[] }) => r.findings.map((f) => `${f.rule} ${f.render!.element}`);
  const ALONE = ['web/axe-320/target-size a', 'web/axe-320/image-alt img'];

  it('leaves out what axe found at 1280 px too, by rule and element, and counts it', () => {
    const r = judge([state, own], { id: state.id, axe: [node('image-alt', 'img'), node('target-size', 'b'), node('link-name', 'a')] }, NARROW);
    expect(rules(r)).toEqual(['web/axe-320/target-size a']);
    expect(r.findings[0]).toMatchObject({ message: 'at 320 CSS px wide, and not at 1280: test input (axe target-size, serious)', render: { config: DARK_EN, check: 'axe-320' } });
    expect(r.detail).toBe("1 fault that axe found at 320 CSS px is there at 1280 too, and is a finding of the state's own unit");
    const all = judge([state, own], { id: state.id, axe: NARROW.axe! }, NARROW);
    expect([all.outcome, all.findings, all.detail]).toEqual(['pass', [], "2 faults that axe found at 320 CSS px are there at 1280 too, and are findings of the state's own unit"]);
  });

  // review 1 of #345, finding 1: a finding for such a target would be left out here, so no exception for it can ever match
  it("leaves out of what axe can't tell at 320 px what it found at 1280, by rule and element", () => {
    const why = 'test input';
    const left = [{ rule: 'web/axe-320/color-contrast', why, elements: ['a', 'b'] }, { rule: 'web/axe-320/label', why, elements: ['a'] }, { rule: 'web/axe-320/image-alt', why, elements: ['a'], more: true as const }];
    const narrow = { id: own.id, axe: [], axeUnjudged: left };
    const wide = { id: state.id, axe: ['color-contrast', 'label', 'image-alt'].map((rule) => node(rule, 'a')) };
    const r = judge([state, own], wide, narrow);
    expect(r.unjudged).toEqual([{ rule: 'web/axe-320/color-contrast', why, elements: ['b'] }, { rule: 'web/axe-320/image-alt', why, elements: [], more: true }]);
    expect([r.outcome, r.detail]).toEqual(['pass', undefined]);
    expect(judge([state, own], { id: state.id, axe: [node('color-contrast', 'a')] }, { ...narrow, axeUnjudged: [left[1]!] }).unjudged).toEqual([{ rule: 'web/axe-320/label', why, elements: ['a'] }]);
    expect(judge([state, own], { id: state.id, axe: [node('label', 'a')] }, { ...narrow, axeUnjudged: [left[1]!] })).not.toHaveProperty('unjudged');
    expect(judge([own], narrow).unjudged!.map((l) => l.elements)).toEqual([['a', 'b'], ['a'], ['a']]);
  });

  // nothing to compare with: every fault is reported, and none is said to be absent at 1280 px
  it.each<[string, RenderUnit[], UnitOutcome[]]>([
    ["the state's unit is not in this run (a stored pass)", [own], []],
    // the state's unit reports none of what axe found when it is an error, whatever the outcome holds (review of #311, finding 7)
    ["the state's unit is an error", [state, own], [{ id: state.id, error: 'test input', axe: NARROW.axe! }]],
    ["the state's unit is an error that found nothing", [state, own], [{ id: state.id, error: 'test input', axe: [] }]],
    ["another check of the state's unit has no result, which makes it an error", [unitWith(['axe', 'pseudo']), own], [{ id: state.id, axe: NARROW.axe! }]],
    ["the state's unit has no result", [state, own], []],
    ['axe did not run in it', [unitWith(['visual']), own], [{ id: state.id, visual: { status: 'match' } }]],
    ['axe is no check of it, though it passed', [unitWith(['pseudo']), own], [{ id: state.id, pseudo: { wired: true, hardCoded: [] } }]],
    ['axe ran in another look alone', [unitWith(['axe'], { id: 'web:rendered:Button/default@fx,light,ltr,default,en', config: { ...DARK_EN, appearance: 'light' } }), own],
      [{ id: 'web:rendered:Button/default@fx,light,ltr,default,en', axe: NARROW.axe! }]],
  ])('drops nothing where %s', (_, units, outcomes) => {
    const r = judge(units, ...outcomes, NARROW);
    expect(rules(r)).toEqual(ALONE);
    for (const f of r.findings) expect(f.message).toBe(`at 320 CSS px wide: test input (axe ${f.rule.split('/')[2]}, serious)`);
    expect(r.detail).toBe("axe has no result at 1280 CSS px in this run, so these faults may be there too");
  });

  // review 2 of #311, findings 3 and 4: axe judged a page whose animations were not known to be over
  const RUNNING = 'axe read the page while an animation was still running, so what it found can depend on the moment';
  const NO_FRAME = 'axe read the page before its animations were known to be over (it gave no animation frame in time), so what it found can depend on the moment';
  const WIDE_UNREST = 'at 1280 CSS px axe read the page before its animations were known to be over, so these faults may be there too';
  it.each<[string, UnitOutcome['axeUnrest'], UnitOutcome['axeUnrest'], string | undefined]>([
    ['at rest at both widths', undefined, undefined, undefined],
    ['an animation runs at 320 px', 'running', undefined, RUNNING],
    ['no frame at 320 px', 'no-frame', undefined, NO_FRAME],
    ['an animation runs at 1280 px', undefined, 'running', WIDE_UNREST],
    ['no frame at 1280 px', undefined, 'no-frame', WIDE_UNREST],
    ['not at rest at either', 'running', 'no-frame', `${RUNNING}; ${WIDE_UNREST}`],
  ])('says "not at 1280" only of two pages at rest: %s', (_, at320, at1280, detail) => {
    const unrest = (o: UnitOutcome, axeUnrest: UnitOutcome['axeUnrest']): UnitOutcome => (axeUnrest === undefined ? o : { ...o, axeUnrest });
    const r = judge([state, own], unrest({ id: state.id, axe: [] }, at1280), unrest(NARROW, at320));
    expect(rules(r)).toEqual(ALONE);
    for (const f of r.findings) expect(f.message.startsWith('at 320 CSS px wide, and not at 1280: ')).toBe(detail === undefined);
    expect(r.detail).toBe(detail);
  });
  it('still leaves out what both widths have, and then says nothing of the wide page', () => {
    const r = judge([state, own], { id: state.id, axe: NARROW.axe!, axeUnrest: 'running' }, NARROW);
    expect([r.outcome, r.detail]).toEqual(['pass', "2 faults that axe found at 320 CSS px are there at 1280 too, and are findings of the state's own unit"]);
  });
  it("the state's own unit says it too, with a finding or without one", () => {
    const of = (o: Partial<UnitOutcome>) => unitResults(unitWith(['axe']), { id: state.id, axe: [], ...o }, undefined, true, CLI)[0]!;
    expect([of({ axeUnrest: 'running' }).outcome, of({ axeUnrest: 'running' }).detail]).toEqual(['pass', RUNNING]);
    expect([of({ axeUnrest: 'no-frame', axe: NARROW.axe! }).outcome, of({ axeUnrest: 'no-frame', axe: NARROW.axe! }).detail]).toEqual(['fail', NO_FRAME]);
    expect(of({}).detail).toBeUndefined();
  });

  // issue #318: axe waits for a timer of the page after each rule, so it does not run where the page gives none back. Such an
  // axe has one unit of its own, whatever else the visit found (review 1 of #355, finding 4), and that one alone blocks
  const axeUnit = renderedUnitId('web', 'Button', 'default', DARK_EN, 'axe');
  const noTimer = (id: string, seconds: number) => `axe did not run: no timer of 0 ms called back within ${seconds} s (a fake clock holds them back, or the page was busy that long), and axe waits for one after each rule; ` +
    `give the state the browser's own clock, without a fake one, or, at level baseline, list ${id} in platforms.web.gaps with the reason`;
  const held = { axeNotRun: { noTimerWithin: 29_300 } };
  const POINTS = `axe did not run: see ${axeUnit}`;
  const notRun = { unit: axeUnit, scope: 'web', stage: 'rendered', outcome: 'not-run', findings: [], detail: noTimer(axeUnit, 29) };
  const base = { unit: state.id, scope: 'web', stage: 'rendered', partial: true };
  const pseudoFinding = { wired: true, hardCoded: [{ text: 'Plain', where: 'p' }] } as NonNullable<UnitOutcome['pseudo']>;
  it.each<[string, RenderUnit['checks'], Partial<UnitOutcome>, object]>([
    ['nothing else found', ['axe', 'pseudo', 'motion'], { pseudo: { wired: true, hardCoded: [] }, motion: [], motionNotes: ['test input: a note'] }, { outcome: 'pass', findings: [], detail: `${POINTS}; test input: a note` }],
    ['a finding of the motion pass', ['axe', 'motion'], { motion: [motionFinding(state)] }, { outcome: 'fail', findings: [motionFinding(state)], detail: POINTS }],
    ['a finding of the pseudo-locale', ['axe', 'pseudo'], { pseudo: pseudoFinding }, { outcome: 'fail', findings: [expect.objectContaining({ rule: 'web/hard-coded-string' })], detail: POINTS }],
    ['no pseudo-locale on the page', ['axe', 'pseudo'], { pseudo: { wired: false, hardCoded: [] } }, { outcome: 'not-run', findings: [], detail: `pseudo-locale not loaded on this page; ${POINTS}` }],
    ['axe alone planned', ['axe'], {}, { outcome: 'pass', findings: [], detail: `${POINTS}; no other check was planned for this unit` }],
  ])("an axe that did not run is not-run in its own unit, and the state's unit has only what ran: %s", (_, checks, o, own) => {
    expect(unitResults(unitWith(checks), { id: state.id, ...held, ...o }, undefined, true, CLI)).toEqual([{ ...base, ...own }, notRun]);
  });
  it('does not say that nothing else was planned beside a finding of impeccable', () => {
    const [own] = unitResults(unitWith(['axe']), { id: state.id, ...held }, { findings: [motionFinding(state)] }, true, CLI);
    expect([own!.outcome, own!.detail]).toEqual(['fail', POINTS]);
  });
  // where the visit never reported nobody knows whether axe could have run: the state's error stands, and no #axe is made up
  it("a visit without a result is the state's error alone", () => {
    const u = unitWith(['axe', 'motion']);
    expect(plannedResults([u], new Map([[u.id, null]]), () => 'test input: no result', new Map(), true, CLI).map((r) => [r.unit, r.outcome, r.detail])).toEqual([[u.id, 'error', 'test input: no result']]);
  });
  it('an axe that did not run at 320 px is not-run in its own unit, whatever the state\'s unit found', () => {
    const r = judge([state, own], { id: state.id, axe: NARROW.axe! }, { id: own.id, axeNotRun: { noTimerWithin: 19_600 } });
    expect([r.outcome, r.findings, r.detail]).toEqual(['not-run', [], noTimer(own.id, 20)]);
  });
  // The units of a state in the default look and what a run exits with: observe, baseline, baseline with both axe units listed as
  // gaps, strict. The tables in the description of #355 are these rows; the ids of a state are the same with a finding and without
  const HOVER = { motion: [], motionNotes: ['test input'], motionUnjudged: unjudgedItems('web/hover-scale', [{ why: 'test input', unknown: true }]) };
  const LOOP = { ...HOVER, motion: [motionFinding(state)] };
  it.each<[string, Partial<UnitOutcome>, Partial<UnitOutcome>, string[], number[]]>([
    ['frames held, nothing found', { axe: [], ...HOVER }, { axe: [] }, ['pass', '#axe-320 pass'], [0, 0, 0, 0]],
    ['frames held, a finding', { axe: [], ...LOOP }, { axe: [] }, ['fail', '#axe-320 pass'], [0, 1, 1, 1]],
    ['timers held, nothing found', { ...held, motion: [] }, held, ['pass', '#axe not-run', '#axe-320 not-run'], [0, 1, 0, 1]],
    ['both held, nothing found', { ...held, ...HOVER }, held, ['pass', '#axe not-run', '#axe-320 not-run'], [0, 1, 0, 1]],
    ['both held, a finding', { ...held, ...LOOP }, held, ['fail', '#axe not-run', '#axe-320 not-run'], [0, 1, 1, 1]],
    ['the visits ran out of time', { error: 'test input' }, { error: 'test input' }, ['error', '#axe-320 error'], [2, 2, 2, 2]],
  ])('the units and the exit codes: %s', (_, wide, narrow, want, codes) => {
    const units = [unitWith(['axe', 'motion']), own];
    const results = plannedResults(units, new Map([[state.id, { id: state.id, ...wide }], [own.id, { id: own.id, ...narrow }]]), () => 'test input: no result', new Map(), true, CLI);
    expect(results.map((r) => `${r.unit.slice(state.id.length)} ${r.outcome}`.trim())).toEqual(want);
    const gaps = [axeUnit, own.id].map((unit) => ({ unit, reason: 'test input' }));
    const exit = (level: Level, listed: typeof gaps = []) => evaluate(results, { web: { level, gaps: listed } }, () => false, { ci: true }).exitCode;
    expect([exit('observe'), exit('baseline'), exit('baseline', gaps), exit('strict')]).toEqual(codes);
  });
  // what the hover step left out: data an exception is judged by, and a result no later run may take for a whole one
  it.each([['pass', []], ['fail', [motionFinding(state)]]] as const)('a hover step that was left out or stopped is in the unit as data (%s)', (outcome, motion) => {
    const left = unjudgedItems('web/hover-scale', [{ why: 'test input', unknown: true }]);
    const [r] = unitResults(unitWith(['axe', 'motion']), { id: state.id, axe: [], motion: [...motion], motionNotes: ['test input: a note'], motionUnjudged: left }, undefined, true, CLI);
    expect(r).toEqual({ ...base, outcome, findings: [...motion], detail: 'test input: a note', unjudged: left });
  });
  // issue #354: axe judged the page without the frames in which it would wait for good
  const FRAME = 'body > main:nth-of-type(1) > iframe:nth-of-type(1)';
  const embed = (...names: string[]) => names.map((frame) => ({ frame }));
  const NO_SCRIPT = 'no script runs there, as in a sandbox without allow-scripts, and axe waits for a timer after each rule; not judged: what';
  it.each<[string, NonNullable<UnitOutcome['axeFramesLeft']>, string, true | undefined]>([
    ['one that runs no scripts', embed(FRAME), `axe left out the frame ${FRAME}: ${NO_SCRIPT} it shows, and its title; check that by hand`, undefined],
    ['one that gave no timer', [{ frame: FRAME, noTimerWithin: 7_900 }], `axe left out the frame ${FRAME}: no timer of 0 ms called back there within 7.9 s (a fake clock holds them back, or the page was busy that long), and axe waits for a timer after each rule; ` +
      "not judged: what it shows, and its title; give the frame's page the browser's own clock, without a fake one, or check that by hand", true],
    ['two', embed('a', 'b'), `axe left out the frames a, b: ${NO_SCRIPT} they show, and their title; check that by hand`, undefined],
    ['more than are named', embed(...Array.from({ length: 12 }, (_, i) => `f${i}`)), `axe left out the frames f0, f1, f2, f3, f4, f5, f6, f7, f8, f9 and 2 more: ${NO_SCRIPT} they show, and their title; check that by hand`, undefined],
    ['a name too long for a sentence', embed(`${'x'.repeat(10)}${'y'.repeat(300)}`), `axe left out the frame …${'y'.repeat(300)}: ${NO_SCRIPT} it shows, and its title; check that by hand`, undefined],
  ])('names a frame axe was kept out of, at either width, and stores no result that a busy moment may have made: %s', (_, axeFramesLeft, detail, partial) => {
    const left = [{ rule: 'web/axe-320/frame-title', why: 'test input', elements: [], more: true as const }];
    const [wide] = unitResults(unitWith(['axe', 'motion']), { id: state.id, axe: [], axeFramesLeft, motion: [motionFinding(state)] }, undefined, true, CLI);
    const narrow = judge([own], { id: own.id, axe: [], axeFramesLeft, axeUnjudged: left });
    expect([wide!.outcome, wide!.detail, wide!.partial, wide!.findings]).toEqual(['fail', detail, partial, [motionFinding(state)]]);
    expect([narrow.outcome, narrow.detail, narrow.partial, narrow.unjudged]).toEqual(['pass', detail, partial, left]);
  });
  it('names the frames of each reason in one sentence, with the least and the most time they had', () => {
    const late = Array.from({ length: 12 }, (_, i) => ({ frame: `t${i}`, noTimerWithin: 1500 + i * 1000 }));
    const [r] = unitResults(unitWith(['axe']), { id: state.id, axe: [], axeFramesLeft: [{ frame: 'a' }, ...late, { frame: 'u', noAnswerWithin: 8000 }, { frame: 'c' }] }, undefined, true, CLI);
    expect(r!.detail!.split(/(?=axe left out)/).map((s) => s.split(/ runs| \(/)[0])).toEqual([
      'axe left out the frames a, c: no script',
      'axe left out the frames t0, t1, t2, t3, t4, t5, t6, t7, t8, t9 and 2 more: no timer of 0 ms called back there within 1.5 to 13 s',
      'axe left out the frame u: no answer came from there, or from a frame inside, within 8 s',
    ]);
    expect(r!.detail!.match(/, and axe waits for a timer after each rule/g)).toHaveLength(3);
    expect(r!.partial).toBe(true);
  });
  it('stores no result without a frame that could not be read', () => {
    const [r] = unitResults(unitWith(['axe']), { id: state.id, axe: [], axeFramesLeft: [{ frame: 'a', noAnswerWithin: 8000 }] }, undefined, true, CLI);
    expect([r!.outcome, r!.partial, r!.detail]).toEqual(['pass', true, 'axe left out the frame a: no answer came from there, or from a frame inside, within 8 s (a page was busy that long, or its scripts replaced what the check reads there), ' +
      'and axe waits for a timer after each rule; not judged: what it shows, and its title; check that by hand']);
  });
  it.each([[1, '1 frame of the page'], [3, '3 frames of the page']] as const)('axe that could not be kept out of %d frame(s) is not-run, and says so', (framesUnread, which) => {
    const results = unitResults(unitWith(['axe', 'motion']), { id: state.id, axeNotRun: { framesUnread, within: 8000 }, motion: [] }, undefined, true, CLI);
    expect(results.map((r) => [r.unit, r.outcome, r.partial])).toEqual([[state.id, 'pass', true], [axeUnit, 'not-run', undefined]]);
    expect(results[1]!.detail).toBe(`axe did not run: ${which} could not be read within 8 s (a page was busy that long, or its scripts replaced what the check reads there), and axe would wait for good in one that gives no timer back; ` +
      `give the state frames that answer, or, at level baseline, list ${axeUnit} in platforms.web.gaps with the reason`);
  });
  // A path is a position, and the page can order its frames in another way at the other width: it does not say which frame it is
  const INSIDE: UnitOutcome = { ...NARROW, axe: NARROW.axe!.map((a, i) => (i === 0 ? { ...a, target: `${FRAME} >>> img`, framed: true as const } : a)) };
  it.each<[string, string[], string[], boolean]>([
    ['the same path at both widths', [FRAME], [FRAME], false], ['a frame at 320 px alone', [], [FRAME], true], ['a frame at 1280 px alone', [FRAME], [], false],
  ])('says "not at 1280" of a fault inside a frame only if axe was in every frame there: %s', (_, at1280, at320, claims) => {
    const left = (names: string[]) => (names.length === 0 ? {} : { axeFramesLeft: embed(...names) });
    const r = judge([state, own], { id: state.id, axe: [], ...left(at1280) }, { ...INSIDE, ...left(at320) });
    const claim = (f: Finding) => f.message.startsWith('at 320 CSS px wide, and not at 1280: ');
    const [inside, page] = [true, false].map((is) => r.findings.filter((f) => f.render!.element!.includes(' >>> ') === is));
    expect([inside!.length > 0, page!.length > 0]).toEqual([true, true]);
    expect([inside!.every(claim), inside!.some(claim)]).toEqual([claims, claims]);
    expect(page!.every(claim)).toBe(true); // axe judged the page's own document there, whatever frame it left out
    expect((r.detail ?? '').includes('at 1280 CSS px axe left out a frame, so the faults that are in a frame here, or on its element, may be there too')).toBe(!claims);
  });
  it('goes by what axe said of the element, not by its path, and the ids of the findings do not know it', () => {
    const at320 = (first: object): UnitOutcome => ({ ...NARROW, axe: [{ ...node('frame-title', '#preview'), ...first }, node('image-alt', 'img[data-label="A >>> B"]')] });
    const run = (first: object) => judge([state, own], { id: state.id, axe: [], axeFramesLeft: embed(FRAME) }, at320(first)).findings;
    const [framed, plain] = [run({ framed: true }), run({})];
    const claims = (all: Finding[]) => all.map((f) => f.message.startsWith('at 320 CSS px wide, and not at 1280: '));
    expect([claims(framed), claims(plain)]).toEqual([[false, true], [true, true]]);
    const ids = (all: Finding[]) => [...fingerprintAll(all).values()].map((x) => x.id);
    expect(ids(framed)).toEqual(ids(plain));
    expect(framed.map((f) => f.render)).toEqual(plain.map((f) => f.render));
  });
  it('says nothing of 1280 where a frame was left out there and no fault is inside one', () => {
    const r = judge([state, own], { id: state.id, axe: [], axeFramesLeft: embed(FRAME) }, NARROW);
    for (const f of r.findings) expect(f.message.startsWith('at 320 CSS px wide, and not at 1280: ')).toBe(true);
    expect(r.detail ?? '').not.toContain('left out');
  });

  it.each([['alone', ['axe']], ['beside a finding of another check', ['axe', 'motion']]] as const)('an axe that did not run at 1280 px (%s) is no result there to compare with', (_, checks) => {
    const wide = unitWith([...checks]);
    const r = judge([wide, own], { id: wide.id, axeNotRun: { noTimerWithin: 5000 }, ...(checks.length === 2 ? { motion: [motionFinding(wide)] } : {}) }, NARROW);
    expect(rules(r)).toEqual(ALONE);
    for (const f of r.findings) expect(f.message.startsWith('at 320 CSS px wide: ')).toBe(true);
    expect(r.detail).toBe('axe has no result at 1280 CSS px in this run, so these faults may be there too');
  });

  it("a Storybook story's unit says that axe did not run at 320 px, and still passes", () => {
    const story = unitWith(['reflow'], { id: renderedUnitId('web', 'Button', 'default', DARK_EN, 'reflow'), gallery: 'storybook' });
    const [r] = unitResults(story, { id: story.id, reflow: [] }, undefined, true, CLI);
    expect([r!.outcome, r!.detail]).toEqual(['pass', "axe did not run at 320 CSS px wide: in a Storybook gallery Storybook's own addon runs it, at its own width"]);
  });

  it('no result is an error, as at 1280 px, and so is what stopped the visit', () => {
    expect(judge([own], { id: own.id })).toMatchObject({ outcome: 'error', detail: 'axe recorded no result' });
    expect(judge([own], { id: own.id, error: 'test input' })).toMatchObject({ outcome: 'error', detail: 'test input' });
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

// issue #324: what a check left unjudged goes into the unit as data, and changes nothing else about it
describe('unitResults with what was left unjudged', () => {
  const left = (rule: string) => [{ rule, why: 'test input', elements: ['body > a:nth-of-type(1)'] }];
  it.each<[RenderUnit['checks'], UnitOutcome, UnitOutcome, string]>([
    [['axe'], { id: '', axe: [] }, { id: '', axe: [], axeUnjudged: left('web/axe/color-contrast') }, 'web/axe/color-contrast'],
    [['axe-320'], { id: '', axe: [] }, { id: '', axe: [], axeUnjudged: left('web/axe-320/color-contrast') }, 'web/axe-320/color-contrast'],
    [['reflow'], { id: '', reflow: [] }, { id: '', reflow: [], reflowUnjudged: left('web/reflow') }, 'web/reflow'],
    [['text-spacing'], { id: '', textSpacing: [] }, { id: '', textSpacing: [], textSpacingUnjudged: left('web/text-spacing') }, 'web/text-spacing'],
  ])('%j carries it by the rule an exception names', (checks, without, withIt, rule) => {
    const u = unitWith(checks);
    const [plain, unit] = [without, withIt].map((o) => unitResults(u, { ...o, id: u.id }, undefined, true, CLI)[0]!);
    expect(plain!.unjudged).toBeUndefined();
    expect(unit).toEqual({ ...plain, unjudged: left(rule) });
  });

  // review 2 of #345, finding 3: the bound is on the field as it is stored, with the rule an exception names
  it.each(['axe', 'axe-320'] as const)('%s: a unit whose list is full is one the cache takes and gives back', async (check) => {
    const { size, name } = UNJUDGED_MOST;
    const why = axeUnjudged([{ id: 'color-contrast', nodes: [] }], AXE_RULES[check])[0]!.why;
    const [root, key] = [await makeRepo({}), cacheKey('web', 'Button', 'nightly')];
    try {
      // the names that just fit beside `rule`: 25 for the bare rule are too many with its prefix, and one of them is left out
      const fitting = (rule: string) => {
        const room = size - rule.length - why.length;
        return Array.from({ length: Math.ceil(room / name) }, (_, i) => ({ target: [`#${i}-`.padEnd(Math.min(name, room - i * name), 'x')] }));
      };
      const of = async (rule: string) => {
        const u = unitWith([check]);
        const results = unitResults(u, { id: u.id, axe: [], axeUnjudged: axeUnjudged([{ id: 'color-contrast', nodes: fitting(rule) }], AXE_RULES[check]) }, undefined, true, CLI);
        expect(await writeCache(root, key, 'd', results)).toBe(true);
        expect(await readCache(root, key, 'd')).toEqual(results);
        return results[0]!.unjudged!;
      };
      const [bare, whole] = [await of('color-contrast'), await of(`web/${check}/color-contrast`)];
      expect(bare.map((g) => [g.rule, g.elements.length, g.more])).toEqual([[`web/${check}/color-contrast`, fitting('color-contrast').length - 1, true]]);
      expect([unjudgedSize(whole), whole[0]!.more]).toEqual([size, undefined]);
    } finally {
      await removeRepo(root);
    }
  });

  it('a failing unit carries it too', () => {
    const u = unitWith(['reflow']);
    const [unit] = unitResults(u, { id: u.id, reflow: [{ element: 'x', by: 5, why: 'scrolls' }], reflowUnjudged: left('web/reflow') }, undefined, true, CLI);
    expect(unit).toMatchObject({ outcome: 'fail', unjudged: left('web/reflow') });
  });
});
