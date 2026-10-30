// Plain HTML (Plan 4 Task 5): class attributes through htmlparser2. Static style attributes belong to stylelint.
import { Parser } from 'htmlparser2';
import { commentAt, type MarkerComment } from '../suppressions.js';
import { addClassString, newScan, rootState, sitesOf } from './jsx.js';
import type { StyleBlock, StyleSite } from './index.js';

const CLASS_ATTR = /\sclass\s*=\s*(?:"([^"]*)"|'([^']*)')/i;

/** An HTML file read once: each opening tag (its source range and the tag path down to it), its `<style>` blocks and its comments. */
export interface ParsedHtml {
  opens: { start: number; end: number; tags: string[] }[];
  styles: StyleBlock[];
  comments: MarkerComment[]; // HTML comments: tool markers and postcss directives
}

export function parseHtml(text: string, starts: readonly number[]): ParsedHtml {
  const html: ParsedHtml = { opens: [], styles: [], comments: [] };
  const tags: string[] = [];
  let style: string | null = null;
  let lang: string | null = null;
  const parser = new Parser({
    onopentag(name, attribs) {
      tags.push(name);
      html.opens.push({ start: parser.startIndex, end: parser.endIndex, tags: [...tags] });
      if (name === 'style') {
        style = '';
        lang = attribs.lang?.toLowerCase() ?? null;
      }
    },
    ontext(data) {
      if (style !== null) style += data;
    },
    onclosetag(name) {
      tags.pop();
      if (name === 'style' && style !== null) {
        html.styles.push({ css: style, lang });
        style = null;
      }
    },
    oncomment(data) {
      html.comments.push(commentAt(starts, parser.startIndex, parser.endIndex - parser.startIndex + 1, data, 'both'));
    },
  });
  parser.write(text);
  parser.end();
  return html;
}

export function htmlSitesOf(file: string, text: string, html: ParsedHtml, classes?: string[]): StyleSite[] {
  const scan = newScan(file, text, { consts: new Map(), objects: new Map() }, '', undefined, classes);
  for (const tag of html.opens) {
    const m = CLASS_ATTR.exec(text.slice(tag.start, tag.end + 1));
    if (m === null) continue;
    const value = m[1] ?? m[2] ?? '';
    addClassString(scan, value, tag.start + m.index + m[0].length - 1 - value.length, { ...rootState(), tags: tag.tags });
  }
  return sitesOf(scan);
}

/** The hrefs of `<link rel~=stylesheet>` and `<link rel=preload as=style>` elements. */
export function htmlStylesheetLinks(text: string): string[] {
  const hrefs: string[] = [];
  const parser = new Parser({
    onopentag(name, attribs) {
      if (name !== 'link' || !attribs.href) return;
      const rel = (attribs.rel ?? '').toLowerCase().split(/\s+/);
      if (rel.includes('stylesheet') || (rel.includes('preload') && attribs.as?.toLowerCase() === 'style')) hrefs.push(attribs.href);
    },
  });
  parser.write(text);
  parser.end();
  return hrefs;
}
