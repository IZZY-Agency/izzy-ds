// Vue single-file components (Plan 4 Task 5): `vue/compiler-sfc` parse, template AST walk.
import { importFromProject, ToolMissingError } from '../../tools.js';
import type { WebProject } from '../../project.js';
import { addClassExpr, addClassString, addStyleDeclarations, addStyleExpr, boundNames, collectBindings, collectClassFns, inClassGroup, inStyleApplication, markDynamic, newScan, parseExpression, rootState, sitesOf, tagPath, walkJs, type ClassSink, type Node, type ScriptLang, type Scan, type State } from './jsx.js';
import { lineOf, lineStarts } from '../lines.js';
import { attributeOffsets } from './entities.js';
import type { StyleBlock, StyleSite } from './index.js';

export interface SfcBlock { content: string; lang?: string; loc: { start: { offset: number } } }
export interface Descriptor {
  template: { ast: Node | null } | null;
  script: SfcBlock | null;
  scriptSetup: SfcBlock | null;
  styles: SfcBlock[];
}
interface Sfc {
  parse(source: string, options?: { filename?: string; templateParseOptions?: { comments?: boolean } }): { descriptor: Descriptor };
}
const loaded = new Map<string, Promise<Sfc>>();

export function loadVue(p: WebProject): Promise<Sfc> {
  let hit = loaded.get(p.dir);
  if (hit === undefined) {
    hit = importFromProject<Sfc & { default?: Sfc }>(p.dir, 'vue/compiler-sfc', p.root)
      .then((m) => (typeof m.parse === 'function' ? m : (m.default as Sfc)))
      .catch((err: unknown) => {
        if (err instanceof ToolMissingError) throw new ToolMissingError('vue', `vue is not installed in the project; .vue files cannot be scanned (${err.message})`);
        throw err;
      });
    loaded.set(p.dir, hit);
    hit.catch(() => loaded.delete(p.dir));
  }
  return hit;
}

export const vueScriptLang = (lang: string | undefined): ScriptLang => (lang === 'ts' || lang === 'tsx' || lang === 'jsx' ? lang : 'js');

// ---- Vue's own v-for pattern ----
// @vue/compiler-core's `forAliasRE`, /([\s\S]*?)\s+(?:in|of)\s+(\S[\s\S]*)/, is unanchored with a lazy prefix and a
// greedy `\s+`, so a v-for value with a long run of whitespace the pattern can't use takes cubic time (probed on 3.5.44:
// 300 spaces 26 ms, 600 spaces 170 ms, 2,000 spaces 1.7 s, 8,000 spaces about 95 s). Vue decodes character references
// in a value first, so `&#32;` is a space and counts as one here (any reference might be: it is enough that a run is
// long). Every value is screened before the compiler sees it; one with a run past MAX_SPACE_RUN is refused. A real
// v-for has a few spaces, at most the indentation of a wrapped line.
// A value the pattern doesn't match at all is quadratic too, whatever its whitespace (hardening round 3, finding 6): the
// lazy prefix retries from every offset (probed on 3.5.44, r3/probes/vue-for-alias.txt: 'a ' 16,000 times, 32,000
// characters, 516 ms; 64,000, 2 s; one that matches, 2.5 ms). Such a value is one Vue calls malformed; past
// MAX_FOR_UNMATCHED characters it is refused.

/** The longest run of whitespace characters and character references a v-for value may hold. */
export const MAX_FOR_SPACE_RUN = 256;
// a character reference, as far as one can be one: `&name;` or `&#digits;` (bounded, so the sticky match is O(1))
const REFERENCE = /&#?[0-9A-Za-z]{1,32};/y;
const isSpace = (c: string) => /\s/.test(c);

/** The longest v-for value with no alias Vue's pattern can match that izzy-ds hands Vue: 4,096 characters, about 8 ms. */
export const MAX_FOR_UNMATCHED = 4096;

/**
 * Whether Vue's forAliasRE surely matches `value` once Vue decodes its character references: a whitespace character, `in` or
 * `of`, a whitespace character, and after it a character that is no whitespace and no part of a reference (a reference
 * might decode to a space). One pass, never the pattern itself: a value it calls false may still match, never the reverse.
 */
export function forAliasMatches(value: string): boolean {
  let last = -1; // the last character that stays no whitespace whatever the references decode to
  for (let i = 0; i < value.length; ) {
    if (value[i] === '&') {
      REFERENCE.lastIndex = i;
      const m = REFERENCE.exec(value);
      i += m === null ? 1 : m[0].length; // a lone `&` is no whitespace, but counting it out only refuses more
    } else {
      if (!isSpace(value[i]!)) last = i;
      i++;
    }
  }
  for (let k = 0; k + 3 < value.length; k++) {
    if (isSpace(value[k]!) && (value.startsWith('in', k + 1) || value.startsWith('of', k + 1)) && isSpace(value[k + 3]!) && last > k + 3) return true;
  }
  return false;
}

/** A v-for value too long or malformed for Vue's own pattern: an error unit, never a hang (hardening row 5). */
export class VForError extends Error {
  constructor(file: string, line: number) {
    super(`${file}:${line}: v-for value too long or malformed to parse safely (a run of more than ${MAX_FOR_SPACE_RUN} whitespace characters or character references, or more than ${MAX_FOR_UNMATCHED.toLocaleString('en-US')} characters with no \`in\` or \`of\` alias, on which Vue's own alias pattern takes super-linear time); izzy-ds can't check this file`);
    this.name = 'VForError';
  }
}

const longestRun = (value: string): number => {
  let run = 0;
  let longest = 0;
  for (let i = 0; i < value.length; ) {
    const c = value[i]!;
    if (c === '&') {
      REFERENCE.lastIndex = i;
      const m = REFERENCE.exec(value);
      if (m !== null) {
        run++;
        i += m[0].length;
      } else {
        run = 0;
        i++;
      }
    } else {
      run = isSpace(c) ? run + 1 : 0;
      i++;
    }
    if (run > longest) longest = run;
  }
  return longest;
};

/**
 * The line of the first `v-for` attribute value (`v-for="…"`, with any modifier or argument: `v-for.x`, `v-for:a`) whose
 * longest run of whitespace is past MAX_FOR_SPACE_RUN, or that is longer than MAX_FOR_UNMATCHED with no alias Vue's pattern
 * surely matches (forAliasMatches); null when none. One pass over the text, each value read once: an
 * occurrence inside text that is no attribute may refuse a file that would parse, only when it too holds such a run.
 */
export function longForValue(text: string): number | null {
  const closed = { '"': true, "'": true }; // whether a closing quote may still be ahead (a missing one is found once)
  let from = 0;
  for (;;) {
    const at = text.indexOf('v-for', from);
    if (at === -1) return null;
    from = at + 5;
    const before = text[at - 1];
    if (before !== undefined && !isSpace(before) && before !== '"' && before !== "'" && before !== '/') continue; // `data-v-for`, `:v-for`
    let i = from;
    if (text[i] === '.' || text[i] === ':') while (i < text.length && !isSpace(text[i]!) && !'=>/"\''.includes(text[i]!)) i++;
    else if (text[i] !== undefined && !isSpace(text[i]!) && text[i] !== '=') continue; // `v-format`
    while (i < text.length && isSpace(text[i]!)) i++;
    if (text[i] !== '=') continue;
    i++;
    while (i < text.length && isSpace(text[i]!)) i++;
    const quote = text[i];
    if (quote !== '"' && quote !== "'") continue;
    if (!closed[quote]) continue;
    const end = text.indexOf(quote, i + 1);
    if (end === -1) {
      closed[quote] = false;
      continue;
    }
    from = end + 1;
    const value = text.slice(i + 1, end);
    if (longestRun(value) > MAX_FOR_SPACE_RUN || (value.length > MAX_FOR_UNMATCHED && !forAliasMatches(value))) return lineOf(lineStarts(text), at);
  }
}

export async function vueDescriptor(file: string, text: string, p: WebProject): Promise<Descriptor> {
  const forLine = longForValue(text);
  if (forLine !== null) throw new VForError(file, forLine);
  // the template's comments kept whatever NODE_ENV is (compiler-core keeps them only in its development build): they
  // carry inline markers
  return (await loadVue(p)).parse(text, { filename: file, templateParseOptions: { comments: true } }).descriptor;
}

export function vueScripts(d: Descriptor): { code: string; lang: ScriptLang }[] {
  return [d.script, d.scriptSetup].flatMap((b) => (b ? [{ code: b.content, lang: vueScriptLang(b.lang) }] : []));
}

// Vue's own node types (@vue/compiler-core NodeTypes).
const ELEMENT = 1;
const ATTRIBUTE = 6;
const DIRECTIVE = 7;

// Parses a directive expression and hands it over with the offset base of its first character; `unread`, when it can't.
function expression(source: string, start: number, use: (n: Node, base: number) => void, unread: () => void = () => {}): void {
  const n = parseExpression(source);
  if (n !== null) use(n, start - 1);
  else unread();
}

// @vue/compiler-core ElementTypes: a plain element, as opposed to a component, a slot or a template
const PLAIN_ELEMENT = 0;

// A static attribute's value: where it starts in the file, after its quote, and where each of its decoded characters is
// written there (PR #16 round 7, row 8: Vue decodes character references).
function attributeValue(value: { content: string; loc: { source: string; start: { offset: number } } }) {
  const quoted = /^["']/.test(value.loc.source) ? 1 : 0;
  const start = value.loc.start.offset + quoted;
  return { start, map: attributeOffsets(value.loc.source.slice(quoted, value.loc.source.length - quoted), value.content, start) };
}

/**
 * Whether an element's class and style attributes are its own (PR #16 rounds 4 and 7): a plain element, never a component
 * (which decides where they go and what joins them); no `v-bind="…"` object or dynamic `:[name]` binding, which may
 * carry either; and no static class or style attribute written twice, one without a value included (round 7, row 4: Vue
 * reports a duplicate attribute). A root element's fallthrough class and style come from each parent that uses the
 * component: the rendered stage judges them.
 */
function ownAttributes(node: VueNode): boolean {
  if (node.tagType !== PLAIN_ELEMENT) return false;
  const props: VueNode[] = node.props ?? [];
  if (props.some((p) => p.type === DIRECTIVE && p.name === 'bind' && (p.arg === undefined || p.arg === null || p.arg.isStatic !== true))) return false;
  const written = props.filter((p) => p.type === ATTRIBUTE && (p.name === 'class' || p.name === 'style')).map((p) => p.name);
  return new Set(written).size === written.length;
}

// A Vue template node: `type` is a @vue/compiler-core NodeTypes number.
type VueNode = Omit<Node, 'type'> & { type: number };

// Every element of a template, in source order, with a stack of its own (PR #16 round 7, row 15).
function walk(root: VueNode, scan: Scan, state: State): void {
  const stack: [VueNode, State][] = [[root, state]];
  while (stack.length > 0) {
    const [node, st] = stack.pop()!;
    const next = visit(node, scan, st);
    const children: unknown[] = node.children ?? [];
    for (let i = children.length - 1; i >= 0; i--) {
      const child = children[i];
      if (typeof child === 'object' && child !== null) stack.push([child as VueNode, next]);
    }
  }
}
function visit(node: VueNode, scan: Scan, st: State): State {
  let next = st;
  if (node.type === ELEMENT) {
    if (node.tag !== 'template') next = { ...st, path: tagPath(st.path, String(node.tag)), element: ownAttributes(node) };
    const element = node.tag !== 'template' && next.element === true;
    // an element's class and :class are one group: the classes it applies together; its static style and its :style
    // bindings are one style application, the static one first (PR #16 rounds 3 and 4); stylelint judges the static
    // one's values
    inClassGroup(scan, node.loc.start.offset, () => inStyleApplication(scan, () => {
      for (const prop of node.props ?? []) {
        if (prop.type === ATTRIBUTE && prop.name === 'style' && prop.value) {
          const { start, map } = attributeValue(prop.value);
          if (map === null) {
            if (scan.app !== undefined) scan.app.unknown = true; // no place in it can be trusted
          } else {
            addStyleDeclarations(scan, prop.value.content, start, next, { motionOnly: true, static: true }, (offset) => map.start(offset));
          }
        }
      }
      for (const prop of node.props ?? []) {
        if (prop.type === ATTRIBUTE && prop.name === 'class' && prop.value) {
          const { start, map } = attributeValue(prop.value);
          addClassString(scan, prop.value.content, start, next, {}, map === null ? undefined : (offset) => map.start(offset));
        } else if (prop.type === DIRECTIVE && prop.name === 'bind' && prop.arg?.isStatic) {
          const arg = prop.arg.content;
          // a same-name shorthand (`:style`, `:class`) binds a name of that name: unknown (PR #16 round 5, row 3)
          const unknownStyle = () => {
            if (scan.app !== undefined) scan.app.unknown = true;
          };
          if (prop.exp?.type !== 4) {
            if (arg === 'class') markDynamic(scan);
            else if (arg === 'style') unknownStyle();
          } else if (arg === 'class') {
            expression(prop.exp.content, prop.exp.loc.start.offset, (n, base) => addClassExpr(scan, n, base, next), () => markDynamic(scan));
          } else if (arg === 'style') {
            expression(prop.exp.content, prop.exp.loc.start.offset, (n, base) => addStyleExpr(scan, n, base, next), unknownStyle);
          }
        }
      }
    }, element), element);
  }
  return next;
}

// The alias part of a `v-for` (`(item, i)` of `(item, i) in items`): the text before its first ` in ` or ` of `. Found
// with single-character boundaries (PR #16 round 6, row 15's audit): `/^([\s\S]*?)\s+(?:in|of)\s+/` backtracks over each
// whitespace run, quadratic on a long one.
export function forAliases(expression: string): string | null {
  const m = /\s(?:in|of)\s/.exec(expression);
  return m === null ? null : expression.slice(0, m.index).trimEnd();
}

// Names a template introduces (v-for aliases, v-slot / # / slot-scope parameters); they shadow script bindings. Read with
// a stack of its own (PR #16 round 7, row 15).
function templateNames(root: VueNode, out: Set<string>): void {
  const stack: VueNode[] = [root];
  while (stack.length > 0) {
    const node = stack.pop()!;
    names(node, out);
    const children: unknown[] = node.children ?? [];
    for (let i = children.length - 1; i >= 0; i--) {
      const child = children[i];
      if (typeof child === 'object' && child !== null) stack.push(child as VueNode);
    }
  }
}
function names(node: VueNode, out: Set<string>): void {
  if (node.type === ELEMENT) {
    for (const prop of node.props ?? []) {
      let source: string | null = null;
      if (prop.type === DIRECTIVE && prop.exp) {
        if (prop.name === 'for') source = forAliases(prop.exp.content);
        else if (prop.name === 'slot') source = prop.exp.content;
      } else if (prop.type === ATTRIBUTE && prop.name === 'slot-scope' && prop.value) {
        source = prop.value.content;
      }
      if (source !== null) for (const name of boundNames(source)) out.add(name);
    }
  }
}

/** The style sites of a parsed SFC, given its script blocks' programs (each with its offset in the file). */
export function vueSitesOf(file: string, text: string, d: Descriptor, blocks: { root: Node; base: number }[], sink: ClassSink = {}): StyleSite[] {
  const shadowed = new Set<string>();
  const ast = d.template?.ast as unknown as VueNode | null | undefined;
  if (ast) templateNames(ast, shadowed);
  const scan = newScan(file, text, collectBindings(blocks, shadowed), '', collectClassFns(blocks.map((b) => b.root), sink.helpers), sink);
  if (ast) walk(ast, scan, rootState());
  // the script blocks too (PR #14 row 9): a class helper called there (`const c = clsx('p-px')`) is a class site
  for (const b of blocks) walkJs(b.root, scan, b.base, rootState());
  return sitesOf(scan);
}

export function vueStyleBlocksOf(d: Descriptor): StyleBlock[] {
  return d.styles.map((s) => ({ css: s.content, lang: typeof s.lang === 'string' ? s.lang.toLowerCase() : null }));
}
