// The frames axe can't be run in (issue #354). axe waits for a timer of 0 ms after each of its rules, and @axe-core/playwright
// runs it inside every frame of the page a screen reader can reach. In a frame that runs no scripts (`sandbox` without
// `allow-scripts`, an ordinary embed), or whose own page holds its timers back, that timer never comes, and nothing ends axe's
// wait: neither its `frameWaitTime` nor `iframes: false`. So such a frame is found before axe starts, and left out by `exclude`.
import type { Frame, Page } from '@playwright/test';
import { answered, LATE } from './page-clock.js';

export interface SilentFrame {
  frame: string; // the path of its element from body, with ` >>> ` into a frame and ` >> ` into a shadow root
  noTimerWithin?: number; // the ms it was given for a timer
  noAnswerWithin?: number; // it, or a frame inside it, could not be read in these ms; without either: it runs no scripts
  selectors: string[][]; // for axe: one list for each frame on the way, and in it one selector for each shadow tree
}
/** `unread`: so many frames of the page itself could not be read. Nothing above them can be left out, so axe can't run. */
export interface SilentFrames { left: SilentFrame[]; unread: number }

const UNLOADED_MS = 1000; // as long as @axe-core/playwright itself waits for a frame that gives no answer at all
const ASKED_MS = 50; // a frame that works answers in a few ms; with less than this left it is not asked, and nothing is said of its timers

interface Place { selectors: string[]; name: string; sandboxed: boolean }

/**
 * In the page: where the frame of `frame` is, null when axe never enters it, so that it has nothing to lose and costs no wait,
 * or 'unfound' when its path does not lead to it alone. Whether axe enters is its own question, whether a screen reader reaches
 * the frame. Each reason for null here is a row of silent-frames.slow.test.ts, where axe runs without any exclusion. Both ways to
 * be wrong count: in a frame that is taken for hidden axe can hang, and one that is taken for reachable axe enters on the way to a
 * silent frame inside it that it is kept out of, and reports what it would never have read.
 */
function placeOf(frame: Element): Place | null | 'unfound' {
  // read from the prototypes: a form's field stands in for the form's property of its name (`<input name="parentElement">`)
  const read = <T extends Node, K extends keyof T>(owner: { prototype: T }, of: NoInfer<T>, name: K): T[K] => {
    const property: PropertyDescriptor = Reflect.getOwnPropertyDescriptor(owner.prototype, name)!;
    return property.get === undefined ? property.value.bind(of) : property.get.call(of);
  };
  const kind = (el: Element) => read(Node, el, 'nodeName').toLowerCase();
  const parentOf = (el: Element) => read(Node, el, 'parentElement');
  const before = (el: Element) => read(Element, el, 'previousElementSibling');
  const attribute = (el: Element, name: string) => read(Element, el, 'getAttribute')(name);
  const shadowOf = (el: Element) => { const root = read(Node, el, 'getRootNode')(); return root instanceof ShadowRoot ? root : null; };

  if (!['iframe', 'frame'].includes(kind(frame)) || ['hidden', 'collapse'].includes(getComputedStyle(frame).visibility)) return null;
  // The tree as axe reads it: a slotted element is where its slot is, and the slots themselves are not there. What is set on a
  // slot, or a closed <details> around the slot of its summary, hides nothing from axe, whatever the browser shows.
  const flat = (el: Element): Element[] => { // the element, or what a slot stands for: its assigned nodes, or its own content
    if (!(el instanceof HTMLSlotElement)) return [el];
    const assigned = read(HTMLSlotElement, el, 'assignedNodes')();
    return assigned.length === 0 ? inTree(el) : assigned.flatMap((n) => (n instanceof Element ? flat(n) : []));
  };
  const inTree = (of: Element): Element[] => [...read(Element, of, 'children')].flatMap(flat);
  const way: Element[] = [];
  for (let el: Element | null = frame; el !== null;) {
    if (kind(el) !== 'slot') way.push(el);
    const parent = parentOf(el);
    const slot: Element | null = read(Element, el, 'assignedSlot');
    if (slot === null && parent !== null && read(Element, parent, 'shadowRoot') !== null) return null; // not slotted
    el = slot ?? parent ?? shadowOf(el)?.host ?? null;
  }
  const hidden = way.some((el, i) => {
    const style = getComputedStyle(el);
    const parent = way[i + 1];
    return style.display === 'none' || (el !== frame && style.contentVisibility === 'hidden')
      || attribute(el, 'aria-hidden')?.trim().toLowerCase() === 'true' || attribute(el, 'inert') !== null
      || (parent !== undefined && kind(parent) === 'details' && attribute(parent, 'open') === null && inTree(parent).find((e) => kind(e) === 'summary') !== el);
  });
  if (hidden) return null;

  const selectors: string[] = [];
  const names: string[] = [];
  for (let el: Element | null = frame; el !== null;) { // one tree at a time, from the frame's own up to the document's
    const shadow = shadowOf(el);
    if (shadow?.mode === 'closed') return null;
    const path: string[] = [];
    const name: string[] = [];
    for (let at: Element | null = el; at !== null; at = parentOf(at)) {
      let nth = 1;
      let ofKind = 1;
      for (let s = before(at); s !== null; s = before(s)) {
        nth += 1;
        if (kind(s) === kind(at)) ofKind += 1;
      }
      const top = parentOf(at) === null;
      // Positions alone: a name can need escaping, and one name can be of two namespaces. The path begins at the top of its
      // tree, or it would fit a frame farther down as well, and leave that out unsaid.
      path.unshift(`:nth-child(${nth})${top ? ':not(* > *)' : ''}`);
      if (shadow !== null || !top) name.unshift(kind(at) === 'body' ? 'body' : `${kind(at)}:nth-of-type(${ofKind})`);
    }
    const selector = path.join(' > ');
    const found = shadow === null ? read(Document, document, 'querySelectorAll')(selector) : read(DocumentFragment, shadow, 'querySelectorAll')(selector);
    if (found.length !== 1 || found[0] !== el) return 'unfound';
    selectors.unshift(selector);
    names.unshift(name.join(' > '));
    el = shadow?.host ?? null;
  }
  const sandbox = attribute(frame, 'sandbox');
  return { selectors, name: names.join(' >> '), sandboxed: sandbox !== null && !/allow-scripts/i.test(sandbox) };
}

/** In the frame: true where it runs no scripts, false once a timer of 0 ms has called back. */
function scriptless(): true | Promise<false> {
  const said = (): boolean => {
    try {
      // A page's own matchMedia can say anything, also yes to every query, so the HTML parser is asked too: it makes elements of
      // what is in a <noscript> only where no script runs. (The XML parser always does, so such a page is asked for a timer.)
      // Its answer is read in two ways, as a page can have its own querySelector as well.
      const says = (query: string) => window.matchMedia(query).matches;
      if (!says('(scripting: none)') || says('not (scripting: none)') || document.contentType !== 'text/html') return false;
      const probe = document.createElement('div');
      probe.innerHTML = '<noscript><p></p></noscript>';
      return probe.querySelector('p') !== null && probe.firstElementChild?.firstElementChild?.localName === 'p';
    } catch {
      return false;
    }
  };
  if (said()) return true;
  return new Promise((done) => { setTimeout(() => done(false), 0); });
}

/** What `ask` gives, asked once more where it fails before `end`: a frame that has gone to another page is asked there. */
const twice = async <T>(ask: () => Promise<T>, end: number): Promise<T> => {
  try {
    return await ask();
  } catch (err) {
    if (Date.now() >= end) throw err; // the visit has gone on without this answer
    return ask();
  }
};

/**
 * The outermost frames of the page in which axe would wait for good. They are all looked at at the same time, and `bound` is the
 * time for all of them together, or several that give no timer would use up the visit. When it is over nothing is started any
 * more, and no frame is taken for one that answers: a frame that could not be read is left out with the frame around it. What is
 * inside a frame that is left out goes with it: axe does not enter it, and given a selector into it, it would enter the outer
 * one again. A frame that has not loaded (it is lazy, or its server is silent) gives no answer of any kind; axe gives up on it
 * by itself.
 */
export async function silentFrames(page: Page, bound: number): Promise<SilentFrames> {
  const end = Date.now() + bound;
  const NONE: SilentFrames = { left: [], unread: 0 };
  const UNREAD: SilentFrames = { left: [], unread: 1 };

  const look = async (frame: Frame): Promise<Place | null | 'unfound' | typeof LATE> => {
    const time = end - Date.now();
    try {
      return time <= 0 ? LATE : await answered(() => twice(async () => {
        const element = await frame.frameElement();
        return Date.now() < end ? element.evaluate(placeOf) : LATE;
      }, end), time);
    } catch {
      return frame.isDetached() ? null : 'unfound'; // it went away, and axe does not see it; or the page broke what is read there
    }
  };
  const inside = async (parent: Frame, names: string[], selectors: SilentFrame['selectors']): Promise<SilentFrames> => {
    const found = await Promise.all(parent.childFrames().map(async (frame): Promise<SilentFrames> => {
      const place = await look(frame);
      if (place === LATE || place === 'unfound') return UNREAD;
      const loaded = frame.url() !== '';
      // no page of its own is there to hold a timer back, but a sandbox holds for the empty one too
      if (place === null || (!loaded && !place.sandboxed)) return NONE;
      const out = (why: Pick<SilentFrame, 'noTimerWithin' | 'noAnswerWithin'>): SilentFrames =>
        ({ left: [{ frame: [...names, place.name].join(' >>> '), ...why, selectors: [...selectors, place.selectors] }], unread: 0 });
      const left = end - Date.now();
      if (left < ASKED_MS) return out({ noAnswerWithin: bound });
      const within = loaded ? left : Math.min(left, UNLOADED_MS);
      let answer: Awaited<ReturnType<typeof scriptless>> | typeof LATE;
      try {
        answer = await answered(() => twice(() => frame.evaluate(scriptless), end), within);
      } catch {
        return frame.isDetached() ? NONE : out({ noAnswerWithin: bound });
      }
      if (answer === LATE) return loaded ? out({ noTimerWithin: within }) : within === UNLOADED_MS ? NONE : out({ noAnswerWithin: bound });
      if (answer) return out({});
      const inner = await inside(frame, [...names, place.name], [...selectors, place.selectors]);
      return inner.unread > 0 ? out({ noAnswerWithin: bound }) : inner;
    }));
    return { left: found.flatMap((f) => f.left), unread: found.reduce((sum, f) => sum + f.unread, 0) };
  };
  return inside(page.mainFrame(), [], []);
}
