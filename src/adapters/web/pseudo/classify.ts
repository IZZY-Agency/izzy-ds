import { CLOSE, OPEN } from './transform.js';

export interface TextItem {
  kind: 'text' | 'attr';
  text: string;
  where: string; // CSS path, 'attr:<name>@<path>', 'title', 'meta-description'
}

/** The letters of `text` that sit outside pseudo brackets, given whether a bracket is already open. */
function scan(text: string, open: boolean): { outside: string; open: boolean } {
  let outside = '';
  for (const ch of text) {
    if (ch === OPEN) open = true;
    else if (ch === CLOSE) open = false;
    else if (!open) outside += ch;
  }
  return { outside, open };
}

const hasLetters = (s: string): boolean => /\p{L}/u.test(s);

/** Items whose text has letters outside a pseudo span. A span may continue across text nodes; an attribute never joins one. */
export function hardCoded(items: TextItem[]): TextItem[] {
  const flagged: TextItem[] = [];
  let open = false;
  for (const item of items) {
    if (item.kind === 'attr') {
      if (hasLetters(scan(item.text, false).outside)) flagged.push(item);
      continue;
    }
    const r = scan(item.text, open);
    open = r.open;
    if (hasLetters(r.outside)) flagged.push(item);
  }
  return flagged;
}

export function pseudoPresent(items: TextItem[]): boolean {
  return items.some((i) => i.text.includes(OPEN));
}
