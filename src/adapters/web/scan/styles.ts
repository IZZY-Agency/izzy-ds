// The adoption scan's style reader (owner ruling, 2026-12-04): stylesheets and `<style>` blocks are parsed by the kit's
// own pinned parsers, postcss 8.5.31 (CSS), postcss-scss 4.0.9 (SCSS) and postcss-less 6.0.0 (Less), all kit
// `dependencies`. Parse only: each syntax's `parse` on the text the capped reader returned, with `{ map: false }` and no
// `from` (postcss's Input then never builds a PreviousMap, the only part of it that reads a file), no plugin, no
// processor and nothing from the project. A text a parser refuses is not read at all (the scan names it); there is no
// second reader.
//
// What the parsers don't do is the scan's own logic, here: the tree is walked once, iteratively, with the context
// (inside `@theme`, inside `@page`, under a `:root` / `html` rule, an SCSS nested-property prefix) carried down, so the
// work is linear in the nodes and never walks back up the ancestors.
import postcss, { type AnyNode, type AtRule, type Declaration, type Root, type Rule } from 'postcss';
import postcssLess from 'postcss-less';
import { parse as scssParse } from 'postcss-scss';
import cssTokenize from 'postcss/lib/tokenize';
import scssTokenize from 'postcss-scss/lib/scss-tokenize';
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
}

export type StylesRead =
  | { ok: true; declarations: ScannedDeclaration[]; comments: string[] }
  | { ok: false; line: number; message: string }; // the parser refused the text: line in the text (1-based), its message

interface Context {
  theme: boolean;
  page: boolean;
  root: boolean;
  prefix: string | null; // an SCSS nested property's name (`font` in `font: { family: Arial }`)
}

type Token = [string, string, number?, number?, string?];
type Tokenizer = (input: { css: string }, options: { ignoreErrors: boolean }) => { nextToken(): Token | undefined; endOfFile(): boolean };

const ROOT_SELECTOR = /^(?::root|html)(?:\s*,\s*(?::root|html))*$/i;
// postcss-scss reads `font: { family: Arial }` as a rule whose selector is `font:` (and `font: 12px { … }` as a nested declaration)
const NESTED_PROPERTY = /^(-?[A-Za-z][\w-]*)\s*:$/;
const FLAGS = ['important', 'default', 'global'];
const parsers = { css: postcss.parse, scss: scssParse, less: postcssLess.parse } as const;

/** A stylesheet's declarations, in source order, and its comments' texts; or the parser's refusal. */
export function readStyles(text: string, syntax: StyleSyntax, base = 0, steps: { n: number } = { n: 0 }): StylesRead {
  let root: Root;
  try {
    root = parsers[syntax](text, { map: false });
  } catch (err) {
    const e = err as { name?: unknown; reason?: unknown; line?: unknown; message?: unknown };
    if (e?.name === 'CssSyntaxError' && typeof e.reason === 'string') return { ok: false, line: typeof e.line === 'number' ? e.line : 1, message: e.reason };
    return { ok: false, line: 1, message: String(e?.message ?? err).split('\n')[0]! };
  }
  // postcss drops a leading BOM before parsing: its offsets are one short of the text's
  const shift = base + (root.source?.input.hasBOM === true ? 1 : 0);
  const declarations: ScannedDeclaration[] = [];
  const comments: string[] = [];
  const tokenize: Tokenizer = syntax === 'css' ? cssTokenize : scssTokenize;

  // The comments in a raw piece of source (a value, a selector, a prelude), and the piece with its `//` comments
  // blanked to spaces of their length (CSS has no `//` comment).
  const inRaw = (raw: string): string => {
    if (!raw.includes('/*') && (syntax === 'css' || !raw.includes('//'))) return raw;
    const stream = tokenize({ css: raw }, { ignoreErrors: true });
    let out = '';
    let at = 0;
    while (!stream.endOfFile()) {
      const t = stream.nextToken();
      steps.n++;
      if (t === undefined) break;
      if (t[0] !== 'comment' || t[2] === undefined || t[3] === undefined) continue;
      const start = t[2];
      const end = t[3] + 1;
      const body = raw.slice(start, end);
      comments.push(body);
      if (body.startsWith('//')) {
        out += raw.slice(at, start) + ' '.repeat(end - start);
        at = end;
      }
    }
    return at === 0 ? raw : out + raw.slice(at);
  };

  // The value from its source text: comments counted, `//` comments blanked, trailing comments, flags and spaces cut.
  const valueAt = (local: number, raw: string): string => {
    const v = text.startsWith(raw, local) ? inRaw(raw) : raw;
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
    while (i < text.length && /\s/.test(text[i]!)) i++;
    if (text[i] === ':') i++;
    while (i < text.length && /\s/.test(text[i]!)) i++;
    const raw = (a as AtRule & { value?: string }).value ?? a.params.replace(/^\s*:\s*/, '');
    declare(name, name, false, start, i, raw, ctx);
  };

  const stack: { node: AnyNode; ctx: Context }[] = [];
  const pushChildren = (nodes: readonly AnyNode[] | undefined, ctx: Context) => {
    if (nodes === undefined) return;
    for (let i = nodes.length - 1; i >= 0; i--) stack.push({ node: nodes[i]!, ctx });
  };
  pushChildren(root.nodes, { theme: false, page: false, root: false, prefix: null });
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
        } else pushChildren(rule.nodes, { theme: ctx.theme, page: ctx.page, root: ROOT_SELECTOR.test(selector), prefix: null });
        break;
      }
      case 'atrule': {
        const at = node as AtRule & { variable?: boolean; mixin?: boolean };
        const paramsRaw = (at.raws.params as { raw?: string } | undefined) ?? undefined;
        if (paramsRaw?.raw !== undefined) inRaw(paramsRaw.raw);
        if (syntax === 'less' && at.variable === true) onLessVariable(at, ctx);
        const name = asciiLower(at.name);
        pushChildren(at.nodes, { theme: ctx.theme || name === 'theme', page: ctx.page || name === 'page', root: ctx.root, prefix: null });
        break;
      }
      default:
        break;
    }
  }
  return { ok: true, declarations, comments };
}

// Where `v` up to `end` ends once trailing whitespace is cut.
function trimmed(v: string, end: number, steps: { n: number }): number {
  while (end > 0 && /\s/.test(v[end - 1]!)) {
    steps.n++;
    end--;
  }
  return end;
}
