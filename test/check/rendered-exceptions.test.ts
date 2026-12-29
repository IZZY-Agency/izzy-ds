// Reasoned exceptions for rendered findings (issue #160), judged by runCheck. Configs, registries, specs, adapter
// results, rule ids, reasons, evidence, dates and baseline entries below are test inputs.
import { chmodSync, mkdirSync, readFileSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { BaselineError, loadBaseline, parseBaseline, saveBaseline, withAccepted, type FingerprintedFinding } from '../../src/check/baseline.js';
import { acceptFinding, CheckUsageError, updateBaseline } from '../../src/check/baseline-ops.js';
import { formatHuman } from '../../src/check/format.js';
import { parseStoredReport, type CheckReport } from '../../src/check/report.js';
import { runCheck, type RunCheckExtras } from '../../src/check/run.js';
import type { Adapter } from '../../src/core/adapter.js';
import type { Compat } from '../../src/core/compat.js';
import type { RunCheckOptions } from '../../src/core/seams.js';
import type { CheckUnitResult, Finding, RenderConfig } from '../../src/core/types.js';
import { testRegistry } from '../support/fixtures.js';
import { makeRepo, removeRepo } from '../support/repo.js';
import { stubAdapter } from '../support/stub-adapter.js';
import { webAdapter } from '../../src/adapters/web/index.js';
import type { RenderUnit } from '../../src/adapters/web/rendered/plan-file.js';
import type { MissingItem, PageContent } from '../../src/adapters/web/rendered/cut-content.js';
import { mergeStorybookA11y, unitResults } from '../../src/adapters/web/rendered/run-rendered.js';
import { TEXT_SPACING_RULE, textSpacingUnjudged } from '../../src/adapters/web/rendered/text-spacing.js';
import { UNJUDGED_MOST, unjudgedField, unjudgedItems } from '../../src/core/unjudged.js';
import { axeUnjudged } from '../../src/adapters/web/rendered/suite.js';

const BUTTON = readFileSync(new URL('../fixtures/specs/components/button.md', import.meta.url), 'utf8');
const SPEC = 'specs/components/button.md';
const REGISTRY = testRegistry(['color.action.primary', 'space.inline.md']);
const COMPAT: Compat = { izzyDs: '0.0.0', tools: {} };
const TODAY = '2026-12-22';
const LIGHT: RenderConfig = { brand: 'izzy', appearance: 'light', direction: 'ltr', textSize: 'default', locale: 'en' };
const DARK: RenderConfig = { ...LIGHT, appearance: 'dark' };
const HIGH: RenderConfig = { ...LIGHT, appearance: 'high-contrast' }; // a nightly-only appearance
const STATES = ['default', 'hover', 'focus', 'pressed', 'disabled', 'loading'] as const;
const RULE = 'web/axe/color-contrast';
const REASON = 'IZZY (2026-12-22): axe reads the gradient behind the link; the colours measure 5.54:1';
const EVIDENCE = 'https://github.com/IZZY-Agency/izzy-ds/issues/160';

interface Ex {
  states?: string[];
  configurations?: string[] | 'all';
  elements?: string[] | 'all';
  rule?: string;
  reviewBy?: string;
  evidence?: string[];
}
const list = (v: string[] | 'all') => (v === 'all' ? 'all' : `[${v.map((x) => `'${x}'`).join(', ')}]`);
function exceptionYaml(e: Ex): string {
  return [
    '  - platform: web',
    `    rule: ${e.rule ?? RULE}`,
    `    states: [${(e.states ?? ['default']).join(', ')}]`,
    `    configurations: ${list(e.configurations ?? ['*,light,*,*,*'])}`,
    `    elements: ${list(e.elements ?? 'all')}`,
    `    reason: '${REASON}'`,
    `    evidence: [${(e.evidence ?? [EVIDENCE]).join(', ')}]`,
    ...(e.reviewBy ? [`    review-by: '${e.reviewBy}'`] : []),
  ].join('\n');
}
/** The Button fixture with these exceptions; web only, so no other platform's implementation is needed. */
function buttonWith(...exceptions: Ex[]): string {
  const at = BUTTON.indexOf('fixtures: [');
  return `${BUTTON.slice(0, at)}rendered-exceptions:\n${exceptions.map(exceptionYaml).join('\n')}\n${BUTTON.slice(at)}`;
}

const cleanup: string[] = [];
afterEach(async () => {
  await Promise.all(cleanup.splice(0).map(removeRepo));
});
async function repo(spec: string, files: Record<string, string> = {}, level: 'observe' | 'baseline' | 'strict' = 'strict'): Promise<string> {
  const config = {
    version: 1, role: 'both', prefix: 'izzy', sourceLocale: 'en', locales: ['en'], a11yLevel: 'AA',
    core: { level: 'observe' }, platforms: { web: { level, source: ['src/**/*.css'] } }, outputs: ['web'],
  };
  const root = await makeRepo({
    '.izzy-ds/config.json': JSON.stringify(config), 'tokens-dist/registry.json': JSON.stringify(REGISTRY), [SPEC]: spec, ...files,
  });
  cleanup.push(root);
  return root;
}

const unitId = (state: string, c: RenderConfig) => `web:rendered:Button/${state}@${c.brand},${c.appearance},${c.direction},${c.textSize},${c.locale}`;
const axe = (state: string, c: RenderConfig, over: Partial<Finding> = {}): Finding => ({
  rule: RULE, scope: 'web', stage: 'rendered', message: 'Elements must meet minimum color contrast ratio thresholds (axe color-contrast, serious)',
  render: { component: 'Button', state, config: c, element: 'a.card-link' }, ...over,
});
/** Every state rendered at `configs`, passing, except where `findings` puts a failing finding. */
function rendered(configs: RenderConfig[], findings: Finding[] = [], outcomes: Record<string, CheckUnitResult['outcome']> = {}): CheckUnitResult[] {
  const out: CheckUnitResult[] = [];
  for (const state of STATES) {
    for (const c of configs) {
      const id = unitId(state, c);
      const here = findings.filter((f) => f.render?.state === state && f.render.config === c);
      const outcome = outcomes[id] ?? (here.length > 0 ? 'fail' : 'pass');
      out.push({ unit: id, scope: 'web', stage: 'rendered', outcome, findings: outcome === 'fail' ? here : [] });
    }
  }
  return out;
}
function web(units: CheckUnitResult[], allows: ((rule: string) => boolean) | null = (r) => r.startsWith('web/axe/')): Adapter {
  const a = stubAdapter('web', {
    run: (stage) => (stage === 'source' ? [{ unit: 'web:source:src/a.css', scope: 'web', stage: 'source', outcome: 'pass', findings: [] }] : units),
  });
  if (allows !== null) a.renderedExceptionRules = (rule) => (allows(rule) ? { allowed: true } : { allowed: false, why: 'test input: not allowed' });
  return a;
}
function go(root: string, adapter: Adapter, opts: Partial<RunCheckOptions> = {}, extras: RunCheckExtras = {}): Promise<CheckReport> {
  return runCheck(
    { root, tier: 'pr', scope: { all: true }, ...opts },
    // read-only for the last report and the cache; `builds` because a read-only run renders only with it (issue #172)
    { readOnly: true, builds: true, host: 'darwin', env: {}, today: () => TODAY, ...extras, deps: { adapters: [adapter], coreChecks: [], compat: COMPAT } },
  );
}
const PR_CONFIGS = [LIGHT, DARK];
const NIGHTLY_CONFIGS = [LIGHT, DARK, HIGH];

describe('a matched rendered finding is suppressed, never hidden', () => {
  it('moves to suppressions with the exception, the unit passes, and the run exits 0', async () => {
    const root = await repo(buttonWith({}));
    const f = axe('default', LIGHT);
    const r = await go(root, web(rendered(PR_CONFIGS, [f])));
    expect(r.evaluation.exitCode).toBe(0);
    expect(r.findings).toEqual([]);
    expect(r.suppressions).toHaveLength(1);
    const s = r.suppressions[0]!;
    expect(s.rule).toBe(RULE);
    expect(s.suppression).toEqual({ marker: `rendered-exceptions[0] in ${SPEC}`, reason: REASON, exception: { file: SPEC, index: 0, evidence: [EVIDENCE] } });
    expect(r.results.find((u) => u.unit === unitId('default', LIGHT))?.outcome).toBe('pass');
    expect(r.exceptions).toEqual([
      expect.objectContaining({ file: SPEC, index: 0, component: 'Button', platform: 'web', rule: RULE, status: 'matched', matched: [s.id], unmatchedStates: [] }),
    ]);
  });

  it('the id of a suppressed finding is the id it has without the exception', async () => {
    const f = axe('default', LIGHT);
    const without = await go(await repo(BUTTON), web(rendered(PR_CONFIGS, [f])));
    const withEx = await go(await repo(buttonWith({})), web(rendered(PR_CONFIGS, [f])));
    expect(withEx.suppressions[0]!.id).toBe(without.findings[0]!.id);
  });

  it.each([
    ['another rule', axe('default', LIGHT, { rule: 'web/axe/link-name' })],
    ['another state', axe('hover', LIGHT)],
    ['another configuration', axe('default', DARK)],
  ])('a finding of %s still fails', async (_what, f) => {
    const r = await go(await repo(buttonWith({})), web(rendered(PR_CONFIGS, [f])));
    expect(r.findings.map((x) => x.rule)).toEqual([f.rule]);
    expect(r.suppressions).toEqual([]);
    expect(r.evaluation.exitCode).toBe(1);
  });

  it('a listed element covers only that element', async () => {
    const root = await repo(buttonWith({ elements: ['a.card-link'] }));
    const other = axe('default', LIGHT, { render: { component: 'Button', state: 'default', config: LIGHT, element: 'p.note' } });
    const r = await go(root, web(rendered(PR_CONFIGS, [axe('default', LIGHT), other])));
    expect(r.suppressions.map((x) => x.render?.element)).toEqual(['a.card-link']);
    expect(r.findings.map((x) => x.render?.element)).toEqual(['p.note']);
  });

  it('a source-stage finding is never covered, whatever its rule', async () => {
    const root = await repo(buttonWith({}));
    const src: Finding = { ...axe('default', LIGHT), stage: 'source', file: 'src/a.css' };
    const a = stubAdapter('web', {
      run: (stage) => stage === 'source'
        ? [{ unit: 'web:source:src/a.css', scope: 'web', stage: 'source', outcome: 'fail', findings: [src] }]
        : rendered(PR_CONFIGS),
    });
    a.renderedExceptionRules = () => ({ allowed: true });
    const r = await go(root, a);
    expect(r.suppressions).toEqual([]);
    expect(r.findings).toHaveLength(1);
  });

  it('a finding with its own suppression keeps it', async () => {
    const root = await repo(buttonWith({}));
    const own = axe('default', LIGHT, { suppression: { marker: 'storybook a11y override', reason: 'Team: story-level override' } });
    const r = await go(root, web(rendered(PR_CONFIGS, [own])));
    expect(r.suppressions[0]!.suppression).toEqual({ marker: 'storybook a11y override', reason: 'Team: story-level override' });
  });
});

// review finding 1: the web adapter's own unit for a pseudo-locale page where axe fails and the pseudo-locale check
// couldn't run. Suppressing the axe finding must leave the gap blocking at strict.
describe('an exception never turns an incomplete unit green', () => {
  it('at strict, the pseudo-locale gap beside a suppressed axe finding still blocks', async () => {
    const XA: RenderConfig = { ...LIGHT, locale: 'en-XA' };
    const u: RenderUnit = {
      id: unitId('default', XA), component: 'Button', state: 'default', config: XA, url: 'http://127.0.0.1:4391/x', checks: ['axe', 'pseudo'], screenshot: 'x',
    };
    const axeOutcome = [{ rule: 'color-contrast', impact: 'serious', target: 'a.card-link', help: 'test input' }];
    const units = [...rendered(PR_CONFIGS), ...unitResults(u, { id: u.id, axe: axeOutcome, pseudo: { wired: false, hardCoded: [] } }, undefined, true, 'izzy-ds')];
    const r = await go(await repo(buttonWith({})), web(units));
    expect(r.suppressions.map((f) => [f.rule, f.render?.config.locale])).toEqual([[RULE, 'en-XA']]);
    expect(r.evaluation.blockingNotRun.map((x) => [x.unit, x.detail])).toEqual([[`${u.id}#pseudo-locale`, 'pseudo-locale not loaded on this page']]);
    expect(r.results.filter((x) => x.outcome === 'pass' && (x.detail ?? '').includes('pseudo-locale'))).toEqual([]);
    expect(r.evaluation.exitCode).toBe(1);
  });

  // review 2, finding 1: the same page in a Storybook gallery, where axe runs in the story's own Vitest pass and its
  // findings join the unit the pseudo-locale check left not-run
  describe('a Storybook finding on a page whose pseudo-locale check did not run', () => {
    const XA: RenderConfig = { ...LIGHT, locale: 'en-XA' };
    const u: RenderUnit = {
      id: unitId('default', XA), component: 'Button', state: 'default', config: XA, url: 'http://127.0.0.1:4391/x', checks: ['pseudo'], screenshot: 'x',
    };
    const story = (f: Finding) => web([...rendered(PR_CONFIGS), ...mergeStorybookA11y(unitResults(u, { id: u.id, pseudo: { wired: false, hardCoded: [] } }, undefined, true, 'izzy-ds'), new Map([[u.id, [f]]]))]);
    const gap = [[u.id, 'pseudo-locale not loaded on this page']];

    it('suppressed by a reasoned story-level override: the gap still blocks at strict', async () => {
      const over = { rule: 'web/storybook-a11y-override', suppression: { marker: "test: 'off'", reason: 'Team: story-level override' } };
      const r = await go(await repo(BUTTON), story(axe('default', XA, over)));
      expect(r.suppressions.map((f) => f.rule)).toEqual(['web/storybook-a11y-override']);
      expect(r.findings).toEqual([]);
      expect(r.evaluation.blockingNotRun.map((x) => [x.unit, x.detail])).toEqual(gap);
      expect(r.evaluation.exitCode).toBe(1);
    });

    it.each(['baseline', 'strict'] as const)('baselined at %s: the gap still blocks', async (level) => {
      const adapter = story(axe('default', XA, { rule: 'web/storybook-a11y/color-contrast' }));
      const root = await repo(BUTTON, {}, level);
      const first = await go(root, adapter);
      expect(first.evaluation.newFindings.map((f) => f.rule)).toEqual(['web/storybook-a11y/color-contrast']);
      await saveBaseline(root, withAccepted(await loadBaseline(root), first.findings, 'IZZY (2026-12-22): test input', TODAY));
      const r = await go(root, adapter);
      expect(r.findings.map((f) => f.baselined)).toEqual([true]);
      expect(r.evaluation.newFindings).toEqual([]);
      expect(r.evaluation.blockingNotRun.map((x) => [x.unit, x.detail])).toEqual(gap);
      expect(r.evaluation.exitCode).toBe(1);
    });
  });

  // the core's half of the rule, whatever the adapter: an outcome other than fail is never overwritten
  it.each([['not-run', 1], ['error', 2]] as const)('a %s unit whose only finding a spec excepts keeps its outcome (exit %i)', async (outcome, exit) => {
    const id = unitId('default', LIGHT);
    const units = rendered(PR_CONFIGS).map((u) => (u.unit === id ? { ...u, outcome, findings: [axe('default', LIGHT)], detail: 'test input: a check that did not finish' } : u));
    const r = await go(await repo(buttonWith({})), web(units));
    expect(r.suppressions.map((f) => f.rule)).toEqual([RULE]);
    expect(r.results.find((u) => u.unit === id)).toMatchObject({ outcome, findings: [], detail: 'test input: a check that did not finish' });
    expect(r.evaluation.exitCode).toBe(exit);
  });
});

describe('matched, unmatched and not-judged', () => {
  const nightlyOnly: Ex = { configurations: ['*,high-contrast,*,*,*'] };

  it('a nightly-only configuration in a pr run is not-judged, printed with why, and does not fail', async () => {
    const r = await go(await repo(buttonWith(nightlyOnly)), web(rendered(PR_CONFIGS)));
    expect(r.exceptions[0]).toMatchObject({ status: 'not-judged', matched: [] });
    expect(r.exceptions[0]!.detail).toContain('nightly');
    expect(r.evaluation.exitCode).toBe(0);
    expect(formatHuman(r)).toMatch(/^EXCEPT +web\/axe\/color-contrast +web Button\/default .*not-judged: .*nightly/m);
  });

  it('the same exception in a nightly run that finds it is matched', async () => {
    const r = await go(await repo(buttonWith(nightlyOnly)), web(rendered(NIGHTLY_CONFIGS, [axe('default', HIGH)])), { tier: 'nightly' });
    expect(r.exceptions[0]!.status).toBe('matched');
    expect(r.evaluation.exitCode).toBe(0);
  });

  it('a nightly run that judged every selected unit and matched nothing reports web/rendered-exception-unmatched', async () => {
    const r = await go(await repo(buttonWith(nightlyOnly)), web(rendered(NIGHTLY_CONFIGS)), { tier: 'nightly' });
    expect(r.exceptions[0]!.status).toBe('unmatched');
    const u = r.results.find((x) => x.unit === 'web:rendered-exception:Button/0');
    expect(u).toMatchObject({ scope: 'web', stage: 'rendered', outcome: 'fail' });
    expect(u!.findings[0]).toMatchObject({ rule: 'web/rendered-exception-unmatched', scope: 'web', file: SPEC, symbol: 'rendered-exceptions.0' });
    expect(r.evaluation.exitCode).toBe(1);
  });

  it('a nightly run where a selected unit errored is not-judged', async () => {
    const r = await go(await repo(buttonWith(nightlyOnly)), web(rendered(NIGHTLY_CONFIGS, [], { [unitId('default', HIGH)]: 'error' })), { tier: 'nightly' });
    expect(r.exceptions[0]!.status).toBe('not-judged');
    expect(r.results.some((x) => x.unit.startsWith('web:rendered-exception:'))).toBe(false);
  });

  // review finding 5: a unit whose configuration isn't well formed proves nothing about the state
  it('a nightly run whose only unit at a selected state has a malformed configuration is not-judged', async () => {
    const units = [...rendered(NIGHTLY_CONFIGS).filter((u) => !u.unit.startsWith('web:rendered:Button/default@')),
      { unit: 'web:rendered:Button/default@izzy,high-contrast,ltr', scope: 'web', stage: 'rendered', outcome: 'pass', findings: [] } as CheckUnitResult];
    const r = await go(await repo(buttonWith(nightlyOnly)), web(units), { tier: 'nightly' });
    expect(r.exceptions[0]).toMatchObject({ status: 'not-judged', detail: 'no web unit with a well-formed configuration rendered Button/default' });
    expect(r.results.some((x) => x.unit.startsWith('web:rendered-exception:'))).toBe(false);
  });

  // ruling 18 of the review of #271: the reflow and the text spacing check each have a unit of their own, in the default look alone (dark here)
  describe.each([['reflow', 'text-spacing'], ['text-spacing', 'reflow']])('an exception for web/%s counts the units of its check alone', (check, other) => {
    const own = (outcome: CheckUnitResult['outcome'], of = check) => rendered([DARK]).map((u): CheckUnitResult => ({ ...u, unit: `${u.unit}#${of}`, outcome }));
    const status = async (configurations: Ex['configurations'], units: CheckUnitResult[]) => {
      const r = await go(await repo(buttonWith({ rule: `web/${check}`, configurations })), web([...rendered(NIGHTLY_CONFIGS), ...units], () => true), { tier: 'nightly' });
      return [r.exceptions[0]!.status, r.exceptions[0]!.detail];
    };
    const NONE = `no web/${check} unit rendered Button/default at a selected configuration`;

    it('a look the check does not render is not judged, whatever else rendered it', async () => {
      expect(await status(['*,light,*,*,*'], own('pass'))).toEqual(['not-judged', NONE]);
      expect(await status('all', [])).toEqual(['not-judged', NONE]);
      expect(await status('all', own('pass', other))).toEqual(['not-judged', NONE]);
    });
    it('a look it rendered is unmatched when it found nothing, and not judged when it errored', async () => {
      expect((await status(['*,dark,*,*,*'], own('pass')))[0]).toBe('unmatched');
      expect((await status('all', own('pass')))[0]).toBe('unmatched');
      expect(await status(['*,dark,*,*,*'], own('error'))).toEqual(['not-judged', `${unitId('default', DARK)}#${check} did not pass or fail`]);
    });
    it('an error of another check at the look is none of its own', async () => {
      const units = [...rendered(NIGHTLY_CONFIGS, [], { [unitId('default', DARK)]: 'error' }), ...own('pass')];
      const r = await go(await repo(buttonWith({ rule: `web/${check}`, configurations: 'all' })), web(units, () => true), { tier: 'nightly' });
      expect(r.exceptions[0]!.status).toBe('unmatched');
    });
    // review 2 of #271, ruling 10: the inverse
    it('counts for no other rule: axe ran, so an axe exception that matched nothing is unmatched whatever this visit did', async () => {
      const axeStatus = async (units: CheckUnitResult[]) => {
        const r = await go(await repo(buttonWith({ configurations: 'all' })), web(units, () => true), { tier: 'nightly' });
        return [r.exceptions[0]!.status, r.exceptions[0]!.detail];
      };
      expect((await axeStatus([...rendered(NIGHTLY_CONFIGS), ...own('error')]))[0]).toBe('unmatched');
      // nor does a unit of its own that ran show that axe did
      expect(await axeStatus(own('pass'))).toEqual(['not-judged', 'no web unit rendered Button/default']);
    });
  });

  // issue #270: axe at 320 px has a unit of its own, for a gallery state in the default look
  describe('an exception for web/axe-320/<rule>', () => {
    const at = (check: string, outcome: CheckUnitResult['outcome']) => rendered([DARK]).map((u): CheckUnitResult => ({ ...u, unit: `${u.unit}#${check}`, outcome }));
    const status = async (rule: string, units: CheckUnitResult[]) => {
      const r = await go(await repo(buttonWith({ rule, configurations: 'all' })), web([...rendered(NIGHTLY_CONFIGS), ...units], () => true), { tier: 'nightly' });
      return [r.exceptions[0]!.status, r.exceptions[0]!.detail];
    };
    const RULE = 'web/axe-320/color-contrast';

    it('counts the #axe-320 units alone', async () => {
      expect((await status(RULE, at('axe-320', 'pass')))[0]).toBe('unmatched');
      expect(await status(RULE, at('axe-320', 'error'))).toEqual(['not-judged', `${unitId('default', DARK)}#axe-320 did not pass or fail`]);
    });
    it('is not judged where no unit ran axe at 320 px, as in a Storybook gallery', async () => {
      expect(await status(RULE, [...at('reflow', 'pass'), ...at('text-spacing', 'pass')])).toEqual(['not-judged', `no ${RULE} unit rendered Button/default at a selected configuration`]);
    });
    it('an axe that failed at 320 px says nothing of reflow, or of axe at 1280', async () => {
      const units = [...at('reflow', 'pass'), ...at('axe-320', 'error')];
      expect((await status('web/reflow', units))[0]).toBe('unmatched');
      expect((await status('web/axe/color-contrast', units))[0]).toBe('unmatched');
    });
  });

  // issue #324: a unit that passed may have left an item unjudged, and says so as data
  describe('an exception for an item its unit left unjudged', () => {
    const BUTTON_PATH = 'body > main:nth-of-type(1) > button:nth-of-type(2)';
    const WHY = 'test input: what cuts it off cannot be told';
    const unit = (left: CheckUnitResult['unjudged'], findings: Finding[] = []): CheckUnitResult => ({
      unit: `${unitId('default', DARK)}#reflow`, scope: 'web', stage: 'rendered', outcome: findings.length > 0 ? 'fail' : 'pass', findings, ...(left === undefined ? {} : { unjudged: left }),
    });
    const left = (element: string, rule = 'web/reflow') => [{ rule, why: WHY, elements: [element], inside: true as const }];
    const run = async (ex: Ex, own: CheckUnitResult) =>
      go(await repo(buttonWith({ rule: 'web/reflow', configurations: 'all', ...ex })), web([...rendered(NIGHTLY_CONFIGS), own], () => true), { tier: 'nightly' });

    it.each([
      ['by its own path', [BUTTON_PATH]],
      ['by an element around it, which a finding may name', ['body > main:nth-of-type(1)']],
      ['by all', 'all' as const],
    ])('is not judged where it selects the item %s: the run says why and does not fail', async (_how, elements) => {
      const r = await run({ elements }, unit(left(BUTTON_PATH)));
      expect(r.exceptions[0]!.status).toBe('not-judged');
      expect(r.exceptions[0]!.detail).toContain(BUTTON_PATH);
      expect(r.exceptions[0]!.detail).toContain(WHY);
      expect(r.results.some((x) => x.unit.startsWith('web:rendered-exception:'))).toBe(false);
      expect(r.evaluation.exitCode).toBe(0);
    });

    it.each([
      ['its unit judged everything', {}, undefined],
      ['the item is another element', { elements: ['body > main:nth-of-type(1) > button:nth-of-type(1)'] }, left(BUTTON_PATH)],
      ['its path only begins like the item\'s', { elements: ['body > main:nth-of-type(1) > button:nth-of-type(2'] }, left(BUTTON_PATH)],
      ['the item lies around its element', { elements: [`${BUTTON_PATH} > span:nth-of-type(1)`] }, left(BUTTON_PATH)],
      ['the item is unjudged for another rule', {}, left(BUTTON_PATH, 'web/text-spacing')],
    ])('still matches nothing where %s', async (_what, ex, items) => {
      const r = await run(ex, unit(items));
      expect(r.exceptions[0]!.status).toBe('unmatched');
      expect(r.evaluation.exitCode).toBe(1);
    });

    // issue #318: the state's unit passes, and the unit beside it says that axe did not run
    it('is not judged where axe did not run beside a pass', async () => {
      const spec = buttonWith({ rule: 'web/axe/image-alt', configurations: 'all', elements: [BUTTON_PATH] });
      const at = rendered(NIGHTLY_CONFIGS).map((r) => (r.unit === unitId('default', DARK) ? { ...r, partial: true as const } : r));
      const beside: CheckUnitResult = { unit: `${unitId('default', DARK)}#axe`, scope: 'web', stage: 'rendered', outcome: 'not-run', findings: [], detail: 'test input' };
      const status = async (units: CheckUnitResult[]) => (await go(await repo(spec), web(units), { tier: 'nightly' })).exceptions[0]!.status;
      expect([await status([...at, beside]), await status(rendered(NIGHTLY_CONFIGS))]).toEqual(['not-judged', 'unmatched']);
    });

    // issue #354: axe judged the page without a frame it was kept out of, so nobody knows what it would have named in there
    it('is not judged where axe was kept out of a frame, and only for a rule of axe that ran', async () => {
      const at = rendered(NIGHTLY_CONFIGS).map((r) => (r.unit === unitId('default', DARK) ? { ...r, unjudged: axeUnjudged([], 'web/axe/', ['frame-title', 'image-alt']) } : r));
      const status = async (rule: string) => (await go(await repo(buttonWith({ rule, configurations: 'all', elements: ['iframe'] })), web(at, () => true), { tier: 'nightly' })).exceptions[0]!.status;
      expect([await status('web/axe/frame-title'), await status('web/axe/image-alt'), await status('web/hard-coded-string')]).toEqual(['not-judged', 'not-judged', 'unmatched']);
    });

    // the data of a hover step that was left out keeps no exception: the web adapter takes none for a motion rule
    it('an exception for web/hover-scale is refused by the web adapter, whatever the unit left out', async () => {
      const left = { partial: true as const, unjudged: [{ rule: 'web/hover-scale', why: WHY, elements: [], more: true as const }] };
      const at = rendered(NIGHTLY_CONFIGS).map((r) => (r.unit === unitId('default', DARK) ? { ...r, ...left } : r));
      const r = await go(await repo(buttonWith({ rule: 'web/hover-scale', configurations: 'all', elements: [BUTTON_PATH] })), web(at, (rule) => webAdapter.renderedExceptionRules!(rule).allowed), { tier: 'nightly' });
      expect(r.exceptions[0]!.status).toBe('refused');
      expect(r.evaluation.exitCode).toBe(1);
    });

    // what the unit lists besides names, and where a finding would name just the element listed
    const MORE = 'everything for web/reflow, and its list of that is not complete: there was more than it holds, or something it has no name for';
    const listed = (over: object) => [{ rule: 'web/reflow', why: WHY, elements: [] as string[], ...over }];
    it.each([
      ['more than it names', { elements: ['main'] }, listed({ more: true }), 'not-judged', MORE],
      ['more than it names, for all', {}, listed({ more: true }), 'not-judged', MORE],
      ['more than it names, beside another element', { elements: ['main'] }, listed({ elements: ['nav'], more: true }), 'not-judged', MORE],
      ['more than it names, before the entry that names it', { elements: ['main'] }, [...listed({ more: true }), { rule: 'web/reflow', why: 'the reason of main', elements: ['main'] }], 'not-judged', 'main for web/reflow: the reason of main'],
      ['more than it names, before an entry for all', {}, [...listed({ more: true }), { rule: 'web/reflow', why: 'the reason of main', elements: ['main'] }], 'not-judged', 'main for web/reflow: the reason of main'],
      ['what no exception can name, for all', {}, listed({ unnamed: true }), 'not-judged', `elements no exception can name for web/reflow: ${WHY}`],
      ['several, for all', {}, listed({ elements: ['main', 'nav'] }), 'not-judged', `main and others for web/reflow: ${WHY}`],
      ['one beside what no exception can name, for all', {}, listed({ elements: ['main'], unnamed: true }), 'not-judged', `main and others for web/reflow: ${WHY}`],
      ['what no exception can name, for one it names', { elements: ['main'] }, listed({ unnamed: true }), 'unmatched', undefined],
      ['an element a finding would name itself, for one around it', { elements: ['body > main'] }, listed({ elements: ['body > main > a'] }), 'unmatched', undefined],
    ])('left unjudged: %s', async (_what, ex, items, status, says) => {
      const r = await run(ex, unit(items));
      expect(r.exceptions[0]!.status).toBe(status);
      if (says !== undefined) expect(r.exceptions[0]!.detail).toBe(`${unitId('default', DARK)}#reflow could not judge ${says}; the exception may still cover it, so keep it`);
    });

    it('is unmatched where only a configuration, a state or a unit it does not select left something', async () => {
      const at = (state: string, c: RenderConfig): CheckUnitResult[] => rendered(NIGHTLY_CONFIGS).map((u) => (u.unit === unitId(state, c) ? { ...u, unjudged: left(BUTTON_PATH, RULE) } : u));
      const status = async (units: CheckUnitResult[]) => (await go(await repo(buttonWith({})), web(units), { tier: 'nightly' })).exceptions[0]!.status;
      expect([await status(at('default', LIGHT)), await status(at('default', DARK)), await status(at('hover', LIGHT))]).toEqual(['not-judged', 'unmatched', 'unmatched']);
    });

    // review 2 of #345, finding 1: the page puts the text elsewhere with the spacing, and it was accepted where it was or where it is
    describe('that text spacing moves', () => {
      const [MAIN, ASIDE] = ['body > main:nth-of-type(1)', 'body > aside:nth-of-type(1)'];
      const content = (over: Partial<PageContent>): PageContent => ({
        scrolls: [], cut: [], whole: [], unsure: [], missing: [], unjudged: { shadow: 0, shape: 0, frame: 0, blank: 0, bound: 0, margin: 0, spacing: 0, end: 0, edge: 0 }, rtl: false, incomplete: null, ...over,
      });
      const at = (box: string) => ({ id: '', kind: 'p', place: `${box} > p:nth-of-type(1)#0`, key: '1#0', name: 'test input' });
      const doubt = { ...at(MAIN), why: 'edge' as const };
      const cutThere = { ...at(ASIDE), element: ASIDE, by: 5, gone: false };
      const hiddenThere: MissingItem = { key: '1#0', how: 'hidden', element: `${ASIDE} > p:nth-of-type(1)` };
      it.each([
        ['unsure before, cut off there', content({ unsure: [doubt] }), content({ cut: [cutThere] })],
        ['unsure before, whole there', content({ unsure: [doubt] }), content({ whole: [at(ASIDE)] })],
        ['whole before, unsure there', content({ whole: [at(MAIN)] }), content({ unsure: [{ ...doubt, ...at(ASIDE) }] })],
        ['whole before, hidden there', content({ whole: [at(MAIN)] }), content({ missing: [hiddenThere] })],
      ])('%s: is not judged by the place before nor by the one with the spacing', async (_what, before, after) => {
        const own = { ...unit(unjudgedItems(TEXT_SPACING_RULE, textSpacingUnjudged(before, after))), unit: `${unitId('default', DARK)}#text-spacing` };
        const of = async (element: string) => {
          const r = await run({ rule: TEXT_SPACING_RULE, elements: [element] }, own);
          return [r.exceptions[0]!.status, r.evaluation.exitCode];
        };
        expect([await of(MAIN), await of(ASIDE), await of('body > nav:nth-of-type(1)')]).toEqual([['not-judged', 0], ['not-judged', 0], ['unmatched', 1]]);
      });
    });

    // review 2 of #345, finding 4: the reason printed is that of the item, wherever in the run it is named
    describe('in several units', () => { // a run's units are in the order of their ids, dark before light
      const reflowAt = (state: string, c: RenderConfig, items: CheckUnitResult['unjudged'], outcome: CheckUnitResult['outcome'] = 'pass'): CheckUnitResult =>
        ({ ...unit(items), unit: `${unitId(state, c)}#reflow`, outcome });
      const more = [{ rule: 'web/reflow', why: WHY, elements: [], more: true as const }];
      const saysOf = async (states: string[], ...own: CheckUnitResult[]) =>
        (await go(await repo(buttonWith({ rule: 'web/reflow', configurations: 'all', elements: ['body > main:nth-of-type(1)'], states })), web([...rendered(NIGHTLY_CONFIGS), ...own], () => true), { tier: 'nightly' })).exceptions[0]!;
      const NAMED = (at: string) => `${at}#reflow could not judge ${BUTTON_PATH} for web/reflow: ${WHY}; the exception may still cover it, so keep it`;
      const UNNAMED = `${unitId('default', DARK)}#reflow could not judge ${MORE}; the exception may still cover it, so keep it`;

      it('says the first that names an item, after one whose list is only incomplete', async () => {
        expect(await saysOf(['default'], reflowAt('default', DARK, more), reflowAt('default', LIGHT, left(BUTTON_PATH)))).toMatchObject({ status: 'not-judged', detail: NAMED(unitId('default', LIGHT)) });
        expect((await saysOf(['default'], reflowAt('default', DARK, left(BUTTON_PATH)), reflowAt('default', LIGHT, left(`${BUTTON_PATH} > b`)))).detail).toBe(NAMED(unitId('default', DARK)));
      });
      it('says it of a later state too', async () => {
        expect((await saysOf(['default', 'hover'], reflowAt('default', DARK, more), reflowAt('hover', LIGHT, left(BUTTON_PATH)))).detail).toBe(NAMED(unitId('hover', LIGHT)));
      });
      it('says the first list that is incomplete where none names one, also before a state that did not run', async () => {
        expect((await saysOf(['default'], reflowAt('default', DARK, more), reflowAt('default', LIGHT, more))).detail).toBe(UNNAMED);
        expect((await saysOf(['default', 'hover'], reflowAt('default', DARK, more), reflowAt('hover', LIGHT, undefined, 'not-run'))).detail).toBe(UNNAMED);
        // what did not run is a reason of its own, and the first stays the one said
        expect((await saysOf(['default', 'hover'], reflowAt('default', DARK, undefined, 'not-run'), reflowAt('hover', LIGHT, left(BUTTON_PATH)))).detail).toBe(`${unitId('default', DARK)}#reflow did not pass or fail`);
        expect((await saysOf(['default', 'hover'], reflowAt('default', DARK, undefined), reflowAt('hover', LIGHT, undefined, 'not-run'))).detail).toBe(`${unitId('hover', LIGHT)}#reflow did not pass or fail`);
      });
    });

    // review 2 of #345, finding 5: the entry that stands for the rules a unit had no room to name
    it('is not judged, whatever its rule, where the unit could not name every rule', async () => {
      const field = unjudgedField([{ rule: 'r'.repeat(UNJUDGED_MOST.size), items: [{ why: WHY, element: 'main' }] }]);
      const r = await run({ elements: ['nav'] }, unit(field));
      expect([r.exceptions[0]!.status, r.evaluation.exitCode]).toEqual(['not-judged', 0]);
      expect(r.exceptions[0]!.detail).toContain(MORE);
    });

    it('a pr run says nothing new of it, and the report carries it in the unit alone', async () => {
      const root = await repo(buttonWith({ rule: 'web/reflow', configurations: 'all' }));
      const r = await go(root, web([...rendered(PR_CONFIGS), unit(left(BUTTON_PATH))], () => true));
      expect(r.exceptions[0]!.detail).toContain('only a nightly run renders every configuration');
      expect(r.results.filter((x) => x.unjudged !== undefined).map((x) => [x.unit, x.outcome, x.unjudged])).toEqual([[`${unitId('default', DARK)}#reflow`, 'pass', left(BUTTON_PATH)]]);
    });

    it('is matched where it covers a finding too', async () => {
      const found: Finding = { rule: 'web/reflow', scope: 'web', stage: 'rendered', message: 'cut off', render: { component: 'Button', state: 'default', config: DARK, element: BUTTON_PATH } };
      const r = await run({ elements: 'all' }, unit(left('body > main:nth-of-type(1) > a:nth-of-type(1)'), [found]));
      expect(r.exceptions[0]!.status).toBe('matched');
      expect(r.evaluation.exitCode).toBe(0);
    });
  });

  it('a listed state that matched nothing beside one that did is printed, not failing', async () => {
    const root = await repo(buttonWith({ states: ['default', 'hover'] }));
    const r = await go(root, web(rendered(PR_CONFIGS, [axe('default', LIGHT)])));
    expect(r.exceptions[0]).toMatchObject({ status: 'matched', unmatchedStates: ['hover'] });
    expect(r.evaluation.exitCode).toBe(0);
    expect(formatHuman(r)).toMatch(/^EXCEPT .*matched 1 finding; nothing at hover/m);
  });
});

describe('expired, refused and missing evidence (spec stage)', () => {
  it('a past review-by is web/rendered-exception-expired, and the exception no longer applies', async () => {
    const root = await repo(buttonWith({ reviewBy: '2026-12-21' }));
    const r = await go(root, web(rendered(PR_CONFIGS, [axe('default', LIGHT)])));
    const spec = r.results.find((x) => x.unit === 'web:spec:rendered-exceptions');
    expect(spec?.findings.map((f) => [f.rule, f.scope, f.stage, f.file])).toEqual([['web/rendered-exception-expired', 'web', 'spec', SPEC]]);
    expect(r.findings.map((f) => f.rule).sort()).toEqual([RULE, 'web/rendered-exception-expired']);
    expect(r.exceptions[0]!.status).toBe('expired');
  });

  it('review-by today still applies', async () => {
    const r = await go(await repo(buttonWith({ reviewBy: TODAY })), web(rendered(PR_CONFIGS, [axe('default', LIGHT)])));
    expect(r.exceptions[0]!.status).toBe('matched');
  });

  it('a rule the adapter does not allow is web/rendered-exception-rule, and never applies', async () => {
    const r = await go(await repo(buttonWith({})), web(rendered(PR_CONFIGS, [axe('default', LIGHT)]), () => false));
    expect(r.findings.map((f) => f.rule).sort()).toEqual([RULE, 'web/rendered-exception-rule']);
    expect(r.findings.find((f) => f.rule === 'web/rendered-exception-rule')!.message).toBe(
      `Button: the web exception for ${RULE} names a rule izzy-ds lets no exception cover on web: test input: not allowed; it never applies`,
    );
    expect(r.exceptions[0]).toMatchObject({ status: 'refused', detail: `izzy-ds lets no exception cover ${RULE} on web: test input: not allowed; it never applies` });
    // an adapter without the seam allows none, and says so
    const none = await go(await repo(buttonWith({})), web(rendered(PR_CONFIGS, [axe('default', LIGHT)]), null));
    expect(none.exceptions[0]).toMatchObject({ status: 'refused', detail: `izzy-ds lets no exception cover ${RULE} on web: its adapter lets no exception cover any rule yet; it never applies` });
  });

  it('a repo path as evidence must exist: web/rendered-exception-evidence', async () => {
    const root = await repo(buttonWith({ evidence: ['docs/evidence/missing.txt'] }));
    const r = await go(root, web(rendered(PR_CONFIGS, [axe('default', LIGHT)])));
    // unverified, so it doesn't apply: the axe finding fails beside the evidence finding (review finding 3)
    expect(r.findings.map((f) => f.rule).sort()).toEqual([RULE, 'web/rendered-exception-evidence']);
    expect(r.exceptions[0]).toMatchObject({ status: 'unverified', detail: "its evidence docs/evidence/missing.txt doesn't exist; it doesn't apply until its evidence is there" });
    const ok = await go(await repo(buttonWith({ evidence: ['docs/evidence/card.txt'] }), { 'docs/evidence/card.txt': 'test input\n' }), web(rendered(PR_CONFIGS)));
    expect(ok.findings).toEqual([]);
  });
});

// review finding 4: statuses and coverage come from the units that survive validation and the suppressions that do
describe('a unit validation turns into an error proves nothing and matches nothing', () => {
  const nightlyOnly: Ex = { configurations: ['*,high-contrast,*,*,*'] };
  const twin = (rule: string): Finding[] => [axe('default', HIGH, { rule }), axe('default', HIGH, { rule })]; // one id twice

  it('two findings of another rule sharing an id at a selected state: not-judged, never unmatched', async () => {
    const r = await go(await repo(buttonWith(nightlyOnly)), web(rendered(NIGHTLY_CONFIGS, twin('web/axe/link-name'))), { tier: 'nightly' });
    expect(r.results.find((x) => x.unit === unitId('default', HIGH))?.outcome).toBe('error');
    expect(r.exceptions[0]).toMatchObject({ status: 'not-judged', matched: [] });
    expect(r.results.some((x) => x.unit.startsWith('web:rendered-exception:'))).toBe(false);
  });

  it('matched findings dropped with their unit are not matched: every matched id has a suppression', async () => {
    const r = await go(await repo(buttonWith(nightlyOnly)), web(rendered(NIGHTLY_CONFIGS, twin(RULE))), { tier: 'nightly' });
    expect(r.suppressions).toEqual([]);
    expect(r.exceptions[0]).toMatchObject({ status: 'not-judged', matched: [] });
    const suppressed = new Set(r.suppressions.map((s) => s.id));
    for (const e of r.exceptions) for (const id of e.matched) expect(suppressed.has(id)).toBe(true);
  });
});

// review finding 7: overlapping exceptions both match; the finding prints the first
describe('overlapping exceptions', () => {
  const all: Ex = {};
  const link: Ex = { elements: ['a.card-link'] };
  it.each([
    ['all elements first', [all, link]],
    ['the listed element first', [link, all]],
  ] as const)('%s: both are matched with the finding, which prints the first', async (_order, exs) => {
    const r = await go(await repo(buttonWith(...exs)), web(rendered(NIGHTLY_CONFIGS, [axe('default', LIGHT)])), { tier: 'nightly' });
    expect(r.suppressions).toHaveLength(1);
    const id = r.suppressions[0]!.id;
    expect(r.suppressions[0]!.suppression?.exception?.index).toBe(0);
    expect(r.exceptions.map((e) => [e.index, e.status, e.matched])).toEqual([[0, 'matched', [id]], [1, 'matched', [id]]]);
    expect(r.results.some((x) => x.unit.startsWith('web:rendered-exception:'))).toBe(false);
    expect(r.evaluation.exitCode).toBe(0);
  });
});

// review finding 3: validity is judged once per run, in any stage selection that applies or judges exceptions
describe('expired, refused and unverified evidence in any stage selection', () => {
  const cases: [string, Ex, string, string, ((rule: string) => boolean) | null][] = [
    ['missing evidence', { evidence: ['docs/evidence/missing.txt'] }, 'web/rendered-exception-evidence', 'unverified', (r) => r.startsWith('web/axe/')],
    ['a past review-by', { reviewBy: '2026-12-21' }, 'web/rendered-exception-expired', 'expired', (r) => r.startsWith('web/axe/')],
    ['a refused rule', {}, 'web/rendered-exception-rule', 'refused', null],
  ];
  for (const stages of [['rendered'], ['spec', 'rendered']] as const) {
    it.each(cases)(`--stage ${stages.join(',')}: %s never suppresses, and its finding is emitted once`, async (_what, ex, rule, status, allows) => {
      const r = await go(await repo(buttonWith(ex)), web(rendered(PR_CONFIGS, [axe('default', LIGHT)]), allows), { stages: [...stages] });
      expect(r.suppressions).toEqual([]);
      expect(r.findings.map((f) => f.rule).sort()).toEqual([RULE, rule]);
      expect(r.exceptions.map((e) => e.status)).toEqual([status]);
      expect(r.evaluation.exitCode).toBe(1);
    });
  }
});

// review findings 6, 9 and 10: the spec's format and the evidence, through spec loading and runCheck
describe('the format and the evidence through runCheck', () => {
  it('an entry that repeats another is core/spec-format at the repeat', async () => {
    const r = await go(await repo(buttonWith({}, {})), web(rendered(PR_CONFIGS)));
    expect(r.findings.map((f) => [f.rule, f.file, f.symbol])).toEqual([['core/spec-format', SPEC, 'rendered-exceptions.1']]);
  });

  // review 2, finding 3: the loader leaves the spec out, so its component isn't rendered; every run that renders says so
  describe.each([[['rendered']], [['spec', 'rendered']], [undefined]] as const)('stages %j', (stages) => {
    it.each([
      ['a repeated exception', buttonWith({}, {}), 'rendered-exceptions.1'],
      ['malformed https evidence', buttonWith({ evidence: ['https://?'] }), 'rendered-exceptions.0.evidence.0'],
      ['another format error, older than exceptions', BUTTON.replace(/^states:.*$/m, 'states: []'), 'states'],
    ])('a spec dropped for %s is reported once', async (_what, spec, symbol) => {
      const r = await go(await repo(spec), web(rendered(PR_CONFIGS)), stages === undefined ? {} : { stages: [...stages] });
      expect(r.results.filter((u) => u.unit.startsWith('core:spec-file:')).map((u) => [u.unit, u.outcome])).toEqual([[`core:spec-file:${SPEC}`, 'fail']]);
      expect(r.findings.map((f) => [f.rule, f.file, f.symbol])).toEqual([['core/spec-format', SPEC, symbol]]);
    });
  });

  it.each([
    ['a directory', (root: string) => mkdirSync(path.join(root, 'docs/evidence/dir'), { recursive: true }), 'docs/evidence/dir', 'is not a regular file'],
    ['a symlink out of the repo', (root: string) => {
      mkdirSync(path.join(root, 'docs/evidence'), { recursive: true });
      symlinkSync(fileURLToPath(import.meta.url), path.join(root, 'docs/evidence/out.txt')); // test input: a link to this file
    }, 'docs/evidence/out.txt', 'resolves outside the repo'],
  ] as const)('evidence that is %s is unverified, and the exception does not apply', async (_what, make, ev, why) => {
    const root = await repo(buttonWith({ evidence: [ev] }));
    make(root);
    const r = await go(root, web(rendered(PR_CONFIGS, [axe('default', LIGHT)])));
    expect(r.findings.map((f) => [f.rule, f.snippet ?? '']).sort()).toEqual([[RULE, ''], ['web/rendered-exception-evidence', ev]].sort());
    expect(r.exceptions[0]).toMatchObject({ status: 'unverified', detail: `its evidence ${ev} ${why}; it doesn't apply until its evidence is there` });
  });

  // a parent folder the run can't enter: EACCES, unlike a missing file. Skipped as root, who enters any folder.
  it.skipIf(process.getuid?.() === 0)('evidence that cannot be read is an error unit naming the platform and the spec; the rest of the report stands', async () => {
    const root = await repo(buttonWith({ evidence: ['docs/locked/evidence.txt'] }), { 'docs/locked/evidence.txt': 'test input\n' });
    chmodSync(path.join(root, 'docs/locked'), 0o000);
    try {
      const r = await go(root, web(rendered(PR_CONFIGS, [axe('default', LIGHT)])));
      const err = r.results.find((x) => x.outcome === 'error');
      expect(err).toMatchObject({ unit: `web:spec:rendered-exceptions:${SPEC}#0`, scope: 'web', stage: 'spec' });
      expect(err!.detail).toMatch(/^rendered-exceptions\[0\]\.evidence\[0\] docs\/locked\/evidence\.txt couldn't be read: .*EACCES/);
      expect(r.evaluation.exitCode).toBe(2);
      expect(r.findings.map((f) => f.rule)).toEqual([RULE]); // unverified, so it doesn't apply
      expect(r.exceptions[0]!.status).toBe('unverified');
    } finally {
      chmodSync(path.join(root, 'docs/locked'), 0o755);
    }
  });
});

describe('the exception and the baseline', () => {
  it('a finding both baselined and excepted is suppressed, and --update-baseline then removes its entry', async () => {
    const f = axe('default', LIGHT);
    const before = await repo(BUTTON);
    const first = await go(before, web(rendered(PR_CONFIGS, [f])));
    const root = await repo(buttonWith({}));
    await saveBaseline(root, withAccepted({ version: 1, entries: [] }, first.findings, 'Jane Doe: legacy, wave 3', '2026-12-01'));
    const r = await go(root, web(rendered(PR_CONFIGS, [f])));
    expect(r.findings).toEqual([]);
    expect(r.suppressions.map((s) => s.id)).toEqual([first.findings[0]!.id]);
    const removed = await updateBaseline(root, r);
    expect(removed.map((e) => e.id)).toEqual([first.findings[0]!.id]);
    expect((await loadBaseline(root)).entries).toEqual([]);
  });

  it('so it does where the unit left another element of the rule unjudged, and its list is not complete (review 1 of #359)', async () => {
    const f = axe('default', LIGHT);
    const first = await go(await repo(BUTTON), web(rendered(PR_CONFIGS, [f])));
    const root = await repo(buttonWith({}));
    await saveBaseline(root, withAccepted({ version: 1, entries: [] }, first.findings, 'Jane Doe: legacy, wave 3', '2026-12-01'));
    const doubt = [{ rule: RULE, why: 'test input', elements: ['a.other'], more: true as const }];
    const r = await go(root, web(rendered(PR_CONFIGS, [f]).map((u) => (u.unit === unitId('default', LIGHT) ? { ...u, unjudged: doubt } : u))));
    expect(r.suppressions.map((s) => s.id)).toEqual([first.findings[0]!.id]);
    expect((await updateBaseline(root, r)).map((e) => e.id)).toEqual([first.findings[0]!.id]);
    expect((await loadBaseline(root)).entries).toEqual([]);
  });

  it('a rendered-exception finding can never be accepted or stored in the baseline', async () => {
    const r = await go(await repo(buttonWith({ reviewBy: '2026-01-01' })), web(rendered(PR_CONFIGS)));
    const expired = r.findings.find((f) => f.rule === 'web/rendered-exception-expired') as FingerprintedFinding;
    expect(expired).toBeDefined();
    expect(() => withAccepted({ version: 1, entries: [] }, [expired], 'Jane Doe: later', TODAY)).toThrow(BaselineError);
    const entry = {
      id: expired.id, scope: 'web', stage: 'spec', identity: expired.identity, message: expired.message, reason: 'Jane Doe: later', added: TODAY,
    };
    expect(() => parseBaseline(JSON.stringify({ version: 1, entries: [entry] }))).toThrow(BaselineError);
  });

  it('--accept refuses a rendered-exception finding of the last run', async () => {
    const root = await repo(buttonWith({ reviewBy: '2026-01-01' }));
    const r = await go(root, web(rendered(PR_CONFIGS)), {}, { readOnly: false });
    const expired = r.findings.find((f) => f.rule === 'web/rendered-exception-expired')!;
    await expect(acceptFinding(root, expired.id, 'Jane Doe: later', TODAY, async () => 'izzy-ds')).rejects.toThrow(CheckUsageError);
    expect((await loadBaseline(root)).entries).toEqual([]);
  });

  it("a baseline entry can't mark a rendered-exception finding as baselined", async () => {
    // the entry is refused when the file is read, so a hand-written one stops the run instead of passing it
    const r = await go(await repo(buttonWith({ reviewBy: '2026-01-01' })), web(rendered(PR_CONFIGS)));
    expect(r.findings.find((f) => f.rule === 'web/rendered-exception-expired')?.baselined).toBe(false);
  });
});

describe('reports', () => {
  it('the text report names the exception on the SUPPRESS line and counts suppressions by exception', async () => {
    const r = await go(await repo(buttonWith({})), web(rendered(PR_CONFIGS, [axe('default', LIGHT)])));
    const text = formatHuman(r);
    expect(text).toMatch(/^SUPPRESS +web\/axe\/color-contrast .*IZZY \(2026-12-22\).*exception rendered-exceptions\[0\] in specs\/components\/button\.md; evidence https:\/\/github\.com\/IZZY-Agency\/izzy-ds\/issues\/160/m);
    expect(text).toMatch(/^EXCEPT +web\/axe\/color-contrast +web Button\/default .*matched 1 finding/m);
    expect(text).toContain('1 suppressed (1 by exception)');
  });

  it('an edit run (source only) neither judges nor lists exceptions', async () => {
    const r = await go(await repo(buttonWith({})), web(rendered(PR_CONFIGS)), { tier: 'edit', scope: { all: false, files: ['src/a.css'], components: [] } });
    expect(r.exceptions).toEqual([]);
    expect(formatHuman(r)).not.toContain('EXCEPT');
  });

  it('the JSON report stays version 1 and carries exceptions', async () => {
    const r = await go(await repo(buttonWith({})), web(rendered(PR_CONFIGS)));
    const json = JSON.parse(JSON.stringify(r)) as Record<string, unknown>;
    expect(json['version']).toBe(1);
    expect(json['exceptions']).toEqual([expect.objectContaining({ status: 'not-judged' })]);
  });
});

// review finding 11: which runs list exceptions, as the docs now say
describe('which runs judge and list exceptions', () => {
  it('a pr-tier rendered run prints one EXCEPT line per exception, each with its status', async () => {
    const root = await repo(buttonWith({}, { states: ['hover'], configurations: ['*,high-contrast,*,*,*'] }));
    const text = formatHuman(await go(root, web(rendered(PR_CONFIGS, [axe('default', LIGHT)]))));
    expect(text.split('\n').filter((l) => l.startsWith('EXCEPT'))).toEqual([
      'EXCEPT   web/axe/color-contrast  web Button/default  matched 1 finding  [rendered-exceptions[0] in specs/components/button.md]',
      'EXCEPT   web/axe/color-contrast  web Button/hover  not-judged: a pr run renders part of the matrix; only a nightly run renders every configuration, so only a nightly run can find an exception that matches nothing  [rendered-exceptions[1] in specs/components/button.md]',
    ]);
  });

  it('a pr run of the source stage alone neither judges nor lists exceptions', async () => {
    const r = await go(await repo(buttonWith({ reviewBy: '2026-01-01' })), web(rendered(PR_CONFIGS)), { stages: ['source'] });
    expect(r.exceptions).toEqual([]);
    expect(r.findings).toEqual([]); // nor reports an expired one: it renders nothing an exception could cover
    expect(formatHuman(r)).not.toContain('EXCEPT');
  });
});

// review finding 17: the boundaries the core keeps, each with a direct case
describe('boundaries', () => {
  it.each(['unmatched', 'expired', 'rule', 'evidence'])('web/rendered-exception-%s can never be accepted or baselined', async (kind) => {
    const r = await go(await repo(buttonWith({ reviewBy: '2026-01-01' })), web(rendered(PR_CONFIGS)));
    const base = r.findings.find((f) => f.rule === 'web/rendered-exception-expired') as FingerprintedFinding;
    const rule = `web/rendered-exception-${kind}`;
    const f: FingerprintedFinding = { ...base, rule, identity: { ...base.identity, rule } };
    expect(() => withAccepted({ version: 1, entries: [] }, [f], 'Jane Doe: later', TODAY)).toThrow(BaselineError);
    const entry = { id: f.id, scope: 'web', stage: 'spec', identity: f.identity, message: f.message, reason: 'Jane Doe: later', added: TODAY };
    expect(() => parseBaseline(JSON.stringify({ version: 1, entries: [entry] }))).toThrow(BaselineError);
  });

  it('a nightly run where a selected unit did not run is not-judged', async () => {
    const r = await go(await repo(buttonWith({ configurations: ['*,high-contrast,*,*,*'] })), web(rendered(NIGHTLY_CONFIGS, [], { [unitId('default', HIGH)]: 'not-run' })), { tier: 'nightly' });
    expect(r.exceptions[0]).toMatchObject({ status: 'not-judged', detail: `${unitId('default', HIGH)} did not pass or fail` });
  });

  it('a nightly run with a platform-wide rendered gap is not-judged', async () => {
    const gap: CheckUnitResult = { unit: 'web:rendered:browser', scope: 'web', stage: 'rendered', outcome: 'error', findings: [], detail: 'test input: no browser' };
    const r = await go(await repo(buttonWith({ configurations: ['*,high-contrast,*,*,*'] })), web([...rendered(NIGHTLY_CONFIGS), gap]), { tier: 'nightly' });
    expect(r.exceptions[0]).toMatchObject({ status: 'not-judged', detail: "web's rendered stage did not run in full" });
  });

  // what a component filter leaves: the run renders other components, none of this spec's
  it('a nightly run that rendered no unit of the component is not-judged', async () => {
    const other: CheckUnitResult = { unit: 'web:rendered:Card/default@izzy,light,ltr,default,en', scope: 'web', stage: 'rendered', outcome: 'pass', findings: [] };
    const r = await go(await repo(buttonWith({ configurations: ['*,high-contrast,*,*,*'] })), web([other]), { tier: 'nightly' });
    expect(r.exceptions[0]).toMatchObject({ status: 'not-judged' });
    expect(r.results.some((x) => x.unit.startsWith('web:rendered-exception:'))).toBe(false);
  });

  it('a finding served from the rendered cache is matched like a fresh one', async () => {
    const root = await repo(buttonWith({}));
    const first = await go(root, web(rendered(PR_CONFIGS, [axe('default', LIGHT)])), {}, { readOnly: false });
    expect(first.exceptions[0]!.status).toBe('matched');
    // the second run's adapter renders nothing: every Button unit comes from the cache the first run wrote
    const again = await go(root, web([]), {}, { readOnly: true });
    expect(again.coverage.platforms.web?.cached.length).toBeGreaterThan(0);
    expect(again.suppressions.map((f) => f.id)).toEqual(first.suppressions.map((f) => f.id));
    expect(again.exceptions[0]).toMatchObject({ status: 'matched', matched: first.exceptions[0]!.matched });
  });

  it.each([
    ['observe', 0],
    ['baseline', 1],
    ['strict', 1],
  ] as const)('an unmatched exception at %s exits %i', async (level, code) => {
    const r = await go(await repo(buttonWith({ configurations: ['*,high-contrast,*,*,*'] }), {}, level), web(rendered(NIGHTLY_CONFIGS)), { tier: 'nightly' });
    expect(r.exceptions[0]!.status).toBe('unmatched');
    expect(r.evaluation.exitCode).toBe(code);
  });
});

// review finding 18: reports, old and new
describe('reports, old and new', () => {
  it('a stored version-1 report from before exceptions still parses and prints', async () => {
    const r = await go(await repo(BUTTON), web(rendered(PR_CONFIGS, [axe('default', LIGHT)])));
    const legacy = JSON.parse(JSON.stringify(r)) as Record<string, unknown>;
    delete legacy['exceptions'];
    const parsed = parseStoredReport(JSON.stringify(legacy));
    expect(parsed).not.toBeNull();
    const text = formatHuman(parsed as unknown as CheckReport);
    expect(text).not.toContain('EXCEPT');
    expect(text).toMatch(/ 0 suppressed · /);
  });

  it('the summary counts inline suppressions and exceptions apart', async () => {
    const own = axe('hover', LIGHT, { suppression: { marker: 'storybook a11y override', reason: 'Team: story-level override' } });
    const r = await go(await repo(buttonWith({})), web(rendered(PR_CONFIGS, [axe('default', LIGHT), own])));
    expect(formatHuman(r)).toContain(' 2 suppressed (1 by exception) · ');
  });

  it.each([
    ['matched', {}, [axe('default', LIGHT)], 'matched 1 finding'],
    ['not-judged', {}, [], 'not-judged: a pr run renders part of the matrix'],
    ['expired', { reviewBy: '2026-01-01' }, [], 'expired: its review-by date 2026-01-01 is past; it no longer applies'],
    ['refused', { rule: 'web/visual-diff' }, [], 'refused: izzy-ds lets no exception cover web/visual-diff on web: test input: not allowed; it never applies'],
    ['unverified', { evidence: ['docs/evidence/missing.txt'] }, [], "unverified: its evidence docs/evidence/missing.txt doesn't exist; it doesn't apply until its evidence is there"],
  ] as const)('the text report prints %s', async (_status, ex, findings, verdict) => {
    const text = formatHuman(await go(await repo(buttonWith(ex as unknown as Ex)), web(rendered(PR_CONFIGS, [...findings]))));
    expect(text.split('\n').find((l) => l.startsWith('EXCEPT'))).toContain(`  ${verdict}`);
  });

  it('the text report prints unmatched', async () => {
    const r = await go(await repo(buttonWith({ configurations: ['*,high-contrast,*,*,*'] })), web(rendered(NIGHTLY_CONFIGS)), { tier: 'nightly' });
    expect(formatHuman(r).split('\n').find((l) => l.startsWith('EXCEPT'))).toContain('  unmatched: matched nothing in a nightly run that rendered every unit it selects');
  });
});
