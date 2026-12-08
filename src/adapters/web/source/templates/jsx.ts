// The shared expression scanner (Plan 4 Task 5): style objects and class strings in oxc-style ESTree nodes.
// JSX/TSX use it directly; the Astro, Vue and Svelte scanners hand it their embedded expressions.
import { parseSync } from 'oxc-parser';
import postcss from 'postcss';
import { groupsOf } from '../constrained.js';
import { cssIdentName, leadingFunction } from '../css-ident.js';
import { asciiLower } from '../css-tokens.js';
import { lineOf, lineStarts } from '../lines.js';
import { parseArbitrary } from '../tailwind.js';
import { splitImportant } from '../motion-check.js';
import { NestingError, scriptRefusal } from './nesting.js';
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
  groupFlags?: Map<number, GroupFlags>; // each class group's motion flags, by its offset (PR #16 rounds 4 and 5)
  app?: StyleApplication; // the style application being read (PR #16 round 4)
  unsure?: number; // > 0 while a style declaration is read under a condition, in a spread or in a shared object
  sitesByKey?: Map<string, StyleSite>; // each recorded style site by its key, so a later reading finds it again
  // each shared style object read so far, by its declaration node: whether it leaves an element whose style spreads or
  // names it unjudged (PR #16 round 9, row 1), so every later reading of it costs constant time
  shared?: Map<Node, boolean>;
  decode?: (reference: string) => string; // how the file's parser decodes a character reference (entities.ts)
  // the helper calls the walker doesn't read on its own (PR #16 round 11 follow-up; rounds 12 and 13, row 1): one a class
  // expression has read, which the walker steps over while it still walks what lies under it, since the reader may have
  // left some of it unread (a template literal's holes: round 13, row 3)
  walkerSkips?: Set<unknown>;
  // > 0 while a helper call whose result runs into a neighbour is read (round 11 follow-up; round 14, row 1): the reading
  // gives no class and no site, and marks every helper it reaches as read, so the walker skips the strings that become
  // part of that result, and still reads what is its own place under it (a JSX element's class list, a helper that is a
  // non-helper call's argument)
  silent?: number;
  joinsRead?: Set<unknown>;
  concatsMet?: Set<unknown>; // every concat call of a chain the walker has met, from its outermost one
  classesAt?: Set<number>; // the offsets of the tokens in `classes`: each written token once (round 12, row 1)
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
 * A class group as the motion rules read it (PR #16 rounds 4 and 5): `element`, one element's class list (all its class
 * attributes: State.element); `dynamic`, a part of it the scan can't read (a name, a call, a template hole, a joined
 * string, a repeated attribute), which may hold any class.
 */
export interface GroupFlags {
  element?: true;
  dynamic?: true;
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
  groups?: Map<number, GroupFlags>; // when set, each class group's motion flags, by its offset
}
/**
 * An element's tag path, linked to its parent's (PR #16 round 7, row 1): each element adds one node, shared by everything
 * under it, and never copies its ancestors. `symbol` is the path as a site's symbol (`div>p>i`), made once, when a site
 * first needs it.
 */
export interface TagPath {
  readonly tag: string;
  readonly parent: TagPath | null;
  symbol?: string;
}
export const tagPath = (parent: TagPath | null, tag: string): TagPath => ({ tag, parent });
// The path's symbol: its parent's, then `>` and its tag, each node's made once and kept (no recursion over the depth).
function pathSymbol(path: TagPath): string {
  const todo: TagPath[] = [];
  for (let p: TagPath | null = path; p !== null && p.symbol === undefined; p = p.parent) todo.push(p);
  for (let i = todo.length - 1; i >= 0; i--) {
    const p = todo[i]!;
    p.symbol = p.parent === null ? p.tag : `${p.parent.symbol!}>${p.tag}`;
  }
  return path.symbol!;
}

export interface State {
  fn: string | null;
  path: TagPath | null; // the element tag path, innermost last
  // PR #16 round 4: the element whose attributes are being read is an element whose class and style attributes are its
  // own: not a component (it decides where they go and what joins them), with no spread attribute and no repeated one
  element?: boolean;
  classGroup?: number; // that element's class group: all its class attributes are one list (PR #16 round 5, row 5)
}
export const rootState = (): State => ({ fn: null, path: null });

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
  if (sink.groups !== undefined) scan.groupFlags = sink.groups;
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
 * element together. A group already open (a helper call inside a class attribute) stays the group. `element`: the group
 * is one element's class list (State.element), which the motion rules judge (GroupFlags).
 */
export function inClassGroup(scan: Scan, offset: number, read: () => void, element = false): void {
  if (scan.group !== undefined) { read(); return; }
  scan.group = offset;
  if (element) flagsOf(scan, offset).element = true;
  try {
    read();
  } finally {
    delete scan.group;
  }
}
const flagsOf = (scan: Scan, group: number): GroupFlags => {
  scan.groupFlags ??= new Map();
  let flags = scan.groupFlags.get(group);
  if (flags === undefined) scan.groupFlags.set(group, (flags = {}));
  return flags;
};
/** The class group being read has a part the scan can't read (a name, a call, a template hole): it may hold any class. */
export const markDynamic = (scan: Scan): void => {
  if (scan.group !== undefined) flagsOf(scan, scan.group).dynamic = true;
};
export const lineAt = (scan: Scan, offset: number): number => lineOf(scan.lineStarts, offset);
export const sitesOf = (scan: Scan): StyleSite[] => scan.found.sort((a, b) => a.offset - b.offset).map((f) => f.site);
const symbolOf = (st: State) => st.fn ?? (st.path === null ? '<root>' : pathSymbol(st.path));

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

// ---- style applications (PR #16 round 4) ----

/**
 * The inline style that reaches one element, as the motion rules read it: its transition declarations in the order the
 * element receives them (`from`: its static style attribute, or a bound style or style directive). It is judged only
 * when one place proves it: every transition declaration written as is (`sure`, never under a condition, in a spread or
 * in a shared object), from one of those two, and nothing the scan can't read (`unknown`: a computed key, a name it
 * can't resolve, a component's or a spread attribute's element). Anything else is the rendered stage's.
 */
export interface StyleApplication {
  id: number;
  entries: { site: StyleSite; sure: boolean; from: 'static' | 'bound' }[];
  unknown: boolean;
}
// Application ids, unique across scans: a file's sites may come from several scans (Vue's script and template).
let nextApplication = 0;

/**
 * Reads `read` as one style application, of an element whose style is its own when `element` (State.element). Nested
 * calls (a spread, a resolved name) stay in it. Once read, a judged application's transition sites get their places.
 */
export function inStyleApplication(scan: Scan, read: () => void, element = true): void {
  if (scan.app !== undefined) {
    read();
    return;
  }
  const app: StyleApplication = { id: nextApplication++, entries: [], unknown: !element };
  scan.app = app;
  try {
    read();
  } finally {
    delete scan.app;
  }
  if (app.unknown || !app.entries.every((e) => e.sure) || new Set(app.entries.map((e) => e.from)).size !== 1) return;
  app.entries.forEach((e, order) => (e.site.motion = { app: app.id, order }));
}

// The motion rules read an element's transitions, and an `all` that resets them (PR #16 round 5, row 14); an inline style
// is never under :hover or in @keyframes.
export const isMotionStyle = (name: string): boolean => /^(?:transition(?:-property|-duration)?|all)$/.test(asciiLower(name).replace(/^-(webkit|moz|ms|o)-/, ''));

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
 * a pass. `commonjs` for `.cjs` / `.cts` (top-level `return`, `require`). A script nested deeper than MAX_NESTING, or with a
 * chain of operators longer than MAX_CHAIN (hardening row 6), throws
 * before oxc reads it (PR #16 round 8, row 5: oxc aborts the process past about 5,000 nested brackets).
 */
export function parseScript(code: string, lang: ScriptLang, sourceType?: 'module' | 'commonjs'): { program: Node; comments: ScriptComment[] } {
  const refusal = scriptRefusal(code, lang === 'tsx' || lang === 'jsx', lang === 'ts' || lang === 'tsx');
  if (refusal !== null) throw new NestingError(refusal.what, 'oxc-parser', refusal.limit);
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
  // nested deeper than oxc survives: one the scan can't read, as one oxc can't parse (PR #16 round 8, row 5)
  if (scriptRefusal(code, true, true) !== null) return null; // parsed as TS, below
  const stmt = (parseSync('expression.ts', `(${code}\n)`, { lang: 'ts', preserveParens: false }).program as unknown as Node).body?.[0];
  return stmt?.type === 'ExpressionStatement' ? (stmt.expression as Node) : null;
}

const WRAPPERS = new Set(['TSAsExpression', 'TSNonNullExpression', 'TSSatisfiesExpression', 'ParenthesizedExpression', 'TSTypeAssertion']);
export const unwrap = (n: Node): Node => {
  let cur = n;
  while (WRAPPERS.has(cur.type) && isNode(cur.expression)) cur = cur.expression;
  return cur;
};

// ---- same-file constants ----

/** The names a pattern binds, in source order; one pass with a stack of its own (PR #16 round 7, row 15). */
export function patternNames(pattern: unknown, out: string[]): void {
  const stack: unknown[] = [pattern];
  const later = (list: readonly unknown[]) => { for (let i = list.length - 1; i >= 0; i--) stack.push(list[i]); };
  while (stack.length > 0) {
    const p = stack.pop();
    if (!isNode(p)) continue;
    switch (p.type) {
      case 'Identifier': out.push(p.name); break;
      case 'ObjectPattern':
      case 'ObjectExpression': later((p.properties ?? []).map((prop: Node) => (prop.type === 'RestElement' ? prop.argument : prop.value))); break;
      case 'ArrayPattern':
      case 'ArrayExpression': later(p.elements ?? []); break;
      case 'AssignmentPattern': stack.push(p.left); break;
      case 'RestElement': stack.push(p.argument); break;
      case 'TSParameterProperty': stack.push(p.parameter); break;
      default: break;
    }
  }
}

/**
 * Visits every node of a tree in source order (pre-order, each node's fields in their own order), each with the state its
 * parent's visit gave it, with a stack of its own: no recursion over the tree's depth (PR #16 round 7, row 15). `visit`
 * returns the state the node's children get; a field named `skip` isn't entered.
 */
export function walkTree<S>(root: unknown, state: S, visit: (node: Node, state: S) => S, skip?: string): void {
  const stack: [unknown, S][] = [[root, state]];
  while (stack.length > 0) {
    const [node, st] = stack.pop()!;
    if (Array.isArray(node)) {
      for (let i = node.length - 1; i >= 0; i--) stack.push([node[i], st]);
      continue;
    }
    if (!isNode(node)) continue;
    const next = visit(node, st);
    const keys = Object.keys(node);
    for (let i = keys.length - 1; i >= 0; i--) {
      const v: unknown = node[keys[i]!];
      if (keys[i] !== skip && typeof v === 'object' && v !== null) stack.push([v, next]);
    }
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
  const visit = (node: Node, base: number): number => {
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
    return base;
  };
  for (const r of roots) walkTree(r.root, r.base, visit);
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
  walkTree(root, null, (node) => {
    if (node.type !== 'ImportDeclaration') return null;
    for (const spec of node.specifiers ?? []) {
      const imported = spec.imported?.name ?? spec.imported?.value;
      if (spec.type === 'ImportSpecifier' && CLASS_FNS.has(imported)) fns.set(spec.local.name, imported);
      else if (spec.type === 'ImportDefaultSpecifier' && Object.hasOwn(DEFAULT_IMPORTS, String(node.source?.value))) {
        fns.set(spec.local.name, DEFAULT_IMPORTS[String(node.source.value)]!);
      }
    }
    return null;
  });
  return fns;
}
const CLASS_ATTRS = new Set(['className', 'class', 'class:list', 'classList']);

/** Records each Tailwind arbitrary value in `value`, which starts at `start` in the file (and every token in `scan.classes`). */
export function addClassString(
  scan: Scan,
  value: string,
  start: number,
  st: State,
  touches: { start?: boolean; end?: boolean } = {},
  fileAt: (offset: number) => number = (offset) => start + offset, // a decoded value's own places (PR #16 round 7, row 8)
): void {
  if ((scan.silent ?? 0) > 0) return; // part of a touching helper's result (readSilently): no class, no site
  for (const m of value.matchAll(/\S+/g)) {
    const token = m[0];
    const at = fileAt(m.index);
    // once per place it is written (round 12, row 1): a token read again is the same token
    if (scan.classes !== undefined && !(scan.classesAt ??= new Set()).has(at)) {
      scan.classesAt.add(at);
      scan.classes.push(token);
    }
    // a token that touches a run-time part (`duration-{0}`, `` `duration-${x}` ``, `'duration-' + '0'`) is part of a
    // class the source can't read: no class site (PR #16 round 6, row 6)
    if ((touches.start === true && m.index === 0) || (touches.end === true && m.index + token.length === value.length)) continue;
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
/**
 * The class helper a join's operand is, in each form the class reader reads one (PR #16 round 14, row 8): a call
 * (`cn(…)`), an optional call (`cn?.(…)`: the call its ChainExpression holds) and a tagged template (`` tw`…` ``); null for
 * anything else. Whether it touches a neighbour or is bounded is decided for every form here, from its node alone.
 */
function helperOf(scan: Scan, n: Node): Node | null {
  const call = n.type === 'ChainExpression' && isNode(n.expression) ? unwrap(n.expression) : n;
  if (call.type === 'CallExpression') return calleeName(scan, call.callee) !== null ? call : null;
  if (call.type === 'TaggedTemplateExpression') return calleeName(scan, call.tag) !== null ? call : null;
  return null;
}
/**
 * Whether a helper call is reached through an optional link (PR #16 round 15, row 13): `cn?.(…)`. When `cn` is absent the
 * call gives nothing, so its classes apply only under that condition, as `cn && cn(…)`'s do: one level of condition,
 * wherever the call is read (readClasses' call case, which every helper reaches, from helperOf's forms and from the walker
 * alike). A helper's callee is a plain name (calleeName), so the call's own `?.` is the only link it can have: one through
 * a member (`ui?.cn(…)`, `ui.cn?.(…)`) is no helper call, and stays dynamic.
 */
const optionalLink = (call: Node): boolean => call.optional === true;

/**
 * Class strings in an expression: literals, template parts, branches, arrays, object keys and class-helper calls. Any
 * other part may hold any class, so its group is marked dynamic (PR #16 round 4): a template hole, a name, another call.
 * Read with a stack of its own, at any depth (PR #16 round 8, row 5: a depth cap dropped the literal classes past it, which
 * the value, compiled-class and token-usage checks read too).
 */
export function addClassExpr(scan: Scan, node: unknown, base: number, st: State): void {
  readClasses(scan, { node, base, st, mode: 'expr' });
}

/** A helper call's classes: cva(base, config) and tv(config), the base (a string or array) and every string the config holds. */
// The generic walker's call (visitJs): only a class helper's (`cn(…)`, `cva(…)`) is a class expression, as on origin/main.
// Any other call, a string's `.concat(…)` among them, is read only where a class expression holds it, as one join from
// its outermost node (PR #16 round 10, rows 1 and 3): the walker meets every call of a chain, and reading each again
// was quadratic, and lost the outer join's edges.
function addClassCall(scan: Scan, n: Node, base: number, st: State): void {
  if (calleeName(scan, n.callee) === null || scan.walkerSkips?.has(n) === true) return;
  readClasses(scan, { node: n, base, st, mode: 'expr' });
}

// One part of a class expression still to read (readClasses), with what holds while it is read:
// - mode: `expr`, any expression; `deep`, a cva or tv config (every string but object keys); `joined`, one operand of a join
//   (`touches`: whether its first and last tokens run on into a neighbour, so are no class: joinedParts); `key`, an object
//   key's name;
// - cond: how many conditions it is under (Scan.conditional); group: the class group it is read in (Scan.group);
// - quiet: a group this part never marks dynamic: the left of `&&`, which gives a class only when it is falsy, so never
//   one, and is read for its strings alone.
interface ClassPart {
  node: unknown;
  base: number;
  st: State;
  mode: 'expr' | 'deep' | 'joined' | 'key';
  touches?: { start?: boolean; end?: boolean };
  cond?: number;
  group?: number | undefined;
  quiet?: number | undefined;
}

// ---- joins (PR #16 round 9, row 4) ----

// A `.concat(…)` call, by its shape alone.
const isConcatCall = (n: Node): boolean =>
  n.type === 'CallExpression' && n.callee?.type === 'MemberExpression' && n.callee.computed !== true && n.callee.property?.type === 'Identifier' && n.callee.property.name === 'concat';
/**
 * Whether a call is a string's `.concat(…)`, a join as `+` is: a chain of concat calls whose innermost object is a string
 * literal, a template literal or a `+` join. Read down the chain in one loop.
 */
function isStringConcat(n: Node, met?: Set<unknown>): boolean {
  for (let cur = n; isConcatCall(cur); ) {
    met?.add(cur);
    const object = unwrap(cur.callee.object as Node);
    if ((object.type === 'Literal' && typeof object.value === 'string') || object.type === 'TemplateLiteral' || (object.type === 'BinaryExpression' && object.operator === '+')) return true;
    cur = object;
  }
  return false;
}
// The operands of a join (a chain of `+` joins and string concat calls), left to right, with a stack of its own: a concat's
// object, a string, may itself be a concat call, which needs no second check. `joins`, when given, collects every join
// node of the chain.
function joinOperands(root: Node, joins?: Set<unknown>): unknown[] {
  const out: unknown[] = [];
  const todo: { node: unknown; string: boolean }[] = [{ node: root, string: true }];
  while (todo.length > 0) {
    const { node, string } = todo.pop()!;
    const n = isNode(node) ? unwrap(node) : null;
    if (n !== null && n.type === 'BinaryExpression' && n.operator === '+') {
      joins?.add(n);
      todo.push({ node: n.right, string: false }, { node: n.left, string: false });
    } else if (n !== null && (string ? isConcatCall(n) : isStringConcat(n))) {
      joins?.add(n);
      for (let i = n.arguments.length - 1; i >= 0; i--) todo.push({ node: n.arguments[i], string: false });
      todo.push({ node: n.callee.object, string: true });
    } else out.push(node);
  }
  return out;
}
// An operand's first and last characters: '' when it is the empty string, null when the scan can't read that edge (a
// template literal's hole, or anything but a string).
function operandEdges(item: unknown): { first: string | null; last: string | null } {
  const n = isNode(item) ? unwrap(item) : null;
  if (n?.type === 'Literal' && typeof n.value === 'string') return { first: n.value.slice(0, 1), last: n.value.slice(-1) };
  if (n?.type === 'TemplateLiteral') {
    const text = (q: Node | undefined): string => (q?.value.cooked ?? q?.value.raw ?? '') as string;
    const head = text(n.quasis[0]);
    if (n.expressions.length === 0) return { first: head.slice(0, 1), last: head.slice(-1) };
    const tail = text(n.quasis[n.quasis.length - 1]);
    return { first: head === '' ? null : head.slice(0, 1), last: tail === '' ? null : tail.slice(-1) };
  }
  return { first: null, last: null };
}
const touchesOn = (edge: string): boolean => !/\s/.test(edge);
/**
 * Each operand of a join with what its edge tokens touch (PR #16 round 9, row 4): a token whose ends both lie within one
 * operand, each bounded by whitespace or the joined string's own edge (`outer`: what that edge touches, when the join is
 * itself one side of another), is a whole class; one that runs across a join with no whitespace between (`'duration-' +
 * '0'`), or meets an operand the scan can't read, is a fragment (addClassString's `touches`). An empty string joins its
 * neighbours. Two passes, one each way: linear in the operands.
 */
function joinedParts<T>(operands: readonly unknown[], outer: { start?: boolean; end?: boolean }, part: (node: unknown, touches: { start: boolean; end: boolean }) => T): T[] {
  const edges = operands.map(operandEdges);
  const start: boolean[] = [];
  let runs = outer.start === true;
  for (const e of edges) {
    start.push(runs);
    if (e.last !== '') runs = e.last === null || touchesOn(e.last);
  }
  const end: boolean[] = new Array<boolean>(edges.length);
  runs = outer.end === true;
  for (let k = edges.length - 1; k >= 0; k--) {
    end[k] = runs;
    const first = edges[k]!.first;
    if (first !== '') runs = first === null || touchesOn(first);
  }
  return operands.map((op, k) => part(op, { start: start[k]!, end: end[k]! }));
}

/**
 * The helper calls a join's operands hold whose result runs into a neighbour (PR #16 round 11 follow-up): an operand is a string to
 * its neighbours, so `"x" + cn("p-[13px]")` is `xp-[13px]` at run time, and none of the call's sites count, its middle
 * ones included; the walker skips it (addClassCall). A helper call that whitespace or the joined string's own edge bounds
 * on both sides (`"x " + cn("p-[13px]")`) keeps its sites. For a join the walker meets outside any class expression,
 * read once from its outermost node (`joinsRead`), so a long chain stays linear; a class expression's join is read the
 * same way as it is read (readClasses). Iterative, with the operands' edges of joinedParts.
 */
function markJoinCalls(scan: Scan, root: Node, base: number, st: State): void {
  if (scan.joinsRead?.has(root) === true) return;
  markTouching(scan, root, {}, base, st);
}
// The helper calls an operand holds, through joins, conditionals and template holes, whose result runs into a neighbour:
// each is read silently (round 14, row 1), so the strings that become part of its result give no site, and the helpers
// that reading reaches are marked for the walker to step over.
function markTouching(scan: Scan, operand: unknown, outer: { start?: boolean; end?: boolean }, base: number, st: State): void {
  const read = (scan.joinsRead ??= new Set());
  const root = operand;
  const todo: { node: unknown; touches: { start?: boolean; end?: boolean } }[] = [{ node: operand, touches: outer }];
  while (todo.length > 0) {
    const { node, touches } = todo.pop()!;
    const n = isNode(node) ? unwrap(node) : null;
    if (n === null) continue;
    if ((n.type === 'BinaryExpression' && n.operator === '+') || isStringConcat(n)) {
      if (read.has(n) && n !== root) continue;
      read.add(n);
      for (const p of joinedParts(joinOperands(n, read), touches, (op, t) => ({ node: op, touches: t }))) todo.push(p);
    } else if (n.type === 'ConditionalExpression') todo.push({ node: n.consequent, touches }, { node: n.alternate, touches });
    else if (n.type === 'LogicalExpression') todo.push({ node: n.left, touches }, { node: n.right, touches });
    else if (n.type === 'TemplateLiteral') {
      read.add(n); // read with its holes, so the walker doesn't read it again (visitJs)
      for (const h of templateHoles(n, touches)) todo.push(h);
    }
    else if (touches.start === true || touches.end === true) {
      // a helper in any form (helperOf); once: one already read, silently or not, is never read again, which would be
      // quadratic in a chain of templates nested in each other's holes, each met again by the walker (visitJs)
      const helper = helperOf(scan, n);
      if (helper !== null && scan.walkerSkips?.has(helper) !== true) readSilently(scan, helper, base, st);
    }
  }
}
/**
 * A helper call whose result runs into a neighbour, read as a class expression is, but silently (PR #16 round 14, row
 * 1): its strings, its template literals' text and holes, and the helpers they hold become part of its result, so they
 * give no class and no site, and each helper reached is marked read. Whatever that reading leaves (a non-helper call's
 * arguments, a JSX element) is its own place, which the walker still reads.
 */
function readSilently(scan: Scan, n: Node, base: number, st: State): void {
  scan.silent = (scan.silent ?? 0) + 1;
  try {
    readClasses(scan, { node: n, base, st, mode: 'expr' });
  } finally {
    scan.silent -= 1;
  }
}
/**
 * A template literal's holes, each an operand of the template's own join (PR #16 round 12, found testing row 2): a hole
 * touches its neighbour where the text beside it doesn't end or start with whitespace, or where it meets another hole,
 * and, at the template's edge, where the template does (`outer`). `` `a${cn("p-[13px]")}` `` is `ap-[13px]` at run time.
 */
function templateHoles(n: Node, outer: { start?: boolean; end?: boolean }): { node: unknown; touches: { start: boolean; end: boolean } }[] {
  const text = (q: Node | undefined): string => (q?.value.cooked ?? q?.value.raw ?? '') as string;
  const last = n.expressions.length - 1;
  return (n.expressions as unknown[]).map((node, i) => {
    const before = text(n.quasis[i]);
    const after = text(n.quasis[i + 1]);
    const start = before === '' ? (i === 0 ? outer.start === true : true) : touchesOn(before.slice(-1));
    const end = after === '' ? (i === last ? outer.end === true : true) : touchesOn(after.slice(0, 1));
    return { node, touches: { start, end } };
  });
}

// Reads a class expression part by part, from a stack, in source order: no recursion over its depth.
function readClasses(scan: Scan, root: ClassPart): void {
  const saved = { cond: scan.conditional, group: scan.group };
  const stack: ClassPart[] = [{ ...root, cond: scan.conditional ?? 0, group: scan.group }];
  try {
    while (stack.length > 0) {
      const part = stack.pop()!;
      const { base, st, cond = 0, group, quiet } = part;
      scan.conditional = cond;
      if (group === undefined) delete scan.group;
      else scan.group = group;
      const dynamic = () => {
        if (group !== undefined && group !== quiet) flagsOf(scan, group).dynamic = true;
      };
      // children, read in the order given (pushed in reverse; never spread, since an array may hold very many)
      const then = (children: readonly ClassPart[]) => {
        for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]!);
      };
      const child = (node: unknown, more: Partial<ClassPart> = {}): ClassPart => ({ node, base, st, mode: 'expr', cond, group, quiet, ...more });
      // a join's operands, each one side of it (joinedParts); `outer`, what the join's own edges touch
      const join = (n: Node, outer: { start?: boolean; end?: boolean }) => then(joinedParts(joinOperands(n), outer, (node, touches) => child(node, { mode: 'joined', touches })));
      if (part.mode === 'key') {
        const key = part.node as Node;
        addClassString(scan, key.name, key.start + base, st);
        continue;
      }
      if (!isNode(part.node)) continue;
      const n = unwrap(part.node);
      if (part.mode === 'joined') {
        const touches = part.touches ?? {};
        if (n.type === 'Literal' && typeof n.value === 'string') addClassString(scan, n.value, n.start + base + 1, st, touches);
        else if (n.type === 'TemplateLiteral') {
          // its outer text's edges are the operand's; a hole inside it touches the tokens beside it
          const parts = templateParts(scan, n, base);
          parts.forEach((p, i) => addClassString(scan, p.text, p.start, st, { start: i > 0 || touches.start === true, end: i < parts.length - 1 || touches.end === true }));
          if ((scan.silent ?? 0) > 0) then((n.expressions as unknown[]).map((e) => child(e))); // holes: part of the result
        } else if (n.type === 'ConditionalExpression' || n.type === 'LogicalExpression') {
          // each value it may take is the operand, with the operand's edges
          const [a, b] = n.type === 'ConditionalExpression' ? [n.consequent, n.alternate] : [n.left, n.right];
          then([child(a, { mode: 'joined', touches, cond: cond + 1 }), child(b, { mode: 'joined', touches, cond: cond + 1 })]);
        } else if ((n.type === 'BinaryExpression' && n.operator === '+') || isStringConcat(n)) {
          join(n, touches); // a join that is one value of an operand keeps the outer join's edges
        } else if (helperOf(scan, n) !== null) {
          // a helper, in any form (helperOf), is a string whose edges are class edges (PR #16 round 11 follow-up): bounded
          // on both sides, its classes are read here, as the walker would read them (the CallExpression and
          // TaggedTemplateExpression cases mark it read); touching a neighbour, its result runs into it, so none of its
          // sites count, with any nested in it (the walker buries it when it meets the join: markJoinCalls)
          if (touches.start === true || touches.end === true) dynamic();
          else then([child(helperOf(scan, n))]);
        } else {
          // any other operand (an array, a spread, an object, a call, a name) is no string the scan can read: at run time it
          // is joined as its string form (`"x".concat(["p-[13px]"])` is `xp-[13px]`), so it is dynamic, gives no site and
          // is read no further, and touches the tokens beside it (operandEdges; PR #16 round 11, row 4)
          dynamic();
        }
        continue;
      }
      if (part.mode === 'deep') {
        if (n.type === 'ObjectExpression') {
          // a config's `base` always applies; its variants, slots and compound variants only when selected
          then(n.properties.map((p: Node) => {
            const always = p.type === 'Property' && !p.computed && (p.key?.name === 'base' || p.key?.value === 'base');
            return child(p.type === 'Property' ? p.value : p.argument, { mode: 'deep', cond: always ? cond : cond + 1 });
          }));
        } else if (n.type === 'ArrayExpression') {
          then(n.elements.map((el: unknown) => child(el, { mode: 'deep' })));
        } else {
          then([child(n)]);
        }
        continue;
      }
      switch (n.type) {
        case 'Literal':
          if (typeof n.value === 'string') addClassString(scan, n.value, n.start + base + 1, st);
          break;
        case 'TemplateLiteral': {
          if (n.expressions.length > 0) dynamic();
          const parts = templateParts(scan, n, base);
          parts.forEach((p, i) => addClassString(scan, p.text, p.start, st, { start: i > 0, end: i < parts.length - 1 }));
          if ((scan.silent ?? 0) > 0) then((n.expressions as unknown[]).map((e) => child(e))); // holes: part of the result
          break;
        }
        case 'ConditionalExpression':
          then([child(n.consequent, { cond: cond + 1 }), child(n.alternate, { cond: cond + 1 })]);
          break;
        case 'LogicalExpression':
          then([child(n.left, { cond: cond + 1, quiet: n.operator === '&&' && quiet === undefined ? group : quiet }), child(n.right, { cond: cond + 1 })]);
          break;
        case 'BinaryExpression':
          // a joined string (`'duration-' + '0'`) is no list of its parts' tokens (PR #16 round 5, row 25): the motion rules
          // skip the whole join; a token that runs across a join is no class (round 6, row 6), and one within an operand is
          // (round 9, row 4)
          dynamic();
          if (n.operator === '+') join(n, {});
          else then([child(n.left, { mode: 'joined', touches: { end: true } }), child(n.right, { mode: 'joined', touches: { start: true } })]);
          break;
        case 'ArrayExpression':
          then(n.elements.map((el: unknown) => child(el)));
          break;
        case 'SpreadElement':
          then([child(n.argument)]);
          break;
        case 'ObjectExpression':
          // clsx's `{ class: condition }`: a key applies only when its value is truthy
          then(n.properties.flatMap((p: Node): ClassPart[] => {
            if (p.type !== 'Property') {
              dynamic(); // a spread: its keys are unknown
              return [];
            }
            if (!p.computed && p.key.type === 'Identifier') return [child(p.key, { mode: 'key', cond: cond + 1 })];
            return [child(p.key, { cond: cond + 1 })];
          }));
          break;
        case 'CallExpression': {
          if (isStringConcat(n)) {
            dynamic(); // a join, as `+` is (round 9, row 4)
            join(n, {});
            break;
          }
          const name = calleeName(scan, n.callee);
          if (name === null) {
            dynamic(); // another function: whatever classes it returns
            break;
          }
          // read here, so the walker steps over it (round 12, row 1: reading each nested helper again from the walker was
          // quadratic in the nesting); marked as it is read, and what this reading leaves unread under it, a template
          // literal's holes, the walker still reads (round 13, row 3)
          (scan.walkerSkips ??= new Set()).add(n);
          // a helper call's tokens are one group, unless one is already open (a call inside a class attribute); an optional
          // one's are under one more condition (round 15, row 13: optionalLink)
          const own = group ?? n.start + base;
          const under = optionalLink(n) ? cond + 1 : cond;
          then((n.arguments as Node[]).map((arg) => child(arg, { mode: CONFIG_FNS.has(name) ? 'deep' : 'expr', group: own, cond: under })));
          break;
        }
        case 'TaggedTemplateExpression':
          if (calleeName(scan, n.tag) !== null) {
            (scan.walkerSkips ??= new Set()).add(n);
            then([child(n.quasi)]);
          } else dynamic();
          break;
        case 'ChainExpression': {
          // an optional helper call (`cn?.(…)`) is the call it holds here too (helperOf; PR #16 round 15, row 2): read as a
          // call is, in this expression's group, so a touching helper's silent reading reaches it at any depth, as the
          // joined mode and markTouching already did. Any other optional chain is dynamic, as before.
          const helper = helperOf(scan, n);
          if (helper !== null) then([child(helper)]);
          else dynamic();
          break;
        }
        case 'Identifier':
          if (n.name !== 'undefined') dynamic();
          break;
        default:
          dynamic();
          break;
      }
    }
  } finally {
    scan.conditional = saved.cond;
    if (saved.group === undefined) delete scan.group;
    else scan.group = saved.group;
  }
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

/**
 * The filler standing for each run-time part of a template value (PR #16 round 8, row 4): one fixed code unit, a lone
 * surrogate. A template's static text can't hold it once sanitised (each one there becomes U+FFFD), and CSS escape
 * decoding never gives one (an escaped surrogate decodes to U+FFFD), so a token holds it exactly where it overlaps a
 * filler's range in the built text. Nothing searches for a marker absent from the file: the search it replaces
 * (`holeFor`) lengthened one until the whole file lacked it, quadratic on a file holding its stem.
 */
export const HOLE = String.fromCharCode(0xdbff);
const REPLACEMENT = String.fromCharCode(0xfffd);
/** A template's static text, with any code unit that would read as a filler (HOLE) replaced by U+FFFD. */
export const sanitised = (text: string): string => (text.includes(HOLE) ? text.split(HOLE).join(REPLACEMENT) : text);

/**
 * A value assembled from static text and expressions: only the final unit is known. A var() built at run time
 * (`var(--space-${n}, 4px)`) is a dynamic site, `display` as written (default: its expressions' source), and its
 * static parts, a fallback among them, are judged with each expression as a hole.
 */
export function resolveParts(parts: ({ text: string } | { expr: Node })[], scan: Scan, base: number, display?: string): Resolved[] {
  if (parts.every((p) => 'text' in p)) return [{ text: parts.map((p) => (p as { text: string }).text).join(''), dynamic: false }];
  // the source from the first expression to the last (no spread of every expression's offset: a template may hold many)
  let from = Infinity;
  let to = -Infinity;
  for (const p of parts) {
    if ('expr' in p) {
      from = Math.min(from, p.expr.start);
      to = Math.max(to, p.expr.end);
    }
  }
  const span = () => scan.text.slice(from + base, to + base);
  const hole = HOLE;
  // the built text: each static part as written (sanitised), each expression one filler
  const written = { text: parts.map((p) => ('text' in p ? sanitised(p.text) : hole)).join(''), hole };
  const head = parts[0];
  if (head !== undefined && 'text' in head && leadingFunction(head.text) === 'var') { // `v\61r(` too: names are decoded
    return [{ text: display ?? span(), dynamic: true }, { text: written.text, dynamic: false, hole }];
  }
  const last = parts[parts.length - 1];
  if (last !== undefined && 'text' in last && UNITS.has(asciiLower(cssIdentName(last.text.trim())))) return [{ text: `1${last.text.trim()}`, dynamic: false, written }];
  return [{ text: span(), dynamic: true, written }];
}

/**
 * Each value an expression may give a style property: a literal, a constant, a template (resolveParts), or one the scan
 * can't read (dynamic). A branch (`?:`, `||`, `??`, `&&`'s right) gives each of its values, read from a stack of its own,
 * at any depth (PR #16 round 8, row 5).
 */
export function resolveValue(scan: Scan, node: unknown, base: number, property: string): Resolved[] {
  const out: Resolved[] = [];
  const stack: unknown[] = [node];
  while (stack.length > 0) {
    const next = stack.pop();
    if (!isNode(next)) continue;
    const n = unwrap(next);
    if (n.type === 'ConditionalExpression') stack.push(n.alternate, n.consequent);
    else if (n.type === 'LogicalExpression') {
      stack.push(n.right);
      if (n.operator !== '&&') stack.push(n.left);
    } else {
      for (const r of valueOf(scan, n, base, property)) out.push(r);
    }
  }
  return out;
}
// The values of an expression that isn't a branch.
function valueOf(scan: Scan, n: Node, base: number, property: string): Resolved[] {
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
export function addResolved(scan: Scan, property: string, resolved: Resolved[], st: State, snippet: string, offset: number, tag: number, more: StyleMore = {}): void {
  const name = cssIdentName(property);
  if (more.motionOnly === true && !isMotionStyle(name)) return;
  const sites = resolved.map((r, i) =>
    push(scan, `s:${offset}:${tag}:${i}:${r.text}`, offset, st, {
      kind: 'style', property: name, value: r.text, snippet, ...(r.dynamic ? { dynamic: true } : {}), ...(r.hole === undefined ? {} : { hole: r.hole }),
      ...(r.written === undefined ? {} : { written: r.written }), ...(more.important === true ? { important: true } : {}),
      ...(more.motionOnly === true ? { motionOnly: true } : {}),
    }),
  );
  // a transition declaration of the element's style (PR #16 round 4): one value, written where the element reads it
  if (scan.app !== undefined && isMotionStyle(name) && sites.length > 0) {
    const sure = (scan.unsure ?? 0) === 0 && more.sure !== false;
    scan.app.entries.push({ site: sites[0]!, sure, from: more.static === true ? 'static' : 'bound' });
  }
}

/**
 * How a style declaration was written: `important` (`!important`, Svelte's `|important`); `motionOnly`, one recorded
 * for the motion rules only (a static style attribute's, whose values stylelint judges, or an `all`, which no value rule
 * reads); `static`, a static style attribute's; `sure: false`, a value that may be one of several at run time
 * (`on ? a : b`).
 */
export interface StyleMore {
  important?: boolean;
  motionOnly?: boolean;
  static?: boolean; // a static style attribute's (StyleApplication.from)
  sure?: boolean;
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
  if (!isStyleProperty(property)) {
    if (!isMotionStyle(cssIdentName(property))) return;
    more = { ...more, motionOnly: true }; // `all`: for the motion rules only
  }
  const choice = isNode(value) && ['ConditionalExpression', 'LogicalExpression'].includes(unwrap(value).type);
  addResolved(scan, property, resolveValue(scan, value, base, property), st, snippet, offset, isNode(value) ? value.start + base : 0, choice ? { ...more, sure: false } : more);
}

// A style the scan can't read (a computed key, a name it can't resolve, a whole template string): it may hold any
// declaration, so its element's motion is the rendered stage's (PR #16 round 4).
function dynamicSite(scan: Scan, n: Node, base: number, st: State): void {
  if (scan.app !== undefined) scan.app.unknown = true;
  const text = scan.text.slice(n.start + base, n.end + base);
  push(scan, `d:${n.start + base}`, n.start + base, st, { kind: 'style', value: text, snippet: text, dynamic: true });
}

/**
 * `padding: 13px; color: var(--x)` as declarations; `start` is the file offset of css[0], or `fileAt` gives the file
 * offset of each css offset (a decoded attribute value: PR #16 round 7, row 8). Text PostCSS can't read as a list of
 * declarations gives no motion rule anything (round 7, row 16): its element's style is left to the rendered stage, and
 * only the value checks read the declarations a split at top-level semicolons finds (a motion-only style, none).
 */
export function addStyleDeclarations(scan: Scan, css: string, start: number, st: State, more: StyleMore = {}, fileAt: (offset: number) => number = (o) => start + o): void {
  // read as CSS (PR #16 round 3, row 10), so a declaration keeps its priority however it is written (`!/**/important`)
  let root: postcss.Root | null = null;
  try {
    root = postcss.parse(css, { map: false });
  } catch {
    // not CSS postcss reads
  }
  if (root !== null && root.nodes.every((n) => n.type === 'decl' || n.type === 'comment')) {
    root.walkDecls((d) => {
      const name = d.prop.trim();
      const property = cssIdentName(name).startsWith('--') ? name : asciiLower(name); // a custom property keeps its case
      const only = !isStyleProperty(property);
      if (only && !isMotionStyle(cssIdentName(property))) return;
      const from = d.source?.start?.offset ?? 0;
      const snippet = css.slice(from, d.source?.end?.offset ?? css.length).trim().replace(/(?<!\\);$/, ''); // its own `;`, never an escaped one
      addResolved(scan, property, [{ text: d.value, dynamic: false }], st, snippet, fileAt(from), 0, { ...more, ...(d.important ? { important: true } : {}), ...(only ? { motionOnly: true } : {}) });
    });
    return;
  }
  if (scan.app !== undefined) scan.app.unknown = true;
  if (more.motionOnly !== true) splitDeclarations(scan, css, st, more, fileAt);
}
// The value checks' reading of a style PostCSS can't read: each declaration a top-level semicolon ends, motion-only ones
// (a transition, `all`) left out.
function splitDeclarations(scan: Scan, css: string, st: State, more: StyleMore, fileAt: (offset: number) => number): void {
  let depth = 0;
  let from = 0;
  const declare = (to: number) => {
    const decl = css.slice(from, to);
    const colon = decl.indexOf(':');
    if (colon < 0) return;
    const name = decl.slice(0, colon).trim();
    const property = cssIdentName(name).startsWith('--') ? name : asciiLower(name); // a custom property keeps its case
    const raw = decl.slice(colon + 1).trim();
    const value = splitImportant(raw).value;
    if (!isStyleProperty(property)) return;
    const offset = fileAt(from + (decl.length - decl.trimStart().length));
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
 * `style={…}` / `:style="…"` expressions, each one style application (inStyleApplication) of an element whose style is
 * its own when `st.element`: what a spread, a condition or a named object holds is read as unsure (PR #16 round 4).
 * Anything it cannot read statically is recorded as a dynamic site.
 */
export function addStyleExpr(scan: Scan, node: unknown, base: number, st: State): void {
  inStyleApplication(scan, () => readStyle(scan, node, base, st), st.element === true);
}

// One part of a style expression still to read (readStyle): an expression, one property of an object (`keys`: the object's
// keys so far), or the end of a shared object's reading (`done`: its name and declaration node, the application it was
// read into, `outer`, and its own, `read`). `unsure`: how many places it is under where what it records may be absent or
// replaced at run time (Scan.unsure).
type StylePart =
  | { kind: 'expr'; node: unknown; base: number; unsure: number }
  | { kind: 'property'; node: Node; base: number; unsure: number; keys: Set<string> }
  | { kind: 'done'; name: string; node: Node; outer: StyleApplication | undefined; read: StyleApplication };

/**
 * Reads a style expression part by part, from a stack, in source order: no recursion over its depth (PR #16 round 8, row
 * 5). A shared object (a `const` object literal, spread or named) is read once per scan (round 9, row 1), into an
 * application of its own: its sites are recorded then, each once, as origin/main records them, and what it means for the
 * motion rules is kept by its declaration node: an element whose style reaches it is left unjudged when it holds a
 * transition declaration (another place's, never sure) or anything the scan can't read. Every later reading of it gives
 * that in constant time, so spreads of spreads (`{ ...a, ...a }` over and over) cost one reading per object and one step
 * per spread, never one per path. A cycle (a `const` read before it is set, a ReferenceError at run time) is dynamic where
 * the reading closes it.
 */
function readStyle(scan: Scan, node: unknown, base: number, st: State): void {
  const saved = { unsure: scan.unsure, app: scan.app };
  const stack: StylePart[] = [{ kind: 'expr', node, base, unsure: scan.unsure ?? 0 }];
  const unjudged = () => {
    if (scan.app !== undefined) scan.app.unknown = true;
  };
  try {
    while (stack.length > 0) {
      const part = stack.pop()!;
      if (part.kind === 'done') {
        scan.resolving.delete(part.name);
        const blocks = part.read.unknown || part.read.entries.length > 0;
        (scan.shared ??= new Map()).set(part.node, blocks);
        if (part.outer === undefined) delete scan.app;
        else scan.app = part.outer;
        if (blocks) unjudged();
        continue;
      }
      scan.unsure = part.unsure;
      const { base: b, unsure } = part;
      const expr = (n: unknown, more = 0): StylePart => ({ kind: 'expr', node: n, base: b, unsure: unsure + more });
      if (part.kind === 'property') {
        const p = part.node;
        if (p.type === 'SpreadElement') {
          stack.push(expr(p.argument, 1));
          continue;
        }
        if (p.type !== 'Property') continue;
        if (p.computed) {
          dynamicSite(scan, p, b, st);
          continue;
        }
        const key = p.key.type === 'Identifier' ? p.key.name : p.key.type === 'Literal' && typeof p.key.value === 'string' ? p.key.value : null;
        if (key === null) continue;
        // a key set twice keeps its first place with its last value, which the order of declarations doesn't show
        if (part.keys.has(cssProperty(key)) && scan.app !== undefined) scan.app.unknown = true;
        part.keys.add(cssProperty(key));
        addStyleValue(scan, cssProperty(key), p.value, b, st, scan.text.slice(p.start + b, p.end + b), p.start + b);
        continue;
      }
      if (!isNode(part.node)) continue;
      const n = unwrap(part.node);
      switch (n.type) {
        case 'ObjectExpression': {
          const keys = new Set<string>();
          for (let i = n.properties.length - 1; i >= 0; i--) stack.push({ kind: 'property', node: n.properties[i], base: b, unsure, keys });
          break;
        }
        case 'ArrayExpression':
          for (let i = n.elements.length - 1; i >= 0; i--) stack.push(expr(n.elements[i]));
          break;
        case 'ConditionalExpression':
          stack.push(expr(n.alternate, 1), expr(n.consequent, 1));
          break;
        case 'LogicalExpression':
          stack.push(expr(n.right, 1));
          if (n.operator !== '&&') stack.push(expr(n.left, 1));
          break;
        case 'Literal':
          if (typeof n.value === 'string') addStyleDeclarations(scan, n.value, n.start + b + 1, st);
          else if (n.value !== null && typeof n.value !== 'boolean') dynamicSite(scan, n, b, st);
          break;
        case 'TemplateLiteral':
          if (n.expressions.length === 0) addStyleDeclarations(scan, n.quasis[0].value.cooked ?? '', templateParts(scan, n, b)[0]!.start, st);
          else dynamicSite(scan, n, b, st);
          break;
        case 'Identifier': {
          if (n.name === 'undefined') break;
          const obj = scan.objects.get(n.name);
          if (obj === undefined || scan.resolving.has(n.name)) {
            dynamicSite(scan, n, b, st);
            break;
          }
          // a shared object: its declarations are another place's; read once per scan, into an application of its own
          const known = scan.shared?.get(obj.node);
          if (known !== undefined) {
            if (known) unjudged();
            break;
          }
          scan.resolving.add(n.name);
          const read: StyleApplication = { id: -1, entries: [], unknown: false };
          stack.push({ kind: 'done', name: n.name, node: obj.node, outer: scan.app, read }, { kind: 'expr', node: obj.node, base: obj.base, unsure: unsure + 1 });
          scan.app = read;
          break;
        }
        default:
          dynamicSite(scan, n, b, st);
      }
    }
  } finally {
    scan.unsure = saved.unsure;
    if (saved.app === undefined) delete scan.app;
    else scan.app = saved.app;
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

const identName = (n: unknown): string => (isNode(n) && n.type === 'JSXIdentifier' ? String(n.name) : '');
// A JSX name as written (`a.b.c`, `svg:rect`), read in one pass over a member chain.
const jsxName = (n: Node | null | undefined): string => {
  const parts: string[] = [];
  let cur: unknown = n;
  for (; isNode(cur) && cur.type === 'JSXMemberExpression'; cur = cur.object) parts.push(identName(cur.property));
  parts.push(isNode(cur) && cur.type === 'JSXNamespacedName' ? `${identName(cur.namespace)}:${identName(cur.name)}` : identName(cur));
  return parts.reverse().join('.');
};
const isFunction = (n: unknown): boolean => isNode(n) && FUNCTIONS.has(unwrap(n).type);

/** Walks any ESTree/JSX tree (walkTree), recording style objects, class attributes and class-helper calls. */
export function walkJs(root: unknown, scan: Scan, base: number, state: State): void {
  // a helper call a class expression has read, or one whose result runs into a neighbour (read silently: markTouching),
  // is stepped over (addClassCall), and what lies under it is still walked (rounds 13 and 14)
  walkTree(root, state, (node, st) => visitJs(node, scan, base, st));
}
function visitJs(node: Node, scan: Scan, base: number, st: State): State {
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
      if (tag !== '') {
        const attributes = node.openingElement?.attributes;
        // one class list for all the element's class attributes, unless one is repeated: a repeated attribute is a group of
        // its own, never a sibling of the one the element keeps (PR #16 round 6, row 5)
        next = { ...st, path: tagPath(st.path, tag), element: ownAttributes(tag, attributes), classGroup: repeated(attributes) ? undefined : (node.openingElement?.start ?? node.start) + base };
      }
      break;
    }
    case 'JSXAttribute': jsxAttribute(node, scan, base, st); break;
    case 'BinaryExpression':
      if (node.operator === '+') markJoinCalls(scan, node, base, st);
      break;
    case 'TemplateLiteral':
      // its holes, wherever it stands, once: a template nested in another's hole was read with it
      if (node.expressions?.length > 0 && scan.joinsRead?.has(node) !== true) markTouching(scan, node, {}, base, st);
      break;
    case 'CallExpression':
      // a concat chain is read once, from its outermost call, which the walker meets first: every call down it is noted
      // (`concatsMet`), so a long chain stays linear (round 10, row 1)
      if (isConcatCall(node) && scan.concatsMet?.has(node) !== true && isStringConcat(node, (scan.concatsMet ??= new Set()))) markJoinCalls(scan, node, base, st);
      addClassCall(scan, node, base, st);
      break;
    case 'TaggedTemplateExpression':
      if (scan.walkerSkips?.has(node) !== true) addClassExpr(scan, node, base, st); // one a class expression has read: once
      break;
    default: break;
  }
  return next;
}

/**
 * Whether a JSX or Astro element's class and style attributes are its own (PR #16 rounds 4 and 5): an intrinsic element
 * (a lower-case name, `my-el` too), never a component (`Card`, `motion.div`), which decides where they go and what joins
 * them; no spread attribute, which may replace them; and no class or style attribute written twice.
 */
function ownAttributes(tag: string, attributes: unknown): boolean {
  if (!/^[a-z][^.:]*$/.test(tag) || !Array.isArray(attributes)) return /^[a-z][^.:]*$/.test(tag);
  if (attributes.some((a: Node) => a?.type === 'JSXSpreadAttribute')) return false;
  return !repeated(attributes);
}
// Whether an element writes a class or style attribute twice.
function repeated(attributes: unknown): boolean {
  if (!Array.isArray(attributes)) return false;
  const names = attributes.map((a: Node) => jsxName(a?.name)).filter((name) => name === 'style' || CLASS_ATTRS.has(name));
  return new Set(names).size !== names.length;
}

function jsxAttribute(node: Node, scan: Scan, base: number, st: State): void {
  const name = jsxName(node.name);
  const value = node.value as Node | null;
  if (value === null || value === undefined) return;
  if (name === 'style') {
    if (value.type === 'JSXExpressionContainer') addStyleExpr(scan, value.expression, base, st);
    // a string style (Solid, Preact; Astro's static style): one element's static inline style (PR #16 round 5, row 26)
    else if (value.type === 'Literal' && typeof value.value === 'string') {
      inStyleApplication(scan, () => addStyleDeclarations(scan, value.value, value.start + base + 1, st, { motionOnly: true, static: true }), st.element === true);
    }
  } else if (name === 'define:vars' && st.path?.tag === 'style' && value.type === 'JSXExpressionContainer') {
    defineVars(scan, value.expression, base, st);
  } else if (CLASS_ATTRS.has(name)) {
    // every class attribute of one element is one list (PR #16 round 5, rows 5 and 17)
    inClassGroup(scan, st.classGroup ?? node.start + base, () => {
      if (value.type === 'JSXExpressionContainer') addClassExpr(scan, value.expression, base, st);
      else addClassExpr(scan, value, base, st);
    }, st.element === true);
  }
}
