// Svelte components (Plan 4 Task 5): `svelte/compiler` parse in modern mode.
import type { WebProject } from '../../project.js';
import { importFromProject, ToolMissingError } from '../../tools.js';
import { cssIdentName } from '../css-ident.js';
import {
  addClassExpr, addClassString, addResolved, addStyleDeclarations, addStyleValue, collectBindings, collectClassFns, inClassGroup, inStyleApplication, isNode, isStyleProperty, patternNames, newScan, resolveParts,
  rootState, sitesOf, underCondition, walkJs, type ClassSink, type Node, type Scan, type ScriptLang, type State,
} from './jsx.js';
import type { StyleBlock, StyleSite } from './index.js';

interface SvelteCompiler {
  parse(source: string, options: { modern: true; filename?: string }): Node;
}
const loaded = new Map<string, Promise<SvelteCompiler>>();

export function loadSvelte(p: WebProject): Promise<SvelteCompiler> {
  let hit = loaded.get(p.dir);
  if (hit === undefined) {
    hit = importFromProject<SvelteCompiler>(p.dir, 'svelte/compiler').catch((err: unknown) => {
      if (err instanceof ToolMissingError) throw new ToolMissingError('svelte', `svelte is not installed in the project; .svelte files cannot be scanned (${err.message})`);
      throw err;
    });
    loaded.set(p.dir, hit);
    hit.catch(() => loaded.delete(p.dir));
  }
  return hit;
}

export async function svelteAst(file: string, text: string, p: WebProject): Promise<Node> {
  return (await loadSvelte(p)).parse(text, { modern: true, filename: file });
}

const ELEMENTS = new Set([
  'RegularElement', 'Component', 'SvelteElement', 'SvelteComponent', 'SvelteSelf', 'SvelteFragment', 'SvelteBoundary', 'SlotElement',
  'TitleElement', 'SvelteHead', 'SvelteBody', 'SvelteWindow', 'SvelteDocument',
]);

type Part = { type: string; start: number; end: number; data?: string; expression?: Node };
const partsOf = (value: unknown): Part[] | null => (Array.isArray(value) ? (value as Part[]) : isNode(value) ? [value as Part] : null);

function classAttribute(node: Node, scan: Scan, st: State): void {
  for (const part of partsOf(node.value) ?? []) {
    if (part.type === 'Text') addClassString(scan, part.data ?? '', part.start, st);
    else if (part.type === 'ExpressionTag') addClassExpr(scan, part.expression, 0, st);
  }
}

// A style directive (`style:padding={…}`, `style:--gap="…"`) or a component's custom-property prop (`<Comp --gap="…">`).
function styleDirective(node: Node, scan: Scan, st: State): void {
  const property = String(node.name);
  if (!isStyleProperty(property)) return;
  const snippet = scan.text.slice(node.start, node.end);
  const parts = partsOf(node.value);
  // `style:x|important` keeps its priority on every branch (PR #16 round 3, row 9)
  const more = Array.isArray(node.modifiers) && node.modifiers.includes('important') ? { important: true } : {};
  if (parts === null) {
    // `style:color` shorthand reads a variable of that name
    addResolved(scan, property, [{ text: property, dynamic: true }], st, snippet, node.start, 0, more);
  } else if (parts.length === 1 && parts[0]!.type === 'ExpressionTag') {
    addStyleValue(scan, property, parts[0]!.expression, 0, st, snippet, node.start, more);
  } else {
    const display = parts.length === 0 ? '' : scan.text.slice(parts[0]!.start, parts[parts.length - 1]!.end);
    const resolved = resolveParts(parts.map((x) => (x.type === 'Text' ? { text: x.data ?? '' } : { expr: x.expression! })), scan, 0, display);
    addResolved(scan, property, resolved, st, snippet, node.start, 0, more);
  }
}

// A Svelte element's `style="…"` attribute: it reaches the element before its style directives, which override it, so
// it joins the element's style application as its static style (PR #16 rounds 3 and 4); stylelint judges its values.
// In a mixed one (`transition: width 200ms; color: {c}`), each expression in a value stands for a run-time part; one
// anywhere else may be any declaration, so the element's motion is the rendered stage's.
function staticStyle(node: Node, scan: Scan, st: State): void {
  const parts = partsOf(node.value);
  if (parts === null || parts.length === 0) return;
  if (parts.every((x) => x.type === 'Text')) {
    addStyleDeclarations(scan, parts.map((x) => x.data ?? '').join(''), parts[0]!.start, st, { motionOnly: true });
    return;
  }
  // each expression as a run of one character the file never holds, as long as its source: offsets stay the file's
  let hole = 0xe000;
  while (scan.text.includes(String.fromCharCode(hole))) hole++;
  const mark = String.fromCharCode(hole);
  const start = parts[0]!.start;
  const css = parts.map((x) => (x.type === 'Text' ? scan.text.slice(x.start, x.end) : mark.repeat(x.end - x.start))).join('');
  let depth = 0;
  let from = 0;
  const declare = (to: number) => {
    const piece = css.slice(from, to);
    const colon = piece.indexOf(':');
    if (colon < 0 || piece.slice(0, colon).includes(mark)) {
      if (piece.includes(mark) && scan.app !== undefined) scan.app.unknown = true;
      return;
    }
    const property = piece.slice(0, colon).trim().toLowerCase();
    const raw = piece.slice(colon + 1).trim();
    const value = raw.replace(/\s*!\s*important$/i, '').replace(new RegExp(`${mark}+`, 'g'), mark);
    if (!isStyleProperty(property)) return;
    const offset = start + from + (piece.length - piece.trimStart().length);
    const resolved = value.includes(mark) ? { text: value, dynamic: false, hole: mark } : { text: value, dynamic: false };
    addResolved(scan, property, [resolved], st, piece.trim(), offset, 0, { motionOnly: true, important: value !== raw.replace(new RegExp(`${mark}+`, 'g'), mark) });
  };
  for (let i = 0; i < css.length; i++) {
    if (css[i] === '(') depth++;
    else if (css[i] === ')') depth--;
    else if (css[i] === ';' && depth === 0) { declare(i); from = i + 1; }
  }
  declare(css.length);
}

// A plain element or `<svelte:element>`, with no spread attribute (which may replace its class and style): its class
// and style attributes are its own (PR #16 round 4). A component decides where they go and what joins them.
const OWN_ELEMENTS = new Set(['RegularElement', 'SvelteElement']);
const ownAttributes = (node: Node) => OWN_ELEMENTS.has(node.type) && !(node.attributes ?? []).some((a: Node) => a.type === 'SpreadAttribute');

function walk(node: unknown, scan: Scan, st: State): void {
  if (Array.isArray(node)) { for (const n of node) walk(n, scan, st); return; }
  if (!isNode(node)) return;
  let next = st;
  if (ELEMENTS.has(node.type)) {
    next = { ...st, tags: [...st.tags, String(node.name)], element: ownAttributes(node) };
    const inner = next;
    // an element's class attribute and class: directives are one group: the classes it applies together; its style
    // attribute and style directives are one style application: they reach the element together (PR #16 round 2)
    inClassGroup(scan, node.start, () => inStyleApplication(scan, () => {
      for (const attr of node.attributes ?? []) if (attr.type === 'Attribute' && attr.name === 'style') staticStyle(attr, scan, inner);
      for (const attr of node.attributes ?? []) {
        if (attr.type === 'Attribute' && attr.name === 'class') classAttribute(attr, scan, inner);
        else if (attr.type === 'StyleDirective') styleDirective(attr, scan, inner);
        else if (attr.type === 'Attribute' && cssIdentName(String(attr.name)).startsWith('--')) styleDirective(attr, scan, inner);
        else if (attr.type === 'ClassDirective') underCondition(scan, () => addClassString(scan, String(attr.name), attr.start + 'class:'.length, inner));
      }
    }, inner.element === true), inner.element === true);
  }
  for (const [k, v] of Object.entries(node)) if (k !== 'attributes' && typeof v === 'object' && v !== null) walk(v, scan, next);
}

export const svelteScriptLang = (script: Node): ScriptLang => {
  const lang = (script.attributes ?? []).find((a: Node) => a.name === 'lang')?.value?.[0]?.data;
  return lang === 'ts' || lang === 'tsx' || lang === 'jsx' ? lang : 'js';
};

export function svelteScripts(ast: Node, text: string): { code: string; lang: ScriptLang }[] {
  return [ast.module, ast.instance].flatMap((s: Node | null) =>
    isNode(s) && isNode(s.content) ? [{ code: text.slice(s.content.start, s.content.end), lang: svelteScriptLang(s) }] : []);
}

export function svelteStyleBlocks(ast: Node): StyleBlock[] {
  const css = ast.css as Node | null;
  if (!css || typeof css.content?.styles !== 'string') return [];
  const lang = (css.attributes ?? []).find((a: Node) => a.name === 'lang')?.value?.[0]?.data;
  return [{ css: css.content.styles, lang: typeof lang === 'string' ? lang.toLowerCase() : null }];
}

// Names a template introduces: {#each} context and index, {@const}, {#snippet} name and parameters, {:then}/{:catch}, let:.
function templateNames(node: unknown, out: Set<string>): void {
  if (Array.isArray(node)) { for (const n of node) templateNames(n, out); return; }
  if (!isNode(node)) return;
  const names = (pattern: unknown) => {
    const found: string[] = [];
    patternNames(pattern, found);
    for (const n of found) out.add(n);
  };
  switch (node.type) {
    case 'EachBlock': names(node.context); if (typeof node.index === 'string') out.add(node.index); break;
    case 'ConstTag': for (const d of node.declaration?.declarations ?? []) names(d.id); break;
    case 'SnippetBlock': names(node.expression); for (const prm of node.parameters ?? []) names(prm); break;
    case 'AwaitBlock': names(node.value); names(node.error); break;
    case 'LetDirective': if (isNode(node.expression)) names(node.expression); else out.add(String(node.name)); break;
    default: break;
  }
  for (const v of Object.values(node)) if (typeof v === 'object' && v !== null) templateNames(v, out);
}

/** The style sites of a parsed Svelte component. */
export function svelteSitesOf(file: string, text: string, ast: Node, sink: ClassSink = {}): StyleSite[] {
  const programs = [ast.module, ast.instance].flatMap((s: Node | null) => (isNode(s) && isNode(s.content) ? [s.content] : []));
  const shadowed = new Set<string>();
  templateNames(ast.fragment, shadowed);
  const scan = newScan(file, text, collectBindings(programs.map((root) => ({ root, base: 0 })), shadowed), '', collectClassFns(programs, sink.helpers), sink);
  walk(ast.fragment, scan, rootState());
  // the script blocks too (PR #14 row 9): offsets in Svelte's AST are the file's own
  for (const program of programs) walkJs(program, scan, 0, rootState());
  return sitesOf(scan);
}
