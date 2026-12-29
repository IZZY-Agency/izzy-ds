// A state that shows a frame in which no timer comes back (issue #354): axe waits for one after each rule, so inside such a
// frame it never answers. The frame is left out by axe's `exclude`, and everything else of the visit is kept. The pages are
// test inputs, served from this process and judged with Playwright's Chromium.
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { chromium, type Browser, type Page } from '@playwright/test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { RenderConfig } from '../../../src/core/types.js';
import { renderedUnitId } from '../../../src/check/units.js';
import type { RenderPlan, RenderUnit } from '../../../src/adapters/web/rendered/plan-file.js';
import { plannedResults } from '../../../src/adapters/web/rendered/run-rendered.js';
import { silentFrames } from '../../../src/adapters/web/rendered/silent-frames.js';
import { renderUnit } from '../../../src/adapters/web/rendered/suite.js';
import { limit } from '../../helpers/limits.js';

const config: RenderConfig = { brand: 'fx', appearance: 'dark', direction: 'ltr', textSize: 'default', locale: 'en' };
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
const esc = (s: string) => s.replaceAll('&', '&amp;').replaceAll('"', '&quot;');
const IMG = '<img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=">'; // no alt: what axe has to find in each document
const doc = (body: string) => `<!doctype html><html lang="en"><head><title>Test input</title></head><body>${IMG}${body}</body></html>`;
const frame = (attrs: string, body = '') => `<iframe ${attrs} srcdoc="${esc(doc(body))}"></iframe>`;
const good = (id: string, body = '') => frame(`id="${id}" title="${id}"`, body);
const NO_TIMERS = '<script>window.setTimeout = () => 0;</script>';
const SILENT = frame('sandbox');
const held = (body = '') => frame('title="held"', NO_TIMERS + body);
const inShadow = (html: string, mode: 'open' | 'closed') => `<div></div><script>document.currentScript.previousElementSibling.attachShadow({ mode: '${mode}' }).innerHTML = ${JSON.stringify(html).replaceAll('<', '\\u003c')};</script>`;

const MAIN = 'body > main:nth-of-type(1) > iframe:nth-of-type';
const NESTED = 'body > iframe:nth-of-type(1)';
const PAGE = 'image-alt main > img';
const NO_SCRIPTS = (name: string) => ({ frame: name });
const NO_TIMER = (name: string) => ({ frame: name, noTimerWithin: expect.any(Number) as number });
type Case = [name: string, body: string, axe: string[], left: object[] | undefined];
const CASES: Case[] = [
  ['no frame', '', [PAGE], undefined],
  ['a plain frame', good('good'), [PAGE, 'image-alt #good >>> img'], undefined],
  ['sandbox', SILENT, [PAGE], [NO_SCRIPTS(`${MAIN}(1)`)]],
  ['sandbox, no document of its own', '<iframe sandbox></iframe>', [PAGE], [NO_SCRIPTS(`${MAIN}(1)`)]],
  ['sandbox, no answer but a 204', '<iframe sandbox src="/204"></iframe>', [PAGE], [NO_SCRIPTS(`${MAIN}(1)`)]],
  ['sandboxed by its own response', '<iframe title="f" src="/csp"></iframe>', [PAGE], [NO_SCRIPTS(`${MAIN}(1)`)]],
  ['sandbox beside a good frame', SILENT + good('good'), [PAGE, 'image-alt #good >>> img'], [NO_SCRIPTS(`${MAIN}(1)`)]],
  ['sandbox="allow-scripts"', frame('id="good" title="good" sandbox="allow-scripts"'), [PAGE, 'image-alt #good >>> img'], undefined],
  // a story's own matchMedia says yes to every query, so it can't be believed that no script runs there
  ['a good frame with a matchMedia of its own', frame('id="good" title="good"', '<script>window.matchMedia = () => ({ matches: true });</script>'), [PAGE, 'image-alt #good >>> img'], undefined],
  ['a page that holds its timers', held(), [PAGE], [NO_TIMER(`${MAIN}(1)`)]],
  ['good in silent', held(good('good')), [PAGE], [NO_TIMER(`${MAIN}(1)`)]],
  ['silent in good', good('good', SILENT), [PAGE, 'image-alt #good >>> img'], [NO_SCRIPTS(`${MAIN}(1) >>> ${NESTED}`)]],
  ['silent in silent', frame('sandbox', SILENT), [PAGE], [NO_SCRIPTS(`${MAIN}(1)`)]],
  ['held in held', held(held()), [PAGE], [NO_TIMER(`${MAIN}(1)`)]],
  // its answers come 2.5 s late, then as they should: slow is not silent
  ['a slow frame', frame('id="good" title="good"', '<script>{ const real = window.setTimeout.bind(window); let open; window.setTimeout = (f, ms = 0, ...a) => { open ??= performance.now() + 2500; return real(f, Math.max(ms, open - performance.now()), ...a); }; }</script>'), [PAGE, 'image-alt #good >>> img'], undefined],
  // nothing in a shadow root anchors a path to its top: `iframe:nth-of-type(1)` alone is the good frame's selector too
  ['in an open shadow root, over a good frame', inShadow(`${SILENT}<section>${good('good')}</section>`, 'open'), [PAGE, 'image-alt div >> #good >>> img'], [NO_SCRIPTS('body > main:nth-of-type(1) > div:nth-of-type(1) >> iframe:nth-of-type(1)')]],
  // a field of a form stands in for the form's property of its name
  ['in a form with fields named as properties', `<form><input type="hidden" name="parentElement"><input type="hidden" name="localName"><input type="hidden" name="previousElementSibling">${SILENT}</form>`, [PAGE], [NO_SCRIPTS('body > main:nth-of-type(1) > form:nth-of-type(1) > iframe:nth-of-type(1)')]],
  // axe enters none of these. They hold their timers, so a run that asked one would wait, and say so
  ...([
    ['display: none', `<div style="display:none">${held()}</div>`], ['visibility: hidden', `<div style="visibility:hidden">${held()}</div>`],
    ['content-visibility: hidden', `<div style="content-visibility:hidden">${held()}</div>`], ['aria-hidden', `<div aria-hidden="true">${held()}</div>`],
    ['inert', `<div inert>${held()}</div>`], ['a closed <details>', `<details><summary>Test input</summary>${held()}</details>`],
    ['a closed shadow root', inShadow(held(), 'closed')], ['not slotted', `<div>${held()}</div><script>document.currentScript.previousElementSibling.attachShadow({ mode: 'open' });</script>`],
    ['an <object>', '<object data="/held" type="text/html" aria-label="Test input"></object>'],
    ['display: none, sandbox', `<div style="display:none">${SILENT}</div>`],
  ] as const).map(([name, body]): Case => [`hidden from axe: ${name}`, body, [PAGE], undefined]),
];

const page = (body: string) => `<!doctype html><html lang="en" data-brand="fx" data-theme="dark" dir="ltr"><head><title>⟦Test input⟧</title>
<style>@keyframes spin{to{rotate:1turn}}.spin{animation:spin 1s linear infinite}</style></head><body><p translate="no" style="background:#b00020;color:#fff">FAKE DATA — test input</p>
<main>${IMG}<p class="spin">⟦Turns⟧</p><p>Plain</p>${body}</main></body></html>`;

let browser: Browser;
let server: http.Server;
let base: string;
beforeAll(async () => {
  browser = await chromium.launch();
  server = http.createServer((req, res) => {
    const at = req.url!.split('?')[0]!;
    if (at === '/204') return void res.writeHead(204).end();
    const own: Record<string, string> = { '/csp': doc(''), '/held': doc(NO_TIMERS) };
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...(at === '/csp' ? { 'content-security-policy': 'sandbox' } : {}) });
    res.end(own[at] ?? page(CASES[Number(at.slice(1))]?.[1] ?? ''));
  });
  await new Promise<void>((done) => { server.listen(0, '127.0.0.1', done); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, limit(30_000));
afterAll(async () => {
  await browser?.close();
  server?.closeAllConnections();
  server?.close();
});

const urlOf = (name: string) => `${base}/${CASES.findIndex((c) => c[0] === name)}`;
const id = (check?: string) => renderedUnitId('web', 'Embed', 'default', config, check);
const unitAt = (name: string, checks: RenderUnit['checks'], own?: string): RenderUnit => ({ id: id(own), component: 'Embed', state: 'default', config, url: urlOf(name), checks, screenshot: '' });
// the visit's limit: a frame that holds its timers is given up 8 s into it
const visit = (u: RenderUnit, timeout = 12_000) => renderUnit(browser, u, { v: 1, root: '/unused', results: 'r', a11yTags: TAGS, units: [u] } satisfies RenderPlan, { timeout, snapshotPath: () => '' }, false, Date.now());

describe('axe on a page with a frame that gives no timer back', () => {
  it.each(CASES)('%s', async (name, _body, axe, left) => {
    const o = await visit(unitAt(name, ['axe']), name === 'a slow frame' ? 30_000 : undefined);
    expect(o.error).toBeUndefined();
    expect(o.axe?.map((a) => `${a.rule} ${a.target}`).sort()).toEqual([...axe].sort());
    expect(o.axeFramesLeft).toEqual(left);
    // each rule of axe says that it did not judge everything, and nothing else does
    const open = (o.axeUnjudged ?? []).filter((x) => x.more).map((x) => x.rule);
    expect([open.includes('web/axe/frame-title'), open.includes('web/axe/image-alt'), open.every((r) => r.startsWith('web/axe/'))]).toEqual([left !== undefined, left !== undefined, true]);
  }, limit(30_000));

  it('the visit keeps what its other checks find, at both widths, and is no error', async () => {
    const units = [unitAt('sandbox', ['axe', 'pseudo', 'motion']), unitAt('sandbox', ['axe-320'], 'axe-320')];
    const outcomes = await Promise.all(units.map((u) => visit(u, 30_000)));
    const results = plannedResults(units, new Map(outcomes.map((o) => [o.id, o])), () => 'no result', new Map(), true, 'izzy-ds');
    expect(results.map((r) => [r.unit, r.outcome, r.findings.map((f) => f.rule).sort()])).toEqual([
      [id(), 'fail', ['web/axe/image-alt', 'web/hard-coded-string', 'web/looping-animation']], [id('axe-320'), 'pass', []],
    ]);
    for (const r of results) expect(r.detail).toContain(`${MAIN}(1)`);
  }, limit(30_000));

  // the media query is the short way, not the proof: without it the timer says the same, later
  it('a frame that runs no scripts is left out by its timer where the browser does not say so', async () => {
    const context = await browser.newContext();
    try {
      const opened: Page = await context.newPage();
      await opened.goto(urlOf('sandbox'));
      const waits: number[] = [];
      const ask = () => silentFrames(opened, () => { waits.push(1500); return 1500; });
      expect((await ask()).map((f) => [f.frame, f.noTimerWithin])).toEqual([[`${MAIN}(1)`, undefined]]);
      await opened.frames()[1]!.evaluate(() => { window.matchMedia = () => ({ matches: false }) as MediaQueryList; });
      expect((await ask()).map((f) => [f.frame, f.noTimerWithin])).toEqual([[`${MAIN}(1)`, 1500]]);
    } finally {
      await context.close();
    }
  }, limit(30_000));

  // a frame below the fold that loads lazily gives no answer at all, and axe gives up on it by itself
  it('a sandboxed frame that has not loaded costs a second at most, and is not named', async () => {
    const context = await browser.newContext();
    try {
      const opened: Page = await context.newPage();
      await opened.goto(urlOf('no frame'));
      await opened.evaluate(() => { document.querySelector('main')!.insertAdjacentHTML('beforeend', '<div style="height:20000px"></div><iframe sandbox loading="lazy" src="/held"></iframe><iframe loading="lazy" src="/held"></iframe>'); });
      const started = Date.now();
      expect(await silentFrames(opened, () => 20_000)).toEqual([]);
      expect(Date.now() - started).toBeLessThan(10_000); // far from the frame's wait, with room for a busy machine
    } finally {
      await context.close();
    }
  }, limit(30_000));
});
