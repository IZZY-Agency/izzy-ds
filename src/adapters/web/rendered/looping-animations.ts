// The rendered motion pass (the unslop plan, docs/plans/2026-11-01-unslop.md; Plan 4 Task 12): what only the rendered
// page shows. Looping animations (`web/looping-animation`), a transition of `all` the cascade gives
// (`web/transition-all`), a layout property transitioned at run time (`web/animated-layout-property`), and a scale-up
// on hover through the real pointer (`web/hover-scale`). It runs once per state and tier, at the configuration
// `loopingAnimationConfig` picks, after the unit's other checks, on the same page.
//
// Every function handed to `page.evaluate` runs in the page from its source text, so each one uses nothing from outside
// its own body; the element path (tag + `:nth-of-type` from body, as collect-text.ts writes it) is repeated in each.
import type { ElementHandle, JSHandle, Page } from '@playwright/test';
import type { Finding, RenderConfig } from '../../../core/types.js';
import { withHint } from '../../../check/hints.js';
import { LAYOUT_PROPERTIES } from '../source/motion-check.js';
import type { UnjudgedItem } from '../../../core/unjudged.js';
import type { ThemesManifest } from '../tokens/output.js';
import { answered, ENTRANCES_MS, frameWait, LATE, notWithin, TELLING_MS } from './page-clock.js';
import { STORYBOOK_CHROME, type RenderUnit } from './plan-file.js';

/**
 * The one configuration of a tier's matrix that runs the motion pass: the theme's default permutation (its brand and
 * appearance, whatever the appearance is called) with `ltr`, the `default` text size and the source locale. When the
 * matrix has no such configuration (a `high-contrast` default appearance at `pr`), its first one, so the pass is never
 * skipped. Only an empty matrix gives undefined.
 */
export function loopingAnimationConfig(configs: RenderConfig[], themes: ThemesManifest, sourceLocale: string): RenderConfig | undefined {
  const isDefault = (c: RenderConfig) =>
    c.brand === themes.default.brand && c.appearance === themes.default.appearance && c.direction === 'ltr' &&
    c.textSize === 'default' && c.locale === sourceLocale;
  return configs.find(isDefault) ?? configs[0];
}

// An element in one of these, or one itself, reports what it loops for: a live region or a progress indicator.
const EXEMPT = '[role=status],[role=progressbar],[role=alert],[role=log],[role=timer],[role=marquee],[aria-busy=true],[aria-live=polite],[aria-live=assertive],progress,meter';
const INTERACTIVE = 'a[href], button, summary, label, select, textarea, input:not([type=hidden]), [role=button], [role=link], [tabindex]:not([tabindex="-1"])';
export const HOVER_MS = 1000; // every hover, each park included (the library's default action timeout is 30 s; the runner's none)
const LISTED = 10; // elements listed as changing scale on their own
const GREW = 0.001; // a magnitude larger by more than this on the same axis is a scale-up

interface MotionRead {
  loops: [selector: string, name: string][];
  all: [selector: string, duration: string][];
  layout: [selector: string, property: string, duration: string][];
}

// In the page: running animations that loop forever, and every element's computed transitions.
function readMotion(arg: { exempt: string; layout: string[]; chrome: string | null }): MotionRead {
  const chrome = (el: Element): boolean => arg.chrome !== null && el.closest(arg.chrome) !== null;
  const pathOf = (el: Element): string => {
    if (!document.body.contains(el)) return el.localName;
    const parts: string[] = [];
    for (let cur: Element | null = el; cur !== null && cur !== document.body; cur = cur.parentElement) {
      let n = 1;
      for (let sib = cur.previousElementSibling; sib !== null; sib = sib.previousElementSibling) if (sib.localName === cur.localName) n += 1;
      parts.unshift(`${cur.localName}:nth-of-type(${n})`);
    }
    return ['body', ...parts].join(' > ');
  };
  const seconds = (t: string): number => (t.endsWith('ms') ? parseFloat(t) / 1000 : parseFloat(t));
  const shown = (s: number): string => `${Number((s * 1000).toFixed(3))}ms`;

  const out: MotionRead = { loops: [], all: [], layout: [] };
  const seen = new Set<string>();
  for (const a of document.getAnimations()) {
    const effect = a.effect;
    if (!(effect instanceof KeyframeEffect) || a.playState !== 'running') continue;
    if (effect.getComputedTiming().iterations !== Infinity) continue;
    const target = effect.target;
    if (target === null || target.closest(arg.exempt) !== null || chrome(target)) continue;
    const name = a instanceof CSSAnimation ? a.animationName : a.id !== '' ? a.id : '(script)';
    const selector = pathOf(target) + (effect.pseudoElement ?? '');
    const key = `${selector}\u0000${name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.loops.push([selector, name]);
  }

  const layout = new Set(arg.layout);
  for (const el of [document.body, ...Array.from(document.body.querySelectorAll('*'))]) {
    if (chrome(el)) continue;
    const cs = getComputedStyle(el);
    const properties = cs.transitionProperty.split(',').map((p) => p.trim());
    const durations = cs.transitionDuration.split(',').map((d) => seconds(d.trim()));
    if (durations.length === 0) continue;
    const selector = pathOf(el);
    let all: number | null = null;
    const named = new Set<string>();
    properties.forEach((property, i) => {
      const d = durations[i % durations.length]!; // the duration list repeats to the property list's length
      if (!(d > 0)) return;
      if (property === 'all') all ??= d;
      else if (layout.has(property) && !named.has(property)) {
        named.add(property);
        out.layout.push([selector, property, shown(d)]);
      }
    });
    if (all !== null) out.all.push([selector, shown(all)]);
  }
  return out;
}

// In the page: every animation settled, CSS transitions included; finished when it can be, cancelled otherwise.
export function settle(): void {
  for (const a of document.getAnimations()) {
    const end = a.effect?.getComputedTiming().endTime;
    if (typeof end === 'number' && Number.isFinite(end) && a.playbackRate !== 0) {
      try {
        a.finish();
      } catch {
        a.cancel(); // finish() throws an InvalidStateError on some finite animations
      }
    } else a.cancel();
  }
}

// In the page: how many running animations have an end, CSS transitions included; with `finish`, each is brought to it. One
// that `finish()` refuses (it throws an InvalidStateError) is left as it is, never cancelled, which would show the
// element's own style in place of a frame.
function runningToAnEnd(finish: boolean): number {
  const ending = document.getAnimations().filter((a) => {
    const end = a.effect?.getComputedTiming().endTime;
    return a.playState === 'running' && typeof end === 'number' && Number.isFinite(end);
  });
  for (const a of finish ? ending : []) {
    try {
      a.finish();
    } catch {
      // the frame the page shows
    }
  }
  return ending.length;
}

const ENDS = 10; // a script may start an animation at each end of another
/**
 * Before axe reads the page: every running animation that has an end is brought to it, so axe's answer doesn't hang on the
 * moment it came (issue #270: a fade-in gave a contrast finding in 32 of 40 renderings). What an end starts (a next fade) is
 * ended too, ENDS times at most. The page is only ever put in a state it shows by itself: an animation without end keeps
 * running, one that is paused keeps its frame, and one that can't be finished runs on.
 *
 * Gives null when the page came to rest (an animation without end apart), or why that isn't known: `running`, one that has
 * an end still runs after the last round; `no-frame`, the page gave no animation frame within `bound`. The rounds and the
 * bound are the runner's: the page may hold back its timers as well, and nothing goes on in it once this has answered.
 */
export async function endEntrances(page: Page, bound = ENTRANCES_MS): Promise<'running' | 'no-frame' | null> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<'late'>((resolve) => { timer = setTimeout(() => resolve('late'), bound); });
  try {
    for (let i = 0; i < ENDS; i++) {
      if ((await page.evaluate(runningToAnEnd, true)) === 0) return null;
      // two frames: the first gives the page the events of these ends, the second shows what they started
      const frames = page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
      if ((await Promise.race([frames, late])) === 'late') return 'no-frame';
    }
    return (await page.evaluate(runningToAnEnd, false)) === 0 ? null : 'running';
  } finally {
    clearTimeout(timer);
  }
}

// In the page: each element's scale magnitudes on x and y, from its composed rotate, scale and transform (CSS
// Transforms 2's order; translate left out); null for an element the browser can't read. One reading per element, in one
// call; with `again`, a second reading two frames after the first (so an element a script or a scroll handler keeps
// changing shows it).
async function readings(arg: { els: Element[]; again: boolean }): Promise<([number, number] | null)[][]> {
  const number = (t: string) => (t.endsWith('%') ? `${parseFloat(t) / 100}` : t);
  const once = () => arg.els.map((el): [number, number] | null => {
    const cs = getComputedStyle(el);
    const parts: string[] = [];
    const rotate = cs.rotate.trim();
    if (rotate !== '' && rotate !== 'none') {
      const t = rotate.split(/\s+/);
      const angle = t[t.length - 1];
      const axis = t.length === 4 ? `${t[0]}, ${t[1]}, ${t[2]}` : t.length === 2 ? { x: '1, 0, 0', y: '0, 1, 0', z: '0, 0, 1' }[t[0]!] : '0, 0, 1';
      if (axis === undefined) return null;
      parts.push(`rotate3d(${axis}, ${angle})`);
    }
    const scale = cs.scale.trim();
    if (scale !== '' && scale !== 'none') {
      const s = scale.split(/\s+/).map(number);
      parts.push(`scale3d(${s[0]}, ${s[1] ?? s[0]}, ${s[2] ?? 1})`);
    }
    if (cs.transform !== '' && cs.transform !== 'none') parts.push(cs.transform);
    if (parts.length === 0) return [1, 1];
    try {
      const m = new DOMMatrix(parts.join(' '));
      return [Math.hypot(m.m11, m.m12, m.m13), Math.hypot(m.m21, m.m22, m.m23)];
    } catch {
      return null;
    }
  });
  const out = [once()];
  if (arg.again) {
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    out.push(once());
  }
  return out;
}

type Reading = ([number, number] | null)[];

// In the page: two frames pass.
function frames(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
}

const noFrame = (bound: number) => `no animation frame came ${notWithin(bound)}`;
// why the hover step was left out or stopped, as its unit's data has it (UnjudgedItem.why)
const LEFT = {
  frame: 'no animation frame came in time',
  hover: "the page doesn't match (hover: hover)",
  budget: 'the time budget of the hover step was used up',
  covered: 'the parking point was covered',
  park: "the pointer couldn't be parked",
} as const;
const OWN_CLOCK = "give the state the browser's own clock, without a fake one, to have it judged";
const firstLine = (err: unknown) => (err instanceof Error ? err.message : String(err)).split('\n')[0]!.trim();

/**
 * The motion pass on one rendered page, in its reduced-motion context: `reducedMotion` goes to `no-preference` for the
 * pass and back to `reduce` in a `finally`. Returns the findings; whatever the hover step couldn't judge (an element it
 * couldn't hover, a parking point a modal covers, an element that changes scale on its own, a time budget that ended the
 * hover step, a page that holds its animation frames back) is appended to `details`. `deadline` (epoch ms, none by default)
 * is when the hover step stops: it keeps what it judged, and says how many elements that was. `wait` gives how long a wait
 * for the page's frames that begins now lasts: loops and transitions are read without them, the hover step is not (issue
 * #318). When the step was left out or stopped, whatever the reason, or could not reach an element, `left` gets what it did not
 * judge, as data: the elements it didn't hover by name, and that there may be others, since a hover can scale any element. It
 * serves the report, keeps the result out of the cache, and tells a baseline that nothing was shown to be fixed (issue #358).
 * No exception is judged by it: the web adapter takes none for a motion rule.
 */
export async function loopingAnimations(page: Page, unit: RenderUnit, details: string[] = [], deadline = Infinity, wait: () => number = () => frameWait(0, 0), left: UnjudgedItem[] = []): Promise<Finding[]> {
  const finding = (rule: string, element: string, message: string): Finding => ({
    rule, scope: 'web', stage: 'rendered', message, render: { component: unit.component, state: unit.state, config: unit.config, element },
  });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  try {
    const bound = wait();
    // no time is left (0): the page isn't asked, and the hover step says so itself
    const held = bound > 0 && (await answered(() => page.evaluate(frames), bound)) === LATE;
    const read = await page.evaluate(readMotion, { exempt: EXEMPT, layout: [...LAYOUT_PROPERTIES], chrome: unit.gallery === 'storybook' ? STORYBOOK_CHROME : null });
    const findings: Finding[] = [
      ...read.loops.map(([sel, name]) => finding('web/looping-animation', sel,
        `"${sel}" loops "${name}" forever, but it isn't a live region or a progress indicator; stop it, or mark what it reports (role="status", aria-busy)`)),
      ...read.all.map(([sel, d]) => finding('web/transition-all', sel,
        `"${sel}" transitions "all" for ${d}, so every property animates, layout included; name the properties instead (transition-property: color, background-color, opacity, transform)`)),
      ...read.layout.map(([sel, property, d]) => finding('web/animated-layout-property', sel,
        `"${sel}" transitions "${property}" for ${d}, which re-runs layout on every frame; animate transform or opacity instead`)),
    ];
    if (held && bound < TELLING_MS) {
      details.push('hover scale: not checked: its time budget was used up');
      left.push({ why: LEFT.budget, unknown: true });
    } else if (held) {
      details.push(withHint(`hover scale: not checked: ${noFrame(bound)}, so nothing that scales on hover was judged`, OWN_CLOCK));
      left.push({ why: LEFT.frame, unknown: true });
    }
    for (const [sel, factor, hovered] of held ? [] : await hoverScale(page, details, deadline, wait, left)) {
      findings.push(finding('web/hover-scale', sel,
        `"${sel}" scales to ${factor} when "${hovered}" is hovered, which moves what's under the pointer; use a color or surface step on hover, and keep scale for press (:active)`));
    }
    return findings;
  } finally {
    await page.emulateMedia({ reducedMotion: 'reduce' });
  }
}

// In the page: each element's tag + `:nth-of-type` path from body (an element outside body: its tag name).
function pathsOf(els: Element[]): string[] {
  const pathOf = (el: Element): string => {
    if (!document.body.contains(el)) return el.localName;
    const parts: string[] = [];
    for (let cur: Element | null = el; cur !== null && cur !== document.body; cur = cur.parentElement) {
      let n = 1;
      for (let sib = cur.previousElementSibling; sib !== null; sib = sib.previousElementSibling) if (sib.localName === cur.localName) n += 1;
      parts.unshift(`${cur.localName}:nth-of-type(${n})`);
    }
    return ['body', ...parts].join(' > ');
  };
  return els.map(pathOf);
}

/**
 * The hover step: each rendered, visible interactive element brought into view and hovered with the real pointer, and every
 * element's scale read with the pointer parked (twice, two frames apart, then scrolled to the target), hovered, and parked
 * again. Returns [element that scaled, its larger hovered factor, the element whose hover gave it], one per element that
 * scaled. An element counts only when its hovered magnitude exceeds both its parked reading before the hover and the one
 * after it, so what a scroll, an observer or a script loop does, and a hover doesn't undo on unhover, isn't the hover's;
 * an element whose two parked readings differ with no hover between them changes scale on its own, is not judged, and is
 * listed in `details`. It parks the pointer on an element of its own at the viewport's corner, never with
 * `mouse.move(0, 0)`, so whatever sits under that corner stays unhovered; when something covers the parking point (a
 * modal `<dialog>`, a popover), or a park fails, it stops for the page and says why in `details`. At `deadline` it stops
 * too, and says how many of the elements it judged; so it does when the page gives no animation frame within a `wait`. What a
 * stop left out goes to `left`.
 */
async function hoverScale(page: Page, details: string[], deadline: number, wait: () => number, left: UnjudgedItem[]): Promise<[string, string, string][]> {
  if (!(await page.evaluate(() => matchMedia('(hover: hover)').matches))) {
    details.push(`hover scale: not checked: ${LEFT.hover}`);
    left.push({ why: LEFT.hover, unknown: true });
    return [];
  }
  const handles: JSHandle[] = [];
  const park = await page.evaluateHandle(() => {
    const el = document.createElement('div');
    const style: [string, string][] = [
      ['position', 'fixed'], ['left', '0'], ['top', '0'], ['width', '1px'], ['height', '1px'], ['z-index', '2147483647'],
      ['pointer-events', 'auto'], ['margin', '0'], ['padding', '0'], ['border', '0'], ['transform', 'none'], ['scale', 'none'],
    ];
    for (const [k, v] of style) el.style.setProperty(k, v, 'important');
    document.documentElement.append(el); // outside body, so no element path or scale reading sees it
    return el;
  });
  handles.push(park);
  try {
    const all = await page.evaluateHandle(() => [document.body, ...Array.from(document.body.querySelectorAll('*'))]);
    handles.push(all);
    const targetList = await page.evaluateHandle((selector) => Array.from(document.querySelectorAll(selector)).filter((el) => {
      const box = el.getBoundingClientRect();
      return el.checkVisibility({ visibilityProperty: true }) && box.width > 0 && box.height > 0;
    }), INTERACTIVE);
    handles.push(targetList);
    const targets: ElementHandle[] = [];
    for (const h of (await targetList.getProperties()).values()) {
      handles.push(h);
      const el = h.asElement();
      if (el !== null) targets.push(el);
    }
    if (targets.length === 0) return [];
    const paths = await page.evaluate(pathsOf, all);
    const targetPaths = await page.evaluate(pathsOf, targetList);

    const parkFree = () => park.evaluate((el) => document.elementFromPoint(0, 0) === el);
    const cover = () => page.evaluate(() => {
      const el = document.elementFromPoint(0, 0);
      if (el === null) return 'nothing';
      const parts: string[] = [];
      if (!document.body.contains(el)) return el.localName;
      for (let cur: Element | null = el; cur !== null && cur !== document.body; cur = cur.parentElement) {
        let n = 1;
        for (let sib = cur.previousElementSibling; sib !== null; sib = sib.previousElementSibling) if (sib.localName === cur.localName) n += 1;
        parts.unshift(`${cur.localName}:nth-of-type(${n})`);
      }
      return ['body', ...parts].join(' > ');
    });
    let stopped: string | undefined; // why, of LEFT
    const covered = async (when: string): Promise<void> => {
      stopped = LEFT.covered;
      details.push(`hover scale: stopped ${when}: the parking point (0, 0) is covered by "${await cover()}"`);
    };
    // parks the pointer, the parking point checked first; false (and the reason in details) when the step must stop
    const parkBefore = async (when: string): Promise<boolean> => {
      if (!(await parkFree())) {
        await covered(when);
        return false;
      }
      try {
        await park.hover({ timeout: HOVER_MS });
        return true;
      } catch (err) {
        stopped = LEFT.park;
        details.push(`hover scale: stopped ${when}: the pointer couldn't be parked within ${HOVER_MS} ms (${firstLine(err)})`);
        return false;
      }
    };
    const differs = (a: [number, number] | null | undefined, b: [number, number] | null | undefined) =>
      a != null && b != null && (Math.abs(a[0] - b[0]) > GREW || Math.abs(a[1] - b[1]) > GREW);

    const scaled = new Map<number, { factor: number; hovered: string }>();
    const onItsOwn = new Set<number>();
    let parked = false;
    let judged = 0;
    const outOfTime = () => {
      stopped = LEFT.budget;
      details.push(`hover scale: stopped at its time budget after judging ${judged} of ${targets.length} elements`);
    };
    const heldBefore = (sel: string, bound: number) => {
      if (bound < TELLING_MS) return outOfTime();
      stopped = LEFT.frame;
      details.push(withHint(`hover scale: stopped before "${sel}" after judging ${judged} of ${targets.length} elements: ${noFrame(bound)}`, OWN_CLOCK));
    };
    // the step goes on after this one, but what its hover scales, itself or another element, isn't known
    const missed = (sel: string, why: string, err: unknown) => {
      details.push(`hover scale: "${sel}" not judged: ${why} (${firstLine(err)})`);
      left.push({ why, element: sel, inside: true }, { why, unknown: true });
    };
    let t = 0; // every way out of the loop but its end leaves element t unjudged
    for (; t < targets.length; t++) {
      if (Date.now() >= deadline) {
        outOfTime();
        break;
      }
      const sel = targetPaths[t]!;
      if (!parked && !(await parkBefore(`before "${sel}"`))) break;
      // The target in view first, so the parked readings and the hovered one share one scroll position (hover scrolls it
      // into view otherwise, between the two readings), then two frames and a settle.
      try {
        await targets[t]!.scrollIntoViewIfNeeded({ timeout: HOVER_MS });
      } catch (err) {
        missed(sel, `it couldn't be scrolled into view within ${HOVER_MS} ms`, err);
        parked = true;
        continue;
      }
      const forFrames = wait();
      if ((await answered(() => page.evaluate(frames), forFrames)) === LATE) {
        heldBefore(sel, forFrames);
        break;
      }
      await page.evaluate(settle);
      const forReadings = wait();
      const parkedReadings = await answered(() => page.evaluate(readings, { els: all, again: true }), forReadings);
      if (parkedReadings === LATE) {
        heldBefore(sel, forReadings);
        break;
      }
      const [first, before] = parkedReadings as [Reading, Reading];
      parked = false;
      try {
        await targets[t]!.hover({ timeout: HOVER_MS });
      } catch (err) {
        // A hover that opened something over the parking point (a modal) fails its hit-target check: that is the reason.
        if (!(await parkFree())) {
          await covered(`after "${sel}"`);
          break;
        }
        missed(sel, `it couldn't be hovered within ${HOVER_MS} ms`, err);
        continue;
      }
      await page.evaluate(settle);
      const [after] = await page.evaluate(readings, { els: all, again: false });
      // parked again before this hover is judged: a parking point the hover covered (it opened a modal) stops the step
      if (!(await parkBefore(`after "${sel}"`))) break;
      parked = true;
      await page.evaluate(settle);
      const [unhovered] = await page.evaluate(readings, { els: all, again: false });
      judged += 1;
      after!.forEach((a, i) => {
        const b = before![i];
        const f = first![i];
        const p = unhovered![i];
        if (a === null || b === null || b === undefined || p === null || p === undefined) return;
        if (differs(f, b)) {
          onItsOwn.add(i);
          return;
        }
        const grown = [a[0] - b[0] > GREW && a[0] - p[0] > GREW ? a[0] : 0, a[1] - b[1] > GREW && a[1] - p[1] > GREW ? a[1] : 0];
        const factor = Math.max(...grown);
        if (factor === 0) return;
        const prev = scaled.get(i);
        if (prev === undefined || factor > prev.factor) scaled.set(i, { factor, hovered: sel });
      });
    }
    if (stopped !== undefined) {
      const why = stopped;
      left.push(...targetPaths.slice(t).map((element) => ({ why, element, inside: true as const })), { why, unknown: true });
    }
    // an element that changed on its own is listed once, however many readings showed it (up to LISTED)
    const own = [...onItsOwn].sort((a, b) => a - b);
    for (const i of own.slice(0, LISTED)) {
      details.push(`hover scale: "${paths[i]!}" not judged: it changes scale on its own (between two parked readings with no hover between them)`);
    }
    if (own.length > LISTED) details.push(`hover scale: ${own.length - LISTED} more elements change scale on their own`);
    // an element that changed on its own is never a finding, even where an earlier hover judged it
    for (const i of onItsOwn) scaled.delete(i);
    return [...scaled.entries()].sort(([a], [b]) => a - b).map(([i, s]) => [paths[i]!, s.factor.toFixed(2), s.hovered]);
  } finally {
    await park.evaluate((el) => el.remove()).catch(() => undefined);
    for (const h of handles) await h.dispose().catch(() => undefined);
  }
}
