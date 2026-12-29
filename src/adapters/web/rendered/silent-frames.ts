// The frames axe can't be run in (issue #354). axe waits for a timer of 0 ms after each of its rules, and @axe-core/playwright
// runs it inside every frame of the page a screen reader can reach. In a frame that runs no scripts (`sandbox` without
// `allow-scripts`, an ordinary embed), or whose own page holds its timers back, that timer never comes, and nothing ends axe's
// wait: neither its `frameWaitTime` nor `iframes: false`. So such a frame is found before axe starts, and left out by `exclude`.
import type { Frame, Page } from '@playwright/test';
import { answered, LATE, LEAST_MS } from './page-clock.js';

export interface SilentFrame {
  frame: string; // the path of its element from body, with ` >>> ` into a frame and ` >> ` into a shadow root
  noTimerWithin?: number; // the ms it was given for a timer; absent: it runs no scripts, which no wait has to show
  selectors: string[][]; // for axe: one list for each frame on the way, and in it one selector for each shadow tree
}

const UNLOADED_MS = 1000; // as long as @axe-core/playwright itself waits for a frame that gives no answer at all

/**
 * In the page: where the frame of `frame` is, or null when axe never enters it, so that it has nothing to lose and costs no
 * wait. That is axe's own question, whether a screen reader reaches it, through open shadow roots alone. A frame that is
 * taken for reachable and is not is only named for nothing; the other way round axe would hang in it.
 */
function placeOf(frame: Element): { selectors: string[]; name: string } | null {
  // read from the prototypes: a form's field stands in for the form's property of its name (`<input name="parentElement">`)
  const read = <T extends Node, K extends keyof T>(owner: { prototype: T }, of: NoInfer<T>, name: K): T[K] => {
    const property: PropertyDescriptor = Reflect.getOwnPropertyDescriptor(owner.prototype, name)!;
    return property.get === undefined ? property.value.bind(of) : property.get.call(of);
  };
  const kind = (el: Element) => read(Element, el, 'localName');
  const space = (el: Element) => read(Element, el, 'namespaceURI');
  const parentOf = (el: Element) => read(Node, el, 'parentElement');
  const before = (el: Element) => read(Element, el, 'previousElementSibling');
  const attribute = (el: Element, name: string) => read(Element, el, 'getAttribute')(name);
  const rootOf = (el: Element) => read(Node, el, 'getRootNode')();
  const isFirst = (el: Element): boolean => {
    for (let s = before(el); s !== null; s = before(s)) if (kind(s) === kind(el)) return false;
    return true;
  };

  if (!['iframe', 'frame'].includes(kind(frame)) || ['hidden', 'collapse'].includes(getComputedStyle(frame).visibility)) return null;
  for (let el: Element | null = frame; el !== null;) { // the tree as it is shown: a slotted element is where its slot is
    const style = getComputedStyle(el);
    if (style.display === 'none' || (el !== frame && style.contentVisibility === 'hidden')) return null;
    if (attribute(el, 'aria-hidden')?.trim().toLowerCase() === 'true' || attribute(el, 'inert') !== null) return null;
    const parent = parentOf(el);
    const slot: Element | null = read(Element, el, 'assignedSlot');
    if (parent !== null) {
      if (kind(parent) === 'details' && attribute(parent, 'open') === null && !(kind(el) === 'summary' && isFirst(el))) return null;
      if (slot === null && read(Element, parent, 'shadowRoot') !== null) return null;
    }
    const root = rootOf(el);
    el = slot ?? parent ?? (root instanceof ShadowRoot ? root.host : null);
  }

  const selectors: string[] = [];
  const names: string[] = [];
  for (let el: Element | null = frame; el !== null;) { // one tree at a time, from the frame's own up to the document's
    const root = rootOf(el);
    const inShadow = root instanceof ShadowRoot;
    if (inShadow && root.mode === 'closed') return null;
    const path: string[] = [];
    const name: string[] = [];
    for (let at: Element | null = el; at !== null; at = parentOf(at)) {
      let n = 1;
      for (let s = before(at); s !== null; s = before(s)) if (kind(s) === kind(at) && space(s) === space(at)) n += 1;
      const top = parentOf(at) === null;
      const step = `${CSS.escape(kind(at))}:nth-of-type(${n})`;
      // the path begins at the top of its tree, or it would fit a frame farther down as well, and leave that out unsaid
      path.unshift(top ? `${step}:not(* > *)` : step);
      if (inShadow || !top) name.unshift(kind(at) === 'body' ? 'body' : `${kind(at)}:nth-of-type(${n})`);
    }
    selectors.unshift(path.join(' > '));
    names.unshift(name.join(' > '));
    el = inShadow ? root.host : null;
  }
  return { selectors, name: names.join(' >> ') };
}

/** In the frame: true where it runs no scripts, false once a timer of 0 ms has called back. */
function scriptless(): true | Promise<false> {
  // A page may have put its own matchMedia there, one that says yes to everything too. Where no script runs, none can.
  const says = (query: string) => {
    try {
      return window.matchMedia(query).matches;
    } catch {
      return false;
    }
  };
  if (says('(scripting: none)') && !says('not (scripting: none)')) return true;
  return new Promise((done) => { setTimeout(() => done(false), 0); });
}

/**
 * The outermost frames of the page in which axe would wait for good. They are asked for a timer at the same time, and `bound` is
 * the time for all of them together, or several that give none would use up the visit. What is inside one of them goes with it:
 * axe does not enter it, and given a selector into it, it would enter the outer one again. A frame that has not loaded (it is
 * lazy, or its server is silent) gives no answer of any kind; axe gives up on it by itself.
 */
export async function silentFrames(page: Page, bound: number): Promise<SilentFrame[]> {
  const end = Date.now() + bound;
  const inside = async (parent: Frame, names: string[], selectors: SilentFrame['selectors']): Promise<SilentFrame[]> => {
    const found = await Promise.all(parent.childFrames().map(async (frame): Promise<SilentFrame[]> => {
      try {
        const element = await frame.frameElement();
        const place = await element.evaluate(placeOf);
        if (place === null) return [];
        const here = { frame: [...names, place.name].join(' >>> '), selectors: [...selectors, place.selectors] };
        const loaded = frame.url() !== '';
        // no page of its own is there to hold a timer back, but a sandbox holds for the empty one too
        if (!loaded && !(await element.evaluate((el) => el instanceof HTMLIFrameElement && el.hasAttribute('sandbox') && !el.sandbox.contains('allow-scripts')))) return [];
        const left = Math.max(end - Date.now(), LEAST_MS);
        const within = loaded ? left : Math.min(left, UNLOADED_MS);
        const answer = await answered(() => frame.evaluate(scriptless), within);
        if (answer === LATE) return loaded ? [{ ...here, noTimerWithin: within }] : [];
        return answer ? [here] : await inside(frame, [...names, place.name], here.selectors);
      } catch {
        return []; // the frame went away, or went to another page: axe takes what it finds, as it does without this question
      }
    }));
    return found.flat();
  };
  return inside(page.mainFrame(), [], []);
}
