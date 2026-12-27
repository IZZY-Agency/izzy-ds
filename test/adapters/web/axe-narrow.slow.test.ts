// axe at 320 CSS px (issue #270), in Playwright's Chromium on the IZZY example's own states. The pages with a fault are test
// inputs: a state's page with one change of its HTML. It needs the example installed (`npm ci --prefix examples/izzy/web`).
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { AxeBuilder } from '@axe-core/playwright';
import { chromium, type Browser, type BrowserContextOptions } from '@playwright/test';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { CheckUnitResult, RenderConfig } from '../../../src/core/types.js';
import { renderedUnitId } from '../../../src/check/units.js';
import type { RenderPlan, RenderUnit, UnitOutcome } from '../../../src/adapters/web/rendered/plan-file.js';
import { plannedResults } from '../../../src/adapters/web/rendered/run-rendered.js';
import { settle } from '../../../src/adapters/web/rendered/looping-animations.js';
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
// test input: a text that is black on white in every frame of an animation without end, and too faint in its own style
const ANIMATED = '<style>@keyframes ti-ink{from,to{color:#000}}</style><p id="ti-ink" style="color:#bbb;background:#fff;animation:ti-ink 1s linear infinite !important">Test input</p>';
// test input: a text on white with `color` as its own style and an animation
const paragraph = (id: string, color: string, animation: string) => `<style>#${id}{color:${color};background:#fff;animation:${animation}}</style><p id="${id}">Test input</p>`;
// test input: `count` fades of a text, each a minute long and started by a script at the end of the one before it
const chain = (id: string, count: number) => `<p id="${id}" style="color:#000;background:#fff">Test input</p><script>{
  let left = ${count}; const next = () => { if (left-- > 0) document.getElementById('${id}').animate([{ color: '#bbb' }, { color: '#000' }], 60_000).onfinish = next; }; next();
}</script>`;
// test input: a page that holds back every animation frame its scripts ask for, as a story with a fake clock does
const NO_FRAMES = '<script>window.requestAnimationFrame = () => 0;</script>';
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
  page('no-axe', NO_AXE);
  page('animated', ANIMATED);
  page('fading', paragraph('ti-fading', '#000', 'ti-fade 60s') + '<style>@keyframes ti-fade{from{color:#bbb}}</style>');
  page('faded-out', paragraph('ti-hidden', '#bbb', 'ti-show 60s') + '<style>@keyframes ti-show{from,90%{opacity:0}}</style>');
  page('chained', `${paragraph('ti-chained', '#000', 'ti-fade 60s')}<style>@keyframes ti-fade{from{color:#bbb}}</style><script>{
    const p = document.getElementById('ti-chained'); p.addEventListener('animationend', () => { p.animate([{ color: '#bbb' }, { color: '#000' }], 60_000); }, { once: true });
  }</script>`);
  page('ten', chain('ti-ten', 10));
  page('eleven', SMALL + chain('ti-eleven', 11));
  page('no-frames', `${paragraph('ti-no-frames', '#000', 'ti-fade 60s')}<style>@keyframes ti-fade{from{color:#bbb}}</style>${SMALL}${NO_FRAMES}`);
  page('held', paragraph('ti-held', '#000', 'ti-fade 60s paused') + '<style>@keyframes ti-fade{from{color:#bbb}}</style>');
  page('no-finish', `${paragraph('ti-no-finish', '#000', 'none')}<script>{
    const a = document.getElementById('ti-no-finish').animate([{ color: '#bbb' }, { color: '#bbb' }], 60_000); a.finish = () => { throw new DOMException('test input', 'InvalidStateError'); };
  }</script>`);
  page('moving', `<style>@keyframes ti-spin{to{rotate:1turn}}@keyframes ti-in{from{opacity:0}}
    #ti-spin{inline-size:20px;block-size:20px;animation:ti-in 60s,ti-spin 1s linear infinite}#ti-in{animation:ti-in 60s}#ti-all{transition:all 1s}#ti-grow{transition:width 1s}</style>
    <div id="ti-spin"></div><p id="ti-in">Test input</p><p id="ti-all">Test input</p><p id="ti-grow">Test input</p>`);
  page('throws', `${SMALL}<script>throw new Error('test input: a page that threw');</script>`);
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
  id: renderedUnitId('web', component, state, config, checks[0] === 'axe' || checks[0] === 'motion' ? undefined : checks[0]), component, state, config, url: url(component, state), checks, screenshot: '',
});
const render = (u: RenderUnit, on: Browser = browser): Promise<UnitOutcome> => {
  const plan: RenderPlan = { v: 1, root: site, results: 'results', a11yTags: TAGS, units: [u] };
  return renderUnit(on, u, plan, { timeout: 0, snapshotPath: () => path.join(site, 'unused.png') }, false, Date.now());
};
const narrow = (state: string, component = 'Card', on?: Browser) => render(unitOf(component, state, ['axe-320']), on);
/** The browser with every window 800 px high: a visit in it differs from the suite's own by the height alone. */
const tallBrowser = () => ({ newContext: (o: BrowserContextOptions) => browser.newContext({ ...o, viewport: { width: o.viewport!.width, height: 800 } }) }) as unknown as Browser;
const RUNNING = 'axe read the page while an animation was still running, so what it found can depend on the moment';
const found = (o: UnitOutcome) => (o.axe ?? []).map((a) => `${a.rule} ${a.target}`).sort();
/** The state's unit, its `#axe-320` and its `#reflow` unit, rendered and judged as a run judges them. */
async function judged(state: string): Promise<CheckUnitResult[]> {
  const units = (['axe', 'axe-320', 'reflow'] as const).map((check) => unitOf('Card', state, [check]));
  const outcomes = new Map(await Promise.all(units.map(async (u) => [u.id, await render(u)] as const)));
  return plannedResults(units, outcomes, () => 'no result', new Map(), true, 'izzy-ds');
}

describe('axe at 320 px on the example', () => {
  it('finds nothing in any state, and nothing that comes from the low window alone', async () => {
    expect(states.length).toBeGreaterThan(10);
    // the last one fades a text in: it differs between two visits unless both bring it to its end (review 2 of #311, finding 8)
    const queue = [...states, ...['small', 'small-and-image', 'fading'].map((state) => ({ component: 'Card', state }))];
    await Promise.all(Array.from({ length: 4 }, async () => {
      for (let s = queue.shift(); s !== undefined; s = queue.shift()) {
        const at256 = await narrow(s.state, s.component);
        expect(at256.error, `${s.component}/${s.state}`).toBeUndefined();
        const at800 = await narrow(s.state, s.component, tallBrowser());
        expect(at800.error, `${s.component}/${s.state}`).toBeUndefined();
        expect(found(at256), `${s.component}/${s.state}`).toEqual(found(at800));
        if (states.includes(s) || s.state === 'fading') expect(found(at256), `${s.component}/${s.state}`).toEqual([]);
        else expect(found(at256)).toContain('target-size #ti-a');
      }
    }));
  });

  it("a fault only at 320 px is a finding that says so; one at both widths is the state's alone, and counted", async () => {
    const [state, own, reflow] = await judged('small-and-image');
    expect(state!.findings.map((f) => [f.rule, f.render!.element])).toEqual([['web/axe/image-alt', '#ti-img']]);
    expect([own!.unit, own!.outcome]).toEqual([renderedUnitId('web', 'Card', 'small-and-image', config, 'axe-320'), 'fail']);
    expect(own!.findings.map((f) => [f.rule, f.render!.element]).sort()).toEqual([['web/axe-320/target-size', '#ti-a'], ['web/axe-320/target-size', '#ti-b']]);
    for (const f of own!.findings) expect(f.message).toMatch(/^at 320 CSS px wide, and not at 1280: /);
    expect(own!.detail).toContain('1 fault that axe found at 320 CSS px is there at 1280 too');
    expect([reflow!.outcome, reflow!.findings, reflow!.detail]).toEqual(['pass', [], undefined]);
  });

  it('an axe that fails at 320 px is the error of its own unit; reflow is judged as ever', async () => {
    const [state, own, reflow] = await judged('no-axe');
    expect([state!.outcome, own!.outcome, reflow!.outcome]).toEqual(['pass', 'error', 'pass']);
    expect(own!.detail).toContain('test input: no axe here');
  });

  // review of #311, finding 1: the reflow measurement cancels such an animation, which shows a style no reader sees
  it('leaves an animation without end running, at 320 px as at 1280', async () => {
    const context = await browser.newContext({ viewport: { width: 320, height: 256 }, colorScheme: 'dark', reducedMotion: 'reduce' });
    const page = await context.newPage();
    await page.goto(url('Card', 'animated'));
    await page.evaluate(settle);
    const settled = await new AxeBuilder({ page }).withTags(TAGS).analyze();
    await context.close();
    expect(settled.violations.flatMap((v) => v.nodes.map((n) => `${v.id} ${n.target.join()}`))).toEqual(['color-contrast #ti-ink']);
    const [state, own] = await judged('animated');
    expect([state!.outcome, own!.outcome, own!.findings, own!.detail]).toEqual(['pass', 'pass', [], undefined]);
  });

  // a page in the middle of a fade gives another result at each moment: each of these animations takes a minute
  const elements = (r: CheckUnitResult) => r.findings.map((f) => `${f.rule} ${f.render!.element}`);
  it.each(['fading', 'chained'])('judges the page with its entrance over, at both widths: %s', async (name) => {
    const [state, own] = await judged(name);
    expect([state!.outcome, elements(state!), own!.outcome, elements(own!)]).toEqual(['pass', [], 'pass', []]);
  });
  it('finds at both widths what an entrance hides at first', async () => {
    const [state, own] = await judged('faded-out');
    expect([elements(state!), own!.outcome]).toEqual([['web/axe/color-contrast #ti-hidden'], 'pass']);
    expect(own!.detail).toContain('is there at 1280 too');
  });
  it.each([['held', 'one that is paused'], ['no-finish', 'one that cannot be finished']])('leaves an animation as the page shows it (%s): %s', async (name) => {
    const [state, own] = await judged(name);
    expect([elements(state!), own!.outcome]).toEqual([[`web/axe/color-contrast #ti-${name}`], 'pass']);
    expect(own!.detail).toContain('is there at 1280 too');
  });

  // review 2 of #311, finding 3: a page that starts an animation at each end is judged in the middle of one, and it says so
  it('says so when an animation still runs after ten ends, and then claims nothing about the other width', async () => {
    const [state, own] = await judged('eleven');
    expect(elements(state!)).toEqual(['web/axe/color-contrast #ti-eleven']);
    expect(state!.detail).toBe(RUNNING);
    expect(elements(own!).sort()).toEqual(['web/axe-320/target-size #ti-a', 'web/axe-320/target-size #ti-b']);
    for (const f of own!.findings) expect(f.message).toMatch(/^at 320 CSS px wide: /);
    expect(own!.detail).toContain(RUNNING);
  });
  it('says nothing when the tenth end was the last', async () => {
    const [state, own] = await judged('ten');
    expect([state!.outcome, state!.detail, own!.outcome, own!.detail]).toEqual(['pass', undefined, 'pass', undefined]);
  });

  // review 2 of #311, finding 4: the page's frames may never come, so the wait for them has a bound, and it is the runner's
  it.each([[['axe', 'pseudo'], []], [['axe-320'], ['target-size #ti-a', 'target-size #ti-b']]] as const)('a page that gives no animation frame loses no result of its visit: %j', async (checks, faults) => {
    const o = await render(unitOf('Card', 'no-frames', [...checks]));
    expect([o.error, o.axeUnrest, found(o), o.pseudo !== undefined]).toEqual([undefined, 'no-frame', faults, checks.length === 2]);
  });

  it('takes nothing from the motion check after it: only an animation without end is reported, and it still is', async () => {
    const [alone, after] = await Promise.all([render(unitOf('Card', 'moving', ['motion'])), render(unitOf('Card', 'moving', ['axe', 'motion']))]);
    const motion = (o: UnitOutcome) => o.motion!.map((f) => [f.rule, f.render!.element, f.message]);
    expect(motion(after)).toEqual(motion(alone));
    expect(after.motionNotes).toEqual(alone.motionNotes);
    expect(after.motion!.map((f) => f.rule).sort()).toEqual(['web/animated-layout-property', 'web/looping-animation', 'web/transition-all']);
  });

  // the visit is the 1280 px one's: what a page throws doesn't stop axe there, and the page's `#reflow` unit is the error
  it('a page that throws is judged at 320 px as at 1280, and is an error of its reflow unit', async () => {
    const [state, own, reflow] = await judged('throws');
    expect([state!.outcome, own!.outcome, reflow!.outcome]).toEqual(['pass', 'fail', 'error']);
    expect(own!.findings.map((f) => f.render!.element).sort()).toEqual(['#ti-a', '#ti-b']);
    expect(reflow!.detail).toContain('test input: a page that threw');
  });

  it('what axe calls incomplete is no finding', async () => {
    const context = await browser.newContext({ viewport: { width: 320, height: 256 }, colorScheme: 'dark' });
    const page = await context.newPage();
    await page.goto(url('Card', 'gradient'));
    const raw = await new AxeBuilder({ page }).withTags(TAGS).analyze();
    await context.close();
    expect(raw.incomplete.flatMap((v) => v.nodes.map((n) => `${v.id} ${n.target.join()}`))).toContain('color-contrast #ti-gradient');
    expect((await narrow('gradient')).axe).toEqual([]);
  });
});
