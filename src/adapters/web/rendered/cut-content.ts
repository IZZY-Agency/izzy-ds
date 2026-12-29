// What of a rendered page a reader can't get into view: the measurement behind the reflow check (WCAG 1.4.10, issue
// #125) and the text spacing check (WCAG 1.4.12, issue #126). It runs in the page through `page.evaluate(contentAt, chrome)`, which sends the function's source text, so
// contentAt uses nothing from outside its own body: no import, no helper of this module. It only measures; what fails is
// decided in reflow.ts and text-spacing.ts. The page may answer anything: readPageContent checks what came back.
import { z } from 'zod';
import { UNJUDGED_MOST, type UnjudgedItem } from '../../../core/unjudged.js';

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
  gone: boolean; // nothing of it is in view, nor can be scrolled into it; else a part is, or may be where an edge isn't told exactly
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
  edge: number; // a text or control before what shows of a region or page that was scrolled from a start that isn't known (startOf), or cut by a box that may not hold it (holderOf), or where the edge of a box that isn't drawn plain isn't told (clipBox), or in a region that something cuts into (scrollInto), or a text of a font under 2 px that loses half a px or less
}
/** What contentAt takes only so many of, on one page. */
export const BUDGETS = ['elements', 'text nodes', 'lines of text', 'words in text that keeps its spaces', 'texts and controls'] as const;
export interface PageContent {
  /**
   * What makes the page scroll sideways, and by how many CSS px (rounded): each outermost element past its right edge, an
   * element inside it only when it goes farther, and `html` for what is left when no element goes as far as the page.
   */
  scrolls: { element: string; by: number; root?: true }[]; // `root`: it is the box of `html` itself, whose paint containment cuts off the rest
  cut: CutItem[];
  whole: ContentItem[]; // what is entirely in view, or can be scrolled into it
  unsure: UnsureItem[]; // what is there and can't be judged; `unjudged` counts what makes it so
  missing: MissingItem[]; // only when contentAt was given what an earlier measurement knew
  unjudged: Unjudged;
  hosts?: { place: string; why: 'shadow' | 'frame' }[]; // the elements whose shadow root or page wasn't looked into, which `unjudged` counts, as far as they can be listed (UNJUDGED_MOST); absent without one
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
  scrolls: z.array(z.strictObject({ element: text(10_000), by: px, root: z.literal(true).optional() })).max(MOST + 2), // <body> and `html` too
  cut: z.array(z.strictObject({ ...ITEM, element: text(10_000), by: px, gone: z.boolean() })).max(MOST),
  whole: z.array(z.strictObject(ITEM)).max(MOST),
  unsure: z.array(z.strictObject({ ...ITEM, why: z.enum(['shape', ...OWN]) })).max(ITEMS),
  missing: z.array(z.strictObject({ key: ITEM.key, element: text(10_000), how: z.enum(['lost', 'hidden', 'removed']) })).max(ITEMS),
  unjudged: z.strictObject({ shadow: count(MOST + 1), shape: count(MOST + 2), frame: count(), blank: count(), bound: count(), margin: count(), spacing: count(), end: count(), edge: count() }),
  hosts: z.array(z.strictObject({ place: text(UNJUDGED_MOST.name), why: z.enum(['shadow', 'frame']) })).max(UNJUDGED_MOST.items).optional(),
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
    for (const why of ['shadow', 'frame'] as const) {
      const named = (c.hosts ?? []).filter((h) => h.why === why).length;
      if (named > c.unjudged[why]) return `unjudged.${why}: ${c.unjudged[why]}, with ${named} in hosts`;
    }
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
  edge: "content that a script scrolled out of view, in an absolute box that a box around it may or may not hold, or at the edge of a box that is scaled, mirrored or turned, of a cell with collapsed borders or in no table, or of what cuts into a scrolling region, where what cuts it off can't be told, or text of a font under 2 px that loses half a px or less",
};
/** What contentAt didn't judge on this page, a phrase for each kind. */
export const lookedPast = (u: Unjudged): string[] =>
  (Object.keys(KINDS) as (keyof Unjudged)[]).filter((k) => u[k] > 0).map((k) => `${KINDS[k]} (${u[k]} on this page)`);

/**
 * What contentAt left unjudged on this page, for a unit's `unjudged` (issue #324): the elements of `unsure`, and those whose
 * shadow root or page it didn't look into. A finding names the outermost element that is cut off, so it may be one around
 * these (`inside`). A host that is counted and not in `hosts` is one nobody can name.
 */
export function unjudgedOn(c: PageContent, unsure: readonly UnsureItem[] = c.unsure): UnjudgedItem[] {
  const out: UnjudgedItem[] = unsure.map((i) => ({ why: KINDS[i.why], element: elementOf(i), inside: true }));
  const hosts = c.hosts ?? [];
  for (const h of hosts) out.push({ why: KINDS[h.why], element: h.place, inside: true });
  for (const why of ['shadow', 'frame'] as const) if (hosts.filter((h) => h.why === why).length < c.unjudged[why]) out.push({ why: KINDS[why], unknown: true });
  return out;
}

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
 * of its font size, where that is more than half a pixel too: a line's box is taller than its letters. The blank at the end of a text's lines is no part of it (lettersBox); where the browser put that blank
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
  // it takes its writing mode from <body>, but with such containment, and scrolls from the right with one that starts there
  const fromRight = (contained(htmlStyle) || contained(bodyStyle) ? htmlStyle : bodyStyle).writingMode.endsWith('-rl');
  // How far the page is scrolled, less than nothing from the right. A page's own `var scrollX` replaces the window's. No such
  // element, in a page without a doctype whose <body> may scroll too: that isn't told
  const scroller = native(Document, document, 'scrollingElement');
  const scrolledBy = scroller === null ? null : native(Element, scroller, 'scrollLeft');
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
  // Where an element clips: at its padding box, or with `within` at its content box, in the coordinates it is drawn in. Scroll
  // bars take no place: Playwright starts headless Chromium with --hide-scrollbars. What goes past `outer` is cut, and what is
  // inside `inner` isn't. They are one box where the element is drawn plain, or has nothing between that edge and its border
  // box, which is all the browser tells as it is drawn. Elsewhere the edge lies between the two, and what it does there isn't told:
  // - scaled: as much of the border's width as the border box is drawn of its own size, which offsetWidth rounds, by half a px (OFF);
  // - mirrored or turned by a half too (`straight`): which side has which border isn't told, so from the least to the most of two;
  // - turned in any other way in its plane: nothing is told to be cut. A side of the drawn box is moved in by no more than the
  //   widest border times how much of that side one px of the box can be: its drawn size over the box's shorter side;
  // - in three dimensions: nothing is told
  // `px`: how large one px that the element scrolls by can be drawn, across and down: a px of the page's, whatever its zoom
  // A table cuts at its border box where its borders collapse, or where it has a caption, which lies outside its border. A cell of
  // such a table has a part of the widest border around it, whatever its own style says: the browser tells that part in whole px
  // (clientLeft), so what a cell cuts within its border isn't told. All measured in page-walk.slow.test.ts
  interface Edges { outer: Box; inner: Box; px: { x: number; y: number } }
  const EVERYWHERE: Box = { left: -Infinity, top: -Infinity, right: Infinity, bottom: Infinity };
  const OFF = 0.51; // measured: 0.5, and what is lost in the reading
  const captioned = new Map<Element, boolean>(); // read once for each table, which may have thousands of rows
  const hasCaption = (el: Element): boolean => {
    const known = captioned.get(el);
    if (known !== undefined) return known;
    const has = Array.from(native(Element, el, 'children')).some((child) => {
      const { display } = getComputedStyle(child);
      return display === 'table-caption' || (display === 'contents' && hasCaption(child));
    });
    captioned.set(el, has);
    return has;
  };
  // Whether a cell's borders collapse is its table's to say, not its own or its row's: each has a computed value of its own. Null
  // where no table is around its row: the browser makes one, or a shadow tree has it, which looks like none when it is closed
  const collapses = (cell: Element): boolean | null => {
    for (let up = native(Node, cell, 'parentElement'); up !== null; up = native(Node, up, 'parentElement')) {
      const style = getComputedStyle(up);
      if (/^(inline-)?table$/.test(style.display)) return style.borderCollapse === 'collapse';
      if (!/^(contents|table-(row|header|footer).*)$/.test(style.display)) return null;
    }
    return null;
  };
  const clipBox = (el: Element, within = false): Edges => {
    const b = rectOf(el);
    const [width, height] = el instanceof HTMLElement ? [native(HTMLElement, el, 'offsetWidth'), native(HTMLElement, el, 'offsetHeight')] : [0, 0];
    const style = getComputedStyle(el);
    const collapsed = style.borderCollapse === 'collapse';
    const bare = /^(inline-)?table$/.test(style.display) && (collapsed || hasCaption(el));
    const model = style.display === 'table-cell' ? collapses(el) : false;
    // without a border at all it is the same in both
    const cell = model ?? (width !== native(Element, el, 'clientWidth') || height !== native(Element, el, 'clientHeight'));
    const edges = (of: (border: string, side: Side) => number): Box => {
      const edge = (border: string, side: Side, padding: string) => (bare ? 0 : of(border, side)) + (within ? parseFloat(padding) : 0);
      return {
        left: edge(style.borderLeftWidth, 'left', style.paddingLeft), top: edge(style.borderTopWidth, 'top', style.paddingTop),
        right: edge(style.borderRightWidth, 'right', style.paddingRight), bottom: edge(style.borderBottomWidth, 'bottom', style.paddingBottom),
      };
    };
    const part = (): Box => {
      const [left, top] = [native(Element, el, 'clientLeft'), native(Element, el, 'clientTop')];
      return { left, top, right: width - native(Element, el, 'clientWidth') - left + SLACK, bottom: height - native(Element, el, 'clientHeight') - top + SLACK };
    };
    const own = edges(cell ? () => 0 : parseFloat);
    const parts = cell ? part() : null;
    const most = parts === null ? own : edges((_, side) => parts[side]);
    const widest = Math.max(most.left, most.top, most.right, most.bottom);
    const turn = turnOf(el);
    const zoom = native(Element, el, 'currentCSSZoom');
    const px = turn.plain || width === 0 || height === 0 ? { x: 1, y: 1 } : { x: b.width / (width - OFF) / zoom, y: b.height / (height - OFF) / zoom };
    if (width === 0 || height === 0 || widest === 0) return { outer: b, inner: b, px };
    const less = (by: Box): Box => ({ left: b.left + by.left, top: b.top + by.top, right: b.right - by.right, bottom: b.bottom - by.bottom });
    if (turn.plain) return { outer: less(own), inner: less(most), px };
    if (!turn.straight) {
      const [x, y] = turn.most === Infinity ? [Infinity, Infinity] : [b.width, b.height].map((drawn) => widest * drawn / (Math.min(width, height) - OFF)) as [number, number];
      return { outer: EVERYWHERE, inner: less({ left: x, right: x, top: y, bottom: y }), px };
    }
    const drawn = (own: Box, off: number, of: (one: number, other: number) => number): Box => {
      const [x, y] = [b.width / (width + off), b.height / (height + off)];
      const side = (one: number, other: number) => (turn.upright ? one : of(one, other));
      return less({ left: side(own.left, own.right) * x, right: side(own.right, own.left) * x, top: side(own.top, own.bottom) * y, bottom: side(own.bottom, own.top) * y });
    };
    return { outer: drawn(own, OFF, Math.min), inner: drawn(most, -OFF, Math.max), px };
  };
  // overflow and paint containment do nothing to these boxes: each display is measured in page-walk.slow.test.ts
  const UNCLIPPED = /^(inline( list-item)?|contents|ruby(-text)?|table-(row|header|footer).*)$/;
  const clips = (el: Element, display: string) => !(el === body && fromBody) && !UNCLIPPED.test(display);
  const cuts = (el: Element, style: CSSStyleDeclaration) => clips(el, style.display) && (paints(style) || style.overflowX !== 'visible' || style.overflowY !== 'visible');
  // an element without a box has no place of its own, whatever its style says
  const positionOf = (style: CSSStyleDeclaration) => (style.display === 'contents' ? 'static' : style.position);
  // the sides where a region's scrolling starts: those its lines and its blocks start at, and the other one where a flex box runs
  // or wraps the other way. Each pair is measured in page-walk.slow.test.ts
  const startsOf = (style: CSSStyleDeclaration): { right: boolean; bottom: boolean } => {
    const [flex, old] = [style.display.endsWith('flex'), style.display.endsWith('box') && style.getPropertyValue('-webkit-box-direction') === 'reverse'];
    const [column, wraps] = [style.flexDirection.startsWith('column'), style.flexWrap === 'wrap-reverse'];
    const back = style.flexDirection.endsWith('-reverse');
    let lines = (style.direction === 'rtl') !== (style.writingMode === 'sideways-lr');
    let blocks = style.writingMode.endsWith('-rl');
    if (flex ? (column ? wraps : back) : old && style.webkitBoxOrient === 'horizontal') lines = !lines;
    if (flex ? (column ? back : wraps) : old && style.webkitBoxOrient === 'vertical') blocks = !blocks;
    return style.writingMode === 'horizontal-tb' ? { right: lines, bottom: blocks } : { right: blocks, bottom: lines };
  };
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
  // directions as they are, moved and scaled at most; `straight`: mirrored or turned by a half too; `square`: by a quarter too, so that the box
  // around it is what it is drawn as; `plain`: at its own size too, moved at most; `zoomed`: by a CSS zoom;
  // `most`: how many times as large as its own px anything in it can be, by transforms alone, so without a zoom
  interface Turn { upright: boolean; straight: boolean; square: boolean; plain: boolean; zoomed: boolean; most: number }
  const turns = new Map<Element, Turn>();
  const turnOf = (el: Element): Turn => {
    const known = turns.get(el);
    if (known !== undefined) return known;
    const parent = native(Node, el, 'parentElement');
    const around = parent === null ? { upright: true, straight: true, square: true, plain: true, zoomed: false, most: 1 } : turnOf(parent);
    const style = getComputedStyle(el);
    let own = { upright: true, straight: true, square: true, plain: el instanceof HTMLElement, most: 1 }; // an <svg> may draw what it holds at any size
    // a transform does nothing to an inline element, nor to one without a box
    if (!(el instanceof HTMLElement && (style.display === 'inline' || style.display === 'contents'))) {
      const [rotate, scale] = [style.rotate === 'none' ? '0deg' : style.rotate, style.scale === 'none' ? '1' : style.scale];
      const deep = rotate.includes(' ') || scale.split(' ').length > 2; // about another axis than the page's
      const m = deep ? null : new DOMMatrix(`rotate(${rotate}) scale(${scale.split(' ').join(', ')}) ${style.transform === 'none' ? '' : style.transform}`);
      if (m === null || !m.is2D) own = { upright: false, straight: false, square: false, plain: false, most: Infinity };
      else {
        const [sum, det] = [m.a ** 2 + m.b ** 2 + m.c ** 2 + m.d ** 2, m.a * m.d - m.b * m.c];
        const straight = m.b === 0 && m.c === 0 && style.offsetPath === 'none';
        const upright = straight && m.a > 0 && m.d > 0;
        // a move towards the eye is told by a third length, and enlarges in a perspective
        own = { upright, straight, square: straight || (m.a === 0 && m.d === 0 && style.offsetPath === 'none'), plain: own.plain && upright && m.a === 1 && m.d === 1 && style.translate.split(' ').length < 3, most: Math.sqrt((sum + Math.sqrt(Math.max(0, sum ** 2 - 4 * det ** 2))) / 2) };
      }
    }
    const zoomed = around.zoomed || parseFloat(style.zoom) !== 1;
    const turn = { upright: around.upright && own.upright, straight: around.straight && own.straight, square: around.square && own.square, plain: around.plain && own.plain && !zoomed, zoomed, most: around.most * own.most };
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
  // `sure`: whether what shows of the region now is told: that of one region alone, not turned by an angle. `cut`: that
  // something cuts into the region on that axis, so that the content itself is judged there, and whether it shows there as the page is
  interface Moves { back: number; on: number; told: boolean; sure: boolean; fromEnd: boolean; cut: 'shows' | 'not yet' | null }
  // whether a region's scrolling snaps along an axis: then it may stop at a few places alone. By `proximity` too:
  // measured in a region of 100 px, it stops nowhere within 33 px of such a place, but at it (page-walk.slow.test.ts)
  const snaps = (style: CSSStyleDeclaration, axis: 'x' | 'y') => {
    const [along] = style.scrollSnapType.split(' ');
    return along === 'both' || along === axis || along === ((style.writingMode === 'horizontal-tb') === (axis === 'y') ? 'block' : 'inline');
  };
  // Walks from `start` through the boxes that can clip it: an absolutely placed element is clipped by its containing block
  // (offsetParent), a fixed one by the window alone. `whole`: `drawn` is the element's own box, which its own overflow
  // doesn't clip. A loss no larger than `may` be blank is no verdict.
  // Layout containment keeps what overflows a box out of every scrollable area, and nothing clips it: past the edge that
  // scrolling reaches it is lost. That edge is the page's own answer, a scrollWidth, which holds the box and not its overflow.
  const judge = (start: Element, drawn: Box, slack: Slack, whole: boolean, may: Doubt | null): Verdict => {
    // on an axis that scrolls what counts is the region's own box, and all that isn't told of that is where it clips (clipBox)
    const doubt = { left: 0, right: 0, top: 0, bottom: 0, ...may };
    const whys: { x: Own; y: Own } = { x: may?.why ?? 'edge', y: may?.why ?? 'edge' };
    let doubted: Own | null = null;
    const box = { left: drawn.left, top: drawn.top, right: drawn.right, bottom: drawn.bottom };
    let found: Omit<Cut, 'gone'> | null = null;
    // The most and the least that every edge so far leaves of it. With nothing of the most it is gone, and with something of the
    // least a part of it shows. Between the two neither is told: a control at this width alone that is gone is parked, and fails nothing
    const most = { ...box };
    const least = { ...box };
    const nothing = (rest: Box) => rest.right - rest.left <= slack.x || rest.bottom - rest.top <= slack.y;
    let [gone, shows] = [false, true];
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
    // On an axis where a region's own box stands for what it scrolls: how far the scrolling, of all such regions together, can move
    // the content itself, back and on. Without end where that isn't told: then `told` is false, as it is in a region inside another,
    // whose own box moves too, and in one that snaps, which may not stop where it would show. `fromEnd`: the scrolling starts at
    // the right or the bottom
    const moves: { x: Moves | null; y: Moves | null } = { x: null, y: null };
    let sticks = { x: false, y: false }; // whether it is in a sticky box, or is one, that keeps to a side of the window or region it scrolls in
    // The box that an absolute one is placed in. The browser's answer, the offsetParent, may be nearer: it stops at a box of
    // another zoom too, and at <body>, and from a box in the flow at a table and its cells. One that isn't positioned, and has no style
    // that can make it hold such a box, is passed over. One that has may hold it or not where that isn't measured (a transform
    // does nothing to an inline box, say): the walk goes on through it, and what the boxes from there on cut off is no verdict
    // An <svg> or a <math> has no offsetParent: it is asked of the first box around it that doesn't hold it. A <foreignObject> does
    const holderOf = (el: Element): Element | null => {
      for (let at = el; ;) {
        const named = at instanceof HTMLElement && getComputedStyle(at).display !== 'contents';
        const up = named ? native(HTMLElement, at as HTMLElement, 'offsetParent') : native(Node, at, 'parentElement');
        if (up === null || up instanceof SVGElement || (named && !(up instanceof HTMLElement))) return up;
        const style = getComputedStyle(up);
        if (positionOf(style) !== 'static' || (named && native(Element, up, 'currentCSSZoom') === native(Element, at, 'currentCSSZoom') && !native(Element, up, 'matches')('body, table, td, th'))) return up;
        if (style.display !== 'contents' && mayHold(style)) {
          // The walk makes it so again at once where the box holds it for sure and is drawn plain. An <svg> has no other sign than the
          // style of what holds it, and that is one however the box is drawn
          if (el instanceof HTMLElement || !holds(style)) placed = false;
          return up;
        }
        at = up;
      }
    };
    // A loss is what lies past `edge` by more than `out`. `outer` and `inner`: the farthest and the nearest that edge can be, which
    // tell what is left of it. The end of a scrolling, a whole number of px, has one for both. `sure`: whether the edge is known to be one for the content. One that only may be
    // one may take all of it out of view
    const lose = (edge: Box, hider: Element | null, { outer, inner }: { outer: Box; inner: Box } = { outer: edge, inner: edge }, sure = placed && !swayed, out = 0) => {
      if (sure || placed || within) {
        for (const [rest, by] of [[most, outer], [least, inner]] as const) Object.assign(rest, { left: Math.max(rest.left, by.left), right: Math.min(rest.right, by.right), top: Math.max(rest.top, by.top), bottom: Math.min(rest.bottom, by.bottom) });
        gone ||= nothing(most);
        shows &&= !nothing(least);
      }
      for (const { side, by } of past(box, edge)) {
        const axis = side === 'left' || side === 'right' ? 'x' : 'y';
        if (by <= slack[axis] + out) continue;
        // half a px or less is never a cut: a font under 2 px has a slack below that, and its loss would be told as 0 px
        if (by <= doubt[side] + SLACK + out) doubted ??= whys[axis];
        else if (!sure) doubted ??= 'edge';
        else if (found === null || (found.hider === hider && by > found.by)) found = { by, side, edge, hider };
      }
    };
    // what a box clips: past the outer of its edges it is a loss, and between the two that isn't told
    const clip = ({ outer, inner }: Pick<Edges, 'outer' | 'inner'>, hider: Element | null, sure?: boolean, out = 0) => {
      scrollInto(outer, inner);
      lose(outer, hider, { outer, inner }, sure, out);
      unknown(inner);
    };
    // Whether the content is in view between two edges, as the page is or by a scrolling: on an axis where nothing cuts the region,
    // each side of it by itself. Where something does, all of it at once, at a whole number of px, which is what the browser scrolls by.
    // Where a size isn't one, at the side that is cut and in a scrolling from the right or the bottom: 1 px less for sure
    const inView = ({ axis, from, to, atStart, atEnd }: { axis: 'x' | 'y'; from: Side; to: Side; atStart: boolean; atEnd: boolean }, by: Moves, [first, last]: [number, number], cut: boolean) => {
      if (by.sure && drawn[from] >= first - slack[axis] && drawn[to] <= last + slack[axis]) return 'shows'; // as the page is
      // how far it still is from each edge at the farthest of the scrolling
      const [before, after] = [first - drawn[from] - by.on, drawn[to] - by.back - last];
      const brought = (off: number, here: boolean) => off <= slack[axis] - ((here || by.fromEnd) && Math.abs(off - Math.round(off)) > 0.01 ? 1 : 0);
      const fits = !cut || (drawn[to] - drawn[from] <= last - first + slack[axis] && drawn[to] - last - slack[axis] <= Math.floor(drawn[from] - first + slack[axis]));
      return by.told && fits && brought(before, atStart) && brought(after, atEnd) ? 'not yet' : null;
    };
    // Where something cuts into the box of a region that scrolls, what counts there is the content itself, not that box: what no
    // scrolling brings into the rest of the region is lost, by its own loss, and what some position of it shows all of is in
    // view. Between the two nothing is told: a part of it at a time is all that shows, or the scrolling isn't told.
    // The region scrolls by whole px, as far as two rounded sizes say: so what is lost counts by 1.5 px more than elsewhere
    const scrollInto = (outer: Box, inner: Box) => {
      const cutAt = (axis: 'x' | 'y', side: Side) => past(box, inner).some((p) => p.side === side && p.by > slack[axis]);
      const axes = ([['x', 'left', 'right'], ['y', 'top', 'bottom']] as const).map(([axis, from, to]) => ({ axis, from, to, by: moves[axis], atStart: cutAt(axis, from), atEnd: cutAt(axis, to) }));
      if (!axes.some(({ by, atStart, atEnd }) => by !== null && (atStart || atEnd))) return;
      for (const side of axes) {
        const { axis, from, to, by, atStart, atEnd } = side;
        if (by === null) continue;
        const cut = atStart || atEnd;
        if (cut && Math.min(most[to], outer[to]) - Math.max(most[from], outer[from]) <= slack[axis]) continue; // nothing of the region shows: it is lost with it
        // by what shows of the region for sure
        const seen = inView(side, by, [Math.max(least[from], inner[from]), Math.min(least[to], inner[to])], cut);
        if (seen === null) doubted ??= 'edge';
        if (!cut) continue;
        by.cut = seen ?? 'not yet';
        const lost = (side: Side, loss: number) => loss > slack[axis] + 1.5 + (may?.[side] ?? 0);
        const [starts, ends] = [lost(from, outer[from] - drawn[from] - by.on), lost(to, drawn[to] - by.back - outer[to])];
        if (ends) most[from] = Math.max(most[from], drawn[from] - by.back);
        if (starts) most[to] = Math.min(most[to], drawn[to] + by.on);
        Object.assign(box, { [from]: starts ? drawn[from] + by.on : Math.max(box[from], inner[from]), [to]: ends ? drawn[to] - by.back : Math.min(box[to], inner[to]) });
      }
    };
    // where the scrolling of a region starts, from the edge of its own box there: 0, or less by what was scrolled. That is exact
    // where the region is drawn at its own size and not too far out (FAR). Elsewhere how large the scrolled px are drawn isn't
    // told exactly: then no loss is told there, and what lies before the part that shows isn't `whole` either. Nor is it for a
    // sticky box, which the scrolling back moves by less than it scrolls
    const startOf = (el: Element, scrolled: number, { outer, inner }: Edges, at: Side): number => {
      if (near(outer[at], scrolled) !== null && (scrolled === 0 || (turnOf(el).plain && !sticks[at === 'left' || at === 'right' ? 'x' : 'y']))) return -Math.abs(scrolled);
      unknown(inner, at);
      return -Infinity;
    };
    const unknown = (shows: Box, at?: Side) => {
      if (past(box, shows).some(({ side, by }) => (at === undefined || side === at) && by > (side === 'left' || side === 'right' ? slack.x : slack.y))) doubted ??= 'edge';
    };
    let fixed = false;
    for (let el: Element | null = start; el !== null && el !== html; ) {
      const style = getComputedStyle(el);
      const painted = paints(style);
      const position = positionOf(style);
      if (!placed) {
        const holder = position !== 'static' || holds(style);
        if (holder && turnOf(el).plain) [placed, within] = [true, false];
        else if (holder || mayHold(style, 'opacity')) within = true;
      }
      if (cuts(el, style)) {
        if (within) swayed = true;
        const own = clipBox(el);
        const folded = (b: Box) => (hides(style.overflowX) && b.right - b.left <= 1) || (hides(style.overflowY) && b.bottom - b.top <= 1);
        if (hasMargin(style, painted)) {
          // it may show more than it holds, but nothing less than its padding box, or its content box where the margin is of
          // that: what is inside is in view, and where the box clips what goes farther can't be told
          const { inner } = style.overflowClipMargin.includes('content-box') ? clipBox(el, true) : own;
          const [x, y] = [painted || hides(style.overflowX), painted || hides(style.overflowY)];
          const beyond = past(box, inner).some(({ side, by }) => (side === 'left' || side === 'right' ? x && by > slack.x : y && by > slack.y));
          if (beyond && !(whole && el === start)) doubted ??= 'margin';
        } else if (folded(own.inner)) {
          if (placed && !swayed && folded(own.outer)) return { hidden: el };
          doubted ??= 'edge';
          swayed = true;
        } else if (!(whole && el === start)) {
          // an axis that scrolls brings its content into the region's own box, but for what lies before its scrolling
          // starts. Which side that is drawn at isn't told of a region that is mirrored or turned. From the right or the bottom the
          // browser may scroll up to one px farther, where a size isn't a whole number: a loss no larger than that isn't told
          const [across, down] = [scrolls(style.overflowX), scrolls(style.overflowY)];
          const starts = startsOf(style);
          const upright = turnOf(el).upright;
          if (!placed && (across || down)) { // the content may not be what it scrolls
            doubted ??= 'edge';
            swayed = true;
          }
          if (!upright && (across || down)) unknown(own.inner);
          // turned by a quarter, it scrolls along the page's other axis, and by any other angle along both: which of its sides lets
          // go of the content isn't told then, nor where the scrolling brings that: from here on nothing is told to be cut
          if (!turnOf(el).straight && across !== down) swayed = true;
          // from here on it is the region's own box, on that axis
          const region = el;
          const becomes = (axis: 'x' | 'y', from: Side, to: Side, atEnd: boolean, scrolled: number, range: number) => {
            const drawnIn = rectOf(region); // where its edge isn't told at all, it lies in here for sure
            const port = { [from]: Math.max(own.outer[from], drawnIn[from]), [to]: Math.min(own.outer[to], drawnIn[to]) };
            Object.assign(box, port);
            Object.assign(most, port);
            Object.assign(least, { [from]: own.inner[from], [to]: own.inner[to] });
            Object.assign(doubt, { [from]: own.inner[from] - own.outer[from], [to]: own.outer[to] - own.inner[to] });
            whys[axis] = 'edge';
            const exact = turnOf(region).plain && !sticks[axis] && near(drawn[from], scrolled) !== null;
            const [back, on] = !exact ? [Infinity, Infinity] : atEnd ? [-scrolled, range + scrolled] : [range - scrolled, scrolled];
            const alone: Moves = { back, on, told: exact && !snaps(style, axis), sure: turnOf(region).square, fromEnd: atEnd, cut: null };
            const inside = moves[axis];
            // Where something cuts into a region inside this one, what shows of the content there has to be in view here too: by the
            // scrolling of this one alone, since what the two bring in together isn't told, nor where the content is drawn by then
            if (inside !== null && inside.cut !== null) {
              const seen = inside.cut === 'shows' ? inView({ axis, from, to, atStart: false, atEnd: false }, alone, [own.inner[from], own.inner[to]], true) : null;
              if (seen === null) doubted ??= 'edge';
              alone.cut = seen ?? 'not yet'; // for the next region around it
            }
            moves[axis] = inside === null ? alone : { ...alone, back: inside.back + back, on: inside.on + on, told: false, sure: false };
          };
          if (across) {
            const [scrolled, wide] = [native(Element, el, 'scrollLeft'), native(Element, el, 'scrollWidth')];
            if (upright) {
              const origin = startOf(el, scrolled, own, starts.right ? 'right' : 'left');
              const from = (b: Box): Box => (starts.right ? { ...EVERYWHERE, right: b.right - origin } : { ...EVERYWHERE, left: b.left + origin });
              clip({ outer: from(own.outer), inner: from(own.inner) }, el, undefined, starts.right ? own.px.x : 0);
            }
            if (held) {
              // Exact where the region is drawn at its own size alone: how the browser rounds in one that isn't is not worked out
              const exact = native(Element, el, 'clientWidth') > 0 && turnOf(el).plain;
              const end = exact ? near(starts.right ? own.outer.right - scrolled - wide : own.outer.left - scrolled + wide, scrolled) : null;
              // A scrollWidth is a whole number: the true end is within half a px of it. The region scrolls by whole px, as many as
              // the scrollWidth less its own width, rounded too: so it shows as much past that end as it is wider than its rounded
              // width, half a px at most, or as much less, and from the right one px less again. The start is the edge above
              const upTo = (off: number): Box => (starts.right ? { ...EVERYWHERE, left: end! + off } : { ...EVERYWHERE, right: end! - off });
              if (end !== null) lose(upTo(0), el, { outer: upTo(1.5), inner: upTo(1.5) }, undefined, 0.5);
              else if (free[starts.right ? 'left' : 'right']) doubted ??= 'end';
            }
            held = false;
            free = { left: false, right: false };
            becomes('x', 'left', 'right', starts.right, scrolled, wide - native(Element, el, 'clientWidth'));
          }
          if (down) {
            if (upright) {
              const origin = startOf(el, native(Element, el, 'scrollTop'), own, starts.bottom ? 'bottom' : 'top');
              const from = (b: Box): Box => (starts.bottom ? { ...EVERYWHERE, bottom: b.bottom - origin } : { ...EVERYWHERE, top: b.top + origin });
              clip({ outer: from(own.outer), inner: from(own.inner) }, el, undefined, starts.bottom ? own.px.y : 0);
            }
            becomes('y', 'top', 'bottom', starts.bottom, native(Element, el, 'scrollTop'), native(Element, el, 'scrollHeight') - native(Element, el, 'clientHeight'));
          }
          const [x, y] = [!across && (painted || hides(style.overflowX)), !down && (painted || hides(style.overflowY))];
          const cut = (b: Box): Box => ({ left: x ? b.left : -Infinity, right: x ? b.right : Infinity, top: y ? b.top : -Infinity, bottom: y ? b.bottom : Infinity });
          clip({ outer: cut(own.outer), inner: cut(own.inner) }, el);
        }
      }
      // a sticky box keeps to the nearest box around it that can scroll, by a script alone too
      if (placed && clips(el, style.display) && /hidden|auto|scroll/.test(style.overflowX)) sticks = { x: false, y: false };
      if (position === 'sticky') sticks = { x: sticks.x || style.left !== 'auto' || style.right !== 'auto', y: sticks.y || style.top !== 'auto' || style.bottom !== 'auto' };
      if (position === 'fixed') {
        fixed = true;
        break;
      }
      // its own box isn't its overflow: a control's, or that of a region, which scrolls what it holds
      if (style.contain.includes('layout') && !(whole && el === start) && !scrolls(style.overflowX)) {
        held = true;
        leaves(el);
      }
      el = position === 'absolute' ? holderOf(el) : native(Node, el, 'parentElement');
    }
    // <html> clips at its own edges with paint containment, which holds what is in it, and with no margin. Its overflow is the page's.
    // Not told of a fixed box there (issue #304)
    if (!fixed && paints(htmlStyle)) {
      const own = clipBox(html);
      clip(own, null, !swayed);
    }
    // the page itself, by its sides alone: nothing scrolls past where it starts, nor past the end edge when it hides its
    // overflow or the content is fixed. What is higher than the window is a matter of the window's height, not its width.
    // Its scrollWidth is rounded too, by half a px at most, which SLACK takes
    const ends = fixed || hides(pageStyle.overflowX);
    if (htmlStyle.contain.includes('layout')) {
      held = true;
      leaves(html);
    }
    const reach = held && scrolledBy !== null ? near(fromRight ? page.width - scrolledBy - native(Element, html, 'scrollWidth') : native(Element, html, 'scrollWidth') - scrolledBy, scrolledBy) : null;
    if (!ends && reach === null && free[fromRight ? 'left' : 'right']) doubted ??= 'end';
    // scrolling back brings in what a script has scrolled away, but nothing in a page that hides its overflow, and a fixed box
    // doesn't move. How far it moves a sticky one isn't told
    const begins = fixed || scrolledBy === 0 || hides(pageStyle.overflowX) ? 0 : sticks.x || scrolledBy === null ? null : near(-Math.abs(scrolledBy), 0);
    if (begins === null) unknown({ ...EVERYWHERE, left: 0, right: page.width }, fromRight ? 'right' : 'left');
    // these edges are the page's, whatever box holds the content
    const edges = fromRight ? { left: ends ? 0 : reach ?? -Infinity, right: page.width - (begins ?? -Infinity) } : { left: begins ?? -Infinity, right: ends ? page.width : reach ?? Infinity };
    const at = { ...EVERYWHERE, ...edges };
    clip({ outer: at, inner: at }, null, !swayed, fromRight && !ends ? 1 : 0);
    if (found === null) return doubted === null ? 'whole' : { unsure: doubted };
    return gone || shows ? { ...(found as Cut), gone } : { unsure: 'edge' };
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
  // counted always; named only within what readPageContent takes (UNJUDGED_MOST's items and name, which this can't read), or a
  // page would be an error for a host nothing judges
  const HOSTS = { most: 200, place: 2_000 };
  const unseen = (el: Element, why: 'shadow' | 'frame') => {
    out.unjudged[why] += 1;
    if (out.hosts !== undefined && out.hosts.length >= HOSTS.most) return;
    const place = pathOf(el);
    if (place.length <= HOSTS.place) (out.hosts ??= []).push({ place, why });
  };
  // whether a text of the element, or inside it, was judged
  const visit = (el: Element, around: Element | null): boolean => {
    const matches = native(Element, el, 'matches');
    if (matches(SKIPPED) || (chrome !== null && matches(chrome))) return false;
    const style = getComputedStyle(el);
    // an element with `display: contents` has no box, so checkVisibility calls it hidden; what it holds is drawn
    if (style.display !== 'contents' && !native(Element, el, 'checkVisibility')({ opacityProperty: true })) return false;
    if (native(Element, el, 'shadowRoot') !== null) unseen(el, 'shadow');
    const visible = style.visibility === 'visible';
    if (visible && matches(FRAME)) {
      const b = rectOf(el);
      if (b.width > 1 && b.height > 1) unseen(el, 'frame');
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
      // `far`: how far a box goes past the edge of the page; `moved`: where a sticky one is before the page is scrolled isn't told
      const named = (far: (b: Box) => number, moved: boolean): PageContent['scrolls'] => {
        const list: PageContent['scrolls'] = [];
        let farthest = 0;
        // `beyond`: how far the elements around this one already go
        const widest = (el: Element, beyond: number): void => {
          const style = getComputedStyle(el);
          // a fixed element never makes the page scroll
          if (style.display === 'none' || positionOf(style) === 'fixed' || (moved && positionOf(style) === 'sticky' && (style.left !== 'auto' || style.right !== 'auto'))) return;
          const open = !clips(el, style.display) || (style.overflowX === 'visible' && !paints(style));
          const texts = open ? Array.from(native(Node, el, 'childNodes')).filter((n) => native(Node, n, 'nodeType') === Node.TEXT_NODE).map(drawnBox) : [];
          const own = Math.max(...[rectOf(el), ...texts].map((b) => (b === null || b.right === b.left ? 0 : far(b))));
          const further = own > beyond + SLACK;
          if (further) list.push({ element: pathOf(el), by: Math.round(own) });
          farthest = Math.max(farthest, own);
          if (open) for (const child of native(Element, el, 'children')) widest(child, further ? own : beyond);
        };
        widest(body, 0);
        return by - farthest > SLACK ? [...list, { element: 'html', by }] : list;
      };
      // A baseline or an exception holds a finding by its element. Up to cache format 9 what goes past the window as the page is
      // drawn was named: one such finding of the page's own amount keeps its name
      const asDrawn = named((b) => b.right - page.width, false);
      const kept = asDrawn.length === 1 && asDrawn[0]!.by === by;
      // Else it is told from where the scrolling starts. With paint containment <html> cuts off what runs out of it, and it is its
      // own box alone that makes the page scroll
      const root = paints(htmlStyle);
      const list = kept ? asDrawn : root || scrolledBy === null ? [{ element: 'html', by }]
        : named((b) => (fromRight ? -b.left - scrolledBy : b.right + scrolledBy - page.width), scrolledBy !== 0);
      out.scrolls.push(...list.map((s) => (root && s.element === 'html' ? { ...s, root } : s)));
    }
  } catch (err) {
    if (over === null) throw err;
    return { ...none(), incomplete: { what: over, most: MOST[over] } };
  }
  return out;
}
