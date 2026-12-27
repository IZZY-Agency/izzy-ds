// The app-owned text of a rendered page (spec §7.2, the pseudo-locale render pass). It runs in the page through
// `page.evaluate(collectTexts)`, which sends the function's source text, so it uses nothing from outside its own body:
// no import, no helper of this module. Only its types are TypeScript's.
import type { TextItem } from '../pseudo/classify.js';

/**
 * Every text node under `body` in document order, then the attributes `aria-label`, `aria-description`, `alt`, `title`,
 * `placeholder`, `value` on `input[type=button|submit|reset]` and `button[value]`, then `document.title` and
 * `meta[name=description]`. `script`, `style`, `template` and `noscript` are skipped, and so is any `translate="no"`
 * subtree (runtime data). Whitespace runs are collapsed and empty texts dropped. `where` is a tag + `:nth-of-type` path
 * from body (`body > main:nth-of-type(1) > p:nth-of-type(2)`), `attr:<name>@<path>` for an attribute, `title` and
 * `meta-description`. `chrome` selects a gallery's own markup (Storybook's `.sb-wrapper` panels), skipped too, with the
 * document title, which the gallery sets as well (Storybook writes the story id there).
 */
export function collectTexts(chrome: string | null = null): TextItem[] {
  // read by its prototype: an element with the name of a property (`<form name="body">`) stands in for it on the document itself
  const body = Reflect.get(Document.prototype, 'body', document) as HTMLElement | null;
  const first = (selector: string) => Document.prototype.querySelector.call(document, selector);
  const SKIPPED = new Set(['script', 'style', 'template', 'noscript']);
  const ATTRIBUTES = ['aria-label', 'aria-description', 'alt', 'title', 'placeholder'];
  const clean = (s: string) => s.replace(/\s+/g, ' ').trim();
  const pathOf = (el: Element): string => {
    const parts: string[] = [];
    for (let cur: Element | null = el; cur !== null && cur !== body; cur = cur.parentElement) {
      let n = 1;
      for (let sib = cur.previousElementSibling; sib !== null; sib = sib.previousElementSibling) if (sib.localName === cur.localName) n += 1;
      parts.unshift(`${cur.localName}:nth-of-type(${n})`);
    }
    return ['body', ...parts].join(' > ');
  };
  const texts: TextItem[] = [];
  const attrs: TextItem[] = [];
  const attr = (el: Element, name: string, where: string) => {
    const v = el.getAttribute(name);
    if (v !== null && clean(v) !== '') attrs.push({ kind: 'attr', text: clean(v), where: `attr:${name}@${where}` });
  };
  const visit = (el: Element): void => {
    if (SKIPPED.has(el.localName) || el.getAttribute('translate')?.trim().toLowerCase() === 'no') return;
    if (chrome !== null && el.matches(chrome)) return;
    const where = pathOf(el);
    for (const name of ATTRIBUTES) attr(el, name, where);
    const type = el.getAttribute('type')?.trim().toLowerCase();
    if ((el.localName === 'input' && (type === 'button' || type === 'submit' || type === 'reset')) || el.localName === 'button') {
      attr(el, 'value', where);
    }
    for (const child of Array.from(el.childNodes)) {
      if (child.nodeType === Node.TEXT_NODE) {
        const text = clean(child.textContent ?? '');
        if (text !== '') texts.push({ kind: 'text', text, where });
      } else if (child.nodeType === Node.ELEMENT_NODE) visit(child as Element);
    }
  };
  if (body !== null) visit(body);
  const out = [...texts, ...attrs];
  const title = clean(Reflect.get(Document.prototype, 'title', document) as string);
  // a title marked translate="no" is runtime data too (the states route's own `<component> · <state>`), like a subtree
  const titleData = first('title')?.getAttribute('translate')?.trim().toLowerCase() === 'no';
  if (title !== '' && chrome === null && !titleData) out.push({ kind: 'attr', text: title, where: 'title' });
  const description = first('meta[name="description" i]')?.getAttribute('content');
  if (description !== undefined && description !== null && clean(description) !== '') {
    out.push({ kind: 'attr', text: clean(description), where: 'meta-description' });
  }
  return out;
}
