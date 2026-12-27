// What of a rendered page a reader can't get into view: the measurement behind the reflow check (WCAG 1.4.10, issue
// #125) and the text spacing check (WCAG 1.4.12, issue #126). It runs in the page through `page.evaluate(contentAt, chrome)`, which sends the function's source text, so
// contentAt uses nothing from outside its own body: no import, no helper of this module. It only measures; what fails is
// decided in reflow.ts and text-spacing.ts. The page may answer anything: readPageContent checks what came back.
import { z } from 'zod';

/** One text or control: what tells it apart at another width, where the page may order or render it differently. */
export interface ContentItem {
  id: string; // the element's id or test id ('' when it has none)
  kind: string; // a text's element; a control's role, or its element and input type
  name: string; // the text, or the control's accessible name ('' when it has none); its first 200 characters
  place: string; // its path in the page
  key: string; // its element's number in `Known`, and for a text `#` and a number of its own
}
/** A text or control that is there but not judged, and why. */
export interface UnsureItem extends ContentItem {
  why: Exclude<keyof Unjudged, 'shadow' | 'frame'>; // what those two hold isn't looked into, so it is no item
}
/**
 * An item an earlier measurement of the same page met (Known) that this one doesn't have, by its key. `lost`: it is
 * still in the page and it has no box, or sits in one that shows nothing; `hidden`: it has a box and is hidden another way
 * (visibility, opacity, aria-hidden); `removed`: it isn't in the page, or is a text that was emptied.
 */
export interface MissingItem {
  key: string;
  element: string; // with `lost`, the outermost element that has no box, or the box that shows nothing; '' with `removed`
  how: 'lost' | 'hidden' | 'removed';
}
/**
 * The controls and the texts that were met, each by its own node, and the elements of those texts, for a second measurement
 * of the same page: the page may order them anew. `item`: it was judged, so the second one accounts for it.
 * It lives in the page and only the kit holds it (a JSHandle), so no style sheet or script of the page can see it.
 */
export type Known = Map<Node, { key: string; item: boolean }>;
/** One text or control that is cut off, and the element to name for it. */
export interface CutItem extends ContentItem {
  element: string; // the outermost element that runs past the edge which cuts it (a tag + :nth-of-type path)
  by: number; // CSS px, rounded
  gone: boolean; // nothing of it is in view, nor can be scrolled into it; else a part is
}
/** Elements that hold content contentAt doesn't judge, by kind. The unit's detail says so (lookedPast). */
export interface Unjudged {
  shadow: number; // an open shadow root, not looked into
  shape: number; // a clip-path or a mask: what it holds is neither cut nor whole
  frame: number; // an embedded page, not looked into
  blank: number; // a text cut by no more than the blank after its last letter, whose place isn't known (lettersBox)
  bound: number; // the same where how large the blank is drawn isn't known either (Turn), whatever the loss
  margin: number; // a text or control that goes past a box with an overflow-clip-margin, which may show it
  spacing: number; // a text cut along its lines whose letter spacing is no one length (`calc(1px + 10%)`): so its blank isn't known
  end: number; // a text or control that layout containment may put past the end of a scrolling, where that end isn't known (FAR, Turn)
  edge: number; // a text or control before what shows of a region or page that was scrolled from a start that isn't known (startOf), or cut by a box that may not hold it (holderOf)
}
/** What contentAt takes only so many of, on one page. */
export const BUDGETS = ['elements', 'text nodes', 'lines of text', 'words in text that keeps its spaces', 'texts and controls'] as const;
export interface PageContent {
  /**
   * What makes the page scroll sideways, and by how many CSS px (rounded): each outermost element past its right edge, an
   * element inside it only when it goes farther, and `html` for what is left when no element goes as far as the page.
   */
  scrolls: { element: string; by: number }[];
  cut: CutItem[];
  whole: ContentItem[]; // what is entirely in view, or can be scrolled into it
  unsure: UnsureItem[]; // what is there and can't be judged; `unjudged` counts what makes it so
  missing: MissingItem[]; // only when contentAt was given what an earlier measurement knew
  unjudged: Unjudged;
  rtl: boolean; // the page runs right to left: then its left edge isn't the one no scrolling passes, and nothing here holds
  incomplete: { what: (typeof BUDGETS)[number]; most: number } | null; // the bound the walk stopped at; the rest is then empty
}

const text = (most: number) => z.string().max(most);
const px = z.number().int().positive(); // a loss counts from more than half a pixel on, and is rounded
const MOST = 20_000; // elements in <body>, text nodes, and texts and controls: contentAt's own bounds (it can't read this one)
const ITEMS = 2 * MOST + 1; // the most it can meet, where a shape holds them: each text node, and as controls each element and <body>
const count = (most = MOST) => z.number().int().min(0).max(most);
const ITEM = { id: text(200), kind: text(200), name: text(200), place: text(10_000), key: z.string().regex(/^\d{1,6}(#\d{1,6})?$/) };
const OWN = ['blank', 'bound', 'margin', 'spacing', 'end', 'edge'] as const satisfies UnsureItem['why'][]; // counted by text and control, a shape by itself
// shape alone here; what one list says about another is checked in `impossible`
const CONTENT = z.strictObject({
  scrolls: z.array(z.strictObject({ element: text(10_000), by: px })).max(MOST + 2), // <body> and `html` too
  cut: z.array(z.strictObject({ ...ITEM, element: text(10_000), by: px, gone: z.boolean() })).max(MOST),
  whole: z.array(z.strictObject(ITEM)).max(MOST),
  unsure: z.array(z.strictObject({ ...ITEM, why: z.enum(['shape', ...OWN]) })).max(ITEMS),
  missing: z.array(z.strictObject({ key: ITEM.key, element: text(10_000), how: z.enum(['lost', 'hidden', 'removed']) })).max(ITEMS),
  unjudged: z.strictObject({ shadow: count(MOST + 1), shape: count(MOST + 2), frame: count(), blank: count(), bound: count(), margin: count(), spacing: count(), end: count(), edge: count() }),
  rtl: z.boolean(),
  incomplete: z.strictObject({ what: z.enum(BUDGETS), most: px }).nullable(),
}) satisfies z.ZodType<PageContent>;

/** The check that asks for a measurement, in its errors. */
type Check = 'reflow' | 'text spacing';

/** What is right in each part and can't be true together, with where it is: contentAt gives one verdict on an item. */
function impossible(c: PageContent): string | null {
  const unsure = (why: UnsureItem['why']) => c.unsure.filter((u) => u.why === why).length;
  const shaped = unsure('shape'); // the walk counts these in no bound but those of elements and text nodes
  if (c.cut.length + c.whole.length + c.unsure.length - shaped > MOST) return `whole: more than ${MOST} texts and controls with those cut off or not judged`;
  const seen = { place: new Set<string>(), key: new Set<string>(), element: new Set<string>() };
  const twice = (list: string, items: readonly object[], fields: (keyof typeof seen)[]): string | null => {
    for (const [i, item] of items.entries()) {
      for (const field of fields) {
        const value = (item as Record<typeof field, string>)[field];
        if (seen[field].has(value)) return `${list}.${i}.${field}: it was given before`;
        seen[field].add(value);
      }
    }
    return null;
  };
  const counts = (): string | null => {
    for (const why of OWN) if (c.unjudged[why] !== unsure(why)) return `unjudged.${why}: ${c.unjudged[why]}, not the ${unsure(why)} in unsure`;
    return c.unjudged.shape > shaped || (shaped > 0 && c.unjudged.shape === 0) ? `unjudged.shape: ${c.unjudged.shape}, with ${shaped} in unsure` : null;
  };
  return twice('scrolls', c.scrolls, ['element']) ?? twice('cut', c.cut, ['place', 'key']) ?? twice('whole', c.whole, ['place', 'key'])
    ?? twice('unsure', c.unsure, ['place', 'key']) ?? twice('missing', c.missing, ['key']) ?? counts();
}

/** The error for an answer of the page that is no measurement. */
export const refused = (check: Check, wrong: string) => new Error(`the page's answer to the ${check} measurement can't be read, so nothing was checked: ${wrong}`);
export const unreadable = (check: Check, { issues: [issue] }: z.ZodError) => refused(check, `${issue!.path.join('.')}: ${issue!.message}`);

/** What `contentAt` answered, checked before anything is decided on it; throws when it is no whole measurement. `check` names the check that asks. */
export function readPageContent(answer: unknown, check: Check): PageContent {
  const read = CONTENT.safeParse(answer);
  if (!read.success) throw unreadable(check, read.error);
  const wrong = impossible(read.data);
  if (wrong !== null) throw refused(check, wrong);
  // the attribute is checked when the page is opened; this is what its style sheets make of it, at each measurement
  if (read.data.rtl) throw new Error('the page runs right to left by its CSS (direction: rtl on <html> or <body>), not left to right as its dir attribute says, so nothing was checked; set the direction with the dir attribute');
  const over = read.data.incomplete;
  if (over !== null) throw new Error(`the page has more than ${over.most} ${over.what}, more than the ${check} check measures, so nothing was checked`);
  return read.data;
}

/** The path of the item's element: a text's place ends in its number there. */
export const elementOf = (i: ContentItem) => i.place.replace(/#\d+$/, '');
/** The number of the item's element, the same in every measurement that was given the same Known. */
export const numberOf = (i: { key: string }) => i.key.replace(/#\d+$/, '');

const KINDS: Record<keyof Unjudged, string> = {
  shadow: 'content in a shadow root', shape: 'content under a clip-path or a mask', frame: 'content in a frame',
  blank: 'text in a mirrored, turned or vertical box, cut off by no more than its letter spacing',
  bound: 'letter-spaced text cut off in a box that is turned in three dimensions, or zoomed and mirrored, turned or vertical',
  margin: "content in a box with an overflow-clip-margin, whose clip edge can't be told",
  spacing: "text cut off along its lines whose letter-spacing can't be told",
  end: "content that runs out of a box with layout containment, where how far a region or the page scrolls to it can't be told",
  edge: "content that a script scrolled out of view, or in an absolute box that a box around it may or may not hold, where what cuts it off can't be told",
};
/** What contentAt didn't judge on this page, a phrase for each kind. */
export const lookedPast = (u: Unjudged): string[] =>
  (Object.keys(KINDS) as (keyof Unjudged)[]).filter((k) => u[k] > 0).map((k) => `${KINDS[k]} (${u[k]} on this page)`);

/**
 * Judges each text, each field and each control that draws no text (an icon button) of the page, a control by its box: `cut`
 * when a box that hides its overflow, or a side of the page no scrolling passes, takes some of it away; else `whole`. Left
 * out, as hidden on purpose: what isn't rendered or visible, what is fully transparent (`opacity: 0`, a closed overlay),
 * `inert` and `aria-hidden="true"` subtrees, and what sits in a box of at most 1 px (visually hidden text, a collapsed
 * panel). A region that scrolls counts by its own box, since its content can be scrolled into it. `chrome` selects a
 * gallery's own markup, left out too (Storybook's `.sb-wrapper` panels). `known` is what an earlier measurement of the page
 * met: a map of the page's own, given to both. `first`: this is that measurement, which fills it anew; any other only reads it.
 *
 * One tolerance for every edge, the page's scrolling included: a loss counts when it is more than half a pixel, as the
 * browser rounds what a page scrolls. Across its lines (up and down, but for vertical writing) a text counts from a quarter
 * of its font size: a line's box is taller than its letters. The blank at the end of a text's lines is no part of it (lettersBox); where the browser put that blank
 * can't be told of a text that is mirrored, turned or runs down, and a loss no larger than it is `unsure` there; any
 * loss is, where how large the blank is drawn can't be told either.
 */
export function contentAt({ chrome = null, known = new Map(), first = false }: { chrome?: string | null; known?: Known; first?: boolean }): PageContent {
  interface Box { left: number; top: number; right: number; bottom: number }
  type Side = keyof Box;
  const SLACK = 0.5;
  // The end of a scrolling is judged where it lies no farther than this from the window's start. getBoundingClientRect gives
  // positions in single precision: up to 2^20 px (1,048,576) in steps of 1/16 px or finer, a small part of the half px that is
  // no loss (SLACK). From there the steps double with the distance, to a whole px, which would be told as a loss. What is
  // `scrolled` counts: the browser takes it off a position that was rounded before. Else the end isn't known: null
  const FAR = 1_000_000;
  const near = (end: number, scrolled: number) => (Math.abs(end) + Math.abs(scrolled) <= FAR ? end : null);
  // the walk stops when one of them runs out: a page that is too large is an error, not a long wait or a pass
  const MOST: Record<(typeof BUDGETS)[number], number> = { elements: 20_000, 'text nodes': 20_000, 'lines of text': 50_000, 'words in text that keeps its spaces': 50_000, 'texts and controls': 20_000 };
  const used = { elements: 0, 'text nodes': 0, 'lines of text': 0, 'words in text that keeps its spaces': 0, 'texts and controls': 0 };
  let over: (typeof BUDGETS)[number] | null = null;
  const spend = (what: (typeof BUDGETS)[number], n = 1) => {
    used[what] += n;
    if (used[what] <= MOST[what]) return;
    over = what;
    throw new Error(what); // ends the walk; caught at its end
  };
  const SKIPPED = 'script, style, template, noscript, [inert], [aria-hidden="true" i]';
  const FRAME = 'iframe, frame, object, embed';
  const FIELD = 'input, select, textarea'; // judged by its box: its text is its value or its options
  const CONTROL = 'a[href], button, summary, [role="button"], [tabindex]';
  // The one way the walk reads a node of the page. What the page names stands in for a property of the same name: a form's
  // field for the form's (`<input name="scrollLeft">`), an image's or a form's name for the document's (`<form name="body">`),
  // and so does what a script defines on an element or in the class of its own element. The browser's own is on the prototype
  // of the interface that has it, `owner`
  const natives = new Map<object, Map<PropertyKey, PropertyDescriptor>>(); // each looked up once
  const native = <T extends Node, K extends keyof T>(owner: { prototype: T }, of: NoInfer<T>, name: K): T[K] => {
    let own = natives.get(owner);
    if (own === undefined) natives.set(owner, own = new Map());
    let property = own.get(name);
    if (property === undefined) own.set(name, property = Reflect.getOwnPropertyDescriptor(owner.prototype, name)!);
    return property.get === undefined ? property.value.bind(of) : property.get.call(of);
  };
  const html = native(Document, document, 'documentElement');
  const body = native(Document, document, 'body');
  const page = { width: native(Element, html, 'clientWidth') };
  const hides = (overflow: string) => overflow === 'hidden' || overflow === 'clip';
  const scrolls = (overflow: string) => overflow === 'auto' || overflow === 'scroll';
  // paint containment clips both axes, whatever the overflow; `content-visibility: auto` brings it along
  const paints = (style: CSSStyleDeclaration) => /paint|strict|content/.test(style.contain) || style.contentVisibility === 'auto';
  const contained = (style: CSSStyleDeclaration) => style.contain !== 'none' || style.contentVisibility !== 'visible' || style.containerType.includes('size');
  // every style that makes a box hold the absolute boxes in it, positioned or not, in some kind of box at least; `hint`: a
  // will-change that is no such style
  const mayHold = (style: CSSStyleDeclaration, hint = 'auto') => [style.transform, style.translate, style.rotate, style.scale, style.perspective, style.filter, style.backdropFilter, style.offsetPath, style.contain].some((value) => value !== 'none')
    || style.contentVisibility !== 'visible' || style.transformStyle !== 'flat' || (style.willChange !== 'auto' && style.willChange !== hint);
  // those that hold them without doubt, in these kinds of box, whatever the zoom: each pair is measured in page-walk.slow.test.ts
  const holds = (style: CSSStyleDeclaration) => /^(block|flow-root|inline-block|list-item|(inline-)?(flex|grid)|table|table-cell)$/.test(style.display)
    && ([style.transform, style.translate, style.rotate, style.scale, style.perspective, style.filter, style.backdropFilter].some((value) => value !== 'none')
      || /layout|paint|strict|content/.test(style.contain) || style.contentVisibility === 'auto' || style.transformStyle !== 'flat');
  const clean = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();
  // the page takes its overflow from <html>, or from <body> when <html> sets none (CSS Overflow, viewport propagation) and
  // neither has containment of any kind: then the body's overflow is its own, as any element's
  const htmlStyle = getComputedStyle(html);
  const bodyStyle = getComputedStyle(body);
  const fromBody = htmlStyle.overflowX === 'visible' && htmlStyle.overflowY === 'visible' && !contained(htmlStyle) && !contained(bodyStyle);
  const pageStyle = fromBody ? bodyStyle : htmlStyle;
  const idOf = (el: Element) => native(Element, el, 'id') || ['data-testid', 'data-test-id', 'data-test'].map((a) => native(Element, el, 'getAttribute')(a)).find((v) => v) || '';
  const kindOf = (el: Element) => clean(native(Element, el, 'getAttribute')('role')) || (el instanceof HTMLInputElement ? `input:${native(HTMLInputElement, el, 'type')}` : native(Element, el, 'localName'));
  // the elements that a <label> can name; any other has `labels` from the page alone
  const LABELLED = [HTMLButtonElement, HTMLInputElement, HTMLMeterElement, HTMLOutputElement, HTMLProgressElement, HTMLSelectElement, HTMLTextAreaElement] as unknown as (typeof HTMLInputElement)[];
  // the accessible name of a control that draws no text, from the usual places
  const nameOf = (el: Element): string => {
    const attribute = native(Element, el, 'getAttribute');
    const textOf = (of: Element | null) => (of === null ? null : native(Node, of, 'textContent'));
    const labelled = LABELLED.find((owner) => el instanceof owner);
    const labels = labelled === undefined ? [] : Array.from(native(labelled, el as HTMLInputElement, 'labels') ?? []);
    const from = [
      ...clean(attribute('aria-labelledby')).split(' ').map((id) => textOf(native(Document, document, 'getElementById')(id))), attribute('aria-label'),
      ...labels.map(textOf), ...Array.from(native(Element, el, 'querySelectorAll')('img[alt], [aria-label]')).map((i) => native(Element, i, 'getAttribute')('alt') ?? native(Element, i, 'getAttribute')('aria-label')),
      native(Element, el, 'matches')(FIELD) ? null : textOf(el), // a visually hidden text, an icon's <title>
      attribute('placeholder'), attribute('title'),
    ];
    return from.map(clean).find((s) => s !== '') ?? '';
  };
  const nth = new Map<Element, number>(); // counted once for all children of a parent, which may be thousands
  const pathOf = (el: Element): string => {
    const parts: string[] = [];
    for (let cur: Element | null = el; cur !== null && cur !== body; cur = native(Node, cur, 'parentElement')) {
      if (!nth.has(cur)) {
        const seen = new Map<string, number>();
        const parent = native(Node, cur, 'parentElement');
        for (const sib of parent === null ? [cur] : native(Element, parent, 'children')) {
          const kind = native(Element, sib, 'localName');
          seen.set(kind, (seen.get(kind) ?? 0) + 1);
          nth.set(sib, seen.get(kind)!);
        }
      }
      parts.unshift(`${native(Element, cur, 'localName')}:nth-of-type(${nth.get(cur)})`);
    }
    return ['body', ...parts].join(' > ');
  };
  const rectOf = (el: Element) => native(Element, el, 'getBoundingClientRect')();
  // the padding box, where an element clips, in the coordinates it is drawn in: a transform scales its borders too; `within`:
  // less its padding, the content box. Scroll bars take no place: Playwright starts headless Chromium with --hide-scrollbars
  const clipBox = (el: Element, within = false): Box => {
    const b = rectOf(el);
    const [width, height] = el instanceof HTMLElement ? [native(HTMLElement, el, 'offsetWidth'), native(HTMLElement, el, 'offsetHeight')] : [0, 0];
    if (width === 0 || height === 0) return b;
    const style = getComputedStyle(el);
    const [x, y] = [b.width / width, b.height / height];
    const edge = (border: string, padding: string) => parseFloat(border) + (within ? parseFloat(padding) : 0);
    return {
      left: b.left + edge(style.borderLeftWidth, style.paddingLeft) * x, top: b.top + edge(style.borderTopWidth, style.paddingTop) * y,
      right: b.right - edge(style.borderRightWidth, style.paddingRight) * x, bottom: b.bottom - edge(style.borderBottomWidth, style.paddingBottom) * y,
    };
  };
  const clips = (el: Element, display: string) => !(el === body && fromBody) && display !== 'inline' && display !== 'contents';
  const cuts = (el: Element, style: CSSStyleDeclaration) => clips(el, style.display) && (paints(style) || style.overflowX !== 'visible' || style.overflowY !== 'visible');
  const past = (box: Box, edge: Box): { side: Side; by: number }[] => [
    { side: 'left', by: edge.left - box.left }, { side: 'right', by: box.right - edge.right },
    { side: 'top', by: edge.top - box.top }, { side: 'bottom', by: box.bottom - edge.bottom },
  ];

  // the box of a text's lines, read once for each text; null when it draws none
  const boxes = new Map<Node, Box | null>();
  const drawnBox = (text: Node): Box | null => {
    const known = boxes.get(text);
    if (known !== undefined) return known;
    spend('text nodes');
    const box = boxOf(text, 0, native(Node, text, 'textContent')!.length, null, (lines) => spend('lines of text', lines));
    boxes.set(text, box);
    return box;
  };
  // the box around the lines of a part of a text, and around `box`; `count` is told how many there are
  const boxOf = (text: Node, from: number, to: number, box: Box | null, count?: (lines: number) => void): Box | null => {
    const range = native(Document, document, 'createRange')();
    range.setStart(text, from);
    range.setEnd(text, to);
    const lines = range.getClientRects();
    count?.(lines.length);
    for (const r of lines) {
      if (r.width === 0 || r.height === 0) continue;
      box = box === null ? { left: r.left, top: r.top, right: r.right, bottom: r.bottom }
        : { left: Math.min(box.left, r.left), top: Math.min(box.top, r.top), right: Math.max(box.right, r.right), bottom: Math.max(box.bottom, r.bottom) };
    }
    return box;
  };
  // how an element is drawn, from its own transform and zoom and those around it. `upright`: with its axes and their
  // directions as they are, moved and scaled at most; `plain`: at its own size too, moved at most; `zoomed`: by a CSS zoom;
  // `most`: how many times as large as its own px anything in it can be, by transforms alone, so without a zoom
  interface Turn { upright: boolean; plain: boolean; zoomed: boolean; most: number }
  const turns = new Map<Element, Turn>();
  const turnOf = (el: Element): Turn => {
    const known = turns.get(el);
    if (known !== undefined) return known;
    const parent = native(Node, el, 'parentElement');
    const around = parent === null ? { upright: true, plain: true, zoomed: false, most: 1 } : turnOf(parent);
    const style = getComputedStyle(el);
    let own = { upright: true, plain: el instanceof HTMLElement, most: 1 }; // an <svg> may draw what it holds at any size
    // a transform does nothing to an inline element, nor to one without a box
    if (!(el instanceof HTMLElement && (style.display === 'inline' || style.display === 'contents'))) {
      const [rotate, scale] = [style.rotate === 'none' ? '0deg' : style.rotate, style.scale === 'none' ? '1' : style.scale];
      const deep = rotate.includes(' ') || scale.split(' ').length > 2; // about another axis than the page's
      const m = deep ? null : new DOMMatrix(`rotate(${rotate}) scale(${scale.split(' ').join(', ')}) ${style.transform === 'none' ? '' : style.transform}`);
      if (m === null || !m.is2D) own = { upright: false, plain: false, most: Infinity };
      else {
        const [sum, det] = [m.a ** 2 + m.b ** 2 + m.c ** 2 + m.d ** 2, m.a * m.d - m.b * m.c];
        const upright = m.a > 0 && m.d > 0 && m.b === 0 && m.c === 0 && style.offsetPath === 'none';
        // a move towards the eye is told by a third length, and enlarges in a perspective
        own = { upright, plain: own.plain && upright && m.a === 1 && m.d === 1 && style.translate.split(' ').length < 3, most: Math.sqrt((sum + Math.sqrt(Math.max(0, sum ** 2 - 4 * det ** 2))) / 2) };
      }
    }
    const zoomed = around.zoomed || parseFloat(style.zoom) !== 1;
    const turn = { upright: around.upright && own.upright, plain: around.plain && own.plain && !zoomed, zoomed, most: around.most * own.most };
    turns.set(el, turn);
    return turn;
  };
  type Doubt = Record<Side, number> & { why: 'blank' | 'bound' | 'spacing' }; // how much of a loss at a side may be blank
  // the same without what shows nothing at a line's end: a space that is kept there (elsewhere the browser drops it), and
  // the letter spacing after the last letter, which Chromium draws at its right in both directions. What makes the page
  // scroll is told by drawnBox, since the browser scrolls to the blank too. Where the letter spacing's place isn't known
  // nothing is taken off, and `doubt` is the most of the box that it can be, at each side where it can be: without end under
  // a 3D transform or a zoom, where the spacing's px aren't those the box is measured in.
  const lettersBox = (text: Node, el: Element, style: CSSStyleDeclaration): { box: Box; doubt: Doubt | null } | null => {
    let box = drawnBox(text);
    if (box !== null && (style.whiteSpaceCollapse === 'preserve' || style.whiteSpaceCollapse === 'break-spaces')) {
      box = null;
      for (const word of native(Node, text, 'textContent')!.matchAll(/\S+/g)) {
        spend('words in text that keeps its spaces');
        box = boxOf(text, word.index, word.index + word[0].length, box);
      }
    }
    if (box === null) return null;
    const [turn, across] = [turnOf(el), style.writingMode === 'horizontal-tb'];
    if (style.letterSpacing !== 'normal' && Number.isNaN(parseFloat(style.letterSpacing))) { // calc(…)
      // any loss may be blank, but for the sides where the blank is known not to be
      const [none, any] = [0, Infinity];
      if (!turn.upright) return { box, doubt: { left: any, right: any, top: any, bottom: any, why: 'spacing' } };
      return { box, doubt: { left: none, right: across ? any : none, top: across ? none : any, bottom: across ? none : any, why: 'spacing' } };
    }
    const spacing = parseFloat(style.letterSpacing) * (style.letterSpacing.endsWith('%') ? parseFloat(style.fontSize) / 100 : 1);
    if (!(spacing > 0)) return { box, doubt: null };
    if (!turn.upright || !across) {
      const most = turn.zoomed ? Infinity : spacing * turn.most;
      return { box, doubt: { left: most, right: most, top: most, bottom: most, why: most === Infinity ? 'bound' : 'blank' } };
    }
    const width = el instanceof HTMLElement ? native(HTMLElement, el, 'offsetWidth') : 0;
    const scale = width > 0 ? rectOf(el).width / width : 1;
    return { box: { ...box, right: box.right - spacing * scale }, doubt: null };
  };

  type Own = Exclude<UnsureItem['why'], 'shape'>;
  type Verdict = { hidden: Element } | 'whole' | { unsure: Own } | Cut;
  type Cut = { by: number; side: Side; edge: Box; hider: Element | null; gone: boolean };
  // whether the box shows more, or less, than its padding box: Chromium reads the margin where `overflow: clip` or paint
  // containment alone does the clipping
  const hasMargin = (style: CSSStyleDeclaration, painted: boolean) => style.overflowClipMargin !== '0px'
    && (style.overflowX === 'clip' || style.overflowY === 'clip' || (painted && style.overflowX === 'visible' && style.overflowY === 'visible'));
  interface Slack { x: number; y: number } // the loss that doesn't count yet, on each axis
  // Walks from `start` through the boxes that can clip it: an absolutely placed element is clipped by its containing block
  // (offsetParent), a fixed one by the window alone. `whole`: `drawn` is the element's own box, which its own overflow
  // doesn't clip. A loss no larger than `may` be blank is no verdict.
  // Layout containment keeps what overflows a box out of every scrollable area, and nothing clips it: past the edge that
  // scrolling reaches it is lost. That edge is the page's own answer, a scrollWidth, which holds the box and not its overflow.
  const judge = (start: Element, drawn: Box, slack: Slack, whole: boolean, may: Doubt | null): Verdict => {
    const doubt = { left: 0, right: 0, top: 0, bottom: 0, ...may }; // none on an axis that scrolls: what counts there is the region's own box
    let doubted: Own | null = null;
    const box = { left: drawn.left, top: drawn.top, right: drawn.right, bottom: drawn.bottom };
    let found: Omit<Cut, 'gone'> | null = null;
    const seen = { ...box }; // what every edge so far leaves of it
    let gone = false;
    let held = false; // in a box with layout containment, inside the nearest region that scrolls sideways
    // the sides where the content runs out of such a box. What doesn't is in what a scrolling holds; what does is lost past its
    // end, and where that end isn't known it isn't `whole`: the text spacing can make it known, at a loss that was there before
    let free = { left: false, right: false };
    const leaves = (holder: Element) => past(box, rectOf(holder)).forEach(({ side, by }) => {
      if ((side === 'left' || side === 'right') && by > slack.x) free[side] = true;
    });
    // whether the box the walk is at is known to hold the content: not from one that only may (holderOf) up to the next that
    // holds what is in it either way, and is drawn plain: where a box that is turned or scaled clips isn't told for sure
    let placed = true;
    let within = false; // whether one of the boxes since then holds it, or truly may: will-change: opacity makes none do
    // whether such a box, or one around it, may have changed what is judged from there on, as one that scrolls the content does,
    // or one that hides what runs out of it, and so maybe all of it: then nothing farther out is told, not the page's edges either
    let swayed = false;
    let sticks = { x: false, y: false }; // whether it is in a sticky box, or is one, that keeps to a side of the window or region it scrolls in
    // The box that an absolute one is placed in. The browser's answer, the offsetParent, may be nearer: it stops at a box of
    // another zoom too, and at <body>, and from a box in the flow at a table and its cells. One that isn't positioned, and has no style
    // that can make it hold such a box, is passed over. One that has may hold it or not where that isn't measured (a transform
    // does nothing to an inline box, say): the walk goes on through it, and what the boxes from there on cut off is no verdict
    const holderOf = (el: HTMLElement): Element | null => {
      for (let at = el; ;) {
        const up = native(HTMLElement, at, 'offsetParent');
        if (!(up instanceof HTMLElement)) return up;
        const style = getComputedStyle(up);
        if (style.position !== 'static' || (native(Element, up, 'currentCSSZoom') === native(Element, at, 'currentCSSZoom') && !native(Element, up, 'matches')('body, table, td, th'))) return up;
        if (mayHold(style)) {
          placed = false; // the walk makes it so again at once where the box holds it for sure
          return up;
        }
        at = up;
      }
    };
    // how far from `edge` the true edge may be, for one that has sides alone: `out`, away from the content, and `back`. A loss
    // is what lies past the farthest it can be, and in view is what lies within the nearest: what may be parked fails nothing.
    // `sure`: whether the edge is known to be one for the content. One that only may be one may take all of it out of view
    const lose = (edge: Box, hider: Element | null, out = 0, back = 0, sure = placed && !swayed) => {
      if (sure || placed || within) {
        Object.assign(seen, { left: Math.max(seen.left, edge.left + back), right: Math.min(seen.right, edge.right - back), top: Math.max(seen.top, edge.top), bottom: Math.min(seen.bottom, edge.bottom) });
        gone ||= seen.right - seen.left <= slack.x || seen.bottom - seen.top <= slack.y;
      }
      for (const { side, by } of past(box, edge)) {
        if (by <= (side === 'left' || side === 'right' ? slack.x : slack.y) + out) continue;
        if (may !== null && by <= doubt[side] + SLACK + out) doubted ??= may.why;
        else if (!sure) doubted ??= 'edge';
        else if (found === null || (found.hider === hider && by > found.by)) found = { by, side, edge, hider };
      }
    };
    // where the scrolling of a region starts, from the edge of its own box there: 0, or less by what was scrolled. That is exact
    // where the region is drawn at its own size and not too far out (FAR). Elsewhere how large the scrolled px are drawn isn't
    // told exactly: then no loss is told there, and what lies before the part that shows isn't `whole` either. Nor is it for a
    // sticky box, which the scrolling back moves by less than it scrolls
    const startOf = (el: Element, scrolled: number, own: Box, at: Side): number => {
      if (near(own[at], scrolled) !== null && (scrolled === 0 || (turnOf(el).plain && !sticks[at === 'left' || at === 'right' ? 'x' : 'y']))) return -Math.abs(scrolled);
      unknown(own, at);
      return -Infinity;
    };
    const unknown = (shows: Box, at: Side) => {
      if (past(box, shows).some(({ side, by }) => side === at && by > (at === 'left' || at === 'right' ? slack.x : slack.y))) doubted ??= 'edge';
    };
    let fixed = false;
    for (let el: Element | null = start; el !== null && el !== html; ) {
      const style = getComputedStyle(el);
      const painted = paints(style);
      if (!placed) {
        const holder = (style.position !== 'static' && style.display !== 'contents') || holds(style);
        if (holder && turnOf(el).plain) [placed, within] = [true, false];
        else if (holder || mayHold(style, 'opacity')) within = true;
      }
      const rows = /^table-(row|header|footer)/.test(style.display); // they scroll nothing, whatever their style says
      if (cuts(el, style)) {
        if (within) swayed = true;
        const own = clipBox(el);
        if (hasMargin(style, painted)) {
          // it may show more than it holds, but nothing less than its padding box, or its content box where the margin is of
          // that: what is inside is in view, and where the box clips what goes farther can't be told
          const inner = style.overflowClipMargin.includes('content-box') ? clipBox(el, true) : own;
          const [x, y] = [painted || hides(style.overflowX), painted || hides(style.overflowY)];
          const beyond = past(box, inner).some(({ side, by }) => (side === 'left' || side === 'right' ? x && by > slack.x : y && by > slack.y));
          if (beyond && !(whole && el === start)) doubted ??= 'margin';
        } else if ((hides(style.overflowX) && own.right - own.left <= 1) || (hides(style.overflowY) && own.bottom - own.top <= 1)) {
          if (placed && !swayed) return { hidden: el };
          doubted ??= 'edge';
          swayed = true;
        } else if (!(whole && el === start)) {
          // an axis that scrolls brings its content into the region's own box, but for what lies before its scrolling
          // starts: at the left and the top, or at the far side in a region that runs the other way
          const flows = (reversed: string) => style.display.endsWith('flex') && style.flexDirection === reversed;
          if (!placed && (scrolls(style.overflowX) || scrolls(style.overflowY))) { // the content may not be what it scrolls
            doubted ??= 'edge';
            swayed = true;
          }
          if (scrolls(style.overflowX)) {
            const fromRight = (style.direction === 'rtl') !== flows('row-reverse');
            const [scrolled, wide] = [native(Element, el, 'scrollLeft'), native(Element, el, 'scrollWidth')];
            const origin = startOf(el, scrolled, own, fromRight ? 'right' : 'left');
            lose({ left: fromRight ? -Infinity : own.left + origin, right: fromRight ? own.right - origin : Infinity, top: -Infinity, bottom: Infinity }, el);
            if (held) {
              // Exact where the region is drawn at its own size alone: how the browser rounds in one that isn't is not worked out.
              // Some boxes tell no size (a <ruby>)
              const exact = native(Element, el, 'clientWidth') > 0 && !rows && turnOf(el).plain;
              const end = exact ? near(fromRight ? own.right - scrolled - wide : own.left - scrolled + wide, scrolled) : null;
              // A scrollWidth is a whole number: the true end is within half a px of it. The region scrolls by whole px, as many as
              // the scrollWidth less its own width, rounded too: so it shows as much past that end as it is wider than its rounded
              // width, half a px at most, or as much less, and from the right one px less again. The start is the edge above
              if (end !== null) lose({ left: fromRight ? end : -Infinity, right: fromRight ? Infinity : end, top: -Infinity, bottom: Infinity }, el, 0.5, 1.5);
              else if (free[fromRight ? 'left' : 'right']) doubted ??= 'end';
            }
            held = false; // from here on it is the region's own box
            free = { left: false, right: false };
            for (const b of [box, seen]) Object.assign(b, { left: own.left, right: own.right });
            Object.assign(doubt, { left: 0, right: 0 });
          }
          if (scrolls(style.overflowY)) {
            const fromBottom = flows('column-reverse');
            const origin = startOf(el, native(Element, el, 'scrollTop'), own, fromBottom ? 'bottom' : 'top');
            lose({ left: -Infinity, right: Infinity, top: fromBottom ? -Infinity : own.top + origin, bottom: fromBottom ? own.bottom - origin : Infinity }, el);
            for (const b of [box, seen]) Object.assign(b, { top: own.top, bottom: own.bottom });
            Object.assign(doubt, { top: 0, bottom: 0 });
          }
          const x = painted || hides(style.overflowX) ? own : { left: -Infinity, right: Infinity };
          const y = painted || hides(style.overflowY) ? own : { top: -Infinity, bottom: Infinity };
          lose({ left: x.left, right: x.right, top: y.top, bottom: y.bottom }, el);
        }
      }
      // a sticky box keeps to the nearest box around it that can scroll, by a script alone too
      if (placed && !rows && clips(el, style.display) && /hidden|auto|scroll/.test(style.overflowX)) sticks = { x: false, y: false };
      if (style.position === 'sticky') sticks = { x: sticks.x || style.left !== 'auto' || style.right !== 'auto', y: sticks.y || style.top !== 'auto' || style.bottom !== 'auto' };
      if (style.position === 'fixed') {
        fixed = true;
        break;
      }
      // its own box isn't its overflow: a control's, or that of a region, which scrolls what it holds
      if (style.contain.includes('layout') && !(whole && el === start) && !scrolls(style.overflowX)) {
        held = true;
        leaves(el);
      }
      el = style.position === 'absolute' && el instanceof HTMLElement ? holderOf(el) : native(Node, el, 'parentElement');
    }
    // the page itself, by its sides alone: nothing scrolls past where it starts, nor past the end edge when it hides its
    // overflow or the content is fixed. What is higher than the window is a matter of the window's height, not its width.
    // Its scrollWidth is rounded too, by half a px at most, which SLACK takes
    const ends = fixed || hides(pageStyle.overflowX) || paints(htmlStyle);
    if (htmlStyle.contain.includes('layout')) {
      held = true;
      leaves(html);
    }
    // a page's own `var scrollX` replaces the window's. No such element, in a page without a doctype whose <body> may scroll
    // too: how far it is scrolled isn't told
    const scroller = native(Document, document, 'scrollingElement');
    const scrolled = scroller === null ? null : native(Element, scroller, 'scrollLeft');
    const reach = held && scrolled !== null ? near(native(Element, html, 'scrollWidth') - scrolled, scrolled) : null;
    if (!ends && reach === null && free.right) doubted ??= 'end';
    // scrolling back brings in what a script has scrolled away, but nothing in a page that hides its overflow, and a fixed box
    // doesn't move. How far it moves a sticky one isn't told. A page that runs from right to left by its writing mode is scrolled
    // by a negative number
    const begins = fixed || scrolled === 0 || hides(pageStyle.overflowX) ? 0 : sticks.x || scrolled === null ? null : near(-Math.abs(scrolled), 0);
    if (begins === null) unknown({ left: 0, right: Infinity, top: -Infinity, bottom: Infinity }, 'left');
    // these edges are the page's, whatever box holds the content
    lose({ left: begins ?? -Infinity, right: ends ? page.width : reach ?? Infinity, top: -Infinity, bottom: Infinity }, null, 0, 0, !swayed);
    if (found === null) return doubted === null ? 'whole' : { unsure: doubted };
    return { ...(found as Cut), gone };
  };
  // the outermost element between the content and what cuts it that itself runs past that edge
  const culprit = (start: Element, v: Cut): Element => {
    let out = start;
    for (let el: Element | null = start; el !== null && el !== v.hider && el !== html; el = native(Node, el, 'parentElement')) {
      if (past(rectOf(el), v.edge).some((p) => p.side === v.side && p.by > SLACK)) out = el;
    }
    return out;
  };

  const none = (): PageContent => ({ scrolls: [], cut: [], whole: [], unsure: [], missing: [], unjudged: { shadow: 0, shape: 0, frame: 0, blank: 0, bound: 0, margin: 0, spacing: 0, end: 0, edge: 0 }, rtl: htmlStyle.direction === 'rtl' || bodyStyle.direction === 'rtl', incomplete: null });
  const out = none();
  const cutsShape = (style: CSSStyleDeclaration) => style.clipPath !== 'none' || style.maskImage !== 'none';
  const shaped = new Set<Element>(); // with a clip-path or a mask, around content that is therefore not judged
  const met = new Map<string, Element | null>(); // the keys of this measurement's items; with the box that shows nothing of one
  if (first) known.clear();
  const before = known.size;
  const fresh: Known = first ? known : new Map(); // what an earlier measurement didn't meet gets a number after the last
  // `node`: the element, for a control, or a text of it
  const knownAs = (node: Node, el: Element): { key: string; item: boolean } => {
    const had = known.get(node) ?? fresh.get(node);
    if (had !== undefined) return had;
    const of = node === el ? '' : `${knownAs(el, el).key}#`;
    const as = { key: `${of}${before + fresh.size}`, item: false };
    fresh.set(node, as);
    return as;
  };
  // `shape`: the outermost such element the item is in; `node`: the element, for a control, or a text of it. False
  // when the item is hidden on purpose, or not judged for its shape
  const add = (el: Element, shape: Element | null, box: Box, slack: Slack, node: Node, what: Omit<ContentItem, 'id' | 'key'>, whole = false, may: Doubt | null = null): boolean => {
    const as = knownAs(node, el);
    const v = judge(el, box, slack, whole, may);
    const { key } = as;
    const hidden = typeof v === 'object' && 'hidden' in v;
    met.set(key, hidden ? v.hidden : null);
    if (hidden) return false;
    if (first) as.item = true;
    const item = { ...what, key, id: idOf(el).slice(0, 200), kind: what.kind.slice(0, 200), name: what.name.slice(0, 200) };
    if (shape !== null) {
      shaped.add(shape);
      out.unsure.push({ ...item, why: 'shape' });
      return false;
    }
    spend('texts and controls');
    if (v === 'whole') out.whole.push(item);
    else if ('unsure' in v) {
      out.unjudged[v.unsure] += 1;
      out.unsure.push({ ...item, why: v.unsure });
    }
    else out.cut.push({ ...item, element: pathOf(culprit(el, v)), by: Math.round(v.by), gone: v.gone });
    return true;
  };
  // whether a text of the element, or inside it, was judged
  const visit = (el: Element, around: Element | null): boolean => {
    const matches = native(Element, el, 'matches');
    if (matches(SKIPPED) || (chrome !== null && matches(chrome))) return false;
    const style = getComputedStyle(el);
    // an element with `display: contents` has no box, so checkVisibility calls it hidden; what it holds is drawn
    if (style.display !== 'contents' && !native(Element, el, 'checkVisibility')({ opacityProperty: true })) return false;
    if (native(Element, el, 'shadowRoot') !== null) out.unjudged.shadow += 1;
    const visible = style.visibility === 'visible';
    if (visible && matches(FRAME)) {
      const b = rectOf(el);
      if (b.width > 1 && b.height > 1) out.unjudged.frame += 1;
      return false; // what it holds is its fallback, not shown
    }
    const shape = around ?? (cutsShape(style) ? el : null);
    let drawsText = false;
    Array.from(native(Node, el, 'childNodes')).forEach((child, i) => {
      const type = native(Node, child, 'nodeType');
      const words = type === Node.TEXT_NODE ? clean(native(Node, child, 'textContent')) : '';
      if (type === Node.ELEMENT_NODE) drawsText = visit(child as Element, shape) || drawsText;
      else if (words !== '') {
        const letters = visible ? lettersBox(child, el, style) : null;
        const quarter = parseFloat(style.fontSize) / 4;
        const slack = style.writingMode === 'horizontal-tb' ? { x: SLACK, y: quarter } : { x: quarter, y: SLACK };
        if (letters !== null) drawsText = add(el, shape, letters.box, slack, child, { kind: native(Element, el, 'localName'), name: words, place: `${pathOf(el)}#${i}` }, false, letters.doubt) || drawsText;
      }
    });
    // a control whose label is drawn is judged by that label; an icon's title or a visually hidden label is none
    if (visible && (matches(FIELD) || (matches(CONTROL) && !drawsText))) {
      const b = rectOf(el);
      if (b.width > 0 && b.height > 0) add(el, shape, b, { x: SLACK, y: SLACK }, el, { kind: kindOf(el), name: nameOf(el), place: pathOf(el) }, true);
    } else if (visible && known.has(el)) met.set(known.get(el)!.key, null); // a control that is judged by its label now
    return drawsText;
  };
  // the outermost element around `el`, itself included, that has no box
  const boxless = (el: Element): Element => {
    let top = el;
    for (let cur: Element | null = el; cur !== null && cur !== body && native(Element, cur, 'getClientRects')().length === 0; cur = native(Node, cur, 'parentElement')) {
      if (getComputedStyle(cur).display !== 'contents') top = cur;
    }
    return top;
  };
  // what became of an item of an earlier measurement that this one has no verdict on
  const fate = (node: Node, key: string): Omit<MissingItem, 'key'> => {
    const el = native(Node, node, 'nodeType') === Node.ELEMENT_NODE ? (node as Element) : native(Node, node, 'parentElement');
    if (!native(Node, node, 'isConnected') || el === null || (node !== el && clean(native(Node, node, 'textContent')) === '')) return { element: '', how: 'removed' };
    const box = met.get(key) ?? null; // it was met, and nothing of it shows there
    if (box !== null) return { element: pathOf(box), how: 'lost' };
    const b = node === el ? rectOf(el) : drawnBox(node);
    return b === null || b.right === b.left || b.bottom === b.top ? { element: pathOf(boxless(el)), how: 'lost' } : { element: pathOf(el), how: 'hidden' };
  };
  try {
    spend('elements', native(Element, body, 'getElementsByTagName')('*').length);
    visit(body, cutsShape(htmlStyle) ? html : null);
    out.unjudged.shape = shaped.size;
    for (const [node, { key, item }] of known) if (item && met.get(key) !== null) out.missing.push({ key, ...fate(node, key) });

    const by = native(Element, html, 'scrollWidth') - page.width;
    if (by > SLACK && !hides(pageStyle.overflowX)) {
      let farthest = 0;
      // `beyond`: how far the elements around this one already go
      const widest = (el: Element, beyond: number): void => {
        const style = getComputedStyle(el);
        if (style.display === 'none' || style.position === 'fixed') return; // a fixed element never makes the page scroll
        const open = !clips(el, style.display) || (style.overflowX === 'visible' && !paints(style));
        const texts = open ? Array.from(native(Node, el, 'childNodes')).filter((n) => native(Node, n, 'nodeType') === Node.TEXT_NODE).map(drawnBox) : [];
        const own = Math.max(...[rectOf(el), ...texts].map((b) => (b === null || b.right === b.left ? 0 : b.right - page.width)));
        const further = own > beyond + SLACK;
        if (further) out.scrolls.push({ element: pathOf(el), by: Math.round(own) });
        farthest = Math.max(farthest, own);
        if (open) for (const child of native(Element, el, 'children')) widest(child, further ? own : beyond);
      };
      widest(body, 0);
      if (by - farthest > SLACK) out.scrolls.push({ element: 'html', by });
    }
  } catch (err) {
    if (over === null) throw err;
    return { ...none(), incomplete: { what: over, most: MOST[over] } };
  }
  return out;
}
