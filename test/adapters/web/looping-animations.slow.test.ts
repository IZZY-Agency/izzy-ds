// The rendered motion pass (Plan 4 Task 12, unslop plan): looping animations, rendered transitions and the real-pointer
// hover scale, on pages filled with page.setContent in Playwright's Chromium. Every page here is a test input; each
// carries the FAKE DATA banner.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium, type Browser, type BrowserContextOptions, type Page } from '@playwright/test';
import { compile } from 'tailwindcss';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { packageRoot } from '../../../src/core/package-root.js';
import type { Finding, RenderConfig } from '../../../src/core/types.js';
import { renderedUnitId } from '../../../src/check/units.js';
import type { UnjudgedItem } from '../../../src/core/unjudged.js';
import { HOVER_MS, loopingAnimations } from '../../../src/adapters/web/rendered/looping-animations.js';
import { timersRun } from '../../../src/adapters/web/rendered/page-clock.js';
import type { RenderUnit } from '../../../src/adapters/web/rendered/plan-file.js';
import { limit } from '../../helpers/limits.js';

const config: RenderConfig = { brand: 'fx', appearance: 'dark', direction: 'ltr', textSize: 'default', locale: 'en' };
// test input: the unit the findings belong to (no page is visited through its URL here)
const unit: RenderUnit = {
  id: renderedUnitId('web', 'Button', 'default', config), component: 'Button', state: 'default', config,
  url: 'about:blank', checks: ['motion'], screenshot: '',
};
const render = (element: string): Finding['render'] => ({ component: 'Button', state: 'default', config, element });

const BANNER = '<div translate="no" style="background:#b00020;color:#fff;padding:4px 8px;font:700 14px/1.4 sans-serif">FAKE DATA — test input</div>';
const looping = (sel: string, name: string): Finding => ({
  rule: 'web/looping-animation', scope: 'web', stage: 'rendered', render: render(sel),
  message: `"${sel}" loops "${name}" forever, but it isn't a live region or a progress indicator; stop it, or mark what it reports (role="status", aria-busy)`,
});
const transitionAll = (sel: string, duration: string): Finding => ({
  rule: 'web/transition-all', scope: 'web', stage: 'rendered', render: render(sel),
  message: `"${sel}" transitions "all" for ${duration}, so every property animates, layout included; name the properties instead (transition-property: color, background-color, opacity, transform)`,
});
const layout = (sel: string, property: string, duration: string): Finding => ({
  rule: 'web/animated-layout-property', scope: 'web', stage: 'rendered', render: render(sel),
  message: `"${sel}" transitions "${property}" for ${duration}, which re-runs layout on every frame; animate transform or opacity instead`,
});
const hoverScale = (sel: string, factor: string, hovered: string): Finding => ({
  rule: 'web/hover-scale', scope: 'web', stage: 'rendered', render: render(sel),
  message: `"${sel}" scales to ${factor} when "${hovered}" is hovered, which moves what's under the pointer; use a color or surface step on hover, and keep scale for press (:active)`,
});
const byRule = (findings: Finding[], rule: string) => findings.filter((f) => f.rule === rule);
const sortByElement = (fs: Finding[]) => [...fs].sort((a, b) => (a.render!.element! < b.render!.element! ? -1 : 1));

// test input: Tailwind's own compiled rules for the classes below (the kit's devDependency tailwindcss), so the hover
// variants come with their real `@media (hover: hover)` wrapper and the scale utilities with their custom properties
async function tailwindCss(): Promise<string> {
  const twDir = path.join(packageRoot(), 'node_modules/tailwindcss');
  const compiler = await compile('@import "tailwindcss/utilities";\n@custom-variant pointer (&:hover);', {
    base: twDir,
    loadStylesheet: async (id: string) => {
      if (id !== 'tailwindcss/utilities') throw new Error(`unexpected stylesheet ${id}`);
      const file = path.join(twDir, 'utilities.css');
      return { path: file, base: twDir, content: await readFile(file, 'utf8') };
    },
  });
  return compiler.build(['group', 'group-hover:scale-105', 'hover:scale-100', 'active:scale-95', 'hover:scale-105', 'pointer:scale-105', 'duration-300']);
}

let browser: Browser;
let tw: string;
beforeAll(async () => {
  browser = await chromium.launch();
  tw = await tailwindCss();
}, 60_000);
afterAll(async () => {
  await browser?.close();
});

// A new context (reduced motion, as runRendered's are) and page with `head` (after the Tailwind rules) and `body`.
async function pageWith(head: string, body: string, options: BrowserContextOptions = {}): Promise<Page> {
  const context = await browser.newContext({ reducedMotion: 'reduce', ...options });
  const page = await context.newPage();
  await page.setContent(`<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${tw}</style>${head}</head><body>${body}</body></html>`);
  return page;
}
const closePage = (page: Page) => page.context().close();

// test input: the main page. Its sections, in order: animations, transitions, hover.
const MAIN_HEAD = `
<style>
  @keyframes pulse { from { opacity: 1 } to { opacity: .5 } }
  @keyframes spin { to { rotate: 1turn } }
  @keyframes fade { from { opacity: 0 } to { opacity: 1 } }
  @media (prefers-reduced-motion: no-preference) { .badge { animation: pulse 2s infinite } }
  .spinner { display: inline-block; width: 8px; height: 8px; animation: spin 1s linear infinite }
  .entrance { animation: fade .5s 3 }
  .mirror { scale: -1 } .mirror:hover { scale: -1.05 }
  .mirror-down { scale: -1.05 } .mirror-down:hover { scale: -1 }
  .turn { transform: rotate(90deg) } .turn:hover { scale: 2 .5; transform: rotate(90deg) scale(2, .5) }
  .grow:hover { scale: 1.05 }
  .grow-t:hover { transform: scale(1.05) }
  .shift { translate: -50% } .shift:hover { scale: 1.05 }
  .slow:hover { scale: 1.1 }
</style>`;
const MAIN_BODY = `
${BANNER}
<section>
  <span class="badge">New</span>
  <div role="status"><span class="spinner"></span></div>
  <div class="entrance">In</div>
  <p id="glow">Glow</p>
  <p id="unnamed">Unnamed</p>
  <p id="stopped">Stopped</p>
</section>
<section>
  <div class="duration-300">Duration only</div>
  <div style="transition: opacity 200ms">Opacity</div>
  <div style="transition: all 0s">All, no time</div>
  <div>No transition</div>
  <div id="width" style="transition: width 200ms">Width</div>
  <div style="transition: width 200ms; transition-duration: 0s">Width, no time</div>
  <div style="transition: font-size 200ms">Font size</div>
  <div style="transition: font 200ms">Font</div>
  <div style="transition: font-size 0s">Font size, no time</div>
</section>
<section>
  <a href="#a" class="group"><span class="group-hover:scale-105">Group child</span></a>
  <button type="button" class="pointer:scale-105">Pointer</button>
  <button type="button" class="hover:scale-100">Hundred</button>
  <button type="button" class="active:scale-95">Active</button>
  <div class="hover:scale-105">Not interactive</div>
  <button type="button" class="hover:scale-105" style="display: none">Gone</button>
  <button type="button" class="hover:scale-105" style="visibility: hidden">Hidden</button>
  <button type="button" class="mirror">Mirror</button>
  <button type="button" class="mirror-down">Mirror down</button>
  <button type="button" class="turn">Turn</button>
  <button type="button" class="grow">Grow</button>
  <button type="button" class="grow-t">Grow transform</button>
  <div style="padding-left: 200px"><button type="button" class="shift">Shift</button></div>
  <div class="group"><img class="group-hover:scale-105" alt="" width="10" height="10" src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='10'/%3E"><a href="#c">Read</a></div>
  <button type="button" class="slow" style="transition: scale 1s !important">Slow</button>
</section>
<script>
  document.getElementById('glow').animate([{ opacity: 1 }, { opacity: .5 }], { duration: 1000, iterations: Infinity, id: 'glow' });
  document.getElementById('unnamed').animate([{ opacity: 1 }, { opacity: .5 }], { duration: 1000, iterations: Infinity });
  document.getElementById('stopped').animate([{ opacity: 1 }, { opacity: .5 }], { duration: 1000 }).playbackRate = 0;
</script>`;

const S1 = 'body > section:nth-of-type(1)';
const S2 = 'body > section:nth-of-type(2)';
const S3 = 'body > section:nth-of-type(3)';

describe('loopingAnimations', () => {
  it('reports looping animations, rendered transitions and hover scale on one page, and leaves it as it was', async () => {
    const page = await pageWith(MAIN_HEAD, MAIN_BODY);
    try {
      const details: string[] = [];
      const findings = await loopingAnimations(page, unit, details);

      // looping: the badge's CSS animation, the two script animations; never the spinner in role=status or the entrance
      expect(sortByElement(byRule(findings, 'web/looping-animation'))).toEqual(sortByElement([
        looping(`${S1} > span:nth-of-type(1)`, 'pulse'),
        looping(`${S1} > p:nth-of-type(1)`, 'glow'),
        looping(`${S1} > p:nth-of-type(2)`, '(script)'),
      ]));
      // the cascade's initial `all` with Tailwind's duration-300 alone
      expect(byRule(findings, 'web/transition-all')).toEqual([transitionAll(`${S2} > div:nth-of-type(1)`, '300ms')]);
      // a layout property, completed at run time (the state of a conditional spread)
      expect(byRule(findings, 'web/animated-layout-property')).toEqual([
        layout(`${S2} > div:nth-of-type(5)`, 'width', '200ms'),
        layout(`${S2} > div:nth-of-type(7)`, 'font-size', '200ms'),
        layout(`${S2} > div:nth-of-type(8)`, 'font', '200ms'),
      ]);
      // hover scale, through the real pointer
      expect(sortByElement(byRule(findings, 'web/hover-scale'))).toEqual(sortByElement([
        hoverScale(`${S3} > a:nth-of-type(1) > span:nth-of-type(1)`, '1.05', `${S3} > a:nth-of-type(1)`),
        hoverScale(`${S3} > button:nth-of-type(1)`, '1.05', `${S3} > button:nth-of-type(1)`), // a custom variant
        hoverScale(`${S3} > button:nth-of-type(6)`, '1.05', `${S3} > button:nth-of-type(6)`), // scale -1 → -1.05
        hoverScale(`${S3} > button:nth-of-type(9)`, '1.05', `${S3} > button:nth-of-type(9)`), // :hover { scale }
        hoverScale(`${S3} > button:nth-of-type(10)`, '1.05', `${S3} > button:nth-of-type(10)`), // :hover { transform }
        hoverScale(`${S3} > div:nth-of-type(2) > button:nth-of-type(1)`, '1.05', `${S3} > div:nth-of-type(2) > button:nth-of-type(1)`), // translate -50%
        hoverScale(`${S3} > div:nth-of-type(3) > img:nth-of-type(1)`, '1.05', `${S3} > div:nth-of-type(3) > a:nth-of-type(1)`), // a .group card
        hoverScale(`${S3} > button:nth-of-type(11)`, '1.10', `${S3} > button:nth-of-type(11)`), // an inline !important transition
      ]));
      expect(findings).toHaveLength(3 + 1 + 3 + 8);
      // the hidden buttons are filtered out before hovering, every hover succeeded, and the stopped animation threw nothing
      expect(details).toEqual([]);

      // the page's own transitions are as they were, and the page is back at reduce
      expect(await page.evaluate(() => getComputedStyle(document.getElementById('width')!).transitionDuration)).toBe('0.2s');
      expect(await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches)).toBe(true);
    } finally {
      await closePage(page);
    }
  }, 120_000);

  it('skips the hover pass in a context whose (hover: hover) does not match (hasTouch)', async () => {
    // test input: a plain :hover rule, outside any @media (hover: hover), which a real hover would apply
    const page = await pageWith('<style>.plain:hover { scale: 1.05 }</style>',
      `${BANNER}<button type="button" class="hover:scale-105">Grow</button><button type="button" class="plain">Plain</button>`, { hasTouch: true });
    try {
      expect(await page.evaluate(() => matchMedia('(hover: hover)').matches)).toBe(false);
      const left: UnjudgedItem[] = [];
      const details: string[] = [];
      const findings = await loopingAnimations(page, unit, details, undefined, undefined, left);
      expect(byRule(findings, 'web/hover-scale')).toEqual([]);
      expect(details).toEqual(["hover scale: not checked: the page doesn't match (hover: hover)"]);
      expect(left).toEqual([{ why: "the page doesn't match (hover: hover)", unknown: true }]);
    } finally {
      await closePage(page);
    }
  }, 60_000);

  it("keeps a link covering the viewport's top-left corner unhovered before its hover (the parking element)", async () => {
    const page = await pageWith(
      '<style>.corner { position: fixed; left: 0; top: 0; padding: 8px } .corner:hover { scale: 1.05 }</style>',
      `<a href="#top" class="corner">Logo</a><main style="padding-top: 48px">${BANNER}</main>`,
    );
    try {
      const details: string[] = [];
      const findings = await loopingAnimations(page, unit, details);
      expect(byRule(findings, 'web/hover-scale')).toEqual([hoverScale('body > a:nth-of-type(1)', '1.05', 'body > a:nth-of-type(1)')]);
      expect(details).toEqual([]);
    } finally {
      await closePage(page);
    }
  }, 60_000);

  for (const [name, hidden] of [['display: none', 'display: none'], ['visibility: hidden', 'visibility: hidden']] as const) {
    it(`filters a ${name} button out before hovering: no failed hover, well under the hover timeout`, async () => {
      const page = await pageWith('', `${BANNER}<button type="button" class="hover:scale-105" style="${hidden}">Hidden</button><button type="button">Visible</button>`);
      try {
        const details: string[] = [];
        const t0 = Date.now();
        const findings = await loopingAnimations(page, unit, details);
        const took = Date.now() - t0;
        expect(byRule(findings, 'web/hover-scale')).toEqual([]);
        // the cause: nothing was hovered and failed (that would be a "couldn't be hovered" detail)
        expect(details).toEqual([]);
        // and the time only as a backstop, clear of what a failed hover costs (HOVER_MS) plus a loaded machine's slack
        expect(took).toBeLessThan(HOVER_MS + 2000);
      } finally {
        await closePage(page);
      }
    }, 60_000);
  }

  it('stops the hover pass under an open modal dialog, says why, and finishes in under 5 s', async () => {
    const page = await pageWith('', `${BANNER}<button type="button" class="hover:scale-105">Grow</button><dialog id="d"><p>Modal</p></dialog>
<script>document.getElementById('d').showModal();</script>`);
    try {
      const details: string[] = [];
      const t0 = Date.now();
      const findings = await loopingAnimations(page, unit, details);
      expect(Date.now() - t0).toBeLessThan(5000);
      expect(byRule(findings, 'web/hover-scale')).toEqual([]);
      expect(details).toHaveLength(1);
      expect(details[0]).toContain('body > dialog:nth-of-type(1)');
      expect(details[0]).toMatch(/parking point/);
    } finally {
      await closePage(page);
    }
  }, 60_000);

  // Round 2, row 1: only what the hover causes is judged (test inputs, each page with the FAKE DATA banner).
  it('a scroll listener that shrinks a sticky logo gives no finding (both readings share one scroll position)', async () => {
    const page = await pageWith(
      `<style>header { position: sticky; top: 0; background: #fff } .logo { display: inline-block } body.scrolled .logo { scale: .8 }
        .low { position: absolute; top: 2400px; left: 8px } main { height: 3000px }</style>`,
      `<header><span class="logo">Logo</span></header>${BANNER}<main><a href="#low" class="low">Low link</a><a href="#top">Top link</a></main>
<script>addEventListener('scroll', () => document.body.classList.toggle('scrolled', scrollY > 0));</script>`,
    );
    try {
      const details: string[] = [];
      const findings = await loopingAnimations(page, unit, details);
      expect(byRule(findings, 'web/hover-scale'), JSON.stringify(details)).toEqual([]);
    } finally {
      await closePage(page);
    }
  }, 60_000);

  it('an IntersectionObserver reveal gives no finding (the target is brought into view before its unhovered reading)', async () => {
    const page = await pageWith(
      `<style>.reveal { display: inline-block; scale: .5 } .reveal.in { scale: 1 } .low { margin-top: 2400px }</style>`,
      `${BANNER}<a href="#top">Top link</a><div class="low"><span class="reveal">Reveal</span><a href="#low">Low link</a></div>
<script>new IntersectionObserver((es) => { for (const e of es) if (e.isIntersecting) e.target.classList.add('in'); }).observe(document.querySelector('.reveal'));</script>`,
    );
    try {
      const details: string[] = [];
      const findings = await loopingAnimations(page, unit, details);
      expect(byRule(findings, 'web/hover-scale'), JSON.stringify(details)).toEqual([]);
    } finally {
      await closePage(page);
    }
  }, 60_000);

  it('a hover scale on a below-the-fold button an observer scales up while out of view is still found (round 3, finding 3)', async () => {
    // Without bringing the target into view first, its unhovered reading is the out-of-view 1.2, and the hover's 1.05
    // (taken once hover has scrolled it in, where the observer has set it back to 1) looks like no growth at all.
    const page = await pageWith(
      `<style>.low { margin-top: 2400px; scale: 1 } .low.away { scale: 1.2 } .low:hover { scale: 1.05 }</style>`,
      `${BANNER}<a href="#top">Top link</a><div><button type="button" class="low away">Low button</button></div>
<script>new IntersectionObserver((es) => { for (const e of es) e.target.classList.toggle('away', !e.isIntersecting); }).observe(document.querySelector('.low'));</script>`,
    );
    try {
      const details: string[] = [];
      const findings = await loopingAnimations(page, unit, details);
      const low = 'body > div:nth-of-type(2) > button:nth-of-type(1)';
      expect(byRule(findings, 'web/hover-scale'), JSON.stringify(details)).toEqual([hoverScale(low, '1.05', low)]);
    } finally {
      await closePage(page);
    }
  }, 60_000);

  it('an element a timer grows steadily gives no finding, and is listed as changing scale on its own', async () => {
    const page = await pageWith('', `${BANNER}<span id="grow" style="display: inline-block">Grows</span><a href="#a">Link</a>
<script>let s = 1; setInterval(() => { s += 0.005; document.getElementById('grow').style.scale = String(s); }, 5);</script>`);
    try {
      const details: string[] = [];
      const findings = await loopingAnimations(page, unit, details);
      expect(byRule(findings, 'web/hover-scale')).toEqual([]);
      expect(details).toEqual(['hover scale: "body > span:nth-of-type(1)" not judged: it changes scale on its own (between two parked readings with no hover between them)']);
    } finally {
      await closePage(page);
    }
  }, 60_000);

  it("a scale the hover sets and the unhover doesn't undo gives no finding (the reading after the park decides)", async () => {
    // test input: a script that grows the element on the first mouseenter of any link, for good
    const page = await pageWith('', `${BANNER}<span id="grow" style="display: inline-block">Grows</span><a href="#a">Link</a>
<script>document.querySelector('a').addEventListener('mouseenter', () => { document.getElementById('grow').style.scale = '1.5'; });</script>`);
    try {
      const details: string[] = [];
      const findings = await loopingAnimations(page, unit, details);
      expect(byRule(findings, 'web/hover-scale'), JSON.stringify(details)).toEqual([]);
      expect(details).toEqual([]);
    } finally {
      await closePage(page);
    }
  }, 60_000);

  // Round 2, row 8: every hover has its timeout, and a hover that covers the parking point stops the step.
  it("a button an overlay covers is listed as not judged within the hover timeout; the corner isn't covered", async () => {
    const page = await pageWith(
      `<style>.cover { position: fixed; left: 0; top: 100px; width: 400px; height: 60px; background: #eee } .shut:hover, .open:hover { scale: 1.05 }</style>`,
      `${BANNER}<div style="height: 110px"></div><button type="button" class="shut">Covered</button><div class="cover"></div>
<div style="height: 120px"></div><button type="button" class="open">Open</button>`,
    );
    try {
      const details: string[] = [];
      const t0 = Date.now();
      const findings = await loopingAnimations(page, unit, details);
      expect(Date.now() - t0).toBeLessThan(5000);
      expect(byRule(findings, 'web/hover-scale').map((f) => f.render!.element)).toEqual(['body > button:nth-of-type(2)']);
      expect(details).toHaveLength(1);
      expect(details[0]).toMatch(/^hover scale: "body > button:nth-of-type\(1\)" not judged: it couldn't be hovered within 1000 ms/);
    } finally {
      await closePage(page);
    }
  }, 60_000);

  it('a button whose hover opens a modal is not judged, and the parking-point reason is given', async () => {
    const page = await pageWith('<style>.opens:hover { scale: 1.05 }</style>',
      `${BANNER}<button type="button" class="opens">Opens</button><dialog id="d"><p>Modal</p></dialog>
<script>document.querySelector('.opens').addEventListener('mouseenter', () => document.getElementById('d').showModal());</script>`);
    try {
      const details: string[] = [];
      const findings = await loopingAnimations(page, unit, details);
      expect(byRule(findings, 'web/hover-scale')).toEqual([]);
      expect(details).toHaveLength(1);
      expect(details[0]).toMatch(/parking point \(0, 0\) is covered by "body > dialog:nth-of-type\(1\)"/);
    } finally {
      await closePage(page);
    }
  }, 60_000);

  // issue #318: a page may hold its animation frames back (a story with a fake clock), for good or from some moment on
  const HELD = 'no animation frame came within 2 s (a fake clock holds them back, or the page was busy that long)';
  const WHY = 'no animation frame came in time';
  const CLOCK = "give the state the browser's own clock, without a fake one, to have it judged";
  // test input: `after` frames are given as the browser gives them, and then none
  const holds = (after: number) => `<script>{ const real = window.requestAnimationFrame.bind(window); let left = ${after}; window.requestAnimationFrame = (f) => (left-- > 0 ? real(f) : 0); }</script>`;
  const GROWS = '<style>.grow:hover { scale: 1.05 }</style>';
  const BUTTONS = '<button type="button" class="grow">One</button><button type="button" class="grow">Two</button>';

  it('a page that gives no animation frame: the loops and the transitions are reported, the hover step is not run and says so', async () => {
    const page = await pageWith(`${GROWS}<style>@keyframes spin { to { rotate: 1turn } } .spin { animation: spin 1s linear infinite } .all { transition: all 200ms } .wide { transition: width 200ms }</style>${holds(0)}`,
      `${BANNER}<p class="spin">Spins</p><p class="all">All</p><p class="wide">Wide</p>${BUTTONS}`);
    try {
      const details: string[] = [];
      const left: UnjudgedItem[] = [];
      const findings = await loopingAnimations(page, unit, details, Infinity, () => 2000, left);
      expect(findings).toEqual([looping('body > p:nth-of-type(1)', 'spin'), transitionAll('body > p:nth-of-type(2)', '200ms'), layout('body > p:nth-of-type(3)', 'width', '200ms')]);
      expect(details).toEqual([`hover scale: not checked: ${HELD}, so nothing that scales on hover was judged; ${CLOCK}`]);
      expect(left).toEqual([{ why: WHY, unknown: true }]); // nothing was looked for, so what is there isn't known
      expect(await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches)).toBe(true);
    } finally {
      await closePage(page);
    }
  }, limit(10_000));

  // two frames before the page is read, then four for each element: two after the scroll, two between the parked readings
  it.each([[2, 1, 0], [4, 1, 0], [6, 2, 1], [8, 2, 1]])('a page that gives %i frames and then none: the hover step stops before button %i and keeps what it judged', async (frames, button, judged) => {
    const page = await pageWith(`${GROWS}${holds(frames)}`, `${BANNER}${BUTTONS}`);
    try {
      const details: string[] = [];
      const left: UnjudgedItem[] = [];
      const findings = await loopingAnimations(page, unit, details, Infinity, () => 2000, left);
      expect(details).toEqual([`hover scale: stopped before "body > button:nth-of-type(${button})" after judging ${judged} of 2 elements: ${HELD}; ${CLOCK}`]);
      // the ones not reached by name, and that a hover on one of them could scale something else
      expect(left).toEqual([...[1, 2].slice(judged).map((n) => ({ why: WHY, element: `body > button:nth-of-type(${n})`, inside: true })), { why: WHY, unknown: true }]);
      const first = 'body > button:nth-of-type(1)';
      expect(findings).toEqual(judged === 0 ? [] : [hoverScale(first, '1.05', first)]);
      expect(await page.evaluate(() => document.documentElement.children.length)).toBe(2); // the parking element is gone
    } finally {
      await closePage(page);
    }
  }, limit(10_000));

  // review 1 of #355: a request can be lost for good (made while a fake clock was in place), so the page is asked again
  it('a frame or a timer that is lost once is asked for again', async () => {
    const page = await pageWith(`${GROWS}<script>for (const name of ['requestAnimationFrame', 'setTimeout']) { const real = window[name].bind(window); let first = true; window[name] = (...a) => { if (first) { first = false; return 0; } return real(...a); }; }</script>`, `${BANNER}${BUTTONS}`);
    try {
      expect(await timersRun(page, 4000)).toBe(true);
      const details: string[] = [];
      expect(await loopingAnimations(page, unit, details, Infinity, () => 4000)).toHaveLength(2);
      expect(details).toEqual([]);
    } finally {
      await closePage(page);
    }
  }, limit(10_000));

  // review 1 of #355, finding 3: a step that stopped for another reason left as much out
  const button = (n: number) => `body > button:nth-of-type(${n})`;
  const DIALOG = '<dialog id="d"><p>Modal</p></dialog>';
  it.each<[string, string, string, number, string, string[]]>([
    ['whose parking point is covered from the start', DIALOG, "document.getElementById('d').showModal()", Infinity, 'the parking point was covered', [button(1), button(2)]],
    ['whose parking point a hover covers', DIALOG, "document.querySelector('button').addEventListener('mouseenter', () => document.getElementById('d').showModal())", Infinity, 'the parking point was covered', [button(1), button(2)]],
    // test input: the element the pointer is parked on never stands still, so Playwright does not hover it
    ['where the pointer can\'t be parked', '', "let n = 0; const shake = () => { document.documentElement.querySelector(':scope > div')?.style.setProperty('left', n++ % 2 ? '0px' : '-0.4px', 'important'); requestAnimationFrame(shake); }; shake()", Infinity, "the pointer couldn't be parked", [button(1), button(2)]],
    ['whose time budget is used up', '', '', 0, 'the time budget of the hover step was used up', [button(1), button(2)]],
    ['where every element is judged', '', '', Infinity, '', []],
  ])('a page %s: what the hover step did not reach is data too', async (_, extra, script, deadline, why, names) => {
    const page = await pageWith(GROWS, `${BANNER}${BUTTONS}${extra}<script>${script}</script>`);
    try {
      const [details, left]: [string[], UnjudgedItem[]] = [[], []];
      await loopingAnimations(page, unit, details, deadline, undefined, left);
      expect(details).toHaveLength(names.length === 0 ? 0 : 1);
      expect(left).toEqual(names.length === 0 ? [] : [...names.map((element) => ({ why, element, inside: true })), { why, unknown: true }]);
    } finally {
      await closePage(page);
    }
  }, limit(10_000));

  // review 2 of #355, finding 3: the step goes on after an element it could not reach, and what that one scales is not known
  it.each([
    ['hovered', '<div style="position:absolute;inset:auto 0 0 0;height:60px;background:#fff"></div>', '', `it couldn't be hovered within ${HOVER_MS} ms`],
    // test input: an element that moves in every frame, so Playwright does not call it stable and scrolls nothing
    ['scrolled into view', '', "const b = document.querySelectorAll('button')[1]; let n = 0; const go = () => { b.style.marginLeft = `${n++ % 2 * 9}px`; requestAnimationFrame(go); }; go()", `it couldn't be scrolled into view within ${HOVER_MS} ms`],
  ])('an element that could not be %s is data, and the others are judged', async (_, cover, script, why) => {
    const page = await pageWith(`${GROWS}<style>body { position: relative; min-height: 200px } button + button { position: absolute; bottom: 10px; left: 0 }</style>`, `${BANNER}${BUTTONS}${cover}<script>${script}</script>`);
    try {
      const [details, left]: [string[], UnjudgedItem[]] = [[], []];
      const findings = await loopingAnimations(page, unit, details, Infinity, undefined, left);
      expect(details).toEqual([expect.stringContaining(`hover scale: "${button(2)}" not judged: ${why}`)]);
      expect(left).toEqual([{ why, element: button(2), inside: true }, { why, unknown: true }]);
      expect(findings).toEqual([hoverScale(button(1), '1.05', button(1))]);
    } finally {
      await closePage(page);
    }
  }, limit(10_000));

  it('with no time left the page is not asked for a frame, and the step says how much it judged', async () => {
    const page = await pageWith(`${GROWS}${holds(0)}`, `${BANNER}${BUTTONS}`);
    try {
      const details: string[] = [];
      expect(await loopingAnimations(page, unit, details, 0, () => 0)).toEqual([]);
      expect(details).toEqual(['hover scale: stopped at its time budget after judging 0 of 2 elements']);
    } finally {
      await closePage(page);
    }
  }, limit(10_000));

  // two frames are waited for in time, and then the time of the step is nearly over
  it('a wait too short to say anything of the frames, inside the step, is its time budget too', async () => {
    const page = await pageWith(`${GROWS}${holds(2)}`, `${BANNER}${BUTTONS}`);
    try {
      const [details, waits] = [[] as string[], [2000]];
      await loopingAnimations(page, unit, details, Infinity, () => waits.shift() ?? 100);
      expect(details).toEqual(['hover scale: stopped at its time budget after judging 0 of 2 elements']);
    } finally {
      await closePage(page);
    }
  }, limit(10_000));

  it('a wait too short to say anything of the frames is is the time budget, not the page\'s clock', async () => {
    const page = await pageWith(`${GROWS}${holds(0)}`, `${BANNER}${BUTTONS}`);
    try {
      const [details, left]: [string[], UnjudgedItem[]] = [[], []];
      expect(await loopingAnimations(page, unit, details, Infinity, () => 100, left)).toEqual([]);
      expect(details).toEqual(['hover scale: not checked: its time budget was used up']);
      expect(left).toEqual([{ why: 'the time budget of the hover step was used up', unknown: true }]);
    } finally {
      await closePage(page);
    }
  }, limit(10_000));

  it('a page that gives every frame is not told so, at the same bound', async () => {
    const page = await pageWith(`${GROWS}${holds(1000)}`, `${BANNER}${BUTTONS}`);
    try {
      const details: string[] = [];
      expect(await loopingAnimations(page, unit, details)).toHaveLength(2);
      expect(details).toEqual([]);
    } finally {
      await closePage(page);
    }
  }, limit(10_000));
});
