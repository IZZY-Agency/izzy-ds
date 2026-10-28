// Plain HTML (Plan 4 Task 5): class attributes through htmlparser2. Static style attributes belong to stylelint.
import { Parser } from 'htmlparser2';
import { addClassString, newScan, rootState, sitesOf } from './jsx.js';
import type { StyleBlock, StyleSite } from './index.js';

const CLASS_ATTR = /\sclass\s*=\s*(?:"([^"]*)"|'([^']*)')/i;

export function extractHtml(file: string, text: string): StyleSite[] {
  const scan = newScan(file, text, { consts: new Map(), objects: new Map() }, '');
  const tags: string[] = [];
  const parser = new Parser({
    onopentag(name) {
      tags.push(name);
      const start = parser.startIndex;
      const m = CLASS_ATTR.exec(text.slice(start, parser.endIndex + 1));
      if (m === null) return;
      const value = m[1] ?? m[2] ?? '';
      addClassString(scan, value, start + m.index + m[0].length - 1 - value.length, { ...rootState(), tags: [...tags] });
    },
    onclosetag() {
      tags.pop();
    },
  });
  parser.write(text);
  parser.end();
  return sitesOf(scan);
}

export function htmlStyleBlocks(text: string): StyleBlock[] {
  const styles: StyleBlock[] = [];
  let open: string | null = null;
  let lang: string | null = null;
  const parser = new Parser({
    onopentag(name, attribs) { if (name === 'style') { open = ''; lang = attribs.lang?.toLowerCase() ?? null; } },
    ontext(data) { if (open !== null) open += data; },
    onclosetag(name) {
      if (name === 'style' && open !== null) { styles.push({ css: open, lang }); open = null; }
    },
  });
  parser.write(text);
  parser.end();
  return styles;
}
