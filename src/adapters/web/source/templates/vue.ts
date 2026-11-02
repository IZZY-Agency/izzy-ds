// Vue single-file components (Plan 4 Task 5): `vue/compiler-sfc` parse, template AST walk.
import { importFromProject, ToolMissingError } from '../../tools.js';
import type { WebProject } from '../../project.js';
import { addClassExpr, addClassString, addStyleDeclarations, addStyleExpr, boundNames, collectBindings, collectClassFns, inClassGroup, inStyleApplication, markDynamic, newScan, parseExpression, rootState, sitesOf, walkJs, type ClassSink, type Node, type ScriptLang, type Scan, type State } from './jsx.js';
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
    hit = importFromProject<Sfc & { default?: Sfc }>(p.dir, 'vue/compiler-sfc')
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

export async function vueDescriptor(file: string, text: string, p: WebProject): Promise<Descriptor> {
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

/**
 * Whether an element's class and style attributes are its own (PR #16 round 4): a plain element, never a component
 * (which decides where they go and what joins them); and no `v-bind="…"` object or dynamic `:[name]` binding, which may
 * carry either. A root element's fallthrough class and style come from each parent that uses the component: the rendered
 * stage judges them.
 */
function ownAttributes(node: VueNode): boolean {
  if (node.tagType !== PLAIN_ELEMENT) return false;
  return !(node.props ?? []).some((p: VueNode) => p.type === DIRECTIVE && p.name === 'bind' && (p.arg === undefined || p.arg === null || p.arg.isStatic !== true));
}

// A Vue template node: `type` is a @vue/compiler-core NodeTypes number.
type VueNode = Omit<Node, 'type'> & { type: number };

function walk(node: VueNode, scan: Scan, st: State): void {
  let next = st;
  if (node.type === ELEMENT) {
    if (node.tag !== 'template') next = { ...st, tags: [...st.tags, node.tag], element: ownAttributes(node) };
    const element = node.tag !== 'template' && next.element === true;
    // an element's class and :class are one group: the classes it applies together; its static style and its :style
    // bindings are one style application, the static one first (PR #16 rounds 3 and 4); stylelint judges the static
    // one's values
    inClassGroup(scan, node.loc.start.offset, () => inStyleApplication(scan, () => {
      for (const prop of node.props ?? []) {
        if (prop.type === ATTRIBUTE && prop.name === 'style' && prop.value) {
          const quoted = /^["']/.test(prop.value.loc.source) ? 1 : 0;
          addStyleDeclarations(scan, prop.value.content, prop.value.loc.start.offset + quoted, next, { motionOnly: true, static: true });
        }
      }
      for (const prop of node.props ?? []) {
        if (prop.type === ATTRIBUTE && prop.name === 'class' && prop.value) {
          const quoted = /^["']/.test(prop.value.loc.source) ? 1 : 0;
          addClassString(scan, prop.value.content, prop.value.loc.start.offset + quoted, next);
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
  for (const child of node.children ?? []) if (typeof child === 'object' && child !== null) walk(child as VueNode, scan, next);
}

// The alias part of a `v-for` (`(item, i)` of `(item, i) in items`): the text before its first ` in ` or ` of `. Found
// with single-character boundaries (PR #16 round 6, row 15's audit): `/^([\s\S]*?)\s+(?:in|of)\s+/` backtracks over each
// whitespace run, quadratic on a long one.
export function forAliases(expression: string): string | null {
  const m = /\s(?:in|of)\s/.exec(expression);
  return m === null ? null : expression.slice(0, m.index).trimEnd();
}

// Names a template introduces (v-for aliases, v-slot / # / slot-scope parameters); they shadow script bindings.
function templateNames(node: VueNode, out: Set<string>): void {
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
  for (const child of node.children ?? []) if (typeof child === 'object' && child !== null) templateNames(child as VueNode, out);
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
