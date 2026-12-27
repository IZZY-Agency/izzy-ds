// The text spacing check (WCAG 1.4.12, issue #126) on the IZZY example's real components, in Playwright's Chromium. The
// passing side is the example as it is. Each failing or control page is one of its pages with one CSS change, a test input
// from test/fixtures/web-text-spacing/<Component>.<name>.css, or one change of its HTML. No expectation holds a number that
// a font decides: the amounts are measured in the page (past-edge.ts), and the boxes fit their text whatever its font.
// Slow-tier file: it needs the example installed (`npm ci --prefix examples/izzy/web`) and Chromium.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { chromium, type Browser, type Page } from '@playwright/test';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { RenderConfig } from '../../../src/core/types.js';
import { renderedUnitId } from '../../../src/check/units.js';
import type { RenderPlan, RenderUnit, UnitOutcome } from '../../../src/adapters/web/rendered/plan-file.js';
import type { Running } from '../../../src/adapters/web/rendered/server.js';
import { serveStatic } from '../../../src/adapters/web/rendered/static-server.js';
import { renderUnit } from '../../../src/adapters/web/rendered/suite.js';
import { contentAt, type Known } from '../../../src/adapters/web/rendered/cut-content.js';
import { addTextSpacing, heldSpacing, TEXT_SPACING } from '../../../src/adapters/web/rendered/text-spacing.js';
import { EXAMPLE_STATES as STATES, buildExample, exampleFolder, statePage } from '../../support/example-site.js';
import { past, type Side } from '../../support/past-edge.js';
import { limit } from '../../helpers/limits.js';

vi.setConfig({ testTimeout: limit(30_000), hookTimeout: 180_000 });

const FIXTURES = path.join(import.meta.dirname, '../../fixtures/web-text-spacing');
const config: RenderConfig = { brand: 'izzy', appearance: 'dark', direction: 'ltr', textSize: 'default', locale: 'en' };
const SUBTITLE = 'Everyone has a license. Nobody works differently.';

let browser: Browser;
let server: Running;
let site: string;
let states: { component: string; state: string }[];
beforeAll(async () => {
  site = exampleFolder('izzy-ds-text-spacing-site-');
  await buildExample(site);
  states = readdirSync(path.join(site, STATES)).flatMap((component) => readdirSync(path.join(site, STATES, component)).map((state) => ({ component, state })));
  // the Card's subtitle with one word to a line: how many lines there are is no matter of the font
  statePage(site, 'Card', 'default', 'lines', SUBTITLE, SUBTITLE.replaceAll(' ', '\n'));
  for (const file of readdirSync(FIXTURES)) {
    const [component, name] = file.split('.') as [string, string];
    statePage(site, component, 'lines', name, '</head>', `<style>${readFileSync(path.join(FIXTURES, file), 'utf8')}</style></head>`);
  }
  const variant = (from: string, name: string, find: string, put: string) => statePage(site, 'Card', from, name, find, put);
  const script = (js: string) => `<script>document.fonts.ready.then(() => { const $ = (s) => document.querySelector(s); ${js} });</script></body>`;
  // boxes given the size their text has in the page's own font: one line, the same with an ellipsis, the whole card
  const oneLine = "const t = $('.title'); Object.assign(t.style, { whiteSpace: 'nowrap', overflow: 'hidden', inlineSize: 'max-content' }); t.style.inlineSize = t.getBoundingClientRect().width + 'px';";
  variant('default', 'one-line', '</body>', script(oneLine));
  variant('default', 'ellipsis', '</body>', script(`${oneLine} t.style.textOverflow = 'ellipsis';`));
  variant('default', 'full-card', '</body>', script("const c = $('.card'); c.style.overflow = 'hidden'; c.style.boxSizing = 'border-box'; c.style.paddingBlockEnd = '0'; c.style.blockSize = c.getBoundingClientRect().height + 'px';"));
  // the title on one line that ends 1 px before the page's edge, past a card of a set width whose layout containment
  // keeps it out of what the page scrolls; and in the same card without it, where the page scrolls to what the spacing adds
  const toTheEdge = "const c = $('.card'); c.style.boxSizing = 'border-box'; c.style.inlineSize = c.getBoundingClientRect().width + 'px'; const t = $('.title'); Object.assign(t.style, { whiteSpace: 'nowrap', inlineSize: 'max-content' }); t.style.marginInlineStart = document.documentElement.clientWidth - 1 - t.getBoundingClientRect().right + 'px';";
  variant('default', 'page-edge', '</body>', script(`$('.card').style.contain = 'layout'; ${toTheEdge}`));
  variant('default', 'page-edge-scrolls', '</body>', script(toTheEdge));
  // the same card with an icon button at its end, and with a page in a frame
  variant('full-card', 'control', '</article>', '<button id="icon" aria-label="Test input" style="flex:none;box-sizing:border-box;inline-size:24px;block-size:24px"></button></article>');
  variant('default', 'framed', '</article>', '</article><iframe src="../default/" title="Test input"></iframe>');
  // the box of a set height at 1280 px alone, and as a part of Storybook's own markup in a story that has rendered
  variant('fixed-height', 'at-1280', '.subtitle { white-space: pre; line-height: 1.2; block-size: 8.4em; overflow: hidden; }', '@media (width: 1280px) { .subtitle { white-space: pre; line-height: 1.2; block-size: 8.4em; overflow: hidden; } }');
  variant('fixed-height', 'sb-wrapper', 'class="card"', 'class="card sb-wrapper"');
  variant('sb-wrapper', 'storybook-markup', '</head>', "<script>window.__STORYBOOK_PREVIEW__ = { currentRender: { phase: 'finished' } };</script></head>");
  // room for all the added spacing but what comes after the last letter: nothing of the text is lost
  variant('default', 'last-letter', '</body>', script(`${oneLine} const n = t.textContent.length; const words = t.textContent.split(' ').length - 1; const em = parseFloat(getComputedStyle(t).fontSize); t.style.inlineSize = t.getBoundingClientRect().width + ((n - 1) * 0.12 + words * 0.16) * em + 'px';`));
  // the same two boxes round a title that is mirrored, or whose lines run down: where the blank is can't be told there
  const turned = (css: string, size: 'width' | 'height', room: boolean, less = 0) => script(`const t = $('.title'); t.style.cssText = '${css};white-space:nowrap;overflow:hidden;inline-size:max-content;margin:0 40px'; const n = t.textContent.length; const words = t.textContent.split(' ').length - 1; const em = parseFloat(getComputedStyle(t).fontSize); t.style.inlineSize = t.getBoundingClientRect().${size} + ${room ? '((n - 1) * 0.12 + words * 0.16) * em' : '0'} - ${less} + 'px';`);
  for (const [name, css, size] of [['mirrored', 'transform:scaleX(-1)', 'width'], ['vertical', 'writing-mode:vertical-rl', 'height']] as const) {
    variant('default', name, '</body>', turned(css, size, false));
    variant('default', `${name}-last-letter`, '</body>', turned(css, size, true));
  }
  // the mirrored one twice as large, and a title turned about the page's vertical axis: how large the blank is can't be told
  variant('mirrored-last-letter', 'mirrored-zoomed', '</body>', script("$('.card').style.zoom = '2';"));
  variant('default', 'turned-deep', '</body>', turned('transform:rotateY(180deg)', 'width', false));
  // a title of 40 px whose lines run down, in a line box lower than its letters: with the spacing it is too short by the blank
  // and 4 px more, less than a quarter of a letter in all, or it is long enough
  const down = 'writing-mode:vertical-rl;font-size:40px;line-height:1';
  variant('default', 'vertical-end', '</body>', turned(down, 'height', true, 4));
  variant('default', 'vertical-tight', '</body>', turned(down, 'height', true, -6));
  // the title's own spacing with !important: none between words in a layer of the name this kit's once had, and in its style attribute
  variant('one-line', 'same-layer', '</head>', '<style>@layer izzy-ds-text-spacing { body .card .title { word-spacing: 0 !important; } }</style></head>');
  const insists = (what: string, css: string) => script(`$('${what}').style.cssText = '${css}'; ${oneLine}`);
  variant('default', 'insists', '</body>', insists('.title', 'line-height: 1 !important; letter-spacing: 0 !important; word-spacing: 0 !important'));
  variant('default', 'insists-on-more', '</body>', insists('.title', 'line-height: 3 !important; letter-spacing: 1em !important; word-spacing: 1em !important'));
  variant('full-card', 'insists-on-margin', '</body>', script("$('.subtitle').style.setProperty('margin-block-end', '0', 'important');"));
  // a paragraph without a text that keeps its own margin, and one that isn't shown
  variant('default', 'insists-without-text', '</article>', '<p style="block-size:8px;margin:0 !important"><img alt="" src="data:,"></p><p style="display:none;margin:0 !important">Test input</p></article>');
  // a title whose letter spacing is a length and a share of the font size, more than the least there is
  variant('default', 'mixed-spacing', '</body>', script(`$('.title').style.letterSpacing = 'calc(10px + 10%)'; ${oneLine}`));
  // the title's box shows 90 px more than it holds: the letters that no longer fit may be seen
  variant('default', 'clip-margin', '</body>', script(`${oneLine} t.style.overflow = 'clip'; t.style.overflowClipMargin = '90px';`));
  // the page's own rule for the line height has an id and !important; a policy that lets no other style sheet in
  variant('important', 'important-id', 'class="card"', 'id="test-input" class="card"');
  variant('fixed-height', 'policy', '</head>', '<meta http-equiv="Content-Security-Policy" content="style-src \'none\'"></head>');
  // a renderer that throws, a script that moves the text without end: from the start, and once the spacing is there
  variant('default', 'broken', '</body>', "<script>document.body.replaceChildren(); throw new Error('test input: the renderer failed');</script></body>");
  const moves = "let n = 0; setInterval(() => { $('.card').prepend(document.createElement('h2')); }, 40);";
  variant('default', 'moves-on', '</body>', script(moves));
  const spaced = (js: string) => script(`const wait = setInterval(() => { if (parseFloat(getComputedStyle($('.title')).wordSpacing) === 0) return; clearInterval(wait); ${js} }, 5);`);
  variant('fixed-height', 'moves-on-spaced', '</body>', spaced("let n = 0; setInterval(() => { n += 7; $('.subtitle').style.blockSize = 20 + (n % 60) + 'px'; }, 40);"));
  variant('default', 'throws-spaced', '</body>', spaced("throw new Error('test input: failed when spaced');"));
  // a page that counts wrongly once the spacing is there: less than nothing is cut off
  variant('one-line', 'odd-numbers', '</body>', spaced('Math.round = () => -4;'));
  // a text that comes only with the spacing, in a box too small for it
  variant('default', 'comes-spaced', '</body>', spaced("$('.card').insertAdjacentHTML('beforeend', '<div style=\"inline-size:9px;overflow:hidden;white-space:nowrap\">Test input</div>');"));
  // a title that keeps a spacing of its own, and is closed to 1 px before the page rests
  variant('default', 'closes-late', '</body>', script("const t = $('.title'); t.style.cssText = 'overflow:hidden;line-height:1 !important'; setTimeout(() => { t.style.blockSize = '1px'; }, 90);"));
  // a page without a text or a control until the spacing is there, and then with one that keeps a spacing of its own
  variant('default', 'comes-alone', '</body>', "<script>document.body.replaceChildren(); const wait = setInterval(() => { if (parseFloat(getComputedStyle(document.body).wordSpacing) === 0) return; clearInterval(wait); document.body.innerHTML = '<div style=\"inline-size:9px;overflow:hidden;white-space:nowrap;letter-spacing:0 !important\">Test input</div>'; }, 5);</script></body>");
  // the card twice, and with the spacing the second before the first: the title of the second is cut off as it is, the one
  // of the first is whole, in a box with room or in one its line just fits
  const twice = "const first = $('.card'); const second = first.cloneNode(true); first.after(second); first.querySelector('.title').id = 'fits'; Object.assign(second.querySelector('.title').style, { inlineSize: '3em', whiteSpace: 'nowrap', overflow: 'hidden' });";
  const once = (js: string) => `const wait = setInterval(() => { if (parseFloat(getComputedStyle($('.title')).wordSpacing) === 0) return; clearInterval(wait); ${js} }, 5);`;
  variant('default', 'swaps', '</body>', script(`${twice} ${once('second.after(first);')}`));
  variant('default', 'swaps-cut', '</body>', script(`${oneLine} ${twice} ${once('second.after(first);')}`));
  // the number's line grows and leaves no room for the subtitle, which was whole
  variant('default', 'squeezed', '</head>', '<style>body .card.card { block-size: 52px; gap: 0; padding: 0; border: 0; } body .card .num { flex: none; font-size: 40px; line-height: 1; } body .card .title, body .card .link { display: none; } body .card .subtitle { flex: 1; min-block-size: 0; overflow: hidden; font-size: 8px; line-height: 1.5; white-space: nowrap; }</style></head>');
  // what the page does to the card once the spacing is there: the card or its button without a box; a text removed, hidden, split
  variant('default', 'vanishes', '</body>', spaced("$('.card').style.display = 'none';"));
  const icon = '<button id="icon" aria-label="Test input"></button></article>';
  variant('default', 'icon', '</article>', icon);
  variant('icon', 'icon-vanishes', '</body>', spaced("$('#icon').style.display = 'none';"));
  variant('icon', 'icon-labelled', '</body>', spaced("$('#icon').textContent = 'Test input';"));
  variant('default', 'removed', '</body>', spaced("$('.title').remove();"));
  variant('default', 'veiled', '</body>', spaced("$('.title').style.visibility = 'hidden'; $('.subtitle').style.opacity = '0';"));
  variant('default', 'retexted', '</body>', spaced("$('.title').append('Test input');"));
  // a title that gets more texts while the page is measured the first time, and then a box they just fit
  variant('default', 'late', '</body>', script(`for (let i = 1; i <= 10; i += 1) setTimeout(() => { $('.title').append(' Test'); }, 50 * i); setTimeout(() => { ${oneLine} }, 510);`));
  // a title of two lines, each a text of its own: the first is cut off as it is, the second just fits
  variant('default', 'two-texts', '</body>', script(`${oneLine} t.prepend('Test input that is longer than the box', document.createElement('br'));`));
  // the same two texts, which trade their places with the spacing; and two in a box one line high, where the one in view does
  const trade = "const [a, b] = [t.firstChild, t.lastChild]; t.prepend(b); t.append(a);";
  variant('default', 'texts-trade', '</body>', script(`${oneLine} t.prepend('Test input that is longer than the box', document.createElement('br')); ${once(trade)}`));
  variant('default', 'texts-trade-lines', '</body>', script(`const t = $('.title'); Object.assign(t.style, { whiteSpace: 'nowrap', overflow: 'hidden', lineHeight: '1.5', blockSize: '1.5em' }); t.append(document.createElement('br'), 'Test input'); ${once(trade)}`));
  // a title with room to spare that gets a second text, too long for it; one whose text is written anew, or emptied
  variant('default', 'text-added', '</body>', spaced("const t = $('.title'); t.style.cssText = 'white-space:nowrap;overflow:hidden;flex:none;inline-size:40em'; t.append(' Test input'.repeat(40));"));
  variant('default', 'rewritten', '</body>', spaced("$('.title').innerHTML = 'Corporate AI Training';"));
  variant('default', 'emptied', '</body>', spaced("$('.title').firstChild.data = '';"));
  // one more text without a box all the time, once the spacing is there
  variant('default', 'vanishes-on', '</body>', script(`for (let i = 0; i < 200; i += 1) $('.card').insertAdjacentHTML('beforeend', '<i>Test input</i>'); ${once("let n = 0; setInterval(() => { const i = document.querySelectorAll('i')[n]; n += 1; if (i) i.style.display = 'none'; }, 40);")}`));
  // an empty box that makes the page scroll farther without end: nothing is cut off by it
  variant('default', 'scrolls-on', '</body>', script("const box = document.createElement('div'); box.ariaHidden = 'true'; box.style.blockSize = '1px'; document.body.append(box); let n = 2000; setInterval(() => { n += 40; box.style.inlineSize = n + 'px'; }, 40);"));
  // what the check doesn't look into
  variant('default', 'shadow', '</article>', '</article><x-test><template shadowrootmode="open">Test input</template></x-test>');
  variant('default', 'rtl-body', '</head>', '<style>body { direction: rtl; }</style></head>');
  variant('default', 'rtl-spaced', '</body>', spaced("document.body.style.direction = 'rtl';"));
  variant('default', 'rtl-html-spaced', '</body>', spaced("document.documentElement.style.direction = 'rtl';"));
  variant('default', 'huge', '</body>', "<script>for (let i = 0; i < 20001; i += 1) document.body.append(document.createElement('i'));</script></body>");
  server = await serveStatic(site);
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser?.close();
  await server?.stop();
});

const urlOf = (component: string, state: string) => `${server.url}/${STATES}/${component}/${state}/?brand=izzy&theme=dark&dir=ltr`;
async function spacingAt(component: string, state: string, more: Partial<RenderUnit> = {}): Promise<UnitOutcome> {
  const unit: RenderUnit = { id: renderedUnitId('web', component, state, config, 'text-spacing'), component, state, config, url: urlOf(component, state), checks: ['text-spacing'], screenshot: '', ...more };
  const plan: RenderPlan = { v: 1, root: site, results: 'results', a11yTags: [], units: [unit] };
  return renderUnit(browser, unit, plan, { timeout: 0, snapshotPath: () => path.join(site, 'unused.png') }, false, Date.now());
}
/** What the added spacing cuts off, by a flat style sheet of the test's own. */
async function cutBySpacing(state: string, what: string, side: Side, edge: string | null, text = true): Promise<unknown> {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, colorScheme: 'dark', reducedMotion: 'reduce' });
  try {
    await page.goto(urlOf('Card', state));
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    await page.addStyleTag({ content: '* { line-height: 1.5 !important; letter-spacing: 0.12em !important; word-spacing: 0.16em !important; } p { margin-bottom: 2em !important; }' });
    return await past(page, what, side, edge, text);
  } finally {
    await page.close();
  }
}
const CARD = 'body > div:nth-of-type(1) > article:nth-of-type(1)';

describe.concurrent('the text spacing check on the example', () => {
  it('passes every state of every component as it is', async () => {
    expect(states.length).toBe(15);
    const all = await Promise.all(states.map(async (s) => [s, await spacingAt(s.component, s.state)] as const));
    for (const [s, o] of all) expect([s, o.error, o.textSpacing, o.textSpacingNotes]).toEqual([s, undefined, [], undefined]);
  });

  it('fails a text whose lines no longer fit a box of a set height', async () => {
    expect((await spacingAt('Card', 'fixed-height')).textSpacing).toEqual([{ element: `${CARD} > p:nth-of-type(1)`, by: await cutBySpacing('fixed-height', '.subtitle', 'bottom', '.subtitle'), text: SUBTITLE }]);
  });

  it.each(['one-line', 'ellipsis'])('fails a text whose letters and words no longer fit a box of a set width: %s', async (state) => {
    expect((await spacingAt('Card', state)).textSpacing).toEqual([{ element: `${CARD} > h2:nth-of-type(1)`, by: await cutBySpacing(state, '.title', 'right', '.title'), text: 'Corporate AI Training' }]);
  });

  it("fails a text that the spacing puts past the page's edge where layout containment keeps the page from scrolling to it", async () => {
    expect((await spacingAt('Card', 'page-edge')).textSpacing).toEqual([{ element: `${CARD} > h2:nth-of-type(1)`, by: await cutBySpacing('page-edge', '.title', 'right', null), text: 'Corporate AI Training' }]);
    const scrolls = await spacingAt('Card', 'page-edge-scrolls');
    expect([scrolls.error, scrolls.textSpacing, scrolls.textSpacingNotes]).toEqual([undefined, [], undefined]);
  });

  it('is not kept out by a layer of the page, whatever its name', async () => {
    expect((await spacingAt('Card', 'same-layer')).textSpacing).toEqual([{ element: `${CARD} > h2:nth-of-type(1)`, by: await cutBySpacing('one-line', '.title', 'right', '.title'), text: 'Corporate AI Training' }]);
  });

  it.each([['mirrored', 'left'], ['vertical', 'bottom']] as const)('fails a text whose letters no longer fit, where it is %s', async (state, side) => {
    expect((await spacingAt('Card', state)).textSpacing).toEqual([{ element: `${CARD} > h2:nth-of-type(1)`, by: await cutBySpacing(state, '.title', side, '.title'), text: 'Corporate AI Training' }]);
  });

  it('fails a letter cut at the end of a line that runs down, by whatever counts at the end of any line, and no column for a tight line box', async () => {
    expect((await spacingAt('Card', 'vertical-end')).textSpacing).toEqual([{ element: `${CARD} > h2:nth-of-type(1)`, by: await cutBySpacing('vertical-end', '.title', 'bottom', '.title'), text: 'Corporate AI Training' }]);
    const tight = await spacingAt('Card', 'vertical-tight');
    expect([tight.error, tight.textSpacing, tight.textSpacingNotes]).toEqual([undefined, [], undefined]);
  });

  it('fails what the space after a paragraph pushes out of a box of a set height', async () => {
    expect((await spacingAt('Card', 'full-card')).textSpacing).toEqual([{ element: `${CARD} > a:nth-of-type(1)`, by: await cutBySpacing('full-card', '.link', 'bottom', '.card'), text: 'VIEW DETAILS' }]);
  });

  it('fails a control that draws no text, by its box, when the text above pushes it out', async () => {
    expect((await spacingAt('Card', 'control')).textSpacing).toEqual([
      { element: `${CARD} > button:nth-of-type(1)`, by: await cutBySpacing('control', '#icon', 'bottom', '.card', false), text: 'Test input' },
    ]);
  });

  it('knows a text again where the page puts it elsewhere with the spacing: one that was cut off already, one that is now', async () => {
    expect(await spacingAt('Card', 'swaps')).toMatchObject({ textSpacing: [] });
    const second = `${CARD.replace(/1\)$/, '2)')} > h2:nth-of-type(1)`;
    expect((await spacingAt('Card', 'swaps-cut')).textSpacing).toEqual([{ element: second, by: await cutBySpacing('swaps-cut', '#fits', 'right', '#fits'), text: 'Corporate AI Training' }]);
  });

  it('compares with the page as it was at rest, not with what it had while it loaded', async () => {
    const o = await spacingAt('Card', 'late');
    // how much is cut is not the point here: the last text loses the most
    expect([o.textSpacing, o.textSpacingNotes]).toEqual([[{ element: `${CARD} > h2:nth-of-type(1)`, by: expect.any(Number), text: 'Test' }], undefined]);
  });

  it('tells two texts of one element apart', async () => {
    expect((await spacingAt('Card', 'two-texts')).textSpacing).toEqual([{ element: `${CARD} > h2:nth-of-type(1)`, by: await cutBySpacing('one-line', '.title', 'right', '.title'), text: 'Corporate AI Training' }]);
  });

  it('tells a text by itself, wherever its element puts it among its texts', async () => {
    const title = `${CARD} > h2:nth-of-type(1)`;
    expect((await spacingAt('Card', 'texts-trade')).textSpacing).toEqual([{ element: title, by: await cutBySpacing('one-line', '.title', 'right', '.title'), text: 'Corporate AI Training' }]);
    const o = await spacingAt('Card', 'texts-trade-lines');
    expect([o.textSpacing, o.textSpacingNotes]).toEqual([[{ element: title, by: await cutBySpacing('texts-trade-lines', '.title', 'bottom', '.title'), text: 'Corporate AI Training' }], undefined]);
  });

  it.each([
    ['squeezed', `${CARD} > p:nth-of-type(1)`, SUBTITLE], ['vanishes', CARD, '001'], ['icon-vanishes', `${CARD} > button:nth-of-type(1)`, 'Test input'],
  ])('fails what is whole and has nothing in view once the spacing is there: %s', async (state, element, text) => {
    const o = await spacingAt('Card', state);
    expect([o.textSpacing, o.textSpacingNotes]).toEqual([[{ element, by: null, text }], undefined]);
  });

  it('judges the page at the width of the other checks', async () => {
    expect((await spacingAt('Card', 'at-1280')).textSpacing).toHaveLength(1);
  });

  it("leaves Storybook's own markup out, in a story alone", async () => {
    const story = await spacingAt('Card', 'storybook-markup', { gallery: 'storybook' });
    expect([story.error, story.textSpacing]).toEqual([undefined, []]);
    expect((await spacingAt('Card', 'storybook-markup')).textSpacing).toHaveLength(1);
  });

  it.each(['important', 'important-id', 'policy'])("is not kept out by the page's own rules or policy: %s", async (state) => {
    expect((await spacingAt('Card', state)).textSpacing).toEqual((await spacingAt('Card', 'fixed-height')).textSpacing);
    expect((await spacingAt('Card', state)).textSpacing).toHaveLength(1);
  });

  it('keeps a line height above the minimum: the text below a line that grows is cut, where lowering it would make room', async () => {
    // the test's own flat sheet lowers it, and the text fits
    await expect(cutBySpacing('kept', '.subtitle', 'bottom', '.card')).rejects.toThrow('.subtitle is not past the bottom edge');
    expect((await spacingAt('Card', 'kept')).textSpacing).toEqual([{ element: `${CARD} > p:nth-of-type(1)`, by: expect.any(Number), text: SUBTITLE }]);
  });

  it.each([
    'scrolls', 'scrolls-on', 'grows', // nothing is lost
    'clamped', // cut off without the spacing too
    'hidden-label', // hidden visually on purpose
    'last-letter', // only the space after the last letter is past the edge
  ])('passes %s', async (state) => {
    const o = await spacingAt('Card', state);
    expect([o.error, o.textSpacing]).toEqual([undefined, []]);
  });
});

describe.concurrent('a page the text spacing check cannot judge is an error, never a pass', () => {
  it.each([
    ['broken', /^the page threw an error, so nothing was checked: test input: the renderer failed/],
    ['throws-spaced', /^the page threw an error, so nothing was checked: test input: failed when spaced/],
    ['moves-on', /^the layout did not settle before the text spacing was added: two measurements 100 ms apart still differ after 3 s, so nothing was checked; the first difference is /],
    ['moves-on-spaced', /^the layout did not settle with the text spacing added: two measurements 100 ms apart still differ after 3 s, so nothing was checked; the first difference is /],
    ['vanishes-on', /^the layout did not settle with the text spacing added: .* the first difference is .* > i:nth-of-type\(\d+\): not cut off, then nowhere in view$/],
    ['odd-numbers', /^the page's answer to the text spacing measurement can't be read, so nothing was checked: cut\.0\.by: /],
    ['rtl-body', /^the page runs right to left by its CSS/],
    ['rtl-spaced', /^the page runs right to left by its CSS/], ['rtl-html-spaced', /^the page runs right to left by its CSS/],
    ['huge', /^the page has more than 20000 elements, more than the text spacing check measures, so nothing was checked$/],
  ])('%s', async (state, error) => {
    const o = await spacingAt('Card', state);
    expect([o.textSpacing, o.error]).toEqual([undefined, expect.stringMatching(error)]);
  });
});

describe.concurrent('what the text spacing check does not judge', () => {
  it.each([
    ['text-added', '1 element with content that is there only with the spacing, and cut off'],
    ['rewritten', '1 element whose content is not in the page any more with the spacing'],
    ['emptied', '1 element whose content is not in the page any more with the spacing'],
    ['shadow', 'content in a shadow root (1 on this page)'],
    ['framed', 'content in a frame (1 on this page)'],
    ['comes-spaced', '1 element with content that is there only with the spacing, and cut off'],
    ['comes-alone', '1 element with content that is there only with the spacing, and cut off'],
    ['mirrored-last-letter', 'text in a mirrored, turned or vertical box, cut off by no more than its letter spacing (1 on this page)'],
    ['vertical-last-letter', 'text in a mirrored, turned or vertical box, cut off by no more than its letter spacing (1 on this page)'],
    ['mirrored-zoomed', 'letter-spaced text cut off in a box that is turned in three dimensions, or zoomed and mirrored, turned or vertical (1 on this page)'],
    ['turned-deep', 'letter-spaced text cut off in a box that is turned in three dimensions, or zoomed and mirrored, turned or vertical (1 on this page)'],
    ['insists', '1 element whose own line-height kept the spacing out, 1 element whose own letter-spacing kept the spacing out, 1 element whose own word-spacing kept the spacing out'],
    ['insists-without-text', '1 element whose own margin-block-end kept the spacing out'],
    ['mixed-spacing', "1 element whose letter-spacing can't be told"],
    ['clip-margin', "content in a box with an overflow-clip-margin, whose clip edge can't be told (1 on this page)"],
    ['removed', '1 element whose content is not in the page any more with the spacing'],
    ['veiled', '2 elements that the page hides with the spacing'],
  ])('is said in a note, and changes no outcome: %s', async (state, says) => {
    const o = await spacingAt('Card', state);
    expect([o.error, o.textSpacing, o.textSpacingNotes]).toEqual([undefined, [], [`not judged for being cut off by text spacing: ${says}`]]);
  });

  it('is nothing where the page insists on more than the spacing', async () => {
    const o = await spacingAt('Card', 'insists-on-more');
    expect([o.error, o.textSpacing, o.textSpacingNotes]).toEqual([undefined, [], undefined]);
  });

  it('names the space after a paragraph that the page keeps out', async () => {
    // the rest of the card is judged, and its link is still pushed out by the lines above
    const o = await spacingAt('Card', 'insists-on-margin');
    expect([o.error, o.textSpacingNotes]).toEqual([undefined, ['not judged for being cut off by text spacing: 1 element whose own margin-block-end kept the spacing out']]);
  });

  it.each([['a control gets a label with the spacing', 'icon-labelled'], ['an element gets one more text with the spacing', 'retexted'], ['a text without the spacing was closed before the page was at rest', 'closes-late']])('is nothing where %s', async (_what, state) => {
    const o = await spacingAt('Card', state);
    expect([o.error, o.textSpacing, o.textSpacingNotes]).toEqual([undefined, [], undefined]);
  });
});

describe.concurrent('addTextSpacing', () => {
  // Test inputs: minimal pages for the values alone.
  const on = async <T>(html: string, use: (page: Page) => Promise<T>): Promise<T> => {
    const page = await browser.newPage();
    try {
      await page.setContent(`<!doctype html><title>Test input</title>${html}`);
      return await use(page);
    } finally {
      await page.close();
    }
  };
  const valuesOf = (page: Page) => page.evaluate(() => Object.fromEntries([...document.querySelectorAll('[id]')].map((el) => {
    const s = getComputedStyle(el);
    return [el.id, [s.lineHeight, s.letterSpacing, s.wordSpacing, s.marginBlockEnd]];
  })));
  const values = (html: string) => on(html, async (page) => {
    await page.evaluate(addTextSpacing, TEXT_SPACING);
    return valuesOf(page);
  });

  it('gives each text the four values of WCAG 1.4.12, by its own font size', async () => {
    expect(await values('<div id="a" style="font-size:10px"><p id="b">Test</p><span id="c" style="font-size:20px">input</span></div>')).toEqual({
      a: ['15px', '1.2px', '1.6px', '0px'], b: ['15px', '1.2px', '1.6px', '20px'], c: ['30px', '2.4px', '3.2px', '0px'],
    });
  });

  it('keeps each value that is higher already, the others not, and what an element inherits is judged by its own font size', async () => {
    expect(await values('<style>div{font-size:10px}</style><div id="a" style="line-height:3">Test</div><div id="b" style="letter-spacing:2px"><b id="c" style="font-size:20px">x</b></div><div id="d" style="word-spacing:5px"></div><p id="e" style="font-size:10px;margin-bottom:50px"></p><div id="f" style="letter-spacing:50%;word-spacing:10%"></div>')).toEqual({
      a: ['30px', '1.2px', '1.6px', '0px'], b: ['15px', '2px', '1.6px', '0px'], c: ['30px', '2.4px', '3.2px', '0px'],
      d: ['15px', '1.2px', '5px', '0px'], e: ['15px', '1.2px', '1.6px', '50px'], f: ['15px', '50%', '1.6px', '0px'],
    });
  });

  it('keeps a value that is no one length as it is', async () => {
    expect(await values('<p id="a" style="font-size:10px;letter-spacing:calc(9px + 10%);word-spacing:calc(9px + 10%)">Test</p>')).toEqual({ a: ['15px', 'calc(10% + 9px)', 'calc(10% + 9px)', '20px'] });
  });

  it('marks no element but those with a higher value of their own', async () => {
    const marked = await on('<div style="margin-bottom:90px">Test</div><p style="margin-bottom:90px">input</p>', async (page) => {
      await page.evaluate(addTextSpacing, TEXT_SPACING);
      return page.evaluate(() => [...document.querySelectorAll('[data-izzy-ds-text-spacing]')].map((el) => el.localName));
    });
    expect(marked).toEqual(['p']);
  });

  it('prepares as many elements as the check measures, and no more', async () => {
    const add = (n: number) => on(`<div>${'<i style="line-height:2">x</i>'.repeat(n - 1)}</div>`, async (page) => {
      await page.evaluate(addTextSpacing, TEXT_SPACING);
      return page.evaluate(() => [document.querySelectorAll('i').length, document.querySelectorAll('i[data-izzy-ds-text-spacing="1"]').length]);
    });
    expect(await add(20_000)).toEqual([19_999, 19_999]);
    await expect(add(20_001)).rejects.toThrow(/the page has more than 20000 elements, more than the text spacing check measures, so nothing was checked/);
  });

  it('is an error where the page keeps the style sheet out', async () => {
    await on('<meta http-equiv="Content-Security-Policy" content="style-src \'none\'"><p>Test input</p>', async (page) => {
      await expect(page.evaluate(addTextSpacing, TEXT_SPACING)).rejects.toThrow(/the page let no style sheet in, so the text spacing could not be added/);
    });
  });

  it('is read back for the texts that were met, by the size of each and as what the page kept out', async () => {
    const held = await on('<p id="a" style="font-size:13.33px">Test</p><p style="margin-block-end:1px !important">Test <b>input</b></p><div style="line-height:normal !important;letter-spacing:.11em !important;word-spacing:15% !important;margin:0 !important">Test</div><p style="font-size:10px">Test <b style="font-size:40px">input</b></p>', async (page) => {
      const known = await page.evaluateHandle((): Known => new Map());
      await page.evaluate(contentAt, { known, first: true });
      await page.evaluate(addTextSpacing, TEXT_SPACING);
      return page.evaluate(heldSpacing, { least: TEXT_SPACING, known });
    });
    expect(held.paragraphs).toEqual({ kept: 1, unread: 0 }); // one paragraph, of two texts
    expect(held.texts.map((h) => [h.key, h.property, h.how])).toEqual([
      ['2#3', 'margin-block-end', 'kept'], ['4#5', 'margin-block-end', 'kept'], ['6#7', 'line-height', 'kept'], ['6#7', 'letter-spacing', 'kept'], ['6#7', 'word-spacing', 'kept'],
    ]);
  });

  it('is read back for the texts that were met, in the page\'s own words where it is no one length', async () => {
    const held = await on('<p id="a" style="letter-spacing:calc(9px + 10%);word-spacing:calc(9px + 10%)">Test<input></p><p>input</p><input style="letter-spacing:calc(9px + 10%)">', async (page) => {
      const known = await page.evaluateHandle((): Known => new Map());
      await page.evaluate(contentAt, { known, first: true });
      await page.evaluate(addTextSpacing, TEXT_SPACING);
      return page.evaluate(heldSpacing, { least: TEXT_SPACING, known });
    });
    expect(held).toEqual({ texts: [{ key: '0#1', property: 'letter-spacing', how: 'unread' }, { key: '0#1', property: 'word-spacing', how: 'unread' }], paragraphs: { kept: 0, unread: 0 } });
  });
});
