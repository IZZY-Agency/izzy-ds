// The reflow check (WCAG 1.4.10, issue #125) without a browser: which renderings it takes, what it decides from the two
// measurements, and the unit and findings it gives. Test inputs: the measurements and the brand names are made up.
import { describe, expect, it } from 'vitest';
import type { Config } from '../../../src/core/config.js';
import { renderedUnitId } from '../../../src/check/units.js';
import type { PageContent } from '../../../src/adapters/web/rendered/cut-content.js';
import { defaultLooks } from '../../../src/adapters/web/rendered/matrix.js';
import type { RenderUnit } from '../../../src/adapters/web/rendered/plan-file.js';
import { reflowFaults } from '../../../src/adapters/web/rendered/reflow.js';
import { impeccableUnits, unitResults } from '../../../src/adapters/web/rendered/run-rendered.js';
import type { ThemesManifest } from '../../../src/adapters/web/tokens/output.js';

const themes: ThemesManifest = {
  v: 1, prefix: 'fx', brands: ['a', 'b'], appearances: ['light', 'dark', 'high-contrast'], default: { brand: 'b', appearance: 'dark' },
  projection: { brand: 'b', appearance: 'dark' }, tailwind: {},
};
const cfg = { sourceLocale: 'en', locales: ['en', 'fr'] } as Config;
const look = { brand: 'b', appearance: 'dark', direction: 'ltr', textSize: 'default', locale: 'en' } as const;

describe('defaultLooks', () => {
  it("is the default brand's default look at pr, one per brand at nightly, none at edit", () => {
    expect(defaultLooks(themes, cfg, 'edit')).toEqual([]);
    expect(defaultLooks(themes, cfg, 'pr')).toEqual([look]);
    expect(defaultLooks(themes, cfg, 'nightly')).toEqual([{ ...look, brand: 'a' }, look]);
  });
});

const content = (c: Partial<PageContent>): PageContent => ({ scrolls: null, cut: [], whole: [], unread: 0, ...c });
const cut = (key: string, element: string, by: number, text = key) => ({ key, element, by, text });

describe('reflowFaults', () => {
  it('takes every element that makes the page scroll, or the page itself when no element shows it', () => {
    expect(reflowFaults(content({ scrolls: { by: 9, elements: [{ element: 'x', by: 9 }, { element: 'y', by: 3 }] } }), null)).toEqual([
      { element: 'x', by: 9, why: 'scrolls' }, { element: 'y', by: 3, why: 'scrolls' },
    ]);
    expect(reflowFaults(content({ scrolls: { by: 7, elements: [] } }), null)).toEqual([{ element: 'html', by: 7, why: 'scrolls' }]);
  });

  it('takes what is cut at the narrow width only where the wide one shows it whole, once per element with the largest loss', () => {
    const narrow = content({ cut: [cut('k1', 'nav', 5), cut('k2', 'nav', 20), cut('k3', 'nav', 90), cut('k4', 'aside', 40)] });
    const wide = content({ whole: ['k1', 'k2'], cut: [cut('k3', 'nav', 90)] }); // k4 isn't on the wide page at all
    expect(reflowFaults(narrow, wide)).toEqual([{ element: 'nav', by: 20, why: 'cut', text: 'k2' }]);
  });

  it('names an element once when it both makes the page scroll and is cut', () => {
    const narrow = content({ scrolls: { by: 9, elements: [{ element: 'x', by: 9 }] }, cut: [cut('k', 'x', 20)] });
    expect(reflowFaults(narrow, content({ whole: ['k'] }))).toEqual([{ element: 'x', by: 9, why: 'scrolls' }]);
  });

  it('refuses to judge a cut without the wide measurement', () => {
    expect(() => reflowFaults(content({ cut: [cut('k', 'x', 9)] }), null)).toThrow(/wide/);
  });
});

const unit: RenderUnit = {
  id: renderedUnitId('web', 'Button', 'default', look, 'reflow'), component: 'Button', state: 'default', config: { ...look }, url: 'http://127.0.0.1:1/x', checks: ['reflow'], screenshot: '',
};

describe('the reflow unit', () => {
  const results = (o: object) => unitResults(unit, { id: unit.id, ...o }, undefined, true, 'unused');

  it('passes, fails with web/reflow findings, or is an error; it has no screenshot unit', () => {
    expect(results({ reflow: [] })).toEqual([{ unit: unit.id, scope: 'web', stage: 'rendered', outcome: 'pass', findings: [] }]);
    const failed = results({ reflow: [{ element: 'nav', by: 203, why: 'scrolls' }, { element: 'p', by: 24, why: 'cut', text: 'Real text' }] });
    expect(failed).toHaveLength(1);
    expect(failed[0]).toMatchObject({ unit: unit.id, outcome: 'fail' });
    expect(failed[0]!.findings.map((f) => [f.rule, f.render?.element, f.render?.check])).toEqual([['web/reflow', 'nav', 'reflow'], ['web/reflow', 'p', 'reflow']]);
    expect(failed[0]!.findings[0]!.message).toBe(
      'at 320 CSS px wide the page scrolls sideways: this element ends 203 px past its edge (WCAG 1.4.10); let it wrap or shrink, or put content that needs two dimensions (a table, a map, code) in a region that scrolls by itself');
    expect(failed[0]!.findings[1]!.message).toBe(
      '"Real text" is whole at 1280 CSS px wide and cut off by 24 px at 320 (WCAG 1.4.10); let it wrap or shrink, or, where the page shows it another way, add a rendered exception with that reason to the spec');
    expect(results({ error: 'HTTP 500' })).toMatchObject([{ unit: unit.id, outcome: 'error', detail: 'HTTP 500' }]);
    expect(results({})).toMatchObject([{ unit: unit.id, outcome: 'error', detail: 'the reflow check recorded no result' }]);
  });

  it('says in the detail what it could not look at', () => {
    expect(results({ reflow: [], reflowNotes: ['test note'] })).toMatchObject([{ outcome: 'pass', detail: 'test note' }]);
  });

  it("never carries impeccable's findings, which belong to the unit at 1280 px", () => {
    const main: RenderUnit = { ...unit, id: renderedUnitId('web', 'Button', 'default', look), checks: ['visual', 'axe'] };
    expect(impeccableUnits([main, unit], { ...look })).toEqual([main]);
  });
});
