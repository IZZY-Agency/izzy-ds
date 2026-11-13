// The Playwright rendered pass (Plan 4 Task 12) on test/fixtures/web-static, whose pages are test inputs (its README
// labels each one). Needs `npm run build` first: the kit's spec resolves `izzy-ds/web/rendered` to dist through the
// package's self-reference (the fixture has no package.json). The fixture's server listens on its fixed port 4391.
import { existsSync, realpathSync, rmSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AdapterContext } from '../../../src/core/adapter.js';
import { loadConfig } from '../../../src/core/config.js';
import { loadRegistry } from '../../../src/core/registry.js';
import type { CheckScope } from '../../../src/core/seams.js';
import type { CheckUnitResult, RenderConfig, Tier } from '../../../src/core/types.js';
import { renderedUnitId } from '../../../src/check/units.js';
import { loadSpecs } from '../../../src/spec/load.js';
import { webOptionsSchema, type WebOptions } from '../../../src/adapters/web/options.js';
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

let release: (() => void) | undefined;
let pr: CheckUnitResult[]; // pr tier, scope.all: Button's states and both routes

beforeAll(async () => {
  release = await acquirePortLock(PORT);
  if (await answers(BASE)) throw new Error(`${BASE} already answers: another process holds the fixture's port ${PORT}`);
  materializeKitFiles(root);
  pr = await runRendered(await ctxOf('pr', { all: true }));
}, 900_000);
afterAll(() => {
  release?.();
});

describe('runRendered on web-static (pr, scope.all)', () => {
  it('runs without a setup error', () => {
    expect(pr.filter((r) => r.outcome === 'error'), show(pr)).toEqual([]);
  });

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
