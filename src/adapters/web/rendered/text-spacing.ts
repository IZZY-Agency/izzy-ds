// The text spacing check (WCAG 2.2 SC 1.4.12, AA; issue #126): the spacing a reader may set, how it is added to a page, and
// the one place that decides what fails. The suite measures the page (contentAt) before and after, in one visit.
import { z } from 'zod';
import { lookedPast, numberOf, unreadable, type Known, type PageContent, type Unjudged } from './cut-content.js';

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
  // read everything before anything is written: what is inherited would change under the reading
  const elements = document.querySelectorAll('html, body, body *');
  if (elements.length > MOST + 2) throw new Error(`the page has more than ${MOST} elements, more than the text spacing check measures, so nothing was checked`);
  for (const el of elements) {
    const style = getComputedStyle(el);
    const size = parseFloat(style.fontSize);
    const higher = [
      ['line-height', style.lineHeight, least.lineHeight], ['letter-spacing', style.letterSpacing, least.letterSpacing],
      ['word-spacing', style.wordSpacing, least.wordSpacing], ...(el.localName === 'p' ? [['margin-block-end', style.marginBlockEnd, least.afterParagraph] as const] : []),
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
    for (const el of own) el.setAttribute(MARK, String(n));
  }
  const sheet = document.createElement('style');
  sheet.textContent = `@layer { ${rules.join('\n')} }`;
  document.head.prepend(sheet);
  if (sheet.sheet === null) throw new Error('the page let no style sheet in, so the text spacing could not be added and nothing was checked');
}

/**
 * A property of a met text's element (or, for the space after it, of its paragraph) whose value isn't the one asked for:
 * `kept`, less, since the page's own won; `unread`, no one length, so it can't be told.
 */
export interface HeldSpacing {
  key: string; // the element's number in Known
  property: (typeof PROPERTIES)[number];
  how: 'kept' | 'unread';
}

/** Reads the spacing back, for each element with a text that was met. Runs in the page, as addTextSpacing. */
export function heldSpacing({ least, known }: { least: typeof TEXT_SPACING; known: Known }): HeldSpacing[] {
  const ROUNDING = 0.02; // px: the browser keeps lengths in 64ths
  const held: HeldSpacing[] = [];
  for (const [el, { n, items }] of known) {
    // a control is judged by its box, and an element the page removed is counted as such
    if (!el.isConnected || ![...items].some((key) => key.includes('#'))) continue;
    const style = getComputedStyle(el);
    const paragraph = el.closest('p');
    const after = paragraph === null ? null : getComputedStyle(paragraph);
    for (const [property, value, min, of] of [
      ['line-height', style.lineHeight, least.lineHeight, style], ['letter-spacing', style.letterSpacing, least.letterSpacing, style],
      ['word-spacing', style.wordSpacing, least.wordSpacing, style], ...(after === null ? [] : [['margin-block-end', after.marginBlockEnd, least.afterParagraph, after] as const]),
    ] as const) {
      const size = parseFloat(of.fontSize);
      const is = value === 'normal' ? 0 : value.endsWith('%') ? (parseFloat(value) / 100) * size : parseFloat(value);
      if (!(is >= min * size - ROUNDING)) held.push({ key: String(n), property, how: Number.isNaN(is) ? 'unread' : 'kept' });
    }
  }
  return held;
}

const HELD = z.array(z.strictObject({
  key: z.string().regex(/^\d{1,6}$/), property: z.enum(PROPERTIES), how: z.enum(['kept', 'unread']),
})).max(80_000) satisfies z.ZodType<HeldSpacing[]>;

/** What `heldSpacing` answered, checked before it is believed. */
export function readHeld(answer: unknown): HeldSpacing[] {
  const read = HELD.safeParse(answer);
  if (read.success) return read.data;
  throw unreadable('text spacing', read.error);
}

/**
 * What the added spacing cuts off: each element whose text or control is whole before and loses something after, or is
 * still in the page and shows nothing. Both are one visit of one page, so an item is told by its element and which of its
 * texts it is, wherever the page puts it by then. What is cut off without the spacing too is taken as meant (an ellipsis,
 * a clamped text, a closed drawer). What can't be compared, and what didn't get the spacing (`held`), is counted in the note
 * (textSpacingNote).
 */
export function textSpacingFaults(before: PageContent, after: PageContent, held: readonly HeldSpacing[] = []): TextSpacingFault[] {
  const not = new Set(held.map((h) => h.key));
  const whole = new Map(before.whole.filter((i) => !not.has(numberOf(i))).map((i) => [i.key, i.name]));
  const faults = new Map<string, TextSpacingFault>();
  const fault = (element: string, by: number | null, name: string) => faults.set(element, { element, by, ...(name === '' ? {} : { text: name.slice(0, 80) }) });
  for (const c of after.cut) if (whole.has(c.key) && (faults.get(c.element)?.by ?? 0) < c.by) fault(c.element, c.by, c.name);
  for (const m of after.missing) if (m.how === 'lost' && whole.has(m.key) && faults.get(m.element)?.by !== null) fault(m.element, null, whole.get(m.key)!);
  return [...faults.values()];
}

/** What the check couldn't judge on this page, in one sentence for the unit's detail; null when there is none. */
export function textSpacingNote(before: PageContent, after: PageContent, held: readonly HeldSpacing[] = []): string | null {
  // the letter spacing that can't be told is counted below, for each text that has it
  const kinds = (Object.keys(after.unjudged) as (keyof Unjudged)[]).filter((k) => k !== 'spacing');
  const has = lookedPast(Object.fromEntries(kinds.map((k) => [k, Math.max(before.unjudged[k], after.unjudged[k])])) as unknown as Unjudged);
  const say = (items: { key: string }[], one: string, more: string) => {
    const n = new Set(items.map(numberOf)).size;
    if (n > 0) has.push(n === 1 ? `1 element ${one}` : `${n} elements ${more}`);
  };
  const there = new Set([...before.whole, ...before.cut, ...before.unsure].map(numberOf));
  say(after.cut.filter((c) => !there.has(numberOf(c))), 'that is there only with the spacing, and cut off', 'that are there only with the spacing, and cut off');
  const asked = new Set([...before.whole, ...before.unsure].map(numberOf));
  for (const property of PROPERTIES) {
    const of = (how: string) => held.filter((h) => h.property === property && h.how === how && asked.has(h.key));
    say(of('kept'), `whose own ${property} kept the spacing out`, `whose own ${property} kept the spacing out`);
    say(of('unread'), `whose ${property} can't be told`, `whose ${property} can't be told`);
  }
  const whole = new Set(before.whole.map((i) => i.key));
  const missing = (how: string) => after.missing.filter((m) => m.how === how && whole.has(m.key));
  say(missing('removed'), 'that is not in the page any more with the spacing', 'that are not in the page any more with the spacing');
  say(missing('hidden'), 'that the page hides with the spacing', 'that the page hides with the spacing');
  say(missing('texts'), 'that has more or fewer texts with the spacing', 'that have more or fewer texts with the spacing');
  return has.length === 0 ? null : `not judged for being cut off by text spacing: ${has.join(', ')}`;
}
