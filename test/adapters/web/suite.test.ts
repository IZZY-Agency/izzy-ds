// The hover step's deadline in the suite's per-unit render (Plan 4 Task 12, round 3, finding 4): half of the test's
// timeout from the test's start, and none when Playwright runs with no timeout (0: `--timeout 0`, `--debug`/PWDEBUG,
// `test.setTimeout(0)`).
import { describe, expect, it } from 'vitest';
import type { Browser } from '@playwright/test';
import type { RenderConfig } from '../../../src/core/types.js';
import type { RenderUnit } from '../../../src/adapters/web/rendered/plan-file.js';
import { AXE_RULE_IDS } from '../../../src/adapters/web/rendered/axe-rules.js';
import { answered, entrancesWait, frameWait, hoverDeadline, LATE, timerWait } from '../../../src/adapters/web/rendered/page-clock.js';
import { axeUnjudged, renderUnit } from '../../../src/adapters/web/rendered/suite.js';

// review 1 of #355: how long a page's own clock is waited for comes from what the visit's limit leaves, not from a fixed time
describe('the waits for the page\'s clock', () => {
  const start = 1_000_000;
  const at = (s: number) => start + s * 1000;
  const [ALONE, SHOT, MOTION] = [{ motion: false, visual: false }, { motion: false, visual: true }, { motion: true, visual: true }];
  it('a timer: two thirds of the way to the next limit, the end of the visit or of the hover step', () => {
    expect([timerWait(start, 30_000, ALONE, at(1)), timerWait(start, 30_000, SHOT, at(1)), timerWait(start, 90_000, MOTION, at(1))]).toEqual([19_000, 19_000, 29_000]);
  });
  it('a timer asked late: a sixth of the limit, but never into what the visit still needs (review 2 of #355)', () => {
    expect([timerWait(start, 90_000, MOTION, at(40)), timerWait(start, 90_000, MOTION, at(78)), timerWait(start, 30_000, SHOT, at(19)), timerWait(start, 30_000, ALONE, at(26))]).toEqual([15_000, 2_000, 3_000, 1_000]);
    // a page that works answers in a few ms, so it is asked even then
    expect([timerWait(start, 30_000, ALONE, at(28)), timerWait(start, 30_000, SHOT, at(27))]).toEqual([250, 250]);
  });
  it('the timers of its frames: axe itself still comes after them (issue #354)', () => {
    const [frames, wide] = [{ ...ALONE, axe: true }, { ...MOTION, axe: true }];
    expect([timerWait(start, 30_000, frames, at(1)), timerWait(start, 30_000, frames, at(19)), timerWait(start, 30_000, frames, at(26)), timerWait(start, 90_000, wide, at(1))]).toEqual([19_000, 3_000, 250, 29_000]);
  });
  it('the entrances before it: their own 3 s, or half of what is left', () => {
    expect([entrancesWait(start, 30_000, ALONE, at(1)), entrancesWait(start, 30_000, ALONE, at(25)), entrancesWait(start, 30_000, ALONE, at(29)), entrancesWait(start, 0, ALONE, at(500))]).toEqual([3_000, 1_000, 250, 3_000]);
  });
  it('a frame: until the hover step closes, and not a moment longer', () => {
    expect([frameWait(start, 90_000, at(20)), frameWait(start, 90_000, at(44)), frameWait(start, 90_000, at(50))]).toEqual([25_000, 1_000, 0]);
  });
  // the first request can be the one that is answered late, and the second the one that is lost
  it('either of the two requests counts, and neither past the end', async () => {
    const asked = (...after: (number | null)[]) => () => new Promise<number>((done) => {
      const ms = after.shift();
      if (typeof ms === 'number') setTimeout(() => done(ms), ms);
    });
    expect(await Promise.all([answered(asked(1500, null), 2000), answered(asked(null, 1), 2000), answered(asked(null, null), 20)])).toEqual([1500, 1, LATE]);
  });
  it('the end stays where it was when the runner itself was held up', async () => {
    const [from, stall] = [Date.now(), Date.now() + 1900];
    const asked = answered(() => new Promise(() => undefined), 2000);
    while (Date.now() < stall); // test input: a runner with something else to do
    expect(await asked).toBe(LATE);
    expect(Date.now() - from).toBeLessThan(2700); // 2.9 s with a second half counted from then
  });
  it('30 s where the test has no timeout (0)', () => {
    expect([timerWait(start, 0, MOTION, at(500)), frameWait(start, 0, at(500))]).toEqual([30_000, 30_000]);
  });
});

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
  // issue #354: nobody knows what axe would have called anything in a frame it was kept out of
  it('says of every rule that ran that there is more, where a frame was left out', () => {
    const frame = 'axe was kept out of a frame in which no timer calls back';
    expect(axeUnjudged([{ id: 'color-contrast', nodes: [{ target: ['p'] }] }], 'web/axe-320/', ['frame-title', 'color-contrast'])).toEqual([
      { rule: 'web/axe-320/color-contrast', why, elements: ['p'] }, { rule: 'web/axe-320/color-contrast', why: frame, elements: [], more: true },
      { rule: 'web/axe-320/frame-title', why: frame, elements: [], more: true },
    ]);
  });
  it('leaves room for every rule of axe', () => {
    const all = axeUnjudged([], 'web/axe-320/', [...AXE_RULE_IDS]);
    expect(all.map((l) => l.rule)).toEqual([...AXE_RULE_IDS].map((r) => `web/axe-320/${r}`));
    expect(all.every((l) => l.more)).toBe(true);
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
