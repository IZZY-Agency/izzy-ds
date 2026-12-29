// The kit's Playwright suite (package export `izzy-ds/web/rendered`, built to dist/web/rendered.js). The kit spec
// `.izzy-ds/web/rendered.spec.mjs` imports it and calls defineRenderedSuite({ test, expect }), which reads the plan
// runRendered wrote (its absolute path in IZZY_DS_WEB_PLAN) and defines one Playwright test per unit. Each test renders its unit once,
// runs the unit's checks on that one page visit and writes the outcome under the plan's root; a finding never fails
// the test (runRendered judges the outcomes), only an error the test can't record does.
//
// `test` and `expect` are the runner's own copy of `@playwright/test`, handed in by the kit spec, which resolves it from
// <packageDir> (the runner's cwd), the same install as the runner's bin. A bare import here would resolve from this
// file's real path instead: under a linked izzy-ds (npm `file:`, npm link, a workspace) that is izzy-ds's own
// checkout, a second Playwright, and its test() throws "Playwright Test did not expect test() to be called here".
// `@axe-core/playwright` is loaded only for a unit that runs axe, never for a Storybook gallery's units.
import { existsSync, readFileSync } from 'node:fs';
import type { Browser, JSHandle, Page, TestInfo, expect as Expect, test as Test } from '@playwright/test';
import { writeFileSafe } from '../../../core/safe-fs.js';
import { hardCoded, pseudoPresent } from '../pseudo/classify.js';
import { appearanceAttributes } from '../tokens/appearance.js';
import { decoratorRegistration } from '../storybook-registration.js';
import type { RenderConfig } from '../../../core/types.js';
import { unjudgedField, unjudgedItems, type UnjudgedItem, type UnjudgedItems } from '../../../core/unjudged.js';
import { collectTexts } from './collect-text.js';
import { contentAt, readPageContent, type Known, type PageContent } from './cut-content.js';
import { endEntrances, loopingAnimations, settle } from './looping-animations.js';
import { entrancesWait, frameWait, hoverDeadline, timersRun, timerWait } from './page-clock.js';
import { REFLOW_VIEWPORTS, viewportFor } from './matrix.js';
import { silentFrames, type SilentFrame } from './silent-frames.js';
import { AXE_RULES, PLAN_ENV, STORYBOOK_CHROME, resultFile, screenshotsComparable, UPDATE_ENV, type RenderPlan, type RenderUnit, type UnitOutcome } from './plan-file.js';
import { firstMove, doubtfulCount, parkedCount, REFLOW_RULE, reflowFaults, reflowUnjudged, unjudgedNote } from './reflow.js';
import { addTextSpacing, heldSpacing, readHeld, TEXT_SPACING, TEXT_SPACING_RULE, textSpacingFaults, textSpacingNote, textSpacingUnjudged } from './text-spacing.js';

// the ANSI colour codes Playwright's expect messages carry
const ANSI = /\u001b\[[0-9;]*m/g;
const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err)).replace(ANSI, '');

type AxeResult = NonNullable<UnitOutcome['axe']>[number];
// An axe node's target: one selector per frame, and a selector list for a shadow tree.
const targetText = (target: unknown): string =>
  Array.isArray(target) ? target.map((t) => (Array.isArray(t) ? t.join(' >> ') : String(t))).join(' >>> ') : String(target);

const AXE_CANNOT_TELL = "axe can't tell whether it passes, and asks for a person's review";

const AXE_FRAME = 'axe was kept out of a frame'; // why is in the sentence that names the frame (framesLeft in run-rendered.ts)

/**
 * What axe can't tell, by rule, named with the `prefix` its findings have (AXE_RULES). One that threw is here too, and then the
 * elements it names are not all it would have looked at. `outside`: the rules that did not see the whole page, as a frame was
 * left out of it. Nobody knows what axe would have called the elements in there, nor the frame's own.
 */
export const axeUnjudged = (incomplete: readonly { id: string; error?: unknown; nodes: readonly { target: unknown }[] }[], prefix: string, outside: readonly string[] = []): UnjudgedItems[] =>
  unjudgedField([...incomplete.map((r) => ({ rule: `${prefix}${r.id}`, items: [
    ...(r.error !== undefined || r.nodes.length === 0 ? [{ why: AXE_CANNOT_TELL, unknown: true as const }] : []),
    ...r.nodes.map((n) => ({ why: AXE_CANNOT_TELL, element: targetText(n.target) })),
    ...(outside.includes(r.id) ? [{ why: AXE_FRAME, unknown: true as const }] : []),
  ] })), ...outside.filter((id) => !incomplete.some((r) => r.id === id)).map((id) => ({ rule: `${prefix}${id}`, items: [{ why: AXE_FRAME, unknown: true as const }] }))]);

/** Whether an axe node is in a frame, or is the element of one: axe judges neither where it is kept out of that frame. */
const framed = (n: { target: unknown; html: string }): boolean => (Array.isArray(n.target) && n.target.length > 1) || /^<i?frame[\s/>]/i.test(n.html);

/** axe's own answer at the page's width, without the frames in `silent`: what fails, and by rule what it can't tell (`incomplete`), which no unit fails for. */
async function axe(page: Page, tags: string[], prefix: string, silent: readonly SilentFrame[]): Promise<{ axe: AxeResult[]; axeUnjudged?: UnjudgedItems[] }> {
  const { default: AxeBuilder } = await import('@axe-core/playwright');
  const builder = new AxeBuilder({ page }).withTags(tags);
  for (const { selectors } of silent) { // axe's labelled forms are for two and more
    const [first, second, ...more] = selectors.map(([tree, inner, ...deeper]) => (inner === undefined ? tree! : { fromShadowDom: [tree!, inner, ...deeper] as [string, string, ...string[]] }));
    builder.exclude(second === undefined ? first! : { fromFrames: [first!, second, ...more] });
  }
  const results = await builder.analyze();
  const failed = results.violations.flatMap((v) =>
    v.nodes.map((n) => ({ rule: v.id, impact: (n.impact ?? v.impact ?? null) as string | null, target: targetText(n.target), help: v.help, ...(framed(n) ? { framed: true as const } : {}) })),
  );
  const ran = [...results.violations, ...results.passes, ...results.incomplete, ...results.inapplicable].map((r) => r.id);
  const unjudged = axeUnjudged(results.incomplete, prefix, silent.length === 0 ? [] : [...new Set(ran)]);
  return { axe: failed, ...(unjudged.length === 0 ? {} : { axeUnjudged: unjudged }) };
}

/** The runner's `test` and `expect`, from `@playwright/test` as `<packageDir>` resolves it (the kit spec). */
export interface RunnerPlaywright {
  test: typeof Test;
  expect: typeof Expect;
}

let expect: typeof Expect | null = null; // set by defineRenderedSuite; only the visual check needs it

async function visual(page: Page, unit: RenderUnit, testInfo: SuiteTestInfo, update: boolean): Promise<NonNullable<UnitOutcome['visual']>> {
  const name = `${unit.screenshot}.png`;
  const existed = existsSync(testInfo.snapshotPath(name, { kind: 'screenshot' }));
  if (expect === null) throw new Error("the visual check runs only inside defineRenderedSuite, with the runner's expect");
  try {
    await expect(page).toHaveScreenshot(name, { fullPage: true, animations: 'disabled' });
    return { status: update ? 'updated' : 'match' };
  } catch (err) {
    const message = messageOf(err).split('\n').map((l) => l.trim()).filter((l) => l !== '').slice(0, 3).join(' ');
    return { status: existed ? 'diff' : 'missing', message };
  }
}

/** What the suite reads of Playwright's TestInfo: the test's timeout and where a screenshot lives. */
export const STORYBOOK_PREVIEW_MS = 10_000; // the preview runtime is there (Storybook sets it as its bundle loads)
export const STORY_RENDER_MS = 30_000; // the story's render reaches a final phase

/**
 * Waits until Storybook has rendered the story: its render phase (`__STORYBOOK_PREVIEW__.currentRender.phase`, Storybook
 * 10's preview runtime) is `finished`, after the play function and `afterEach`. The body's `sb-show-main` class comes
 * before React renders, so it proves nothing. A story that throws fails the unit with Storybook's own message. Each wait has
 * its own deadline, so a page that is no Storybook preview, or a runtime whose internals moved, fails fast and says which.
 * Here and in visit the document is read by its prototype: an element of the page with the name of a property
 * (`<img name="body">`) stands in for it on the document itself.
 */
export async function storyRendered(page: Pick<Page, 'waitForFunction' | 'evaluate'>): Promise<void> {
  await page.waitForFunction(() => '__STORYBOOK_PREVIEW__' in window, undefined, { polling: 50, timeout: STORYBOOK_PREVIEW_MS }).catch((err: unknown) => {
    throw new Error(`no Storybook preview on this page: window.__STORYBOOK_PREVIEW__ is absent after ${STORYBOOK_PREVIEW_MS / 1000} s (${String((err as Error)?.message ?? err).split('\n')[0]})`, { cause: err });
  });
  const phase = await page.waitForFunction(() => {
    const preview = (window as { __STORYBOOK_PREVIEW__?: { currentRender?: { phase?: string } } }).__STORYBOOK_PREVIEW__;
    const now = preview?.currentRender?.phase;
    if ((Reflect.get(Document.prototype, 'body', document) as HTMLElement).classList.contains('sb-show-errordisplay')) return 'errored';
    return now === 'finished' || now === 'errored' || now === 'aborted' ? now : false;
  }, undefined, { polling: 50, timeout: STORY_RENDER_MS }).then((h) => h.jsonValue()).catch((err: unknown) => {
    throw new Error(`Storybook didn't finish rendering the story in ${STORY_RENDER_MS / 1000} s: __STORYBOOK_PREVIEW__.currentRender.phase never became finished, errored or aborted (${String((err as Error)?.message ?? err).split('\n')[0]})`, { cause: err });
  });
  if (phase !== 'finished') {
    const message = await page.evaluate(() => Document.prototype.getElementById.call(document, 'error-message')?.textContent?.trim() ?? '');
    throw new Error(`Storybook didn't render the story (${phase})${message === '' ? '' : `: ${message}`}`);
  }
}

export type SuiteTestInfo = Pick<TestInfo, 'timeout' | 'snapshotPath'>;

/** What a rendered page's <html> says about its configuration (null: the attribute is absent). */
export interface PageConfig {
  brand: string | null;
  theme: string | null;
  contrast: string | null;
  dir: string | null;
  lang: string | null;
}

/**
 * Why a page is not in the configuration its unit names, or null when it is: <html> must carry the unit's brand
 * (`data-brand`), appearance (`data-theme`, and `data-contrast="more"` exactly when the appearance is high-contrast),
 * direction (`dir`) and locale (`lang`, case-insensitive as BCP 47 is). A page the gallery didn't put in that
 * configuration (a Storybook preview without the izzy-ds decorator, a page that ignores the query) would otherwise be
 * judged and screenshotted under a configuration it doesn't show (PR #29 review F06).
 */
export function pageConfigProblem(had: PageConfig, c: RenderConfig, storybook: boolean): string | null {
  const attrs = appearanceAttributes(c.appearance);
  const want: PageConfig = { brand: c.brand, theme: attrs['data-theme'], contrast: attrs['data-contrast'] ?? null, dir: c.direction, lang: c.locale };
  const same = (k: keyof PageConfig) => (k === 'lang' ? want.lang?.toLowerCase() === had.lang?.toLowerCase() : want[k] === had[k]);
  const names: Record<keyof PageConfig, string> = { brand: 'data-brand', theme: 'data-theme', contrast: 'data-contrast', dir: 'dir', lang: 'lang' };
  const off = (Object.keys(names) as (keyof PageConfig)[]).filter((k) => !same(k));
  if (off.length === 0) return null;
  const show = (v: string | null) => (v === null ? '(absent)' : JSON.stringify(v));
  const diff = off.map((k) => `${names[k]} ${show(had[k])}, not ${show(want[k])}`).join('; ');
  return (
    `the page isn't in the configuration this unit names, so nothing was checked under its name: <html> has ${diff}` +
    (storybook ? `. Storybook didn't apply the izzy-ds globals to this story: ${decoratorRegistration('.storybook')} (or your Storybook config folder)` : '. The page must set these from its URL (?brand=, ?theme=, ?dir=) and its locale')
  );
}

// One page visit: `use` gets the unit's page, loaded and in the unit's configuration (reduced motion, as every check but
// the motion pass wants), in a context of its own at the viewport `vp`. `thrown` gathers what the page throws and doesn't
// catch, from the visit's start to its end. `bypassCSP` lets the kit's own style sheet into a page whose policy refuses it.
async function visit<T>(
  browser: Browser, unit: RenderUnit, vp: ReturnType<typeof viewportFor>, use: (page: Page, thrown: readonly string[]) => Promise<T>, bypassCSP = false,
): Promise<T> {
  const attrs = appearanceAttributes(unit.config.appearance);
  const context = await browser.newContext({
    viewport: { width: vp.width, height: vp.height },
    deviceScaleFactor: vp.deviceScaleFactor,
    colorScheme: attrs['data-theme'],
    contrast: attrs['data-contrast'] === 'more' ? 'more' : 'no-preference',
    // never inherited: inside a test, newContext takes each `use` option it doesn't set, and forced colours aren't judged
    forcedColors: 'none',
    reducedMotion: 'reduce',
    locale: unit.config.locale,
    bypassCSP,
  });
  try {
    const page = await context.newPage();
    const thrown: string[] = [];
    page.on('pageerror', (err) => thrown.push(messageOf(err).split('\n')[0]!));
    const response = await page.goto(unit.url);
    if (response !== null && response.status() >= 400) throw new Error(`${unit.url} answered HTTP ${response.status()}`);
    if (unit.gallery === 'storybook') await storyRendered(page);
    await page.evaluate(() => (Reflect.get(Document.prototype, 'fonts', document) as FontFaceSet).ready.then(() => undefined));
    const had = await page.evaluate(() => {
      const h = Reflect.get(Document.prototype, 'documentElement', document) as HTMLElement;
      return { brand: h.getAttribute('data-brand'), theme: h.getAttribute('data-theme'), contrast: h.getAttribute('data-contrast'), dir: h.getAttribute('dir'), lang: h.getAttribute('lang') };
    });
    const problem = pageConfigProblem(had, unit.config, unit.gallery === 'storybook');
    if (problem !== null) throw new Error(problem); // the unit's error, as for a page that answered HTTP >= 400
    return await use(page, thrown);
  } finally {
    // after a timeout Playwright has closed the page already: a failed close never hides the error that ended the unit
    await context.close().catch(() => undefined);
  }
}

export const SETTLE_MS = 3000; // a layout still moving then is an error
const SAMPLE_MS = 100; // between two measurements

/**
 * What `contentAt` gives when two measurements in a row, SAMPLE_MS apart and with every animation at its end, agree on all
 * that counts (firstMove): how `toHaveScreenshot` waits for a page (animations disabled, two screenshots alike). Throws
 * when a script still moves the layout after SETTLE_MS; `when` says in the error which page it was. `compared`: what is whole
 * there counts too, since another measurement is compared with it. `known`: what the measurements before this one met, for
 * one that is compared with them; `first` fills it anew at each, for the one they are compared with.
 */
async function settledContent(page: Page, unit: RenderUnit, check: 'reflow' | 'text spacing', when: string, compared: boolean, known?: JSHandle<Known>, first = false): Promise<PageContent> {
  const chrome = unit.gallery === 'storybook' ? STORYBOOK_CHROME : null;
  let last: PageContent | null = null;
  for (const end = Date.now() + SETTLE_MS; ; await page.waitForTimeout(SAMPLE_MS)) {
    await page.evaluate(settle);
    const answer = readPageContent(await page.evaluate(contentAt, known === undefined ? { chrome } : { chrome, known, first }), check);
    // text spacing may make a page scroll sideways: that loses nothing, so it is no reason to wait either
    const content = check === 'reflow' ? answer : { ...answer, scrolls: [] };
    const moved = last === null ? '' : firstMove(last, content, compared);
    if (moved === null) return content;
    if (last !== null && Date.now() > end) {
      throw new Error(`the layout did not settle ${when}: two measurements ${SAMPLE_MS} ms apart still differ after ${SETTLE_MS / 1000} s, so nothing was checked; the first difference is ${moved}`);
    }
    last = content;
  }
}

// A visit whose page is measured (contentAt). A page that threw may not have rendered, and an empty page has nothing to cut
// and nothing to compare with: the unit is an error.
const measured = <T>(browser: Browser, unit: RenderUnit, vp: ReturnType<typeof viewportFor>, use: (page: Page) => Promise<T>, bypassCSP = false): Promise<T> =>
  visit(browser, unit, vp, async (page, thrown) => {
    const result = await use(page);
    if (thrown.length > 0) throw new Error(`the page threw an error, so nothing was checked: ${thrown[0]}`);
    return result;
  }, bypassCSP);

// The reflow check's unit: the page at 320 px, and once more at 1280 px only when something is cut off at 320.
async function reflow(browser: Browser, unit: RenderUnit): Promise<UnitOutcome> {
  const at = (vp: ReturnType<typeof viewportFor>): Promise<PageContent> =>
    measured(browser, unit, vp, (page) => settledContent(page, unit, 'reflow', `at ${vp.width} px`, vp === REFLOW_VIEWPORTS.wide));
  const narrow = await at(REFLOW_VIEWPORTS.narrow);
  const wide = narrow.cut.length > 0 ? await at(REFLOW_VIEWPORTS.wide) : null;
  const note = unjudgedNote(narrow.unjudged, parkedCount(narrow, wide), doubtfulCount(narrow, wide));
  const left = unjudgedItems(REFLOW_RULE, reflowUnjudged(narrow, wide));
  return { id: unit.id, reflow: reflowFaults(narrow, wide), ...(note === null ? {} : { reflowNotes: [note] }), ...(left.length === 0 ? {} : { reflowUnjudged: left }) };
}

// The text spacing check's unit: one visit, measured as the page is and again with the spacing a reader may set.
const textSpacing = (browser: Browser, unit: RenderUnit): Promise<UnitOutcome> =>
  measured(browser, unit, viewportFor(unit.config), async (page) => {
    const known = await page.evaluateHandle((): Known => new Map());
    const before = await settledContent(page, unit, 'text spacing', 'before the text spacing was added', true, known, true);
    await page.evaluate(addTextSpacing, TEXT_SPACING);
    const after = await settledContent(page, unit, 'text spacing', 'with the text spacing added', false, known);
    const held = readHeld(await page.evaluate(heldSpacing, { least: TEXT_SPACING, known }), before);
    const note = textSpacingNote(before, after, held);
    const left = unjudgedItems(TEXT_SPACING_RULE, textSpacingUnjudged(before, after, held));
    return { id: unit.id, textSpacing: textSpacingFaults(before, after, held), ...(note === null ? {} : { textSpacingNotes: [note] }), ...(left.length === 0 ? {} : { textSpacingUnjudged: left }) };
  }, true);

// One unit: one page visit in its configuration, which each of its checks reads.
async function render(browser: Browser, unit: RenderUnit, plan: RenderPlan, testInfo: SuiteTestInfo, update: boolean, started: number): Promise<UnitOutcome> {
  if (unit.checks.includes('reflow')) return reflow(browser, unit);
  if (unit.checks.includes('text-spacing')) return textSpacing(browser, unit);
  const outcome: UnitOutcome = { id: unit.id };
  const comparable = screenshotsComparable(process.platform);
  const runs = unit.checks.filter((c) => c !== 'visual' || comparable);
  if (runs.length === 0) return outcome; // nothing to check here (a screenshot off linux, or impeccable's unit only)
  // axe at 320 px is the same visit in a narrow window: its result differs from the one at 1280 px by the width alone
  const narrow = runs.includes('axe-320');
  return visit(browser, unit, narrow ? REFLOW_VIEWPORTS.narrow : viewportFor(unit.config), async (page) => {
    if (narrow || runs.includes('axe')) {
      const after = { motion: runs.includes('motion'), visual: runs.includes('visual') };
      const unrest = await endEntrances(page, entrancesWait(started, testInfo.timeout, after));
      // the page as axe would read it: an entrance that ends can be what gives the timers back
      const wait = timerWait(started, testInfo.timeout, after);
      if (!(await timersRun(page, wait))) outcome.axeNotRun = { noTimerWithin: wait };
      else {
        const forFrames = timerWait(started, testInfo.timeout, { ...after, axe: true });
        const { left, unread } = await silentFrames(page, forFrames);
        if (unread > 0) outcome.axeNotRun = { framesUnread: unread, within: forFrames };
        else {
          if (unrest !== null) outcome.axeUnrest = unrest;
          if (left.length > 0) outcome.axeFramesLeft = left.map(({ selectors: _, ...frame }) => frame);
          Object.assign(outcome, await axe(page, plan.a11yTags, AXE_RULES[narrow ? 'axe-320' : 'axe'], left));
        }
      }
    }
    if (runs.includes('pseudo')) {
      const items = await page.evaluate(collectTexts, unit.gallery === 'storybook' ? STORYBOOK_CHROME : null);
      outcome.pseudo = { wired: pseudoPresent(items), hardCoded: hardCoded(items) };
    }
    if (runs.includes('visual')) outcome.visual = await visual(page, unit, testInfo, update);
    if (runs.includes('motion')) {
      const notes: string[] = [];
      // the hover step has half the test's timeout, counted from the test's start: what the other checks used is gone
      // from it, and the unit keeps the results above when the step stops at its budget
      const left: UnjudgedItem[] = [];
      outcome.motion = await loopingAnimations(page, unit, notes, hoverDeadline(started, testInfo.timeout), () => frameWait(started, testInfo.timeout), left);
      if (notes.length > 0) outcome.motionNotes = notes;
      if (left.length > 0) outcome.motionUnjudged = unjudgedItems('web/hover-scale', left);
    }
    return outcome;
  });
}

/**
 * Renders one unit and records its outcome: the checks' results, or `{ id, error }` for whatever stopped the unit (the page
 * answered HTTP >= 400, a navigation failed). `started` is when the test began (`Date.now()`), the start of the time
 * the hover step may use.
 */
export async function renderUnit(
  browser: Browser, unit: RenderUnit, plan: RenderPlan, testInfo: SuiteTestInfo, update: boolean, started: number,
): Promise<UnitOutcome> {
  try {
    return await render(browser, unit, plan, testInfo, update, started);
  } catch (err) {
    return { id: unit.id, error: messageOf(err) };
  }
}

/** One Playwright test per plan unit; each writes `<plan.results>/<sha256(id)>.json` under the plan's root. */
export function defineRenderedSuite(playwright: RunnerPlaywright): void {
  const { test } = playwright;
  expect = playwright.expect;
  const planPath = process.env[PLAN_ENV];
  if (planPath === undefined || planPath === '') throw new Error(`${PLAN_ENV} is not set: izzy-ds check starts this suite with its plan`);
  const plan = JSON.parse(readFileSync(planPath, 'utf8')) as RenderPlan;
  if (plan.v !== 1 || !Array.isArray(plan.units) || typeof plan.results !== 'string') throw new Error(`${planPath} is not an izzy-ds render plan (v 1)`);
  const update = process.env[UPDATE_ENV] === 'all';
  for (const unit of plan.units) {
    test(unit.id, async ({ browser }, testInfo) => {
      const started = Date.now();
      if (unit.checks.includes('motion')) test.slow(); // the hover step visits every interactive element
      const outcome = await renderUnit(browser, unit, plan, testInfo, update, started);
      // A test that timed out (or was interrupted) writes nothing: what its body caught afterwards is Playwright tearing
      // the page down, and runRendered gives the unit the report's own error ("Test timeout of 30000ms exceeded.").
      if (testInfo.status !== 'passed') return;
      await writeFileSafe(plan.root, resultFile(unit.id, plan.results), `${JSON.stringify(outcome)}\n`);
    });
  }
}
