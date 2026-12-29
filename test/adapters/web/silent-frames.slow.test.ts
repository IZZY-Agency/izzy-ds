// A state that shows a frame in which no timer comes back (issue #354): axe waits for one after each rule, so inside such a
// frame it never answers. The frame is left out by axe's `exclude`, and everything else of the visit is kept. The pages are
// test inputs, served from this process and judged with Playwright's Chromium.
import { readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { chromium, type Browser, type Page } from '@playwright/test';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { RenderConfig } from '../../../src/core/types.js';
import { renderedUnitId } from '../../../src/check/units.js';
import { PLAN_ENV, resultFile, type RenderPlan, type RenderUnit, type UnitOutcome } from '../../../src/adapters/web/rendered/plan-file.js';
import { plannedResults } from '../../../src/adapters/web/rendered/run-rendered.js';
import { silentFrames } from '../../../src/adapters/web/rendered/silent-frames.js';
import { defineRenderedSuite, renderUnit } from '../../../src/adapters/web/rendered/suite.js';
import { limit } from '../../helpers/limits.js';
import { tempDir } from '../../helpers/temp.js';

const config: RenderConfig = { brand: 'fx', appearance: 'dark', direction: 'ltr', textSize: 'default', locale: 'en' };
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
const esc = (s: string) => s.replaceAll('&', '&amp;').replaceAll('"', '&quot;');
const IMG = '<img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=">'; // no alt: what axe has to find in each document
const doc = (body: string) => `<!doctype html><html lang="en"><head><title>Test input</title></head><body>${IMG}${body}</body></html>`;
const frame = (attrs: string, body = '') => `<iframe ${attrs} srcdoc="${esc(doc(body))}"></iframe>`;
const good = (id: string, body = '') => frame(`id="${id}" title="${id}"`, body);
const NO_TIMERS = '<script>window.setTimeout = () => 0;</script>';
// answers 2.5 s late, then as it should: slow is not silent
const SLOW = '<script>{ const real = window.setTimeout.bind(window); let open; window.setTimeout = (f, ms = 0, ...a) => { open ??= performance.now() + 2500; return real(f, Math.max(ms, open - performance.now()), ...a); }; }</script>';
const SILENT = frame('sandbox');
const held = (body = '') => frame('title="held"', NO_TIMERS + body);
const inShadow = (html: string, mode: 'open' | 'closed') => `<div></div><script>document.currentScript.previousElementSibling.attachShadow({ mode: '${mode}' }).innerHTML = ${JSON.stringify(html).replaceAll('<', '\\u003c')};</script>`;

const MAIN = 'body > main:nth-of-type(1) > iframe:nth-of-type';
const NESTED = 'body > iframe:nth-of-type(1)';
const PAGE = 'image-alt img';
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
  ['a slow frame', frame('id="good" title="good"', SLOW), [PAGE, 'image-alt #good >>> img'], undefined],
  ['three that hold their timers, and one in a slow frame', held() + held() + held() + good('good', SLOW + held()), [PAGE, 'image-alt #good >>> img'], [1, 2, 3].map((n) => NO_TIMER(`${MAIN}(${n})`)).concat(NO_TIMER(`${MAIN}(4) >>> ${NESTED}`))],
  // nothing in a shadow root anchors a path to its top: `iframe:nth-of-type(1)` alone is the good frame's selector too
  ['in an open shadow root, over a good frame', inShadow(`${SILENT}<section>${good('good')}</section>`, 'open'), [PAGE, 'image-alt div >> #good >>> img'], [NO_SCRIPTS('body > main:nth-of-type(1) > div:nth-of-type(1) >> iframe:nth-of-type(1)')]],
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

const on = async (name: string, use: (opened: Page) => Promise<void>) => {
  const context = await browser.newContext();
  try {
    const opened = await context.newPage();
    await opened.goto(urlOf(name));
    await use(opened);
  } finally {
    await context.close();
  }
};

describe('axe on a page with a frame that gives no timer back', () => {
  it.each(CASES)('%s', async (name, _body, axe, left) => {
    const o = await visit(unitAt(name, ['axe']), name.includes('slow') ? 30_000 : undefined);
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

  // axe's own functions stop at such a form (issue #356), so it is asked for here alone
  it('names a frame in a form whose fields are named as properties', async () => {
    await on('no frame', async (opened) => {
      await opened.evaluate((html) => { document.querySelector('main')!.insertAdjacentHTML('beforeend', html); }, `<form>${['parentElement', 'localName', 'previousElementSibling', 'getRootNode', 'getAttribute'].map((n) => `<input name="${n}">`).join('')}${SILENT}</form>`);
      expect(await silentFrames(opened, 5000)).toEqual([{ frame: 'body > main:nth-of-type(1) > form:nth-of-type(1) > iframe:nth-of-type(1)', selectors: [[expect.any(String)]] }]);
    });
  }, limit(30_000));

  it('all frames share one wait, one in a frame that answers late too', async () => {
    await on('three that hold their timers, and one in a slow frame', async (opened) => {
      const waits = (await silentFrames(opened, 4000)).map((f) => f.noTimerWithin!);
      expect(waits).toHaveLength(4);
      expect(waits[3]).toBeLessThanOrEqual(1500); // its outer frame took 2.5 s of the four
    });
  }, limit(30_000));

  // review 2 of #355: a wait may not end the visit. Here the suite itself runs, each visit at the limit Playwright gives it
  it('several frames that hold their timers leave the visit time to write its outcome', async () => {
    const root = tempDir('izzy-ds-silent-frames-');
    const name = 'three that hold their timers, and one in a slow frame';
    const units = [unitAt(name, ['axe', 'pseudo', 'motion']), unitAt(name, ['axe-320'], 'axe-320')];
    const bodies: ((fixtures: { browser: Browser }, info: object) => Promise<void>)[] = [];
    const test = Object.assign((_id: string, body: (typeof bodies)[number]) => { bodies.push(body); }, { slow: () => undefined });
    writeFileSync(path.join(root, 'plan.json'), JSON.stringify({ v: 1, root, results: 'results', a11yTags: TAGS, units } satisfies RenderPlan));
    vi.stubEnv(PLAN_ENV, path.join(root, 'plan.json'));
    try {
      defineRenderedSuite({ test, expect: undefined } as never);
    } finally {
      vi.unstubAllEnvs();
    }
    await Promise.all(bodies.map(async (body, i) => {
      const info = { timeout: [90_000, 30_000][i]!, status: 'passed', snapshotPath: () => '' };
      const over = setTimeout(() => { info.status = 'timedOut'; }, info.timeout);
      await body({ browser }, info);
      clearTimeout(over);
    }));
    const written = units.map((u) => JSON.parse(readFileSync(path.join(root, resultFile(u.id, 'results')), 'utf8')) as UnitOutcome);
    expect(written.map((o) => [o.error, o.axe?.length, o.axeFramesLeft?.length, o.motion?.length])).toEqual([[undefined, 2, 4, 1], [undefined, 2, 4, undefined]]);
    // and with the motion pass, whose hover step closes at 45 s, they are given up 30 s into the visit
    expect(Math.max(...written[0]!.axeFramesLeft!.map((f) => f.noTimerWithin!))).toBeLessThanOrEqual(30_000);
  }, limit(90_000));

  it('a visit that is late keeps the time axe needs after the frames', async () => {
    const u = unitAt('a page that holds its timers', ['axe-320'], 'axe-320');
    const info = { timeout: 30_000, snapshotPath: () => '' };
    const o = await renderUnit(browser, u, { v: 1, root: '/unused', results: 'r', a11yTags: TAGS, units: [u] }, info, false, Date.now() - 22_000);
    expect([o.error, o.axe?.length, o.axeFramesLeft]).toEqual([undefined, 1, [NO_TIMER(`${MAIN}(1)`)]]);
    expect(o.axeFramesLeft![0]!.noTimerWithin).toBeLessThan(1000); // 4 to 5 s if only the end of the visit were kept free
  }, limit(30_000));

  // the media query is the short way, not the proof: without it the timer says the same, later
  it('a frame that runs no scripts is left out by its timer where the browser does not say so', async () => {
    await on('sandbox', async (opened) => {
      const ask = () => silentFrames(opened, 1500);
      expect((await ask()).map((f) => [f.frame, f.noTimerWithin])).toEqual([[`${MAIN}(1)`, undefined]]);
      await opened.frames()[1]!.evaluate(() => { window.matchMedia = () => ({ matches: false }) as MediaQueryList; });
      expect((await ask()).map((f) => [f.frame, f.noTimerWithin])).toEqual([[`${MAIN}(1)`, expect.closeTo(1500, -3)]]);
    });
  }, limit(30_000));

  // a frame below the fold that loads lazily gives no answer at all, and axe gives up on it by itself
  it('a frame that has not loaded costs a second at most, and only with a sandbox, and is not named', async () => {
    await on('no frame', async (opened) => {
      await opened.evaluate(() => { document.querySelector('main')!.insertAdjacentHTML('beforeend', '<div style="height:20000px"></div><iframe sandbox loading="lazy" src="/held"></iframe><iframe loading="lazy" src="/held"></iframe>'); });
      const asked = opened.mainFrame().childFrames().map((f) => vi.spyOn(f, 'evaluate'));
      const started = Date.now();
      expect(await silentFrames(opened, 20_000)).toEqual([]);
      expect(Date.now() - started).toBeLessThan(10_000); // far from the frame's wait, with room for a busy machine
      expect(asked.map((f) => f.mock.calls.length > 0)).toEqual([true, false]); // without a sandbox there is nothing to ask
    });
  }, limit(30_000));
});
