// The suite's per-unit render (Plan 4 Task 12, round 2): what one Playwright test of the rendered pass records, run here
// with Playwright's Chromium and test inputs served by serveStatic from a temp folder (each page carries the FAKE DATA
// banner).
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium, type Browser } from '@playwright/test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { RenderConfig } from '../../../src/core/types.js';
import { renderedUnitId } from '../../../src/check/units.js';
import { packageRoot } from '../../../src/core/package-root.js';
import { resultFile, type RenderPlan, type RenderUnit, type UnitOutcome } from '../../../src/adapters/web/rendered/plan-file.js';
import { serveStatic } from '../../../src/adapters/web/rendered/static-server.js';
import type { Running } from '../../../src/adapters/web/rendered/server.js';
import { plannedResults } from '../../../src/adapters/web/rendered/run-rendered.js';
import { HOVER_MS } from '../../../src/adapters/web/rendered/looping-animations.js';
import { collectTexts } from '../../../src/adapters/web/rendered/collect-text.js';
import { renderUnit, storyRendered } from '../../../src/adapters/web/rendered/suite.js';
import { limit } from '../../helpers/limits.js';
import { tempDir } from '../../helpers/temp.js';

const BANNER = '<div translate="no" style="background:#b00020;color:#fff;padding:4px 8px;font:700 14px/1.4 sans-serif">FAKE DATA — test input</div>';
const config: RenderConfig = { brand: 'fx', appearance: 'dark', direction: 'ltr', textSize: 'default', locale: 'en' };
const A11Y_AA = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

let browser: Browser;
let server: Running;
let site: string;
beforeAll(async () => {
  browser = await chromium.launch();
  site = tempDir('izzy-ds-suite-site-');
  mkdirSync(path.join(site, 'links'));
  // test input: 300 links, each one an interactive element the hover step visits
  const links = Array.from({ length: 300 }, (_, i) => `<a href="#l${i}">Link ${i}</a>`).join('\n');
  writeFileSync(path.join(site, 'links/index.html'), `<!doctype html><html lang="en" data-brand="fx" data-theme="dark" dir="ltr"><head><meta charset="utf-8"><title>Links</title></head><body>${BANNER}<main>${links}</main></body></html>`);
  // test input: three links, few enough that the hover step judges every one well inside any budget
  mkdirSync(path.join(site, 'few'));
  const few = Array.from({ length: 3 }, (_, i) => `<a href="#f${i}">Link ${i}</a>`).join('\n');
  writeFileSync(path.join(site, 'few/index.html'), `<!doctype html><html lang="en" data-brand="fx" data-theme="dark" dir="ltr"><head><meta charset="utf-8"><title>Few links</title></head><body>${BANNER}<main>${few}</main></body></html>`);
  // test input (PR #29 review F06): a page that ignores ?brand=, ?theme= and ?dir=, as a Storybook preview without the
  // izzy-ds decorator ignores its globals
  mkdirSync(path.join(site, 'deaf'));
  writeFileSync(path.join(site, 'deaf/index.html'), `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Deaf</title></head><body>${BANNER}<main><p>Test input</p></main></body></html>`);
  // test input: the same page, setting <html> from its query as the states route does
  mkdirSync(path.join(site, 'hears'));
  const apply = "<script>var q=new URLSearchParams(location.search),h=document.documentElement;for(var [k,a] of [['brand','data-brand'],['theme','data-theme'],['dir','dir']])if(q.get(k))h.setAttribute(a,q.get(k));</script>";
  writeFileSync(path.join(site, 'hears/index.html'), `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Hears</title>${apply}</head><body>${BANNER}<main><p>Test input</p></main></body></html>`);
  // test input: for the forced-colours pass. `.filled` is dark text on a light fill (readable), `.faint` a real
  // low-contrast pair, `.mid` one that passes AA and fails AAA (5.7:1), the link differs from its paragraph by a faint
  // colour only, and the image has no alt, a defect no palette changes
  mkdirSync(path.join(site, 'colours'));
  const colours = '<style>body{background:#fff;color:#000;font:16px/1.5 sans-serif}button{border:0;padding:8px 12px;font:inherit}' +
    '.filled{color:#0a0b10;background:#f5c542}.faint{color:#999;background:#aaa}.mid{color:#666;background:#fff}p a{color:#222;text-decoration:none}</style>';
  writeFileSync(path.join(site, 'colours/index.html'), `<!doctype html><html lang="en" data-brand="fx" data-theme="dark" dir="ltr"><head><meta charset="utf-8"><title>Colours</title>${colours}</head><body>${BANNER}<main><button class="filled">Filled test button</button> <button class="faint">Faint test button</button> <button class="mid">Middle test button</button><p>Test input text with <a href="#t">a link in it</a> and more text after it.</p><img src="data:image/gif;base64,R0lGODlhAQABAAAAACw="></main></body></html>`);
  // test input: what the checks can't judge (issue #324). axe can't tell the contrast of text on a gradient; a clip-path
  // holds a button, an element has an open shadow root, and a frame holds what no check looks into
  mkdirSync(path.join(site, 'doubt'));
  writeFileSync(path.join(site, 'doubt/index.html'), `<!doctype html><html lang="en" data-brand="fx" data-theme="dark" dir="ltr"><head><meta charset="utf-8"><title>Doubt</title></head><body style="background:#fff;color:#000"><main><p style="background:linear-gradient(#fff,#ccc);color:#999">Test input</p><div style="clip-path:inset(0)"><button>Clipped</button></div><section><x-a></x-a></section><iframe title="Test input" srcdoc="x"></iframe></main><script>document.querySelector('x-a').attachShadow({mode:'open'}).innerHTML='<b>Test input</b>'</script></body></html>`);
  // test input: a frame whose path in the page has more than 10,000 characters, and 201 frames side by side
  const framed = (body: string) => `<!doctype html><html lang="en" data-brand="fx" data-theme="dark" dir="ltr"><head><meta charset="utf-8"><title>Frames</title></head><body><main><p>Test input</p>${body}</main></body></html>`;
  const frame = '<iframe title="Test input" style="width:20px;height:20px;border:0"></iframe>';
  for (const [name, body] of [['deep', `${'<section>'.repeat(450)}${frame}${'</section>'.repeat(450)}`], ['many', frame.repeat(201)]] as const) {
    mkdirSync(path.join(site, name));
    writeFileSync(path.join(site, name, 'index.html'), framed(body));
  }
  // test input (issue #318): a page whose clock its story holds, wholly or in part. Every check of a visit has something to
  // find on it: an image without alt (axe), a text outside the pseudo brackets, a loop, a transition of all, a button that grows
  const clocks = { 'frames': 'window.requestAnimationFrame = () => 0;', 'timers': 'window.setTimeout = () => 0;', 'frames-timers': 'window.requestAnimationFrame = () => 0; window.setTimeout = () => 0;', 'none': '',
    // slow, not held (review 1 of #355): what is asked for in the first 3.5 s after the first call comes when they are over
    'timers-late': '{ const real = window.setTimeout.bind(window); let open; window.setTimeout = (f, ms = 0, ...a) => { open ??= performance.now() + 3500; return real(f, Math.max(ms, open - performance.now()), ...a); }; }',
    'frames-late': '{ const real = window.requestAnimationFrame.bind(window), wait = window.setTimeout.bind(window); let open; window.requestAnimationFrame = (f) => { open ??= performance.now() + 3500; return wait(() => real(f), Math.max(0, open - performance.now())); }; }' };
  for (const [name, script] of Object.entries(clocks)) {
    mkdirSync(path.join(site, `held-${name}`));
    writeFileSync(path.join(site, `held-${name}`, 'index.html'), `<!doctype html><html lang="en" data-brand="fx" data-theme="dark" dir="ltr"><head><meta charset="utf-8"><title>⟦Held⟧</title><script>${script}</script>
<style>@keyframes spin{to{rotate:1turn}}.spin{animation:spin 1s linear infinite}.all{transition:all 200ms}button{padding:16px}button:hover{scale:1.05}</style></head><body>${BANNER}<main><p class="spin">⟦Test input⟧</p><p class="all">Plain</p><img src="data:image/gif;base64,R0lGODlhAQABAAAAACw="><button type="button">⟦Grow⟧</button></main></body></html>`);
  }
  // test input: a page that gives its timers back when its entrance animation has ended, a minute long unless it is brought there
  mkdirSync(path.join(site, 'held-entrance'));
  writeFileSync(path.join(site, 'held-entrance/index.html'), `<!doctype html><html lang="en" data-brand="fx" data-theme="dark" dir="ltr"><head><meta charset="utf-8"><title>Entrance</title>
<style>@keyframes rise{from{translate:0 8px}}main{animation:rise 60s}</style></head><body>${BANNER}<main><img src="data:image/gif;base64,R0lGODlhAQABAAAAACw="></main>
<script>{const real=window.setTimeout;window.setTimeout=()=>0;document.querySelector('main').addEventListener('animationend',()=>{window.setTimeout=real;});}</script></body></html>`);
  server = await serveStatic(site);
}, 60_000);
afterAll(async () => {
  await server?.stop();
  await browser?.close();
});

// test input: a unit of the rendered plan, at the given URL
const unitAt = (url: string, checks: RenderUnit['checks']): RenderUnit => ({
  id: renderedUnitId('web', 'Links', 'default', config), component: 'Links', state: 'default', config, url, checks, screenshot: '',
});
const planOf = (u: RenderUnit): RenderPlan => ({ v: 1, root: site, results: 'results', a11yTags: A11Y_AA, units: [u] });
// what the suite reads of Playwright's TestInfo: the test's timeout (and the screenshot path, unused without 'visual')
const infoWith = (timeout: number) => ({ timeout, snapshotPath: () => path.join(site, 'unused.png') });

describe('renderUnit', () => {
  it("stops the hover step at half the test's timeout, says how many elements it judged, and keeps axe", async () => {
    const u = unitAt(`${server.url}/links/`, ['axe', 'motion']);
    const timeout = 20_000; // the deadline is 10 s in: room for the navigation and axe on a loaded machine
    const started = Date.now();
    const outcome = await renderUnit(browser, u, planOf(u), infoWith(timeout), false, started);
    const took = Date.now() - started;
    expect(outcome.error).toBeUndefined();
    expect(Array.isArray(outcome.axe)).toBe(true); // the unit's other result is kept
    expect(outcome.motion).toEqual([]);
    const note = (outcome.motionNotes ?? []).find((n) => n.includes('time budget'));
    expect(note, JSON.stringify(outcome.motionNotes)).toMatch(/^hover scale: stopped at its time budget after judging \d+ of 300 elements$/);
    const judged = Number(/judging (\d+) of/.exec(note!)![1]);
    expect(judged).toBeGreaterThan(0); // the step ran and stopped partway, not before it began
    expect(judged).toBeLessThan(300);
    // past the deadline: at most the element in hand (its scroll, hover and park, HOVER_MS each), then the context's
    // close; the slack covers the readings and a loaded machine
    expect(took).toBeLessThan(timeout / 2 + 3 * HOVER_MS + 4000);
  }, 60_000);

  // issue #324: what a check can't tell comes back as data, by the name a finding would have
  it("gives what axe can't tell by rule and element, at either width, and no finding of it", async () => {
    for (const check of ['axe', 'axe-320'] as const) {
      const u = unitAt(`${server.url}/doubt/`, [check]);
      const outcome = await renderUnit(browser, u, planOf(u), infoWith(30_000), false, Date.now());
      expect(outcome.error).toBeUndefined();
      expect(outcome.axeUnjudged?.filter((l) => l.rule.endsWith('/color-contrast'))).toEqual([
        { rule: `web/${check}/color-contrast`, why: "axe can't tell whether it passes, and asks for a person's review", elements: ['p'] },
      ]);
      expect(outcome.axe!.filter((a) => a.rule === 'color-contrast')).toEqual([]);
    }
  }, 60_000);

  it("gives what reflow and text spacing can't tell by the path of its element, a shadow root's and a frame's by its host", async () => {
    const at = (what: string) => `body > main:nth-of-type(1) > ${what}`;
    for (const [check, rule] of [['reflow', 'web/reflow'], ['text-spacing', 'web/text-spacing']] as const) {
      const u = unitAt(`${server.url}/doubt/`, [check]);
      const outcome = await renderUnit(browser, u, planOf(u), infoWith(30_000), false, Date.now());
      expect(outcome.error).toBeUndefined();
      expect(check === 'reflow' ? outcome.reflowUnjudged : outcome.textSpacingUnjudged).toEqual([
        { rule, why: 'content under a clip-path or a mask', elements: [at('div:nth-of-type(1) > button:nth-of-type(1)')], inside: true },
        { rule, why: 'content in a shadow root', elements: [at('section:nth-of-type(1) > x-a:nth-of-type(1)')], inside: true },
        { rule, why: 'content in a frame', elements: [at('iframe:nth-of-type(1)')], inside: true },
      ]);
    }
  }, 60_000);

  // review 1 of #345, finding 3: what the page can't name in full it counts, and the unit's outcome and words stay
  it('a frame deeper than a name may be, and more of them than are listed, fail nothing and leave the count', async () => {
    for (const [page, count] of [['deep', 1], ['many', 201]] as const) {
      for (const [check, words] of [['reflow', 'at 320 px'], ['text-spacing', 'by text spacing']] as const) {
        const u = unitAt(`${server.url}/${page}/`, [check]);
        const outcome = await renderUnit(browser, u, planOf(u), infoWith(30_000), false, Date.now());
        expect([page, outcome.error]).toEqual([page, undefined]);
        expect(outcome.reflow ?? outcome.textSpacing).toEqual([]);
        expect(outcome.reflowNotes ?? outcome.textSpacingNotes).toEqual([`not judged for being cut off ${words}: content in a frame (${count} on this page)`]);
        const left = outcome.reflowUnjudged ?? outcome.textSpacingUnjudged;
        expect(left).toEqual([expect.objectContaining({ why: 'content in a frame', more: true })]);
        expect(left![0]!.elements).toHaveLength(page === 'deep' ? 0 : 199);
      }
    }
  }, 120_000);

  it('gives nothing of the kind for a page that was judged whole', async () => {
    const u = unitAt(`${server.url}/few/`, ['reflow']);
    expect(await renderUnit(browser, u, planOf(u), infoWith(30_000), false, Date.now())).toEqual({ id: u.id, reflow: [] });
  }, 60_000);

  // issue #318: each of these visits was an error with nothing kept; axe waits for a timer of 0 ms after each rule
  const heldUnits = (page: string) => {
    const wide = unitAt(`${server.url}/held-${page}/`, ['axe', 'pseudo', 'motion']);
    return [wide, { ...wide, id: renderedUnitId('web', 'Links', 'default', config, 'axe-320'), checks: ['axe-320'] as RenderUnit['checks'] }];
  };
  const IMAGE = 'image-alt img';
  // The waits come from the visit's limit, so a held page is judged here at a limit of 18 s (a wide visit asks for a timer until
  // 6 s and for frames until 9 s, a narrow one until 12 s), and a slow one at the limits of a run
  const HELD = 18_000;
  it.each([
    ['none', { axe: [IMAGE], late: false, hover: true, limits: [90_000, 30_000] }],
    ['timers-late', { axe: [IMAGE], late: false, hover: true, limits: [90_000, 30_000] }],
    ['frames-late', { axe: [IMAGE], late: false, hover: true, limits: [90_000, 30_000] }],
    ['frames', { axe: [IMAGE], late: false, hover: false, limits: [HELD, HELD] }],
    ['timers', { axe: undefined, late: true, hover: true, limits: [HELD, HELD] }],
    ['frames-timers', { axe: undefined, late: true, hover: false, limits: [HELD, HELD] }],
  ])('a page that holds back its %s keeps every result that does not need them, and a slow one all', async (page, want) => {
    const units = heldUnits(page);
    const [o, narrow] = (await Promise.all(units.map((u, i) => renderUnit(browser, u, planOf(u), infoWith(want.limits[i]!), false, Date.now())))) as [UnitOutcome, UnitOutcome];
    expect(o.error).toBeUndefined();
    expect(o.axe?.map((a) => `${a.rule} ${a.target}`)).toEqual(want.axe);
    const waited = (n: UnitOutcome) => (n.axeNotRun as { noTimerWithin: number } | undefined)?.noTimerWithin;
    // what is left of 6 s and of 12 s once the page is there
    expect([waited(o), waited(narrow)].map((ms) => ms !== undefined && ms >= 3000)).toEqual([want.late, want.late]);
    if (want.late) expect([waited(o)! <= 6000, waited(narrow)! <= 12_000]).toEqual([true, true]);
    expect(o.pseudo!.wired).toBe(true);
    expect(o.pseudo!.hardCoded.map((t) => t.text)).toEqual(['Plain']);
    expect(o.motion!.map((f) => f.rule)).toEqual(['web/looping-animation', 'web/transition-all', ...(want.hover ? ['web/hover-scale'] : [])]);
    expect((o.motionNotes ?? []).map((n) => /^hover scale: not checked: no animation frame came within [\d.]+ s \(/.test(n))).toEqual(want.hover ? [] : [true]);
    expect(o.motionUnjudged).toEqual(want.hover ? undefined : [{ rule: 'web/hover-scale', why: 'no animation frame came in time', elements: [], more: true }]);
    expect([narrow.error, narrow.axe?.map((a) => `${a.rule} ${a.target}`)]).toEqual([undefined, want.axe]);

    // as a run judges them: the state's unit fails for what was found, and an axe that did not run is a unit of its own
    const results = plannedResults(units, new Map([[units[0]!.id, o], [units[1]!.id, narrow]]), () => 'no result', new Map(), true, 'izzy-ds');
    const at = (check?: string) => renderedUnitId('web', 'Links', 'default', config, check);
    expect(results.map((r) => [r.unit, r.outcome])).toEqual([[at(), 'fail'], ...(!want.late ? [[at('axe-320'), 'pass']] : [[at('axe'), 'not-run'], [at('axe-320'), 'not-run']])]);
  }, limit(30_000));

  // review 1 of #355: main started axe with the entrances over, so the page is asked for a timer only then
  it('a page whose timers work once its entrance is over is judged by axe', async () => {
    const u = unitAt(`${server.url}/held-entrance/`, ['axe']);
    const outcome = await renderUnit(browser, u, planOf(u), infoWith(30_000), false, Date.now());
    expect([outcome.error, outcome.axeNotRun, outcome.axe?.map((x) => `${x.rule} ${x.target}`)]).toEqual([undefined, undefined, [IMAGE]]);
  }, limit(30_000));

  // review 2 of #355, finding 1: renderUnit alone never meets the limit Playwright gives a test, so these run in Playwright, each
  // test at the limit of a run, and what is read is the outcome the suite wrote. A page answers after the seconds in its address.
  it('a page that is ready late is judged, or left out, within its limit', async () => {
    const pages: Record<string, string> = {
      held: '<script>window.setTimeout = () => 0</script>', plain: '',
      entrance: '<script>window.setTimeout = window.requestAnimationFrame = () => 0</script><style>@keyframes rise{from{translate:0 8px}}main{animation:rise 60s}</style>',
      frames: '<script>window.requestAnimationFrame = () => 0</script><style>@keyframes spin{to{rotate:1turn}}p{animation:spin 1s linear infinite}</style>',
    };
    const late = http.createServer((q, r) => {
      const [, name, seconds] = q.url!.split('/');
      setTimeout(() => r.setHeader('content-type', 'text/html').end(`<!doctype html><html lang="en" data-brand="fx" data-theme="dark" dir="ltr"><head><meta charset="utf-8"><title>Late</title>${pages[name!]}</head><body>${BANNER}<main><p>Test input</p><img src="data:image/gif;base64,R0lGODlhAQABAAAAACw="><button type="button">Test input</button></main></body></html>`), Number(seconds) * 1000);
    });
    await new Promise<void>((done) => late.listen(0, '127.0.0.1', done));
    const dir = tempDir('izzy-ds-suite-limit-');
    const at = (name: string, seconds: number, checks: RenderUnit['checks']) => ({ ...unitAt(`http://127.0.0.1:${(late.address() as AddressInfo).port}/${name}/${seconds}/`, checks), id: `${name} ${checks.join()}` });
    const units = [at('held', 26, ['axe-320']), at('plain', 26, ['axe-320']), at('frames', 43, ['axe', 'motion']), at('entrance', 27, ['axe-320'])];
    writeFileSync(path.join(dir, 'plan.json'), JSON.stringify({ v: 1, root: dir, results: 'results', a11yTags: A11Y_AA, units }));
    const suite = pathToFileURL(path.join(packageRoot(), 'src/adapters/web/rendered/suite.ts')).href;
    writeFileSync(path.join(dir, 'rendered.spec.mjs'), `import { test, expect } from ${JSON.stringify(import.meta.resolve('@playwright/test'))};\nimport { defineRenderedSuite } from ${JSON.stringify(suite)};\ndefineRenderedSuite({ test, expect });\n`);
    writeFileSync(path.join(dir, 'playwright.config.mjs'), `import kit from ${JSON.stringify(pathToFileURL(path.join(packageRoot(), 'templates/web/playwright.config.mjs')).href)};\nexport default { ...kit, testDir: ${JSON.stringify(dir)}, outputDir: ${JSON.stringify(path.join(dir, 'out'))}, workers: 4, reporter: 'line' };\n`);
    try {
      const cli = path.join(path.dirname(fileURLToPath(import.meta.resolve('@playwright/test'))), 'cli.js');
      const said = await new Promise<string>((done) => {
        execFile(process.execPath, [cli, 'test', '-c', path.join(dir, 'playwright.config.mjs')], { cwd: dir, env: { ...process.env, IZZY_DS_WEB_PLAN: path.join(dir, 'plan.json') } }, (_, out, err) => done(out + err));
      });
      const [held, plain, frames, entrance] = units.map((u) => {
        const file = path.join(dir, resultFile(u.id, 'results'));
        return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as UnitOutcome) : said;
      }) as [UnitOutcome, UnitOutcome, UnitOutcome, UnitOutcome];
      expect(held).toEqual({ id: units[0]!.id, axeNotRun: { noTimerWithin: expect.any(Number) } });
      // its entrance waits for frames that never come, and leaves the timer its time
      expect(entrance).toEqual({ id: units[3]!.id, axeNotRun: { noTimerWithin: expect.any(Number) } });
      expect(plain.axe?.map((a) => a.rule)).toEqual(['image-alt']);
      expect([frames.axe?.map((a) => a.rule), frames.motion?.map((f) => f.rule)]).toEqual([['image-alt'], ['web/looping-animation']]);
      expect(frames.motionUnjudged).toEqual([expect.objectContaining({ rule: 'web/hover-scale', more: true })]);
    } finally {
      late.closeAllConnections();
      await new Promise((done) => late.close(done));
    }
  }, limit(120_000));

  it('a test with no timeout (0, as `--timeout 0` or `--debug` gives) gives the hover step no deadline (round 3, finding 4)', async () => {
    const u = unitAt(`${server.url}/few/`, ['motion']);
    const outcome = await renderUnit(browser, u, planOf(u), infoWith(0), false, Date.now());
    expect(outcome.error).toBeUndefined();
    expect(outcome.motion).toEqual([]);
    expect((outcome.motionNotes ?? []).filter((n) => n.includes('time budget')), JSON.stringify(outcome.motionNotes)).toEqual([]);
  }, 60_000);

  it("a page that isn't in the unit's configuration is the unit's error, naming what it asked and what the page had (F06)", async () => {
    const rtl: RenderConfig = { ...config, direction: 'rtl' };
    const u = { ...unitAt(`${server.url}/deaf/?brand=fx&theme=dark&dir=rtl`, ['axe']), config: rtl };
    const outcome = await renderUnit(browser, u, planOf(u), infoWith(30_000), false, Date.now());
    expect(outcome.axe).toBeUndefined();
    expect(outcome.error).toBe(
      'the page isn\'t in the configuration this unit names, so nothing was checked under its name: <html> has data-brand (absent), not "fx"; ' +
        'data-theme (absent), not "dark"; dir (absent), not "rtl". The page must set these from its URL (?brand=, ?theme=, ?dir=) and its locale',
    );
  }, 60_000);

  it("a page that sets the unit's configuration from its URL is checked", async () => {
    const rtl: RenderConfig = { ...config, direction: 'rtl' };
    const u = { ...unitAt(`${server.url}/hears/?brand=fx&theme=dark&dir=rtl`, ['axe']), config: rtl };
    const outcome = await renderUnit(browser, u, planOf(u), infoWith(30_000), false, Date.now());
    expect(outcome.error).toBeUndefined();
    expect(Array.isArray(outcome.axe)).toBe(true);
  }, 60_000);

  // issue #321: what the page names stands in for a property of the document. Test inputs: a page whose text runs past a box
  // that hides it, and one element with such a name
  const named = (name: string) => {
    mkdirSync(path.join(site, `named-${name}`), { recursive: true });
    const element = name === 'fonts' ? '<form name="fonts"></form>' : `<img name="${name}" alt="">`;
    const cut = '<div style="width:50px;overflow:hidden"><button type="button" aria-label="Test input" style="display:block;border:0;padding:0;width:90px;height:9px"></button></div>';
    const css = '<style>@media (min-width:640px){div{width:auto!important}}</style>';
    writeFileSync(path.join(site, `named-${name}/index.html`), `<!doctype html><html lang="en" data-brand="fx" data-theme="dark" dir="ltr"><head><meta charset="utf-8"><title>Named</title>${css}</head><body>${element}${cut}${BANNER}</body></html>`);
    return `${server.url}/named-${name}/`;
  };
  it.each(['documentElement', 'fonts', 'body'])('an element named %s stands in for nothing the suite reads: the page is checked, and what is cut there fails', async (name) => {
    const u = unitAt(named(name), ['reflow']);
    const outcome = await renderUnit(browser, u, planOf(u), infoWith(30_000), false, Date.now());
    expect(outcome).toEqual({ id: u.id, reflow: [{ element: 'body > div:nth-of-type(1) > button:nth-of-type(1)', by: 40, why: 'cut', text: 'Test input' }] });
  }, 60_000);

  it.each(['body', 'getElementById'])('an element named %s: a story that failed says so, with its own message', async (name) => {
    const page = await browser.newPage();
    try {
      // test input: what Storybook's preview leaves of a story that threw, with its render phase at its end
      await page.setContent(`<!doctype html><title>Test input</title><body class="sb-show-errordisplay"><img name="${name}" alt=""><pre id="error-message">Test input: the story threw</pre><script>window.__STORYBOOK_PREVIEW__ = { currentRender: { phase: 'finished' } }</script>`);
      await expect(storyRendered(page)).rejects.toThrow("Storybook didn't render the story (errored): Test input: the story threw");
    } finally {
      await page.close();
    }
  }, 60_000);

  it.each(['body', 'title', 'querySelector'])('an element named %s stands in for nothing the texts are read by: all of them are collected', async (name) => {
    const page = await browser.newPage();
    try {
      await page.setContent(`<!doctype html><title>Test title</title><meta name="description" content="Test description"><form name="${name}"></form><p>Test text</p>`);
      expect((await page.evaluate(collectTexts, null)).map((t) => t.text)).toEqual(['Test text', 'Test title', 'Test description']);
    } finally {
      await page.close();
    }
  }, 60_000);

  it('a page answering HTTP 404 is the unit\'s error, never a pass', async () => {
    const u = unitAt(`${server.url}/missing/`, ['axe']);
    const outcome = await renderUnit(browser, u, planOf(u), infoWith(30_000), false, Date.now());
    expect(outcome).toEqual({ id: u.id, error: `${server.url}/missing/ answered HTTP 404` });
  }, 60_000);
});

// The kit's axe pass judges the author's colours with every rule its tags select (PR #60: there is no pass under forced
// colours, where axe would read those colours and not what is painted).
describe('renderUnit and colour rules', () => {
  const AAA = [...A11Y_AA, 'wcag2aaa', 'wcag21aaa'];
  const found = async (a11yTags: string[]) => {
    const u = unitAt(`${server.url}/colours/`, ['axe']);
    const outcome = await renderUnit(browser, u, { ...planOf(u), a11yTags }, infoWith(30_000), false, Date.now());
    expect(outcome.error).toBeUndefined();
    return (outcome.axe ?? []).map((a) => `${a.rule} ${a.target}`).sort();
  };

  it('judges colours at the tags the plan gives', async () => {
    expect(await found(A11Y_AA)).toEqual(['color-contrast .faint', 'image-alt img', 'link-in-text-block a']);
    expect(await found(AAA)).toEqual(['color-contrast .faint', 'color-contrast-enhanced .mid', 'image-alt img', 'link-in-text-block a']);
  }, 60_000);
});
