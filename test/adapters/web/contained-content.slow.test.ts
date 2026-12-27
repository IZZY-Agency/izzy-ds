// What overflows a box with layout containment is in no scrollable area (issue #276): the measurement behind web/reflow and
// web/text-spacing finds it past the page's edge, or past the end of the region around that box. In Playwright's Chromium,
// on minimal pages 320 px wide: test inputs, for what the example has no component for. The one that is judged is a button
// of a set width, so that no amount here depends on the machine's fonts.
// Slow-tier file: it needs Chromium.
import { chromium, type Browser, type Page } from '@playwright/test';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { contentAt, readPageContent, type PageContent } from '../../../src/adapters/web/rendered/cut-content.js';

vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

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
    ['the region is drawn twice as large', box('width:100px;transform:scale(2);transform-origin:0 0', box('overflow-x:auto;width:100px', box(LAYOUT, button(150)))), 100],
    ['the region is zoomed', box('zoom:2', box('overflow-x:auto;width:100px', box(LAYOUT, button(150)))), 100],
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
    ['drawn larger', flush('margin-left:0.160684px;transform:scale(3.59562);transform-origin:0 0', 'width:72.8462px;padding:0 0.0154241px;border:2.18328px solid', 1.90581, 703.608)],
    ['drawn larger, no padding', flush('margin-left:1.56792px;transform:scale(3.6);transform-origin:0 0', 'width:119.703px;border:0.695425px solid', 20.1562, 2386.36)],
    ['zoomed, no padding', flush('margin-left:5.51736px;zoom:5.95302', 'width:103.537px;border:1.35349px solid', 24.5288, 1353.97)],
    ['zoomed', flush('margin-left:3.92384px;zoom:5.91142', 'width:178.416px;padding:0 0.00655054px;border:1.52483px solid', 25.5939, 718.899)],
    ['a width that rounds up, of a region that scrolls far', flush('', 'width:80.5px', 0, 1500)],
    ['zoomed out, a padding that is laid out as none', flush('zoom:0.5', 'width:20px;padding:0 0.03px', 0, 3000)],
    ['a script has scrolled it far', `${flush('', 'width:80.4px', 0, 1500)}<script>document.querySelector('div > div').scrollLeft = 1400</script>`],
    ['its padding counts in its width', flush('', 'width:80.5px;padding:0 9px;box-sizing:border-box', 0, 1500)],
    ['in a picture that is drawn larger', `<svg width="300" height="500" viewBox="0 0 30 50"><foreignObject width="30" height="50">${flush('margin-left:0.160684px', 'width:20.8462px;padding:0 0.0154241px;border:2.18328px solid', 1.90581, 703.608)}</foreignObject></svg>`],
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
    const past = (by: number, zoom = 1) => said(box(`zoom:${zoom}`, box('overflow-x:auto;width:100px', box(LAYOUT, button(100 + by)))));
    expect([await past(0.9), await past(1.1), await past(0.7, 2), await past(0.8, 2)]).toEqual(['whole', 1, 'whole', 2]);
  });

  it('is not judged in a region that is turned, nor where the box scrolls nothing or does not say what it scrolls', async () => {
    const inner = box(REGION, box(LAYOUT, button(300)));
    expect(await said(box('transform:rotate(3deg);margin:50px 0', inner))).toBe('whole');
    const cell = `<td style="${LAYOUT}width:100px;max-width:100px;padding:0">${button(200)}</td>`;
    expect(await said(`<table><tr style="overflow-x:auto">${cell}</tr></table>`)).toBe('whole');
    for (const group of ['tbody', 'thead', 'tfoot']) expect([group, await said(`<table><${group} style="overflow-x:auto"><tr>${cell}</tr></${group}></table>`)]).toEqual([group, 'whole']);
    expect(await said(`<ruby style="overflow-x:auto">${box(`${LAYOUT}display:inline-block;width:100px`, button(200))}</ruby>`)).toBe('whole');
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
