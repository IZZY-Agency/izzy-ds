// How long the rendered pass waits for a page's own clock, its timers and its animation frames: every number of it is here.
// A page can hold its clock back for good (a story with a fake clock, issue #318), and one that is only busy answers late.
// Nothing tells the two apart but time, so a wait takes all the time the visit can spare, not a fixed few seconds (review 1
// of #355: at 3 s, a page whose first callback came after 3.5 s lost its axe result and its hover findings).
//
// A visit has Playwright's limit for its test: 30 s, and 90 s with the motion pass, whose hover step closes at half of it. Of a
// visit that waits in vain, by its start:
//
//                              the timer is given up   frames are given up   left for the rest
//   30 s, without motion       at 20 s                 -                     10 s: the pseudo-locale, the screenshot (5 s at most)
//   90 s, with motion          at 30 s                 at 45 s               45 s: the element in hand, the context's end
//
// The timer's end leaves the hover step 15 s of its time. A wait that begins late has a sixth of the limit all the same (5 s
// and 15 s), or a page that is merely slow would be given up at once.
import type { Page } from '@playwright/test';

/**
 * When the hover step stops: half of the test's timeout after the test's start, `started` (`Date.now()`). A timeout of 0
 * is Playwright's "no timeout" (`--timeout 0`, `--debug`/PWDEBUG, `test.setTimeout(0)`), so the step then has no deadline.
 */
export function hoverDeadline(started: number, timeout: number): number {
  return timeout > 0 ? started + timeout / 2 : Infinity;
}

const NO_LIMIT_MS = 30_000; // one wait, where the test has no timeout to take it from
const until = (end: number, timeout: number, now: number): number => (timeout > 0 ? Math.max(end - now, timeout / 6) : NO_LIMIT_MS);

/** How long the page is asked for a timer before axe: to two thirds of the time to the visit's next limit, the end of its hover step (`motion`) or its own. */
export function timerWait(started: number, timeout: number, motion: boolean, now = Date.now()): number {
  return until(started + ((motion ? timeout / 2 : timeout) * 2) / 3, timeout, now);
}

/** How long the motion pass waits for two animation frames: until its hover step closes. */
export function frameWait(started: number, timeout: number, now = Date.now()): number {
  return until(hoverDeadline(started, timeout), timeout, now);
}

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
  const first = ask();
  const early = await inTime(first, bound / 2);
  return early !== LATE ? early : inTime(Promise.race([first, ask()]), bound / 2);
}

/**
 * Whether a timer of 0 ms comes back in the page within `bound`. axe waits for one after each of its rules, so on a page that
 * holds its timers back it never answers (issue #318). Asked before axe, not by a limit on axe's own run: a page that is only
 * slow keeps its result.
 */
export async function timersRun(page: Page, bound: number): Promise<boolean> {
  return (await answered(() => page.evaluate(() => new Promise<void>((done) => { setTimeout(done, 0); })), bound)) !== LATE;
}

/** What was measured when nothing came within `bound` ms: which of the two it was isn't known. */
export const notWithin = (bound: number): string => `within ${Math.round(bound / 1000)} s (a fake clock holds them back, or the page was busy that long)`;
