// The adoption scan's style reader (owner ruling, 2026-12-04): stylesheets and `<style>` blocks are parsed by the kit's
// own pinned parsers, postcss 8.5.31 (CSS), postcss-scss 4.0.9 (SCSS) and postcss-less 6.0.0 (Less), all kit
// `dependencies`. Parse only: each syntax's `parse` on the text the capped reader returned, with `{ map: false }` and no
// `from`, no plugin, no processor and nothing from the project. postcss's Input then builds no PreviousMap. The one
// Input the scan doesn't build, postcss-less's restart on the rest of the text after a `//` comment holding a quote, has
// no `from` either, and postcss 8.5.31's PreviousMap reads no file without one (lib/previous-map.js `loadFile`).
// A text a parser refuses, or one whose reading throws for any reason, is not read at all (the scan names it); there is
// no second reader.
//
// What the parsers don't do is the scan's own logic, here: the tree is walked once, iteratively, with the context
// (inside `@theme`, inside `@page`, under a `:root` / `html` rule, inside a descriptor block, an SCSS nested-property
// prefix) carried down, so the work is linear in the nodes and never walks back up the ancestors. Neither postcss-scss
// nor postcss-less takes a `//` comment out of a value (`4px// old` is one word to both, and postcss-less keeps every
// `//` comment in the value), so the scan finds the comments in a value's source text itself: lineComments(), one
// linear pass over strings, unquoted url() and comments, which never throws.
import postcss, { type AnyNode, type AtRule, type Declaration, type Root, type Rule } from 'postcss';
import postcssLess from 'postcss-less';
import { parse as scssParse } from 'postcss-scss';
import { asciiLower, soleName } from '../source/css-tokens.js';

export type StyleSyntax = 'css' | 'scss' | 'less';

export interface ScannedDeclaration {
  prop: string; // the name as CSS reads it: an identifier decoded (`--br\61 nd` is `--brand`), `$gap`, `@gap`, a hack kept (`_margin-left`), an SCSS nested property composed (`font-family`), or as written when interpolated
  written: string; // the name as written, as stylelint's rules see it with the hack character in front (`family` in `font: { family: … }`)
  standard: boolean; // a CSS property name: not `$x`, `@x`, interpolated or a Less merge (`x+`), as stylelint's isStandardSyntaxProperty reads it
  value: string; // the source text of the value, comments inside kept, `//` comments blanked, trailing comments and `!important` / `!default` / `!global` cut
  offset: number; // of the name's first character (the hack character when there is one), in the text plus `base`
  valueOffset: number; // of the value's first character
  inTheme: boolean; // inside a Tailwind `@theme` block, at any depth
  inPage: boolean; // inside `@page`, at any depth
  inRoot: boolean; // in a rule whose selector is `:root` or `html`, directly or through at-rules only (`:root { @media … { --x } }`)
  descriptor: boolean; // a descriptor of `@font-face`, `@font-palette-values`, `@counter-style`, `@property` or `@font-feature-values`: it describes the at-rule, it uses nothing
}

export type StylesRead =
  | { ok: true; declarations: ScannedDeclaration[]; comments: string[] }
  | { ok: false; offset: number | null; message: string }; // refused: where (in the text plus `base`; null when not known), and why

interface Context {
  theme: boolean;
  page: boolean;
  root: boolean;
  descriptors: boolean;
  prefix: string | null; // an SCSS nested property's name (`font` in `font: { family: Arial }`)
}

const ROOT_SELECTOR = /^(?::root|html)(?:\s*,\s*(?::root|html))*$/i;
// postcss-scss reads `font: { family: Arial }` as a rule whose selector is `font:` (and `font: 12px { … }` as a nested declaration)
const NESTED_PROPERTY = /^(-?[A-Za-z][\w-]*)\s*:$/;
// At-rules whose block holds descriptors, not property declarations (css-fonts-4, css-counter-styles-3, css-properties-values-api-1)
const DESCRIPTOR_BLOCKS = new Set(['font-face', 'font-palette-values', 'counter-style', 'property', 'font-feature-values']);
const FLAGS = ['important', 'default', 'global'];
const parsers = { css: postcss.parse, scss: scssParse, less: postcssLess.parse } as const;

/** A stylesheet's declarations, in source order, and its comments' texts; or why it is not read. */
export function readStyles(text: string, syntax: StyleSyntax, base = 0, steps: { n: number } = { n: 0 }): StylesRead {
  try {
    return walk(parsers[syntax](text, { map: false }), text, syntax, base, steps);
  } catch (err) {
    return refusal(err, text, base);
  }
}

// A parser's CssSyntaxError carries its line and column in the text it was tokenizing: the whole input, or for
// postcss-less after a restart, the rest of it (a suffix). postcss counts lines at LF only; the offset is converted back
// so the scan's own line index (CR, LF and CRLF) gives the line.
function refusal(err: unknown, text: string, base: number): StylesRead {
  const e = err as { name?: unknown; reason?: unknown; line?: unknown; column?: unknown; source?: unknown; message?: unknown } | null;
  if (e?.name === 'CssSyntaxError' && typeof e.reason === 'string') {
    let offset: number | null = null;
    const source = typeof e.source === 'string' ? e.source : null;
    if (source !== null && typeof e.line === 'number' && typeof e.column === 'number' && text.endsWith(source)) {
      let at = 0;
      for (let line = 1; line < e.line && at !== -1; line++) {
        at = source.indexOf('\n', at);
        if (at !== -1) at++;
      }
      if (at !== -1) offset = base + (text.length - source.length) + at + e.column - 1;
    }
    return { ok: false, offset, message: e.reason };
  }
  const message = e !== null && typeof e === 'object' && typeof e.message === 'string' ? e.message : String(err);
  return { ok: false, offset: null, message: message.split('\n')[0]! };
}

function walk(root: Root, text: string, syntax: StyleSyntax, base: number, steps: { n: number }): StylesRead {
  // the parser's coordinates are those of its Input's text, which has no BOM; a reported offset is the text's
  const css = root.source?.input.css ?? text;
  const shift = base + (text.length - css.length);
  const declarations: ScannedDeclaration[] = [];
  const comments: string[] = [];
  const line = syntax !== 'css';

  // The comments in a raw piece of source (a value, a selector, a prelude), and the piece with its `//` comments
  // blanked to spaces of their length.
  const inRaw = (raw: string): string => {
    if (!raw.includes('/*') && (!line || !raw.includes('//'))) return raw;
    const found = sourceComments(raw, line, steps);
    for (const [s, e] of found.comments) comments.push(raw.slice(s, e)); // no spread: a value may hold any number of comments (T02)
    return found.blanked;
  };

  // The value from its source text: comments counted, `//` comments blanked, trailing comments, flags and spaces cut.
  const valueAt = (local: number, raw: string): string => {
    const v = css.startsWith(raw, local) ? inRaw(raw) : raw;
    let end = v.length;
    for (;;) {
      end = trimmed(v, end, steps);
      if (end >= 4 && v.startsWith('*/', end - 2)) {
        const open = v.lastIndexOf('/*', end - 4);
        if (open !== -1) {
          steps.n += end - open;
          end = open;
          continue;
        }
      }
      const at = end;
      const flag = FLAGS.find((f) => end >= f.length && asciiLower(v.slice(end - f.length, end)) === f);
      if (flag === undefined) break;
      const bang = trimmed(v, end - flag.length, steps);
      if (bang === 0 || v[bang - 1] !== '!') {
        end = at;
        break;
      }
      end = bang - 1;
    }
    return end === v.length ? v : v.slice(0, end);
  };

  const declare = (prop: string, written: string, standard: boolean, local: number, valueLocal: number, raw: string, ctx: Context) => {
    declarations.push({
      prop,
      written,
      standard,
      value: valueAt(valueLocal, raw),
      offset: local + shift,
      valueOffset: valueLocal + shift,
      inTheme: ctx.theme,
      inPage: ctx.page,
      inRoot: ctx.root,
      descriptor: ctx.descriptors,
    });
  };

  const onDecl = (d: Declaration, ctx: Context) => {
    const start = d.source?.start?.offset;
    if (start === undefined) return;
    const before = d.raws.before ?? '';
    // postcss moves a leading `_` or `*` hack into raws.before; the node starts at the hack character
    const hack = before.endsWith('_') || before.endsWith('*') ? before.slice(-1) : '';
    const written = hack + d.prop;
    const standard = !/^[$@]/.test(d.prop) && !/[#@]\{/.test(d.prop) && !/\+_?$/.test(d.prop);
    let name = d.prop.includes('\\') && standard ? (soleName(d.prop) ?? d.prop) : d.prop;
    if (ctx.prefix !== null) name = `${ctx.prefix}-${name}`;
    const between = d.raws.between ?? ':';
    inRaw(between);
    const rawValue = (d.raws.value as { raw?: string; scss?: string } | undefined) ?? undefined;
    const raw = rawValue?.scss ?? rawValue?.raw ?? d.value;
    declare(hack + name, written, standard, start, start + written.length + between.length, raw, ctx);
  };

  // A Less variable (`@gap: 4px`) is an at-rule in postcss-less
  const onLessVariable = (a: AtRule, ctx: Context) => {
    const start = a.source?.start?.offset;
    if (start === undefined) return;
    const name = `@${a.name}`;
    let i = start + name.length;
    while (i < css.length && /\s/.test(css[i]!)) i++;
    if (css[i] === ':') i++;
    while (i < css.length && /\s/.test(css[i]!)) i++;
    const raw = (a as AtRule & { value?: string }).value ?? a.params.replace(/^\s*:\s*/, '');
    declare(name, name, false, start, i, raw, ctx);
  };

  const stack: { node: AnyNode; ctx: Context }[] = [];
  const pushChildren = (nodes: readonly AnyNode[] | undefined, ctx: Context) => {
    if (nodes === undefined) return;
    for (let i = nodes.length - 1; i >= 0; i--) stack.push({ node: nodes[i]!, ctx });
  };
  pushChildren(root.nodes, { theme: false, page: false, root: false, descriptors: false, prefix: null });
  while (stack.length > 0) {
    const { node, ctx } = stack.pop()!;
    steps.n++;
    switch (node.type) {
      case 'comment':
        comments.push(node.text);
        break;
      case 'decl': {
        onDecl(node, ctx);
        const nested = node as Declaration & { isNested?: boolean; nodes?: AnyNode[] };
        if (nested.isNested === true) pushChildren(nested.nodes, { ...ctx, prefix: ctx.prefix === null ? node.prop : `${ctx.prefix}-${node.prop}` });
        break;
      }
      case 'rule': {
        const rule = node as Rule;
        const selectorRaw = (rule.raws.selector as { raw?: string; scss?: string } | undefined) ?? undefined;
        if (selectorRaw !== undefined) inRaw(selectorRaw.scss ?? selectorRaw.raw ?? '');
        const selector = rule.selector.trim();
        const nestedProperty = syntax === 'scss' ? NESTED_PROPERTY.exec(selector) : null;
        if (nestedProperty !== null) {
          pushChildren(rule.nodes, { ...ctx, prefix: ctx.prefix === null ? nestedProperty[1]! : `${ctx.prefix}-${nestedProperty[1]!}` });
        } else pushChildren(rule.nodes, { ...ctx, root: ROOT_SELECTOR.test(selector), prefix: null });
        break;
      }
      case 'atrule': {
        const at = node as AtRule & { variable?: boolean; mixin?: boolean };
        const paramsRaw = (at.raws.params as { raw?: string } | undefined) ?? undefined;
        if (paramsRaw?.raw !== undefined) inRaw(paramsRaw.raw);
        if (syntax === 'less' && at.variable === true) onLessVariable(at, ctx);
        const name = asciiLower(at.name);
        pushChildren(at.nodes, {
          theme: ctx.theme || name === 'theme',
          page: ctx.page || name === 'page',
          root: ctx.root,
          descriptors: ctx.descriptors || DESCRIPTOR_BLOCKS.has(name),
          prefix: null,
        });
        break;
      }
      default:
        break;
    }
  }
  return { ok: true, declarations, comments };
}

/**
 * The comments in a piece of source, as [start, end) spans, and the piece with its `//` comments (when `line`)
 * blanked to spaces of their length. Strings (a backslash escapes, a line end closes an unclosed one) and unquoted
 * url() hold no comment. One forward pass; it never throws.
 */
export function sourceComments(raw: string, line: boolean, steps: { n: number } = { n: 0 }): { comments: [number, number][]; blanked: string } {
  const comments: [number, number][] = [];
  let blanked = '';
  let kept = 0;
  let i = 0;
  const lineEnd = (from: number) => {
    let j = from;
    while (j < raw.length && raw[j] !== '\n' && raw[j] !== '\r' && raw[j] !== '\f') j++;
    return j;
  };
  while (i < raw.length) {
    steps.n++;
    const c = raw[i]!;
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < raw.length && raw[j] !== c && raw[j] !== '\n' && raw[j] !== '\r' && raw[j] !== '\f') j += raw[j] === '\\' ? 2 : 1;
      steps.n += j - i;
      i = j + 1;
    } else if ((c === 'u' || c === 'U') && asciiLower(raw.slice(i, i + 4)) === 'url(' && !/[\w-]/.test(raw[i - 1] ?? '')) {
      let j = i + 4;
      while (j < raw.length && /\s/.test(raw[j]!)) j++;
      if (raw[j] === '"' || raw[j] === "'") {
        i = j;
        continue;
      }
      while (j < raw.length && raw[j] !== ')') j += raw[j] === '\\' ? 2 : 1;
      steps.n += j - i;
      i = j + 1;
    } else if (c === '/' && raw[i + 1] === '*') {
      const close = raw.indexOf('*/', i + 2);
      const end = close === -1 ? raw.length : close + 2;
      comments.push([i, end]);
      steps.n += end - i;
      i = end;
    } else if (line && c === '/' && raw[i + 1] === '/') {
      const end = lineEnd(i);
      comments.push([i, end]);
      blanked += raw.slice(kept, i) + ' '.repeat(end - i);
      kept = end;
      steps.n += end - i;
      i = end;
    } else i++;
  }
  return { comments, blanked: kept === 0 ? raw : blanked + raw.slice(kept) };
}

// Where `v` up to `end` ends once trailing whitespace is cut.
function trimmed(v: string, end: number, steps: { n: number }): number {
  while (end > 0 && /\s/.test(v[end - 1]!)) {
    steps.n++;
    end--;
  }
  return end;
}
