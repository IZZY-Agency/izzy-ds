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
  // The one way a node of the page is read, the same as contentAt's (cut-content.ts), which says why: what the page names
  // stands in for a property of the same name (`<input name="parentElement">` for its form's, `<form name="body">` for the
  // document's). Its own copy, since a function sent to the page can use no helper from outside.
  const natives = new Map<object, Map<PropertyKey, PropertyDescriptor>>(); // each looked up once
  const native = <T extends Node, K extends keyof T>(owner: { prototype: T }, of: NoInfer<T>, name: K): T[K] => {
    let own = natives.get(owner);
    if (own === undefined) natives.set(owner, own = new Map());
    let property = own.get(name);
    if (property === undefined) own.set(name, property = Reflect.getOwnPropertyDescriptor(owner.prototype, name)!);
    return property.get === undefined ? property.value.bind(of) : property.get.call(of);
  };
  const attribute = (el: Element, name: string) => native(Element, el, 'getAttribute')(name);
  const body = native(Document, document, 'body') as HTMLElement | null;
  const first = (selector: string): Element | null => native(Document, document, 'querySelector')(selector);
  const SKIPPED = new Set(['script', 'style', 'template', 'noscript']);
  const ATTRIBUTES = ['aria-label', 'aria-description', 'alt', 'title', 'placeholder'];
  const clean = (s: string) => s.replace(/\s+/g, ' ').trim();
  const pathOf = (el: Element): string => {
    const parts: string[] = [];
    for (let cur: Element | null = el; cur !== null && cur !== body; cur = native(Node, cur, 'parentElement')) {
      const kind = native(Element, cur, 'localName');
      let n = 1;
      for (let sib = native(Element, cur, 'previousElementSibling'); sib !== null; sib = native(Element, sib, 'previousElementSibling')) {
        if (native(Element, sib, 'localName') === kind) n += 1;
      }
      parts.unshift(`${kind}:nth-of-type(${n})`);
    }
    return ['body', ...parts].join(' > ');
  };
  const texts: TextItem[] = [];
  const attrs: TextItem[] = [];
  const attr = (el: Element, name: string, where: string) => {
    const v = attribute(el, name);
    if (v !== null && clean(v) !== '') attrs.push({ kind: 'attr', text: clean(v), where: `attr:${name}@${where}` });
  };
  const visit = (el: Element): void => {
    const kind = native(Element, el, 'localName');
    if (SKIPPED.has(kind) || attribute(el, 'translate')?.trim().toLowerCase() === 'no') return;
    if (chrome !== null && native(Element, el, 'matches')(chrome)) return;
    const where = pathOf(el);
    for (const name of ATTRIBUTES) attr(el, name, where);
    const type = attribute(el, 'type')?.trim().toLowerCase();
    if ((kind === 'input' && (type === 'button' || type === 'submit' || type === 'reset')) || kind === 'button') {
      attr(el, 'value', where);
    }
    for (const child of Array.from(native(Node, el, 'childNodes'))) {
      const nodeType = native(Node, child, 'nodeType');
      if (nodeType === Node.TEXT_NODE) {
        const text = clean(native(Node, child, 'textContent') ?? '');
        if (text !== '') texts.push({ kind: 'text', text, where });
      } else if (nodeType === Node.ELEMENT_NODE) visit(child as Element);
    }
  };
  if (body !== null) visit(body);
  const out = [...texts, ...attrs];
  const title = clean(native(Document, document, 'title'));
  // a title marked translate="no" is runtime data too (the states route's own `<component> · <state>`), like a subtree
  const titleElement = first('title');
  const titleData = titleElement !== null && attribute(titleElement, 'translate')?.trim().toLowerCase() === 'no';
  if (title !== '' && chrome === null && !titleData) out.push({ kind: 'attr', text: title, where: 'title' });
  const meta = first('meta[name="description" i]');
  const description = meta === null ? null : attribute(meta, 'content');
  if (description !== null && clean(description) !== '') {
    out.push({ kind: 'attr', text: clean(description), where: 'meta-description' });
  }
  return out;
}
