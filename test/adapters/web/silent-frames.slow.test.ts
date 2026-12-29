// A state that shows a frame in which no timer comes back (issue #354): axe waits for one after each rule, so inside such a
// frame it never answers. The frame is left out by axe's `exclude`, and everything else of the visit is kept. The pages are
// test inputs, served from this process and judged with Playwright's Chromium.
import { readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { chromium, type Browser, type Frame, type Page } from '@playwright/test';
import { afterAll, beforeAll, describe, expect, it, vi, type MockInstance } from 'vitest';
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
// answers one timer, and is busy for a minute right after it
const BUSY = '<script>{ const real = window.setTimeout.bind(window); window.setTimeout = (f, ms, ...a) => real(() => { f(...a); real(() => { for (const end = performance.now() + 60_000; performance.now() < end;); }, 0); }, ms); }</script>';
const SILENT = frame('sandbox');
const held = (body = '') => frame('title="held"', NO_TIMERS + body);
// a host with `light` children and `html` in its shadow root
const inShadow = (html: string, mode: 'open' | 'closed' = 'open', light = '', attrs = '') => `<div ${attrs}>${light}</div><script>document.currentScript.previousElementSibling.attachShadow({ mode: '${mode}' }).innerHTML = ${JSON.stringify(html).replaceAll('<', '\\u003c')};</script>`;
// a mock that names one query, and says that no script runs where one does
const NO_SCRIPTING = "<script>window.matchMedia = (q) => ({ matches: q === '(scripting: none)' });</script>";
const FOUND = 'const real = Element.prototype.querySelector; Element.prototype.querySelector = function (s) { return real.call(this, s) ?? document.body; };';
// takes away what the look at a frame's place reads, so that it throws in this document
const NO_LOOK = '<script>delete window.ShadowRoot;</script>';

const MAIN = 'body > main:nth-of-type(1) > iframe:nth-of-type';
const NESTED = 'body > iframe:nth-of-type(1)';
const PAGE = 'image-alt img';
const NO_SCRIPTS = (name: string) => ({ frame: name });
const NO_TIMER = (name: string) => ({ frame: name, noTimerWithin: expect.any(Number) as number });
const NO_ANSWER = (name: string) => ({ frame: name, noAnswerWithin: expect.any(Number) as number });
type Case = [name: string, body: string, axe: string[], left: object[] | undefined];

// Every way to hide a frame, in every place it can have, with a sandboxed frame: `hidden` says that axe never enters it. Such a
// frame is not left out, so its own visit is the proof: axe runs there with no exclusion, and would wait for good if it did.
const WAYS = { 'visibility: hidden': 'style="visibility:hidden"', 'display: none': 'style="display:none"', 'content-visibility: hidden': 'style="content-visibility:hidden"', 'aria-hidden': 'aria-hidden=" TRUE "', inert: 'inert' };
const HIDING: [way: string, where: string, body: string, hidden: boolean][] = [
  ...Object.entries(WAYS).flatMap(([way, a]): typeof HIDING => {
    const slot = way === 'visibility: hidden'; // the one that the frame inherits; axe reads its tree without the slots, whatever they have
    return [
      [way, 'the frame', frame(`sandbox ${a}`), way !== 'content-visibility: hidden'],
      [way, 'an ancestor', `<div ${a}><p>${SILENT}</p></div>`, true],
      [way, 'a slot', inShadow(`<slot ${a}></slot>`, 'open', SILENT), slot],
      [way, 'a slot in a slot', inShadow(`<slot ${a}><slot></slot></slot>`, 'open', SILENT), slot],
      [way, 'a slot in the document', `<slot ${a}>${SILENT}</slot>`, slot],
      [way, 'a slot with its own content', inShadow(`<slot ${a}>${SILENT}</slot>`), slot],
      [way, 'around a slot', inShadow(`<p ${a}><slot></slot></p>`, 'open', SILENT), true],
      [way, 'the host of a slotted frame', inShadow('<slot></slot>', 'open', SILENT, a), true],
      [way, "the host of a frame's shadow root", inShadow(SILENT, 'open', '', a), true],
    ];
  }),
  ['visibility: hidden', 'an ancestor of a frame that is visible again', `<div style="visibility:hidden">${frame('sandbox style="visibility:visible"')}</div>`, false],
  ['a closed <details>', 'an ancestor', `<details><summary>Test input</summary><div>${SILENT}</div></details>`, true],
  ['a closed <details>', 'the parent', `<details><summary>Test input</summary>${SILENT}</details>`, true],
  ['a closed <details>', 'around a slot', inShadow('<details><summary>Test input</summary><slot></slot></details>', 'open', SILENT), true],
  ['a closed <details>', 'the parent of its summary', `<details><summary>Test input ${SILENT}</summary></details>`, false],
  ['a closed <details>', 'around the slot of its summary', inShadow('<details><slot></slot></details>', 'open', `<summary>Test input ${SILENT}</summary>`), false],
  ['a closed <details>', 'the parent of its second summary', `<details><summary>Test input</summary><summary>${SILENT}</summary></details>`, true],
  ['a closed <details>', 'around the slot of its second summary', inShadow('<details><slot></slot></details>', 'open', `<summary>Test input</summary><summary>${SILENT}</summary>`), true],
  ['a closed <details>', "around a slot whose own content is the first summary", inShadow(`<details><slot name="none"><summary>Test input</summary></slot><summary>${SILENT}</summary></details>`), true],
  ['a closed <details>', 'around a slot in a slot with the first summary', `<div><template shadowrootmode="open"><div><template shadowrootmode="open"><details><slot></slot><summary>${SILENT}</summary></details></template><slot></slot></div></template><summary>Test input</summary></div>`, true],
  ['not slotted', 'in an open host', inShadow('', 'open', SILENT), true],
  ['not slotted', 'in an open host, deeper', inShadow('', 'open', `<p>${SILENT}</p>`), true],
  ['not slotted', 'in a closed host', inShadow('', 'closed', SILENT), false],
  ['a closed shadow root', 'around the frame', inShadow(SILENT, 'closed'), true],
];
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
  // the first <div> of two namespaces: `div:nth-of-type(1) > iframe` is the path of both frames
  ['beside a good frame in an element of another namespace', `<section><div>${SILENT}</div></section><script>{ const other = document.createElementNS('urn:izzy-ds:test-input', 'div'); other.innerHTML = ''; document.currentScript.previousElementSibling.append(other); const t = document.createElement('template'); t.innerHTML = ${JSON.stringify(good('good')).replaceAll('<', '\\u003c')}; other.append(t.content); }</script>`,
    [PAGE, 'image-alt #good >>> img'], [NO_SCRIPTS('body > main:nth-of-type(1) > section:nth-of-type(1) > div:nth-of-type(1) > iframe:nth-of-type(1)')]],
  ['in an element whose name has a dot', `<x-a.b>${SILENT}</x-a.b>`, [PAGE], [NO_SCRIPTS('body > main:nth-of-type(1) > x-a.b:nth-of-type(1) > iframe:nth-of-type(1)')]],
  ['on a page without CSS.escape', `<script>delete CSS.escape;</script>${SILENT}`, [PAGE], [NO_SCRIPTS(`${MAIN}(1)`)]],
  ['a good frame that says no script runs there', frame('id="good" title="good"', NO_SCRIPTING), [PAGE, 'image-alt #good >>> img'], undefined],
  ['a page that holds its timers and says no script runs there', held(NO_SCRIPTING), [PAGE], [NO_TIMER(`${MAIN}(1)`)]],
  // two APIs of the page alone: every query matches, and what is not found is the page's body
  ['a good frame whose matchMedia and querySelector always have an answer', frame('id="good" title="good"', `<script>window.matchMedia = () => ({ matches: true }); ${FOUND}</script>`), [PAGE, 'image-alt #good >>> img'], undefined],
  ['a good frame that says no script runs there, and whose querySelector always has an answer', frame('id="good" title="good"', NO_SCRIPTING + `<script>${FOUND}</script>`), [PAGE, 'image-alt #good >>> img'], undefined],
  ['a good frame that says no script runs there, and whose firstElementChild is always there', frame('id="good" title="good"', NO_SCRIPTING + "<script>Object.defineProperty(Element.prototype, 'firstElementChild', { get: () => document.createElement('p') });</script>"), [PAGE, 'image-alt #good >>> img'], undefined],
  // a sanitizer's innerHTML: DOMParser makes elements of what is in a <noscript>, as no script runs in its document
  ['a good frame whose matchMedia matches all and whose innerHTML is sanitized', frame('id="good" title="good"', "<script>window.matchMedia = () => ({ matches: true }); Object.defineProperty(Element.prototype, 'innerHTML', { set(html) { this.replaceChildren(...new DOMParser().parseFromString('<body>' + html, 'text/html').body.childNodes); } });</script>"), [PAGE, 'image-alt #good >>> img'], undefined],
  // axe enters a frame on the way to one it is kept out of, also one that it would have stayed out of by itself
  ['silent in good, in the second summary of a closed <details>', `<details><summary>Test input</summary><summary>${good('good', SILENT)}</summary></details>`, [PAGE], undefined],
  ['a frame without a title', frame('id="good"'), [PAGE, 'frame-title #good', 'image-alt #good >>> img'], undefined],
  // the XML parser reads a <noscript> as elements everywhere, so there it proves nothing
  ['a good XHTML frame that says no script runs there', '<iframe id="good" title="good" src="/xhtml"></iframe>', [PAGE, 'image-alt #good >>> img'], undefined],
  ['sandbox, XHTML', '<iframe sandbox src="/xhtml"></iframe>', [PAGE], [NO_TIMER(`${MAIN}(1)`)]],
  // what is inside can't be looked at, so the frame around it is the nearest that axe can be kept out of
  ['in a good frame that can not be looked into', good('good', NO_LOOK + SILENT), [PAGE], [NO_ANSWER(`${MAIN}(1)`)]],
  ['in the second of two good frames, which can not be looked into', good('good', good('in', NO_LOOK + good('deep'))), [PAGE, 'image-alt #good >>> img'], [NO_ANSWER(`${MAIN}(1) >>> ${NESTED}`)]],
  ['a page that can not be looked at', NO_LOOK + SILENT + good('good'), [], undefined],
  ...HIDING.map(([way, where, body, hidden]): Case => [`${way}, ${where}: ${hidden ? 'axe stays out' : 'axe would enter'}`, body, [PAGE], hidden ? undefined : [NO_SCRIPTS(expect.any(String) as string)]]),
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
    if (at === '/xhtml') {
      const lie = NO_SCRIPTING.replace('=>', '=&gt;');
      return void res.writeHead(200, { 'content-type': 'application/xhtml+xml' }).end(`<html xmlns="http://www.w3.org/1999/xhtml" lang="en"><head><title>Test input</title>${lie}</head><body>${IMG.replace('>', '/>')}</body></html>`);
    }
    const chain = /^\/chain(\d+)$/.exec(at);
    const own: Record<string, string> = {
      '/csp': doc(''), '/held': doc(NO_TIMERS), '/busy': doc(BUSY + good('in')), '/around-busy': page(`<iframe title="busy" src="${base.replace('127.0.0.1', 'localhost')}/busy"></iframe>`),
      '/chain': page('<iframe title="chain" src="/chain1"></iframe>'), ...(chain === null ? {} : { [at]: doc(SLOW + (chain[1] === '11' ? '' : `<iframe title="chain" src="/chain${Number(chain[1]) + 1}"></iframe>`)) }),
    };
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
const visit = async (u: RenderUnit, timeout = 12_000): Promise<UnitOutcome> => {
  let over: NodeJS.Timeout | undefined;
  const late = new Promise<UnitOutcome>((done) => { over = setTimeout(() => done({ id: u.id, error: 'test: the visit did not end' }), timeout + 8_000); });
  const outcome = await Promise.race([late, renderUnit(browser, u, { v: 1, root: '/unused', results: 'r', a11yTags: TAGS, units: [u] } satisfies RenderPlan, { timeout, snapshotPath: () => '' }, false, Date.now())]);
  clearTimeout(over);
  return outcome;
};

/** The outcomes that the suite itself writes for `units`, each visit at the limit Playwright gives it: one that is not over by then writes none. */
async function written(units: RenderUnit[], limits: number[], used = browser): Promise<UnitOutcome[]> {
  const root = tempDir('izzy-ds-silent-frames-');
  const bodies: ((fixtures: { browser: Browser }, info: object) => Promise<void>)[] = [];
  const test = Object.assign((_id: string, body: (typeof bodies)[number]) => { bodies.push(body); }, { slow: () => undefined });
  writeFileSync(path.join(root, 'plan.json'), JSON.stringify({ v: 1, root, results: 'results', a11yTags: TAGS, units } satisfies RenderPlan));
  vi.stubEnv(PLAN_ENV, path.join(root, 'plan.json'));
  try {
    defineRenderedSuite({ test, expect: undefined } as never);
  } finally {
    vi.unstubAllEnvs();
  }
  return Promise.all(bodies.map(async (body, i) => {
    const info = { timeout: limits[i]!, status: 'passed', snapshotPath: () => '' };
    let over: NodeJS.Timeout | undefined;
    const late = new Promise<true>((done) => { over = setTimeout(() => { info.status = 'timedOut'; done(true); }, info.timeout); });
    const file = path.join(root, resultFile(units[i]!.id, 'results'));
    const timedOut = await Promise.race([late, body({ browser: used }, info)]);
    clearTimeout(over);
    return timedOut === true ? { id: units[i]!.id, error: 'test: the visit did not end by its limit' } : JSON.parse(readFileSync(file, 'utf8')) as UnitOutcome;
  }));
}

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
  it.each(CASES.filter(([name]) => name !== 'a page that can not be looked at'))('%s', async (name, _body, axe, left) => {
    const o = await visit(unitAt(name, ['axe']), name.includes('slow') ? 30_000 : undefined);
    expect(o.error).toBeUndefined();
    expect(o.axe?.map((a) => `${a.rule} ${a.target}`).sort()).toEqual([...axe].sort());
    expect(o.axeFramesLeft).toEqual(left);
    // each rule of axe says that it did not judge everything, and nothing else does
    const open = (o.axeUnjudged ?? []).filter((x) => x.more).map((x) => x.rule);
    expect([open.includes('web/axe/frame-title'), open.includes('web/axe/image-alt'), open.every((r) => r.startsWith('web/axe/'))]).toEqual([left !== undefined, left !== undefined, true]);
  }, limit(30_000));

  it('says which faults are in a frame, or on the element of one', async () => {
    const o = await visit(unitAt('a frame without a title', ['axe']));
    expect(o.axe!.map((a) => [a.rule, a.target, a.framed]).sort()).toEqual([['frame-title', '#good', true], ['image-alt', '#good >>> img', true], ['image-alt', 'img', undefined]]);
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
      expect((await silentFrames(opened, 5000)).left).toEqual([{ frame: 'body > main:nth-of-type(1) > form:nth-of-type(1) > iframe:nth-of-type(1)', selectors: [[expect.any(String)]] }]);
    });
  }, limit(30_000));

  const LAZY = '<div style="height:20000px"></div><iframe sandbox loading="lazy" src="/held"></iframe>';
  /** What is said of the only frame of the page `name`, or of the one that `html` adds, once `change` had its hands on it. */
  const asked = async (name: string, bound: number, change: (frame: Frame, opened: Page) => unknown, html = ''): Promise<unknown> => {
    let said: unknown;
    await on(name, async (opened) => {
      await opened.evaluate((h) => { document.querySelector('main')!.insertAdjacentHTML('beforeend', h); }, html);
      await change(opened.mainFrame().childFrames()[0]!, opened);
      said = await silentFrames(opened, bound).finally(() => vi.restoreAllMocks());
    });
    return said;
  };
  const NOTHING = { left: [], unread: 0 };
  const leftOut = (why: object) => ({ left: [{ frame: `${MAIN}(1)`, ...why, selectors: [[expect.any(String)]] }], unread: 0 });
  const gone = new Error('test input: Execution context was destroyed');
  it('a frame that goes to another page while it is asked is asked there', async () => {
    const once = (f: Frame) => vi.spyOn(f, 'evaluate').mockRejectedValueOnce(gone);
    expect(await asked('a plain frame', 5000, once)).toEqual(NOTHING);
    expect(await asked('sandbox', 5000, once)).toEqual(leftOut({}));
    expect(await asked('sandbox', 5000, (f) => vi.spyOn(f, 'frameElement').mockRejectedValueOnce(gone))).toEqual(leftOut({}));
  }, limit(30_000));
  it('a frame that fails to answer for another reason is not taken for one that answers', async () => {
    expect(await asked('a plain frame', 5000, (f) => vi.spyOn(f, 'evaluate').mockRejectedValue(gone))).toEqual(leftOut({ noAnswerWithin: 5000 }));
    expect(await asked('a plain frame', 5000, (f) => vi.spyOn(f, 'frameElement').mockRejectedValue(gone))).toEqual({ left: [], unread: 1 });
  }, limit(30_000));
  it('a frame that has gone is no loss, before its place is known or after', async () => {
    const remove = async (f: Frame, opened: Page) => {
      await opened.evaluate(() => { document.querySelector('iframe')!.remove(); });
      vi.spyOn(opened.mainFrame(), 'childFrames').mockReturnValue([f]);
    };
    expect(await asked('a plain frame', 5000, remove)).toEqual(NOTHING);
    expect(await asked('a plain frame', 5000, (f, opened) => vi.spyOn(f, 'evaluate').mockImplementation(async () => { await opened.evaluate(() => { document.querySelector('iframe')?.remove(); }); throw gone; }))).toEqual(NOTHING);
  }, limit(30_000));
  it('a path that does not lead to the frame alone is no path', async () => {
    expect(await asked('sandbox', 5000, (_f, opened) => opened.evaluate(() => { const real = Document.prototype.querySelectorAll; Document.prototype.querySelectorAll = function (this: Document) { return real.call(this, '*'); } as typeof real; }))).toEqual({ left: [], unread: 1 });
  }, limit(30_000));
  it('nothing is started once the time is over, and nothing is said of the timers of a frame that got none of it', async () => {
    let element!: MockInstance<Frame['frameElement']>;
    expect(await asked('a plain frame', 0, (f) => { element = vi.spyOn(f, 'frameElement'); })).toEqual({ left: [], unread: 1 });
    expect(element).not.toHaveBeenCalled();
    let ask!: MockInstance<Frame['evaluate']>;
    // the look at its place takes all the time but 10 ms
    expect(await asked('a plain frame', 5000, (f) => {
      const [clock, look] = [Date.now.bind(Date), f.frameElement.bind(f)];
      ask = vi.spyOn(f, 'evaluate');
      vi.spyOn(f, 'frameElement').mockImplementation(async () => { const found = await look(); vi.spyOn(Date, 'now').mockImplementation(() => clock() + 4990); return found; });
    })).toEqual(leftOut({ noAnswerWithin: 5000 }));
    expect(ask).not.toHaveBeenCalled();
    // and what comes back after the time asks nothing more: a failed question is not asked again, nor the element for its place
    const past = (f: Frame, then: () => Promise<never> | ReturnType<Frame['frameElement']>) => {
      const clock = Date.now.bind(Date);
      return vi.spyOn(f, 'frameElement').mockImplementation(async () => { vi.spyOn(Date, 'now').mockImplementation(() => clock() + 5001); return then(); });
    };
    expect(await asked('a plain frame', 5000, (f) => { element = past(f, () => Promise.reject(gone)); })).toEqual({ left: [], unread: 1 });
    expect(element).toHaveBeenCalledTimes(1);
    const place = vi.fn(() => Promise.resolve(null));
    expect(await asked('a plain frame', 5000, (f) => { past(f, () => Promise.resolve({ evaluate: place } as unknown as Awaited<ReturnType<Frame['frameElement']>>)); })).toEqual({ left: [], unread: 1 });
    expect(place).not.toHaveBeenCalled();
    // it has not loaded, and had less than the second after which axe gives up on such a frame
    expect(await asked('no frame', 500, () => undefined, LAZY)).toEqual(leftOut({ noAnswerWithin: 500 }));
  }, limit(30_000));

  it('all frames share one wait, one in a frame that answers late too', async () => {
    await on('three that hold their timers, and one in a slow frame', async (opened) => {
      const waits = (await silentFrames(opened, 4000)).left.map((f) => f.noTimerWithin!);
      expect(waits).toHaveLength(4);
      expect(waits[3]).toBeLessThanOrEqual(1500); // its outer frame took 2.5 s of the four
    });
  }, limit(30_000));

  // review 2 of #355: a wait may not end the visit
  it('several frames that hold their timers leave the visit time to write its outcome', async () => {
    const name = 'three that hold their timers, and one in a slow frame';
    const outcomes = await written([unitAt(name, ['axe', 'pseudo', 'motion']), unitAt(name, ['axe-320'], 'axe-320')], [90_000, 30_000]);
    expect(outcomes.map((o) => [o.error, o.axe?.length, o.axeFramesLeft?.length, o.motion?.length])).toEqual([[undefined, 2, 4, 1], [undefined, 2, 4, undefined]]);
    // and with the motion pass, whose hover step closes at 45 s, they are given up 30 s into the visit
    expect(Math.max(...outcomes[0]!.axeFramesLeft!.map((f) => f.noTimerWithin!))).toBeLessThanOrEqual(30_000);
  }, limit(90_000));

  // Eleven slow frames, one in the other: each has 2.5 s to itself, and 20 s into the visit the time for all of them is over
  it('a chain of frames that is longer than the time for them is judged as deep as the time went', async () => {
    const [o] = await written([{ ...unitAt('no frame', ['axe-320'], 'axe-320'), url: `${base}/chain` }], [30_000]);
    expect([o!.error, o!.axeFramesLeft?.length]).toEqual([undefined, 1]);
    const depth = o!.axeFramesLeft![0]!.frame.split(' >>> ').length;
    expect(depth).toBeGreaterThan(3);
    expect(depth).toBeLessThan(11);
    expect(o!.axe!.filter((a) => a.rule === 'image-alt')).toHaveLength(depth); // the page and each frame above the one left out
  }, limit(60_000));

  // The frame answers its timer and is then busy past the visit's end, in a process of its own: what is in it can't be asked for.
  // Without a process of its own, as in Playwright's headless shell, it keeps the page itself busy, and no check of it can run
  it('a frame that is busy once it has answered is left out by the end of the time for all', async () => {
    const isolating = await chromium.launch({ args: ['--site-per-process'] });
    const [o] = await written([{ ...unitAt('no frame', ['axe-320'], 'axe-320'), url: `${base}/around-busy` }], [30_000], isolating).finally(() => isolating.close());
    expect([o!.error, o!.axe?.map((a) => a.target), o!.axeFramesLeft]).toEqual([undefined, ['img'], [NO_ANSWER(`${MAIN}(1)`)]]);
    expect(o!.axeFramesLeft![0]!.noAnswerWithin).toBeLessThanOrEqual(20_000);
  }, limit(60_000));

  // A frame of the page itself has nothing above it that axe could be kept out of
  it('axe does not run where a frame of the page itself can not be looked at, and the rest of the visit is kept', async () => {
    const units = [unitAt('a page that can not be looked at', ['axe', 'pseudo', 'motion']), unitAt('a page that can not be looked at', ['axe-320'], 'axe-320')];
    const outcomes = await written(units, [90_000, 30_000]);
    for (const o of outcomes) expect([o.error, o.axe, o.axeFramesLeft, o.axeNotRun]).toEqual([undefined, undefined, undefined, { framesUnread: 2, within: expect.any(Number) as number }]);
    const results = plannedResults(units, new Map(outcomes.map((o) => [o.id, o])), () => 'no result', new Map(), true, 'izzy-ds');
    expect(results.map((r) => [r.unit, r.outcome, r.findings.map((f) => f.rule).sort()])).toEqual([
      [id(), 'fail', ['web/hard-coded-string', 'web/hard-coded-string', 'web/looping-animation']], [id('axe'), 'not-run', []], [id('axe-320'), 'not-run', []],
    ]);
    expect(results[1]!.detail).toContain('2 frames of the page could not be read');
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
      expect((await ask()).left.map((f) => [f.frame, f.noTimerWithin])).toEqual([[`${MAIN}(1)`, undefined]]);
      await opened.frames()[1]!.evaluate(() => { window.matchMedia = () => ({ matches: false }) as MediaQueryList; });
      expect((await ask()).left.map((f) => [f.frame, f.noTimerWithin])).toEqual([[`${MAIN}(1)`, expect.closeTo(1500, -3)]]);
    });
  }, limit(30_000));

  // a frame below the fold that loads lazily gives no answer at all, and axe gives up on it by itself
  it('a frame that has not loaded costs a second at most, and only with a sandbox, and is not named', async () => {
    await on('no frame', async (opened) => {
      await opened.evaluate(() => { document.querySelector('main')!.insertAdjacentHTML('beforeend', '<div style="height:20000px"></div><iframe sandbox loading="lazy" src="/held"></iframe><iframe loading="lazy" src="/held"></iframe>'); });
      const asked = opened.mainFrame().childFrames().map((f) => vi.spyOn(f, 'evaluate'));
      const started = Date.now();
      expect(await silentFrames(opened, 20_000)).toEqual({ left: [], unread: 0 });
      expect(Date.now() - started).toBeLessThan(10_000); // far from the frame's wait, with room for a busy machine
      expect(asked.map((f) => f.mock.calls.length > 0)).toEqual([true, false]); // without a sandbox there is nothing to ask
    });
  }, limit(30_000));
});
