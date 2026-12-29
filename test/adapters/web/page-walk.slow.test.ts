// The page walk behind web/reflow and web/text-spacing fails nothing for what is an artefact of its own reading (issue #306):
// a name of the page that stands in for a property, an absolute box with a zoom of its own, a page or a region that a script
// has scrolled. Each has a twin that is cut in the same shape and still fails. In Playwright's Chromium, on minimal pages
// 320 px wide: test inputs, for what the example has no component for. What is judged is mostly a button of a set width, so
// that no amount here depends on the machine's fonts.
// Slow-tier file: it needs Chromium.
import { chromium, type Browser, type Page } from '@playwright/test';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { limit } from '../../helpers/limits.js';
import type { RenderUnit } from '../../../src/adapters/web/rendered/plan-file.js';
import { fingerprintAll } from '../../../src/check/baseline.js';
import { covers } from '../../../src/check/rendered-exceptions.js';
import { renderedUnitId } from '../../../src/check/units.js';
import type { RenderedException, Spec } from '../../../src/core/seams.js';
import { contentAt, readPageContent, type Known, type PageContent } from '../../../src/adapters/web/rendered/cut-content.js';
import { reflowFaults } from '../../../src/adapters/web/rendered/reflow.js';
import { unitResults } from '../../../src/adapters/web/rendered/run-rendered.js';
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
/** What is said of the page without the reader's spacing and with it, and what fails for it. */
const spaced = (body: string) => on(body, async (page) => {
  const known = await page.evaluateHandle(() => new Map() as Known);
  const measure = async (first: boolean) => readPageContent(await page.evaluate(contentAt, { known, first }), 'text spacing');
  const before = await measure(true);
  await page.evaluate(addTextSpacing, TEXT_SPACING);
  const held = await page.evaluate(heldSpacing, { least: TEXT_SPACING, known } as never);
  const after = await measure(false);
  return { before: verdicts(before), after: verdicts(after), held, faults: textSpacingFaults(before, after) };
});
const button = (width: number, css = '') => `<button type="button" aria-label="Test input" style="display:block;box-sizing:border-box;border:0;padding:0;width:${width}px;height:9px;${css}"></button>`;
const box = (css: string, inner: string) => `<div style="${css}">${inner}</div>`;
// How far the button shows, by a pointer at each px of it, and what is said of it
const shown = (body: string) => on(body, async (page) => {
  const px = await page.evaluate(() => {
    const button = document.querySelector('button')!;
    const { left, right, top } = button.getBoundingClientRect();
    return Array.from({ length: Math.round(right - left) }, (_, i) => document.elementsFromPoint(left + i + 0.5, top + 4).includes(button)).filter(Boolean).length;
  });
  const c = readPageContent(await page.evaluate(contentAt, {}), 'reflow');
  return { px, is: verdicts(c)[0], gone: c.cut[0]?.gone };
});

describe.concurrent('a name of the page stands in for no property', () => {
  // every property and method the walk reads of an element that can hold a named field, and `length`, which it reads of its list of children
  const READ = ['scrollLeft', 'scrollTop', 'scrollWidth', 'clientWidth', 'offsetWidth', 'offsetHeight', 'offsetParent', 'currentCSSZoom', 'getBoundingClientRect', 'getClientRects', 'parentElement', 'children', 'childNodes',
    'nodeType', 'localName', 'id', 'shadowRoot', 'matches', 'getAttribute', 'checkVisibility', 'querySelectorAll', 'textContent', 'isConnected', 'getElementsByTagName', 'length'];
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

  it('nor does what a script defines on a control for its label and its kind, or a class of its own for labels it has not', async () => {
    const field = `<label for="t">Test input</label><input id="t" type="checkbox" style="display:block;appearance:none;margin:0;border:0;padding:0;width:90px;height:9px">`;
    const cutOf = async (body: string) => (await at(box('width:50px;overflow:hidden', body))).cut.map((i) => [i.kind, i.name, i.by]);
    for (const value of ['null', '"text"', '[{}]']) {
      expect(await cutOf(`${field}<script>for (const name of ['labels', 'type']) Object.defineProperty(document.querySelector('input'), name, { value: ${value} })</script>`)).toEqual([['input:checkbox', 'Test input', 40]]);
    }
    expect(await cutOf('<script>customElements.define("test-input", class extends HTMLElement { get labels() { return [{}]; } })</script><test-input tabindex="0" aria-label="Test input" style="display:block;width:90px;height:20px"></test-input>')).toEqual([['test-input', 'Test input', 40]]);
  });

  it.each(['button', 'input', 'meter', 'output', 'progress', 'select', 'textarea'])('the label of a <%s> is its name, whatever a script defines on it', async (tag) => {
    const { whole } = await at(`<label for="t"><i style="position:absolute;width:1px;height:1px;overflow:hidden">Test input</i></label><${tag} id="t" tabindex="0" style="display:block;width:90px;height:20px"></${tag}><script>Object.defineProperty(document.getElementById('t'), 'labels', { value: null })</script>`);
    expect(whole.map((i) => i.name)).toEqual(['Test input']);
  });

  it('nor does what a script defines for every element of HTML: each property is read where the browser has it', async () => {
    const names = [...READ, 'labels', 'type'].filter((name) => !['offsetWidth', 'offsetHeight', 'offsetParent'].includes(name)); // these are of HTMLElement itself
    const picture = '<svg width="90" height="9" tabindex="0" aria-label="Test input" style="display:block"></svg>';
    const own = `<script>for (const name of ${JSON.stringify(names)}) Object.defineProperty(HTMLElement.prototype, name, { get() { return null; } })</script>`;
    const c = await at(box('width:50px;overflow:hidden', `${button(90)}${picture}Test`) + own);
    expect([c.cut.map((i) => [i.kind, i.by]), c.whole.map((i) => i.name)]).toEqual([[['button', 40], ['svg', 40]], ['Test']]);
  });

  it("nor does a script's own variable for how far the page is scrolled", async () => {
    const page = (left: number) => said(`${box('width:900px', button(100, `margin-left:${left}px`))}<script>scrollTo(200, 0)</script><script>var scrollX = 0</script>`);
    expect([await page(20), await page(-30)]).toEqual(['whole', 30]);
    const end = (left: number) => said(`${box('width:900px;height:1px', '')}${box('contain:layout;width:300px', button(100, `margin-left:${left}px`))}<script>scrollTo(200, 0)</script><script>var scrollX = 0</script>`);
    expect([await end(700), await end(830)]).toEqual(['whole', 30]);
  });

  it('nor does what a script defines on a paragraph, its text or <head>: the text spacing is added and read back, and what it cuts fails', async () => {
    const names = ['getClientRects', 'localName', 'prepend', 'parentElement', 'nodeType', 'isConnected', 'setAttribute', 'closest', 'querySelectorAll', 'textContent'];
    const own = `<script>for (const node of [document.head, document.querySelector('p'), ...document.querySelector('p').childNodes]) for (const name of ${JSON.stringify(names)}) Object.defineProperty(node, name, { value: name === 'getClientRects' ? () => null : null })</script>`;
    // the paragraph's own word spacing is higher and kept; its space after is below the least and held by the attribute
    const page = box('height:36px;overflow:hidden', '<p style="margin:0;margin-block-end:1px !important;word-spacing:9px;font:16px/1 sans-serif">Test<br>input</p>');
    const { before, after, held, faults } = await spaced(page + own);
    expect([before, after.length, held.paragraphs, held.texts.map((t) => [t.property, t.how])]).toEqual([['whole', 'whole'], 2, { kept: 1, unread: 0 }, [['margin-block-end', 'kept'], ['margin-block-end', 'kept']]]);
    expect(faults).toEqual([expect.objectContaining({ element: 'body > div:nth-of-type(1) > p:nth-of-type(1)', text: 'input' })]);
    expect((await spaced(page)).faults).toEqual(faults);
    // the space after a paragraph that sets more is kept, told by the element's name
    await on('<p style="margin:0 0 99px">Test</p><script>Object.defineProperty(document.querySelector("p"), "localName", { value: "i" })</script>', async (page) => {
      await page.evaluate(addTextSpacing, TEXT_SPACING);
      expect(await page.evaluate(() => getComputedStyle(document.querySelector('p')!).marginBlockEnd)).toBe('99px');
    });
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

  it.each(['textContent', 'sheet', 'prepend'])('nor does %s that a script defines for every element of HTML: the rules of the text spacing are written, and what they cut fails', async (name) => {
    const page = box('width:100px;overflow:hidden', button(0, 'font:16px/1 sans-serif;width:5lh'));
    for (const own of ['', `<script>for (const { prototype } of [HTMLElement, ...('${name}' === 'sheet' ? [] : [HTMLStyleElement])]) Object.defineProperty(prototype, '${name}', { get() { return null; }, set() {} })</script>`]) {
      expect(await spaced(page + own)).toMatchObject({ before: ['whole'], after: [20], faults: [{ by: 20 }] });
    }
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

  it('<body> that holds it by a transform does, and the page cuts it too', async () => {
    const page = (css: string) => said(`<style>html{overflow:auto}body{transform:translateX(0);${HIDES}}</style>${button(180, `position:absolute;top:0;${css}`)}`);
    expect([await page('left:0'), await page('left:-80px')]).toEqual([80, 80]);
  });

  // Which boxes hold an absolute box is measured here, in the browser: the candidate and the box around it that is positioned
  // (for <body>, the page) start 70 px apart, and the button's place says which of them its inset is counted from. What a
  // reader can reach is measured apart from that: whether a pointer finds the button's far end, as it does the near one
  const DISPLAYS = ['block', 'flow-root', 'inline-block', 'list-item', 'flex', 'inline-flex', 'grid', 'inline-grid', 'table', 'table-cell'];
  const HOLD = ['transform:translateX(0)', 'translate:0px', 'rotate:0deg', 'scale:1', 'perspective:900px', 'filter:blur(0)', 'backdrop-filter:blur(0)', 'contain:layout', 'contain:paint', 'contain:strict', 'contain:content', 'content-visibility:auto', 'transform-style:preserve-3d'];
  const MAY = ["offset-path:path('M0 0L9 0');offset-rotate:0deg;offset-distance:0%;offset-anchor:0 0", 'contain:size', 'contain:style', 'contain:inline-size', 'will-change:transform', 'will-change:position', 'will-change:opacity', 'will-change:contain'];
  const placedIn = (held: string, zoom: number) => `<div id="${held}"><div style="position:absolute;top:0;left:5px;width:25px;zoom:${zoom}">${button(160 / zoom)}</div></div>`;
  const CANDIDATES: [string, number, string][] = [1, 2].flatMap((zoom): [string, number, string][] => [
    ['a box in one that is positioned', zoom, box('position:relative;padding-left:70px;height:60px', placedIn('c', zoom))],
    ['<body>', zoom, `<style>html{overflow:auto;padding-left:70px}</style>${placedIn('', zoom)}`],
  ]);
  const measured = (page: Page, css: string) => page.evaluate(async (css) => {
    const box = document.getElementById('c') ?? document.body;
    box.style.cssText = `width:100px;height:40px;${css}`;
    // the browser draws what is in such a box a frame after it finds it in view
    if (css.includes('content-visibility')) for (let frame = 0; frame < 2; frame += 1) await new Promise(requestAnimationFrame);
    const { left, right, top } = document.querySelector('button')!.getBoundingClientRect();
    const [near, far] = [left + 1, right - 1].map((x) => document.elementFromPoint(x, top + 4)?.localName === 'button');
    return { from: left < 70 ? 'around' : 'it', near, reached: far };
  }, css);

  it.each(CANDIDATES)('%s, the absolute one of zoom %d: each style that holds it, in each kind of box, does in the browser, and what it cuts is cut', async (_, zoom, body) => {
    await on(body, async (page) => {
      const now = async () => verdicts(readPageContent(await page.evaluate(contentAt, {}), 'reflow'));
      expect(await measured(page, 'overflow:hidden')).toEqual({ from: 'around', near: true, reached: true });
      expect(await now()).toEqual(['whole']);
      for (const display of DISPLAYS) for (const style of HOLD) {
        const css = `display:${display};${style};`;
        expect([css, await measured(page, `${css}overflow:hidden`), await now()]).toEqual([css, { from: 'it', near: true, reached: false }, [60 + 5 * zoom]]);
      }
    });
  });

  it.each(CANDIDATES)('%s, the absolute one of zoom %d: in any other kind of box, or by another style, nothing is said against what the browser shows', async (_, zoom, body) => {
    await on(body, async (page) => {
      const now = async () => verdicts(readPageContent(await page.evaluate(contentAt, {}), 'reflow'));
      const seen = new Set<string>();
      for (const [displays, styles] of [[['inline', 'table-row', 'table-row-group', 'table-caption', 'inline-table', 'ruby'], [...HOLD, ...MAY]], [DISPLAYS, MAY]] as const) for (const display of displays) for (const style of styles) {
        const css = `display:${display};${style};overflow:hidden`;
        const [{ reached, from }, is] = [await measured(page, css), await now()];
        // a row without cells and a <ruby> have no width: what is in them counts as hidden on purpose, as before
        const verdict = is[0] ?? 'hidden';
        expect([css, from, verdict], css).toEqual([css, from, expect.toBeOneOf(['edge', reached ? 'whole' : 60 + 5 * zoom, ...(/^(table-row|ruby)/.test(display) ? ['hidden'] : [])])]);
        seen.add(`${from} ${verdict}`);
      }
      if (zoom === 2) expect([...seen]).toEqual(expect.arrayContaining(['it edge', 'around edge']));
    });
  });

  // An <svg> has no offsetParent, so the styles alone tell what holds it. They do however the box is drawn: it is placed where it is
  // in the same box with a position, and what is said of it is what is said of a <div> in its place, whose offsetParent is that box
  it.each([
    'scale:1.3', 'transform:scale(2.2,1.1)', 'transform:scale(.7)', 'zoom:1.5', 'zoom:.5', 'transform:scaleX(-1)', 'rotate:180deg', 'transform:rotate(90deg)', 'rotate:20deg', 'transform:skewX(12deg)',
  ])('an absolute <svg>, in a box drawn with %s: each style that holds it, in each kind of box, does in the browser, and what it cuts is cut', async (drawn) => {
    const inside = 'position:absolute;top:0;left:5px;width:160px;height:20px';
    const page = (absolute: string) => `<div style="padding:200px 0 0 300px"><div style="width:300px;${drawn}"><div style="position:relative;padding-left:70px;height:60px"><div id="c">${absolute}</div></div></div></div>`;
    const read = (absolute: string) => on(page(absolute), async (at) => {
      await at.setViewportSize({ width: 1200, height: 900 });
      const out: [string, boolean, boolean, unknown][] = [];
      for (const css of ['', ...DISPLAYS.flatMap((display) => HOLD.map((style) => `display:${display};${style};`))]) {
        const [held, reached] = await at.evaluate(async (css) => {
          const [box, button] = [document.getElementById('c')!, document.querySelector('button')!];
          const drawn = async (css: string) => {
            box.style.cssText = `width:100px;height:40px;overflow:hidden;${css}`;
            for (let frame = 0; frame < (css.includes('content-visibility') ? 2 : 0); frame += 1) await new Promise(requestAnimationFrame);
            const { left, top } = button.getBoundingClientRect();
            return `${left.toFixed(2)} ${top.toFixed(2)}`;
          };
          const positioned = await drawn(`${css}position:relative`);
          const held = await drawn(css) === positioned;
          const mark = document.getElementById('far')!.getBoundingClientRect();
          return [held, document.elementsFromPoint((mark.left + mark.right) / 2, (mark.top + mark.bottom) / 2).includes(button)] as const;
        }, css);
        out.push([css, held, reached, verdicts(readPageContent(await at.evaluate(contentAt, {}), 'reflow'))[0]]);
      }
      return out;
    });
    const content = '<button aria-label="Test" style="display:block;position:relative;border:0;padding:0;width:160px;height:20px"><i id="far" style="position:absolute;right:0;top:9px;width:2px;height:2px"></i></button>';
    const [svg, div] = [await read(`<svg style="${inside}"><foreignObject width="160" height="20">${content}</foreignObject></svg>`), await read(`<div style="${inside}">${content}</div>`)];
    expect(svg[0]).toEqual(['', false, true, 'whole']);
    expect(svg).toEqual(div);
    expect(svg.slice(1).filter(([, held, reached, is]) => !held || reached || typeof is !== 'number')).toEqual([]);
  });

  it('an inline box with a transform does not hold it, and nothing is said of what cuts what is in the flow around that box', async () => {
    const page = box('position:relative', box('width:20px;height:9px;overflow:hidden', `<span style="transform:translateX(0)">${zoomed(80)}</span>`));
    await on(page, async (at) => expect(await at.evaluate(() => { const { right, top } = document.querySelector('button')!.getBoundingClientRect(); return document.elementFromPoint(right - 1, top + 12)?.localName; })).toBe('button'));
    expect(await said(page)).toBe('edge');
  });

  // will-change: opacity makes no box hold it, and will-change: transform does; the walk takes neither for sure
  describe.each(['will-change:opacity;', 'will-change:transform;'])('in a box that may hold it (%s)', (may) => {
    const inside = (css: string, inner: string) => box('position:relative', box(may + css, inner));
    it('what that box cuts, scrolls or hides is no verdict, and what it does not cut is whole', async () => {
      expect([await said(inside(HIDES, zoomed(80))), await said(inside(HIDES, zoomed(40)))]).toEqual(['edge', 'whole']);
      for (const scrolls of ['auto', 'auto hidden', 'hidden auto']) expect([scrolls, await said(inside(HIDES.replace('hidden', scrolls), zoomed(40)))]).toEqual([scrolls, 'edge']);
      expect(await said(inside('width:100px;height:1px;overflow:hidden;', zoomed(80)))).toBe('edge');
    });

    it("what the page's own start or end cuts is cut", async () => {
      const cut = async (body: string) => {
        const c = await at(body);
        expect(c.unsure).toEqual([]);
        return c.cut.map((i) => [i.by, i.gone]);
      };
      expect(await cut(inside('', zoomed(50, 'left:-15px')))).toEqual([[30, false]]);
      expect(await cut(inside('', zoomed(50, 'left:-60px')))).toEqual([[120, true]]);
      expect(await cut(`<style>html{overflow-x:hidden}</style>${inside('', zoomed(50, 'left:125px'))}`)).toEqual([[30, false]]);
    });

    it('but not where that box may bring it into view, or hide it on purpose', async () => {
      for (const css of ['width:100px;height:40px;overflow:auto;', 'width:100px;height:1px;overflow:hidden;']) expect([css, await said(inside(css, zoomed(50, 'left:-15px')))]).toEqual([css, 'edge']);
    });

    it('what the next box that is positioned, or holds it by a style, cuts is cut', async () => {
      for (const holds of ['position:relative', 'transform:translateX(0)']) {
        expect([holds, await said(box(`${holds};${HIDES}`, box(may, zoomed(80))))]).toEqual([holds, 60]);
        expect([holds, await said(box(`${holds};${HIDES}`, box(`${may}width:150px;height:9px;overflow:auto`, zoomed(80))))]).toEqual([holds, 'edge']);
        expect([holds, await said(box(`${holds};width:100px;height:1px;overflow:hidden`, box(`${may}height:9px;overflow:auto`, zoomed(80))))]).toEqual([holds, 'edge']);
        // but not where that box is turned or scaled: where it clips is not where the walk takes it to
        for (const drawn of ['rotate:180deg', 'scale:1.5', 'transform:skewX(9deg)']) expect([holds, drawn, await said(box(`${holds};${drawn};${HIDES}`.replace('translateX(0);transform:', ''), box(may, zoomed(80))))]).toEqual([holds, drawn, 'edge']);
      }
    });
  });

  it('what is cut before such a box is reached is cut', async () => {
    expect(await said(box(`transform:translateX(0);${HIDES}`, box('position:absolute;zoom:2;width:25px;overflow:hidden', button(80))))).toBe(110);
  });

  it.each([1, 2])('a box that holds it for sure and is not drawn plain gives no verdict: which side its border is drawn on is not told (zoom %d)', async (zoom) => {
    const page = (drawn: string, left: number) => shown(`<style>html{overflow:auto}body{margin:0 0 0 40px;width:100px;height:40px;border-left:20px solid;overflow:hidden;${drawn}}</style>${box(`position:absolute;top:5px;left:${left}px;zoom:${zoom}`, button(20 / zoom))}`);
    // turned by 180 degrees, the button shows whole beside the border that is drawn at the right now
    expect(await page('transform:rotate(180deg)', 76 / zoom)).toEqual({ px: 20, is: 'edge', gone: undefined });
    for (const drawn of ['rotate:180deg', 'scale:1.1', 'transform:skewX(9deg)', 'zoom:1.5;transform:translateX(0)']) expect([drawn, (await page(drawn, 90 / zoom)).is]).toEqual([drawn, 'edge']);
    expect(await page('transform:translateX(0)', 76 / zoom)).toEqual({ px: 20, is: 'whole', gone: undefined });
    expect(await page('transform:translateX(0)', 92 / zoom)).toEqual({ px: 8, is: 12, gone: false });
  });

  it('a positioned element that has no box of its own holds nothing', async () => {
    const page = (display: string) => shown(box('position:relative', box(HIDES, box(`display:${display};position:relative`, box('will-change:opacity', zoomed(80))))));
    expect([await page('contents'), await page('block')]).toEqual([{ px: 160, is: 'edge', gone: undefined }, { px: 100, is: 60, gone: false }]);
  });

  describe('a box that may hold it and may hide all of it', () => {
    const narrow = 'margin-left:200px;width:9px;height:40px;';
    const parked = (css: string, left = -115) => box('position:relative', box(`${narrow}${css}`, button(50, `position:absolute;left:${left}px;top:0;zoom:2`)));
    it('nothing is said of what the page cuts: none of it may show', async () => {
      expect(await shown(parked('will-change:transform;overflow:hidden'))).toEqual({ px: 0, is: 'edge', gone: undefined });
      for (const css of ['overflow:clip', 'overflow:auto', 'overflow-x:clip', 'overflow-y:clip']) expect([css, (await shown(parked(`will-change:transform;${css}`))).is]).toEqual([css, 'edge']);
      expect((await shown(parked('will-change:transform;overflow:clip;overflow-clip-margin:1px'))).is).toBe('margin');
      // a row hides nothing, whatever its style says
      expect(await shown(parked('display:table-row;contain:paint;will-change:filter'))).toEqual({ px: 0, is: 230, gone: true });
      // under a clip-path or a mask nothing is judged anyway
      for (const css of ['clip-path:inset(0)', 'mask:linear-gradient(red,red)']) expect([css, (await shown(parked(`will-change:transform;${css}`))).is]).toEqual([css, 'shape']);
    });
    it('nor where a box in the flow around that one may', async () => {
      const page = (may: string) => shown(box('position:relative', box(`${narrow}overflow:hidden`, box(may, button(50, 'position:absolute;left:auto;margin-left:-115px;top:0;zoom:2')))));
      expect([(await page('will-change:transform')).is, await page('will-change:opacity')]).toEqual(['edge', { px: 70, is: 30, gone: false }]);
      expect((await shown(box('position:relative', box(`${narrow}overflow:hidden;will-change:transform`, box('will-change:opacity', button(50, 'position:absolute;left:auto;margin-left:-115px;top:0;zoom:2')))))).is).toBe('edge');
    });
    it('nor where a box that does hold it may, one that is turned or zoomed', async () => {
      const page = (css: string) => shown(box(`${narrow}overflow:hidden;${css}`, box('will-change:opacity', button(50, 'position:absolute;left:-115px;top:0;zoom:2'))));
      for (const css of ['position:relative;zoom:.9', 'position:relative;rotate:180deg', 'contain:paint;zoom:.9']) expect([css, await page(css)]).toEqual([css, { px: 0, is: 'edge', gone: undefined }]);
      expect(await page('position:relative')).toMatchObject({ px: 0, gone: true });
    });
    it('one that will change its opacity holds nothing, so it hides nothing: what the page cuts is cut', async () => {
      expect(await shown(parked('will-change:opacity;overflow:hidden', -15))).toEqual({ px: 70, is: 30, gone: false });
      for (const css of ['transform-style:preserve-3d;display:inline-table', 'contain:size', "offset-path:path('M0 0L9 0')"]) expect([css, (await shown(parked(`will-change:opacity;overflow:hidden;${css}`, -15))).is]).toEqual([css, 'edge']);
    });
    it('what was cut before it may be wholly out of view, and then it is not failed where only the narrow page has it', async () => {
      const page = (may: string) => shown(box('position:relative', box(`${narrow}overflow:hidden;${may}`, box('position:absolute;left:auto;margin-left:-115px;top:0;zoom:2;width:25px;overflow:hidden', button(50)))));
      expect([await page('will-change:transform'), await page('will-change:opacity')]).toEqual([{ px: 0, is: 50, gone: true }, { px: 20, is: 50, gone: false }]);
      // or out of the view of the next box that holds it for sure
      const away = shown(box('position:relative;width:9px;height:40px;overflow:hidden', box('will-change:transform;width:400px;height:40px;overflow:hidden', box('position:absolute;left:20px;top:0;zoom:2;width:25px;overflow:hidden', button(50)))));
      expect(await away).toEqual({ px: 0, is: 50, gone: true });
      expect(await shown(box('will-change:opacity', button(50, 'position:absolute;left:-60px;top:0;zoom:2')))).toEqual({ px: 0, is: 120, gone: true });
    });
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

  it('for the text spacing: a sticky button that moves past the side of the window is no verdict once the page is scrolled, and cut before', async () => {
    const page = box('width:2000px', button(50, 'font:16px/1 sans-serif;position:sticky;left:calc(40px - 2lh);margin-left:-20px'));
    expect(await spaced(page)).toMatchObject({ before: ['whole'], after: [8], faults: [{ by: 8 }] });
    expect(await spaced(page + PAGE)).toMatchObject({ before: ['whole'], after: ['edge'], faults: [] });
  });

  it('a page without a doctype, which the browser scrolls by its <body>', async () => {
    const page = await browser.newPage({ viewport: { width: 320, height: 256 } });
    try {
      for (const [left, is] of [[20, 'whole'], [-30, 30]] as const) {
        await page.setContent(`<title>Test input</title><style>body{margin:0}</style>${box('width:900px', button(100, `margin-left:${left}px`))}${PAGE}`);
        expect(await page.evaluate(() => [document.compatMode, scrollX])).toEqual(['BackCompat', 200]);
        expect(verdicts(readPageContent(await page.evaluate(contentAt, {}), 'reflow'))).toEqual([is]);
      }
    } finally {
      await page.close();
    }
  });

  it('a page of which the browser names no scrolling element: how far it is scrolled is not told, nor what lies before its start', async () => {
    const page = await browser.newPage({ viewport: { width: 320, height: 256 } });
    try {
      // <body> is a region here, and it starts before the window: what is in it is judged by it, and it by the page
      for (const [css, is] of [['margin-left:20px', 'edge'], ['margin-left:250px', 'edge'], ['margin-left:-30px', 30], ['position:fixed;top:0;left:-30px', 30]] as const) {
        await page.setContent(`<title>Test input</title><style>html,body{overflow:auto}body{margin:0;width:900px}</style>${button(100, css)}${PAGE}`);
        expect(await page.evaluate(() => [document.scrollingElement, scrollX])).toEqual([null, 200]);
        expect([css, verdicts(readPageContent(await page.evaluate(contentAt, {}), 'reflow'))]).toEqual([css, [is]]);
      }
      // nor what lies past the end of the page's scrolling, out of a contained box that <body> doesn't hold
      await page.setContent(`<title>Test input</title><style>html{overflow:auto}body{overflow:hidden;margin:0;width:900px;height:40px}</style>${box('position:absolute;left:0;top:0;width:300px;contain:layout', button(100, 'margin-left:650px'))}${PAGE}`);
      expect(await page.evaluate(() => [document.scrollingElement, scrollX])).toEqual([null, 200]);
      expect(verdicts(readPageContent(await page.evaluate(contentAt, {}), 'reflow'))).toEqual(['end']);
    } finally {
      await page.close();
    }
  });

  it.each([
    ['one that shows is whole', box('width:900px', button(50, 'position:sticky;left:8px')), 'whole'],
    ['kept to the left', box('width:900px', button(50, 'position:sticky;left:-8px')), 'edge'],
    ['kept to the right', box('width:900px;display:flex', box('width:600px', '') + button(50, 'position:sticky;right:300px')), 'edge'],
    ['in a sticky box', box('width:900px', box('position:sticky;left:-8px;width:90px', box('', button(50)))), 'edge'],
    ['that keeps to the top alone moves with the page', box('width:900px', button(50, 'position:sticky;top:0')), 'whole'],
    ['that keeps to the top alone, before the start', box('width:900px', button(50, 'position:sticky;top:0;margin-left:-30px')), 30],
    ['that keeps to a box that hides its overflow moves with the page', box('width:900px', box('width:200px;overflow:hidden', button(50, 'position:sticky;left:-8px'))), 'whole'],
    ['whose box around it clips its overflow and scrolls nothing', box('width:900px', box('width:900px;overflow:clip', button(50, 'position:sticky;left:-8px'))), 'edge'],
    ['in a row, which scrolls nothing whatever its style says', box('width:900px', `<table style="border-spacing:0;width:900px"><tr style="overflow:hidden"><td style="padding:0">${button(50, 'position:sticky;left:-8px')}</td></tr></table>`), 'edge'],
    ['in a page that hides its overflow is cut', `<style>html{overflow-x:hidden}</style>${box('width:900px', button(50, 'position:sticky;left:-8px'))}`, 8],
    ['that keeps to a box that scrolls (overflow: scroll) moves with the page', box('width:900px', box('width:200px;overflow:scroll', button(50, 'position:sticky;left:-8px'))), 'whole'],
    ['whose <body> gives its overflow to the page', `<style>body{overflow-x:auto}</style>${box('width:900px', button(50, 'position:sticky;left:-8px'))}`, 'edge'],
    ['in one that keeps to the top alone', box('width:900px', box('position:sticky;top:0', button(50, 'position:sticky;left:-8px'))), 'edge'],
    ['in an absolute box that one which hides its overflow may hold', box('position:relative;width:900px;height:40px', box('will-change:opacity;width:900px;height:40px;overflow:hidden', box('position:absolute;left:0;top:0;width:450px;zoom:2', button(50, 'position:sticky;left:-4px')))), 'edge'],
    ['one that is moved and not sticky', box('width:900px', button(50, 'position:relative;left:180px')), 'whole'],
  ])('a sticky button on a scrolled page: %s', async (_, body, is) => {
    expect(await said(body + PAGE)).toBe(is);
  });

  it('nor is anything said of a sticky button past the side of a region that is scrolled, on the side it keeps to', async () => {
    const region = (css: string, script: string, wide = 3000) => said(`<div class="r" style="overflow:auto;width:80px;height:40px">${box(`width:${wide}px;height:900px`, button(50, `position:sticky;${css}`))}</div><script>document.querySelector('.r').${script}</script>`);
    expect([await region('left:-8px', 'scrollLeft = 400'), await region('left:8px', 'scrollLeft = 400'), await region('top:0', 'scrollLeft = 400'), await region('left:-8px;margin-left:-20px', 'scrollLeft = 0')]).toEqual(['edge', 'whole', 'whole', 8]);
    expect([await region('top:-4px', 'scrollTop = 400'), await region('bottom:36px', 'scrollTop = 400'), await region('left:0', 'scrollTop = 400')]).toEqual(['edge', 'edge', 'whole']);
    const both = `<div class="r" style="overflow:auto;width:80px;height:40px">${box('width:3000px;height:900px', box('position:sticky;left:0;width:60px;height:800px', button(50, 'position:sticky;top:-4px')))}</div><script>document.querySelector('.r').scrollTop = 400</script>`;
    expect(await said(both)).toBe('edge');
    // from there on it is the region that is judged, and that moves with the page
    const page = `${box('width:900px', `<div style="overflow:auto;width:80px">${button(50, 'position:sticky;left:0')}</div>`)}${PAGE}`;
    expect(await said(page)).toBe('whole');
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

// The older faults of issue #321
describe.concurrent('an absolute <svg> or <math> is judged by the box that holds it', () => {
  const HIDES = 'width:50px;height:20px;overflow:hidden;';
  const svg = (css = '', width = 180) => `<svg style="position:absolute;left:0;top:0;${css}" width="200" height="20"><foreignObject width="200" height="20">${button(width)}</foreignObject></svg>`;
  const math = `<math style="position:absolute;left:0;top:0"><mtext>${button(180)}</mtext></math>`;
  it.each([
    ['a box in the flow around it hides nothing of it', box(HIDES, svg()), 180, 'whole'],
    ['nor do two', box(HIDES, box('width:20px;overflow:auto', svg())), 180, 'whole'],
    ['nor one without a box', box(HIDES, box('display:contents;position:relative', svg())), 180, 'whole'],
    ['nor a cell', `<table style="table-layout:fixed;width:50px;border-spacing:0"><td style="padding:0;height:20px;overflow:hidden">${svg()}</table>`, 180, 'whole'],
    ['nor around a <math>', box(HIDES, math), 180, 'whole'],
    ['nor around the <math> it is in', box(HIDES, `<math><mtext>${svg()}</mtext></math>`), 180, 'whole'],
    ['one that is positioned does', box(`position:relative;${HIDES}`, svg()), 50, 130],
    ['and through one without a box, whose style holds nothing', box(`position:relative;${HIDES}`, box('width:20px;overflow:hidden', box('display:contents;will-change:transform', svg()))), 50, 130],
    ['and around a <math>', box(`position:relative;${HIDES}`, math), 50, 130],
    ['and through a box in the flow', box(`position:relative;${HIDES}`, box('', svg())), 50, 130],
    ['and through one without a box', box(`position:relative;${HIDES}`, box('display:contents', svg())), 50, 130],
    ['and through a box in the flow that would hide more', box(`position:relative;${HIDES}`, box('width:20px;overflow:hidden', svg())), 50, 130],
    ['one that holds it for sure by a style does', box(`transform:translateX(0);${HIDES}`, svg()), 50, 130],
    ['and farther out, which the browser names', box(`transform:translateX(0);${HIDES}`, box('', svg())), 50, 130],
    ['one that holds it for sure does where it is drawn larger', box(`scale:2;transform-origin:0 0;${HIDES}`, svg()), 100, 260],
    ['and through a box in the flow with a zoom', box(`scale:2;transform-origin:0 0;${HIDES}`, box('zoom:.5', svg())), 100, 80],
    ['and through a cell', box(`scale:2;transform-origin:0 0;${HIDES}`, `<table style="border-spacing:0;zoom:.5"><td style="padding:0">${svg()}</table>`), 100, 80],
    ['one that only may hold it gives no verdict where it is drawn larger either', box(`will-change:transform;zoom:2;${HIDES}`, svg()), 100, 'edge'],
    ['one that only may hold it gives no verdict', box(`will-change:transform;${HIDES}`, svg()), 50, 'edge'],
    ['nor does one that may and does not', box(`will-change:opacity;${HIDES}`, svg()), 180, 'edge'],
    ['a <foreignObject> does', `<svg width="300" height="50"><foreignObject width="100" height="50" style="overflow:hidden">${svg()}</foreignObject></svg>`, 100, 80],
    ['the page does', box(HIDES, svg('left:-30px')), 150, 30],
    ['one that is part of a picture has no place of its own', box(HIDES, `<svg width="200" height="20"><svg style="position:absolute" width="200" height="20"><foreignObject width="200" height="20">${button(180)}</foreignObject></svg></svg>`), 50, 130],
  ])('%s', async (_, body, px, is) => {
    expect(await shown(body)).toMatchObject({ px, is });
  });
});

describe.concurrent('paint containment on <html> cuts at the edge of <html>, not of the window', () => {
  // the browser draws what is in <html> a frame after it finds it in view, with content-visibility
  const page = (css: string, inner: string) => on(`<style>html{${css}}</style>${inner}`, async (page) => {
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    return verdicts(readPageContent(await page.evaluate(contentAt, {}), 'reflow'));
  });
  it.each(['contain:paint', 'contain:content', 'content-visibility:auto'])('%s', async (paint) => {
    // the page scrolls to what is in <html>, and to nothing past it
    expect(await page(`${paint};width:900px`, button(100, 'margin-left:500px'))).toEqual(['whole']);
    expect(await page(`${paint};width:900px`, button(100, 'margin-left:820px'))).toEqual([20]);
    expect(await page(`${paint};width:200px`, button(250))).toEqual([50]);
    expect(await page(`${paint};width:200px;border-right:20px solid`, button(210))).toEqual([10]);
    expect(await page(`${paint};width:200px;margin-left:30px`, button(100, 'margin-left:-20px'))).toEqual([20]);
  });
  it('is where the browser cuts', async () => {
    const page = (css: string, inner: string) => shown(`<style>html{contain:paint;${css}}</style>${inner}`);
    expect(await page('width:200px', button(250))).toEqual({ px: 200, is: 50, gone: false });
    expect(await page('width:200px', button(100, 'margin-left:210px'))).toEqual({ px: 0, is: 110, gone: true });
    expect(await page('width:200px;overflow-clip-margin:20px', button(250))).toEqual({ px: 200, is: 50, gone: false });
    expect(await page('width:200px;height:40px', box('position:absolute', button(250)))).toEqual({ px: 200, is: 50, gone: false });
    expect(await page('height:5px', button(100, 'margin-top:9px'))).toMatchObject({ px: 0, is: 13, gone: true });
    expect(await page('width:200px;border-right:20px solid;rotate:180deg', button(219))).toMatchObject({ is: 'edge' });
  });
  it('and still at that of the window where the page hides its overflow', async () => {
    expect(await page('contain:paint;width:900px;overflow:hidden', button(100, 'margin-left:250px'))).toEqual([30]);
    expect(await page('contain:paint;width:200px;overflow:hidden', button(250))).toEqual([50]);
  });
  it('nothing is said of its edge where a box that may hold the content may hide it, nor of a fixed box, which the page alone cuts, as anywhere', async () => {
    const svg = `<svg style="position:absolute;left:0;top:0" width="200" height="20"><foreignObject width="200" height="20">${button(180)}</foreignObject></svg>`;
    expect(await page('contain:paint;width:100px', box('will-change:transform;width:50px;height:20px;overflow:hidden', svg))).toEqual(['edge']);
    expect(await page('contain:paint;width:200px', box('position:fixed;left:0;top:0', button(250)))).toEqual(['whole']);
  });
  it('for the text spacing: a text that it moves past the window fails nothing', async () => {
    const page = (width: number) => spaced(`<style>html{contain:paint;width:${width}px}</style><p style="margin:0;white-space:nowrap;width:max-content;font-size:12px">${'Test input '.repeat(5)}</p>`);
    const { before, after, faults } = await page(900);
    expect([before, after, faults]).toEqual([['whole'], ['whole'], []]);
    expect((await page(319)).faults).toHaveLength(1);
  });
});

describe.concurrent('where a scrolling starts, by the writing mode', () => {
  const MODES = ['horizontal-tb', 'vertical-rl', 'vertical-lr', 'sideways-rl', 'sideways-lr'];
  const FLOWS = ['block', 'block;-webkit-box-orient:horizontal;-webkit-box-direction:reverse', 'list-item', 'grid', 'block ruby', ...['row', 'row-reverse', 'column', 'column-reverse'].flatMap((way) => ['nowrap', 'wrap', 'wrap-reverse'].map((wrap) => `flex;flex-flow:${way} ${wrap}`)), 'inline-flex;flex-flow:column-reverse',
    ...['horizontal', 'vertical'].flatMap((orient) => ['normal', 'reverse'].map((way) => `-webkit-box;-webkit-box-orient:${orient};-webkit-box-direction:${way}`))];
  it.each(MODES)('a region in %s: what it scrolls to is whole, and what lies past its start is cut, in each kind of box', async (mode) => {
    await on('<main></main>', async (page) => {
      for (const direction of ['ltr', 'rtl']) for (const flow of FLOWS) {
        // the browser's own answer: the sides it scrolls to; then a button 7 px past each of the others, and one at each end
        const sides = await page.evaluate(([css, buttonAt]) => {
          const main = document.querySelector('main')!;
          main.innerHTML = `<div style="${css}"><div style="width:400px;height:300px;flex:none;position:relative">${buttonAt}</div></div>`;
          const region = main.firstElementChild!;
          region.scrollTo(-9999, -9999);
          const least = [region.scrollLeft, region.scrollTop];
          region.scrollTo(9999, 9999);
          const most = [region.scrollLeft, region.scrollTop];
          region.scrollTo(0, 0);
          return [least[0]! < 0 ? 'right' : 'left', least[1]! < 0 ? 'bottom' : 'top', most[0]! - least[0]! >= 250 && most[1]! - least[1]! >= 250];
        }, [`overflow:auto;width:100px;height:50px;writing-mode:${mode};direction:${direction};display:${flow}`, button(20, 'position:absolute')] as const);
        const put = async (css: string) => {
          await page.evaluate((css) => { document.querySelector('button')!.style.cssText += `;inset:auto;${css}`; }, css);
          return verdicts(readPageContent(await page.evaluate(contentAt, {}), 'reflow'))[0];
        };
        const [x, y, scrolls] = sides;
        const corners = [await put('left:0;top:0'), await put('right:0;bottom:0'), await put('left:0;bottom:0'), await put('right:0;top:0')];
        expect([direction, flow, scrolls, corners, await put(`${x}:-7px;top:9px`), await put(`left:9px;${y}:-7px`)]).toEqual([direction, flow, true, ['whole', 'whole', 'whole', 'whole'], 7, 7]);
      }
    });
  });

  // <html>'s and <body>'s: which of them the page takes, and so whether it scrolls to what is past its left side, is the browser's answer
  it.each(MODES.flatMap((html) => MODES.map((body) => [html, body])))('a page whose <html> is in %s and whose <body> in %s', async (html, body) => {
    for (const contain of ['', 'html{contain:style}', 'body{contain:style}', 'html{overflow:auto}', 'body{display:flex;flex-direction:row-reverse}']) {
      const page = (css: string) => on(`<style>html{writing-mode:${html}}body{writing-mode:${body}}${contain}</style>${box('width:900px;height:20px;flex:none', '')}${button(100, `position:absolute;top:0;${css}`)}`, async (page) => {
        const fromRight = await page.evaluate(() => { scrollTo(-9999, 0); const least = scrollX; scrollTo(0, 0); return least < 0; });
        return [fromRight, ...verdicts(readPageContent(await page.evaluate(contentAt, {}), 'reflow'))];
      });
      const [left, right] = [await page('left:-300px'), await page('left:520px')];
      expect([contain, left, right]).toEqual([contain, ...(left[0] === true ? [[true, 'whole'], [true, 300]] : [[false, 300], [false, 'whole']])]);
    }
  });

  it.each([
    ['the page of the issue', button(100, 'margin-right:700px'), '', 'whole'],
    ['scrolled', button(100, 'margin-right:350px'), '<script>scrollTo(-200, 0)</script>', 'whole'],
    ['scrolled, past its start', button(100, 'margin-right:-30px'), '<script>scrollTo(-200, 0)</script>', 30],
    ['past its start', button(100, 'margin-right:-30px'), '', 30],
    ['one that hides its overflow', button(100, 'margin-right:250px'), '<style>html{overflow:hidden}</style>', 30],
    ['past its start by the one px that it may scroll farther', button(100, 'margin-right:-1.4px'), '', 'edge'],
    ['one that hides its overflow does not', button(100, 'margin-right:-1.4px'), '<style>html{overflow:hidden}</style>', 1],
    ['a fixed box', box('position:fixed;top:0;left:-30px', button(100)), '', 30],
    ['a sticky one past its start, once it is scrolled', button(100, 'position:sticky;right:-70px'), '<script>scrollTo(-200, 0)</script>', 'edge'],
  ])('a page that starts at the right: %s', async (_, inner, more, is) => {
    expect(await said(`<style>html{writing-mode:vertical-rl}</style>${more.startsWith('<style') ? more : ''}${box('width:900px;height:9px', inner)}${more.startsWith('<script') ? more : ''}`)).toBe(is);
  });

  it('what layout containment puts past the end of such a page is cut, and what it holds is whole', async () => {
    const page = (right: number) => said(`<style>html{writing-mode:vertical-rl}</style>${box('width:500px;height:20px;contain:layout', button(100, `position:absolute;right:${right}px`))}`);
    expect([await page(390), await page(420), await page(800)]).toEqual(['whole', 20, 400]);
    // too far out to tell where that end is
    expect(await said(`<style>html{writing-mode:vertical-rl}</style>${box('width:2000000px;height:20px;contain:layout', button(100, 'position:absolute;right:2000100px'))}`)).toBe('end');
  });
});

describe.concurrent('where a box that is not drawn plain cuts', () => {
  const thick = (width: number, css = '') => box('transform:scale(4);transform-origin:0 0', box(`overflow:hidden;width:100px;height:21.48px;border:42px solid;${css}`, button(width)));
  it('a thick border of a box that is drawn larger: its drawn width is not told exactly, so a loss that small is none', async () => {
    // it lies along the top edge, 9 px of 21 high, and nothing of it is lost
    expect([await said(thick(50)), await said(thick(50, 'padding-top:1px')), await said(thick(130))]).toEqual(['edge', 'whole', 120]);
    // across, the drawn width is told: the box holds 100 px
    expect([await said(thick(100, 'padding-top:1px')), await said(thick(101, 'padding-top:1px'))]).toEqual([expect.toBeOneOf(['whole', 'edge']), 4]);
  });

  const turned = (turn: string, css: string, inner: string) => box('padding:20px', box(`position:relative;width:100px;height:40px;overflow:hidden;${css};${turn}`, inner));
  const inside = (left: number, width = 20) => button(width, `position:absolute;top:5px;left:${left}px`);
  it.each(['transform:rotate(180deg)', 'transform:scaleX(-1)', 'rotate:180deg', 'scale:-1 1', 'transform:scale(-1,1.5)'])('which side a border is on is not told of a box that is mirrored or turned by a half (%s)', async (turn) => {
    const page = (left: number, width?: number) => shown(turned(turn, 'border-left:20px solid', inside(left, width)));
    // the first beside the border, the other at the far side, where the border would be if it were not turned
    expect([await page(0), await page(78)]).toEqual([{ px: 20, is: 'whole', gone: undefined }, { px: 20, is: 'edge', gone: undefined }]);
    expect(await page(40)).toEqual({ px: 20, is: 'whole', gone: undefined });
    // past the border box: cut, whichever side has it, unless what is left of it lies where the border may be
    expect(await page(60, 60)).toEqual({ px: expect.toBeOneOf([40, 41]), is: 20, gone: false });
    expect(await page(95, 40)).toMatchObject({ is: 'edge' });
    // the same border all round: only the drawn size is not exact
    const even = (left: number) => shown(turned(turn, 'border:20px solid', inside(left)));
    expect([await even(0), await even(80), await even(90)]).toEqual([{ px: 20, is: 'whole', gone: undefined }, { px: 20, is: 'whole', gone: undefined }, { px: expect.toBeOneOf([10, 11]), is: 10, gone: false }]);
  });

  it.each(['transform:rotate(90deg)', 'transform:rotate(20deg)', 'transform:skewX(9deg)', 'transform:skewY(9deg)', "offset-path:path('M150 90L240 180');offset-distance:9px", 'transform:rotateY(180deg)', 'transform:perspective(200px) rotateX(9deg)'])('nothing is said to be cut by a border of a box that is turned another way (%s)', async (turn) => {
    for (const left of [-15, 0, 78, 95, 300]) expect([left, await said(turned(turn, 'border-left:20px solid', inside(left)))]).toEqual([left, 'edge']);
    // nor where it is turned with a box around it
    expect(await said(box(`width:200px;${turn}`, turned('', 'border:20px solid', inside(-15))))).toBe('edge');
    // one that has no border cuts at its own edge
    expect([await said(turned(turn, '', inside(300)))]).toEqual([expect.any(Number)]);
  });

  it.each(['table', 'inline-table'])('a table whose borders collapse, or that has a caption, cuts at its border box, and any other inside its border (display: %s)', async (display) => {
    const table = (css: string, left: number, head = '', inCaption = false) => {
      const shifted = box('margin:0 -99px 0 0', button(60, `position:relative;left:${left}px`));
      return shown(`<div style="padding:20px 0 0 60px"><table style="display:${display};table-layout:fixed;width:140px;border:20px solid;border-spacing:0;overflow:hidden;${css}">${inCaption ? `<caption style="text-align:left">${shifted}</caption>` : head}<tr><td style="padding:0;height:20px">${inCaption ? '' : shifted}</table></div>`);
    };
    const [caption, folded] = ['<caption style="height:9px"></caption>', '<tbody style="display:contents"><tr style="display:table-caption"><td></td></tr></tbody>'];
    // each button starts where the table lets the last of it show, and then 9 px before
    for (const [name, page] of [
      ['collapsed', (more: number) => table('border-collapse:collapse', -20 - more)],
      ['collapsed, with a caption', (more: number) => table('border-collapse:collapse', -20 - more, caption)],
      ['with a caption', (more: number) => table('', -20 - more, caption)],
      ['with a caption in what has no box', (more: number) => table('', -20 - more, folded)],
      ['in its caption', (more: number) => table('', -more, '', true)],
      ['neither', (more: number) => table('', -more)],
      ['nor a caption in what has no box', (more: number) => table('', -more, '<tbody style="display:contents"><tr><td></td></tr></tbody>')],
      ['a caption that is not shown', (more: number) => table('', -more, '<caption style="display:none"></caption>')],
    ] as const) expect([name, (await page(0)).is, await page(9)]).toEqual([name, 'whole', { px: expect.toBeOneOf([51, 52]), is: 9, gone: false }]);
  });

  it('a cell of a table whose borders collapse has a part of the border alone, and nothing is said to be cut within that', async () => {
    const cell = (css: string, left: number, table = 'border-collapse:collapse') => shown(`<div style="padding:20px 0 0 60px"><table style="border-spacing:0;table-layout:fixed;width:140px;${table}"><td style="padding:0;height:20px;overflow:hidden;${css}">${button(60, `position:relative;left:${left}px`)}</table></div>`);
    for (const css of ['border:2px solid', 'border:5px solid', 'border:20px solid', 'border:3px solid;border-left-width:21px']) expect([css, (await cell(css, 0)).is, (await cell(css, 200)).is]).toEqual([css, 'whole', expect.any(Number)]);
    // the half of 20 px: what is cut within it, and past it
    expect([await cell('border:20px solid', -9), await cell('border:20px solid', -19)]).toEqual([{ px: expect.toBeOneOf([51, 52]), is: 'edge', gone: undefined }, { px: expect.toBeOneOf([41, 42]), is: 9, gone: false }]);
    // the border of a table that is wider than its cell's, and a cell of a table that is none of its own
    expect([(await cell('border:2px solid', 0, 'border-collapse:collapse;border:20px solid')).is, (await cell('border:20px solid', -9, '')).is]).toEqual(['whole', 9]);
    expect(await said(box('border-collapse:collapse', box('border-collapse:separate;display:table-cell;border:20px solid;height:20px;overflow:hidden', button(60))))).toBe('whole');
  });

  it('a box in such a table that is no cell cuts inside its own border, and a cell in a row that says otherwise is one', async () => {
    expect(await said(box('border-collapse:collapse', box('width:50px;border:20px solid;overflow:hidden', button(60))))).toBe(10);
    expect(await said(`<table style="border-collapse:collapse;border-spacing:0"><tr style="border-collapse:separate"><td style="border-collapse:collapse;border:20px solid;padding:0;height:20px;overflow:hidden">${button(60, 'position:relative;left:-9px')}</table>`)).toBe('edge');
  });
  it('nor is a cell told to hold all of what goes past it by less than a px: the browser tells its part of the border in whole px', async () => {
    const page = (cell: string, size: string, css: string) => said(`<table style="border-collapse:collapse;border-spacing:0;margin:40px;border:5px solid"><td style="border:1px solid"><td style="border:5px solid"><tr><td style="border:1px solid"><td style="position:relative;padding:0;overflow:hidden;${cell}"><div style="${size}"></div><button aria-label="Test input" style="position:absolute;border:0;padding:0;width:21px;height:11px;${css}"></button></table>`);
    expect(await page('border-top:32.5px solid', 'width:123.27px;height:12.78px', 'right:-.74px;top:0')).toBe('edge');
    expect(await page('border:1px solid', 'width:43.24px;height:68.71px', 'left:0;bottom:-.62px')).toBe('edge');
  });
  it('a cell that is drawn larger: nothing is said to be cut within its border', async () => {
    const cell = (left: number) => said(box('transform:scale(2);transform-origin:0 0;padding-left:30px', `<table style="border-collapse:collapse;border-spacing:0"><td style="border:20px solid;padding:0;width:90px;height:20px;overflow:hidden">${button(60, `position:relative;left:${left}px`)}</table>`));
    expect([await cell(9), await cell(-9)]).toEqual(['whole', 'edge']);
  });
  it.each(['left', 'top', 'right', 'bottom'])('a box with a border at the %s alone cuts inside it, drawn plain or not', async (side) => {
    const page = (turn: string) => said(turned(turn, `border-${side}:20px solid`, `<button aria-label="Test input" style="position:absolute;border:0;padding:0;width:20px;height:20px;top:10px;left:40px;${side}:-10px;${side === 'right' ? 'left:auto' : side === 'bottom' ? 'top:auto' : ''}"></button>`));
    expect([await page(''), await page('transform:scale(1.5);transform-origin:0 0')]).toEqual([10, 15]);
  });
  it('which side a border is on is not told of a box that is mirrored upside down either', async () => {
    const page = (css: string) => said(turned('scale:1 -1', 'border-top:20px solid', button(20, `position:absolute;left:5px;${css}`)));
    expect([await page('top:0'), await page('bottom:0')]).toEqual(['whole', 'edge']);
    expect(await said(turned('scale:1 -1', 'border-bottom:20px solid', button(20, 'position:absolute;left:5px;top:0')))).toBe('edge');
  });
  it('how wide a border can be drawn in a box turned another way is told from its shorter side', async () => {
    const page = (size: string, css: string, turn = 'rotate(90deg)') => said(box('padding:80px 0 0 80px', `<div style="position:relative;overflow:hidden;${size};transform:${turn}"><button aria-label="Test input" style="position:absolute;border:0;padding:0;width:5px;height:9px;${css}"></button></div>`));
    expect(await page('width:100px;height:40px;border:10px solid', 'left:40px;top:-4px')).toBe('edge');
    expect(await page('width:40px;height:100px;border:10px solid', 'top:40px;left:-4px')).toBe('edge');
    // 89.5 px, which the browser gives as 90: a border drawn 160 px wide, and a button 0.8 px in it
    expect(await page('width:9.5px;height:9.5px;border:40px solid', 'left:2px;top:-.2px', 'rotate(90deg) scale(4)')).toBe('edge');
  });
  it('what lies in the border of a mirrored box with a margin to its clip edge is not told', async () => {
    const page = (left: number) => said(turned('scale:-1 1', 'border-left:20px solid;overflow:clip;overflow-clip-margin:5px', inside(left)));
    expect([await page(40), await page(78)]).toEqual(['whole', 'margin']);
  });
  it('an <svg> with a border that hides its overflow', async () => {
    expect(await said(`<svg width="100" height="20" style="display:block;border:5px solid;box-sizing:content-box"><foreignObject width="200" height="20" style="overflow:visible">${button(150)}</foreignObject></svg>`)).toBe(45);
  });

  it('what is well inside such a box is whole, where it is not turned in three dimensions', async () => {
    const page = (turn: string) => said(turned(turn, 'width:100px;height:100px;border:1px solid', button(20, 'position:absolute;top:45px;left:40px')));
    for (const [turn, is] of [['rotate(90deg)', 'whole'], ['rotate(20deg)', 'whole'], ['skewX(9deg)', 'whole'], ['rotateY(180deg)', 'edge']]) expect([turn, await page(`transform:${turn}`)]).toEqual([turn, is]);
  });

  it('a region that scrolls: its own box, cut by a box around it, is told no better than where it clips', async () => {
    const page = (turn: string, outer: number) => said(box(`width:${outer}px;overflow:hidden`, box(`width:100px;height:40px;overflow:auto;border-left:20px solid;${turn}`, box('width:300px', button(20)))));
    expect([await page('', 119), await page('', 125), await page('', 90)]).toEqual(['whole', 'whole', 'whole']); // it shows in full in all three (#340)
    // what shows of the region is in view: the button is not parked
    expect(await shown(box('width:90px;overflow:hidden', box('width:100px;height:40px;overflow:auto;border-left:20px solid', box('width:300px', button(20)))))).toEqual({ px: 20, is: 'whole', gone: undefined });
    expect(await shown(box('width:90px;overflow:hidden', box('width:100px;height:40px;overflow:auto', box('width:300px', button(20, 'margin-left:280px')))))).toEqual({ px: 0, is: 10, gone: false });
    // mirrored, the border is at the right, and may be cut off with nothing lost
    for (const turn of ['transform:scaleX(-1)', 'rotate:180deg']) expect([turn, await page(turn, 90), await page(turn, 105), await page(turn, 125)]).toEqual([turn, 'edge', 'whole', 'whole']);
  });

  it('that is told as such of a text too, whatever else is not known of it', async () => {
    const text = '<p style="margin:0;width:50px;letter-spacing:calc(1px + 10%)">Test</p>';
    const page = (outer: number) => said(box(`width:${outer}px;overflow:hidden`, box('width:100px;height:40px;overflow:auto;border-left:20px solid;transform:scaleX(-1)', text)));
    expect([await page(125), await page(105), await page(90)]).toEqual(['whole', 'whole', 'edge']);
  });
  it('a region that is drawn larger, with a border and paint containment: what is in it is whole', async () => {
    for (const axes of ['auto', 'auto hidden', 'hidden auto']) expect([axes, await said(box('transform:scale(4);transform-origin:0 0', box(`contain:paint;overflow:${axes};width:40.48px;height:40.48px;border:42px solid`, button(20, 'margin:5px'))))]).toEqual([axes, 'whole']);
  });
  it('what lies past the start of such a region by no more than its border can be off is not told, on either axis', async () => {
    // 105.48 px, which the browser gives as 105: its border is 42 px wide, and is drawn 168
    const page = (css: string, at: string) => said(box('transform:scale(4);transform-origin:0 0', box(`overflow:auto;border:42px solid;${css}`, button(9, at))));
    expect([await page('width:21.48px;height:50px', 'margin-top:5px'), await page('width:50px;height:21.48px', 'margin-left:5px')]).toEqual(['edge', 'edge']);
  });
  // The browser may scroll one px farther than its answer from the right or the bottom, where a size is no whole number. One of its
  // px is drawn as large as the region is, but no larger with a zoom, as it scrolls by px of the window
  it.each([['across', 'direction:rtl', 'direction:ltr', 'right', 'left'], ['down', 'display:flex;flex-direction:column-reverse', '', 'bottom', 'top']])('a loss past a start at the right or the bottom is told from one px of the scrolling on: %s', async (_, back, forth, far, near) => {
    const page = (drawn: string, start: string, side: string, by: number, size = 'width:60px;height:60px') => said(box(`padding:40px;${drawn}`, box(`overflow:auto;${size};${start}`, `<div style="position:relative;flex:none;width:300px;height:300px"><button aria-label="Test input" style="position:absolute;border:0;padding:0;width:2px;height:2px;left:9px;top:9px;${far}:auto;${near}:auto;${side}:${-by}px"></button></div>`)));
    expect([await page('', back, far, 0.9), await page('', back, far, 1.8)]).toEqual(['edge', 2]);
    const larger = 'transform:scale(3);transform-origin:0 0';
    expect([await page(larger, back, far, 0.9), await page(larger, back, far, 1.8)]).toEqual(['edge', 5]);
    expect([await page('', forth, near, 0.9), await page(larger, forth, near, 0.9)]).toEqual([1, 3]);
    expect(await page('zoom:3', back, far, 0.9)).toBe(3);
    // the size of a small one is told to half a px, which is no matter where it is drawn plain
    expect(await page('', back, far, 1.6, 'width:3px;height:3px')).toBe(2);
  });

  it('nor is it told where the scrolling of a mirrored or turned region starts', async () => {
    const page = (turn: string, css: string) => said(box('padding:60px', box(`width:100px;height:40px;overflow:auto;${turn}`, box('width:300px', button(20, css)))));
    for (const turn of ['transform:scaleX(-1)', 'rotate:180deg', 'transform:rotate(20deg)']) expect([turn, await page(turn, 'margin-left:200px'), await page(turn, 'margin-left:-30px'), await page(turn, 'margin-left:40px')]).toEqual([turn, 'edge', 'edge', turn.includes('20deg') ? expect.anything() : 'whole']);
    expect([await page('', 'margin-left:200px'), await page('', 'margin-left:-30px')]).toEqual(['whole', 30]);
  });
  it.each([['hidden auto', 'margin-top:60px', 'margin-left:110px'], ['auto hidden', 'margin-left:200px', 'margin-top:50px']])('nor of one that scrolls one way alone (overflow: %s)', async (overflow, scrolled, hidden) => {
    const page = (turn: string, css: string) => said(box('padding:60px', box(`width:100px;height:40px;overflow:${overflow};${turn}`, box('width:300px;height:200px;overflow:clip', button(20, css)))));
    expect([await page('scale:-1 -1', scrolled), await page('', scrolled), await page('scale:-1 -1', hidden)]).toEqual(['edge', 'whole', expect.any(Number)]);
  });

  it('a mirrored box that is folded is hidden on purpose; one that may be is no verdict', async () => {
    const page = (css: string) => at(box(`width:100px;height:0;overflow:hidden;transform:scaleX(-1);${css}`, button(20))).then(verdicts);
    expect([await page(''), await page('border-top:2px solid')]).toEqual([[], ['edge']]);
  });
});

describe.concurrent('a box that overflow does not apply to cuts nothing', () => {
  const CLIPPING = ['block', 'flow-root', 'inline-block', 'list-item', 'flow-root list-item', 'inline flow-root list-item', 'flex', 'inline-flex', 'grid', 'inline-grid', 'table', 'inline-table', 'table-cell', 'table-caption', 'block ruby', '-webkit-box', '-webkit-inline-box'];
  const NOT = ['inline', 'inline list-item', 'ruby', 'ruby-text', 'contents', 'table-row', 'table-row-group', 'table-header-group', 'table-footer-group'];
  const STYLES = ['overflow:hidden', 'overflow:clip', 'overflow-x:clip', 'overflow-x:hidden', 'overflow:auto', 'overflow:scroll', 'contain:paint', 'contain:content', 'contain:strict', 'content-visibility:auto'];
  // the button starts 20 px before the box
  it.each([...CLIPPING.map((d) => [d, true] as const), ...NOT.map((d) => [d, false] as const)])('display: %s', async (display, cuts) => {
    for (const style of STYLES) for (const inner of ['', 'display:table-cell']) {
      const result = await on(box('padding-left:50px', box(`width:100px;height:30px;display:${display};${style}`, box(inner, button(40, 'position:relative;left:-20px')))), async (page) => {
        await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
        const reached = await page.evaluate(() => { const { left, top } = document.querySelector('button')!.getBoundingClientRect(); return document.elementsFromPoint(left + 1, top + 4)[0]?.localName === 'button'; });
        return [reached, ...verdicts(readPageContent(await page.evaluate(contentAt, {}), 'reflow'))];
      });
      // a table never scrolls, and shows what runs out of it where one of its axes would
      const cut = cuts && !(/table$/.test(display) && /^overflow.*(auto|scroll|x:hidden)/.test(style));
      expect([style, inner, ...result]).toEqual([style, inner, !cut, cut ? 20 : 'whole']);
    }
  });
  it.each(NOT.filter((d) => d !== 'contents'))('content in a box of display: %s that hides its overflow is judged by the boxes around that one', async (display) => {
    expect(await said(box('width:50px;overflow:hidden', box(`display:${display};overflow:hidden`, button(80))))).toBe(30);
  });
});

describe.concurrent('an element without a box has no place of its own', () => {
  it.each(['absolute', 'fixed', 'sticky;left:0'])('position: %s with display: contents', async (position) => {
    const page = (outer: string) => shown(box(outer, box(`display:contents;position:${position}`, button(90))));
    expect(await page('width:50px;height:40px;overflow:hidden')).toEqual({ px: 50, is: 40, gone: false });
    expect(await page('width:50px;height:40px')).toEqual({ px: 90, is: 'whole', gone: undefined });
    const { scrolls } = await at(box(`display:contents;position:${position}`, button(400)));
    expect(scrolls).toEqual([{ element: 'body > div:nth-of-type(1) > button:nth-of-type(1)', by: 80 }]);
  });
  it('a sticky one keeps to no side of a page that a script has scrolled', async () => {
    expect(await said(box('width:900px', box('display:contents;position:sticky;left:0', button(50, 'margin-left:-9px'))) + '<script>scrollTo(200, 0)</script>')).toBe(9);
  });
});

describe.concurrent('what makes the page scroll is told from where its scrolling starts', () => {
  const by = (body: string) => at(body).then((c) => c.scrolls.map((s) => [s.element.replace(/^body > |:nth-of-type\(1\)/g, ''), s.by]));
  it.each([0, 200, 570])('a page that a script scrolled by %d px', async (x) => {
    const go = `<script>scrollTo(${x}, 0)</script>`;
    expect(await by(box('width:900px;height:9px', '') + go)).toEqual([['div', 580]]);
    expect(await by(box('width:500px;height:9px', box('width:900px;height:9px', '')) + go)).toEqual([['div', 180], ['div > div', 580]]);
    // a text too: what the page is too wide by is its end
    const [[element, px], ...more] = await by(`<p style="margin:0;white-space:nowrap">${'Test input '.repeat(80)}</p>${go}`) as [[string, number], ...unknown[]];
    expect([element, px, more]).toEqual(['p', await on(`<p style="margin:0;white-space:nowrap">${'Test input '.repeat(80)}</p>`, (page) => page.evaluate(() => document.documentElement.scrollWidth - 320)), []]);
  });
  it('a sticky box that the scrolling moved is no such, and what only it can be is named by the page', async () => {
    const bar = box('position:sticky;left:0;width:320px;height:9px', '');
    expect(await by(box('position:sticky;left:0;width:900px;height:9px', ''))).toEqual([['div', 580]]);
    expect(await by(box('width:300px', box('position:sticky;right:0;width:900px;height:9px', '')) + '<script>scrollTo(200, 0)</script>')).toEqual([['html', 580]]);
    expect(await by(box('width:900px', bar) + '<script>scrollTo(200, 0)</script>')).toEqual([['div', 580]]);
    expect(await by(box('width:300px', box('position:sticky;left:0;width:900px;height:9px', '')) + '<script>scrollTo(200, 0)</script>')).toEqual([['html', 580]]);
    expect(await by(box('width:300px', box('position:sticky;top:0;width:900px;height:9px', '')) + '<script>scrollTo(200, 0)</script>')).toEqual([['div > div', 580]]);
  });
  it.each([0, -200])('a page that starts at the right, scrolled by %d px: what goes past its left side', async (x) => {
    expect(await by(`<style>html{writing-mode:vertical-rl}</style>${box('width:900px;height:9px', '')}${button(100, 'position:absolute;top:0;right:-50px')}<script>scrollTo(${x}, 0)</script>`)).toEqual([['body', 580]]);
  });
  it('a page of which the browser names no scrolling element: by what goes past the window as it is drawn', async () => {
    await on('', async (page) => {
      await page.setContent(`<title>Test input</title><style>html,body{overflow:auto}body{margin:0;width:900px;height:9px}</style><script>scrollTo(200, 0)</script>`);
      expect(await page.evaluate(() => document.scrollingElement)).toBeNull();
      expect((await page.evaluate(contentAt, {})).scrolls).toEqual([{ element: 'body', by: 580 }]);
    });
  });
});

// Review of pull request #337: where two of the rules above meet
describe.concurrent('a region that scrolls, in an <html> that cuts what runs out of it', () => {
  // the region is 250 px wide, from the left side of an <html> of 200, and scrolls by 30 px
  const region = (css: string, more = '', go = 0) => `<style>html{contain:paint;width:200px}</style>${box(`width:250px;height:40px;overflow:auto;${more}`, `${button(20, css)}${box('width:280px;height:1px', '')}`)}<script>document.querySelector('div').scrollTo(${go}, 0)</script>`;
  it('what shows in it, or can be scrolled into view, is whole', async () => {
    expect(await shown(region(''))).toEqual({ px: 20, is: 'whole', gone: undefined });
    expect(await shown(region('margin-left:205px'))).toEqual({ px: 0, is: 'whole', gone: undefined });
  });
  it('what the scrolling does not bring in is, by its own loss', async () => {
    expect(await shown(region('margin-left:220px'))).toEqual({ px: 0, is: 10, gone: false });
    expect(await shown(region('margin-left:260px'))).toEqual({ px: 0, is: 50, gone: true });
    expect(await shown(region('', 'margin-left:210px'))).toMatchObject({ px: 0, gone: true });
  });
  it('the same once a script has scrolled the region', async () => {
    expect([await said(region('', '', 30)), await said(region('margin-left:205px', '', 30)), await said(region('margin-left:220px', '', 30))]).toEqual(['whole', 'whole', 10]);
  });
  it.each([0, -30])('from the right, scrolled by %d px', async (go) => {
    const page = (css: string) => said(region(css, 'direction:rtl;margin-left:-50px', go).replace('width:200px', 'width:200px;margin-left:50px'));
    expect([await page(''), await page('margin-right:205px'), await page('margin-right:220px')]).toEqual(['whole', 'whole', 10]);
  });
  it('gone where none of it is left at that side, and 1.5 px of a loss is not told', async () => {
    expect(await shown(region('margin-right:260px', 'direction:rtl;margin-left:-50px').replace('width:200px', 'width:200px;margin-left:50px'))).toEqual({ px: 0, is: 50, gone: true });
    expect([await said(region('margin-left:211.5px')), await said(region('margin-left:213px'))]).toEqual(['edge', 3]);
  });
  it('nor is it cut by the page, where that hides its overflow and the region runs past it too', async () => {
    const page = (css: string) => said(region(css, 'margin-left:100px').replace('width:200px', 'width:300px;overflow:hidden'));
    expect([await page(''), await page('margin-left:260px')]).toEqual(['whole', 50]);
  });
  it('up and down from the bottom', async () => {
    const page = (css: string) => said(`<style>html{contain:paint;height:200px}</style>${box('height:150px', '')}${box('display:flex;flex-direction:column-reverse;width:90px;height:80px;overflow:auto', box('flex:none;height:109px;overflow:clip', button(20, css)))}`);
    expect([await page(''), await page('margin-top:100px')]).toEqual(['whole', 30]);
  });
  it.each([0, 29])('up and down, scrolled by %d px', async (go) => {
    const page = (top: number) => `<style>html{contain:paint;height:50px}</style>${box('width:90px;height:80px;overflow:auto', box('display:flow-root;height:109px', button(20, `margin-top:${top}px`)))}<script>document.querySelector('div').scrollTo(0, ${go})</script>`;
    // how far it is scrolled, and where the first button is drawn then: 9 px high, it shows at the top alone
    expect(await on(page(0), (p) => p.evaluate(() => [document.querySelector('div')!.scrollTop, document.querySelector('button')!.getBoundingClientRect().top]))).toEqual([go, go === 0 ? 0 : -29]);
    expect([await shown(page(0)), await shown(page(65)), await shown(page(100))]).toEqual([
      { px: go === 0 ? 20 : 0, is: 'whole', gone: undefined }, { px: go === 0 ? 0 : 20, is: 'whole', gone: undefined }, { px: 0, is: 30, gone: true }]);
  });
  it('nothing is told of a region that is not drawn plain, but where all of it is out of view', async () => {
    const scaled = 'transform:scale(1.1);transform-origin:0 0;';
    expect(await said(region('margin-left:260px', scaled))).toBe('edge');
    expect(await shown(region('', `${scaled}margin-left:210px`))).toMatchObject({ px: 0, gone: true });
  });
  it('a sticky button keeps to its side of the region: what the scrolling brings in is not told of it', async () => {
    expect(await said(region('position:sticky;left:225px'))).toBe('edge');
  });
  it('one more than a million px out is not told', async () => {
    expect([await said(region('margin-left:260px').replace('width:280px', 'width:900280px').replace('margin-left:260px', 'margin-left:900260px')), await said(region('margin-left:1000260px').replace('width:280px', 'width:1000280px'))]).toEqual([50, 'edge']);
  });
  it('a loss that may be the blank after the last letter is none', async () => {
    const page = (spacing: number) => said(`<style>html{contain:paint;height:50px}</style>${box('width:90px;height:80px;overflow:auto', box(`writing-mode:vertical-rl;height:max-content;white-space:nowrap;letter-spacing:${spacing}px`, 'ABCDEFGHIJKL'))}`);
    expect([await page(40), await page(4)]).toEqual(['edge', 30]);
  });
  it('a region inside another: what both of them scroll by counts', async () => {
    const nested = (css: string) => said(`<style>html{contain:paint;width:200px}</style>${box('width:250px;height:60px;overflow:auto', box('width:290px', box('width:250px;height:40px;overflow:auto', `${button(20, css)}${box('width:280px;height:1px', '')}`)))}`);
    expect([await nested('margin-left:220px'), await nested('margin-left:260px')]).toEqual(['edge', 10]);
  });
});

describe.concurrent('a region that scrolls one way alone and is turned by a quarter', () => {
  const page = (overflow: string, css: string, turn = 'rotate(90deg)', around = '') => said(box(`padding:60px 0 0 160px;${around}`, box(`width:100px;height:40px;overflow:${overflow};transform:${turn};transform-origin:0 0`, box('width:300px;height:200px;overflow:clip', button(20, css)))));
  it.each([['auto hidden', 'margin-left:200px', 'margin-top:50px'], ['hidden auto', 'margin-top:60px', 'margin-left:110px']])('no verdict on what is outside the part that shows (overflow: %s)', async (overflow, scrolled, hidden) => {
    for (const turn of ['rotate(90deg)', 'rotate(-90deg)', 'rotate(20deg)']) expect([turn, await page(overflow, scrolled, turn), await page(overflow, hidden, turn), await page(overflow, 'margin-left:20px;margin-top:9px', turn)]).toEqual([turn, 'edge', 'edge', 'whole']);
  });
  it('one with a border, whose edges are not told at all, cuts nothing of what shows in it, nor what a box around it shows', async () => {
    for (const overflow of ['auto', 'auto hidden', 'hidden auto']) expect([overflow, await said(box('padding:60px 0 0 160px', box(`width:100px;height:60px;overflow:${overflow};border:5px solid;transform:rotate(90deg);transform-origin:0 0`, box('width:300px;height:200px', button(20, 'position:relative;left:30px;top:20px')))))]).toEqual([overflow, 'whole']);
    expect(await said(box('padding:60px 0 0 160px', box('width:100px;height:60px;overflow:auto;border:5px solid;transform:rotate(90deg);transform-origin:0 0', box('width:300px;height:200px', button(20, 'margin-left:200px')))))).toBe('edge');
  });
  it('one that scrolls both ways is cut by a box farther out as any region: what shows in it is whole, and the rest is not told', async () => {
    expect(await page('auto', '', 'rotate(90deg)', 'height:60px;overflow:hidden')).toBe('whole');
    expect(await page('auto', 'margin-left:70px', 'rotate(90deg)', 'height:60px;overflow:hidden')).toBe('edge');
  });
  it('nor is it cut by a box farther out, which the scrolling brings it into', async () => {
    expect(await page('auto hidden', 'margin-left:200px', 'rotate(90deg)', 'height:110px;overflow:hidden')).toBe('edge');
  });
});

describe.concurrent('a button is gone where the outermost edge its box may cut at leaves nothing of it, and shows in part where the innermost leaves something', () => {
  // the two mirrors cancel: the border is drawn at the left, but by the walk's bounds there may be one at each side
  const page = (left: number, css: string) => box('padding-top:20px', box('width:100px;transform:scaleX(-1)', box('width:80px;height:20px;border-left:20px solid;transform:scaleX(-1);overflow:hidden', button(10, `position:relative;margin-left:${left}px;${css}`))));
  it('between the two neither is said, nor that it is cut', async () => {
    expect(await shown(page(30, 'top:-3px'))).toEqual({ px: 10, is: 3, gone: false });
    expect(await shown(page(30, 'top:-15px'))).toEqual({ px: 0, is: 15, gone: true });
    // at the side where no border is, and behind the one there is
    expect(await shown(page(65, 'top:-3px'))).toEqual({ px: 10, is: 'edge', gone: undefined });
    expect(await shown(page(-15, 'top:-3px'))).toEqual({ px: 0, is: 'edge', gone: undefined });
    expect(await shown(page(65, 'top:-15px'))).toEqual({ px: 0, is: 15, gone: true });
  });
  it('nor in a region that shows all of that box', async () => {
    expect(await said(box('width:200px;height:60px;overflow:auto', page(65, 'top:-3px')))).toBe('edge');
  });
  it('what each of two boxes may leave counts together', async () => {
    // each of them leaves something of it for sure, and not the same part
    const two = (width: number) => said(box('padding:20px 0 0 40px', box('width:60px;height:20px;overflow:hidden;border-right:20px solid;transform:scaleX(-1)', box(`width:60px;height:20px;overflow:hidden;border-right:20px solid;transform:scaleX(-1);margin-left:${width}px`, button(60, 'position:relative;top:-3px')))));
    expect([await two(0), await two(-45)]).toEqual([expect.any(Number), 'edge']);
  });
  it('so a control that is there at this width alone fails web/reflow where it shows in part, and not where it is parked behind a border', async () => {
    const fails = async (left: number, css: string) => reflowFaults(await at(page(left, css)), await at('')).map((f) => [f.why, f.by]);
    expect([await fails(30, 'top:-3px'), await fails(30, 'top:-15px'), await fails(-15, 'top:-3px')]).toEqual([[['unmatched', 3]], [], []]);
  });
  it('nor is either said of a region whose border may be at the side that shows', async () => {
    expect(await shown(box('width:15px;overflow:hidden', box('width:80px;height:20px;border-left:20px solid;transform:scaleX(-1);overflow:auto', button(80))))).toEqual({ px: 15, is: 'edge', gone: undefined });
  });
  it('a region that is drawn plain is cut by as much as runs out inside its border, and what never shows of it is lost', async () => {
    const page = (left: number) => said(box('width:100px;overflow:hidden', box('width:150px;height:20px;border-right:20px solid;overflow:auto', button(20, `margin-left:${left}px`))));
    expect([await page(0), await page(130)]).toEqual(['whole', 50]);
  });
});

describe.concurrent('whether borders collapse is told by the table of a cell, or by what is around the parts of a table that has none', () => {
  const [C, S] = ['border-collapse:collapse;', 'border-collapse:separate;'];
  type Part = (left: number) => string;
  const cell = (own = ''): Part => (left) => box(`${own}display:table-cell;border:20px solid;overflow:hidden;width:100px;height:40px`, button(100, `position:relative;left:${left}px`));
  const part = (display: string, css: string, inner: Part): Part => (left) => box(`display:${display};border-spacing:0;${css}`, inner(left));
  const row = part('table-row', '', cell());
  const say = async (page: Part, left: number) => said(box('padding:30px', page(left)));
  // the browser cuts at half the border where it collapses, and inside all of it where it doesn't
  it.each([
    ['a row', part('table', C, part('table-row', S, cell()))], ['a row group', part('table', C, part('table-row-group', S, row))], ['a header', part('table', C, part('table-header-group', S, row))], ['a footer', part('table', C, part('table-footer-group', S, row))],
    ['a row of an inline table', part('inline-table', C, part('table-row', S, cell()))], ['an element with display: contents', part('table', C, part('table-row', '', part('contents', S, cell())))], ['the cell', part('table', C, part('table-row', '', cell(S)))],
    ['a row without a table', part('block', C, part('table-row', S, cell()))], ['a row group without a table', part('block', C, part('table-row-group', S, row))],
  ] as [string, Part][])('%s says otherwise, in what collapses them', async (_, page) => {
    expect([await say(page, 0), await say(page, -9), await say(page, -19)]).toEqual(['whole', 'edge', 9]);
  });
  it.each([
    ['a row', part('table', S, part('table-row', C, cell()))], ['a row group', part('table', S, part('table-row-group', C, row))], ['a header', part('table', S, part('table-header-group', C, row))], ['a footer', part('table', S, part('table-footer-group', C, row))], ['a row of an inline table', part('inline-table', S, part('table-row', C, cell()))], ['the cell', part('table', S, part('table-row', '', cell(C)))],
    ['an element with display: contents', part('table', S, part('contents', C, row))],
  ] as [string, Part][])('%s says otherwise, in what does not', async (_, page) => {
    expect([await say(page, 0), await say(page, -9)]).toEqual(['whole', 9]);
  });
  it.each([
    ['a row', part('block', S, part('table-row', '', cell()))], ['a row that says otherwise', part('block', S, part('table-row', C, cell()))], ['a row group', part('block', S, part('table-row-group', '', row))], ['a cell', part('block', S, cell())], ['a cell in a box in a cell of one', part('table', S, part('table-row', '', part('table-cell', '', part('block', '', cell()))))],
  ] as [string, Part][])('nothing is told within the border where no table is around it: %s', async (_, page) => {
    expect([await say(page, 0), await say(page, -9), await say(page, -29)]).toEqual(['whole', 'edge', 9]);
  });
  it('nor within a border at one side of such a cell', async () => {
    const one = (side: string, css: string) => said(box('padding:30px', box(`display:table-cell;border-${side}:20px solid;overflow:hidden;width:100px;height:40px`, button(100, `position:relative;${css}`))));
    expect([await one('left', 'left:-9px'), await one('top', 'top:-9px')]).toEqual(['edge', 'edge']);
  });
  it('but in such a cell without a border all is', async () => {
    expect(await said(box('padding:30px', box('transform:rotate(90deg);transform-origin:0 0;width:100px;margin-left:50px', box('display:table-cell;overflow:hidden;width:100px;height:40px', button(100, 'position:relative;left:-9px')))))).toBe(9);
  });
  // a closed shadow tree looks like none
  it.each(['open', 'closed'])('nor in a table of a shadow tree around the cell (%s)', async (mode) => {
    const page = (left: number) => said(`<div>${cell(S)(left)}</div><script>document.querySelector('div').attachShadow({ mode: '${mode}' }).innerHTML = '<div style="display:table;border-collapse:collapse;border-spacing:0;margin:30px"><slot></slot></div>'</script>`);
    expect([await page(0), await page(-9), await page(-19)]).toEqual(['whole', 'edge', 9]);
  });
});

describe.concurrent('what makes the page scroll keeps the name that a project may have accepted, where that was one finding of the right amount', () => {
  const by = (css: string, strip: number, x: number) => at(`<style>${css}</style>${box(`width:${strip}px;height:20px`, '')}<script>scrollTo(${x}, 0)</script>`).then((c) => c.scrolls.map((s) => [s.element.replace(/^body > |:nth-of-type\(1\)/g, ''), s.by]));
  const PAINT = 'html{contain:paint;width:600px}';
  it('in an <html> with paint containment, and that alone where what it holds was told too or by a wrong amount', async () => {
    expect([await by(PAINT, 550, 0), await by(PAINT, 550, 100), await by(PAINT, 550, 280)]).toEqual([[['body', 280]], [['html', 280]], [['html', 280]]]);
    expect([await by(PAINT, 880, 0), await by(PAINT, 880, 100), await by(PAINT, 880, 280)]).toEqual([[['html', 280]], [['html', 280]], [['div', 280]]]);
    expect([await by('html{contain:paint;width:500px;border:20px solid}', 880, 0), await by('html{contain:paint;width:300px}', 880, 0), await by('html{contain:paint}', 880, 0)]).toEqual([[['html', 220]], [], []]);
  });
  it('nor where the one finding was of more than the page scrolls by', async () => {
    expect(await by(`${PAINT}body{width:900px}`, 100, 0)).toEqual([['html', 280]]);
  });
  it('and <html> is said to be what scrolls where its paint containment cuts off the rest alone', async () => {
    const scrolls = async (css: string, strip: number, x = 0) => (await at(`<style>${css}</style>${box(`width:${strip}px;height:20px`, '')}<script>scrollTo(${x}, 0)</script>`)).scrolls;
    expect([await scrolls(PAINT, 880), await scrolls(PAINT, 550, 280)]).toEqual([[{ element: 'html', by: 280, root: true }], [{ element: 'html', by: 280, root: true }]]);
    expect([await scrolls(PAINT, 550), await scrolls('', 900, 580)]).toEqual([[{ element: 'body', by: 280 }], [{ element: 'html', by: 580 }]]);
    expect(reflowFaults(await at(`<style>${PAINT}</style>${box('width:880px;height:20px', '')}`), null)).toEqual([{ element: 'html', by: 280, root: true, why: 'scrolls' }]);
  });
  it('a sticky box and what goes farther in it are both named in a page that is not scrolled', async () => {
    const c = await at(box('position:sticky;left:0;width:400px;height:9px', box('width:500px;height:9px', '')));
    expect(c.scrolls.map((s) => s.by)).toEqual([80, 180]);
  });
  it('so a baseline entry and an exception made before for such a page still hold its finding', async () => {
    const config = { brand: 'b', appearance: 'dark', direction: 'ltr', textSize: 'default', locale: 'en' } as const;
    const unit: RenderUnit = { id: renderedUnitId('web', 'Button', 'default', config, 'reflow'), component: 'Button', state: 'default', config, url: 'http://127.0.0.1:1/x', checks: ['reflow'], screenshot: '' };
    const findings = (faults: ReturnType<typeof reflowFaults>) => unitResults(unit, { id: unit.id, reflow: faults }, undefined, true, 'unused').flatMap((u) => u.findings);
    const now = findings(reflowFaults(await at('<style>html{contain:paint;width:600px}</style><div style="width:550px;height:20px"></div>'), null));
    // what the check said of this page up to cache format 9
    const accepted = findings([{ element: 'body', by: 280, why: 'scrolls' }]);
    const ids = (of: typeof now) => [...fingerprintAll(of).values()].map((f) => f.id);
    expect(ids(now)).toEqual(ids(accepted));
    const exception = { platform: 'web', rule: 'web/reflow', states: ['default'], configurations: ['*,*,*,*,*'], elements: ['body'], reason: 'test input: why', evidence: ['https://example.com/test-input'] } as RenderedException;
    expect(now.map((f) => covers({ name: 'Button', file: 'specs/components/Button.md' } as Spec, exception, f))).toEqual([true]);
  });
  it('in any other page, scrolled to its end or not', async () => {
    expect([await by('', 900, 0), await by('', 900, 200), await by('', 900, 580)]).toEqual([[['div', 580]], [['div', 580]], [['html', 580]]]);
  });
});

describe('a text of a font under 2 px (#338)', () => {
  // a text whose first line starts `loss` px above the box that hides it
  const text = (font: number, loss: number, css = '') => box(`overflow:hidden;height:60px;${css}`, `<p style="margin:0;font:${font}px/1 sans-serif;position:relative;top:${-loss}px">Test input</p>`);
  /** What is said of the text, and by how much the browser draws it above the box. */
  const judged = (body: string) => on(body, async (page) => {
    const loss = await page.evaluate(() => {
      const range = document.createRange();
      range.selectNodeContents(document.querySelector('p')!);
      return document.querySelector('div')!.getBoundingClientRect().top - range.getClientRects()[0]!.top;
    });
    return { loss, said: verdicts(readPageContent(await page.evaluate(contentAt, {}), 'reflow')) };
  });
  it('the page of the issue is measured, and its text is counted as not judged', async () => {
    const page = (padding: number) => at(`<div style="overflow:hidden;height:9px"><p style="margin:0;padding-top:${padding}px;margin-top:-1px;font:1px/1 sans-serif">Test input</p></div>`);
    const c = await page(0.6);
    expect([verdicts(c), c.unjudged.edge]).toEqual([['edge'], 1]);
    expect(reflowFaults(c, null)).toEqual([]);
    expect([verdicts(await page(0.7)), verdicts(await page(0.8)), verdicts(await page(0.25))]).toEqual([['edge'], ['whole'], [1]]);
  });
  it('a loss of half a px or less is never a cut; from 2 px on, a quarter of the font size decides alone', async () => {
    const seen = new Set<string>();
    for (const font of [1, 1.5, 1.9, 2, 2.1, 3, 16]) {
      for (const top of [0.25, 0.375, 0.45, 0.5, 0.5625, 0.75, 1, 4.25]) {
        const { loss, said } = await judged(text(font, top));
        const expected = loss <= font / 4 ? 'whole' : loss <= 0.5 ? 'edge' : Math.round(loss);
        expect(said, `${font}px, ${loss}px above the box`).toEqual([expected]);
        seen.add(`${font < 2 ? 'under' : 'from'} 2px: ${typeof expected === 'number' ? 'cut' : expected}`);
      }
    }
    expect([...seen].sort()).toEqual(['from 2px: cut', 'from 2px: whole', 'under 2px: cut', 'under 2px: edge', 'under 2px: whole']);
  });
  it('nor past the end of a scrolling, which the browser tells to half a px', async () => {
    // written down the page, so that its lines are cut off sideways; layout containment keeps it out of what the region scrolls
    const past = (px: number, font = 1) => said(box('overflow:auto;width:200px;height:60px', box('contain:layout;width:200px;height:50px', `<p style="position:absolute;margin:0;right:${-px}px;writing-mode:vertical-rl;font:${font}px/1 sans-serif">Test input</p>`)));
    expect([await past(0.5), await past(0.875), await past(1.25), await past(0.875, 2), await past(1.25, 2)]).toEqual(['whole', 'edge', 1, 'whole', 1]);
  });
  it('a control is cut from more than half a px on, whatever its font', async () => {
    const lost = (px: number) => said(box('overflow:hidden;height:60px', button(20, `font-size:1px;position:relative;top:${-px}px`)));
    expect([await lost(0.375), await lost(0.5), await lost(0.5625)]).toEqual(['whole', 'whole', 1]);
  });
});

describe('a scrolling region that something around it cuts (#340)', () => {
  const region = (css: string, inner: string) => box(`width:250px;height:40px;overflow:auto;${css}`, `${inner}${box('width:280px;height:1px', '')}`);
  const hiding = (inner: string, css = 'width:200px') => box(`overflow:hidden;${css}`, inner);
  const HIDES = '<style>html{overflow-x:hidden}</style>';

  it('the three measured pages: a button that shows in full is whole', async () => {
    expect(await shown(hiding(region('', button(20))))).toEqual({ px: 20, is: 'whole', gone: undefined });
    expect(await shown(`${HIDES}${region('margin-left:100px', button(20))}`)).toEqual({ px: 20, is: 'whole', gone: undefined });
    expect(await shown(region('margin-left:-20px', button(20, 'margin-left:40px')))).toEqual({ px: 20, is: 'whole', gone: undefined });
  });
  it('so is one the scrolling brings into view; what no scrolling shows is cut, by its own loss', async () => {
    const at = (left: number) => shown(hiding(region('', button(20, `margin-left:${left}px`))));
    expect([await at(190), await at(205), await at(220), await at(260)]).toEqual([
      { px: 10, is: 'whole', gone: undefined }, { px: 0, is: 'whole', gone: undefined }, { px: 0, is: 10, gone: false }, { px: 0, is: 50, gone: true }]);
    expect(await shown(`${HIDES}${region('margin-left:100px', button(20, 'margin-left:260px'))}`)).toEqual({ px: 0, is: 30, gone: true });
    expect(await shown(region('margin-left:-20px', button(20)))).toEqual({ px: 0, is: 20, gone: true });
  });
  it('the same up and down, from the right, and once a script has scrolled the region', async () => {
    const down = (top: number) => said(hiding(box('width:90px;height:80px;overflow:auto', button(20, `margin-top:${top}px`) + box('position:absolute;top:0;height:109px;width:1px', '')).replace('overflow:auto', 'overflow:auto;position:relative'), 'height:50px'));
    expect([await down(0), await down(60), await down(100)]).toEqual(['whole', 'whole', 30]);
    const right = (css: string) => said(box('width:200px;overflow:hidden;margin-left:50px', region('direction:rtl;margin-left:-50px', button(20, css))));
    expect([await right(''), await right('margin-right:205px'), await right('margin-right:220px')]).toEqual(['whole', 'whole', 10]);
    const scrolled = (left: number) => said(`${hiding(region('', button(20, `margin-left:${left}px`)))}<script>document.querySelectorAll('div')[1].scrollTo(30, 0)</script>`);
    expect([await scrolled(0), await scrolled(205), await scrolled(220)]).toEqual(['whole', 'whole', 10]);
  });
  it('a region that is wholly out of view still loses all of it', async () => {
    expect(await shown(hiding(region('margin-left:210px', button(20))))).toMatchObject({ px: 0, gone: true });
  });
  it('one that is wider than what shows of the region is not judged: its parts can be seen, but never all of it', async () => {
    expect(await said(hiding(region('', button(60)), 'width:40px'))).toBe('edge');
  });
  it('nor is one within the px or so that the browser rounds a scrolling by', async () => {
    const at = (left: number) => said(hiding(region('', button(20, `margin-left:${left}px`))));
    expect([await at(210), await at(210.25), await at(211.5), await at(213)]).toEqual(['whole', 'edge', 'edge', 3]);
  });
  it('that is so at the side it is scrolled back to, and at the far end of one that scrolls from the right, of a width that is no whole number', async () => {
    const back = (left: number) => said(`${region('margin-left:-20px', button(20, `margin-left:${left}px`))}<script>document.querySelector('div').scrollTo(30, 0)</script>`);
    expect([await back(20), await back(19), await back(10)]).toEqual(['whole', 'edge', 10]);
    // one of the random pages: 0.7 px of the button is never scrolled into view
    const far = (left: number) => said(box('overflow:clip;width:102px', box('overflow:auto;width:294.1705px;height:60px;direction:rtl', box('position:relative;width:309.0303px;height:50px', button(66, `position:absolute;left:${left}px`)))));
    expect([await far(0.183), await far(3)]).toEqual(['edge', 'whole']);
  });
  it('one that is higher than the region is whole where the region is cut sideways alone, as in a region that nothing cuts', async () => {
    const high = region('', button(20, 'height:60px'));
    const wide = box('width:100px;height:60px;overflow:auto', button(150) + box('height:100px', ''));
    expect([await said(high), await said(wide)]).toEqual(['whole', 'whole']); // nothing cuts these
    expect([await said(hiding(high)), await said(hiding(wide, 'height:40px'))]).toEqual(['whole', 'whole']);
    // the same in a region around it, which is lower than the button too
    const nested = (cut: string) => said(box('width:150px;height:50px;overflow:hidden auto', box(`width:60px;height:40px;${cut}`, box('width:100px;height:40px;overflow:auto;scrollbar-width:none', button(20, 'height:60px'))) + box('height:100px', '')));
    expect([await nested(''), await nested('overflow:clip')]).toEqual(['whole', 'whole']);
  });
  it('nor what the scrolling of the region itself does not bring in: layout containment lets it out below', async () => {
    const page = (top: number) => said(hiding(region('', box('contain:layout;width:280px;height:60px', button(20, `position:relative;top:${top}px`)))));
    expect([await page(20), await page(58)]).toEqual(['whole', 'edge']);
  });
  it('nor in a region that is not drawn plain, in a region inside another, or of a sticky one, but for what shows as the page is', async () => {
    const scaled = (left: number) => said(hiding(region('transform:scale(1.1);transform-origin:0 0', button(20, `margin-left:${left}px`))));
    expect([await scaled(0), await scaled(205)]).toEqual(['whole', 'edge']);
    const sticky = (left: number) => said(hiding(region('', button(20, `position:sticky;left:${left}px`))));
    expect([await sticky(0), await sticky(225)]).toEqual(['whole', 'edge']);
    expect(await said(hiding(box('width:260px;overflow:auto', box('width:300px', region('', button(20))))))).toBe('edge');
    // outside the inner region, though inside the outer one
    expect(await said(hiding(box('width:260px;overflow:auto;transform:scale(1.1);transform-origin:0 0', box('width:300px', region('width:60px', button(20, 'margin-left:100px'))))))).toBe('edge');
  });
  // a region of 100 px that scrolls by 100, with a place to stop at each end, in a card of 60
  const snapping = (css: string, place: string, width = 20, card = 'width:60px') => hiding(box(`position:relative;width:100px;height:100px;overflow:auto;scrollbar-width:none;${css}`,
    box('position:absolute;left:0;top:0;width:100px;height:100px;scroll-snap-align:start', '') + box('position:absolute;left:100px;top:0;width:100px;height:100px;scroll-snap-align:start', '')
    + box('position:absolute;left:0;top:100px;width:100px;height:100px;scroll-snap-align:start', '') + button(width, `position:absolute;${place}`)), card);
  // where the scrolling stops when it is asked for every whole px along `axis`, and the most px of the button that show at one of them
  const stops = (body: string, axis: 'x' | 'y') => on(body, (page) => page.evaluate((axis) => {
    const [[at, from, to], button] = [axis === 'x' ? (['scrollLeft', 'left', 'right'] as const) : (['scrollTop', 'top', 'bottom'] as const), document.querySelector('button')!];
    const region = button.parentElement!;
    const [offsets, seen] = [new Set<number>(), [] as number[]];
    for (let px = 0; px <= 100; px++) {
      region[at] = px;
      offsets.add(region[at]);
      const [b, card] = [button.getBoundingClientRect(), region.parentElement!.getBoundingClientRect()];
      seen.push(Math.max(0, Math.min(b[to], card[to]) - Math.max(b[from], card[from])));
    }
    return { offsets: [...offsets], most: Math.max(...seen) };
  }, axis));
  it('one that a scrolling which snaps would have to bring in is not judged: it may never stop there', async () => {
    const [mandatory, proximity] = [snapping('scroll-snap-type:x mandatory', 'left:70px'), snapping('scroll-snap-type:x proximity', 'left:78px', 50)];
    expect(await stops(mandatory, 'x')).toEqual({ offsets: [0, 100], most: 0 });
    // it stops anywhere but within a third of its width of a place to stop
    expect(await stops(proximity, 'x')).toEqual({ offsets: [0, ...Array.from({ length: 33 }, (_, i) => 34 + i), 100], most: 48 });
    expect([await said(mandatory), await said(proximity)]).toEqual(['edge', 'edge']);
    // as the page is it shows, or none of its scrolling reaches it, wherever that stops
    expect([await said(snapping('scroll-snap-type:x mandatory', 'left:10px')), await said(snapping('scroll-snap-type:x mandatory', 'left:180px'))]).toEqual(['whole', 40]);
  });
  it('that is asked of the axis that snaps, by its own name or by the way the lines run', async () => {
    const down = (type: string, more = '') => said(snapping(`scroll-snap-type:${type} mandatory;${more}`, 'top:70px;left:0', 20, 'height:60px'));
    expect(await stops(snapping('scroll-snap-type:y mandatory', 'top:70px;left:0', 20, 'height:60px'), 'y')).toEqual({ offsets: [0, 100], most: 0 });
    expect([await down('y'), await down('block'), await down('both'), await down('inline', 'writing-mode:vertical-lr')]).toEqual(['edge', 'edge', 'edge', 'edge']);
    expect([await down('x'), await down('inline'), await down('block', 'writing-mode:vertical-lr')]).toEqual(['whole', 'whole', 'whole']);
    const across = (type: string, more = '') => said(snapping(`scroll-snap-type:${type} mandatory;${more}`, 'left:70px'));
    expect([await across('inline'), await across('block', 'writing-mode:vertical-lr'), await across('block'), await across('y')]).toEqual(['edge', 'edge', 'whole', 'whole']);
    // the card cuts it across, and what would have to bring it in is the scrolling down. Without the card it is whole, and still this is not:
    // main calls it cut, and in other pages no place where the scrolling stops shows all of such a one (review 2 of #360, ruling 3; #363)
    expect(await said(snapping('scroll-snap-type:y mandatory', 'top:120px;left:0'))).toBe('edge');
  });
  it('in a region that is turned what lies in the box around it is not known to show, but for one turned by a quarter', async () => {
    const page = (turn: string, place: string) => box('width:160px;height:160px;overflow:clip', box(`position:relative;width:100px;height:100px;overflow:auto;scrollbar-width:none;margin-left:100px;${turn};transform-origin:0 0`, box('width:200px;height:100px', '') + button(10, `position:absolute;${place}`)));
    // before the place where its scrolling starts: in the box around the region, and in no part of it that shows
    const before = page('transform:rotate(45deg)', 'left:-20px;top:60px');
    expect(await on(before, (p) => p.evaluate(() => {
      const [button, region] = [document.querySelector('button')!, document.querySelector('button')!.parentElement!];
      const [b, around] = [button.getBoundingClientRect(), region.getBoundingClientRect()];
      const hit = [0, 50, 100].map((px) => {
        region.scrollTo(px, 0);
        const now = button.getBoundingClientRect(); // the scrolling moves it
        return [region.scrollLeft, document.elementFromPoint((now.left + now.right) / 2, (now.top + now.bottom) / 2) === button];
      });
      return { hit, inside: b.left >= around.left && b.right <= around.right && b.top >= around.top && b.bottom <= around.bottom };
    }))).toEqual({ hit: [[0, false], [50, false], [100, false]], inside: true });
    expect([await said(before), await said(page('rotate:45deg', 'left:-20px;top:60px')), await said(page('transform:skewX(-45deg)', 'left:-20px;top:60px'))]).toEqual(['edge', 'edge', 'edge']);
    const around = box('width:160px;height:160px;overflow:clip', box('margin-left:100px;transform:rotate(45deg);transform-origin:0 0', box('position:relative;width:100px;height:100px;overflow:auto;scrollbar-width:none', box('width:200px;height:100px', '') + button(10, 'position:absolute;left:-20px;top:60px'))));
    expect(await said(around)).toBe('edge');
    // two of its corners alone lie on the sides of the box around it, or it is drawn along a path, or turned in depth
    for (const turn of ['transform:matrix(0,1,1,1,0,0)', "offset-path:path('M60 60L120 120');transform:rotate(90deg)", 'transform:perspective(200px) rotateY(-40deg)']) {
      expect(await said(page(turn, 'left:45px;top:20px')), turn).toBe('edge');
    }
    expect(await said(page('transform:matrix(1,1,1,0,0,0)', 'left:10px;top:20px'))).toBe('edge');
    expect([await said(page('margin-top:-20px;transform:rotate(90deg)', 'left:40px;top:20px')), await said(page('margin-top:-20px;rotate:-90deg;translate:0 100px', 'left:40px;top:20px'))]).toEqual(['whole', 'whole']);
  });
  it('one that shows at no whole px of the scrolling, though each of its sides does at some, is not judged', async () => {
    const page = (left: number, width: number) => hiding(box('width:100px;height:40px;overflow:auto hidden;scrollbar-width:none', box('position:relative;width:140px;height:20px', button(width, `position:absolute;left:${left}px`))), 'width:20px');
    // the least that is lost of it at any of them
    const least = (body: string) => on(body, (p) => p.evaluate(() => {
      const [button, region] = [document.querySelector('button')!, document.querySelectorAll('div')[1]!];
      return Math.min(...Array.from({ length: 41 }, (_, px) => {
        region.scrollLeft = px;
        const b = button.getBoundingClientRect();
        return Math.max(-b.left, b.right - 20);
      }));
    }));
    expect([await least(page(30.25, 20.5)), await least(page(30, 20.5)), await least(page(30.5, 20))]).toEqual([0.75, 0.5, 0.5]);
    expect([await said(page(30.25, 20.5)), await said(page(30, 20.5)), await said(page(30.5, 20)), await said(page(30.59, 20))]).toEqual(['edge', 'whole', 'whole', 'whole']);
    // half a px at each side is 1 px of it
    expect([await least(page(30.5, 21)), await said(page(30.5, 21))]).toEqual([0.5, 'edge']);
  });
  it('in a region that starts before one around it, what the two bring in together is not judged, nor what the outer one alone does not for sure', async () => {
    // one of the random pages: 0.77 px of its button is never scrolled into view
    const page = (left: number, width: number, before = 0.735) => box('overflow:auto;width:237.69px;height:81px', box('width:307px', box(`overflow:auto;width:376px;height:33px;margin-left:${-before}px`, box('position:relative;width:459.81px;height:20px', button(width, `position:absolute;left:${left}px`)))));
    const lost = (body: string) => on(body, (p) => p.evaluate(() => {
      const outer = document.querySelector('div')!;
      for (const el of document.querySelectorAll('div')) el.scrollLeft = 1e6;
      return document.querySelector('button')!.getBoundingClientRect().right - outer.getBoundingClientRect().right;
    }));
    expect(await lost(page(353.88, 255.31))).toBeCloseTo(0.77, 1);
    expect([await said(page(353.88, 255.31)), await said(page(380, 20))]).toEqual(['edge', 'edge']);
    // it shows in the inner region as the page is, up to the side that the outer one doesn't quite scroll to; and before that
    expect([await said(page(356, 20)), await said(page(300, 20)), await said(page(100, 20))]).toEqual(['edge', 'whole', 'whole']);
    // wider than the outer region: never all of it at once
    expect(await said(page(20, 260))).toBe('edge');
    // up to where the outer one, drawn twice as large, is known to show: its border of 200 px there is told to within a px or so
    const scaled = (left: number) => said(box('overflow:auto;width:40px;height:40px;border-right:100px solid;transform:scale(2);transform-origin:0 0', box('width:200px', box('overflow:auto;width:200px;height:20px;margin-left:-2px', box('position:relative;width:300px;height:10px', button(10, `position:absolute;left:${left}px`))))));
    expect([await scaled(31), await scaled(32)]).toEqual(['whole', 'edge']);
    // where nothing cuts the inner one this is not asked
    expect([await said(page(380, 20, 0)), await said(page(20, 260, 0))]).toEqual(['whole', 'whole']);
  });
  it('where a scrolling of the inner region has to bring it in there, the outer one is not told to show it, wherever it is drawn as the page is', async () => {
    // the inner region is scrolled to the left, from the right, and shows at 70 to 110 px of the outer one alone
    const page = (outer: string, at: number, left = -30) => box(`position:relative;width:60px;height:50px;overflow:auto hidden;scrollbar-width:none;${outer}`,
      box('position:absolute;left:0;top:0;width:60px;height:50px;scroll-snap-align:start', '') + box(`position:absolute;left:${at}px;top:0;width:60px;height:50px;scroll-snap-align:start`, '')
      + box('margin-left:70px;width:40px;height:40px;overflow:clip', box('position:relative;width:100px;height:40px;direction:rtl;overflow:auto hidden;scrollbar-width:none', box('width:200px;height:20px', '') + button(20, `position:absolute;left:${left}px;top:0`))));
    // where the outer one stops, and how far the button shows at most, by a pointer, at every whole px of both
    const seen = (body: string) => on(body, (p) => p.evaluate(() => {
      const button = document.querySelector('button')!;
      const [inner, outer] = [button.parentElement!, document.querySelector('div')!];
      const stops = new Set<number>();
      let most = 0;
      for (let x = 0; x <= outer.scrollWidth - outer.clientWidth; x++) {
        outer.scrollLeft = x;
        stops.add(outer.scrollLeft);
        for (let y = 0; y >= inner.clientWidth - inner.scrollWidth; y--) {
          inner.scrollLeft = y;
          const { left, top } = button.getBoundingClientRect();
          most = Math.max(most, Array.from({ length: 20 }, (_, i) => document.elementFromPoint(left + i + 0.5, top + 4) === button).filter(Boolean).length);
        }
      }
      return { stops: stops.size > 2 ? 'any' : [...stops], most };
    }));
    const snapping = page('scroll-snap-type:x mandatory', 130);
    expect(await seen(snapping)).toEqual({ stops: [0, 130], most: 0 });
    expect(await said(snapping)).toBe('edge');
    // an outer one that stops anywhere shows it, which isn't told either
    expect(await seen(page('', 130))).toEqual({ stops: 'any', most: 20 });
    expect(await said(page('', 130))).toBe('edge');
    // it shows in the inner one as the page is, and the outer one brings that in
    expect(await said(page('', 130, 10))).toBe('whole');
    // nor does a third one around the two: what the second has to bring in is not where it is drawn as the page is
    const third = (width: number) => box(`position:relative;width:${width}px;height:50px;overflow:auto hidden;scrollbar-width:none`, box('width:200px', page('', 130, 10)));
    expect([await said(third(90)), await said(third(40))]).toEqual(['edge', 'edge']);
    // but where it shows in both as the page is
    const all = (width: number) => said(box(`width:${width}px;height:50px;overflow:auto hidden;scrollbar-width:none`, box('width:200px', page('', 130, 10).replace('margin-left:70px', 'margin-left:0'))));
    expect([await all(90), await all(20)]).toEqual(['whole', 'whole']);
  });
  it('a text that the added spacing takes out of view fails web/text-spacing there, and one that stays in view does not', async () => {
    const text = (left: number, width: number) => hiding(box('width:260px;height:60px;overflow:auto hidden', box(`margin-left:${left}px;width:max-content;white-space:nowrap`, 'Test input') + box(`width:${width}px;height:1px`, '')), 'width:200px;height:60px');
    const lost = await spaced(text(122, 1));
    expect([lost.before, lost.faults]).toEqual([['whole'], [expect.objectContaining({ text: 'Test input' })]]);
    expect(await spaced(text(0, 400))).toMatchObject({ before: ['whole'], after: ['whole'], faults: [] });
  });

  /**
   * In the page: for each button, the px of it that no position of the scrolling shows (`lost`), whether one shows all of it (`full`), and
   * whether the page as it is does (`now`). Every region is really scrolled, to both ends and to where the button's sides meet what cuts it,
   * and the button and every box around it are read there. `cut`: how far something cuts into the region, `port`: how much of the region shows
   */
  const byScrolling = () => {
    type Box = { left: number; top: number; right: number; bottom: number };
    const hides = getComputedStyle(document.documentElement).overflowX === 'hidden';
    const ALL = { left: -Infinity, top: -Infinity, right: Infinity, bottom: Infinity };
    const portOf = (el: HTMLElement): Box => {
      const [q, s] = [el.getBoundingClientRect(), getComputedStyle(el)];
      const drawn = q.width / el.offsetWidth;
      const k = Math.abs(drawn - 1) < 0.02 ? 1 : drawn;
      return { left: q.left + parseFloat(s.borderLeftWidth) * k, top: q.top + parseFloat(s.borderTopWidth) * k, right: q.right - parseFloat(s.borderRightWidth) * k, bottom: q.bottom - parseFloat(s.borderBottomWidth) * k };
    };
    const meet = (a: Box, b: Box): Box => ({ left: Math.max(a.left, b.left), top: Math.max(a.top, b.top), right: Math.min(a.right, b.right), bottom: Math.min(a.bottom, b.bottom) });
    return [...document.querySelectorAll('button')].map((button) => {
      const chain: HTMLElement[] = [];
      for (let el = button.parentElement!; el !== document.body; el = el.parentElement!) if (getComputedStyle(el).overflowX !== 'visible') chain.push(el);
      const regions = chain.filter((el) => /auto/.test(getComputedStyle(el).overflow));
      const page = { ...ALL, left: 0, right: hides ? 320 : Infinity };
      const read = () => [button.getBoundingClientRect(), chain.map(portOf).reduce(meet, page)] as const;
      // of the outermost region that scrolls along this axis
      const cutInto = (axis: 'x' | 'y') => {
        const [from, to] = axis === 'x' ? (['left', 'right'] as const) : (['top', 'bottom'] as const);
        const last = chain.findLastIndex((el) => getComputedStyle(el)[axis === 'x' ? 'overflowX' : 'overflowY'] === 'auto');
        if (last < 0) return { cut: 0, port: Infinity };
        const [port, around] = [portOf(chain[last]!), chain.slice(last + 1).map(portOf).reduce(meet, page)];
        return { cut: Math.max(around[from] - port[from], port[to] - around[to]), port: Math.min(around[to], port[to]) - Math.max(around[from], port[from]) };
      };
      const missed = (axis: 'x' | 'y') => {
        const [from, to, scroll] = axis === 'x' ? (['left', 'right', 'scrollLeft'] as const) : (['top', 'bottom', 'scrollTop'] as const);
        const seen: [number, number, number][] = [];
        const go = (i: number): void => {
          if (i === regions.length) {
            const [b, w] = read();
            seen.push([Math.max(0, w[from] - b[from]), Math.max(0, b[to] - w[to]), Math.min(b[to], w[to]) - Math.max(b[from], w[from])]);
            return;
          }
          const el = regions[i]!;
          if (getComputedStyle(el)[axis === 'x' ? 'overflowX' : 'overflowY'] !== 'auto') return go(i + 1);
          const start = el[scroll];
          const drawn = el.getBoundingClientRect().width / el.offsetWidth;
          for (const end of [-1e6, 1e6]) {
            el[scroll] = end;
            go(i + 1);
          }
          for (const side of [from, to]) {
            el[scroll] = 0;
            for (let n = 0; n < 3; n++) {
              const [b, w] = read();
              el[scroll] += (b[side] - w[side]) / drawn;
            }
            go(i + 1);
          }
          el[scroll] = start;
        };
        go(0);
        const some = seen.filter(([, , shows]) => shows > 0);
        const size = button.getBoundingClientRect()[to] - button.getBoundingClientRect()[from];
        return { lost: some.length === 0 ? size : Math.max(Math.min(...some.map((s) => s[0])), Math.min(...some.map((s) => s[1]))), full: seen.some(([a, z]) => a <= 0.5 && z <= 0.5) };
      };
      const [b, w] = read();
      const now = b.left >= w.left - 0.5 && b.right <= w.right + 0.5 && b.top >= w.top - 0.5 && b.bottom <= w.bottom + 0.5;
      const [x, y] = [missed('x'), missed('y')];
      const [across, down] = [cutInto('x'), cutInto('y')];
      return { lost: Math.max(x.lost, y.lost), full: x.full && y.full, now, cut: Math.max(across.cut, down.cut), port: Math.min(across.port, down.port) };
    });
  };

  const row = `<div style="display:flex;gap:8px;width:max-content">${Array.from({ length: 8 }, (_, i) => `<button type="button" aria-label="Test input ${i}" style="flex:none;width:100px;height:40px;border:0;padding:0"></button>`).join('')}</div>`;
  const list = Array.from({ length: 8 }, (_, i) => `<button type="button" aria-label="Test input ${i}" style="display:block;width:100%;height:40px;border:0;padding:0;margin-bottom:8px"></button>`).join('');
  // [the shape, its page, how many of its 8 controls no scrolling shows in full]
  it.each([
    ['a carousel as wide as its card', box('margin:16px;overflow:hidden', box('overflow-x:auto', row)), 0],
    ['a full-bleed carousel, its margins as wide as the padding', box('padding:16px', box('overflow-x:auto;margin:0 -16px', row)), 0],
    ['the same, 4 px too wide at each side, on a page that hides its overflow', HIDES + box('padding:16px', box('overflow-x:auto;margin:0 -20px', row)), 2],
    ['a carousel of 100vw in a padded page that hides its overflow', HIDES + box('padding:16px', box('overflow-x:auto;width:100vw', row)), 1],
    ['a carousel of 480 px in a card', box('margin:16px;overflow:hidden', box('overflow-x:auto;width:480px', row)), 2],
    ['a scroll bar hidden below', box('height:40px;overflow:hidden', box('overflow-x:auto;height:40px;padding-bottom:20px', row)), 0],
    ['a scroll bar hidden at the side', box('height:200px;overflow:hidden', box('overflow-y:auto;height:100%;width:calc(100% + 17px);padding-right:17px;box-sizing:border-box', list)), 0],
    ['an app shell whose main part is as high as the window, below a header', box('height:100vh;overflow:hidden', box('height:56px', '') + box('height:100vh;overflow-y:auto', list)), 1],
    ['a dialog of 200 px whose body scrolls at 240', box('height:200px;margin:16px;overflow:hidden', box('height:240px;overflow-y:auto', list)), 1],
    ['a drawer 40 px out at the left', box('position:absolute;left:-40px;top:0;width:240px;height:200px;overflow:auto', row), 1],
  ])('%s: each control is judged by what scrolling shows of it', async (_, body, lost) => {
    const { truth, c } = await on(body, async (page) => ({ c: readPageContent(await page.evaluate(contentAt, {}), 'reflow'), truth: await page.evaluate(byScrolling) }));
    expect(truth.map((t) => t.lost > 0.5)).toEqual(truth.map((t) => !t.full)); // here each shows in full at some position, or a part of it at none
    expect(truth.filter((t) => !t.full)).toHaveLength(lost);
    const cut = new Set(c.cut.map((i) => i.name));
    expect(truth.map((_t, i) => cut.has(`Test input ${i}`))).toEqual(truth.map((t) => !t.full));
    expect(c.whole).toHaveLength(8 - lost);
  });

  // `odd`: also a region in a region, scaled boxes, a sticky button, layout containment, and regions a script has scrolled
  const randomPage = (seed: number, odd: boolean): { html: string; scroll: [number, number] | null } => {
    let h = seed;
    const rnd = (a: number, z: number) => {
      h = (h + 0x6d2b79f5) | 0;
      let q = Math.imul(h ^ (h >>> 15), 1 | h);
      q = (q + Math.imul(q ^ (q >>> 7), 61 | q)) ^ q;
      return a + (((q ^ (q >>> 14)) >>> 0) / 4294967296) * (z - a);
    };
    const is = (share: number) => rnd(0, 1) < share;
    const px = (a: number, z: number) => `${is(0.5) ? Math.round(rnd(a, z)) : rnd(a, z)}px`;
    const of = (list: string[]) => list[Math.floor(rnd(0, list.length))]!;
    const scaled = () => (odd && is(0.1) ? `transform:scale(${rnd(0.6, 1.6)});transform-origin:0 0;` : '');
    const scrolling = (inner: string) => box(`overflow:${of(['auto', 'auto', 'auto hidden', 'hidden auto'])};width:${px(60, 400)};height:${px(20, 120)};direction:${is(0.2) ? 'rtl' : 'ltr'};${is(0.3) ? `margin-left:${px(-60, 90)};` : ''}${is(0.2) ? `border:${px(1, 9)} solid;` : ''}${scaled()}`, inner);
    const [wide, high] = [Math.round(rnd(60, 900)), rnd(20, 300)];
    const placed = odd && is(0.08) ? `position:sticky;left:${px(0, 40)}` : `position:absolute;left:${px(0, wide - 9)}`;
    let html = box(`position:relative;width:${wide}px;height:${high}px;${odd && is(0.1) ? 'contain:layout' : ''}`, `<button type="button" aria-label="Test input" style="${placed};top:${px(0, high - 9)};width:${px(9, 90)};height:${px(9, 24)};border:0;padding:0"></button>`);
    html = scrolling(html);
    if (odd && is(0.25)) html = scrolling(box(`width:${px(60, 700)}`, html));
    for (let n = Math.floor(rnd(0, 3)); n > 0; n--) html = box(`${is(0.7) ? `overflow:${of(['hidden', 'hidden', 'clip'])};` : ''}${is(0.6) ? `width:${px(60, 320)};` : ''}${is(0.3) ? `height:${px(20, 120)};` : ''}${is(0.2) ? `margin-left:${px(-40, 40)};` : ''}${is(0.2) ? `border:${px(1, 9)} solid;` : ''}${scaled()}`, html);
    return { html: `${is(0.4) ? HIDES : ''}${html}`, scroll: odd && is(0.3) ? [rnd(-500, 500), rnd(0, 200)] : null };
  };
  it.each([['plain', false, 1_500], ['odd', true, 1_500]] as const)('random %s pages say what scrolling them shows', async (_, odd, count) => {
    const pages = Array.from({ length: count }, (_x, i) => randomPage(340_000 + i * 7_919, odd));
    const seen = await on('<main></main>', async (page) => {
      const code = `(() => { const walk = ${String(contentAt)}, truth = ${String(byScrolling)}; const main = document.querySelector('main');
        return ${JSON.stringify(pages)}.map(({ html, scroll }) => { main.innerHTML = html;
          if (scroll) for (const el of main.querySelectorAll('div')) { const s = getComputedStyle(el); if (/auto/.test(s.overflow)) el.scrollTo(s.overflowX === 'auto' ? scroll[0] : 0, s.overflowY === 'auto' ? scroll[1] : 0); }
          const c = walk({}); return { is: c.cut.length ? 'cut' : c.unsure.length ? 'edge' : 'whole', by: c.cut[0]?.by, ...truth()[0] }; }); })()`;
      return (await page.evaluate(code)) as ({ is: 'cut' | 'edge' | 'whole'; by?: number } & ReturnType<typeof byScrolling>[number])[];
    });
    const wrong = (of: (s: (typeof seen)[number]) => boolean) => seen.flatMap((s, i) => (of(s) ? [{ ...s, page: pages[i] }] : []));
    // nothing fails that scrolling shows, but in a region of which less than half a px shows
    expect(wrong((s) => s.is === 'cut' && s.lost <= 0.5 && s.port > 0.5)).toEqual([]);
    // and nothing that something around the region cuts off passes
    expect(wrong((s) => s.is === 'whole' && s.cut > 0.5 && s.lost > 0.5)).toEqual([]);
    // what is told of the regions that are cut: enough of each to say so
    const cut = seen.filter((s) => s.cut > 0.5);
    const share = (of: typeof seen, is: string) => of.filter((s) => s.is === is).length / of.length;
    const [full, lost] = [cut.filter((s) => s.full), cut.filter((s) => s.lost > 3)];
    expect(Math.min(full.length, lost.length)).toBeGreaterThan(200);
    expect(share(full, 'whole')).toBeGreaterThan(odd ? 0.5 : 0.98);
    expect(share(lost, 'cut')).toBeGreaterThan(odd ? 0.8 : 0.99);
  });
});
