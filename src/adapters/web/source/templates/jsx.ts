// The shared expression scanner (Plan 4 Task 5): style objects and class strings in oxc-style ESTree nodes.
// JSX/TSX use it directly; the Astro, Vue and Svelte scanners hand it their embedded expressions.
import { parseSync } from 'oxc-parser';
import postcss from 'postcss';
import { groupsOf } from '../constrained.js';
import { cssIdentName, leadingFunction } from '../css-ident.js';
import { lineOf, lineStarts } from '../lines.js';
import { parseArbitrary } from '../tailwind.js';
import type { Choice, StyleSite } from './index.js';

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
  objects: ReadonlyMap<string, { node: Node; base: number }>; // once-bound const object literals, with their block's file offset
  classFns: ReadonlyMap<string, string>; // local name -> class helper it is (cn, clsx, an alias of either)
  resolving: Set<string>;
  numberUnit: 'px' | ''; // React appends px to a number; Vue, Svelte and Astro do not
  found: { offset: number; site: StyleSite }[];
  seen: Set<string>;
  lineStarts: number[];
  classes?: string[]; // when set, every class token met, arbitrary or not (token usage reads it)
  classSites?: RawClassSite[]; // when set, every class token met, where it is written (Task 22)
  group?: number; // the offset of the class attribute, element or helper call being read: its tokens are siblings
  conditional?: number; // > 0 while a class is read under a condition (`?:`, `&&`/`||`, an object key, a cva/tv variant)
  // PR #16 round 2, rows 4-6: while a style expression is read, its application (the declarations that reach one
  // element), the place of the next declaration in it, and the choices the declarations being read are present under
  app?: number;
  order?: number;
  guard?: readonly Choice[];
  sitesByKey?: Map<string, StyleSite>; // each recorded style site by its key, so a later application finds it again
}
/** A class token where it is written: its offset in the file, the enclosing symbol, and its group's offset. */
export interface RawClassSite {
  token: string;
  offset: number;
  symbol: string;
  group: number;
  conditional: boolean; // applied only under a condition of its group (PR #14 row 6)
}
/**
 * Where a scan sends what it meets besides style sites: every class token (`classes`, for token usage), every class
 * token with its place (`sites`, for the Tailwind check), and the project's own class helpers by name (`helpers`,
 * platforms.web.options.classHelpers), read like `clsx`.
 */
export interface ClassSink {
  classes?: string[];
  sites?: RawClassSite[];
  helpers?: readonly string[];
}
export interface State {
  fn: string | null;
  tags: string[];
}
export const rootState = (): State => ({ fn: null, tags: [] });

export function newScan(
  file: string,
  text: string,
  bindings: Bindings,
  numberUnit: 'px' | '',
  classFns: ReadonlyMap<string, string> = defaultClassFns(),
  sink: ClassSink = {},
): Scan {
  const scan: Scan = { file, text, consts: bindings.consts, objects: bindings.objects, classFns, resolving: new Set(), numberUnit, found: [], seen: new Set(), lineStarts: lineStarts(text) };
  if (sink.classes !== undefined) scan.classes = sink.classes;
  if (sink.sites !== undefined) scan.classSites = sink.sites;
  return scan;
}

/** Reads classes that apply only under a condition (`?:`, `&&`, an object key, a variant). */
export function underCondition(scan: Scan, read: () => void): void {
  scan.conditional = (scan.conditional ?? 0) + 1;
  try {
    read();
  } finally {
    scan.conditional -= 1;
  }
}

/**
 * Reads one class attribute, element or helper call (`offset`): the tokens it meets are siblings, applied to one
 * element together. A group already open (a helper call inside a class attribute) stays the group.
 */
export function inClassGroup(scan: Scan, offset: number, read: () => void): void {
  if (scan.group !== undefined) { read(); return; }
  scan.group = offset;
  try {
    read();
  } finally {
    delete scan.group;
  }
}
export const lineAt = (scan: Scan, offset: number): number => lineOf(scan.lineStarts, offset);
export const sitesOf = (scan: Scan): StyleSite[] => scan.found.sort((a, b) => a.offset - b.offset).map((f) => f.site);
const symbolOf = (st: State) => st.fn ?? (st.tags.join('>') || '<root>');

// Records a style site once per key, and returns it, the one recorded first when the key is seen again.
function push(scan: Scan, key: string, offset: number, st: State, site: Omit<StyleSite, 'file' | 'line' | 'symbol'>): StyleSite {
  scan.sitesByKey ??= new Map();
  const seen = scan.sitesByKey.get(key);
  if (seen !== undefined) return seen;
  scan.seen.add(key);
  const full: StyleSite = { file: scan.file, line: lineAt(scan, offset), symbol: symbolOf(st), ...site };
  if (full.dynamic !== true) delete full.dynamic;
  scan.found.push({ offset, site: full });
  scan.sitesByKey.set(key, full);
  return full;
}

// ---- style applications (PR #16 round 2, rows 4-6) ----

// Application and choice ids, unique across scans: a file's sites may come from several scans (Vue's script and template).
let nextApplication = 0;
let nextChoice = 0;
let nextOccurrence = 0;

/**
 * Reads `read` as one style application: the declarations it records reach one element, in the order recorded, a
 * spread's where it is spread and a shared object's at each use. Nested calls (a spread, a resolved name) stay in it.
 */
export function inStyleApplication(scan: Scan, read: () => void): void {
  if (scan.app !== undefined) {
    read();
    return;
  }
  scan.app = nextApplication++;
  scan.order = 0;
  scan.guard = [];
  try {
    read();
  } finally {
    delete scan.app;
    delete scan.order;
    delete scan.guard;
  }
}

// Reads `read` under one option of a new choice of `of` options: what it records applies only under that option.
function underChoice(scan: Scan, id: number, option: number, of: number, read: () => void): void {
  const outer = scan.guard;
  scan.guard = [...(outer ?? []), { id, option, of }];
  try {
    read();
  } finally {
    scan.guard = outer;
  }
}

// The motion rules read a block's transitions; an inline style is never under :hover or in @keyframes.
const isTransition = (name: string) => /^transition(?:-property|-duration)?$/.test(name.toLowerCase().replace(/^-(webkit|moz|ms|o)-/, ''));

// Each value a style property can take, with the choices it is taken under: one alternative of a `?:`, the right of a
// `&&`, either side of a `||` or `??`. The same values, in the same order, as resolveValue gives.
function valueChoices(scan: Scan, node: unknown, base: number, property: string, guard: readonly Choice[]): { r: Resolved; guard: readonly Choice[] }[] {
  if (!isNode(node)) return [];
  const n = unwrap(node);
  if (n.type === 'ConditionalExpression') {
    const id = nextChoice++;
    return [
      ...valueChoices(scan, n.consequent, base, property, [...guard, { id, option: 0, of: 2 }]),
      ...valueChoices(scan, n.alternate, base, property, [...guard, { id, option: 1, of: 2 }]),
    ];
  }
  if (n.type === 'LogicalExpression') {
    const id = nextChoice++;
    if (n.operator === '&&') return valueChoices(scan, n.right, base, property, [...guard, { id, option: 0, of: 2 }]);
    return [
      ...valueChoices(scan, n.left, base, property, [...guard, { id, option: 0, of: 2 }]),
      ...valueChoices(scan, n.right, base, property, [...guard, { id, option: 1, of: 2 }]),
    ];
  }
  return resolveValue(scan, n, base, property).map((r) => ({ r, guard }));
}

// ---- parsing ----

export type ScriptLang = 'ts' | 'js' | 'tsx' | 'jsx';
/** A comment oxc found: `value` without delimiters, offsets in the parsed code. */
export interface ScriptComment {
  type: 'Line' | 'Block';
  value: string;
  start: number;
  end: number;
}
/**
 * Parses a script with oxc, and throws when oxc reports a parse error: a file the scanner can't read is an error, never
 * a pass. `commonjs` for `.cjs` / `.cts` (top-level `return`, `require`).
 */
export function parseScript(code: string, lang: ScriptLang, sourceType?: 'module' | 'commonjs'): { program: Node; comments: ScriptComment[] } {
  const result = parseSync(`block.${lang}`, code, { lang, preserveParens: false, ...(sourceType === undefined ? {} : { sourceType }) });
  const error = result.errors.find((e) => String(e.severity) === 'Error');
  if (error !== undefined) {
    const at = error.labels?.[0]?.start;
    throw new Error(`oxc can't parse this ${lang} code${at === undefined ? '' : ` at offset ${at}`}: ${error.message}`);
  }
  return { program: result.program as unknown as Node, comments: result.comments as ScriptComment[] };
}
export function parseProgram(code: string, lang: ScriptLang, sourceType?: 'module' | 'commonjs'): Node {
  return parseScript(code, lang, sourceType).program;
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

export function patternNames(p: unknown, out: string[]): void {
  if (!isNode(p)) return;
  switch (p.type) {
    case 'Identifier': out.push(p.name); break;
    case 'ObjectPattern':
    case 'ObjectExpression': for (const prop of p.properties ?? []) patternNames(prop.type === 'RestElement' ? prop.argument : prop.value, out); break;
    case 'ArrayPattern':
    case 'ArrayExpression': for (const el of p.elements ?? []) patternNames(el, out); break;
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

export interface Bindings {
  consts: Map<string, string | number>;
  objects: Map<string, { node: Node; base: number }>;
}

/**
 * `const NAME = <literal or object literal>` bindings whose name is bound exactly once across all `roots`
 * (declarations, parameters, imports and function/class/enum/namespace names all count). `shadowed` names, such as
 * the ones a template introduces, are dropped. Each root's `base` is its offset in the file.
 */
export function collectBindings(roots: { root: unknown; base: number }[], shadowed: Iterable<string> = []): Bindings {
  const bound = new Map<string, number>();
  const consts = new Map<string, string | number>();
  const objects = new Map<string, { node: Node; base: number }>();
  const bind = (names: string[]) => { for (const n of names) bound.set(n, (bound.get(n) ?? 0) + 1); };
  const bindId = (id: unknown) => { if (isNode(id) && id.type === 'Identifier') bind([id.name]); };
  const visit = (node: unknown, base: number): void => {
    if (Array.isArray(node)) { for (const n of node) visit(n, base); return; }
    if (!isNode(node)) return;
    switch (node.type) {
      case 'VariableDeclaration':
        for (const d of node.declarations ?? []) {
          const names: string[] = [];
          patternNames(d.id, names);
          bind(names);
          if (node.kind !== 'const' || d.id?.type !== 'Identifier') continue;
          const value = literalOf(d.init);
          if (value !== undefined) consts.set(d.id.name, value);
          else if (isNode(d.init) && unwrap(d.init).type === 'ObjectExpression') objects.set(d.id.name, { node: unwrap(d.init), base });
        }
        break;
      case 'ImportDeclaration':
        for (const spec of node.specifiers ?? []) bindId(spec.local);
        break;
      case 'FunctionDeclaration': case 'FunctionExpression': case 'ArrowFunctionExpression': {
        bindId(node.id);
        const names: string[] = [];
        for (const prm of node.params ?? []) patternNames(prm, names);
        bind(names);
        break;
      }
      case 'ClassDeclaration': case 'ClassExpression': case 'TSEnumDeclaration': case 'TSModuleDeclaration': case 'TSImportEqualsDeclaration':
        bindId(node.id);
        break;
      case 'CatchClause': {
        const names: string[] = [];
        patternNames(node.param, names);
        bind(names);
        break;
      }
      default: break;
    }
    for (const v of Object.values(node)) if (typeof v === 'object' && v !== null) visit(v, base);
  };
  for (const r of roots) visit(r.root, r.base);
  const drop = new Set(shadowed);
  for (const name of [...consts.keys()]) if ((bound.get(name) ?? 0) !== 1 || drop.has(name)) consts.delete(name);
  for (const name of [...objects.keys()]) if ((bound.get(name) ?? 0) !== 1 || drop.has(name)) objects.delete(name);
  return { consts, objects };
}

/** Names a parameter list or pattern source (`{ a, b }`, `(x, i)`) binds. */
export function boundNames(source: string): string[] {
  const inner = /^\s*\(([\s\S]*)\)\s*$/.exec(source)?.[1] ?? source;
  const fn = parseExpression(`(${inner}) => 0`);
  const names: string[] = [];
  if (fn?.type === 'ArrowFunctionExpression') for (const prm of fn.params ?? []) patternNames(prm, names);
  return names;
}

// ---- class strings ----

// The common class helpers (Task 22 ruling): clsx, cn, classnames / classNames, cva, tv (tailwind-variants), twMerge and
// twJoin (tailwind-merge), plus cx and tw. cva and tv take a config whose every string but its keys is a class.
const CLASS_FNS = new Set(['cn', 'cx', 'clsx', 'classnames', 'classNames', 'cva', 'tv', 'twMerge', 'twJoin', 'tw']);
const CONFIG_FNS = new Set(['cva', 'tv']);
const DEFAULT_IMPORTS: Record<string, string> = { clsx: 'clsx', classnames: 'classNames' };
const defaultClassFns = (extra: readonly string[] = []): Map<string, string> =>
  new Map([...[...extra].map((f): [string, string] => [f, 'clsx']), ...[...CLASS_FNS].map((f): [string, string] => [f, f])]);

/**
 * The class helpers in scope by local name: the built-in names, the project's own (`extra`, read like `clsx`), and
 * aliased imports (`import { clsx as c }`).
 */
export function collectClassFns(root: unknown, extra: readonly string[] = []): Map<string, string> {
  const fns = defaultClassFns(extra);
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) { for (const n of node) visit(n); return; }
    if (!isNode(node)) return;
    if (node.type === 'ImportDeclaration') {
      for (const spec of node.specifiers ?? []) {
        const imported = spec.imported?.name ?? spec.imported?.value;
        if (spec.type === 'ImportSpecifier' && CLASS_FNS.has(imported)) fns.set(spec.local.name, imported);
        else if (spec.type === 'ImportDefaultSpecifier' && Object.hasOwn(DEFAULT_IMPORTS, String(node.source?.value))) {
          fns.set(spec.local.name, DEFAULT_IMPORTS[String(node.source.value)]!);
        }
      }
      return;
    }
    for (const v of Object.values(node)) if (typeof v === 'object' && v !== null) visit(v);
  };
  visit(root);
  return fns;
}
const CLASS_ATTRS = new Set(['className', 'class', 'class:list', 'classList']);

/** Records each Tailwind arbitrary value in `value`, which starts at `start` in the file (and every token in `scan.classes`). */
export function addClassString(scan: Scan, value: string, start: number, st: State): void {
  for (const m of value.matchAll(/\S+/g)) {
    const token = m[0];
    const at = start + m.index;
    scan.classes?.push(token);
    if (scan.classSites !== undefined && !scan.seen.has(`t:${at}`)) {
      scan.seen.add(`t:${at}`);
      scan.classSites.push({ token, offset: at, symbol: symbolOf(st), group: scan.group ?? start, conditional: (scan.conditional ?? 0) > 0 });
    }
    if (!token.includes('[') && !token.includes('(')) continue;
    const arb = parseArbitrary(token);
    if (arb === null || arb.property === null) continue;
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

const calleeName = (scan: Scan, n: Node): string | null => (n.type === 'Identifier' ? scan.classFns.get(n.name) ?? null : null);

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
      underCondition(scan, () => {
        addClassExpr(scan, n.consequent, base, st);
        addClassExpr(scan, n.alternate, base, st);
      });
      break;
    case 'LogicalExpression':
      underCondition(scan, () => {
        addClassExpr(scan, n.left, base, st);
        addClassExpr(scan, n.right, base, st);
      });
      break;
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
      // clsx's `{ class: condition }`: a key applies only when its value is truthy
      underCondition(scan, () => {
        for (const p of n.properties) {
          if (p.type !== 'Property') continue;
          if (p.computed) addClassExpr(scan, p.key, base, st);
          else if (p.key.type === 'Identifier') addClassString(scan, p.key.name, p.key.start + base, st);
          else addClassExpr(scan, p.key, base, st);
        }
      });
      break;
    case 'CallExpression': addClassCall(scan, n, base, st); break;
    case 'TaggedTemplateExpression':
      if (calleeName(scan, n.tag) !== null) addClassExpr(scan, n.quasi, base, st);
      break;
    default: break;
  }
}

// Every string in a cva or tv config, except object keys (variant and slot names).
function addDeepStrings(scan: Scan, node: unknown, base: number, st: State): void {
  if (!isNode(node)) return;
  const n = unwrap(node);
  if (n.type === 'ObjectExpression') {
    // a config's `base` always applies; its variants, slots and compound variants only when selected
    for (const p of n.properties) {
      const value = p.type === 'Property' ? p.value : p.argument;
      const always = p.type === 'Property' && !p.computed && (p.key?.name === 'base' || p.key?.value === 'base');
      if (always) addDeepStrings(scan, value, base, st);
      else underCondition(scan, () => addDeepStrings(scan, value, base, st));
    }
  } else if (n.type === 'ArrayExpression') {
    for (const el of n.elements) addDeepStrings(scan, el, base, st);
  } else {
    addClassExpr(scan, n, base, st);
  }
}

function addClassCall(scan: Scan, n: Node, base: number, st: State): void {
  const name = calleeName(scan, n.callee);
  if (name === null) return;
  // cva(base, config) and tv(config): the base (a string or array) and every string the config holds
  inClassGroup(scan, n.start + base, () => {
    for (const arg of n.arguments as Node[]) {
      if (CONFIG_FNS.has(name)) addDeepStrings(scan, arg, base, st);
      else addClassExpr(scan, arg, base, st);
    }
  });
}

// ---- style values ----

const UNITLESS = new Set(['font-weight', 'line-height']);
const UNITS = new Set(['px', 'rem', 'em', '%', 'ch', 'vw', 'vh', 'vi', 'vb', 'vmin', 'vmax', 'dvh', 'dvw', 'svh', 'svw', 'lvh', 'lvw', 's', 'ms', 'pt', 'cm', 'mm', 'in', 'cqw', 'cqh', 'cqi', 'cqb']);

export interface Resolved {
  text: string;
  dynamic: boolean;
  hole?: string; // `text` is a template with this text standing for each run-time part (value-check's Ctx)
  // A template value whose `text` isn't the template itself (`1<unit>`, or a dynamic site): its static text with `hole`
  // standing for each run-time part, which the motion rules read (checkSites).
  written?: { text: string; hole: string };
}
// React adds px to a number, except for unitless properties and custom properties (set as written)
const numText = (scan: Scan, n: number, property: string): Resolved => ({
  text: n === 0 || UNITLESS.has(property) || property.startsWith('--') || scan.numberUnit === '' ? String(n) : `${n}${scan.numberUnit}`,
  dynamic: false,
});

// Text for a template's run-time parts that its static text never holds, so only a hole contains it.
function holeFor(scan: Scan, statics: string): string {
  let hole = 'izzy-ds-hole';
  while (scan.text.includes(hole) || statics.includes(hole)) hole += '-x';
  return hole;
}

/**
 * A value assembled from static text and expressions: only the final unit is known. A var() built at run time
 * (`var(--space-${n}, 4px)`) is a dynamic site, `display` as written (default: its expressions' source), and its
 * static parts, a fallback among them, are judged with each expression as a hole.
 */
export function resolveParts(parts: ({ text: string } | { expr: Node })[], scan: Scan, base: number, display?: string): Resolved[] {
  if (parts.every((p) => 'text' in p)) return [{ text: parts.map((p) => (p as { text: string }).text).join(''), dynamic: false }];
  const exprs = parts.filter((p): p is { expr: Node } => 'expr' in p);
  const span = () => scan.text.slice(Math.min(...exprs.map((p) => p.expr.start)) + base, Math.max(...exprs.map((p) => p.expr.end)) + base);
  const hole = holeFor(scan, parts.map((p) => ('text' in p ? p.text : '')).join(''));
  const written = { text: parts.map((p) => ('text' in p ? p.text : hole)).join(''), hole };
  const first = parts[0];
  if (first !== undefined && 'text' in first && leadingFunction(first.text) === 'var') { // `v\61r(` too: names are decoded
    return [{ text: display ?? span(), dynamic: true }, { text: written.text, dynamic: false, hole }];
  }
  const last = parts[parts.length - 1];
  if (last !== undefined && 'text' in last && UNITS.has(cssIdentName(last.text.trim()).toLowerCase())) return [{ text: `1${last.text.trim()}`, dynamic: false, written }];
  return [{ text: span(), dynamic: true, written }];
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
      return resolveParts(parts, scan, base, scan.text.slice(n.start + base, n.end + base));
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

/** camelCase style key -> CSS property (`marginInline` -> `margin-inline`, `WebkitX` -> `-webkit-x`); `--x` as written. */
export function cssProperty(key: string): string {
  if (key.startsWith('--')) return key;
  return key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`).replace(/^ms-/, '-ms-');
}

/**
 * Records a constrained property once per resolved value; `tag` tells apart values written at the same offset. The
 * property is given as written and recorded as the browser reads it (cssIdentName: `--a\62` is `--ab`), so the site
 * compares as its stylesheet twin does; every style site is recorded here, and decoded once.
 */
export function addResolved(
  scan: Scan,
  property: string,
  resolved: Resolved[],
  st: State,
  snippet: string,
  offset: number,
  tag: number,
  more: StyleMore & { guards?: readonly (readonly Choice[])[] } = {},
): void {
  const name = cssIdentName(property);
  if (more.motionOnly === true && !isTransition(name)) return;
  // one declaration, whatever value it takes (PR #16 round 3, row 11): its alternatives share its identity, and each
  // reading of it in an application is one occurrence, present or absent, as one of its alternatives
  const decl = `s:${offset}:${tag}`;
  const occurrence = nextOccurrence++;
  resolved.forEach((r, i) => {
    const site = push(scan, `${decl}:${i}:${r.text}`, offset, st, {
      kind: 'style', property: name, value: r.text, snippet, decl, ...(r.dynamic ? { dynamic: true } : {}), ...(r.hole === undefined ? {} : { hole: r.hole }),
      ...(r.written === undefined ? {} : { written: r.written }), ...(more.important === true ? { important: true } : {}),
      ...(more.motionOnly === true ? { motionOnly: true } : {}),
    });
    // its place in the application being read, at each application: the motion rules judge them block by block
    if (scan.app !== undefined && isTransition(name)) {
      const place = { app: scan.app, order: scan.order!++, guard: more.guards?.[i] ?? scan.guard ?? [], occurrence, ...(more.key === undefined ? {} : { key: more.key }) };
      site.motion = [...(site.motion ?? []), place];
    }
  });
}

/**
 * How a style declaration was written: `important` (`!important`, Svelte's `|important`); `key`, the key of the object
 * that holds it (an object keeps one value per key, PR #16 round 3, row 8); `motionOnly`, a static style attribute that
 * joins its element's block for the motion rules only (stylelint judges its values, row 15).
 */
export interface StyleMore {
  important?: boolean;
  key?: string;
  motionOnly?: boolean;
}

/**
 * Whether a style property (as written) is recorded: a constrained property, or a custom property (a definition,
 * judged as one), by the name the browser reads.
 */
export const isStyleProperty = (property: string) => {
  const name = cssIdentName(property);
  return name.startsWith('--') || groupsOf(name).length > 0;
};

/** Records a constrained or custom property with each value `value` can take. */
export function addStyleValue(scan: Scan, property: string, value: unknown, base: number, st: State, snippet: string, offset: number, more: StyleMore = {}): void {
  if (!isStyleProperty(property)) return;
  const choices = valueChoices(scan, value, base, property, scan.guard ?? []);
  addResolved(scan, property, choices.map((c) => c.r), st, snippet, offset, isNode(value) ? value.start + base : 0, { ...more, guards: choices.map((c) => c.guard) });
}

function dynamicSite(scan: Scan, n: Node, base: number, st: State): void {
  const text = scan.text.slice(n.start + base, n.end + base);
  push(scan, `d:${n.start + base}`, n.start + base, st, { kind: 'style', value: text, snippet: text, dynamic: true });
}

// `padding: 13px; color: var(--x)` as declarations; `start` is the file offset of css[0].
export function addStyleDeclarations(scan: Scan, css: string, start: number, st: State, more: StyleMore = {}): void {
  // read as CSS (PR #16 round 3, row 10), so a declaration keeps its priority however it is written (`!/**/important`)
  let root: postcss.Root | null = null;
  try {
    root = postcss.parse(css, { map: false });
  } catch {
    // not CSS postcss reads: the declarations as the splitter below finds them
  }
  if (root !== null && root.nodes.every((n) => n.type === 'decl' || n.type === 'comment')) {
    root.walkDecls((d) => {
      const name = d.prop.trim();
      const property = cssIdentName(name).startsWith('--') ? name : name.toLowerCase(); // a custom property keeps its case
      if (!isStyleProperty(property)) return;
      const from = d.source?.start?.offset ?? 0;
      const snippet = css.slice(from, d.source?.end?.offset ?? css.length).trim().replace(/;$/, '');
      addResolved(scan, property, [{ text: d.value, dynamic: false }], st, snippet, start + from, 0, { ...more, ...(d.important ? { important: true } : {}) });
    });
    return;
  }
  splitDeclarations(scan, css, start, st, more);
}
function splitDeclarations(scan: Scan, css: string, start: number, st: State, more: StyleMore): void {
  let depth = 0;
  let from = 0;
  const declare = (to: number) => {
    const decl = css.slice(from, to);
    const colon = decl.indexOf(':');
    if (colon < 0) return;
    const name = decl.slice(0, colon).trim();
    const property = cssIdentName(name).startsWith('--') ? name : name.toLowerCase(); // a custom property keeps its case
    const raw = decl.slice(colon + 1).trim();
    const value = raw.replace(/\s*!\s*important$/i, '');
    if (!isStyleProperty(property)) return;
    const offset = start + from + (decl.length - decl.trimStart().length);
    // its priority stays with it (PR #16 round 2, row 8): an important declaration beats a later normal one
    addResolved(scan, property, [{ text: value, dynamic: false }], st, decl.trim(), offset, 0, { ...more, important: value !== raw });
  };
  for (let i = 0; i < css.length; i++) {
    if (css[i] === '(') depth++;
    else if (css[i] === ')') depth--;
    else if (css[i] === ';' && depth === 0) { declare(i); from = i + 1; }
  }
  declare(css.length);
}

/**
 * `style={…}` / `:style="…"` expressions, each one style application (inStyleApplication): what a spread or a named
 * object holds is read where it is applied, and what applies only under a condition is recorded under that choice.
 * Anything it cannot read statically is recorded as a dynamic site.
 */
export function addStyleExpr(scan: Scan, node: unknown, base: number, st: State): void {
  inStyleApplication(scan, () => styleExpr(scan, node, base, st));
}
function styleExpr(scan: Scan, node: unknown, base: number, st: State): void {
  if (!isNode(node)) return;
  const n = unwrap(node);
  switch (n.type) {
    case 'ObjectExpression':
      for (const p of n.properties) {
        if (p.type === 'SpreadElement') { styleExpr(scan, p.argument, base, st); continue; }
        if (p.type !== 'Property') continue;
        if (p.computed) { dynamicSite(scan, p, base, st); continue; }
        const key = p.key.type === 'Identifier' ? p.key.name : p.key.type === 'Literal' && typeof p.key.value === 'string' ? p.key.value : null;
        if (key === null) continue;
        addStyleValue(scan, cssProperty(key), p.value, base, st, scan.text.slice(p.start + base, p.end + base), p.start + base, { key });
      }
      break;
    case 'ArrayExpression': for (const el of n.elements) styleExpr(scan, el, base, st); break;
    case 'ConditionalExpression': {
      const id = nextChoice++;
      underChoice(scan, id, 0, 2, () => styleExpr(scan, n.consequent, base, st));
      underChoice(scan, id, 1, 2, () => styleExpr(scan, n.alternate, base, st));
      break;
    }
    case 'LogicalExpression': {
      const id = nextChoice++;
      if (n.operator !== '&&') underChoice(scan, id, 0, 2, () => styleExpr(scan, n.left, base, st));
      underChoice(scan, id, n.operator === '&&' ? 0 : 1, 2, () => styleExpr(scan, n.right, base, st));
      break;
    }
    case 'Literal':
      if (typeof n.value === 'string') addStyleDeclarations(scan, n.value, n.start + base + 1, st);
      else if (n.value !== null && typeof n.value !== 'boolean') dynamicSite(scan, n, base, st);
      break;
    case 'TemplateLiteral':
      if (n.expressions.length === 0) addStyleDeclarations(scan, n.quasis[0].value.cooked ?? '', templateParts(scan, n, base)[0]!.start, st);
      else dynamicSite(scan, n, base, st);
      break;
    case 'Identifier': {
      if (n.name === 'undefined') break;
      const obj = scan.objects.get(n.name);
      if (obj === undefined || scan.resolving.has(n.name)) { dynamicSite(scan, n, base, st); break; }
      scan.resolving.add(n.name);
      styleExpr(scan, obj.node, obj.base, st);
      scan.resolving.delete(n.name);
      break;
    }
    default: dynamicSite(scan, n, base, st);
  }
}

/** Astro `<style define:vars={{ gap: '13px' }}>`: each key declares the custom property `--<key>`. */
function defineVars(scan: Scan, node: unknown, base: number, st: State): void {
  if (!isNode(node)) return;
  const n = unwrap(node);
  if (n.type !== 'ObjectExpression') { dynamicSite(scan, n, base, st); return; }
  for (const p of n.properties) {
    const key = p.type === 'Property' && !p.computed
      ? (p.key.type === 'Identifier' ? p.key.name : p.key.type === 'Literal' && typeof p.key.value === 'string' ? p.key.value : null)
      : null;
    if (key === null) { dynamicSite(scan, p, base, st); continue; }
    addStyleValue(scan, `--${key}`, p.value, base, st, scan.text.slice(p.start + base, p.end + base), p.start + base);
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
  } else if (name === 'define:vars' && st.tags.at(-1) === 'style' && value.type === 'JSXExpressionContainer') {
    defineVars(scan, value.expression, base, st);
  } else if (CLASS_ATTRS.has(name)) {
    inClassGroup(scan, node.start + base, () => {
      if (value.type === 'JSXExpressionContainer') addClassExpr(scan, value.expression, base, st);
      else addClassExpr(scan, value, base, st);
    });
  }
}
