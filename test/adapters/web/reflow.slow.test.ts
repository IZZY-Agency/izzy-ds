// The reflow check (WCAG 1.4.10, issue #125) on the IZZY example's real components, in Playwright's Chromium. The passing
// side is the example as it is. Each failing or control page is one of its pages with one CSS change, a test input from
// test/fixtures/web-reflow/<Component>.<name>.css.
// Slow-tier file: it needs the example installed (`npm ci --prefix examples/izzy/web`) and Chromium.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { chromium, type Browser, type Page } from '@playwright/test';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { RenderConfig } from '../../../src/core/types.js';
import { renderedUnitId } from '../../../src/check/units.js';
import type { RenderPlan, RenderUnit, UnitOutcome } from '../../../src/adapters/web/rendered/plan-file.js';
import type { Running } from '../../../src/adapters/web/rendered/server.js';
import { contentAt, readPageContent } from '../../../src/adapters/web/rendered/cut-content.js';
import { serveStatic } from '../../../src/adapters/web/rendered/static-server.js';
import { renderUnit } from '../../../src/adapters/web/rendered/suite.js';
import { EXAMPLE_STATES as STATES, buildExample, exampleFolder, statePage } from '../../support/example-site.js';
import { past, type Side } from '../../support/past-edge.js';
import { limit } from '../../helpers/limits.js';

vi.setConfig({ testTimeout: limit(30_000), hookTimeout: 180_000 });

const FIXTURES = path.join(import.meta.dirname, '../../fixtures/web-reflow');
const config: RenderConfig = { brand: 'izzy', appearance: 'dark', direction: 'ltr', textSize: 'default', locale: 'en' };

let browser: Browser;
let server: Running;
let site: string;
let states: { component: string; state: string }[];
beforeAll(async () => {
  site = exampleFolder('izzy-ds-reflow-site-');
  await buildExample(site);
  states = readdirSync(path.join(site, STATES)).flatMap((component) => readdirSync(path.join(site, STATES, component)).map((state) => ({ component, state })));
  for (const file of readdirSync(FIXTURES)) {
    const [component, name] = file.split('.') as [string, string];
    const css = readFileSync(path.join(FIXTURES, file), 'utf8');
    statePage(site, component, 'default', name, '</head>', `<style>${css}</style></head>`);
  }
  // test inputs: one of the pages above with one change of its HTML
  const variant = (component: string, from: string, name: string, find: string, put: string) => statePage(site, component, from, name, find, put);
  // the Navigation that is cut off, its links marked as no part of the page
  variant('Navigation', 'no-wrap-wrapper-hidden', 'inert', '<nav ', '<nav inert ');
  variant('Navigation', 'no-wrap-wrapper-hidden', 'aria-hidden', '<nav ', '<nav aria-hidden="true" ');
  // the logo that is cut off, with a label that isn't drawn: a visually hidden text, the title of its picture, and a glyph
  // that assistive technology skips
  const label = { hidden: '<span style="position:absolute;inline-size:1px;block-size:1px;overflow:hidden">Test input</span>', title: '<svg style="position:absolute" width="9" height="9"><title>Test input</title></svg>', glyph: '<span aria-hidden="true" style="position:absolute">+</span>' };
  for (const [kind, markup] of Object.entries(label)) variant('Navigation', 'logo-cut', `logo-cut-${kind}`, '<img ', `${markup}<img `);
  // a renderer that throws and leaves an empty page: at every width, and only at the wide one
  const broken = "document.body.replaceChildren(); throw new Error('test input: the renderer failed');";
  variant('Card', 'default', 'broken', '</body>', `<script>${broken}</script></body>`);
  variant('Card', 'ellipsis', 'broken-wide', '</body>', `<script>if (innerWidth > 640) { ${broken} }</script></body>`);
  // markup that differs by width: a list with one item more at a narrow width, a title in another element there
  const narrowOnly = (js: string) => `<script>if (innerWidth < 640) { ${js} }</script></body>`;
  variant('Navigation', 'no-wrap-links', 'extra-item', '</body>', narrowOnly("const ul = document.querySelector('.links'); ul.prepend(ul.firstElementChild.cloneNode(true));"));
  variant('Card', 'ellipsis', 'other-title', '</body>', narrowOnly("const h = document.querySelector('.title'); const p = document.createElement('h4'); for (const a of h.attributes) p.setAttribute(a.name, a.value); p.append(...h.childNodes); h.replaceWith(p);"));
  // the last link has an id and another text at a narrow width, which at the wide one is that of a link off the page's edge
  variant('Navigation', 'no-wrap-links', 'renamed-link', '</body>', "<script>const a = document.querySelector('.links li:last-child a'); a.id = 'test-input'; if (innerWidth < 640) a.textContent = 'MENU'; else document.body.insertAdjacentHTML('beforeend', '<a href=\"#\" style=\"position:absolute;left:-999px\">MENU</a>');</script></body>");
  // a script that moves the Card: for a moment after the page has loaded, and without end
  const moving = (step: string) => `<script>let n = 0; const card = document.querySelector('.card'); document.body.style.overflowX = 'hidden'; const go = () => { ${step} n += 1; }; go(); const timer = setInterval(go, 40);</script></body>`;
  variant('Card', 'default', 'script-slides-in', '</body>', moving("card.style.translate = `${Math.max(0, 400 - n * 40)}px`; if (n === 10) clearInterval(timer);"));
  variant('Card', 'default', 'script-moves-on', '</body>', moving("card.style.translate = `${200 + (n * 7) % 300}px`;"));
  // a value that changes on a timer: in the Card whose title is cut off at 320 px, at both widths
  variant('Card', 'ellipsis', 'clock', '</body>', "<script>let n = 100; setInterval(() => { document.querySelector('.num').textContent = String(n = n === 999 ? 100 : n + 1); }, 20);</script></body>");
  // the Card whose title gets another place without end, whole all the time, at the wide width alone
  variant('Card', 'ellipsis', 'script-moves-on-wide', '</body>', "<script>if (innerWidth > 640) setInterval(() => document.querySelector('.card').prepend(document.createElement('h2')), 40);</script></body>");
  // the Card's title with letter spacing, in a box of its own size but for the blank after the last letter, and one pixel
  // smaller still: at 320 px alone
  const fitted = (less: number) => `<script>document.fonts.ready.then(() => { if (innerWidth > 640) return; const t = document.querySelector('.title'); t.style.cssText = 'font-size: 8px; letter-spacing: 4px; white-space: nowrap; overflow: hidden; inline-size: max-content'; t.style.inlineSize = t.getBoundingClientRect().width - ${less} + 'px'; });</script></body>`;
  variant('Card', 'default', 'last-letter', '</body>', fitted(4));
  variant('Card', 'default', 'last-letter-cut', '</body>', fitted(5));
  // the same title mirrored, or with its lines running down: too small by the blank alone or by more, at 320 px; and by more
  // at 320 px, by the blank at 1280 px
  const turned = (css: string, size: 'width' | 'height', less: string) => `<script>document.fonts.ready.then(() => { const less = ${less}; if (less === null) return; const t = document.querySelector('.title'); t.style.cssText = 'font-size: 8px; letter-spacing: 4px; white-space: nowrap; overflow: hidden; inline-size: max-content; ${css}'; t.style.inlineSize = t.getBoundingClientRect().${size} - less + 'px'; });</script></body>`;
  for (const [name, css, size] of [['mirrored', 'transform: scaleX(-1)', 'width'], ['vertical', 'writing-mode: vertical-rl', 'height']] as const) {
    variant('Card', 'default', `${name}-last-letter`, '</body>', turned(css, size, 'innerWidth > 640 ? null : 4'));
    variant('Card', 'default', `${name}-cut`, '</body>', turned(css, size, 'innerWidth > 640 ? null : 6'));
    variant('Card', 'default', `${name}-doubtful`, '</body>', turned(css, size, 'innerWidth > 640 ? 4 : 6'));
  }
  // a title of 40 px whose lines run down, in a line box lower than its letters: 5 px too short, less than a quarter of a
  // letter, or long enough
  const down = 'writing-mode: vertical-rl; font-size: 40px; letter-spacing: 0; line-height: 1';
  variant('Card', 'default', 'vertical-end', '</body>', turned(down, 'height', 'innerWidth > 640 ? null : 5'));
  variant('Card', 'default', 'vertical-tight', '</body>', turned(down, 'height', 'innerWidth > 640 ? null : 0'));
  // more words than the check measures lines, on far fewer lines: one text that keeps its line breaks and not its spaces
  variant('Card', 'default', 'many-words', '</body>', "<script>const p = document.querySelector('.subtitle'); p.style.whiteSpace = 'pre-line'; p.textContent = 'x '.repeat(50001);</script></body>");
  // the same title with a letter spacing that is a length and a share of the font size, 4 px too wide at 320 px
  variant('Card', 'default', 'mixed-spacing', '</body>', turned('letter-spacing: calc(3px + 10%)', 'width', 'innerWidth > 640 ? null : 4'));
  // the same title, 20 px too wide for a box that shows 30 px more than it holds, at 320 px
  variant('Card', 'default', 'clip-margin', '</body>', turned('letter-spacing: 0; overflow: clip; overflow-clip-margin: 30px', 'width', 'innerWidth > 640 ? null : 20'));
  // the title 9 px too wide for its box at 320 px, and under a clip-path at 1280 px alone
  variant('Card', 'default', 'title-cut', '</body>', turned('letter-spacing: 0', 'width', 'innerWidth > 640 ? null : 9'));
  variant('Card', 'title-cut', 'title-cut-shaped', '</head>', '<style>@media (width > 640px) { .title { clip-path: inset(0); } }</style></head>');
  // a page that embeds another one
  variant('Card', 'default', 'framed', '</article>', '</article><iframe src="../default/" title="Test input" style="inline-size:100%"></iframe>');
  // a page that changes what the measurement uses, and one too large to measure
  variant('Card', 'ellipsis', 'odd-numbers', '</body>', '<script>Math.round = () => NaN;</script></body>');
  variant('Card', 'default', 'huge', '</body>', "<script>for (let i = 0; i < 20001; i += 1) document.body.append(document.createElement('i'));</script></body>");
  variant('Card', 'default', 'huge-text', '</body>', "<script>const p = document.querySelector('.subtitle'); p.style.cssText = 'inline-size: 1px; word-break: break-all'; p.textContent = 'x'.repeat(501); for (let i = 0; i < 99; i += 1) p.after(p.cloneNode(true));</script></body>");
  server = await serveStatic(site);
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser?.close();
  await server?.stop();
});

async function reflowAt(component: string, state: string): Promise<UnitOutcome> {
  const unit: RenderUnit = {
    id: renderedUnitId('web', component, state, config, 'reflow'), component, state, config,
    url: `${server.url}/${STATES}/${component}/${state}/?brand=izzy&theme=dark&dir=ltr`, checks: ['reflow'], screenshot: '',
  };
  const plan: RenderPlan = { v: 1, root: site, results: 'results', a11yTags: [], units: [unit] };
  return renderUnit(browser, unit, plan, { timeout: 0, snapshotPath: () => path.join(site, 'unused.png') }, false, Date.now());
}
/** `past` in a state's page, at the width where the check judges it. */
async function pastIn(component: string, state: string, ...measured: [what: string, side: Side, edge?: string | null, text?: boolean]): Promise<number> {
  const page = await browser.newPage({ viewport: { width: 320, height: 256 }, colorScheme: 'dark', reducedMotion: 'reduce' });
  try {
    await page.goto(`${server.url}/${STATES}/${component}/${state}/?brand=izzy&theme=dark&dir=ltr`);
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    return await past(page, ...measured);
  } finally {
    await page.close();
  }
}
const NONE = { shadow: 0, shape: 0, frame: 0, blank: 0, bound: 0, margin: 0, spacing: 0, end: 0, edge: 0 };
const HEADER = 'body > div:nth-of-type(1) > header:nth-of-type(1)';
const CARD = 'body > div:nth-of-type(1) > article:nth-of-type(1)';

describe.concurrent('the reflow check on the example', () => {
  it('passes every state of every component as it is', async () => {
    expect(states.length).toBe(15);
    const faults = await Promise.all(states.map(async (s) => [s, (await reflowAt(s.component, s.state))] as const));
    for (const [s, o] of faults) expect([s, o.error, o.reflow]).toEqual([s, undefined, []]);
  });

  it('fails a page that scrolls sideways, naming the outermost element past the edge', async () => {
    expect((await reflowAt('Navigation', 'no-wrap')).reflow).toEqual([{ element: `${HEADER} > nav:nth-of-type(1)`, by: await pastIn('Navigation', 'no-wrap', 'nav', 'right', null, false), why: 'scrolls' }]);
    expect((await reflowAt('Card', 'fixed-width')).reflow).toEqual([{ element: CARD, by: 184, why: 'scrolls' }]);
  });

  it.each([
    ['no-wrap-body-hidden'], ['no-wrap-page-clip'], ['no-wrap-wrapper-hidden', '.frame'], ['contain-paint', '.frame'], ['contain-paint-body'], ['contain-paint-html'], ['fixed-bar'], ['contain-layout'], ['contain-layout-region', '.frame'],
  ])('fails links that nothing brings into view: %s', async (state, edge?: string) => {
    expect((await reflowAt('Navigation', state)).reflow).toEqual([{ element: `${HEADER} > nav:nth-of-type(1)`, by: await pastIn('Navigation', state, '.contact', 'right', edge), why: 'cut', text: 'CONTACT US' }]);
  });

  it('takes a link that layout containment keeps past the edge at both widths as meant', async () => {
    await pastIn('Navigation', 'contain-layout-parked', '.contact', 'right'); // throws where it isn't past it
    const o = await reflowAt('Navigation', 'contain-layout-parked');
    expect([o.error, o.reflow, o.reflowNotes]).toEqual([undefined, [], undefined]);
  });

  it('fails content that runs off the start edge, where no scrolling goes', async () => {
    expect((await reflowAt('Navigation', 'end-aligned')).reflow).toEqual([
      { element: `${HEADER} > a:nth-of-type(1)`, by: await pastIn('Navigation', 'end-aligned', '.logo', 'left', null, false), why: 'cut', text: 'izzy.agency home' },
      { element: `${HEADER} > nav:nth-of-type(1)`, by: await pastIn('Navigation', 'end-aligned', '.links li:first-child a', 'left'), why: 'cut', text: 'CAPABILITIES' },
    ]);
  });

  it.each<[string, string, string, Side, string]>([
    ['fixed-height', 'p', '.subtitle', 'bottom', 'Everyone has a license. Nobody works differently.'], ['ellipsis', 'h2', '.title', 'right', 'Corporate AI Training'],
  ])('fails text of the Card that is whole at 1280 px and cut at 320 px: %s', async (state, tag, own, side, text) => {
    expect((await reflowAt('Card', state)).reflow).toEqual([{ element: `${CARD} > ${tag}:nth-of-type(1)`, by: await pastIn('Card', state, own, side, own), why: 'cut', text }]);
  });

  it('fails a text by what is cut of its letters, not by the letter spacing after the last one', async () => {
    const fits = await reflowAt('Card', 'last-letter');
    expect([fits.error, fits.reflow]).toEqual([undefined, []]);
    expect((await reflowAt('Card', 'last-letter-cut')).reflow).toEqual([{ element: `${CARD} > h2:nth-of-type(1)`, by: 1, why: 'cut', text: 'Corporate AI Training' }]);
  });

  it('fails a letter cut at the end of a line that runs down, by whatever counts at the end of any line, and no column for a tight line box', async () => {
    expect((await reflowAt('Card', 'vertical-end')).reflow).toEqual([{ element: `${CARD} > h2:nth-of-type(1)`, by: 5, why: 'cut', text: 'Corporate AI Training' }]);
    const tight = await reflowAt('Card', 'vertical-tight');
    expect([tight.error, tight.reflow, tight.reflowNotes]).toEqual([undefined, [], undefined]);
  });

  it('fails a text whose element has no box of its own (display: contents)', async () => {
    expect((await reflowAt('Card', 'contents-wrapper')).reflow).toEqual([{ element: `${CARD} > h2:nth-of-type(1)`, by: await pastIn('Card', 'contents-wrapper', '.title', 'right', '.card'), why: 'cut', text: 'Corporate AI Training' }]);
  });

  it('finds the same link at both widths when the list gains an item before it', async () => {
    for (const [state, first] of [['no-wrap-links', 2], ['extra-item', 3]] as const) {
      const by = await Promise.all([0, 1, 2, 3].map((i) => pastIn('Navigation', state, `.links li:nth-of-type(${first + i}) a`, 'right', '.links')));
      const faults = (await reflowAt('Navigation', state)).reflow!;
      expect(faults.map((f) => [f.element.slice(-'li:nth-of-type(n)'.length), f.why, f.text, f.by])).toEqual(
        ['CASE STUDIES', 'PRODUCTS', 'BLOG', 'ABOUT'].map((text, i) => [`li:nth-of-type(${first + i})`, 'cut', text, by[i]]));
    }
  });

  it('finds a link by its id when its text differs, and another link there has that text', async () => {
    const faults = (await reflowAt('Navigation', 'renamed-link')).reflow!;
    expect(faults.map((f) => [f.element.slice(-'li:nth-of-type(n)'.length), f.why, f.text])).toEqual([
      ['li:nth-of-type(2)', 'cut', 'CASE STUDIES'], ['li:nth-of-type(3)', 'cut', 'PRODUCTS'], ['li:nth-of-type(4)', 'cut', 'BLOG'], ['li:nth-of-type(5)', 'cut', 'MENU'],
    ]);
  });

  it('fails a text that is cut off at 320 px and has nothing to compare it with at 1280 px, in words of its own', async () => {
    expect((await reflowAt('Card', 'other-title')).reflow).toEqual([{ element: `${CARD} > h4:nth-of-type(1)`, by: await pastIn('Card', 'other-title', '.title', 'right', '.title'), why: 'unmatched', text: 'Corporate AI Training' }]);
    expect((await reflowAt('Navigation', 'narrow-half-out')).reflow).toEqual([{ element: `${HEADER} > nav:nth-of-type(1) > a:nth-of-type(1)`, by: await pastIn('Navigation', 'narrow-half-out', '.contact', 'right'), why: 'unmatched', text: 'CONTACT US' }]);
  });

  it('counts a loss above or below only inside a box that hides it: the 256 px of the page alone fail nothing', async () => {
    expect((await reflowAt('Card', 'fixed-panel')).reflow).toEqual([{ element: `${CARD} > a:nth-of-type(1)`, by: await pastIn('Card', 'fixed-panel', '.card > a', 'bottom', '.card'), why: 'cut', text: 'VIEW DETAILS' }]);
    const o = await reflowAt('Card', 'fixed-notice');
    expect([o.error, o.reflow]).toEqual([undefined, []]);
  });

  it('fails what lies before the start of the region that scrolls it', async () => {
    expect((await reflowAt('Navigation', 'scroll-region-end')).reflow).toEqual([{ element: `${HEADER} > nav:nth-of-type(1) > ul:nth-of-type(1)`, by: await pastIn('Navigation', 'scroll-region-end', '.links li:first-child a', 'left', 'nav'), why: 'cut', text: 'CAPABILITIES' }]);
    expect((await reflowAt('Navigation', 'scroll-down-above')).reflow).toEqual([{ element: `${HEADER} > nav:nth-of-type(1) > ul:nth-of-type(1)`, by: await pastIn('Navigation', 'scroll-down-above', '.links li:first-child a', 'top', 'nav'), why: 'cut', text: 'CAPABILITIES' }]);
  });

  it.each(['logo-cut', 'logo-cut-hidden', 'logo-cut-title', 'logo-cut-glyph'])('fails a control that draws no text to read, by its accessible name: %s', async (state) => {
    expect((await reflowAt('Navigation', state)).reflow).toEqual([{ element: `${HEADER} > a:nth-of-type(1)`, by: await pastIn('Navigation', state, '.logo', 'right', null, false), why: 'cut', text: 'izzy.agency home' }]);
  });

  it.each([
    ['Navigation', 'scroll-region'], ['Navigation', 'scroll-down'], ['Card', 'decoration'], // nothing is lost
    ['Navigation', 'off-screen-link'], ['Navigation', 'closed-drawer'], ['Navigation', 'carousel'], // hidden at every width
    ['Navigation', 'narrow-label'], // hidden visually on purpose
    ['Navigation', 'narrow-invisible'], ['Navigation', 'inert'], ['Navigation', 'aria-hidden'], // taken out of the page
    ['Card', 'slides-in'], ['Card', 'script-slides-in'], // measured when they have come to rest
    ['Card', 'many-words'], // its lines count, not its words
    ['Card', 'scaled'], // whole, at half its size
    ['Card', 'closed-overlay'], // transparent
    ['Navigation', 'placed-outside'], // the box that hides its overflow doesn't contain them
  ])('passes %s with %s', async (component, state) => {
    const o = await reflowAt(component, state);
    expect([o.error, o.reflow]).toEqual([undefined, []]);
  });
});

describe.concurrent('a page the reflow check cannot judge is an error, never a pass', () => {
  it.each(['broken', 'broken-wide'])('its script threw: %s', async (state) => {
    const o = await reflowAt('Card', state);
    expect(o.reflow).toBeUndefined();
    expect(o.error).toMatch(/^the page threw an error, so nothing was checked: test input: the renderer failed/);
  });
});

describe.concurrent('what the reflow check does not judge', () => {
  it.each(['mirrored', 'vertical'])('is a loss that can be the letter spacing after the last letter alone, where its place is not known; a larger one fails: %s', async (name) => {
    const all = await Promise.all(['last-letter', 'cut', 'doubtful'].map((state) => reflowAt('Card', `${name}-${state}`)));
    expect(all.map((o) => [o.error, o.reflow, o.reflowNotes])).toEqual([
      [undefined, [], ['not judged for being cut off at 320 px: text in a mirrored, turned or vertical box, cut off by no more than its letter spacing (1 on this page)']],
      [undefined, [{ element: `${CARD} > h2:nth-of-type(1)`, by: 6, why: 'cut', text: 'Corporate AI Training' }], undefined],
      [undefined, [], ["not judged for being cut off at 320 px: 1 element is cut off there and can't be judged at 1280 px"]],
    ]);
  });

  it('is a loss at the end of the lines where what the letter spacing is can not be told', async () => {
    const o = await reflowAt('Card', 'mixed-spacing');
    expect([o.error, o.reflow, o.reflowNotes]).toEqual([undefined, [], ["not judged for being cut off at 320 px: text cut off along its lines whose letter-spacing can't be told (1 on this page)"]]);
  });

  it('is what goes past the edge of a box with a clip margin, where the browser may show it', async () => {
    const o = await reflowAt('Card', 'clip-margin');
    expect([o.error, o.reflow, o.reflowNotes]).toEqual([undefined, [], ["not judged for being cut off at 320 px: content in a box with an overflow-clip-margin, whose clip edge can't be told (1 on this page)"]]);
  });

  it('is what is cut off at 320 px where a shape holds it at 1280 px, which is said; without the shape it fails', async () => {
    const [cut, shaped] = [await reflowAt('Card', 'title-cut'), await reflowAt('Card', 'title-cut-shaped')];
    expect([cut.reflow, cut.reflowNotes]).toEqual([[{ element: `${CARD} > h2:nth-of-type(1)`, by: 9, why: 'cut', text: 'Corporate AI Training' }], undefined]);
    expect([shaped.error, shaped.reflow, shaped.reflowNotes]).toEqual([undefined, [], ["not judged for being cut off at 320 px: 1 element is cut off there and can't be judged at 1280 px"]]);
  });

  it('is said in a note when the page has it, and changes no outcome', async () => {
    const shape = await reflowAt('Card', 'clip-path');
    expect([shape.error, shape.reflow, shape.reflowNotes]).toEqual([undefined, [], ['not judged for being cut off at 320 px: content under a clip-path or a mask (1 on this page)']]);
    for (const state of ['mask', 'clip-path-html']) {
      const o = await reflowAt('Card', state);
      expect([state, o.error, o.reflow, o.reflowNotes]).toEqual([state, undefined, [], shape.reflowNotes]);
    }
    // the page's own scrolling is judged all the same
    const wide = await reflowAt('Card', 'mask-fixed-width');
    expect([wide.reflow, wide.reflowNotes]).toEqual([[{ element: CARD, by: 184, why: 'scrolls' }], shape.reflowNotes]);
    const framed = await reflowAt('Card', 'framed');
    expect([framed.error, framed.reflow, framed.reflowNotes]).toEqual([undefined, [], ['not judged for being cut off at 320 px: content in a frame (1 on this page)']]);
    expect((await reflowAt('Card', 'default')).reflowNotes).toBeUndefined();
  });
});

describe.concurrent('what only the narrow page has, wholly out of view', () => {
  it.each([
    ['narrow-drawer', '5 elements exist only at 320 px and lie wholly out of view'], ['narrow-skip-link', '1 element exists only at 320 px and lies wholly out of view'],
  ])('is parked there, not cut: it passes, and the note counts it: %s', async (state, says) => {
    const o = await reflowAt('Navigation', state);
    expect([o.error, o.reflow, o.reflowNotes]).toEqual([undefined, [], [`not judged for being cut off at 320 px: ${says}`]]);
  });
});

describe.concurrent('what the page answers', () => {
  it.each([
    ['odd-numbers', /^the page's answer to the reflow measurement can't be read, so nothing was checked: cut\.0\.by: /],
    ['huge', /^the page has more than 20000 elements, more than the reflow check measures, so nothing was checked$/],
    ['huge-text', /^the page has more than 50000 lines of text, more than the reflow check measures, so nothing was checked$/],
  ])('is an error when it is no measurement: %s', async (state, error) => {
    const o = await reflowAt('Card', state);
    expect([o.reflow, o.error]).toEqual([undefined, expect.stringMatching(error)]);
  });
});

describe.concurrent('a page whose layout does not settle', () => {
  it.each([['script-moves-on', '320'], ['script-moves-on-wide', '1280']])('is an error that says at which width and what moved, never a verdict: %s', async (state, width) => {
    const o = await reflowAt('Card', state);
    expect(o.reflow).toBeUndefined();
    expect(o.error).toMatch(new RegExp(`^the layout did not settle at ${width} px: two measurements 100 ms apart still differ after 3 s, so nothing was checked; the first difference is ".+" \\(body > .+#0\\): .+, then .+$`));
  });
  it('is not one where a text changes and nothing is lost by it', async () => {
    const o = await reflowAt('Card', 'clock');
    expect([o.error, o.reflow]).toEqual([undefined, [{ element: `${CARD} > h2:nth-of-type(1)`, by: await pastIn('Card', 'clock', '.title', 'right', '.title'), why: 'cut', text: 'Corporate AI Training' }]]);
  });
});

describe.concurrent('a page that runs right to left by its style sheet', () => {
  it.each(['rtl-root', 'rtl-body'])('is an error that says so: %s', async (state) => {
    const o = await reflowAt('Card', state);
    expect(o.reflow).toBeUndefined();
    expect(o.error).toMatch(/^the page runs right to left by its CSS \(direction: rtl on <html> or <body>\), not left to right as its dir attribute says, so nothing was checked/);
  });
});

describe.concurrent('contentAt', () => {
  // Test inputs: minimal pages, 320 px wide, for what the example has no component for.
  const on = async <T>(body: string, use: (page: Page) => Promise<T>): Promise<T> => {
    const page = await browser.newPage({ viewport: { width: 320, height: 256 } });
    try {
      await page.setContent(`<!doctype html><title>Test input</title><style>body{margin:0;font:16px/1 sans-serif}</style>${body}`);
      return await use(page);
    } finally {
      await page.close();
    }
  };
  const at = (body: string, chrome: string | null = null) => on(body, (page) => page.evaluate(contentAt, { chrome }));
  const CUT = '<div style="width:60px;overflow:hidden;white-space:nowrap">Test input text that is cut</div>';

  it('names what makes the page scroll, not what a region or a fixed element holds', async () => {
    const wide = '<div style="width:900px;height:9px"></div>';
    const c = await at(`<div style="overflow-x:auto;white-space:nowrap">${wide}Test input text wider than the page it is on, in a region that scrolls</div><div style="contain:paint">${wide}</div><div style="overflow:hidden">${wide}</div><div style="position:fixed;width:900px;height:9px"></div><section style="width:400px;height:9px"></section>`);
    expect(c.scrolls).toEqual([{ element: 'body > section:nth-of-type(1)', by: 80 }]);
  });

  it('clips inside the border, not under it', async () => {
    const c = await at('<div style="overflow:hidden;border-left:20px solid"><button aria-label="Test input" style="display:block;margin-left:-10px;border:0;width:90px;height:9px"></button></div>');
    expect(c.cut.map((i) => i.by)).toEqual([10]);
  });

  it('tells what is cut in part from what is wholly out of view, through every box that cuts it', async () => {
    const gone = async (body: string) => (await at(body)).cut.map((c) => c.gone);
    const box = (style: string, inner: string) => `<div style="position:relative;height:40px;${style}">${inner}</div>`;
    const link = (style: string) => `<a href="#" aria-label="Test input" style="position:absolute;width:40px;height:20px;${style}"></a>`;
    expect(await gone(box('', link('left:300px') + link('left:-20px')) + '<style>body{overflow-x:hidden}</style>')).toEqual([false, false]);
    expect(await gone(box('', link('left:320px') + link('left:-40px')) + '<style>body{overflow-x:hidden}</style>')).toEqual([true, true]);
    expect(await gone(box('overflow:hidden', link('top:30px') + link('top:40px')))).toEqual([false, true]);
    // each box leaves a part, the two together nothing
    expect(await gone(box('overflow:hidden;width:100px;margin-left:300px', box('overflow:hidden;width:60px;left:-60px', link('left:40px'))) + '<style>body{overflow-x:hidden}</style>')).toEqual([true]);
    // a region that scrolls shows what its scrolling brings into the part of it that is in view (#340): of the link, 10 px at 250
    // and nothing at 290, where that part is 30 px wide and the link comes no nearer than 60. Out of view itself it shows nothing
    const region = (left: number) => box(`overflow-x:auto;width:100px;left:${left}px`, link('left:150px')) + '<style>body{overflow-x:hidden}</style>';
    expect([await gone(region(0)), await gone(region(250)), await gone(region(290)), await gone(region(320))]).toEqual([[], [false], [true], [true]]);
    // a line's box is taller than its letters: what is left of it here shows none
    expect(await gone('<div style="height:20px;overflow:hidden"><p style="margin:19px 0 0">Test input</p></div>')).toEqual([true]);
  });

  describe('leaves the letter spacing after a line\'s last letter out of a text', () => {
    // each [data-less] is made that many pixels narrower than the box of the text in its <b>
    const less = (body: string) => on(`<style>[data-less]{overflow:hidden;white-space:nowrap}</style>${body}`, async (page) => {
      await page.evaluate(() => {
        for (const box of document.querySelectorAll<HTMLElement>('[data-less]')) {
          const range = document.createRange();
          range.selectNodeContents(box.querySelector('b')!);
          box.style.width = `${range.getBoundingClientRect().width - Number(box.dataset.less)}px`;
        }
      });
      const c = await page.evaluate(contentAt, {});
      return [...c.whole.map(() => 'whole'), ...c.cut.map((i) => i.by)];
    });
    const box = (n: number, text: string, style = 'letter-spacing:4px', attributes = '') => `<div data-less="${n}" style="${style}"><b ${attributes}>${text}</b></div>`;

    it('at the box that cuts it, and at one farther out', async () => {
      expect([await less(box(4, 'Test')), await less(box(5, 'Test'))]).toEqual([['whole'], [1]]);
      const outer = (n: number) => `<div data-less="${n}">${box(4, 'Test')}</div>`;
      expect([await less(outer(4)), await less(outer(7))]).toEqual([['whole'], [3]]);
    });

    it('in a text that runs right to left too, whose spacing Chromium draws at the right as well', async () => {
      for (const style of ['', 'style="direction:rtl;unicode-bidi:isolate"']) {
        const attributes = style === '' ? 'dir="rtl"' : style;
        expect([await less(box(4, '\u05d7\u05d7', undefined, attributes)), await less(box(5, '\u05d7\u05d7', undefined, attributes))]).toEqual([['whole'], [1]]);
      }
      // in a box that runs right to left the text goes past the left side, letters and all
      expect(await less(box(4, '\u05d7\u05d7', 'letter-spacing:4px;direction:rtl'))).toEqual([4]);
    });

    it('on every line, the longest in the middle, and where a line ends in a space', async () => {
      const lines = (style: string, text: string) => [4, 5].map((n) => less(box(n, text, `letter-spacing:4px;${style}`)));
      expect(await Promise.all(lines('white-space:pre', 'x\nTest\nx'))).toEqual([['whole'], [1]]);
      expect(await Promise.all(lines('', 'Test <br>'))).toEqual([['whole'], [1]]);
      // a space that is kept is drawn, and is as blank: its width and one more letter spacing
      const kept = (n: number) => less(`<style>b{font:20px monospace}</style><div style="width:calc(4ch + 12px - ${n}px);font:20px monospace;letter-spacing:4px;white-space:pre;overflow:hidden"><b>Test  \nx</b></div>`);
      expect([await kept(0), await kept(1)]).toEqual([['whole'], [1]]);
    });

    it('as large as it is drawn, where the text is scaled', async () => {
      // 4 px less than the text's own width is 8 px less as drawn, all of them blank
      const half = (n: number) => on(`<div style="transform:scale(2);transform-origin:0 0"><div id="box" style="overflow:hidden;white-space:nowrap;letter-spacing:4px"><b>Test</b></div></div>`, async (page) => {
        await page.evaluate((n) => { const b = document.querySelector('b')!.getBoundingClientRect(); document.getElementById('box')!.style.width = `${b.width / 2 - n}px`; }, n);
        const c = await page.evaluate(contentAt, {});
        return [c.whole.length, c.cut.map((i) => i.by)];
      });
      expect([await half(4), await half(5)]).toEqual([[1, []], [0, [2]]]);
    });

    // 'Test' in a box as wide as its text less n px, in a box with `around`; the text's length is set along its lines
    const turned = (around: string, n: number, inline = '') => on(`<div style="display:inline-block;margin:60px"><div id="box" style="overflow:hidden;white-space:nowrap;letter-spacing:4px"><b style="${inline}">Test</b></div></div>`, async (page) => {
      await page.evaluate(([around, n]) => {
        const box = document.getElementById('box')!;
        box.style.inlineSize = `${document.querySelector('b')!.getBoundingClientRect().width - Number(n)}px`;
        (box.parentElement as HTMLElement).style.cssText += `;${around}`;
      }, [around, n] as const);
      const c = await page.evaluate(contentAt, {});
      const of = (why: string) => c.unsure.filter((i) => i.why === why).length;
      expect(c.unjudged).toEqual({ ...NONE, blank: of('blank'), bound: of('bound') });
      return [...c.whole.map(() => 'whole'), ...c.unsure.map((i) => i.why), ...c.cut.map((i) => i.by)];
    });

    it.each([
      ['transform:translate(9px,9px)', 4, 'whole'], ['transform:translate3d(9px,0,0)', 4, 'whole'], ['translate:9px 9px', 4, 'whole'], ['scale:2', 4, 'whole'], ['scale:2', 5, 2],
      ['transform:scaleX(-1)', 4, 'blank'], ['transform:scaleX(-1)', 4.3, 'blank'], ['transform:scaleX(-1)', 6, 6], ['scale:-1 1', 4, 'blank'], ['scale:-1 1', 6, 6], ['transform:scaleY(-1)', 4, 'blank'],
      ['transform:scale(-2,1)', 4, 'blank'], ['transform:scale(-2,1)', 5, 10], ['transform:rotate(180deg)', 4, 'blank'], ['transform:rotate(180deg)', 6, 6],
      ['rotate:180deg', 4, 'blank'], ['rotate:180deg', 6, 6], ['transform:rotate(90deg)', 4, 'blank'], ['transform:rotate(90deg)', 6, 6], ['transform:skewX(10deg)', 4, 'blank'],
      ['offset-path:path("M60 60H90")', 4, 'blank'], ['writing-mode:vertical-rl', 4, 'blank'], ['writing-mode:vertical-rl', 6, 6],
      ['transform:scaleX(-1)', -1, 'whole'],
      // no bound: how large the blank is drawn there can't be told
      ['transform:rotateY(180deg)', 4, 'bound'], ['transform:rotateY(180deg)', 20, 'bound'], ['rotate:y 180deg', 20, 'bound'], ['scale:1 1 2', 20, 'bound'], ['transform:rotateY(180deg)', -1, 'whole'],
      ['zoom:2;transform:scaleX(-1)', 4, 'bound'], ['zoom:2;transform:scaleX(-1)', 20, 'bound'], ['zoom:.5;writing-mode:vertical-rl', 4, 'bound'], ['zoom:2;transform:scaleX(-1)', -1, 'whole'],
      ['zoom:1;transform:scaleX(-1)', 6, 6], ['zoom:2', 4, 'whole'], ['zoom:2', 5, 2],
    ])('only where its place is known, and does not judge a loss no larger elsewhere: %s, %d px less', async (around, n, says) => {
      expect(await turned(around, n)).toEqual([says]);
    });

    it('where a transform does nothing, on a text\'s own element without a box', async () => {
      expect([await turned('', 4, 'transform:scaleX(-1)'), await turned('', 5, 'transform:scaleX(-1)')]).toEqual([['whole'], [1]]);
    });

    it('and judges the box of a region that scrolls, which has no blank, where nothing of it shows, and else tells no loss: what it scrolls may show (#340)', async () => {
      const region = (outer: string, inner = '') => at(`<div style="transform:skewX(.1deg);width:60px"><div style="${outer};overflow:hidden"><div style="${inner}width:60px;height:30px;overflow:auto;font-size:8px;letter-spacing:4px;white-space:nowrap">Test input that scrolls</div></div></div>`);
      const told = await Promise.all([region('width:57px'), region('height:27px'), region('width:57px', 'margin-left:57px;'), region('height:27px', 'margin-top:27px;')]);
      expect(told.map((c) => [c.unsure.length, c.cut.map((i) => [i.by, i.gone])])).toEqual([[1, []], [1, []], [0, [[60, true]]], [0, [[30, true]]]]);
    });

    it('and tells a loss that is larger at a farther box, whatever the first one takes', async () => {
      const c = await at('<div style="width:50px;overflow:hidden"><div style="transform:scaleX(-1)"><div style="margin-left:-3px;overflow:hidden;white-space:nowrap;letter-spacing:4px;width:40px"><b>Test input text</b></div></div></div>');
      expect([c.unsure, c.cut]).toEqual([[], [expect.objectContaining({ name: 'Test input text' })]]);
    });

    it('by its share of the font size, where the spacing is a percentage', async () => {
      const share = (n: number) => less(box(n, 'Test', 'font-size:20px;letter-spacing:20%'));
      expect([await share(4), await share(5)]).toEqual([['whole'], [1]]);
    });

    it('but not out of what makes the page scroll: the browser scrolls to the blank too', async () => {
      const c = await on('<p style="margin:0;white-space:nowrap;letter-spacing:4px">Test</p>', async (page) => {
        await page.evaluate(() => {
          const [p, range] = [document.querySelector('p')!, document.createRange()];
          range.selectNodeContents(p);
          p.style.marginLeft = `${innerWidth - range.getBoundingClientRect().width + 4}px`;
        });
        return page.evaluate(contentAt, {});
      });
      expect([c.scrolls, c.cut]).toEqual([[{ element: 'body > p:nth-of-type(1)', by: 4 }], []]);
    });

    it('and changes nothing where there is none, or a negative one', async () => {
      for (const spacing of ['normal', '0', '-1px']) {
        expect([await less(box(0, 'Test', `letter-spacing:${spacing}`)), await less(box(1, 'Test', `letter-spacing:${spacing}`))], spacing).toEqual([['whole'], [1]]);
      }
    });
  });

  it('is taken where the page is as large as is measured: each element in the body, the body and what none accounts for', async () => {
    const wide = `<style>body{margin:0;width:1400px}i{display:block;width:1500px;height:1px}body::after{content:'';display:block;width:1600px;height:1px}</style>`;
    const c = readPageContent(await at(`${wide}${'<i></i>'.repeat(20_000)}`), 'reflow');
    expect([c.scrolls.length, c.scrolls[0], c.scrolls.at(-1)]).toEqual([20_002, { element: 'body', by: expect.any(Number) }, { element: 'html', by: expect.any(Number) }]);
  });

  it('stops at each of its bounds, says which, and answers nothing else', async () => {
    const lines = (n: number) => `<p style="margin:0;width:1px;word-break:break-all">${'x'.repeat(n)}</p>`;
    const over = async (body: string) => {
      const c = await at(body);
      return [c.incomplete, c.scrolls.length + c.whole.length + c.cut.length];
    };
    expect(await over(`<p>Test input</p>${'<i></i>'.repeat(20_000)}`)).toEqual([{ what: 'elements', most: 20_000 }, 0]);
    expect(await over('x<!---->'.repeat(20_001))).toEqual([{ what: 'text nodes', most: 20_000 }, 0]);
    expect(await over(lines(25_001) + lines(25_000))).toEqual([{ what: 'lines of text', most: 50_000 }, 0]);
    expect(await over('<input>'.repeat(10_001) + 'x<!---->'.repeat(10_000))).toEqual([{ what: 'texts and controls', most: 20_000 }, 0]);
    // a text that keeps its spaces is looked at word by word, which has a bound of its own and costs no line
    const words = (n: number, space = 'pre-wrap') => `<p style="white-space:${space}">${'x '.repeat(n)}</p>`;
    for (const space of ['pre-wrap', 'break-spaces']) {
      expect(await over(words(25_000, space) + words(25_001, space))).toEqual([{ what: 'words in text that keeps its spaces', most: 50_000 }, 0]);
    }
    expect(await over(words(25_000) + words(25_000))).toEqual([null, 2]);
    for (const space of ['pre-line', 'normal']) expect(await over(words(25_000, space) + words(25_001, space))).toEqual([null, 2]);
    // at the bound, not over it: each text is read once, though the page scrolls sideways and asks for its lines again
    expect(await over(`${lines(25_000) + lines(25_000)}<div style="width:900px;height:9px"></div>`)).toEqual([null, 3]);
  });

  it('names each element past the edge from one pixel on, whatever else goes farther', async () => {
    const box = (width: number, inner = '') => `<div style="width:${width}px;height:9px">${inner}</div>`;
    const div = 'body > div:nth-of-type';
    expect((await at(box(320))).scrolls).toEqual([]);
    expect((await at(box(320.25))).scrolls).toEqual([]);
    expect((await at(box(321))).scrolls).toEqual([{ element: `${div}(1)`, by: 1 }]);
    expect((await at(box(321) + box(400))).scrolls).toEqual([{ element: `${div}(1)`, by: 1 }, { element: `${div}(2)`, by: 80 }]);
    expect((await at(box(325, box(325) + box(400)))).scrolls).toEqual([{ element: `${div}(1)`, by: 5 }, { element: `${div}(1) > div:nth-of-type(2)`, by: 80 }]);
    // a text wider than its element
    const text = `<p style="margin:0;width:300px;white-space:nowrap">${'x'.repeat(100)}</p>`;
    expect((await at(text)).scrolls).toEqual([{ element: 'body > p:nth-of-type(1)', by: await on(text, (page) => past(page, 'p', 'right')) }]);
  });

  it('keeps an overflow that no element accounts for as a finding of the page itself', async () => {
    const c = await at('<style>section::before{content:"";position:absolute;width:600px;height:9px}</style><section style="width:400px;height:9px"></section>');
    expect(c.scrolls).toEqual([{ element: 'body > section:nth-of-type(1)', by: 80 }, { element: 'html', by: 280 }]);
  });

  it('tells what an item is by its id or test id, its element or role, and its text or accessible name', async () => {
    const c = await at('<p id="a">Test  input</p><p data-testid="b"><b>x</b> y</p><input type="search" aria-label="Find"><label>Mail <input></label><button><img alt="Close"></button><a href="#" role="button" title="More" style="display:block;height:9px"></a>');
    expect(c.whole.map((i) => [i.id, i.kind, i.name])).toEqual([
      ['a', 'p', 'Test input'], ['', 'b', 'x'], ['b', 'p', 'y'], ['', 'input:search', 'Find'], ['', 'label', 'Mail'], ['', 'input:text', 'Mail'],
      ['', 'button', 'Close'], ['', 'button', 'More'],
    ]);
  });

  it('names a control by a label that is not drawn, and judges one that draws its label by that label alone', async () => {
    const button = (inner: string) => `<button style="display:block;margin-left:300px;width:90px;height:20px;padding:0;border:0;text-align:left">${inner}</button>`;
    const hidden = '<span style="position:absolute;width:1px;height:1px;overflow:hidden">Menu</span>';
    const c = await at(`<style>body{overflow-x:hidden}</style>${button('<svg width="9" height="9"><title>Close</title></svg>')}${button(hidden)}${button('x')}${button(`${hidden}x`)}`);
    expect(c.cut.map((i) => [i.kind, i.name, i.by])).toEqual([['button', 'Close', 70], ['button', 'Menu', 70]]);
    expect(c.whole.map((i) => [i.kind, i.name])).toEqual([['button', 'x'], ['button', 'x']]);
  });

  it('judges a form control by its box, whatever text it holds', async () => {
    const fields = '<input aria-label="Name" style="width:150px"><select aria-label="Size" style="width:150px"><option>Small</option></select><textarea aria-label="Note" style="width:150px">Test input</textarea>';
    const row = (width: number) => at(`<div style="display:flex;width:${width}px;overflow:hidden"><style>div>*{flex:none;box-sizing:border-box;margin:0;border:4px solid}</style>${fields}</div>`);
    const [cut, whole] = [await row(100), await row(450)];
    expect(cut.cut.map((c) => [c.kind, c.name, c.by])).toEqual([['input:text', 'Name', 50], ['select', 'Size', 200], ['textarea', 'Note', 350]]);
    expect([whole.cut, whole.whole.map((c) => c.name)]).toEqual([[], ['Name', 'Size', 'Note']]);
  });

  it('knows where the scrolling of a region starts: right to left, reversed, up and down, scrolled already', async () => {
    const lost = async (style: string, script = '') => (await at(`<div style="display:flex;overflow-x:auto;width:200px;${style}"><b style="flex:none;width:150px">Test</b><b style="flex:none;width:150px">input</b></div>${script}`)).cut.map((c) => c.name);
    expect(await lost('')).toEqual([]);
    expect(await lost('', '<script>document.querySelector("div").scrollLeft = 90</script>')).toEqual([]);
    expect(await lost('direction:rtl')).toEqual([]);
    expect(await lost('flex-direction:row-reverse')).toEqual([]);
    expect(await lost('justify-content:flex-end')).toEqual(['Test']);
    expect(await lost('direction:rtl;justify-content:flex-end')).toEqual(['Test']);
    const above = (style: string, script = '') => lost(`flex-direction:column;height:20px;${style}`, script);
    expect(await above('')).toEqual([]);
    expect(await above('', '<script>document.querySelector("div").scrollTop = 9</script>')).toEqual([]);
    expect(await above('flex-direction:column-reverse')).toEqual([]);
    expect(await above('justify-content:flex-end')).toEqual(['Test']);
    expect(await above('flex-direction:column-reverse;justify-content:flex-end')).toEqual(['Test']);
  });

  it('takes what a region scrolls up and down as in view, inside a box that hides its overflow too', async () => {
    const c = await at('<div style="overflow:hidden;height:50px"><div style="overflow-y:auto;height:50px"><p style="margin:100px 0 0">Test input</p></div></div>');
    expect([c.cut, c.whole.length]).toEqual([[], 1]);
  });

  it('is an error when the page breaks what it uses, not an empty measurement', async () => {
    await expect(at('<p>Test input</p><script>Document.prototype.createRange = () => { throw new Error("test input: no range"); };</script>')).rejects.toThrow(/test input: no range/);
  });

  it("leaves out a gallery's own markup", async () => {
    expect((await at(`<div class="sb-wrapper">${CUT}</div>`)).cut).toHaveLength(1);
    expect((await at(`<div class="sb-wrapper">${CUT}</div>`, '.sb-wrapper')).cut).toEqual([]);
  });

  it("does not take a line's box for its letters: a tight line in a box that hides its overflow is whole", async () => {
    const c = await at('<p style="margin:0;font-size:40px;line-height:1;height:1em;overflow:hidden">Test input</p>');
    expect([c.cut, c.whole]).toEqual([[], [{ id: '', key: '0#1', kind: 'p', name: 'Test input', place: 'body > p:nth-of-type(1)#0' }]]);
  });

  it('measures the lines of a text that runs down along them: from half a pixel on up and down, a line\'s own box to the sides', async () => {
    // 40 px letters in a line box of 28 px, its column 5 px too short, then with room; 5 px are less than a quarter of a letter
    const down = (style: string) => `<div style="writing-mode:vertical-rl;font-size:40px;line-height:.7;overflow:hidden;white-space:nowrap;${style}">Test</div>`;
    const by = await on(down('') + down('').replace('<div', '<div id="short"'), async (page) => {
      await page.evaluate(() => { const box = document.getElementById('short')!; box.style.height = `${box.getBoundingClientRect().height - 5}px`; });
      const c = await page.evaluate(contentAt, {});
      return [c.whole.length, c.cut.map((i) => i.by), c.unsure];
    });
    expect(by).toEqual([1, [5], []]);
  });

  it('does not judge a loss along the lines of a text whose letter spacing is no one length, and every other', async () => {
    const mixed = (style: string) => at(`<div style="overflow:hidden;white-space:nowrap;letter-spacing:calc(1px + 10%);${style}">Test input</div>`);
    const says = async (style: string) => { const c = await mixed(style); return [c.whole.length, c.unsure.map((i) => i.why), c.cut.length]; };
    // up and down it is no matter in lines that run across, and to the sides in lines that run down
    expect([await says(''), await says('width:9px'), await says('height:9px'), await says('width:9px;height:9px')]).toEqual([[1, [], 0], [0, ['spacing'], 0], [0, [], 1], [0, [], 1]]);
    expect([await says('writing-mode:vertical-rl;height:9px'), await says('writing-mode:vertical-rl;width:9px'), await says('writing-mode:vertical-lr;width:9px')]).toEqual([[0, ['spacing'], 0], [0, [], 1], [0, [], 1]]);
    // the blank is at the right of lines that run across: what is cut at their left is letters
    expect(await says('text-indent:-9px')).toEqual([0, [], 1]);
    expect([await says('transform:scaleX(-1);width:9px'), await says('transform:rotate(180deg);height:9px')]).toEqual([[0, ['spacing'], 0], [0, ['spacing'], 0]]);
  });

  it('does not judge what goes past the edge of a box with a clip margin, whatever the margin is of', async () => {
    const box = (style: string, width = 100) => `<div style="width:60px;height:20px;white-space:nowrap;${style}"><div style="width:${width}px;overflow:hidden">Test</div></div>`;
    const said = async (body: string) => {
      const c = await at(body);
      expect(c.unjudged).toEqual({ ...NONE, margin: c.unsure.length });
      return [...c.whole.map(() => 'whole'), ...c.unsure.map((i) => i.why), ...c.cut.map((i) => i.by)];
    };
    const input = (style: string, more = '') => `<div style="width:60px;height:20px;${style}">${more}<input style="width:100px;height:9px;box-sizing:border-box;margin:0;display:block"></div>`;
    for (const style of ['overflow:clip', 'overflow-x:clip', 'contain:paint']) {
      expect([style, await said(input(style)), await said(input(`${style};overflow-clip-margin:20px`)), await said(input(`${style};overflow-clip-margin:0px`))]).toEqual([style, [40], ['margin'], [40]]);
    }
    expect([await said(input('width:200px;height:4px;overflow-y:clip')), await said(input('width:200px;height:4px;overflow-y:clip;overflow-clip-margin:20px'))]).toEqual([[5], ['margin']]);
    // a margin counts for no box that hides or scrolls, and for no text that is inside the box; one of the content box may cut less than that
    expect(await said(input('overflow:hidden;overflow-clip-margin:20px'))).toEqual([40]);
    expect(await said(input('contain:paint;overflow:hidden;overflow-clip-margin:20px'))).toEqual([40]);
    expect(await said(box('overflow:clip;overflow-clip-margin:20px', 50))).toEqual(['whole']);
    // one of the content box is judged by that box, since the padding may be clipped: 60 px here, at 18 px from the left
    const field = (wide: number, style = '') => `<div style="overflow:clip;overflow-clip-margin:content-box;width:60px;height:20px;padding:0 9px;border:solid;border-width:0 9px;${style}"><input style="width:${wide}px;height:9px;box-sizing:border-box;margin:0;display:block"></div>`;
    expect(await Promise.all([field(60), field(65), field(60, 'overflow-clip-margin:content-box 9px'), field(65, 'padding:0'), field(60, 'padding:0'), field(65, 'overflow-clip-margin:9px')].map(said))).toEqual([['whole'], ['margin'], ['whole'], ['margin'], ['whole'], ['whole']]);
    expect(await Promise.all([60, 65].map((n) => said(`<div style="transform:scale(3);transform-origin:0 0">${field(n)}</div>`)))).toEqual([['whole'], ['margin']]);
    expect(await Promise.all(['margin-left:-5px', 'margin-top:-5px', 'margin-top:16px'].map((move) => said(field(60, 'padding:9px').replace('margin:0', move))))).toEqual([['margin'], ['margin'], ['margin']]);
    // along the axis it clips alone, and what a box farther out cuts is cut
    expect(await said(`<div style="overflow-x:clip;overflow-clip-margin:9px;width:200px;height:4px">${input('')}</div>`)).toEqual(['whole']);
    expect(await said(`<div style="width:80px;overflow:hidden">${input('overflow:clip;overflow-clip-margin:20px')}</div>`)).toEqual([20]);
    // a box of 1 px that shows more than it holds hides nothing on purpose; a field's own margin is no matter of its own box
    expect(await said(input('width:1px;overflow:clip;overflow-clip-margin:200px'))).toEqual(['margin']);
    expect(await said('<input style="overflow:clip;overflow-clip-margin:content-box;width:50px">')).toEqual(['whole']);
  });

  it('clips at the padding box of paint containment, in each form it is written', async () => {
    for (const contain of ['paint', 'strict', 'content', 'layout paint']) {
      expect([contain, (await at(`<div style="width:60px;height:20px;white-space:nowrap;contain:${contain}">Test input text that is cut</div>`)).cut.length]).toEqual([contain, 1]);
    }
    expect((await at('<div style="width:60px;white-space:nowrap;contain:layout">Test input text</div>')).cut).toEqual([]);
  });

  it("takes the body's overflow for the page's only where the viewport does", async () => {
    // the body is 200 px wide and the text 240: past the body's own box, inside the page
    const by = async (css: string) => (await at(`<style>body{width:200px;${css}</style><div style="width:240px;height:9px"><button aria-label="Test input" style="display:block;width:240px;height:9px;border:0"></button></div>`)).cut.map((c) => c.by);
    expect(await by('overflow-x:hidden}')).toEqual([]);
    expect(await by('overflow-x:hidden}html{overflow-x:clip}')).toEqual([40]);
    // containment keeps the body's overflow its own (as Chromium does it)
    for (const css of ['contain:style', 'contain:layout', 'container-type:inline-size', 'content-visibility:auto']) {
      expect([css, await by(`overflow-x:hidden;${css}}`), await by(`overflow-x:hidden}html{${css}}`)]).toEqual([css, [40], [40]]);
    }
    // these clip whatever the overflow, the others don't
    expect([await by('contain:paint}'), await by('content-visibility:auto}'), await by('contain:style}')]).toEqual([[40], [40], []]);
  });

  it('counts what holds content it does not judge', async () => {
    const shadow = `<x-test><template shadowrootmode="open">${CUT}</template></x-test>`;
    expect((await at(shadow)).cut).toEqual([]);
    expect((await at(shadow)).unjudged).toEqual({ ...NONE, shadow: 1 });
    const shape = (style: string, inner = 'Test input') => `<div style="${style}">${inner}</div>`;
    expect((await at(shape('clip-path:inset(1px)', '<p>Test</p><p>input</p>') + shape('mask-image:linear-gradient(#000,#000)'))).unjudged).toEqual({ ...NONE, shape: 2 });
    // neither cut nor whole, also when the element isn't among the boxes that clip the content; one inside another counts once
    const icon = '<button aria-label="Test input" style="position:absolute;left:300px;width:60px;height:9px"></button>';
    const under = await at(`<style>body{overflow-x:hidden}</style>${shape('clip-path:inset(1px)', `${icon}${CUT}${shape('mask-image:linear-gradient(#000,#000)', 'Test input')}`)}`);
    expect([under.cut, under.whole, under.unjudged.shape]).toEqual([[], [], 1]);
    // a control whose label is under one is judged by its box
    const button = `<button style="position:absolute;left:300px;width:60px;height:20px;padding:0;border:0"><span style="clip-path:inset(50%)">Menu</span></button>`;
    expect((await at(`<style>body{overflow-x:hidden}</style>${button}`)).cut.map((c) => [c.kind, c.name])).toEqual([['button', 'Menu']]);
    // a frame, an embedded page; not one that shows nothing (a tracker's), nor one taken out of the page
    const frame = (attributes: string) => `<iframe srcdoc="Test input" ${attributes}></iframe>`;
    expect((await at(frame('') + frame('width="1" height="1" style="border:0"') + frame('style="visibility:hidden"') + frame('inert'))).unjudged).toEqual({ ...NONE, frame: 1 });
    // nothing to judge in them: a decoration, a visually hidden label
    expect((await at(shape('clip-path:inset(1px);height:9px', '') + shape('clip-path:inset(50%);width:1px;height:1px;overflow:hidden'))).unjudged).toEqual(NONE);
  });
});
