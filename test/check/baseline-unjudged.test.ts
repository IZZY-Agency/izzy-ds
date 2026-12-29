// `check --update-baseline` and what a run could not judge (issue #358). Configs, registries, adapter results, elements,
// reasons and dates below are test inputs; the text contrast unit is the real judge's, of a made-up measurement.
import { afterEach, describe, expect, it } from 'vitest';
import { judgeTextContrast } from '../../src/adapters/android/text-contrast.js';
import type { MeasuredText, RenderUnitResult } from '../../src/adapters/android/render-results.js';
import type { RenderUnit, UnitOutcome } from '../../src/adapters/web/rendered/plan-file.js';
import { unitResults } from '../../src/adapters/web/rendered/run-rendered.js';
import { axeUnjudged } from '../../src/adapters/web/rendered/suite.js';
import { pruneBaseline, updateBaseline } from '../../src/check/baseline-ops.js';
import { loadBaseline, saveBaseline, withAccepted } from '../../src/check/baseline.js';
import { runCheck } from '../../src/check/run.js';
import { renderedUnitId } from '../../src/check/units.js';
import type { CheckUnitResult, Finding, Platform, RenderConfig } from '../../src/core/types.js';
import { UNJUDGED_MOST, unjudgedField, type UnjudgedItems } from '../../src/core/unjudged.js';
import { testRegistry } from '../support/fixtures.js';
import { makeRepo, removeRepo } from '../support/repo.js';
import { stubAdapter } from '../support/stub-adapter.js';

const LIGHT: RenderConfig = { brand: 'izzy', appearance: 'light', direction: 'ltr', textSize: 'default', locale: 'en' };
const DARK: RenderConfig = { ...LIGHT, appearance: 'dark' };
const MAIN = 'body > main:nth-of-type(1)';
const BUTTON = `${MAIN} > button:nth-of-type(2)`;
const WHY = 'test input: the measurement cannot tell';
const WEB_RULE = 'web/reflow';
const ANDROID_RULE = 'android/a11y.TextContrastCheck';

const cleanup: string[] = [];
afterEach(async () => {
  await Promise.all(cleanup.splice(0).map(removeRepo));
});

const platformOf = (rule: string): Platform => rule.split('/')[0] as Platform;
interface Place { state?: string; config?: RenderConfig; element?: string }
const finding = (rule: string, { state = 'default', config = LIGHT, element = MAIN }: Place = {}): Finding => ({
  rule, scope: platformOf(rule), stage: 'rendered', message: 'test input', render: { component: 'Button', state, config, element },
});
const unit = (p: Platform, over: Partial<CheckUnitResult> = {}, { state = 'default', config = LIGHT }: Place = {}, check?: string): CheckUnitResult => ({
  unit: renderedUnitId(p, 'Button', state, config, check), scope: p, stage: 'rendered', outcome: 'pass', findings: [], ...over,
});
const left = (rule: string, over: Partial<UnjudgedItems> = {}): UnjudgedItems[] => [{ rule, why: WHY, elements: [], ...over }];

/** A project at level baseline whose run finds `accepted`, all of it accepted; `next` is a later run's units and what `--update-baseline` does with it. */
async function project(p: Platform, accepted: Finding[]) {
  const source = p === 'web' ? 'src/a.css' : 'src/A.kt';
  const root = await makeRepo({
    '.izzy-ds/config.json': JSON.stringify({
      version: 1, role: 'both', prefix: 'izzy', sourceLocale: 'en', locales: ['en'], a11yLevel: 'AA',
      core: { level: 'observe' }, platforms: { [p]: { level: 'baseline', source: [source] } }, outputs: [p],
    }),
    'tokens-dist/registry.json': JSON.stringify(testRegistry(['color.action.primary'])), [source]: '',
  });
  cleanup.push(root);
  const run = (rendered: CheckUnitResult[]) => runCheck({ root, tier: 'pr', scope: { all: true } }, {
    readOnly: true, builds: true, env: {},
    deps: {
      adapters: [stubAdapter(p, { run: (stage) => (stage === 'source' ? [{ unit: `${p}:source:${source}`, scope: p, stage, outcome: 'pass', findings: [] }] : rendered) })],
      coreChecks: [], compat: { izzyDs: '0.0.0', tools: {} },
    },
  });
  const units = new Map<string, CheckUnitResult>();
  for (const f of accepted) {
    const u = unit(p, { outcome: 'fail' }, f.render);
    units.set(u.unit, { ...u, findings: [...(units.get(u.unit)?.findings ?? []), f] });
  }
  const first = await run([...units.values()]);
  expect(first.findings).toHaveLength(accepted.length);
  await saveBaseline(root, withAccepted({ version: 1, entries: [] }, first.findings, 'IZZY: test input', '2026-12-29'));
  return {
    root, run,
    next: async (...rendered: CheckUnitResult[]) => {
      const report = await run(rendered);
      const removed = await updateBaseline(root, report);
      return { report, removed: removed.length, kept: (await loadBaseline(root)).entries.length };
    },
  };
}
const KEPT = { removed: 0, kept: 1 };
const REMOVED = { removed: 1, kept: 0 };

describe('--update-baseline and an accepted finding whose element the run could not judge', () => {
  // the issue's run: every rule that can list an item as unjudged; `web/hover-scale` gets there with #318
  it.each([
    'web/hover-scale', 'web/axe/color-contrast', 'web/axe-320/color-contrast', 'web/reflow', 'web/text-spacing', 'android/text-contrast', 'android/a11y.TextContrastCheck',
  ])('%s: the entry stays, so the next run that finds it again has nothing new', async (rule) => {
    const p = await project(platformOf(rule), [finding(rule)]);
    const doubt = await p.next(unit(platformOf(rule), { unjudged: left(rule, { elements: [MAIN] }) }));
    expect(doubt.report.evaluation.exitCode).toBe(0);
    expect(doubt).toMatchObject(KEPT);
    const again = await p.run([unit(platformOf(rule), { outcome: 'fail', findings: [finding(rule)] })]);
    expect([again.findings.map((f) => f.baselined), again.evaluation.exitCode]).toEqual([[true], 0]);
    // fixed: a unit that judged everything of the rule shows it
    expect(await p.next(unit(platformOf(rule)))).toMatchObject(REMOVED);
  });

  it.each([
    ['the item lies inside its element, which a finding may name', left(WEB_RULE, { elements: [BUTTON], inside: true }), KEPT],
    ['the list of the rule is not complete', left(WEB_RULE, { more: true }), KEPT],
    ['the unit could not name every rule', unjudgedField([{ rule: 'r'.repeat(UNJUDGED_MOST.size), items: [{ why: WHY, element: BUTTON }] }]), KEPT],
    // as for an exception that names it: an entry has a name, so an item without one is another's
    ['another item of the rule has no name an exception can use', left(WEB_RULE, { elements: ['nav'], unnamed: true }), REMOVED],
    ['the item is another element', left(WEB_RULE, { elements: ['body > nav:nth-of-type(1)'], inside: true }), REMOVED],
    ['the item lies inside its element, but a finding would name the item itself', left(WEB_RULE, { elements: [BUTTON] }), REMOVED],
    ['its path only begins like the item\'s', left(WEB_RULE, { elements: [`${MAIN}0 > a`], inside: true }), REMOVED],
    ['the item is of another rule', left('web/text-spacing', { elements: [MAIN], more: true, unnamed: true }), REMOVED],
  ])('web, where %s', async (_what, unjudged, want) => {
    const p = await project('web', [finding(WEB_RULE)]);
    expect(await p.next(unit('web', { unjudged }))).toMatchObject(want);
  });

  it('is looked for in every unit at its state and configuration, one that failed for something else too', async () => {
    const p = await project('web', [finding(WEB_RULE)]);
    const doubt = { unjudged: left(WEB_RULE, { elements: [MAIN] }) };
    expect(await p.next(unit('web'), unit('web', doubt, {}, 'reflow'))).toMatchObject(KEPT);
    const other = finding('web/text-spacing');
    expect(await p.next(unit('web'), unit('web', { ...doubt, outcome: 'fail', findings: [other] }, {}, 'reflow'))).toMatchObject(KEPT);
    expect(await p.next(unit('web'), unit('web', {}, {}, 'reflow'))).toMatchObject(REMOVED);
  });

  it('is not looked for at another state or configuration', async () => {
    const p = await project('web', [finding(WEB_RULE)]);
    const doubt = { unjudged: left(WEB_RULE, { elements: [MAIN], more: true }) };
    expect(await p.next(unit('web'), unit('web', doubt, { state: 'hover' }), unit('web', doubt, { config: DARK }))).toMatchObject(REMOVED);
  });

  // the printed name of an Android element is not always the one an exception uses, so no entry is told from the items there
  describe('Android, where an entry has the printed name and the unit lists the name an exception uses', () => {
    it('text contrast: the real unit names the test tag, and the entry the place', async () => {
      const text: MeasuredText = {
        text: 'Save', element: 'Button at 10,20 (80x40 px)', window: 1, inactive: false, sizeSp: 16, bold: false, weightKnown: true,
        foreground: '#777777', background: '#ffffff', ratio: 1, elementName: { name: 'save', count: 1, texts: 1 },
      };
      const judged = (over: Partial<MeasuredText>): CheckUnitResult => {
        const r: RenderUnitResult = {
          version: 1, run: 'r1', engine: 'jvm', component: 'Button', state: 'default', matrixKey: 'izzy.light.ltr.default.en', screenshot: null, a11y: null, a11yCompleted: null, a11yChecksRun: null, pseudoApplied: null, error: null,
          textContrast: { texts: [{ ...text, ...over }], notVerified: [], strayPixels: 0, elements: [], behindDim: 0, problem: null },
        };
        return judgeTextContrast(r, { unit: renderedUnitId('android', 'Button', 'default', LIGHT, 'contrast'), component: 'Button', state: 'default', key: 'izzy.light.ltr.default.en', config: LIGHT }, 'AA', 'npx izzy-ds@0.0.0');
      };
      const weak = judged({});
      expect([weak.outcome, weak.findings[0]!.render!.element]).toEqual(['fail', text.element]);
      const p = await project('android', weak.findings);
      const doubt = judged({ outlinedRatio: 21 });
      expect([doubt.outcome, doubt.unjudged![0]!.elements]).toEqual(['pass', ['save']]);
      expect(await p.next(doubt)).toMatchObject(KEPT);
      expect(await p.next(judged({ ratio: 21 }))).toMatchObject(REMOVED);
    });

    it.each([
      ['another name', { elements: ['save'] }, KEPT],
      ['what has no name', { unnamed: true }, KEPT],
      ['a list that is not complete', { more: true }, KEPT],
    ] as [string, Partial<UnjudgedItems>, object][])('an entry `row (2)` is kept while its rule lists %s', async (_what, over, want) => {
      const p = await project('android', [finding(ANDROID_RULE, { element: 'row (2)' })]);
      expect(await p.next(unit('android', { unjudged: left(ANDROID_RULE, over) }))).toMatchObject(want);
    });

    it('but not for an item of another rule, state or configuration', async () => {
      const p = await project('android', [finding(ANDROID_RULE, { element: 'row (2)' })]);
      const doubt = { unjudged: left(ANDROID_RULE, { elements: ['row (2)'] }) };
      expect(await p.next(
        unit('android', { unjudged: left('android/text-contrast', { elements: ['row (2)'] }) }), unit('android', doubt, { state: 'hover' }), unit('android', doubt, { config: DARK }),
      )).toMatchObject(REMOVED);
    });
  });

  it('pruneBaseline gives the entries kept for that alone: not one still found, nor one whose place did not run', async () => {
    const [other, gone] = ['body > a:nth-of-type(1)', 'body > b:nth-of-type(1)'];
    const p = await project('web', [finding(WEB_RULE), finding(WEB_RULE, { element: other }), finding(WEB_RULE, { element: gone }), finding(WEB_RULE, { state: 'hover' }), finding(WEB_RULE, { config: DARK })]);
    const doubt = left(WEB_RULE, { elements: [MAIN, other] });
    const report = await p.run([
      unit('web', { outcome: 'fail', findings: [finding(WEB_RULE, { element: other })], unjudged: doubt }), // still found
      unit('web', { unjudged: doubt }, { state: 'focus' }), // nothing ran at hover, nor in the dark
    ]);
    const { removed, unjudged } = await pruneBaseline(p.root, report);
    const places = (es: typeof removed) => es.map((e) => (e.identity.kind === 'rendered' ? e.identity : null)).map((i) => [i?.element, i?.state, i?.config.appearance]);
    expect([places(removed), places(unjudged.map((u) => u.entry))]).toEqual([[[gone, 'default', 'light']], [[MAIN, 'default', 'light']]]);
  });

  // review 1 of #359, finding 1: a suppressed finding was seen, so its entry is not one the run could not judge
  it('an entry whose finding an exception suppresses is removed, whatever else of its rule its unit left unjudged', async () => {
    const f = finding(ANDROID_RULE, { element: 'row (2)' });
    const p = await project('android', [f]);
    const suppressed = { ...f, suppression: { marker: 'rendered-exceptions[0] in specs/components/button.md', reason: 'IZZY: test input', exception: { file: 'specs/components/button.md', index: 0, evidence: [] } } };
    const report = await p.run([unit('android', { outcome: 'fail', findings: [suppressed], unjudged: left(ANDROID_RULE, { elements: ['save'], more: true }) })]);
    expect([report.findings.length, report.suppressions.length, report.evaluation.exitCode]).toEqual([0, 1, 0]);
    const { removed, unjudged } = await pruneBaseline(p.root, report);
    expect([removed.map((e) => e.id), unjudged, (await loadBaseline(p.root)).entries]).toEqual([[report.suppressions[0]!.id], [], []]);
  });

  it('pruneBaseline gives the closest reason of all the units at its place, in any order', async () => {
    const p = await project('web', [finding(WEB_RULE)]);
    const units = [
      unit('web', { unjudged: left('web/text-spacing', { more: true }) }), // another rule's
      unit('web', { unjudged: left(WEB_RULE, { more: true }) }, {}, 'reflow'),
      unit('web', { unjudged: left(WEB_RULE, { elements: [MAIN] }) }, {}, 'screenshot'),
    ];
    const by = async (...rendered: CheckUnitResult[]) => (await pruneBaseline(p.root, await p.run(rendered))).unjudged.map((u) => u.by);
    // the run sorts its units by id, so the checks are swapped too
    const swapped = [units[0]!, { ...units[1]!, unit: units[2]!.unit }, { ...units[2]!, unit: units[1]!.unit }];
    expect([await by(...units), await by(...swapped), await by(units[0]!, units[1]!)]).toEqual([['element'], ['element'], ['rule']]);
  });

  it('pruneBaseline does not give an entry that stays because a unit at its place did not run', async () => {
    const p = await project('web', [finding(WEB_RULE)]);
    const report = await p.run([unit('web', { unjudged: left(WEB_RULE, { elements: [MAIN] }) }), unit('web', { outcome: 'not-run', detail: 'test input' }, {}, 'reflow')]);
    expect(await pruneBaseline(p.root, report)).toEqual({ removed: [], unjudged: [] });
    expect((await loadBaseline(p.root)).entries).toHaveLength(1);
  });
});

// issue #354: axe is kept out of a frame in which it would wait for good, so nobody knows whether a fault in there is still there
describe('an accepted axe finding inside a frame', () => {
  const FRAME = `${MAIN} > iframe:nth-of-type(1)`;
  const NONE_LEFT: Partial<UnitOutcome> = { axe: [] };
  const out = (prefix: string, why: Partial<NonNullable<UnitOutcome['axeFramesLeft']>[number]>): Partial<UnitOutcome> =>
    ({ axe: [], axeFramesLeft: [{ frame: FRAME, ...why }], axeUnjudged: axeUnjudged([], prefix, ['image-alt', 'frame-title']) });

  it.each([['web/axe/', 'axe', undefined], ['web/axe-320/', 'axe-320', 'axe-320']] as const)('%s stays while axe is kept out of the frame, and goes once axe judged it', async (prefix, check, own) => {
    const u: RenderUnit = { id: renderedUnitId('web', 'Button', 'default', LIGHT, own), component: 'Button', state: 'default', config: LIGHT, url: 'http://test.invalid', checks: [check], screenshot: '' };
    const results = (o: Partial<UnitOutcome>) => unitResults(u, { id: u.id, ...o }, undefined, true, 'izzy-ds');
    const [found] = results({ axe: [{ rule: 'image-alt', impact: 'critical', target: `${FRAME} >>> img`, help: 'test input' }] });
    expect(found!.findings.map((f) => f.rule)).toEqual([`${prefix}image-alt`]);
    const { next } = await project('web', found!.findings);
    expect(await next(...results(out(prefix, {})))).toMatchObject(KEPT);
    expect(await next(...results(out(prefix, { noTimerWithin: 8000 })))).toMatchObject(KEPT);
    expect(await next(...results(NONE_LEFT))).toMatchObject(REMOVED);
  });
});
