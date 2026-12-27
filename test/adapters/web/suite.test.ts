// The hover step's deadline in the suite's per-unit render (Plan 4 Task 12, round 3, finding 4): half of the test's
// timeout from the test's start, and none when Playwright runs with no timeout (0: `--timeout 0`, `--debug`/PWDEBUG,
// `test.setTimeout(0)`).
import { describe, expect, it } from 'vitest';
import type { Browser } from '@playwright/test';
import type { RenderConfig } from '../../../src/core/types.js';
import type { RenderUnit } from '../../../src/adapters/web/rendered/plan-file.js';
import { axeUnjudged, hoverDeadline, renderUnit } from '../../../src/adapters/web/rendered/suite.js';

describe('hoverDeadline', () => {
  it("is half of the test's timeout from the test's start", () => {
    expect(hoverDeadline(1_000_000, 30_000)).toBe(1_015_000);
  });

  it('is no deadline at all when the test has no timeout (0)', () => {
    expect(hoverDeadline(1_000_000, 0)).toBe(Infinity);
  });
});

// issue #324. Test input: the shape of axe's `incomplete`, which also holds a rule that threw
describe('axeUnjudged', () => {
  const why = "axe can't tell whether it passes, and asks for a person's review";
  it("names the elements by rule, as a finding's target is written, and says when a rule didn't look at all it should", () => {
    expect(axeUnjudged([
      { id: 'color-contrast', nodes: [{ target: ['p'] }, { target: ['iframe', ['x-a', 'b']] }] },
      { id: 'image-alt', error: { message: 'test input' }, nodes: [{ target: ['img'] }] }, { id: 'label', nodes: [] },
    ], 'web/axe/')).toEqual([
      { rule: 'web/axe/color-contrast', why, elements: ['p', 'iframe >>> x-a >> b'] },
      { rule: 'web/axe/image-alt', why, elements: ['img'], more: true }, { rule: 'web/axe/label', why, elements: [], more: true },
    ]);
  });
});

// PR #60 review 2, F6: inside a Playwright test, browser.newContext() takes every `use` option it doesn't set itself
// (playwright/lib/index.js, runBeforeCreateBrowserContext), so a project's `use.forcedColors: 'active'` would reach the
// kit's context. The browser here is a test input that records the options and refuses the context.
describe('renderUnit context', () => {
  it('opens its context with forced colours off, whatever the project uses', async () => {
    const seen: Record<string, unknown>[] = [];
    const browser = { newContext: async (o: Record<string, unknown>) => { seen.push(o); throw new Error('test input: no context'); } } as unknown as Browser;
    const config: RenderConfig = { brand: 'izzy', appearance: 'light', direction: 'ltr', textSize: 'default', locale: 'en' };
    const unit: RenderUnit = { id: 'web:rendered:Button/default@izzy,light,ltr,default,en', component: 'Button', state: 'default', config, url: 'about:blank', checks: ['axe'], screenshot: '' };
    const outcome = await renderUnit(browser, unit, { v: 1, root: '/x', results: 'r', a11yTags: [], units: [unit] }, { timeout: 0, snapshotPath: () => '' } as never, false, Date.now());
    expect(outcome.error).toBe('test input: no context');
    expect(seen).toEqual([expect.objectContaining({ forcedColors: 'none' })]);
  });
});
