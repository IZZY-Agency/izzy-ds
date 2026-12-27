// The text spacing check (WCAG 2.2 SC 1.4.12, AA; issue #126): the spacing a reader may set, how it is added to a page, and
// the one place that decides what fails. The suite measures the page (contentAt) before and after, in one visit.
import { elementOf, lookedPast, type ContentItem, type PageContent } from './cut-content.js';

export const TEXT_SPACING_RULE = 'web/text-spacing';

/** The four values of WCAG 1.4.12, set together, each relative to the text's own font size. */
export const TEXT_SPACING = { lineHeight: 1.5, letterSpacing: 0.12, wordSpacing: 0.16, afterParagraph: 2 } as const;

export interface TextSpacingFault {
  element: string;
  by: number; // CSS px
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

const places = (items: readonly ContentItem[]) => new Set(items.map((i) => i.place));

/**
 * What the added spacing cuts off: each element whose text or control is whole before and loses something after, told by
 * its place, since both are one visit of one page. What is cut off without the spacing too is taken as meant (an ellipsis,
 * a clamped text, a closed drawer), and what is there only with the spacing is counted in the note (textSpacingNote).
 */
export function textSpacingFaults(before: PageContent, after: PageContent): TextSpacingFault[] {
  const whole = places(before.whole);
  const faults = new Map<string, TextSpacingFault>();
  for (const c of after.cut) {
    if (!whole.has(c.place) || (faults.get(c.element)?.by ?? 0) >= c.by) continue;
    faults.set(c.element, { element: c.element, by: c.by, ...(c.name === '' ? {} : { text: c.name.slice(0, 80) }) });
  }
  return [...faults.values()];
}

/** What the check couldn't judge on this page, in one sentence for the unit's detail; null when there is none. */
export function textSpacingNote(before: PageContent, after: PageContent): string | null {
  const there = places([...before.whole, ...before.cut]);
  const came = new Set(after.cut.filter((c) => !there.has(c.place)).map(elementOf)).size;
  const has = lookedPast(after.unjudged);
  if (came > 0) has.push(came === 1 ? '1 element that is there only with the spacing, and cut off' : `${came} elements that are there only with the spacing, and cut off`);
  return has.length === 0 ? null : `not judged for being cut off by text spacing: ${has.join(', ')}`;
}
