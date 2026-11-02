// Plain HTML (Plan 4 Task 5): class attributes through htmlparser2. Static style attributes' values belong to stylelint;
// their motion to this scanner, which sees the element (PR #16 round 6, row 13).
import { Parser } from 'htmlparser2';
import { commentAt, type MarkerComment } from '../suppressions.js';
import { addClassString, addStyleDeclarations, inClassGroup, inStyleApplication, markDynamic, newScan, rootState, sitesOf, type ClassSink } from './jsx.js';
import type { StyleBlock, StyleSite } from './index.js';

/**
 * An HTML file read once: each `class` attribute as htmlparser2 parsed it (its value, where the value starts in the
 * file, and the tag path down to its element), its `<style>` blocks and its comments.
 */
export interface ParsedHtml {
  classes: { value: string; start: number; tags: string[]; element: number }[]; // element: which element it is on
  styleAttributes: { value: string; start: number; tags: string[]; element: number }[]; // each `style` attribute, decoded
  styles: StyleBlock[];
  comments: MarkerComment[]; // HTML comments: tool markers and postcss directives
}

// Where an attribute's value starts in `text`, given the attribute's source range (htmlparser2's startIndex at its name,
// endIndex past its value, the closing quote included): after the `=`, the spaces and the opening quote.
function valueStart(text: string, from: number, to: number, quote: string | null | undefined): number {
  const eq = text.indexOf('=', from);
  if (eq === -1 || eq >= to) return to;
  let at = eq + 1;
  while (at < to && /\s/.test(text[at]!)) at++;
  return quote === '"' || quote === "'" ? at + 1 : at;
}

export function parseHtml(text: string, starts: readonly number[]): ParsedHtml {
  const html: ParsedHtml = { classes: [], styleAttributes: [], styles: [], comments: [] };
  const tags: string[] = [];
  let opening = '';
  let element = 0;
  let style: string | null = null;
  let lang: string | null = null;
  const parser = new Parser({
    onopentagname(name) {
      opening = name;
      element++;
    },
    // every class attribute, quoted or not, even a repeated one (Tailwind reads them all from the source)
    onattribute(name, value, quote) {
      if ((name !== 'class' && name !== 'style') || quote === undefined) return;
      const at = { value, start: valueStart(text, parser.startIndex, parser.endIndex, quote), tags: [...tags, opening], element };
      (name === 'class' ? html.classes : html.styleAttributes).push(at);
    },
    onopentag(name, attribs) {
      tags.push(name);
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

export function htmlSitesOf(file: string, text: string, html: ParsedHtml, sink: ClassSink = {}): StyleSite[] {
  const scan = newScan(file, text, { consts: new Map(), objects: new Map() }, '', undefined, sink);
  // An HTML element's class attribute is its static class list (PR #16 round 4). The browser keeps only the first of a
  // repeated attribute (PR #16 round 6, rows 5 and 13): a later one is a group of its own for the value checks, never
  // the element's, and the element's motion is left to the rendered stage.
  const byElement = new Map<number, ParsedHtml['classes']>();
  for (const c of html.classes) {
    const list = byElement.get(c.element);
    if (list === undefined) byElement.set(c.element, [c]);
    else list.push(c);
  }
  for (const [first, ...repeats] of byElement.values()) {
    inClassGroup(scan, first!.start, () => {
      if (repeats.length > 0) markDynamic(scan);
      addClassString(scan, first!.value, first!.start, { ...rootState(), tags: first!.tags });
    }, true);
    for (const c of repeats) inClassGroup(scan, c.start, () => addClassString(scan, c.value, c.start, { ...rootState(), tags: c.tags }));
  }
  // each element's style attribute, for the motion rules only (stylelint judges its values): one element's static
  // inline style, unless it is repeated
  const styled = new Map<number, ParsedHtml['styleAttributes']>();
  for (const a of html.styleAttributes) {
    const list = styled.get(a.element);
    if (list === undefined) styled.set(a.element, [a]);
    else list.push(a);
  }
  for (const [first, ...repeats] of styled.values()) {
    inStyleApplication(scan, () => addStyleDeclarations(scan, first!.value, first!.start, { ...rootState(), tags: first!.tags }, { motionOnly: true, static: true }), repeats.length === 0);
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
