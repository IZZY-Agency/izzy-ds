// The text spacing check (WCAG 2.2 SC 1.4.12, AA; issue #126): the spacing a reader may set, how it is added to a page, and
// the one place that decides what fails. The suite measures the page (contentAt) before and after, in one visit.
import { z } from 'zod';
import type { UnjudgedItem } from '../../../core/unjudged.js';
import { elementOf, lookedPast, numberOf, refused, unjudgedOn, unreadable, type Known, type PageContent, type Unjudged } from './cut-content.js';

export const TEXT_SPACING_RULE = 'web/text-spacing';

/** The four values of WCAG 1.4.12, set together, each relative to the text's own font size. */
export const TEXT_SPACING = { lineHeight: 1.5, letterSpacing: 0.12, wordSpacing: 0.16, afterParagraph: 2 } as const;

const PROPERTIES = ['line-height', 'letter-spacing', 'word-spacing', 'margin-block-end'] as const;

export interface TextSpacingFault {
  element: string;
  by: number | null; // CSS px; null when nothing of it is shown at all: it has no box, or sits in one that shows nothing
  text?: string; // the text that loses the most; absent for a control without a name
}

/**
 * Adds the spacing to every element of the page. Runs in the page (`page.evaluate(addTextSpacing, TEXT_SPACING)`), so it
 * uses nothing from outside its own body. The criterion says "at least": a value the page sets higher is kept, or the
 * check would make some text smaller and hide a loss. `line-height: normal` counts as below the minimum. A value that is
 * no one length (a letter spacing of `calc(1px + 10%)`) is kept too: how high it is isn't known (heldSpacing says so).
 *
 * Playwright adds no style sheet of a reader's own, whose !important wins over the page's. This one comes close: in the
 * page's first cascade layer, where !important wins over every other sheet's; the layer has no name, so no rule of the page
 * is in it. A style attribute with !important still wins: heldSpacing finds those.
 */
export function addTextSpacing(least: typeof TEXT_SPACING): void {
  const MARK = 'data-izzy-ds-text-spacing';
  const MOST = 20_000; // elements, as contentAt: the page may have grown since
  // a percentage of these two is one of the font size; NaN for what is no one length
  const px = (value: string, size: number) => (value === 'normal' ? 0 : value.endsWith('%') ? (parseFloat(value) / 100) * size : parseFloat(value));
  const kept = new Map<string, Element[]>(); // the declarations that keep an element's higher values, and who has them
  // What is read of a node, written to it or called on it, is the browser's own, from the prototype: a form's field, an image's name, or
  // what a script defines stands in for that of the form, the document or the node.
  // Read everything before anything is written: what is inherited would change under the reading
  const elements = Document.prototype.querySelectorAll.call(document, 'html, body, body *');
  if (elements.length > MOST + 2) throw new Error(`the page has more than ${MOST} elements, more than the text spacing check measures, so nothing was checked`);
  for (const el of elements) {
    const style = getComputedStyle(el);
    const size = parseFloat(style.fontSize);
    const higher = [
      ['line-height', style.lineHeight, least.lineHeight], ['letter-spacing', style.letterSpacing, least.letterSpacing],
      ['word-spacing', style.wordSpacing, least.wordSpacing], ...(Reflect.get(Element.prototype, 'localName', el) === 'p' ? [['margin-block-end', style.marginBlockEnd, least.afterParagraph] as const] : []),
    ].filter(([, value, min]) => !(px(value as string, size) <= (min as number) * size)).map(([name, value]) => `${name}: ${value} !important;`).join(' ');
    if (higher === '') continue;
    const had = kept.get(higher);
    if (had === undefined) kept.set(higher, [el]);
    else had.push(el);
  }
  const rules = [
    `* { line-height: ${least.lineHeight} !important; letter-spacing: ${least.letterSpacing}em !important; word-spacing: ${least.wordSpacing}em !important; }`,
    `p { margin-block-end: ${least.afterParagraph}em !important; }`,
  ];
  let n = 0;
  for (const [declarations, own] of kept) {
    n += 1;
    rules.push(`[${MARK}="${n}"] { ${declarations} }`);
    for (const el of own) Element.prototype.setAttribute.call(el, MARK, String(n));
  }
  const sheet = Document.prototype.createElement.call(document, 'style') as HTMLStyleElement;
  Reflect.set(Node.prototype, 'textContent', `@layer { ${rules.join('\n')} }`, sheet);
  Element.prototype.prepend.call(Reflect.get(Document.prototype, 'head', document) as HTMLHeadElement, sheet);
  if (Reflect.get(HTMLStyleElement.prototype, 'sheet', sheet) === null) throw new Error('the page let no style sheet in, so the text spacing could not be added and nothing was checked');
}

/**
 * What of the spacing isn't as it was asked for: `kept`, less, since the page's own won; `unread`, no one length, so it
 * can't be told.
 */
export interface HeldSpacing {
  /** Each property that is so for a text that was met; for the space after it, of the paragraph it is in. */
  texts: { key: string; property: (typeof PROPERTIES)[number]; how: 'kept' | 'unread' }[]; // `key`: the text's, in Known
  /** How many paragraphs the page draws whose space after is so, with a text that was met or without. */
  paragraphs: { kept: number; unread: number };
}

/** Reads the spacing back, for each text that was met and each paragraph. Runs in the page, as addTextSpacing. */
export function heldSpacing({ least, known }: { least: typeof TEXT_SPACING; known: Known }): HeldSpacing {
  const ROUNDING = 0.02; // px: the browser keeps lengths in 64ths
  const held: HeldSpacing = { texts: [], paragraphs: { kept: 0, unread: 0 } };
  // null: it is as asked for, or more
  const read = (value: string, min: number, size: number): 'kept' | 'unread' | null => {
    const is = value === 'normal' ? 0 : value.endsWith('%') ? (parseFloat(value) / 100) * size : parseFloat(value);
    return is >= min * size - ROUNDING ? null : Number.isNaN(is) ? 'unread' : 'kept';
  };
  const after = new Map<Element, 'kept' | 'unread' | null>();
  for (const p of Document.prototype.querySelectorAll.call(document, 'p')) {
    if (Element.prototype.getClientRects.call(p).length === 0) continue; // it takes no room, nor would the space after it
    const style = getComputedStyle(p);
    const how = read(style.marginBlockEnd, least.afterParagraph, parseFloat(style.fontSize));
    after.set(p, how);
    if (how !== null) held.paragraphs[how] += 1;
  }
  for (const [node, { key, item }] of known) {
    const el = Reflect.get(Node.prototype, 'parentElement', node) as HTMLElement | null; // the browser's own, as in addTextSpacing
    // a control is judged by its box, and a text the page removed is counted as such
    if (!item || el === null || Reflect.get(Node.prototype, 'nodeType', node) !== Node.TEXT_NODE || !Reflect.get(Node.prototype, 'isConnected', node)) continue;
    const style = getComputedStyle(el);
    const size = parseFloat(style.fontSize);
    const paragraph = Element.prototype.closest.call(el, 'p');
    for (const [property, how] of [
      ['line-height', read(style.lineHeight, least.lineHeight, size)], ['letter-spacing', read(style.letterSpacing, least.letterSpacing, size)],
      ['word-spacing', read(style.wordSpacing, least.wordSpacing, size)], ['margin-block-end', (paragraph !== null && after.get(paragraph)) || null],
    ] as const) if (how !== null) held.texts.push({ key, property, how });
  }
  return held;
}

const HOW = ['kept', 'unread'] as const;
const PARAGRAPHS = z.number().int().min(0).max(20_000); // as many as there may be elements (contentAt)
const HELD = z.strictObject({
  texts: z.array(z.strictObject({ key: z.string().regex(/^\d{1,6}#\d{1,6}$/), property: z.enum(PROPERTIES), how: z.enum(HOW) })).max(80_000),
  paragraphs: z.strictObject({ kept: PARAGRAPHS, unread: PARAGRAPHS }),
}) satisfies z.ZodType<HeldSpacing>;
const NOTHING_HELD: HeldSpacing = { texts: [], paragraphs: { kept: 0, unread: 0 } };

/** The keys of all that a measurement met. */
const keysOf = (c: PageContent) => new Set([...c.whole, ...c.cut, ...c.unsure].map((i) => i.key));

/** What `heldSpacing` answered on the texts `before` met, checked before it is believed. */
export function readHeld(answer: unknown, before: PageContent): HeldSpacing {
  const read = HELD.safeParse(answer);
  if (!read.success) throw unreadable('text spacing', read.error);
  const met = keysOf(before);
  const seen = new Set<string>();
  for (const [i, { key, property }] of read.data.texts.entries()) {
    if (!met.has(key)) throw refused('text spacing', `texts.${i}.key: no text that was met`);
    if (seen.has(`${key} ${property}`)) throw refused('text spacing', `texts.${i}: it was given before`);
    seen.add(`${key} ${property}`);
  }
  return read.data;
}

/**
 * What the added spacing cuts off: each element whose text or control is whole before and loses something after, or is
 * still in the page and shows nothing. Both are one visit of one page, so an item is told by its own node, a text's or
 * a control's, wherever the page puts it by then. What is cut off without the spacing too is taken as meant (an ellipsis,
 * a clamped text, a closed drawer). What can't be compared, and what didn't get the spacing (`held`), is counted in the note
 * (textSpacingNote).
 */
export function textSpacingFaults(before: PageContent, after: PageContent, held = NOTHING_HELD): TextSpacingFault[] {
  const not = new Set(held.texts.map((h) => h.key));
  const whole = new Map(before.whole.filter((i) => !not.has(i.key)).map((i) => [i.key, i.name]));
  const faults = new Map<string, TextSpacingFault>();
  const fault = (element: string, by: number | null, name: string) => faults.set(element, { element, by, ...(name === '' ? {} : { text: name.slice(0, 80) }) });
  for (const c of after.cut) if (whole.has(c.key) && (faults.get(c.element)?.by ?? 0) < c.by) fault(c.element, c.by, c.name);
  for (const m of after.missing) if (m.how === 'lost' && whole.has(m.key) && faults.get(m.element)?.by !== null) fault(m.element, null, whole.get(m.key)!);
  return [...faults.values()];
}

/** What the check couldn't judge on this page, in one sentence for the unit's detail; null when there is none. */
export function textSpacingNote(before: PageContent, after: PageContent, held = NOTHING_HELD): string | null {
  // the letter spacing that can't be told is counted below, for each text that has it
  const kinds = (Object.keys(after.unjudged) as (keyof Unjudged)[]).filter((k) => k !== 'spacing');
  const has = lookedPast(Object.fromEntries(kinds.map((k) => [k, Math.max(before.unjudged[k], after.unjudged[k])])) as unknown as Unjudged);
  const sayOf = (n: number, what: string) => {
    if (n > 0) has.push(`${n} element${n === 1 ? '' : 's'} ${what}`);
  };
  const say = (items: { key: string }[], what: string) => sayOf(new Set(items.map(numberOf)).size, what);
  const there = keysOf(before);
  say(after.cut.filter((c) => !there.has(c.key)), 'with content that is there only with the spacing, and cut off');
  const asked = new Set([...before.whole, ...before.unsure].map((i) => i.key));
  for (const property of PROPERTIES) {
    for (const how of HOW) {
      const of = held.texts.filter((h) => h.property === property && h.how === how && asked.has(h.key));
      sayOf(property === 'margin-block-end' ? held.paragraphs[how] : new Set(of.map(numberOf)).size, how === 'kept' ? `whose own ${property} kept the spacing out` : `whose ${property} can't be told`);
    }
  }
  const whole = new Set(before.whole.map((i) => i.key));
  const missing = (how: string) => after.missing.filter((m) => m.how === how && whole.has(m.key));
  say(missing('removed'), 'whose content is not in the page any more with the spacing');
  say(missing('hidden'), 'that the page hides with the spacing');
  return has.length === 0 ? null : `not judged for being cut off by text spacing: ${has.join(', ')}`;
}

/**
 * What the check left unjudged on this page, as data: what textSpacingNote says in words. What is cut off without the spacing
 * too is judged, as meant, whatever can be told of it with the spacing.
 */
export function textSpacingUnjudged(before: PageContent, after: PageContent, held = NOTHING_HELD): UnjudgedItem[] {
  const [there, meant] = [keysOf(before), new Set(before.cut.map((i) => i.key))];
  // the page may put an item elsewhere with the spacing, and a finding names where it is then: the element that is cut there, or
  // whose loss is a finding, else its own. It is named by where it was too: an exception accepted there isn't shown to be stale
  // by a text nobody could judge (review 2 of #345)
  const now = new Map<string, { element: string; inside?: true }>([
    ...after.missing.filter((m) => m.element !== '').map((m) => [m.key, m.how === 'lost' ? { element: m.element } : { element: m.element, inside: true }] as const),
    ...[...after.whole, ...after.unsure].map((i) => [i.key, { element: elementOf(i), inside: true }] as const),
    ...after.cut.map((c) => [c.key, { element: c.element }] as const),
  ]);
  const was = new Map([...before.whole, ...before.unsure].map((i) => [i.key, { element: elementOf(i), inside: true as const }]));
  const named = (why: string, key: string): UnjudgedItem[] => {
    const [is, before] = [now.get(key), was.get(key)];
    return [is?.element === before?.element ? undefined : is, before].flatMap((at) => (at === undefined ? [] : [{ why, ...at }]));
  };
  // unjudgedOn gives the items of `unsure` first, in their order, and then the hosts, which have no key
  const on = (c: PageContent, unsure: PageContent['unsure']) => unjudgedOn(c, unsure).flatMap((i, n) => (n < unsure.length ? named(i.why, unsure[n]!.key) : [i]));
  const out = [...on(before, before.unsure), ...on(after, after.unsure.filter((i) => !meant.has(i.key)))];
  for (const c of after.cut) if (!there.has(c.key)) out.push({ why: 'content that is there only with the spacing, and cut off', element: c.element });
  for (const { key, property, how } of held.texts) {
    if (was.has(key)) out.push(...named(how === 'kept' ? `text whose own ${property} kept the spacing out` : `text whose ${property} can't be told`, key));
  }
  const whole = new Set(before.whole.map((i) => i.key));
  for (const { key, how } of after.missing) {
    if (whole.has(key) && how !== 'lost') out.push(...named(how === 'removed' ? 'content that is not in the page any more with the spacing' : 'content that the page hides with the spacing', key));
  }
  return out;
}
