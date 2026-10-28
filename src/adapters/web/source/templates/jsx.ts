// The shared expression scanner (Plan 4 Task 5): style objects and class strings in oxc-style ESTree nodes.
// JSX/TSX use it directly; the Astro, Vue and Svelte scanners hand it their embedded expressions.
import { parseSync } from 'oxc-parser';
import { groupsOf } from '../constrained.js';
import { parseArbitrary } from '../tailwind.js';
import type { StyleSite } from './index.js';

// An ESTree node as oxc-parser, the Astro compiler and Svelte produce it.
export interface Node {
  type: string;
  start: number;
  end: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  [key: string]: any;
}
export const isNode = (v: unknown): v is Node =>
  typeof v === 'object' && v !== null && typeof (v as { type?: unknown }).type === 'string';

export interface Scan {
  file: string;
  text: string;
  consts: ReadonlyMap<string, string | number>;
  numberUnit: 'px' | ''; // React appends px to a number; Vue, Svelte and Astro do not
  found: { offset: number; site: StyleSite }[];
  seen: Set<string>;
  lineStarts: number[];
}
export interface State {
  fn: string | null;
  tags: string[];
}
export const rootState = (): State => ({ fn: null, tags: [] });

export function newScan(file: string, text: string, consts: ReadonlyMap<string, string | number>, numberUnit: 'px' | ''): Scan {
  const lineStarts = [0];
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) lineStarts.push(i + 1);
  return { file, text, consts, numberUnit, found: [], seen: new Set(), lineStarts };
}
export function lineAt(scan: Scan, offset: number): number {
  let lo = 0;
  let hi = scan.lineStarts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (scan.lineStarts[mid]! <= offset) lo = mid;
    else hi = mid - 1;
  }
  return lo + 1;
}
export const sitesOf = (scan: Scan): StyleSite[] => scan.found.sort((a, b) => a.offset - b.offset).map((f) => f.site);
const symbolOf = (st: State) => st.fn ?? (st.tags.join('>') || '<root>');

function push(scan: Scan, key: string, offset: number, st: State, site: Omit<StyleSite, 'file' | 'line' | 'symbol'>): void {
  if (scan.seen.has(key)) return;
  scan.seen.add(key);
  const full: StyleSite = { file: scan.file, line: lineAt(scan, offset), symbol: symbolOf(st), ...site };
  if (full.dynamic !== true) delete full.dynamic;
  scan.found.push({ offset, site: full });
}

// ---- parsing ----

export type ScriptLang = 'ts' | 'js' | 'tsx' | 'jsx';
export function parseProgram(code: string, lang: ScriptLang): Node {
  return parseSync(`block.${lang}`, code, { lang, preserveParens: false }).program as unknown as Node;
}
/** An expression as a node whose offsets are relative to the start of `code` plus one (the opening paren); base = start - 1. */
export function parseExpression(code: string): Node | null {
  const stmt = (parseSync('expression.ts', `(${code}\n)`, { lang: 'ts', preserveParens: false }).program as unknown as Node).body?.[0];
  return stmt?.type === 'ExpressionStatement' ? (stmt.expression as Node) : null;
}

const WRAPPERS = new Set(['TSAsExpression', 'TSNonNullExpression', 'TSSatisfiesExpression', 'ParenthesizedExpression', 'TSTypeAssertion']);
const unwrap = (n: Node): Node => {
  let cur = n;
  while (WRAPPERS.has(cur.type) && isNode(cur.expression)) cur = cur.expression;
  return cur;
};

// ---- same-file constants ----

function patternNames(p: unknown, out: string[]): void {
  if (!isNode(p)) return;
  switch (p.type) {
    case 'Identifier': out.push(p.name); break;
    case 'ObjectPattern': for (const prop of p.properties ?? []) patternNames(prop.type === 'RestElement' ? prop.argument : prop.value, out); break;
    case 'ArrayPattern': for (const el of p.elements ?? []) patternNames(el, out); break;
    case 'AssignmentPattern': patternNames(p.left, out); break;
    case 'RestElement': patternNames(p.argument, out); break;
    case 'TSParameterProperty': patternNames(p.parameter, out); break;
    default: break;
  }
}
const FUNCTIONS = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression']);

function literalOf(init: Node | null | undefined): string | number | undefined {
  if (!isNode(init)) return undefined;
  const n = unwrap(init);
  if (n.type === 'Literal' && (typeof n.value === 'string' || typeof n.value === 'number')) return n.value;
  if (n.type === 'UnaryExpression' && (n.operator === '-' || n.operator === '+') && isNode(n.argument)
    && n.argument.type === 'Literal' && typeof n.argument.value === 'number') return n.operator === '-' ? -n.argument.value : n.argument.value;
  if (n.type === 'TemplateLiteral' && n.expressions.length === 0) return n.quasis[0]?.value.cooked ?? undefined;
  return undefined;
}

/** `const NAME = <literal>` bindings in the tree whose name is bound exactly once (a shadowed name is not trusted). */
export function collectConsts(root: unknown): Map<string, string | number> {
  const bound = new Map<string, number>();
  const literals = new Map<string, string | number>();
  const bind = (names: string[]) => { for (const n of names) bound.set(n, (bound.get(n) ?? 0) + 1); };
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) { for (const n of node) visit(n); return; }
    if (!isNode(node)) return;
    if (node.type === 'VariableDeclaration') {
      for (const d of node.declarations ?? []) {
        const names: string[] = [];
        patternNames(d.id, names);
        bind(names);
        const value = node.kind === 'const' && d.id?.type === 'Identifier' ? literalOf(d.init) : undefined;
        if (value !== undefined) literals.set(d.id.name, value);
      }
    } else if (FUNCTIONS.has(node.type)) {
      const names: string[] = [];
      for (const prm of node.params ?? []) patternNames(prm, names);
      bind(names);
    } else if (node.type === 'CatchClause') {
      const names: string[] = [];
      patternNames(node.param, names);
      bind(names);
    }
    for (const v of Object.values(node)) if (typeof v === 'object' && v !== null) visit(v);
  };
  visit(root);
  for (const name of [...literals.keys()]) if ((bound.get(name) ?? 0) !== 1) literals.delete(name);
  return literals;
}

// ---- class strings ----

const CLASS_FNS = new Set(['cn', 'clsx', 'cva', 'twMerge', 'classNames', 'tw']);
const CLASS_ATTRS = new Set(['className', 'class', 'class:list', 'classList']);

/** Records each Tailwind arbitrary value in `value`, which starts at `start` in the file. */
export function addClassString(scan: Scan, value: string, start: number, st: State): void {
  for (const m of value.matchAll(/\S+/g)) {
    const token = m[0];
    if (!token.includes('[') && !token.includes('(')) continue;
    const arb = parseArbitrary(token);
    if (arb === null || arb.property === null) continue;
    const at = start + m.index;
    push(scan, `c:${at}`, at, st, { kind: 'class', property: arb.property, value: arb.value, snippet: token });
  }
}

// Each static part of a template literal with its file offset. Quasi nodes carry no offsets in oxc's output, so
// walk the source: a quasi runs to the `${`, then the expression, then `}`.
function templateParts(scan: Scan, n: Node, base: number): { text: string; start: number }[] {
  const parts: { text: string; start: number }[] = [];
  let pos = n.start + base + 1;
  n.quasis.forEach((q: Node, i: number) => {
    parts.push({ text: q.value.cooked ?? q.value.raw, start: pos });
    const expr = n.expressions[i] as Node | undefined;
    if (expr !== undefined) pos = scan.text.indexOf('}', expr.end + base) + 1;
  });
  return parts;
}

const calleeName = (n: Node): string | null => (n.type === 'Identifier' ? n.name : null);

/** Class strings in an expression: literals, template parts, branches, arrays, object keys and class-helper calls. */
export function addClassExpr(scan: Scan, node: unknown, base: number, st: State): void {
  if (!isNode(node)) return;
  const n = unwrap(node);
  switch (n.type) {
    case 'Literal':
      if (typeof n.value === 'string') addClassString(scan, n.value, n.start + base + 1, st);
      break;
    case 'TemplateLiteral':
      for (const p of templateParts(scan, n, base)) addClassString(scan, p.text, p.start, st);
      break;
    case 'ConditionalExpression':
      addClassExpr(scan, n.consequent, base, st);
      addClassExpr(scan, n.alternate, base, st);
      break;
    case 'LogicalExpression':
    case 'BinaryExpression':
      addClassExpr(scan, n.left, base, st);
      addClassExpr(scan, n.right, base, st);
      break;
    case 'ArrayExpression':
      for (const el of n.elements) addClassExpr(scan, el, base, st);
      break;
    case 'SpreadElement':
      addClassExpr(scan, n.argument, base, st);
      break;
    case 'ObjectExpression':
      for (const p of n.properties) {
        if (p.type !== 'Property') continue;
        if (p.computed) addClassExpr(scan, p.key, base, st);
        else if (p.key.type === 'Identifier') addClassString(scan, p.key.name, p.key.start + base, st);
        else addClassExpr(scan, p.key, base, st);
      }
      break;
    case 'CallExpression': addClassCall(scan, n, base, st); break;
    case 'TaggedTemplateExpression':
      if (calleeName(n.tag) !== null && CLASS_FNS.has(calleeName(n.tag)!)) addClassExpr(scan, n.quasi, base, st);
      break;
    default: break;
  }
}

// Every string in a cva config, except object keys (variant names).
function addDeepStrings(scan: Scan, node: unknown, base: number, st: State): void {
  if (!isNode(node)) return;
  const n = unwrap(node);
  if (n.type === 'ObjectExpression') {
    for (const p of n.properties) addDeepStrings(scan, p.type === 'Property' ? p.value : p.argument, base, st);
  } else if (n.type === 'ArrayExpression') {
    for (const el of n.elements) addDeepStrings(scan, el, base, st);
  } else {
    addClassExpr(scan, n, base, st);
  }
}

function addClassCall(scan: Scan, n: Node, base: number, st: State): void {
  const name = calleeName(n.callee);
  if (name === null || !CLASS_FNS.has(name)) return;
  n.arguments.forEach((arg: Node, i: number) => {
    if (name === 'cva' && i > 0) addDeepStrings(scan, arg, base, st);
    else addClassExpr(scan, arg, base, st);
  });
}

// ---- style values ----

const UNITLESS = new Set(['font-weight', 'line-height']);
const UNITS = new Set(['px', 'rem', 'em', '%', 'ch', 'vw', 'vh', 'vi', 'vb', 'vmin', 'vmax', 'dvh', 'dvw', 'svh', 'svw', 'lvh', 'lvw', 's', 'ms', 'pt', 'cm', 'mm', 'in', 'cqw', 'cqh', 'cqi', 'cqb']);

export interface Resolved {
  text: string;
  dynamic: boolean;
}
const numText = (scan: Scan, n: number, property: string): Resolved => ({
  text: n === 0 || UNITLESS.has(property) || scan.numberUnit === '' ? String(n) : `${n}${scan.numberUnit}`,
  dynamic: false,
});

/** A value assembled from static text and expressions: only the final unit is known. */
export function resolveParts(parts: ({ text: string } | { expr: Node })[], scan: Scan, base: number): Resolved[] {
  if (parts.every((p) => 'text' in p)) return [{ text: parts.map((p) => (p as { text: string }).text).join(''), dynamic: false }];
  const first = parts[0];
  if (first !== undefined && 'text' in first && /^\s*var\(/.test(first.text)) return []; // a token reference built at run time
  const last = parts[parts.length - 1];
  if (last !== undefined && 'text' in last && UNITS.has(last.text.trim().toLowerCase())) return [{ text: `1${last.text.trim()}`, dynamic: false }];
  const lo = Math.min(...parts.filter((p): p is { expr: Node } => 'expr' in p).map((p) => p.expr.start));
  return [{ text: scan.text.slice(lo + base, Math.max(...parts.filter((p): p is { expr: Node } => 'expr' in p).map((p) => p.expr.end)) + base), dynamic: true }];
}

export function resolveValue(scan: Scan, node: unknown, base: number, property: string): Resolved[] {
  if (!isNode(node)) return [];
  const n = unwrap(node);
  const dynamic = (): Resolved[] => [{ text: scan.text.slice(n.start + base, n.end + base), dynamic: true }];
  switch (n.type) {
    case 'Literal':
      if (typeof n.value === 'string') return [{ text: n.value, dynamic: false }];
      if (typeof n.value === 'number') return [numText(scan, n.value, property)];
      return n.value === null || typeof n.value === 'boolean' ? [] : dynamic();
    case 'UnaryExpression': {
      const v = literalOf(n);
      return typeof v === 'number' ? [numText(scan, v, property)] : dynamic();
    }
    case 'TemplateLiteral': {
      const parts: ({ text: string } | { expr: Node })[] = [];
      n.quasis.forEach((q: Node, i: number) => {
        parts.push({ text: q.value.cooked ?? q.value.raw });
        if (n.expressions[i] !== undefined) parts.push({ expr: n.expressions[i] as Node });
      });
      return resolveParts(parts, scan, base);
    }
    case 'Identifier': {
      if (n.name === 'undefined') return [];
      const c = scan.consts.get(n.name);
      if (c === undefined) return dynamic();
      return [typeof c === 'number' ? numText(scan, c, property) : { text: c, dynamic: false }];
    }
    case 'ConditionalExpression':
      return [...resolveValue(scan, n.consequent, base, property), ...resolveValue(scan, n.alternate, base, property)];
    case 'LogicalExpression':
      return n.operator === '&&'
        ? resolveValue(scan, n.right, base, property)
        : [...resolveValue(scan, n.left, base, property), ...resolveValue(scan, n.right, base, property)];
    default: return dynamic();
  }
}

/** camelCase style key -> CSS property (`marginInline` -> `margin-inline`, `WebkitX` -> `-webkit-x`). */
export function cssProperty(key: string): string {
  return key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`).replace(/^ms-/, '-ms-');
}

/** Records a constrained property once per resolved value; `tag` tells apart values written at the same offset. */
export function addResolved(scan: Scan, property: string, resolved: Resolved[], st: State, snippet: string, offset: number, tag: number): void {
  resolved.forEach((r, i) => {
    push(scan, `s:${offset}:${tag}:${i}:${r.text}`, offset, st, {
      kind: 'style', property, value: r.text, snippet, ...(r.dynamic ? { dynamic: true } : {}),
    });
  });
}

/** Records a constrained property with each value `value` can take. */
export function addStyleValue(scan: Scan, property: string, value: unknown, base: number, st: State, snippet: string, offset: number): void {
  if (groupsOf(property).length === 0) return;
  addResolved(scan, property, resolveValue(scan, value, base, property), st, snippet, offset, isNode(value) ? value.start + base : 0);
}

/** `style={…}` / `:style="…"` expressions: an object, or an array/conditional of objects. */
export function addStyleExpr(scan: Scan, node: unknown, base: number, st: State): void {
  if (!isNode(node)) return;
  const n = unwrap(node);
  switch (n.type) {
    case 'ObjectExpression':
      for (const p of n.properties) {
        if (p.type !== 'Property' || p.computed) continue;
        const key = p.key.type === 'Identifier' ? p.key.name : p.key.type === 'Literal' && typeof p.key.value === 'string' ? p.key.value : null;
        if (key === null) continue;
        addStyleValue(scan, cssProperty(key), p.value, base, st, scan.text.slice(p.start + base, p.end + base), p.start + base);
      }
      break;
    case 'ArrayExpression': for (const el of n.elements) addStyleExpr(scan, el, base, st); break;
    case 'ConditionalExpression': addStyleExpr(scan, n.consequent, base, st); addStyleExpr(scan, n.alternate, base, st); break;
    case 'LogicalExpression': addStyleExpr(scan, n.right, base, st); break;
    default: break;
  }
}

// ---- the generic JSX walker ----

const jsxName = (n: Node | null | undefined): string => {
  if (!isNode(n)) return '';
  if (n.type === 'JSXIdentifier') return n.name;
  if (n.type === 'JSXMemberExpression') return `${jsxName(n.object)}.${jsxName(n.property)}`;
  if (n.type === 'JSXNamespacedName') return `${jsxName(n.namespace)}:${jsxName(n.name)}`;
  return '';
};
const isFunction = (n: unknown): boolean => isNode(n) && FUNCTIONS.has(unwrap(n).type);

/** Walks any ESTree/JSX tree, recording style objects, class attributes and class-helper calls. */
export function walkJs(node: unknown, scan: Scan, base: number, st: State): void {
  if (Array.isArray(node)) { for (const n of node) walkJs(n, scan, base, st); return; }
  if (!isNode(node)) return;
  let next = st;
  switch (node.type) {
    case 'FunctionDeclaration':
    case 'FunctionExpression':
    case 'ClassDeclaration':
      if (node.id?.name) next = { ...st, fn: node.id.name };
      break;
    case 'VariableDeclarator':
      if (node.id?.type === 'Identifier' && isFunction(node.init)) next = { ...st, fn: node.id.name };
      break;
    case 'JSXElement': {
      const tag = jsxName(node.openingElement?.name);
      if (tag !== '') next = { ...st, tags: [...st.tags, tag] };
      break;
    }
    case 'JSXAttribute': jsxAttribute(node, scan, base, st); break;
    case 'CallExpression': addClassCall(scan, node, base, st); break;
    case 'TaggedTemplateExpression': addClassExpr(scan, node, base, st); break;
    default: break;
  }
  for (const v of Object.values(node)) if (typeof v === 'object' && v !== null) walkJs(v, scan, base, next);
}

function jsxAttribute(node: Node, scan: Scan, base: number, st: State): void {
  const name = jsxName(node.name);
  const value = node.value as Node | null;
  if (value === null || value === undefined) return;
  if (name === 'style') {
    if (value.type === 'JSXExpressionContainer') addStyleExpr(scan, value.expression, base, st);
  } else if (CLASS_ATTRS.has(name)) {
    if (value.type === 'JSXExpressionContainer') addClassExpr(scan, value.expression, base, st);
    else addClassExpr(scan, value, base, st);
  }
}
