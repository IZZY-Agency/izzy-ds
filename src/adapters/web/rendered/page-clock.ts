// How long the rendered pass waits for a page's own clock, its timers and its animation frames: every number of it is here.
// A page can hold its clock back for good (a story with a fake clock, issue #318), and one that is only busy answers late.
// Nothing tells the two apart but time, so a wait takes all the time the visit can spare, not a fixed few seconds (review 1
// of #355: at 3 s, a page whose first callback came after 3.5 s lost its axe result and its hover findings).
//
// A visit has Playwright's limit for its test: 30 s, and 90 s with the motion pass, whose hover step closes at half of it. Of a
// visit that waits in vain, by its start:
//
//                              the timer is given up   frames are given up   left for the rest
//   30 s, without motion       at 20 s                 -                     10 s
//   90 s, with motion          at 30 s                 at 45 s               45 s: the element in hand, the visit's end
//
// The timer's end leaves the hover step 15 s of its time. A page that is ready late is asked for a sixth of the limit all the
// same (5 s and 15 s), or one that is merely slow would be given up at once. But no wait takes what the visit still needs
// after it (`needed`), or the wait itself would end the visit in an error and lose what was found (review 2 of #355).
import type { Page } from '@playwright/test';

/**
 * When the hover step stops: half of the test's timeout after the test's start, `started` (`Date.now()`). A timeout of 0
 * is Playwright's "no timeout" (`--timeout 0`, `--debug`/PWDEBUG, `test.setTimeout(0)`), so the step then has no deadline.
 */
export function hoverDeadline(started: number, timeout: number): number {
  return timeout > 0 ? started + timeout / 2 : Infinity;
}

/**
 * How long `endEntrances` waits for the page's animation frames, all its rounds together. Measured with 9 pages at a time: 42 ms
 * at most for one round, 341 ms for ten. So a page that is only slow has almost nine times that, and one that holds its
 * frames back (a story with a fake clock) costs the visit a tenth of Playwright's default test timeout.
 */
export const ENTRANCES_MS = 3000;

const NO_LIMIT_MS = 30_000; // one wait, where the test has no timeout to take it from

/** What of the unit's other checks comes after axe in its visit. */
export interface After { motion: boolean; visual: boolean; axe?: boolean } // `axe`: the wait is for the page's frames, and axe itself comes after it (silent-frames.ts)
const END_MS = 3_000; // the browser's start, which Playwright counts and `started` doesn't, the context's end and the written result
const SCREENSHOT_MS = 5_000; // Playwright's own limit on toHaveScreenshot
const MOTION_MS = 2_000; // the motion pass without its hover step: reading loops and transitions
const AXE_MS = 5_000; // axe on the page, 0.2 to 1.5 s in the pages of issue #354
const needed = (after: After): number => END_MS + (after.axe ? AXE_MS : 0) + (after.visual ? SCREENSHOT_MS : 0) + (after.motion ? MOTION_MS : 0);
// what a page is asked for when nothing is left: one that works answers in a few ms (4.2 at most over 60 visits) and is judged
const LEAST_MS = 250;

/** How long the page is asked for a timer before axe: to two thirds of the time to the visit's next limit, the end of its hover step or its own. */
export function timerWait(started: number, timeout: number, after: After, now = Date.now()): number {
  if (timeout <= 0) return NO_LIMIT_MS;
  const planned = Math.max(started + ((after.motion ? timeout / 2 : timeout) * 2) / 3, now + timeout / 6);
  return Math.max(Math.min(planned, started + timeout - needed(after)) - now, LEAST_MS);
}

/** How long the entrances may take before that (`endEntrances`): its own bound, or half of what is left for both. */
export function entrancesWait(started: number, timeout: number, after: After, now = Date.now()): number {
  if (timeout <= 0) return ENTRANCES_MS;
  return Math.max(Math.min(ENTRANCES_MS, (started + timeout - needed(after) - now) / 2), LEAST_MS);
}

/** How long the motion pass waits for two animation frames: until its hover step closes; 0 once it has. */
export function frameWait(started: number, timeout: number, now = Date.now()): number {
  return timeout > 0 ? Math.max(hoverDeadline(started, timeout) - now, 0) : NO_LIMIT_MS;
}

/** A wait for frames shorter than this says nothing of the page's clock when none came (two take 42 ms on a busy machine): the hover step's time was up. */
export const TELLING_MS = 1_000;

export const LATE = Symbol('late');

/** What `answer` gives, or LATE when it has not within `bound`; the answer, or its failure, is then nobody's. */
async function inTime<T>(answer: Promise<T>, bound: number): Promise<T | typeof LATE> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<typeof LATE>((resolve) => { timer = setTimeout(() => resolve(LATE), bound); });
  try {
    return await Promise.race([answer, late]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * What the page answers to `ask`, or LATE when it has not within `bound`. It is asked a second time half way, as a request made
 * while a fake clock was in place is lost for good; the first answer of the two counts. The time is the runner's: the page's
 * own timers may be what is held back.
 */
export async function answered<T>(ask: () => Promise<T>, bound: number): Promise<T | typeof LATE> {
  const end = Date.now() + bound; // the second wait ends there too, however late the first one was noticed to be over
  const first = ask();
  const early = await inTime(first, bound / 2);
  return early !== LATE ? early : inTime(Promise.race([first, ask()]), Math.max(end - Date.now(), 0));
}

/**
 * Whether a timer of 0 ms comes back in the page within `bound`. axe waits for one after each of its rules, so on a page that
 * holds its timers back it never answers (issue #318). Asked before axe, not by a limit on axe's own run: a page that is only
 * slow keeps its result.
 */
export async function timersRun(page: Page, bound: number): Promise<boolean> {
  return (await answered(() => page.evaluate(() => new Promise<void>((done) => { setTimeout(done, 0); })), bound)) !== LATE;
}

const rounded = (ms: number): number => (ms < 10_000 ? Math.round(ms / 100) / 10 : Math.round(ms / 1000));
/** `within 8 s`, or `within 1.5 to 8 s` where the waits differed. */
export const within = (...waits: number[]): string => `within ${[...new Set([Math.min(...waits), Math.max(...waits)].map(rounded))].join(' to ')} s`;
/** What was measured when nothing came within `waits` ms: which of the two it was isn't known. */
export const notWithin = (...waits: number[]): string => `${within(...waits)} (a fake clock holds them back, or the page was busy that long)`;
