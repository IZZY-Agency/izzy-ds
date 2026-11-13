// The Playwright rendered pass (Plan 4 Task 12) on test/fixtures/web-static, whose pages are test inputs (its README
// labels each one). Needs `npm run build` first: the kit's spec resolves `izzy-ds/web/rendered` to dist through the
// package's self-reference (the fixture has no package.json). The fixture's server listens on its fixed port 4391.
import { execFileSync } from 'node:child_process';
import { existsSync, realpathSync, rmSync } from 'node:fs';
import path from 'node:path';
import { chromium } from '@playwright/test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AdapterContext } from '../../../src/core/adapter.js';
import { loadConfig } from '../../../src/core/config.js';
import { loadRegistry } from '../../../src/core/registry.js';
import type { CheckScope } from '../../../src/core/seams.js';
import type { CheckUnitResult, RenderConfig, Tier } from '../../../src/core/types.js';
import { renderedUnitId } from '../../../src/check/units.js';
import { loadSpecs } from '../../../src/spec/load.js';
import { webOptionsSchema, type WebOptions } from '../../../src/adapters/web/options.js';
import { impeccableBrowserEnv } from '../../../src/adapters/web/rendered/impeccable-browser.js';
import { runRendered, screenshotsComparable } from '../../../src/adapters/web/rendered/run-rendered.js';
import { acquirePortLock, answers, materializeKitFiles } from './helpers.js';

const root = realpathSync(path.join(import.meta.dirname, '../../fixtures/web-static'));
const PORT = 4391;
const BASE = `http://127.0.0.1:${PORT}`;
const cfg = (appearance: string, direction: 'ltr' | 'rtl', locale: string, textSize: 'default' | 'largest' = 'default'): RenderConfig =>
  ({ brand: 'fx', appearance, direction, textSize, locale });
const DARK_EN = cfg('dark', 'ltr', 'en'); // the fixture's default permutation (themes.default), ltr, the source locale
const DARK_PSEUDO_RTL = cfg('dark', 'rtl', 'en-XA');

async function ctxOf(tier: Tier, scope: CheckScope): Promise<AdapterContext<WebOptions>> {
  const config = await loadConfig(root);
  return {
    root, config, options: webOptionsSchema.parse(config.platforms.web?.options ?? {}), registry: await loadRegistry(root),
    specs: (await loadSpecs(root)).specs, tier, scope,
  };
}
const unitOf = (results: CheckUnitResult[], id: string): CheckUnitResult => {
  const u = results.find((r) => r.unit === id);
  if (u === undefined) throw new Error(`no unit ${id} among ${results.map((r) => r.unit).join('\n')}`);
  return u;
};
const show = (results: CheckUnitResult[]) => JSON.stringify(results.map((r) => [r.unit, r.outcome, r.detail]), null, 1);

const routeId = (template: string, c: RenderConfig) => `web:rendered:route:${template}@${renderedUnitId('web', 'x', 'y', c).split('@')[1]}`;

// What runs here: the processes whose command line holds `needle`, and the Chromium processes left without a parent.
const commands = (): { pid: number; ppid: number; command: string }[] =>
  execFileSync('ps', ['-axo', 'pid=,ppid=,command='], { encoding: 'utf8' }).split('\n').flatMap((line) => {
    const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    return m ? [{ pid: Number(m[1]), ppid: Number(m[2]), command: m[3]! }] : [];
  });
const running = (needle: string) => commands().filter((c) => c.command.includes(needle) && c.pid !== process.pid).map((c) => c.command);
const orphanBrowsers = () =>
  new Set(commands().filter((c) => c.ppid === 1 && /chrome-headless-shell|Chrome for Testing|chromium/i.test(c.command)).map((c) => c.pid));

// impeccable's own browser lookup finds nothing in this file's runs, as on the Playwright CI image: no
// IMPECCABLE_BROWSER, and the two variables impeccable 4.7.0 also honours name a missing file (test inputs). So its
// URL scan works only with the browser the rendered stage hands it, Playwright's own.
const LOOKUP = ['IMPECCABLE_BROWSER', 'CHROME_PATH', 'PUPPETEER_EXECUTABLE_PATH'] as const;
const savedEnv = Object.fromEntries(LOOKUP.map((k) => [k, process.env[k]]));
const MISSING_BROWSER = '/nonexistent/izzy-ds-test-input/chrome';

let release: (() => void) | undefined;
let pr: CheckUnitResult[]; // pr tier, scope.all: Button's states and both routes

beforeAll(async () => {
  delete process.env.IMPECCABLE_BROWSER;
  process.env.CHROME_PATH = MISSING_BROWSER;
  process.env.PUPPETEER_EXECUTABLE_PATH = MISSING_BROWSER;
  release = await acquirePortLock(PORT);
  if (await answers(BASE)) throw new Error(`${BASE} already answers: another process holds the fixture's port ${PORT}`);
  materializeKitFiles(root);
  pr = await runRendered(await ctxOf('pr', { all: true }));
}, 900_000);
afterAll(() => {
  release?.();
  for (const k of LOOKUP) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});

describe('runRendered on web-static (pr, scope.all)', () => {
  it('runs without a setup error', () => {
    expect(pr.filter((r) => r.outcome === 'error'), show(pr)).toEqual([]);
  });

  it("impeccable ran with Playwright's browser: its findings sit on the projection units", () => {
    expect(pr.some((r) => r.unit === 'web:rendered:impeccable'), show(pr)).toBe(false);
    const u = unitOf(pr, renderedUnitId('web', 'Button', 'disabled', cfg('light', 'ltr', 'en'))); // the projection, fx/light
    expect(u.findings.filter((f) => f.rule === 'web/impeccable/low-contrast').map((f) => f.render!.element), show([u])).toEqual(['p']);
  });

  it('impeccableBrowserEnv names the executable Playwright itself launches for headless chromium', async () => {
    const server = await chromium.launchServer();
    let launched: string;
    try {
      launched = server.process().spawnfile;
    } finally {
      await server.close();
    }
    expect(await impeccableBrowserEnv(root, process.env)).toEqual({ env: { IMPECCABLE_BROWSER: launched } });
    expect(existsSync(launched)).toBe(true);
  }, 120_000);

  it('axe fails Button/disabled', () => {
    const u = unitOf(pr, renderedUnitId('web', 'Button', 'disabled', DARK_EN));
    expect(u.outcome, show([u])).toBe('fail');
    const contrast = u.findings.filter((f) => f.rule === 'web/axe/color-contrast');
    expect(contrast.length).toBeGreaterThan(0);
    for (const f of contrast) {
      expect(f).toMatchObject({ scope: 'web', stage: 'rendered', render: { component: 'Button', state: 'disabled', config: DARK_EN } });
      expect(typeof f.render!.element).toBe('string');
      expect(f.render!.element).not.toBe('');
      expect(f.render!.check).toBeUndefined();
    }
  });

  it('pseudo flags the hard-coded test string on Button/default at (rtl, en-XA)', () => {
    const u = unitOf(pr, renderedUnitId('web', 'Button', 'default', DARK_PSEUDO_RTL));
    expect(u.outcome, show([u])).toBe('fail');
    const hard = u.findings.filter((f) => f.rule === 'web/hard-coded-string');
    expect(hard).toContainEqual(expect.objectContaining({
      snippet: 'Hard-coded test input',
      render: { component: 'Button', state: 'default', config: DARK_PSEUDO_RTL, element: 'body > main:nth-of-type(1) > p:nth-of-type(1)' },
    }));
    // the page's <title> is plain English at en-XA too, so it is flagged as well (a real hard-coded string)
    expect(hard.map((f) => [f.snippet, f.render!.element]).sort()).toEqual([
      ['Button default', 'title'],
      ['Hard-coded test input', 'body > main:nth-of-type(1) > p:nth-of-type(1)'],
    ]);
  });

  it('translate="no" and digits are exempt', () => {
    const u = unitOf(pr, renderedUnitId('web', 'Button', 'default', DARK_PSEUDO_RTL));
    const snippets = u.findings.map((f) => f.snippet ?? '');
    expect(snippets).not.toContain('EN');
    expect(snippets).not.toContain('2026');
    expect(snippets.some((s) => s.includes('FAKE DATA'))).toBe(false); // the banner is translate="no"
  });

  it('markup splitting a pseudo string is not flagged', () => {
    const u = unitOf(pr, renderedUnitId('web', 'Button', 'default', DARK_PSEUDO_RTL));
    const snippets = u.findings.map((f) => f.snippet ?? '');
    expect(snippets.filter((s) => /[ŵĤ⟦⟧]/.test(s))).toEqual([]);
  });

  it('an unwired route is not-run, once per page', () => {
    for (const c of [DARK_PSEUDO_RTL, cfg('dark', 'rtl', 'en-XA', 'largest'), cfg('dark', 'ltr', 'en-XA'), cfg('light', 'rtl', 'en-XA')]) {
      const u = unitOf(pr, `web:rendered:route:/{locale}/unwired/@${renderedUnitId('web', 'x', 'y', c).split('@')[1]}`);
      expect(u.outcome, show([u])).toBe('not-run');
      expect(u.findings).toEqual([]);
      expect(u.detail).toContain('pseudo-locale not loaded on this page');
      expect(u.requires).toBeUndefined();
    }
  });

  it('scope.all adds the route units; every route finding names its template and the state "route"', () => {
    const list = pr.filter((r) => r.unit.startsWith('web:rendered:route:/{locale}/list/@'));
    expect(list.length).toBeGreaterThan(0);
    const routeFindings = pr.filter((r) => r.unit.startsWith('web:rendered:route:')).flatMap((r) => r.findings);
    expect(routeFindings.length).toBeGreaterThan(0); // the list page's <title> is plain English at en-XA
    for (const f of routeFindings) {
      expect(['/{locale}/list/', '/{locale}/unwired/']).toContain(f.render!.component);
      expect(f.render!.state).toBe('route');
    }
    // a route's screenshot is its own unit, the same id + '#screenshot'
    expect(pr.some((r) => r.unit === `${list[0]!.unit.split('#')[0]}#screenshot`)).toBe(true);
  });

  it('looping animations: the badge fails; the spinner in role="status" and the three-iteration entrance pass', () => {
    const u = unitOf(pr, renderedUnitId('web', 'Button', 'default', DARK_EN));
    const loops = u.findings.filter((f) => f.rule === 'web/looping-animation');
    expect(loops, show([u])).toEqual([expect.objectContaining({
      render: { component: 'Button', state: 'default', config: DARK_EN, element: 'body > main:nth-of-type(1) > span:nth-of-type(1)' },
    })]);
    expect(loops[0]!.message).toContain('loops "pulse" forever');
    // the check runs at that one configuration only
    const elsewhere = pr.filter((r) => r.unit !== u.unit).flatMap((r) => r.findings).filter((f) => f.rule === 'web/looping-animation');
    expect(elsewhere).toEqual([]);
  });

  it('there is no forced-colours unit at pr', () => {
    expect(pr.filter((r) => r.unit.endsWith('#forced-colors'))).toEqual([]);
  });

  it.skipIf(process.platform === 'linux')('off linux, the screenshot units are not-run, for CI only', () => {
    expect(screenshotsComparable(process.platform)).toBe(false);
    const shots = pr.filter((r) => r.unit.endsWith('#screenshot'));
    expect(shots.length).toBe(2 * 9 + 2 * 9); // two states and two routes, nine pr configurations each
    for (const u of shots) {
      expect(u).toMatchObject({ outcome: 'not-run', requires: 'ci-environment', detail: 'screenshots compare only on linux (the pinned CI image)', findings: [] });
    }
    // axe and the pseudo-locale checks still ran locally, on the component units
    expect(unitOf(pr, renderedUnitId('web', 'Button', 'disabled', DARK_EN)).outcome).toBe('fail');
  });

  it('the server is stopped: nothing listens on the fixture port afterwards', async () => {
    expect(await answers(BASE)).toBe(false);
  });
});

describe('runRendered, other scopes and tiers', () => {
  it('scope.components [] with scope.files [] gives no units', async () => {
    expect(await runRendered(await ctxOf('pr', { all: false, files: [], components: [] }))).toEqual([]);
  });

  it('forced colours run nightly only: one axe unit per state, at the default look', async () => {
    const nightly = await runRendered(await ctxOf('nightly', { all: false, files: [], components: ['Button'] }));
    expect(nightly.filter((r) => r.outcome === 'error'), show(nightly)).toEqual([]);
    const forced = nightly.filter((r) => r.unit.endsWith('#forced-colors'));
    expect(forced.map((r) => r.unit).sort()).toEqual([
      renderedUnitId('web', 'Button', 'default', DARK_EN, 'forced-colors'),
      renderedUnitId('web', 'Button', 'disabled', DARK_EN, 'forced-colors'),
    ]);
    for (const u of forced) {
      expect(['pass', 'fail']).toContain(u.outcome); // forced colours replace the page's colours: no prediction
      for (const f of u.findings) {
        expect(f.rule.startsWith('web/axe/')).toBe(true);
        expect(f.render!.check).toBe('forced-colors');
      }
    }
    // no route units without scope.files
    expect(nightly.some((r) => r.unit.startsWith('web:rendered:route:'))).toBe(false);
    expect(await answers(BASE)).toBe(false);
  }, 900_000);

  it("a page that never finishes loading is an error unit with Playwright's message; the run finishes, nothing is left", async () => {
    const before = orphanBrowsers();
    const ctx = await ctxOf('pr', { all: false, files: ['site/en/slow/index.html'], components: [] });
    // test input: the fixture's slow route (README), which no config route lists
    const results = await runRendered({ ...ctx, options: { ...ctx.options, rendered: { ...ctx.options.rendered!, routes: ['/{locale}/slow/'] } } });
    for (const c of [DARK_PSEUDO_RTL, cfg('light', 'rtl', 'en-XA', 'largest'), cfg('dark', 'ltr', 'en-XA')]) {
      const u = unitOf(results, routeId('/{locale}/slow/', c));
      expect(u.outcome, show([u])).toBe('error');
      expect(u.detail).toContain('Test timeout of 30000ms exceeded');
      expect(u.findings).toEqual([]);
    }
    // the en page loads: its unit at the motion configuration passed
    expect(unitOf(results, routeId('/{locale}/slow/', DARK_EN)).outcome, show(results)).toBe('pass');
    expect(results.some((r) => r.unit === 'web:rendered:setup')).toBe(false);
    // nothing listens on the port, no server or runner runs, and no browser was left without its parent
    expect(await answers(BASE)).toBe(false);
    expect(running(`serve.mjs ${PORT}`)).toEqual([]);
    expect(running(path.join(root, '.izzy-ds/web/playwright.config.mjs'))).toEqual([]);
    let left: number[] = [];
    for (let i = 0; i < 20; i++) {
      left = [...orphanBrowsers()].filter((pid) => !before.has(pid));
      if (left.length === 0) break;
      await new Promise((r) => setTimeout(r, 500));
    }
    expect(left).toEqual([]);
  }, 600_000);

  it.runIf(process.platform === 'linux')('screenshots: missing first, written by an update run, then they match', async () => {
    const shots = path.join(root, '.izzy-ds/web/screenshots');
    rmSync(shots, { recursive: true, force: true });
    try {
      const scope: CheckScope = { all: false, files: [], components: ['Button'] };
      const first = await runRendered(await ctxOf('pr', scope));
      const firstShots = first.filter((r) => r.unit.endsWith('#screenshot'));
      expect(firstShots.length).toBe(2 * 9);
      for (const u of firstShots) {
        expect(u.outcome, show([u])).toBe('fail');
        expect(u.findings.map((f) => [f.rule, f.render!.check])).toEqual([['web/screenshot-missing', 'screenshot']]);
        expect(typeof u.findings[0]!.snippet).toBe('string');
      }
      await runRendered(await ctxOf('pr', scope), { update: true });
      expect(existsSync(shots)).toBe(true);
      const next = await runRendered(await ctxOf('pr', scope));
      for (const u of next.filter((r) => r.unit.endsWith('#screenshot'))) expect(u.outcome, show([u])).toBe('pass');
    } finally {
      rmSync(shots, { recursive: true, force: true });
    }
  }, 1_800_000);
});
