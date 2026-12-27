// The text spacing check (WCAG 2.2 SC 1.4.12, AA; issue #126): the spacing a reader may set, how it is added to a page, and
// the one place that decides what fails. The suite measures the page (contentAt) before and after, in one visit.
import { lookedPast, numberOf, type PageContent, type Unjudged } from './cut-content.js';

export const TEXT_SPACING_RULE = 'web/text-spacing';

/** The four values of WCAG 1.4.12, set together, each relative to the text's own font size. */
export const TEXT_SPACING = { lineHeight: 1.5, letterSpacing: 0.12, wordSpacing: 0.16, afterParagraph: 2 } as const;

export interface TextSpacingFault {
  element: string;
  by: number | null; // CSS px; null when nothing of it is shown at all: it has no box, or sits in one that shows nothing
  text?: string; // the text that loses the most; absent for a control without a name
}

/**
 * Adds the spacing to every element of the page. Runs in the page (`page.evaluate(addTextSpacing, TEXT_SPACING)`), so it
 * uses nothing from outside its own body. The criterion says "at least": a value the page sets higher is kept, or the
 * check would make some text smaller and hide a loss. `line-height: normal` counts as below the minimum.
 *
 * Playwright adds no style sheet of a reader's own, whose !important wins over the page's. This one comes close: in the
 * page's first cascade layer, where !important wins over every other sheet's. A style attribute with !important still
 * wins; axe's avoid-inline-spacing reports those.
 */
export function addTextSpacing(least: typeof TEXT_SPACING): void {
  const MARK = 'data-izzy-ds-text-spacing';
  // a percentage of these two is one of the font size
  const px = (value: string, size: number) => (value.endsWith('%') ? (parseFloat(value) / 100) * size : parseFloat(value) || 0);
  const kept = new Map<string, Element[]>(); // the declarations that keep an element's higher values, and who has them
  // read everything before anything is written: what is inherited would change under the reading
  for (const el of document.querySelectorAll('html, body, body *')) {
    const style = getComputedStyle(el);
    const size = parseFloat(style.fontSize);
    const higher = [
      ['line-height', style.lineHeight, least.lineHeight], ['letter-spacing', style.letterSpacing, least.letterSpacing],
      ['word-spacing', style.wordSpacing, least.wordSpacing], ...(el.localName === 'p' ? [['margin-block-end', style.marginBlockEnd, least.afterParagraph] as const] : []),
    ].filter(([, value, min]) => px(value as string, size) > (min as number) * size).map(([name, value]) => `${name}: ${value} !important;`).join(' ');
    if (higher !== '') kept.set(higher, [...(kept.get(higher) ?? []), el]);
  }
  const rules = [
    `* { line-height: ${least.lineHeight} !important; letter-spacing: ${least.letterSpacing}em !important; word-spacing: ${least.wordSpacing}em !important; }`,
    `p { margin-block-end: ${least.afterParagraph}em !important; }`,
  ];
  let n = 0;
  for (const [declarations, elements] of kept) {
    n += 1;
    rules.push(`[${MARK}="${n}"] { ${declarations} }`);
    for (const el of elements) el.setAttribute(MARK, String(n));
  }
  const sheet = document.createElement('style');
  sheet.textContent = `@layer izzy-ds-text-spacing { ${rules.join('\n')} }`;
  document.head.prepend(sheet);
  if (sheet.sheet === null) throw new Error('the page let no style sheet in, so the text spacing could not be added and nothing was checked');
}

/**
 * What the added spacing cuts off: each element whose text or control is whole before and loses something after, or is
 * still in the page and shows nothing. Both are one visit of one page, so an item is told by its element and which of its
 * texts it is, wherever the page puts it by then. What is cut off without the spacing too is taken as meant (an ellipsis,
 * a clamped text, a closed drawer). What can't be compared is counted in the note (textSpacingNote).
 */
export function textSpacingFaults(before: PageContent, after: PageContent): TextSpacingFault[] {
  const whole = new Map(before.whole.map((i) => [i.key, i.name]));
  const faults = new Map<string, TextSpacingFault>();
  const fault = (element: string, by: number | null, name: string) => faults.set(element, { element, by, ...(name === '' ? {} : { text: name.slice(0, 80) }) });
  for (const c of after.cut) if (whole.has(c.key) && (faults.get(c.element)?.by ?? 0) < c.by) fault(c.element, c.by, c.name);
  for (const m of after.missing) if (m.how === 'lost' && whole.has(m.key) && faults.get(m.element)?.by !== null) fault(m.element, null, whole.get(m.key)!);
  return [...faults.values()];
}

/** What the check couldn't judge on this page, in one sentence for the unit's detail; null when there is none. */
export function textSpacingNote(before: PageContent, after: PageContent): string | null {
  const kinds = Object.keys(after.unjudged) as (keyof Unjudged)[];
  const has = lookedPast(Object.fromEntries(kinds.map((k) => [k, Math.max(before.unjudged[k], after.unjudged[k])])) as unknown as Unjudged);
  const say = (items: { key: string }[], one: string, more: string) => {
    const n = new Set(items.map(numberOf)).size;
    if (n > 0) has.push(n === 1 ? `1 element ${one}` : `${n} elements ${more}`);
  };
  const there = new Set([...before.whole, ...before.cut, ...before.unsure].map(numberOf));
  say(after.cut.filter((c) => !there.has(numberOf(c))), 'that is there only with the spacing, and cut off', 'that are there only with the spacing, and cut off');
  const whole = new Set(before.whole.map((i) => i.key));
  const missing = (how: string) => after.missing.filter((m) => m.how === how && whole.has(m.key));
  say(missing('removed'), 'that is not in the page any more with the spacing', 'that are not in the page any more with the spacing');
  say(missing('hidden'), 'that the page hides with the spacing', 'that the page hides with the spacing');
  say(missing('texts'), 'that has more or fewer texts with the spacing', 'that have more or fewer texts with the spacing');
  return has.length === 0 ? null : `not judged for being cut off by text spacing: ${has.join(', ')}`;
}
