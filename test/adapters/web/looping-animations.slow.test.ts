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
import { loopingAnimations } from '../../../src/adapters/web/rendered/looping-animations.js';
import type { RenderUnit } from '../../../src/adapters/web/rendered/plan-file.js';

const config: RenderConfig = { brand: 'fx', appearance: 'dark', direction: 'ltr', textSize: 'default', locale: 'en' };
// test input: the unit the findings belong to (no page is visited through its URL here)
const unit: RenderUnit = {
  id: renderedUnitId('web', 'Button', 'default', config), component: 'Button', state: 'default', config,
  url: 'about:blank', checks: ['motion'], forcedColors: false, screenshot: '',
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
      expect(byRule(findings, 'web/animated-layout-property')).toEqual([layout(`${S2} > div:nth-of-type(5)`, 'width', '200ms')]);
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
      expect(findings).toHaveLength(3 + 1 + 1 + 8);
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
    const page = await pageWith('', `${BANNER}<button type="button" class="hover:scale-105">Grow</button>`, { hasTouch: true });
    try {
      expect(await page.evaluate(() => matchMedia('(hover: hover)').matches)).toBe(false);
      const findings = await loopingAnimations(page, unit, []);
      expect(byRule(findings, 'web/hover-scale')).toEqual([]);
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
        expect(details).toEqual([]);
        expect(took).toBeLessThan(1000);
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
});
