// Where a parsed file's own parsers put its comments and `<style>` blocks, for the inline markers of impeccable's findings
// and of the template scanner's. izzy-ds runs every tool with its inline ignores off and reports each marker itself, so
// only a comment a parser recognises counts: a `<style>` element or an HTML comment inside a template expression's
// string is text, never markup, and authorises nothing. So the comments and style blocks of an Astro, Vue or Svelte file
// come from that framework's parser (its AST), never from an HTML scan of the file (postcss-html's view, which only the
// stylelint findings read: stylelint-run.ts); an HTML file's come from htmlparser2, its parser. What a run keeps of a
// parse is plain data (files.ts).
import { lineOf } from '../lines.js';
import { markupStyleBlocks } from '../preprocessor-compile.js';
import { commentAt, type MarkerComment } from '../suppressions.js';
import { isNode, walkTree, type Node, type ScriptComment } from './jsx.js';
import type { ParsedTemplate } from './parse.js';

/** A `<style>` block: the syntax its comments are read with, its text, and the offset of its first character in the file. */
export interface LocatedStyle {
  lang: string;
  content: string;
  contentStart: number;
}

/** A file's comments (scripts, template expressions, markup) and `<style>` blocks, as its parsers found them. */
export interface MarkerSources {
  comments: MarkerComment[];
  styles: LocatedStyle[];
}

// The lang postcss-html would give a block (markupStyleBlocks): the subtype of `type`, else `lang`, else css.
function styleLang(type: string | undefined, lang: string | undefined): string {
  const sub = (v: string | undefined, re: RegExp) => (v === undefined ? undefined : re.exec(v)?.[1]?.toLowerCase());
  return sub(type, /^\w+\/(?:x-)?(\w+)$/i) ?? sub(lang, /^(\w+)(?:\?.+)?$/) ?? 'css';
}

// Every node anywhere below `root` that `pick` accepts, in source order (walkTree: no recursion over the depth, PR #16
// round 7, row 15), never following a node's `parent`.
function nodesWhere(root: unknown, pick: (n: Node) => boolean): Node[] {
  const out: Node[] = [];
  walkTree(root, null, (node) => {
    if (pick(node)) out.push(node);
    return null;
  }, 'parent');
  return out;
}

const scriptComments = (parsed: ParsedTemplate, comments: readonly ScriptComment[], base: number): MarkerComment[] =>
  comments.map((c) => ({
    body: c.value.trim(),
    offset: base + c.start,
    startLine: lineOf(parsed.starts, base + c.start),
    endLine: lineOf(parsed.starts, base + Math.max(c.end - 1, c.start)),
    reads: 'tools',
    ...(c.type === 'Block' ? { block: true as const } : {}),
  }));
// An HTML comment node from `start` to `end` (`<!--` to `-->`), its text without the delimiters: tool markers and, as
// an HTML file's comments do (html.ts), postcss directives, which speak only to stylelint and izzy-ds rules.
const htmlComment = (parsed: ParsedTemplate, start: number, end: number, body: string): MarkerComment =>
  commentAt(parsed.starts, start, end - start, body, 'both');
const ownComments = (ast: Node) => (Array.isArray(ast.comments) ? (ast.comments as ScriptComment[]) : []);

// Svelte (modern AST): the component's `<style>` (ast.css) and every `<style>` element in its markup (inside
// `<svelte:head>` or an element), whose content Svelte keeps as raw text; Comment nodes are its HTML comments.
function svelteSources(parsed: ParsedTemplate & { kind: 'svelte' }): MarkerSources {
  const attr = (el: Node, name: string): string | undefined => {
    const value = (el.attributes ?? []).find((a: Node) => a.type === 'Attribute' && a.name === name)?.value;
    const text = Array.isArray(value) && value.length === 1 ? value[0]?.data : undefined;
    return typeof text === 'string' ? text : undefined;
  };
  const styles: LocatedStyle[] = [];
  const css = parsed.ast.css as Node | null;
  if (isNode(css) && typeof css.content?.styles === 'string' && typeof css.content.start === 'number') {
    styles.push({ lang: styleLang(attr(css, 'type'), attr(css, 'lang')), content: css.content.styles, contentStart: css.content.start });
  }
  for (const el of nodesWhere(parsed.ast.fragment, (n) => n.type === 'RegularElement' && n.name === 'style')) {
    const nodes = (el.fragment?.nodes ?? []) as Node[];
    if (nodes.length === 0 || !nodes.every((n) => n.type === 'Text')) continue;
    const from = nodes[0]!.start as number;
    styles.push({ lang: styleLang(attr(el, 'type'), attr(el, 'lang')), content: parsed.text.slice(from, nodes.at(-1)!.end as number), contentStart: from });
  }
  const markup = nodesWhere(parsed.ast.fragment, (n) => n.type === 'Comment').map((n) => htmlComment(parsed, n.start, n.end, String(n.data)));
  return { comments: [...markup, ...scriptComments(parsed, ownComments(parsed.ast), 0)], styles };
}

// Vue (compiler-sfc): the SFC's top-level `<style>` blocks (descriptor.styles) and its template AST's comment nodes
// (type 3), with each script block's oxc comments. A `<style>` inside `<template>` is no style block (Vue drops it).
function vueSources(parsed: ParsedTemplate & { kind: 'vue' }): MarkerSources {
  const styles = parsed.descriptor.styles.map((s) => {
    const attrs = (s as { attrs?: Record<string, string | true> }).attrs ?? {};
    const text = (v: string | true | undefined) => (typeof v === 'string' ? v : undefined);
    return { lang: styleLang(text(attrs.type), text(attrs.lang)), content: s.content, contentStart: s.loc.start.offset };
  });
  // the parsed template's nodes (numeric types, nested through `children`): its comments are type 3
  type VueNode = { type: number; children?: VueNode[]; content?: unknown; loc?: { start: { offset: number }; end: { offset: number } } };
  const markup: VueNode[] = [];
  const template = parsed.descriptor.template?.ast as unknown as VueNode | null | undefined;
  // in source order, with a stack of its own (PR #16 round 7, row 15)
  const stack: VueNode[] = template ? [template] : [];
  while (stack.length > 0) {
    const n = stack.pop()!;
    if (n.type === 3 && n.loc !== undefined) markup.push(n);
    const children = n.children ?? [];
    for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]!);
  }
  return {
    comments: [
      ...markup.map((n) => htmlComment(parsed, n.loc!.start.offset, n.loc!.end.offset, String(n.content))),
      ...parsed.scripts().flatMap((s) => scriptComments(parsed, s.comments, s.base)),
    ],
    styles,
  };
}

// Astro (@astrojs/compiler-rs): `<style>` JSX elements anywhere in the body, their content raw text; AstroComment nodes
// are its HTML comments, and the AST's own comments its frontmatter's and expressions'.
function astroSources(parsed: ParsedTemplate & { kind: 'astro' }): MarkerSources {
  const attr = (el: Node, name: string): string | undefined => {
    const a = (el.openingElement?.attributes ?? []).find((x: Node) => x.type === 'JSXAttribute' && x.name?.name === name);
    return typeof a?.value?.value === 'string' ? a.value.value : undefined;
  };
  const styles: LocatedStyle[] = [];
  for (const el of nodesWhere(parsed.ast.body, (n) => n.type === 'JSXElement' && n.openingElement?.name?.name === 'style')) {
    if (!isNode(el.closingElement)) continue; // `<style />`: no content
    const from = el.openingElement.end as number;
    styles.push({ lang: styleLang(attr(el, 'type'), attr(el, 'lang')), content: parsed.text.slice(from, el.closingElement.start), contentStart: from });
  }
  const markup = nodesWhere(parsed.ast.body, (n) => n.type === 'AstroComment').map((n) => htmlComment(parsed, n.start, n.end, String(n.value)));
  return { comments: [...markup, ...scriptComments(parsed, ownComments(parsed.ast), 0)], styles };
}

/** The comments and `<style>` blocks of a parsed file, each from the parser that reads that part of it. */
export function markerSourcesOf(parsed: ParsedTemplate): MarkerSources {
  switch (parsed.kind) {
    case 'script': return { comments: scriptComments(parsed, parsed.script.comments, 0), styles: [] };
    case 'vue': return vueSources(parsed);
    case 'svelte': return svelteSources(parsed);
    case 'astro': return astroSources(parsed);
    case 'html':
      return {
        comments: parsed.html.comments,
        styles: markupStyleBlocks(parsed.text).filter((b) => !b.external).map(({ lang, content, contentStart }) => ({ lang, content, contentStart })),
      };
    default: return { comments: [], styles: [] };
  }
}
