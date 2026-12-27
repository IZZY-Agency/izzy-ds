// axe at 320 CSS px (issue #270), in Playwright's Chromium on the IZZY example's own states. The pages with a fault are test
// inputs: a state's page with one change of its HTML. It needs the example installed (`npm ci --prefix examples/izzy/web`).
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { AxeBuilder } from '@axe-core/playwright';
import { chromium, type Browser } from '@playwright/test';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { CheckUnitResult, RenderConfig } from '../../../src/core/types.js';
import { renderedUnitId } from '../../../src/check/units.js';
import type { RenderPlan, RenderUnit, UnitOutcome } from '../../../src/adapters/web/rendered/plan-file.js';
import { plannedResults } from '../../../src/adapters/web/rendered/run-rendered.js';
import { serveStatic } from '../../../src/adapters/web/rendered/static-server.js';
import type { Running } from '../../../src/adapters/web/rendered/server.js';
import { renderUnit } from '../../../src/adapters/web/rendered/suite.js';
import { limit } from '../../helpers/limits.js';
import { buildExample, EXAMPLE_STATES as STATES, exampleFolder, statePage } from '../../support/example-site.js';

vi.setConfig({ testTimeout: limit(30_000), hookTimeout: 180_000 });

const config: RenderConfig = { brand: 'izzy', appearance: 'dark', direction: 'ltr', textSize: 'default', locale: 'en' };
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
// test input: two buttons side by side, large at 1280 px and too small and too close at 320
const SMALL = '<style>.ti button{inline-size:44px;block-size:44px;padding:0;border:0;font-size:8px;color:#000;background:#fff}@media (max-width:400px){.ti button{inline-size:12px;block-size:12px}}</style><div class="ti"><button id="ti-a">1</button><button id="ti-b">2</button></div>';
const IMAGE = '<img id="ti-img" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=">'; // test input: no alt, at every width
const WIDE = '<div style="inline-size:900px">Test input</div>'; // test input: the page scrolls sideways at 320 px
const NO_AXE = "<script>if (innerWidth < 640) Object.defineProperty(window, 'axe', { get: () => undefined, set: () => { throw new Error('test input: no axe here'); } });</script>";

let browser: Browser;
let server: Running;
let site: string;
let states: { component: string; state: string }[];
beforeAll(async () => {
  site = exampleFolder('izzy-ds-axe-narrow-site-');
  await buildExample(site);
  states = readdirSync(path.join(site, STATES)).flatMap((component) => readdirSync(path.join(site, STATES, component)).map((state) => ({ component, state })));
  const page = (name: string, html: string) => statePage(site, 'Card', 'default', name, '</body>', `${html}</body>`);
  page('small', SMALL);
  page('small-and-image', SMALL + IMAGE);
  page('wide-no-axe', WIDE + NO_AXE);
  page('no-axe', NO_AXE);
  page('wide-small', WIDE + SMALL);
  page('throws-late', `${SMALL}<script>if (innerWidth < 640) Object.defineProperty(window, 'axe', { configurable: true, get: () => undefined, set: (value) => { Object.defineProperty(window, 'axe', { value, writable: true, configurable: true }); setTimeout(() => { throw new Error('test input: thrown while axe runs'); }, 0); } });</script>`);
  page('moves-on', `${SMALL}<script>let n = 0; const card = document.querySelector('.card'); document.body.style.overflowX = 'hidden'; setInterval(() => { card.style.translate = (200 + (n++ * 7) % 300) + 'px'; }, 40);</script>`);
  page('gradient', '<p id="ti-gradient" style="color:#777;background:linear-gradient(#000,#fff)">Test input</p>');
  server = await serveStatic(site);
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser?.close();
  await server?.stop();
});

const url = (component: string, state: string) => `${server.url}/${STATES}/${component}/${state}/?brand=izzy&theme=dark&dir=ltr`;
const unitOf = (component: string, state: string, checks: RenderUnit['checks']): RenderUnit => ({
  id: renderedUnitId('web', component, state, config, checks.includes('reflow') ? 'reflow' : undefined), component, state, config, url: url(component, state), checks, screenshot: '',
});
const render = (u: RenderUnit, timeout = 0): Promise<UnitOutcome> => {
  const plan: RenderPlan = { v: 1, root: site, results: 'results', a11yTags: TAGS, units: [u] };
  return renderUnit(browser, u, plan, { timeout, snapshotPath: () => path.join(site, 'unused.png') }, false, Date.now());
};
const narrow = (state: string, component = 'Card', timeout = 0) => render(unitOf(component, state, ['reflow', 'axe-320']), timeout);
const found = (o: UnitOutcome) => (o.axe320 ?? []).map((a) => `${a.rule} ${a.target}`).sort();
/** The state's unit and its `#reflow` unit, rendered and judged as a run judges them. */
async function judged(state: string): Promise<CheckUnitResult[]> {
  const units = [unitOf('Card', state, ['axe']), unitOf('Card', state, ['reflow', 'axe-320'])];
  const outcomes = new Map(await Promise.all(units.map(async (u) => [u.id, await render(u)] as const)));
  return plannedResults(units, outcomes, () => 'no result', new Map(), true, 'izzy-ds');
}

describe('axe at 320 px on the example', () => {
  it('finds nothing in any state, and nothing that comes from the low window alone', async () => {
    expect(states.length).toBeGreaterThan(10);
    const queue = [...states, { component: 'Card', state: 'small' }, { component: 'Card', state: 'small-and-image' }];
    await Promise.all(Array.from({ length: 4 }, async () => {
      for (let s = queue.shift(); s !== undefined; s = queue.shift()) {
        const at256 = await narrow(s.state, s.component);
        expect(at256.error, `${s.component}/${s.state}`).toBeUndefined();
        expect(at256.axe320Error, `${s.component}/${s.state}`).toBeUndefined();
        const context = await browser.newContext({ viewport: { width: 320, height: 800 }, colorScheme: 'dark', reducedMotion: 'reduce' });
        const page = await context.newPage();
        await page.goto(url(s.component, s.state));
        const tall = await new AxeBuilder({ page }).withTags(TAGS).analyze();
        await context.close();
        expect(found(at256), `${s.component}/${s.state}`).toEqual(tall.violations.flatMap((v) => v.nodes.map((n) => `${v.id} ${n.target.join(' >>> ')}`)).sort());
        if (states.includes(s)) expect(found(at256), `${s.component}/${s.state}`).toEqual([]);
        else expect(found(at256)).toContain('target-size #ti-a');
      }
    }));
  });

  it('a fault only at 320 px is a finding that says so; one at both widths is the state\'s alone, and counted', async () => {
    const [state, reflow] = await judged('small-and-image');
    expect(state!.findings.map((f) => [f.rule, f.render!.element])).toEqual([['web/axe/image-alt', '#ti-img']]);
    expect(reflow!.unit).toMatch(/#reflow$/);
    expect(reflow!.outcome).toBe('fail');
    expect(reflow!.findings.map((f) => [f.rule, f.render!.element]).sort()).toEqual([['web/axe-320/target-size', '#ti-a'], ['web/axe-320/target-size', '#ti-b']]);
    for (const f of reflow!.findings) expect(f.message).toMatch(/^at 320 CSS px wide, and not at 1280: /);
    expect(reflow!.detail).toContain('1 fault that axe found at 320 CSS px is there at 1280 too');
  });

  it("reflow's finding stands where axe could not run at 320 px, and the unit's check beside it is not run", async () => {
    const [, reflow, axe] = await judged('wide-no-axe');
    expect([reflow!.outcome, reflow!.findings.map((f) => f.rule)]).toEqual(['fail', ['web/reflow']]);
    expect([axe!.unit, axe!.outcome]).toEqual([renderedUnitId('web', 'Card', 'wide-no-axe', config, 'axe-320'), 'not-run']);
    expect(axe!.detail).toContain('test input: no axe here');
  });

  it('with nothing to report beside it, a failed axe leaves the unit not run, never passed', async () => {
    const [, reflow, ...rest] = await judged('no-axe');
    expect(rest).toEqual([]);
    expect([reflow!.outcome, reflow!.findings]).toEqual(['not-run', []]);
    expect(reflow!.detail).toContain('axe did not judge the page at 320 CSS px wide');
  });

  it('reports both when both find something', async () => {
    const [, reflow] = await judged('wide-small');
    expect([...new Set(reflow!.findings.map((f) => f.rule))].sort()).toEqual(['web/axe-320/target-size', 'web/reflow']);
  });

  it("axe that is not done by half of the test's time is not run, and reflow's result stands", async () => {
    const o = await narrow('wide-small', 'Card', 1);
    expect(o.error).toBeUndefined();
    expect(o.reflow).toHaveLength(1);
    expect(o.axe320).toBeUndefined();
    expect(o.axe320Error).toContain("half of the test's time");
  });

  it('what the page throws while axe runs takes nothing from the measurement before it', async () => {
    const o = await narrow('throws-late');
    expect([o.error, o.reflow, found(o)]).toEqual([undefined, [], ['target-size #ti-a', 'target-size #ti-b']]);
  });

  it('a measurement that failed is the error of the unit, whatever axe would find', async () => {
    const o = await narrow('moves-on');
    expect(o.error).toContain('the layout did not settle at 320 px');
    expect([o.axe320, o.axe320Error]).toEqual([undefined, undefined]);
  });

  it('what axe calls incomplete is no finding', async () => {
    const context = await browser.newContext({ viewport: { width: 320, height: 256 }, colorScheme: 'dark' });
    const page = await context.newPage();
    await page.goto(url('Card', 'gradient'));
    const raw = await new AxeBuilder({ page }).withTags(TAGS).analyze();
    await context.close();
    expect(raw.incomplete.flatMap((v) => v.nodes.map((n) => `${v.id} ${n.target.join()}`))).toContain('color-contrast #ti-gradient');
    expect((await narrow('gradient')).axe320).toEqual([]);
  });

  it('does not run where the plan does not ask for it', async () => {
    const o = await render(unitOf('Card', 'small', ['reflow']));
    expect(o).toEqual({ id: o.id, reflow: [] });
  });
});
