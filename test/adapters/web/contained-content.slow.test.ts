// What overflows a box with layout containment is in no scrollable area (issue #276): the measurement behind web/reflow and
// web/text-spacing finds it past the page's edge, or past the end of the region around that box. In Playwright's Chromium,
// on minimal pages 320 px wide: test inputs, for what the example has no component for. The one that is judged is a button
// of a set width, so that no amount here depends on the machine's fonts.
// Slow-tier file: it needs Chromium.
import { chromium, type Browser, type Page } from '@playwright/test';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { limit } from '../../helpers/limits.js';
import { contentAt, readPageContent, type Known, type PageContent } from '../../../src/adapters/web/rendered/cut-content.js';
import { addTextSpacing, TEXT_SPACING, textSpacingFaults } from '../../../src/adapters/web/rendered/text-spacing.js';

vi.setConfig({ testTimeout: limit(30_000), hookTimeout: limit(60_000) });

let browser: Browser;
beforeAll(async () => { browser = await chromium.launch(); });
afterAll(async () => { await browser?.close(); });

const on = async <T>(body: string, use: (page: Page) => Promise<T>, doctype = '<!doctype html>'): Promise<T> => {
  const page = await browser.newPage({ viewport: { width: 320, height: 256 } });
  try {
    await page.setContent(`${doctype}<title>Test input</title><style>body{margin:0;font:16px/1 sans-serif}</style>${body}`);
    return await use(page);
  } finally {
    await page.close();
  }
};
const at = (body: string, doctype?: string): Promise<PageContent> => on(body, async (page) => readPageContent(await page.evaluate(contentAt, {}), 'reflow'), doctype);
/** What is said of the one button: 'whole', why it isn't judged, or by how many px it is cut; `scrolls`: the page does too. */
const said = async (body: string, doctype?: string): Promise<string | number> => {
  const c = await at(body, doctype);
  const all = [...c.whole.map(() => 'whole'), ...c.unsure.map((i) => i.why), ...c.cut.map((i) => i.by)];
  expect(all, body).toHaveLength(1);
  return c.scrolls.length > 0 ? `${all[0]}, scrolls` : all[0]!;
};
const button = (width: number, css = '') => `<button aria-label="Test input" style="display:block;box-sizing:border-box;border:0;padding:0;width:${width}px;height:9px;${css}"></button>`;
const box = (css: string, inner: string) => `<div style="${css}">${inner}</div>`;
const LAYOUT = 'contain:layout;';
const REGION = 'overflow-x:auto;width:200px;';

describe.concurrent("content past the page's edge in a box with layout containment", () => {
  it('is cut there: nothing scrolls to it', async () => {
    const c = await at(box(LAYOUT, button(400)));
    expect(c.cut).toEqual([expect.objectContaining({ kind: 'button', element: 'body > div:nth-of-type(1) > button:nth-of-type(1)', by: 80, gone: false })]);
    expect([c.whole, c.scrolls]).toEqual([[], []]);
    expect((await at(box(LAYOUT, button(100, 'margin-left:320px')))).cut).toEqual([expect.objectContaining({ by: 100, gone: true })]);
  });

  it('is told of a text by its letters', async () => {
    await on(box(LAYOUT, '<p style="margin:0;white-space:nowrap;letter-spacing:9px">Test input that runs on past the edge</p>'), async (page) => {
      const right = await page.evaluate(() => { const r = document.createRange(); r.selectNodeContents(document.querySelector('p')!); return r.getBoundingClientRect().right; });
      const [cut] = readPageContent(await page.evaluate(contentAt, {}), 'reflow').cut;
      expect(Math.abs(cut!.by - (right - 9 - 320))).toBeLessThanOrEqual(0.51);
    });
  });

  it.each([
    ['the box itself is wider than the page: all of it is reached', box(`${LAYOUT}width:900px`, button(400)), 'whole, scrolls'],
    ['the box is wider than the page, and what it holds than the box', box(`${LAYOUT}width:340px`, button(400)), '60, scrolls'],
    ['the page scrolls to another box', box(LAYOUT, button(400)) + box('width:360px;height:9px', ''), '40, scrolls'],
    ['the page scrolls to another box, as far as it goes', box(LAYOUT, button(400)) + box('width:400px;height:9px', ''), 'whole, scrolls'],
    ['a script has scrolled the page', `${box(`${LAYOUT}width:340px`, button(400))}<script>scrollTo(20, 0)</script>`, '60, scrolls'],
    ['<body> has the containment', `<style>body{${LAYOUT}}</style>${button(400)}`, 80],
    ['<html> has the containment', `<style>html{${LAYOUT}}</style>${button(400)}`, 80],
    ['it is placed in the box', box(`${LAYOUT}height:9px`, button(400, 'position:absolute')), 80],
    ['half a pixel is no loss, more is', box(LAYOUT, button(320.5)), 'whole'],
    ['more than half a pixel is', box(LAYOUT, button(320.6)), 1],
  ])('is judged by how far the page scrolls: %s', async (_, body, is) => {
    expect(await said(body)).toBe(is);
  });

  it('is not what a page of a fractional width rounds away', async () => {
    for (const width of [400.3, 400.48, 400.5, 400.9]) expect([width, await said(box(`${LAYOUT}width:${width}px`, button(width)))]).toEqual([width, 'whole, scrolls']);
  });
});

describe.concurrent('content past the end of a region that scrolls, in a box with layout containment', () => {
  it.each([
    ['nothing scrolls to it', box(REGION, box(LAYOUT, button(300))), 100],
    ['the box is wider than the region, and holds it', box(REGION, box(`${LAYOUT}width:900px`, button(300))), 'whole'],
    ['the box is wider than the region, and what it holds than the box', box(REGION, box(`${LAYOUT}width:250px`, button(300))), 50],
    ['a script has scrolled the region', `${box(REGION, box(`${LAYOUT}width:250px`, button(300)))}<script>document.querySelector('div').scrollLeft = 30</script>`, 50],
    ['the region runs right to left', box(`${REGION}direction:rtl`, box(`${LAYOUT}width:250px`, button(300))), 50],
    ['the region runs right to left and a script has scrolled it', `${box(`${REGION}direction:rtl`, box(`${LAYOUT}width:250px`, button(300)))}<script>document.querySelector('div').scrollLeft = -30</script>`, 50],
    ['the region has a border and room inside', box(`${REGION}border:5px solid;padding:0 7px`, box(`${LAYOUT}width:250px`, button(300))), 43],
    ['the region is moved', box('width:200px;transform:translateX(9px);translate:3px 0', box(REGION, box(LAYOUT, button(300)))), 100],
  ])('is judged by how far the region scrolls: %s', async (_, body, is) => {
    expect(await said(body)).toBe(is);
  });

  it.each([
    // the region that holds the contained box decides, not the one around it, which scrolls no farther for it
    ['a region in a region, the box in the inner one', box(REGION, box('overflow-x:auto;width:300px', box(LAYOUT, button(400)))), 100],
    ['a region in a region, the box between them: the inner one is what it holds', box(REGION, box(LAYOUT, box('overflow-x:auto;width:300px', button(400)))), 100],
    ['the box is the region', box(`${LAYOUT}${REGION}`, button(300)), 'whole'],
    ['the box is the region, and wider than the page', box(`${LAYOUT}overflow-x:auto;width:500px`, button(600)), 'whole, scrolls'],
    ['a box in the region and one around it', box(LAYOUT, box(REGION, box(LAYOUT, button(300)))), 100],
    ['a box in the region and one around it, both too small', box(LAYOUT, box('overflow-x:auto;width:400px', box(LAYOUT, button(500)))), 100],
    ['a box around the region alone', box(LAYOUT, box(REGION, button(300))), 'whole'],
    ['a box around a region that is past the page', box(LAYOUT, box('overflow-x:auto;width:400px', button(500))), 80],
    ['the region hides what is past it: one loss, said once', box('overflow-x:hidden;width:200px', box(LAYOUT, button(300))), 100],
    ['the box hides what is past it', box(`${LAYOUT}overflow-x:clip;width:200px`, button(400)), 200],
  ])('is judged by the nearest edge that no scrolling passes: %s', async (_, body, is) => {
    expect(await said(body)).toBe(is);
  });

  // Each holds a button exactly as wide as its box, and nothing is lost. The px are those of the random pages where the browser's
  // rounding of the scrollWidth is off the most, or where a region's style tells a padding that the browser doesn't lay out.
  const flush = (outer: string, region: string, margin: number, width: number) => box(outer, box(`overflow-x:auto;${region}`, box(`${LAYOUT}margin-inline-start:${margin}px;width:${width}px`, button(width))));
  it.each([
    ['plain', flush('margin-left:0.160684px', 'width:72.8462px;padding:0 0.0154241px;border:2.18328px solid', 1.90581, 703.608)],
    ['plain, right to left', flush('margin-left:0.160684px', 'direction:rtl;width:72.8462px;padding:0 0.0154241px;border:2.18328px solid', 1.90581, 703.608)],
    ['a width that rounds up, of a region that scrolls far', flush('', 'width:80.5px', 0, 1500)],
    ['a script has scrolled it far', `${flush('', 'width:80.4px', 0, 1500)}<script>document.querySelector('div > div').scrollLeft = 1400</script>`],
    ['its padding counts in its width', flush('', 'width:80.5px;padding:0 9px;box-sizing:border-box', 0, 1500)],
  ])('is not what the browser rounds away: %s', async (_, body) => {
    expect((await at(body)).cut).toEqual([]);
  });

  // The two of 1,500 random pages that failed by 1 px while less than half a pixel was out of reach, as they were found
  it.each([
    ['in three dimensions', 'width:178.737px;border:4.975px solid', 'margin-left:22.766px;width:250.808px;border:1.339px solid;transform:perspective(790.091px) rotateY(-49.390deg)', '', 130.46, 3],
    ['in a zoomed page', 'width:132.121px;padding:3.767px', 'margin-left:52.763px;width:286.207px;padding:2.669px', '<style>html{zoom:1.141}</style>', 12.669, 7],
  ])('is no text whose end the region scrolls to, give or take half a pixel: %s', async (_, region, contained, root, margin, words) => {
    // the text ends where the region's scrolling does, whatever the font: the box is set as wide as leaves it the same px
    await on(`${root}${box(`overflow-x:auto;${region}`, box(`${LAYOUT}margin-top:9px;${contained}`, `<p style="margin:0 0 0 ${margin}px;white-space:nowrap;width:max-content">Test input ${'text '.repeat(words)}</p>`))}`, async (page) => {
      const over = await page.evaluate(() => {
        const [region, text] = [document.querySelector('div')!, document.querySelector('p')!];
        const past = () => {
          region.scrollLeft = 1e6;
          const [r, t] = [region.getBoundingClientRect(), document.createRange()];
          t.selectNodeContents(text);
          const over = t.getBoundingClientRect().right - r.right + parseFloat(getComputedStyle(region).borderRightWidth);
          region.scrollLeft = 0;
          return over;
        };
        // moved until its end is as near as may be to 0.4 px past the farthest scrolling: no loss, by the check's own tolerance
        for (let [i, margin] = [0, parseFloat(text.style.marginLeft)]; i < 40 && Math.abs(past() - 0.4) > 0.02; i += 1) text.style.marginLeft = `${margin -= (past() - 0.4) * 0.8}px`;
        return past();
      });
      expect(Math.abs(over - 0.4)).toBeLessThan(0.1);
      expect(readPageContent(await page.evaluate(contentAt, {}), 'reflow').cut).toEqual([]);
    });
  });

  it('is a loss from as much as the rounding can be and half a pixel on, by its whole size', async () => {
    const past = (by: number) => said(box('overflow-x:auto;width:100px', box(LAYOUT, button(100 + by))));
    expect([await past(0.98), await past(1.1), await past(1.6)]).toEqual(['whole', 1, 2]);
  });

  // How the browser rounds in such a region isn't worked out. What runs out of its box may be lost there or not,
  // and says so; what its box holds is whole. Those with odd numbers lose nothing and are of the random pages: what is right for a
  // region at its own size would call them cut
  const inner = box(REGION, box(LAYOUT, button(300)));
  const picture = (content: string) => `<svg width="300" height="500" viewBox="0 0 30 50"><foreignObject width="30" height="50">${content}</foreignObject></svg>`;
  const rounded = (outer: string, region: string, width: number, own: number, by: number) => box(`${outer};transform-origin:0 0`, box(`overflow-x:auto;${region}`, box(`${LAYOUT}width:${width}px`, button(own, `margin-inline:auto ${-by}px`))));
  it.each([
    ['turned, which does not tell where its scrolling starts either', box('transform:rotate(3deg);margin:50px 0', inner), 'edge'],
    ['slanted', box('transform:skewX(20deg);transform-origin:0 0', inner), 'edge'],
    ['drawn twice as wide', box('scale:2 1;transform-origin:0 0', inner), 'end'],
    ['drawn twice as high', box('scale:1 2;transform-origin:0 0', inner), 'end'],
    ['drawn twice as large', box('transform:scale(2);transform-origin:0 0', inner), 'end'],
    ['drawn twice as large by `scale`', box('scale:2;transform-origin:0 0', inner), 'end'],
    ['in a box that is zoomed', box('zoom:2', inner), 'end'],
    ['zoomed itself', box(`${REGION}zoom:2`, box(LAYOUT, button(300))), 'end'],
    ['nearer to the eye', box('perspective:300px;perspective-origin:0 0', box('translate:0 0 100px;transform-origin:0 0', inner)), 'end'],
    ['nearer to the eye by a transform', box('perspective:300px;perspective-origin:0 0', box('transform:translateZ(100px);transform-origin:0 0', inner)), 'edge'],
    ['in a picture that is drawn larger', picture(box('overflow-x:auto;width:20px', box(LAYOUT, button(30)))), 'end'],
    // its border, 2 px of a box 13 px high, is drawn ten times as large: how wide exactly isn't told
    ['in a picture that is drawn larger, nothing is lost', picture(flush('margin-left:0.160684px', 'width:20.8462px;padding:0 0.0154241px;border:2.18328px solid', 1.90581, 703.608)), 'edge'],
    ['in a picture that is drawn larger, without a border above, nothing is lost', picture(flush('margin-left:0.160684px', 'width:20.8462px;padding:0 0.0154241px;border:2.18328px solid;border-width:0 2.18328px', 1.90581, 703.608)), 'whole'],
    ['drawn larger, nothing is lost', flush('margin-left:0.160684px;transform:scale(3.59562);transform-origin:0 0', 'width:72.8462px;padding:0 0.0154241px;border:2.18328px solid', 1.90581, 703.608), 'whole'],
    ['zoomed, nothing is lost', flush('margin-left:5.51736px;zoom:5.95302', 'width:103.537px;border:1.35349px solid', 24.5288, 1353.97), 'whole'],
    ['zoomed, and it scrolls past the end it tells', rounded('zoom:1.58', 'width:54.03px', 698.5, 20, 0.61), 'end'],
    ['zoomed and drawn larger, and it scrolls past the end it tells', rounded('margin-left:6.30305px;transform:scale(3.5795);zoom:1.37534', 'width:107.406px;padding-left:8.46945px;border:2.58219px solid', 4041.91, 45.9763, 0.472527), 'end'],
  ])('is not judged in a region that is not drawn at its own size: %s', async (_, body, is) => {
    expect((await said(body)).toString().replace(', scrolls', '')).toBe(is);
  });

  it('is not judged there only where it runs out of its box towards the end, and nothing else cuts it', async () => {
    const zoomed = (held: string, css = '') => said(box('zoom:.5', box(`${REGION}${css}`, held)));
    const right = box(`${LAYOUT}width:100px;margin-left:50px`, button(150));
    const left = box(`${LAYOUT}width:100px;margin-left:50px`, button(100, 'margin-left:-9px'));
    expect([await zoomed(right), await zoomed(left), await zoomed(box(`${LAYOUT}width:100px`, button(100.5)))]).toEqual(['end', 'whole', 'whole']);
    // the end is at the left in a region that runs the other way
    expect([await zoomed(right.replace('left:50px', 'right:50px'), 'direction:rtl'), await zoomed(box(`${LAYOUT}width:100px;margin-right:50px`, button(100, 'margin-right:-9px')), 'direction:rtl')]).toEqual(['end', 'whole']);
    expect(await zoomed(box(`${LAYOUT}width:100px`, box('width:60px;overflow:hidden', button(150))))).toBe(45);
  });

  it('is judged by the page where the box around it scrolls nothing, whatever its style says', async () => {
    const cell = (width: number) => `<td style="${LAYOUT}width:100px;max-width:100px;padding:0">${button(width)}</td>`;
    const table = (inner: string) => `<table style="border-spacing:0">${inner}</table>`;
    const both = async (page: (width: number) => string) => [await said(page(200)), await said(page(400))];
    expect(await both((width) => table(`<tr style="overflow-x:auto">${cell(width)}</tr>`))).toEqual(['whole', 80]);
    for (const group of ['tbody', 'thead', 'tfoot']) expect([group, await both((width) => table(`<${group} style="overflow-x:auto"><tr>${cell(width)}</tr></${group}>`))]).toEqual([group, ['whole', 80]]);
    expect(await both((width) => `<ruby style="overflow-x:auto">${box(`${LAYOUT}display:inline-block;width:100px`, button(width))}</ruby>`)).toEqual(['whole', 80]);
  });
});

describe.concurrent('what the end of a region that scrolls is not known well enough for', () => {
  // a field's name stands in for its form's own property of that name: each is read past the field (page-walk.slow.test.ts)
  const form = (field: string, width: number) => `<form style="${REGION}"><input type="hidden" name="${field}">${box(LAYOUT, button(width))}</form>`;
  it.each([
    ['its zoom', 'currentCSSZoom', 300, 100],
    ['its zoom, and nothing is lost', 'currentCSSZoom', 100, 'whole'],
    ['how wide it is', 'clientWidth', 300, 100],
    ['how far it scrolls', 'scrollWidth', 300, 100],
    ['how far it scrolls, and nothing is lost', 'scrollWidth', 100, 'whole'],
  ])('but a form is judged with a field named as %s', async (_, field, width, is) => {
    expect(await said(form(field, width))).toBe(is);
  });

  it('but a form that is the contained box itself is judged, whatever its fields are named', async () => {
    expect(await said(`<form style="${LAYOUT}position:absolute;width:200px"><input type="hidden" name="currentCSSZoom">${button(400)}</form>`)).toBe(80);
  });

  // The browser gives the nearest box of another zoom as the offsetParent, though it isn't what the absolute box is placed in:
  // the walk goes on to the one that is
  const zoomed = (inner: string, css = '') => box(`${LAYOUT}position:absolute;left:0;top:0;width:25px;zoom:2;${css}`, inner);
  it.each([
    ['one that does not hold it', box('position:relative', box('overflow:auto;width:100px;height:40px', zoomed(button(80)))), 'whole'],
    ['one that does not hold it, around a box that does not either', box('position:relative', box('overflow:auto;width:100px;height:40px', box('', zoomed(button(80))))), 'whole'],
    ['one that holds it', box('position:relative;overflow:auto;width:100px;height:40px', zoomed(button(80))), 60],
    ['one that holds it, around a box that does', box('overflow:auto;width:100px;height:40px', box('position:relative', zoomed(button(80)))), 60],
    ['one that holds it in the flow', box(REGION, box('', box(`${LAYOUT}zoom:2;width:25px`, button(120)))), 40],
    ['a cell in it, of the same zoom, which the browser names too', box('position:relative;overflow:auto;width:100px;height:40px', `<table style="border-spacing:0"><td style="padding:0">${box(`${LAYOUT}position:absolute;left:0;top:0;width:50px`, button(160))}</td></table>`), 60],
    ['one that is past the page itself, in a contained box', box(LAYOUT, box('overflow:auto;width:400px;height:40px', zoomed(button(80)))), 'whole'],
    ['one that does not hold it, and it runs past the page, in a contained box', box(LAYOUT, box('overflow:auto;width:100px;height:40px', zoomed(button(180)))), 40],
    ['one that holds it by a style alone', box('overflow:auto;width:100px;height:40px;transform:translateX(0)', zoomed(button(80))), 60],
    ['one that may hold it by a style alone', box('overflow:auto;width:100px;height:40px;will-change:transform', zoomed(button(80))), 'edge'],
    ['one that is past the page itself, in a contained page', `<style>html{${LAYOUT}}</style>${box('overflow:auto;width:400px;height:40px', zoomed(button(80)))}`, 'whole'],
  ])('for an absolute box of another zoom, a region: %s', async (_, body, is) => {
    expect(await said(body)).toBe(is);
  });

  // Far out, a position is told in steps that are more than the bound of the rounding (FAR). By how much the button is lost,
  // where the end of the scrolling lies a million px from the window's start, and 1 px farther
  const long = (region: string, width: number, by: number) => box(`overflow:auto;width:100px;${region}`, box(`${LAYOUT}width:${width}px`, button(8, `margin-inline:auto ${-by}px`)));
  const nested = (width: number) => box('overflow:auto;width:300px', box(`overflow:auto;width:100px;margin-left:${width - 250}px`, box(`${LAYOUT}width:250px`, button(300))));
  const scrolled = '<script>document.querySelector("div").scrollLeft = 1e9</script>';
  it.each([
    ['a region that scrolls far', (px: number) => long('', px, 9), 9, 'end'],
    ['right to left', (px: number) => long('direction:rtl', px + 100, 9), 9, 'end'], // it starts at the region's right side
    ['a region that a script has scrolled to its end', (px: number) => long('', px, 9) + scrolled, 9, 'end'],
    ['right to left, and a script has scrolled it to its end', (px: number) => long('direction:rtl', px + 100, 9) + scrolled.replace('1e9', '-1e9'), 9, 'end'],
    ['a region that lies far out in another', nested, 50, 'end'],
    ['the page', (px: number) => box(`${LAYOUT}width:${px}px`, button(8, 'margin-inline:auto -9px')), '9, scrolls', 'end, scrolls'],
    ['the page, which a script has scrolled to its end', (px: number) => `${box(`${LAYOUT}width:${px}px`, button(8, 'margin-inline:auto -9px'))}<script>scrollTo(1e9, 0)</script>`, '9, scrolls', 'end, scrolls'],
  ])('one that lies far out: %s', async (_, page, is, farther) => {
    expect([await said(page(1_000_000)), await said(page(1_000_001))]).toEqual([is, farther]);
  });

  it('one that lies far out, which is no matter where the end is near and what is lost is far', async () => {
    expect(await said(box(REGION, box(LAYOUT, button(8, 'margin-left:2000000px'))))).toBe(1_999_808);
    expect(await said(box(LAYOUT, button(8, 'margin-left:2000000px')))).toBe(1_999_688);
  });

  it('one that scrolls far, by a width that is no whole px', async () => {
    for (const region of ['width:100.015625px', 'width:100.015625px;direction:rtl', 'width:100px;padding-left:5.249999px']) expect([region, await said(long(region, 500_000.375, -1))]).toEqual([region, 'whole']);
    expect([await said(long('width:100.015625px', 500_000, 7)), await said(long('width:100.015625px', 500, 1.1))]).toEqual([7, 1]);
  });

  // The spacing moves the button on, by less than a whole px more or less than it does the end of the page: the paddings go
  // through every part of a px, whatever the text's font
  it('one that lies far out, for the text spacing: nothing is lost with it', async () => {
    for (let part = 0; part < 1; part += 0.05) {
      await on(box(`${LAYOUT}display:flex;width:max-content;margin-left:12000000px;padding-left:${part}px`, `<span>Test input</span>${button(20.65, 'flex:none')}`), async (page) => {
        const known = await page.evaluateHandle(() => new Map() as Known);
        const measure = async (first: boolean) => readPageContent(await page.evaluate(contentAt, { known, first }), 'text spacing');
        const before = await measure(true);
        await page.evaluate(addTextSpacing, TEXT_SPACING);
        expect([part, before.whole.length + before.unsure.length, textSpacingFaults(before, await measure(false))]).toEqual([part, 2, []]);
      });
    }
  });

  // The first are the pages of review 2 and those like them: the spacing makes the line higher, so what is given in lines moves the
  // region's end over the limit, or changes how it is drawn. The button is as much past the end before as after
  const two = '24px - 1lh'; // 8px without the spacing, none with it
  const region = (css: string) => box(`width:100px;overflow:auto;${css}`, box(LAYOUT, button(150)));
  it.each([
    ['the limit, from past it', box('width:300px;overflow:auto', region('margin-left:calc(1000360px - 20lh)')), 'end', 50],
    ['the limit, from before it', box('width:300px;overflow:auto', region('margin-left:calc(999500px + 20lh)')), 50, 'end'],
    ['the limit, of the page', box(`${LAYOUT}width:100px;margin-left:calc(1000360px - 20lh)`, button(150)), 'end', 50],
    ['its size', box(`transform-origin:0 0;scale:calc(1 + sign(${two}))`, region('')), 'end', 50],
    ['its zoom', box(`zoom:calc(1 + sign(${two}))`, region('')), 'end', 50],
    ['the zoom of an absolute box, which is cut before too', box('position:relative;overflow:auto;width:100px;height:40px', `<table style="border-spacing:0"><td style="padding:0">${box(`${LAYOUT}position:absolute;left:0;top:0;width:50px;zoom:calc(1 + sign(${two}))`, button(160))}</td></table>`), 220, 60],
  ])('one that is known with the text spacing alone, or without it alone, fails nothing: %s', async (_, body, without, spaced) => {
    await on(body, async (page) => {
      const known = await page.evaluateHandle(() => new Map() as Known);
      const measure = async (first: boolean) => readPageContent(await page.evaluate(contentAt, { known, first }), 'text spacing');
      const is = (c: PageContent) => [...c.cut.map((i) => i.by), ...c.unsure.map((i) => i.why), ...c.whole.map(() => 'whole')];
      const before = await measure(true);
      await page.evaluate(addTextSpacing, TEXT_SPACING);
      const after = await measure(false);
      expect([is(before), is(after), textSpacingFaults(before, after)]).toEqual([[without], [spaced], []]);
    });
  });

  // the page scrolls to another box, farther than its end is known
  const farther = box('width:1000001px;height:9px', '');
  it.each([
    ['what its box holds', box(`${LAYOUT}width:200px`, button(200)), 'whole, scrolls'],
    ['what runs out of its box', box(`${LAYOUT}width:200px`, button(210)), 'end, scrolls'],
    ['what runs out of its box at the start', box(`${LAYOUT}width:200px;margin-left:50px`, button(200, 'margin-left:-9px')), 'whole, scrolls'],
    ['what a region holds that is in such a box itself', box(LAYOUT, box(REGION, box(`${LAYOUT}width:100px`, button(150)) + box('width:300px;height:9px', ''))), 'whole, scrolls'],
    ['a page that hides what it does not show', `<style>html{overflow-x:hidden}</style>${box(`${LAYOUT}width:200px`, button(210))}`, 'whole'],
    ['a contained page that holds it', `<style>html{${LAYOUT}width:1000001px}</style>${button(210)}`, 'whole, scrolls'],
    ['a contained page that it runs out of', `<style>html{${LAYOUT}width:1000001px}</style>${button(210, 'margin-left:1000000px')}`, 'end, scrolls'],
  ])('the page: %s', async (_, body, is) => {
    expect(await said(body + farther)).toBe(is);
  });

  it('the blank after the last letter, where it may lie at either side', async () => {
    const text = (margin: number) => at(box('width:70px;overflow:auto', box(`${LAYOUT}width:150px`, `<span style="display:block;width:max-content;margin:0 ${margin}px 0 auto;letter-spacing:4px;transform:scaleY(-1)">Save</span>`)));
    const [blank, letters] = [await text(-4.8), await text(-5.5)];
    expect([blank.cut, blank.unsure.map((i) => i.why)]).toEqual([[], ['blank']]);
    expect(letters.cut).toEqual([expect.objectContaining({ by: 6 })]);
  });

  // what is wholly out of view is taken as parked: so is what may be
  const parked = (region: string, width: string, inside: number, margin = 0) => at(box(`margin-left:${margin}px`, box(`overflow-x:auto;${region}`, box(`${LAYOUT}position:relative;height:9px;width:${width}`, button(50, `position:absolute;inset-inline-start:calc(100% - ${inside}px)`)))));
  const RTL = 'direction:rtl;width:84.8553px;border:4.87088px solid';
  it.each([
    ['none of it is', 'width:60px', '100px', 0, true],
    ['no more of it is than the rounding can be', 'width:60px', '100px', 1, true],
    ['more of it is', 'width:60px', '100px', 3, false],
    ['right to left, where the browser scrolls one px less', RTL, '2790.73px', 1.04411, true, 1.25567],
    ['right to left, where its width is rounded too', 'direction:rtl;width:49.6154px', '592.527px', 1.2151, true, 10.065],
    ['right to left, more of it is', RTL, '2790.73px', 3, false, 1.25567],
    ['it scrolls far', 'width:100.359375px', '900000px', 0, true],
  ])('whether a button at its end is in view: %s', async (_, region, width, inside, gone, margin?: number) => {
    expect((await parked(region, width, inside, margin)).cut).toEqual([expect.objectContaining({ gone })]);
  });

  it('but where the scrolling starts, nothing is taken as parked: a narrow button that another box cuts is in view', async () => {
    for (const direction of ['ltr', 'rtl']) {
      const { cut } = await at(box(`${REGION}direction:${direction}`, box(LAYOUT, box('height:10px;overflow-y:clip', button(2, 'height:20px')))));
      expect([direction, cut]).toEqual([direction, [expect.objectContaining({ by: 10, gone: false })]]);
    }
  });

  it.each([
    ['nothing scrolls', '', 100],
    ['the region scrolls to another box', box('width:250px;height:9px', ''), 50],
  ])('but a box that sticks is cut where no scrolling brings it in: %s', async (_, more, is) => {
    expect(await said(box(REGION, box(`${LAYOUT}position:sticky;left:0;width:200px`, button(300)) + more))).toBe(is);
  });
});

describe.concurrent('what layout containment has no part in stays as it was', () => {
  const popover = (css: string) => `<div id="p" popover style="position:absolute;inset:auto;left:0;top:0;margin:0;border:0;padding:0;overflow:visible;${css}">${button(400)}</div><script>document.getElementById('p').showPopover()</script>`;
  // a picture whose content is drawn past its box, which no scrolling reaches either, and which is not judged
  const svg = (inner: string) => `<svg width="100" height="50" style="overflow:visible"><foreignObject x="250" width="200" height="50" style="overflow:visible">${inner}</foreignObject></svg>`;
  it.each([
    ['an overflow, no containment', box('', button(400)), 'whole, scrolls'],
    ['paint containment, which clips', box('contain:content', button(400)), 80],
    ['a size container', box('container-type:inline-size', button(400)), 'whole, scrolls'],
    ['a size container that its content fits', box('container-type:inline-size', button(320)), 'whole'],
    ['sticky, no containment', box('width:900px', box('position:sticky;left:0;width:200px', button(400))), 'whole, scrolls'],
    ['sticky, contained and reached', box(`${LAYOUT}width:900px`, box('position:sticky;left:0;width:200px', button(400))), 'whole, scrolls'],
    ['fixed', box('position:fixed;left:0;top:0;width:200px', button(400)), 80],
    ['fixed and contained', box(`${LAYOUT}position:fixed;left:0;top:0;width:200px`, button(400)), 80],
    ['a transform, no containment', box('transform:translateX(100px);width:200px', button(400)), 'whole, scrolls'],
    ['a transform that brings the contained box into view', box('transform:scale(.5);transform-origin:0 0', box(LAYOUT, button(600))), 'whole'],
    ['zoom, no containment', box('zoom:2', button(200)), 'whole, scrolls'],
    ['zoom on the page, contained and in view', `<style>html{zoom:2}</style>${box(LAYOUT, button(160))}`, 'whole'],
    ['overflow: clip beside the contained box', box('overflow:clip;width:100px;height:9px', '') + box(`${LAYOUT}width:900px`, button(400)), 'whole, scrolls'],
    ['a page scrolled by a script', `${box(`${LAYOUT}width:900px`, button(400, 'margin-left:250px'))}<script>scrollTo(200, 0)</script>`, 'whole, scrolls'],
    ['an absolute popover in a contained box, which it leaves', box(`${LAYOUT}height:9px`, popover('width:max-content')), 'whole, scrolls'],
    ['content of an SVG, no containment', svg(button(200)), 'whole'],
    ['content of an SVG in a region, no containment', box(REGION, svg(button(200))), 'whole'],
    ['content of an SVG, another containment', box('contain:style', svg(button(200))), 'whole'],
    ['a contained button of an SVG', svg(button(200, LAYOUT)), 'whole'],
    ['a region of an SVG with a contained box in it', svg(box(REGION, box(LAYOUT, button(100)))), 'whole'],
    ['a contained region of an SVG', svg(box(`${LAYOUT}${REGION}`, button(300))), 'whole'],
  ])('%s', async (_, body, is) => {
    expect(await said(body)).toBe(is);
  });

  it('in quirks mode too, where the contained box is judged as anywhere', async () => {
    const quirks = async (body: string) => said(body, '');
    expect([await quirks(box('', button(400))), await quirks(box(`${LAYOUT}width:900px`, button(400))), await quirks(box(LAYOUT, button(400)))]).toEqual(['whole, scrolls', 'whole, scrolls', 80]);
  });
});
