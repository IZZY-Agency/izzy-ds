// The page walk behind web/reflow and web/text-spacing fails nothing for what is an artefact of its own reading (issue #306):
// a name of the page that stands in for a property, an absolute box with a zoom of its own, a page or a region that a script
// has scrolled. Each has a twin that is cut in the same shape and still fails. In Playwright's Chromium, on minimal pages
// 320 px wide: test inputs, for what the example has no component for. What is judged is mostly a button of a set width, so
// that no amount here depends on the machine's fonts.
// Slow-tier file: it needs Chromium.
import { chromium, type Browser, type Page } from '@playwright/test';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { limit } from '../../helpers/limits.js';
import { contentAt, readPageContent, type Known, type PageContent } from '../../../src/adapters/web/rendered/cut-content.js';
import { addTextSpacing, heldSpacing, TEXT_SPACING, textSpacingFaults } from '../../../src/adapters/web/rendered/text-spacing.js';

vi.setConfig({ testTimeout: limit(30_000), hookTimeout: limit(60_000) });

let browser: Browser;
beforeAll(async () => { browser = await chromium.launch(); });
afterAll(async () => { await browser?.close(); });

const on = async <T>(body: string, use: (page: Page) => Promise<T>): Promise<T> => {
  const page = await browser.newPage({ viewport: { width: 320, height: 256 } });
  try {
    await page.setContent(`<!doctype html><title>Test input</title><style>body{margin:0;font:16px/1 sans-serif}</style>${body}`);
    return await use(page);
  } finally {
    await page.close();
  }
};
const at = (body: string): Promise<PageContent> => on(body, async (page) => readPageContent(await page.evaluate(contentAt, {}), 'reflow'));
const verdicts = (c: PageContent): (string | number)[] => [...c.whole.map(() => 'whole'), ...c.unsure.map((i) => i.why), ...c.cut.map((i) => i.by)];
/** What is said of the one button: 'whole', why it isn't judged, or by how many px it is cut. */
const said = async (body: string): Promise<string | number> => {
  const all = verdicts(await at(body));
  expect(all, body).toHaveLength(1);
  return all[0]!;
};
const button = (width: number, css = '') => `<button type="button" aria-label="Test input" style="display:block;box-sizing:border-box;border:0;padding:0;width:${width}px;height:9px;${css}"></button>`;
const box = (css: string, inner: string) => `<div style="${css}">${inner}</div>`;

describe.concurrent('a name of the page stands in for no property', () => {
  // every property and method the walk reads of an element that can hold a named field
  const READ = ['scrollLeft', 'scrollTop', 'scrollWidth', 'clientWidth', 'offsetWidth', 'offsetHeight', 'offsetParent', 'currentCSSZoom', 'getBoundingClientRect', 'getClientRects', 'parentElement', 'children', 'childNodes',
    'nodeType', 'localName', 'id', 'shadowRoot', 'matches', 'getAttribute', 'checkVisibility', 'querySelectorAll', 'textContent', 'isConnected', 'getElementsByTagName'];
  const form = (field: string, css: string, inner: string) => `<form style="${css}"><input type="hidden" name="${field}">${inner}</form>`;

  it.each(READ)('a field named %s: what its form scrolls to is whole, and what the form hides is cut', async (field) => {
    expect([await said(form(field, 'width:200px;overflow:auto', button(250))), await said(form(field, 'width:200px;overflow:hidden', button(250)))]).toEqual(['whole', 50]);
  });

  it.each(READ)('a field named %s, of the form that is itself what is judged, or that a script scrolled', async (field) => {
    const c = await at(box('width:50px;overflow:hidden', form(field, 'width:90px', 'Test<b style="display:block;width:90px;overflow:hidden">input</b>').replace('<form', '<form tabindex="0" id="f"')));
    expect([c.cut, c.whole.map((i) => [i.id, i.name, i.kind, i.place])]).toEqual([[], [['f', 'Test', 'form', 'body > div:nth-of-type(1) > form:nth-of-type(1)#1'], ['', 'input', 'b', 'body > div:nth-of-type(1) > form:nth-of-type(1) > b:nth-of-type(1)#0']]]);
    const scrolled = (left: number) => said(`${form(field, 'width:200px;overflow:auto', box('width:900px', button(50, `margin-left:${left}px`)))}<script>Element.prototype.scrollTo.call(document.querySelector('form'), 90, 0)</script>`);
    expect([await scrolled(0), await scrolled(-20)]).toEqual(['whole', 20]);
  });

  it.each(READ)('a field named %s, of an empty form that takes the focus: it is a control with a name', async (field) => {
    const empty = form(field, 'width:90px;height:9px', '').replace('<form', '<form tabindex="0" id="f" aria-label="Test input"');
    const { cut } = await at(box('width:50px;overflow:hidden', empty));
    expect(cut.map((i) => [i.id, i.kind, i.name, i.by, i.element])).toEqual([['f', 'form', 'Test input', 40, 'body > div:nth-of-type(1) > form:nth-of-type(1)']]);
  });

  it('nor for the box that an absolute form is placed in, or that a form is', async () => {
    const [holds, hides] = ['transform:translateX(0);', 'width:100px;height:40px;overflow:hidden;'];
    for (const field of ['currentCSSZoom', 'offsetParent']) {
      expect([field, await said(box(holds + hides, form(field, 'position:absolute', button(180)))), await said(form(field, holds + hides, box('position:absolute', button(180))))]).toEqual([field, 80, 80]);
    }
  });

  it('a list named labels gives its form no label', async () => {
    const { whole } = await at('<form tabindex="0" style="height:9px"><span style="position:absolute;width:1px;height:1px;overflow:hidden">Test</span><select name="labels" hidden><option>input</option></select></form>');
    expect(whole.map((i) => i.name)).toEqual(['Testinput']); // its text, as for any other control
  });

  it.each(['body', 'documentElement', 'createRange', 'getElementById'])('an element named %s: the whole page is measured, and what is cut beside it fails', async (name) => {
    for (const named of [`<form name="${name}">${button(20)}</form>`, `<img name="${name}" alt="" style="width:9px;height:9px">${button(20)}`]) {
      const c = await at(`${named}<div style="width:50px;overflow:hidden"><p style="margin:0;width:200px">x</p><button aria-labelledby="l" style="display:block;border:0;padding:0;width:90px;height:9px"></button></div><i id="l" hidden>Test input</i>`);
      expect([named, c.cut.map((i) => [i.name, i.by]), c.whole.length]).toEqual([named, [['Test input', 40]], 2]);
    }
  });

  it('nor does what a script defines on an element, or in the class of its own element', async () => {
    const own = (css: string) => `<script>customElements.define('test-input', class extends HTMLElement { get scrollLeft() { return 'x'; } get offsetWidth() { return 0; } get children() { return null; } get parentElement() { return this; } get offsetParent() { return null; } matches() { return true; } getBoundingClientRect() { return null; } })</script><test-input style="display:block;width:200px;${css}">${button(250)}</test-input>`;
    const defined = (css: string) => `${box(`width:200px;${css}`, button(250))}<script>for (const name of ['scrollLeft', 'offsetWidth', 'getBoundingClientRect', 'parentElement', 'children', 'matches']) Object.defineProperty(document.querySelector('div'), name, { value: null })</script>`;
    for (const page of [own, defined]) expect([await said(page('overflow:auto')), await said(page('overflow:hidden'))]).toEqual(['whole', 50]);
  });

  it('nor does anything a script defines on any node, a text, <html> and <body> too: the measurement is the same to the last item', async () => {
    const region = (css: string, inner: string) => box(`overflow:auto;width:200px;height:40px;${css}`, inner);
    const pages = [
      box('width:50px;overflow:hidden', `<button data-testid="t" style="display:block;border:0;padding:0;width:90px;height:9px"><img alt="Test" style="width:9px;height:9px"></button><a href="#" style="display:block;width:90px;height:9px"><i aria-label="input"></i></a>`),
      region('', box('contain:layout', button(300)) + box('height:400px', '')) + '<script>document.querySelector("div").scrollTop = 9</script>',
      box('position:relative', `<table style="border-spacing:0;table-layout:fixed;width:50px"><td style="padding:0;overflow:hidden">${box('', box('position:absolute;zoom:2;width:25px', button(80)))}</td></table>`),
      box('scale:2;transform-origin:0 0;width:60px;overflow:hidden', '<p style="margin:0;white-space:pre;letter-spacing:9px;width:max-content">Test  input </p>'),
      box('white-space:nowrap;width:300px', `Test input ${'text '.repeat(20)}`),
      box('contain:layout', button(400)) + '<span></span><script>document.querySelector("span").attachShadow({ mode: "open" })</script>',
    ];
    for (const body of pages) {
      await on(body, async (page) => {
        const measure = async () => {
          const known = await page.evaluateHandle(() => new Map() as Known);
          const first = readPageContent(await page.evaluate(contentAt, { known, first: true }), 'text spacing');
          await page.evaluate(() => { (document.querySelector('div') as HTMLElement).style.display = 'none'; });
          const second = readPageContent(await page.evaluate(contentAt, { known }), 'text spacing');
          await page.evaluate(() => { (document.querySelector('div') as HTMLElement).style.display = ''; });
          return [first, second];
        };
        const plain = await measure();
        expect(plain[0]!.cut.length + plain[0]!.whole.length, body).toBeGreaterThan(0);
        expect(plain[0]!.unjudged.shadow).toBe(body.includes('attachShadow') ? 1 : 0);
        expect(plain[1]!.missing.map((i) => i.how), body).toContain('lost');
        await page.evaluate((names) => {
          const nodes: Node[] = [document.documentElement, document.body];
          for (const walk = document.createTreeWalker(document.body); walk.nextNode();) nodes.push(walk.currentNode);
          for (const node of nodes) for (const name of names) Object.defineProperty(node, name, { value: null });
        }, READ);
        // what scrolled is back at its start once the box was not drawn: measured twice before, too
        expect(await measure(), body).toEqual(body.includes('scrollTop') ? [expect.objectContaining({ cut: plain[0]!.cut, whole: plain[0]!.whole }), plain[1]] : plain);
      });
    }
  });

  it('what makes the page scroll is named through such a form too', async () => {
    for (const field of ['children', 'childNodes', 'getBoundingClientRect', 'parentElement', 'localName']) {
      const { scrolls } = await at(form(field, '', button(400)));
      expect([field, scrolls]).toEqual([field, [{ element: 'body > form:nth-of-type(1) > button:nth-of-type(1)', by: 80 }]]);
    }
  });

  it.each(['setAttribute', 'closest', 'parentElement', 'nodeType', 'isConnected', 'textContent', 'getClientRects', 'localName'])('a form with a field named %s: the text spacing is added, read back, and what it cuts fails', async (field) => {
    // a word spacing above the least is kept, by a mark on the form; the line that grows is cut by the box around the form
    await on(box('height:18px;overflow:hidden', form(field, 'font-size:16px;word-spacing:9px;padding-top:2px', 'Test input')) + form(field, 'display:none', '').replace('<form', '<form id="gone"'), async (page) => {
      const known = await page.evaluateHandle(() => new Map() as Known);
      const measure = async (first: boolean) => readPageContent(await page.evaluate(contentAt, { known, first }), 'text spacing');
      const before = await measure(true);
      await page.evaluate(addTextSpacing, TEXT_SPACING);
      expect(await page.evaluate(() => getComputedStyle(document.querySelector('form')!).wordSpacing)).toBe('9px');
      expect((await page.evaluate(heldSpacing, { least: TEXT_SPACING, known } as never)).texts).toEqual([]);
      await page.evaluate(() => { (document.querySelector('div') as HTMLElement).style.height = '9px'; });
      expect([verdicts(before), textSpacingFaults(before, await measure(false))]).toEqual([['whole'], [expect.objectContaining({ text: 'Test input' })]]);
      // the text is taken away with its form: that is told from the form too
      await page.evaluate(() => { (document.querySelector('form') as HTMLElement).style.display = 'none'; });
      expect((await measure(false)).missing).toEqual([expect.objectContaining({ element: 'body > div:nth-of-type(1) > form:nth-of-type(1)', how: 'lost' })]);
    });
  });

  it.each(['head', 'createElement', 'querySelectorAll'])('an element named %s: the text spacing is added and read back', async (name) => {
    // a frame gives its window for the document's property, which has none of what the kit asks of an element
    await on(`<iframe name="${name}" style="width:9px;height:9px"></iframe><p>Test input</p>`, async (page) => {
      const known = await page.evaluateHandle(() => new Map() as Known);
      await page.evaluate(contentAt, { known, first: true });
      await page.evaluate(addTextSpacing, TEXT_SPACING);
      expect(await page.evaluate(heldSpacing, { least: TEXT_SPACING, known } as never)).toEqual({ texts: [], paragraphs: { kept: 0, unread: 0 } });
    });
  });
});

describe.concurrent('an absolute box is judged by the boxes that hold it', () => {
  const zoomed = (width: number, css = '') => box(`position:absolute;left:0;top:0;width:25px;zoom:2;${css}`, button(width));
  const HIDES = 'width:100px;height:40px;overflow:hidden;';
  it.each([
    ['a box in the flow around it, of another zoom, hides nothing of it', box('position:relative', box(HIDES, zoomed(80))), 'whole'],
    ['the box that holds it does', box(`position:relative;${HIDES}`, zoomed(80)), 60],
    ['and through a box in the flow', box(`position:relative;${HIDES}`, box('', zoomed(80))), 60],
    ['and through one that would hide more', box(`position:relative;${HIDES}`, box('width:30px;height:40px;overflow:hidden', zoomed(80))), 60],
    ['and through two of other zooms', box(`position:relative;${HIDES}`, box('width:30px;overflow:hidden;zoom:3', box('width:9px;overflow:hidden;zoom:.5', zoomed(80)))), 140],
    ['one in the flow that scrolls brings it in no more than it hides it', box(`position:relative;${HIDES}`, box('width:30px;overflow:auto', zoomed(80))), 60],
    ['no box holds it: the page does', box(HIDES, zoomed(80)), 'whole'],
    ['no box holds it, and it is past the page', box(HIDES, zoomed(80, 'left:-15px')), 30],
    ['a collapsed box in the flow hides nothing of it', box('position:relative', box('height:0;overflow:hidden', zoomed(80))), 'whole'],
    ['through a cell and its table', box(`position:relative;${HIDES}`, `<table style="border-spacing:0"><td style="padding:0"><div style="zoom:2">${zoomed(80, 'zoom:1.5')}</div></td></table>`), 140],
    ...['td', 'th'].map((cell): [string, string, string] => [`through a box in the flow of a cell (${cell}) that hides what is in its flow`, box('position:relative', `<table style="table-layout:fixed;width:50px;border-spacing:0"><${cell} style="padding:0;height:20px;overflow:hidden">${box('', zoomed(80))}</${cell}></table>`), 'whole']),
    ['through a cell that hides what is in its flow', box('position:relative', `<table style="table-layout:fixed;width:50px;border-spacing:0"><td style="padding:0;height:20px;overflow:hidden">${box('zoom:2', zoomed(80))}</td></table>`), 'whole'],
    ['<body> in the flow hides nothing of it, where <html> has its own overflow', `<style>html{overflow:auto}body{${HIDES}}</style>${box('position:absolute;left:0;top:0', button(180))}`, 'whole'],
    ['<body> that is positioned does', `<style>html{overflow:auto}body{position:relative;${HIDES}}</style>${box('position:absolute;left:0;top:0', button(180))}`, 80],
    ['<body> that may hold it by a style alone: nothing is said', `<style>html{overflow:auto}body{will-change:opacity;${HIDES}}</style>${box('position:absolute;left:0;top:0', button(180))}`, 'edge'],
    ['<body> that may hold it by a style alone and cuts nothing: the page does', `<style>body{will-change:opacity}</style>${box('position:absolute;left:-15px;top:0', button(180))}`, 15],
    ['<body> that may hold it by a style alone, whose overflow is the page\'s: the page does', `<style>body{will-change:opacity;overflow-y:scroll}</style>${box('position:absolute;left:-15px;top:0', button(180))}`, 15],
    ['a table that may hold it by a style alone, of the same zoom as its cell: nothing is said', box('position:relative', `<table style="border-spacing:0;table-layout:fixed;width:50px;height:20px;overflow:clip;contain:style"><td style="padding:0">${zoomed(80)}</td></table>`), 'edge'],
    ['of the same zoom, a box that holds it by a transform does', box(`transform:translateX(0);${HIDES}`, box('position:absolute', button(180))), 80],
    ['in a picture, whose content holds it', `<svg width="300" height="50"><foreignObject width="100" height="50" style="overflow:hidden">${zoomed(80)}</foreignObject></svg>`, 60],
  ])('%s', async (_, body, is) => {
    expect(await said(body)).toBe(is);
  });

  // The browser itself says which styles these are: the offsetParent of an absolute box of the same zoom
  const HOLD = ['transform:translateX(0)', 'translate:0px', 'rotate:0deg', 'scale:1', 'perspective:900px', 'filter:blur(0)', 'backdrop-filter:blur(0)', "offset-path:path('M0 0L9 0');offset-rotate:0deg;offset-distance:0%;offset-anchor:0 0", 'contain:layout', 'contain:paint',
    'contain:content', 'content-visibility:auto', 'transform-style:preserve-3d', 'will-change:transform', 'will-change:position'];
  it.each(HOLD)('one of another zoom that may hold it by a style alone (%s) gives no verdict where it cuts, and is no matter where it does not', async (style) => {
    const inside = (width: number, css = HIDES) => box('position:relative', box(`${css}${style}`, zoomed(width)));
    await on(box(style, '<b style="position:absolute">x</b>'), async (page) => expect(await page.evaluate(() => (document.querySelector('b') as HTMLElement).offsetParent?.localName)).toBe('div'));
    expect([await said(inside(80)), await said(inside(40))]).toEqual(['edge', 'whole']);
    // what scrolls there, on one axis or both, may not be the box
    for (const scrolls of ['auto', 'auto hidden', 'hidden auto']) expect([scrolls, await said(inside(40, HIDES.replace('hidden', scrolls)))]).toEqual([scrolls, 'edge']);
    expect(await said(inside(80, 'width:100px;height:1px;overflow:hidden;'))).toBe('edge');
  });

  it('what is cut before such a box is reached is cut', async () => {
    expect(await said(box(`transform:translateX(0);${HIDES}`, box('position:absolute;zoom:2;width:25px;overflow:hidden', button(80))))).toBe(110);
  });

  it.each(['opacity:.5', 'isolation:isolate', 'container-type:inline-size', 'clip-path:none', 'float:left', 'column-count:2', 'mix-blend-mode:multiply'])('a style that makes no box hold it is no such: %s', async (style) => {
    expect(await said(box('position:relative', box(`${HIDES}${style}`, zoomed(80))))).toBe('whole');
  });
});

describe.concurrent('what a script has scrolled out of view is not cut', () => {
  const PAGE = '<script>scrollTo(200, 0)</script>';
  it.each([
    ['the page', box('width:900px', button(100, 'margin-left:20px')) + PAGE, 'whole'],
    ['the page, half of it', box('width:900px', button(100, 'margin-left:150px')) + PAGE, 'whole'],
    ['but what lies before its start is', box('width:900px', button(100, 'margin-left:-30px')) + PAGE, 30],
    ['but what lies before its start is, wholly', box('width:900px', button(100, 'margin-left:-130px')) + PAGE, 130],
    ['but a fixed box, which does not move, is', box('width:900px;height:9px', '') + box('position:fixed;top:0;left:-30px', button(100)) + PAGE, 30],
    ['but what a page that hides its overflow has scrolled away is', `<style>html{overflow-x:hidden}</style>${box('width:900px', button(100, 'margin-left:150px'))}${PAGE}`, 50],
    ['the page, from the right by its writing mode', `<style>html{writing-mode:vertical-rl}</style>${box('width:900px;height:9px', button(100, 'margin-right:350px'))}<script>scrollTo(-200, 0)</script>`, 'whole'],
  ])('%s', async (_, body, is) => {
    expect(await said(body)).toBe(is);
  });

  const LEFT = '<script>document.querySelector(".r").scrollLeft = 1400</script>';
  const region = (css: string, before: number, wide = 3000) => `<div class="r" style="overflow-x:auto;width:80.6px;${css}">${box(`width:${wide}px`, button(50, `margin-inline-start:${-before}px`))}</div>`;
  const down = (css: string, before: number) => `<div class="r" style="overflow-y:auto;height:80.6px;${css}">${box('height:3000px;padding-top:1px', button(50, `height:50px;margin-top:${-before - 1}px`))}</div>${LEFT.replace('Left', 'Top')}`;
  const up = (css: string, before: number) => `<div class="r" style="display:flex;flex-direction:column-reverse;overflow-y:auto;height:80.6px;${css}">${box('flex:none;height:3000px;display:flex;flex-direction:column-reverse', button(50, `flex:none;height:50px;margin-bottom:${-before}px`))}</div>${LEFT.replace('Left', 'Top').replace('= ', '= -')}`;
  it.each([
    ['a region', region('', 0) + LEFT, 'whole'],
    ['a region, and the button lies before its start', region('', 7) + LEFT, 7],
    ['a region whose width is rounded down', region('width:80.4px', 0) + LEFT, 'whole'],
    ['a region whose width is rounded down, before its start', region('width:80.4px', 7) + LEFT, 7],
    ['a region from right to left', region('direction:rtl', 0) + LEFT.replace('= ', '= -'), 'whole'],
    ['a region from right to left, before its start', region('direction:rtl', 7) + LEFT.replace('= ', '= -'), 7],
    ['a region that scrolls down', down('', 0), 'whole'],
    ['a region that scrolls down, before its start', down('', 7), 7],
    ['a region that scrolls up', up('', 0), 'whole'],
    ['a region that scrolls up, before its start', up('', 7), 7],
    ['a region that is moved', box('transform:translateX(9px)', region('', 7)) + LEFT, 7],
  ])('%s', async (_, body, is) => {
    expect(await said(body)).toBe(is);
  });

  it('nothing is said of what a region scrolled away that is not drawn at its own size', async () => {
    const drawn = (css: string, before: number, script = LEFT) => said(box(`transform-origin:0 0;${css}`, region('', before)) + script);
    for (const css of ['transform:scale(2)', 'scale:.5', 'zoom:2', 'zoom:1.1']) {
      // not scrolled, its start is where it shows
      expect([css, await drawn(css, 0), await drawn(css, 7), await drawn(css, 0, ''), typeof await drawn(css, 7, '')]).toEqual([css, 'edge', 'edge', 'whole', 'number']);
    }
    expect([await said(box('zoom:2', down('', 0))), await said(box('zoom:2', up('', 0)))]).toEqual(['edge', 'edge']);
    // what it shows is judged, and so is what another box cuts
    const shows = (inner: string) => said(`${box('zoom:2', `<div class="r" style="overflow-x:auto;width:80.6px">${box('width:3000px;padding-left:1410px', inner)}</div>`)}${LEFT}`);
    expect([await shows(button(50)), await shows(box('width:20px;overflow:hidden', button(50)))]).toEqual(['whole', 60]);
    const right = region('direction:rtl', 0).replace('width:80.6px', 'width:80px');
    expect([await said(box('zoom:2', right) + LEFT.replace('= ', '= -')), await said(box('zoom:2', right))]).toEqual(['edge', 'whole']);
  });

  it('it is judged there by the side where the scrolling starts, and by the loss that counts', async () => {
    const drawn = (inner: string, script: string, css = 'zoom:2') => said(`${box(css, `<div class="r" style="overflow:auto;width:80px;height:30px">${box('width:3000px;height:300px', inner)}</div>`)}<script>${script}</script>`);
    const [left, top] = ['document.querySelector(".r").scrollLeft = ', 'document.querySelector(".r").scrollTop = '];
    expect(await drawn(button(50, 'margin-left:200px'), `${left}90`)).toBe('whole'); // farther on: scrolling brings it in
    // a text counts from a quarter of its font size across its lines, and from half a px along them
    const [css, text] = ['scale:1.01;transform-origin:0 0', '<b style="font-size:40px">Test</b>'];
    expect([await drawn(text, `${left}4`, css), await drawn(text, `${top}4`, css), await drawn(text, `${top}13`, css)]).toEqual(['edge', 'whole', 'edge']);
  });

  it('nothing is said of what lies before a start that is farther than a million px away', async () => {
    const far = (px: number, before: number) => said(region('', before, 3_000_000) + LEFT.replace('1400', String(px)));
    expect([await far(1_000_000, 0), await far(1_000_000, 7), await far(1_000_001, 0), await far(1_000_001, 7)]).toEqual(['whole', 7, 'edge', 'edge']);
    // the region's own place counts too, scrolled or not
    const out = (px: number, before: number, script = '') => said(box(`padding-left:${px}px`, region('', before)) + script);
    expect([await out(1_000_000, 0), await out(1_000_000, 7), await out(1_000_001, 0), await out(1_000_001, 7)]).toEqual(['whole', 7, 'whole', 'edge']);
    expect([await out(998_600, 7, LEFT), await out(998_601, 7, LEFT)]).toEqual([7, 'edge']);
    const page = (px: number, before: number, left = '') => said(box('width:3000000px', button(50, `margin-left:${left || -before}px`)) + PAGE.replace('200', String(px)));
    expect([await page(1_000_000, 0), await page(1_000_000, 7), await page(1_000_001, 0), await page(1_000_001, 7), await page(1_000_001, 0, '1000001')]).toEqual(['whole', 7, 'edge', 'edge', 'whole']);
  });

  it('for the text spacing: a region that is drawn at its own size only with it, or only without it, fails nothing', async () => {
    const two = '24px - 1lh'; // 8px without the spacing, none with it
    for (const [scale, is] of [[`1 + sign(${two})`, ['edge', 7]], [`2 - sign(${two})`, [7, 'edge']]] as const) {
      await on(box(`transform-origin:0 0;scale:calc(${scale})`, region('', 7)) + LEFT, async (page) => {
        const known = await page.evaluateHandle(() => new Map() as Known);
        const measure = async (first: boolean) => readPageContent(await page.evaluate(contentAt, { known, first }), 'text spacing');
        const before = await measure(true);
        await page.evaluate(addTextSpacing, TEXT_SPACING);
        const after = await measure(false);
        expect([...verdicts(before), ...verdicts(after), textSpacingFaults(before, after)]).toEqual([...is, []]);
      });
    }
  });
});
