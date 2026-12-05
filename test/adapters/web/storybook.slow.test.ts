// The Storybook rendered pass (Plan 4 Task 13) on test/fixtures/web-react, whose stories are test inputs (its README
// labels each one). Needs `npm run build` first and `npm ci --prefix test/fixtures/web-react`: the fixture's preview
// imports `izzy-ds/web/storybook` from dist through its `file:` dependency. runRendered builds the gallery itself
// (`storybook build --test`, the fixture's `rendered.build`), serves storybook-static on a free port and runs
// Storybook's Vitest plugin once per render config.
import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import type { AdapterContext } from '../../../src/core/adapter.js';
import { loadConfig } from '../../../src/core/config.js';
import { loadRegistry } from '../../../src/core/registry.js';
import type { CheckScope } from '../../../src/core/seams.js';
import type { CheckUnitResult, RenderConfig, Tier } from '../../../src/core/types.js';
import { renderedUnitId } from '../../../src/check/units.js';
import { loadSpecs } from '../../../src/spec/load.js';
import { webOptionsSchema, type WebOptions } from '../../../src/adapters/web/options.js';
import { FORCED_COLORS_NOTE } from '../../../src/adapters/web/rendered/plan-file.js';
import { runRendered, storybookA11yAt } from '../../../src/adapters/web/rendered/run-rendered.js';
import { materializeKitFiles } from './helpers.js';

const SLOW = process.env.IZZY_DS_SLOW_TESTS === '1';
const RUN_MS = 1_800_000; // a Storybook build and one Vitest run per pr-tier config

const root = realpathSync(path.join(import.meta.dirname, '../../fixtures/web-react'));
const cfg = (appearance: string, direction: 'ltr' | 'rtl', locale: string): RenderConfig =>
  ({ brand: 'fx', appearance, direction, textSize: 'default', locale });
const DARK_EN = cfg('dark', 'ltr', 'en'); // the fixture's default permutation (themes.default), ltr, the source locale
const DARK_PSEUDO_RTL = cfg('dark', 'rtl', 'en-XA');
const STORIES = 'src/components/Button.stories.tsx'; // repo-relative: the fixture is the repo root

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
const show = (results: CheckUnitResult[]) => JSON.stringify(results.map((r) => [r.unit, r.outcome, r.detail, r.findings.map((f) => f.rule)]), null, 1);
const component = (results: CheckUnitResult[], state: string) =>
  results.filter((r) => r.unit.startsWith(`web:rendered:Button/${state}@`) && !r.unit.includes('#'));

// the processes still running whose command line holds `needle` (zombies left out: they run nothing)
const running = (needle: string): string[] =>
  execFileSync('ps', ['-axo', 'pid=,stat=,command='], { encoding: 'utf8' }).split('\n').flatMap((line) => {
    const m = /^\s*(\d+)\s+(\S+)\s+(.*)$/.exec(line);
    return m && !m[2]!.startsWith('Z') && Number(m[1]) !== process.pid && m[3]!.includes(needle) ? [m[3]!] : [];
  });

let pr: CheckUnitResult[]; // pr tier, scope.all: Button's three stories

beforeAll(async () => {
  if (!SLOW) return;
  materializeKitFiles(root);
  pr = await runRendered(await ctxOf('pr', { all: true }));
}, RUN_MS);

describe.skipIf(!SLOW)('runRendered on web-react, a Storybook gallery (pr, scope.all)', () => {
  it('runs without an error unit', () => {
    expect(pr.filter((r) => r.outcome === 'error'), show(pr)).toEqual([]);
    expect(pr.some((r) => r.unit === 'web:rendered:storybook-a11y'), show(pr)).toBe(false); // the preview enforces a11y
  });

  it("leaves none of its runners running: Storybook's Vitest runs, Playwright", () => {
    expect(running(path.join(root, '.izzy-ds/cache/web/vitest.'))).toEqual([]);
    expect(running(path.join(root, '.izzy-ds/web/playwright.config.mjs'))).toEqual([]);
    // the build runs as `node node_modules/storybook/…` with no path of this fixture in it; runBuild awaits its exit
  });

  it('every story has its component units', () => {
    for (const state of ['default', 'muted', 'disabled']) expect(component(pr, state).length, show(pr)).toBeGreaterThan(0);
  });

  it('Button/default has no web/storybook-a11y finding', () => {
    for (const u of component(pr, 'default')) expect(u.findings.filter((f) => f.rule.startsWith('web/storybook-a11y')), show([u])).toEqual([]);
  });

  it('Button/muted has web/storybook-a11y on every component unit, its snippet a violation line', () => {
    const units = component(pr, 'muted');
    for (const u of units) {
      expect(u.outcome, show([u])).toBe('fail');
      const found = u.findings.filter((f) => f.rule === 'web/storybook-a11y');
      expect(found.length, show([u])).toBeGreaterThan(0);
      for (const f of found) {
        expect(f).toMatchObject({ scope: 'web', stage: 'rendered', file: STORIES, render: { component: 'Button', state: 'muted' } });
        expect(f.render!.check).toBeUndefined();
      }
      expect(found.map((f) => f.snippet)).toContainEqual(expect.stringContaining('color-contrast'));
    }
  });

  it('Button/disabled carries the reasoned override, not the hidden violation', () => {
    const units = component(pr, 'disabled');
    for (const u of units) {
      expect(u.findings.filter((f) => f.rule === 'web/storybook-a11y'), show([u])).toEqual([]);
      const over = u.findings.filter((f) => f.rule === 'web/storybook-a11y-override');
      expect(over, show([u])).toHaveLength(1);
      expect(over[0]).toMatchObject({
        file: STORIES, line: 16, suppression: { marker: 'storybook a11y.test todo', reason: 'contrast fix pending, test input' },
      });
    }
  });

  it("the motion pass judges the story, not Storybook's own loader and panels (.sb-wrapper)", () => {
    // Button has no transition and no animation; Storybook's iframe.html has both, on its hidden chrome
    const motion = pr.flatMap((r) => r.findings).filter((f) => ['web/looping-animation', 'web/transition-all', 'web/animated-layout-property'].includes(f.rule));
    expect(motion.map((f) => [f.rule, f.render?.element])).toEqual([]);
  });

  it('no unit has a web/axe/* finding: Playwright axe never runs on stories', () => {
    expect(pr.flatMap((r) => r.findings).filter((f) => f.rule.startsWith('web/axe/'))).toEqual([]);
  });

  it('the pseudo pass at (rtl, en-XA) finds no hard-coded string in Default; the FAKE DATA banner is translate="no"', () => {
    const u = unitOf(pr, renderedUnitId('web', 'Button', 'default', DARK_PSEUDO_RTL));
    const hard = u.findings.filter((f) => f.rule === 'web/hard-coded-string');
    expect(hard, show([u])).toEqual([]);
    // and the story did render in the pseudo-locale: an empty or unrendered page would show nothing hard-coded either
    expect(u.detail ?? '', show([u])).not.toContain('pseudo-locale not loaded on this page');
    expect(u.findings.some((f) => (f.snippet ?? '').includes('FAKE DATA'))).toBe(false);
    expect(unitOf(pr, renderedUnitId('web', 'Button', 'default', DARK_EN)).outcome).not.toBe('error');
  });
});

// Round 2 (finding 6): at nightly, addon-a11y runs once more with Playwright's forced-colours emulation, and at AA the
// fixture's preview (axe's default rules) leaves no WCAG tag of the plan out.
describe.skipIf(!SLOW)('the Storybook pass under forced colours, and the WCAG level (round 2)', () => {
  it('makes a forced-colours unit per story from a real Vitest run, and no level note at AA', async () => {
    const ctx = await ctxOf('nightly', { all: true });
    const entries = ['default', 'muted', 'disabled'].map((state) => ({ component: 'Button', state, storyId: `components-button--${state}` }));
    const { byUnit, units } = await storybookA11yAt(ctx, { dir: root } as never, [], entries, { forcedColors: DARK_EN });
    expect(units, JSON.stringify(units)).toEqual([]);
    const ids = entries.map((e) => renderedUnitId('web', 'Button', e.state, DARK_EN, 'forced-colors'));
    expect([...byUnit.keys()].sort()).toEqual([...ids].sort());
    for (const id of ids) expect(byUnit.get(id), JSON.stringify(byUnit.get(id))).not.toHaveProperty('error');
    // Button/muted fails color-contrast in the plain run (above); under forced colours that rule judges nothing, and the
    // unit says so
    for (const id of ids) {
      const r = byUnit.get(id) as { findings: { snippet?: string }[]; notes?: string[] };
      expect(r.findings.filter((f) => /\((color-contrast|color-contrast-enhanced|link-in-text-block)\)$/.test(f.snippet ?? '')), JSON.stringify(r)).toEqual([]);
      expect(r.notes).toEqual([FORCED_COLORS_NOTE]);
    }
    const disabled = byUnit.get(ids[2]!) as { findings: { rule: string; render?: { check?: string } }[] };
    expect(disabled.findings.map((f) => [f.rule, f.render?.check])).toEqual([['web/storybook-a11y-override', 'forced-colors']]);
    console.log('forced-colours outcome per story:', JSON.stringify([...byUnit].map(([id, r]) => [id.split('@')[0], 'findings' in r ? r.findings.map((f) => f.rule) : r])));
    expect(running(path.join(root, '.izzy-ds/cache/web/vitest.'))).toEqual([]);
  }, 300_000);

  it('reports no wcag-level note in the pr run', () => {
    expect(pr.some((r) => r.unit === 'web:rendered:storybook-a11y:wcag-level'), show(pr)).toBe(false);
  });
});
