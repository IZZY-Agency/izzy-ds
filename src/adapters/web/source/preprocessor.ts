// SCSS and Less on the postcss-node side (Plan 4 Task 4): variable definitions, mixin and function definitions and
// calls, the variables a block binds, and the facts a stylesheet contributes to a run. Node shapes are postcss-scss
// 4.0.9's and postcss-less 6.0.0's (probed). value-check.ts judges the values.
import type { Container, Document } from 'postcss';
import { groupsOf } from './constrained.js';
import { cssAtRule, cssIdentEnd, cssIdentName, isLessNonAtRule } from './css-ident.js';
import { asciiLower } from './css-tokens.js';
import { applyTokens, parseArbitrary } from './tailwind.js';
import { feedKeysOf, propertyStem, variableUses, variableValue, type FeedKey } from './value-check.js';

/** The postcss node fields read here; postcss-less adds `variable`, `mixin`, `function` and `raws.identifier`. */
export interface PreprocessorNode {
  type: string;
  parent?: PreprocessorNode | undefined;
  nodes?: PreprocessorNode[];
  prop?: string;
  value?: string;
  name?: string;
  params?: string;
  selector?: string;
  variable?: boolean;
  mixin?: boolean;
  function?: boolean;
  raws?: { identifier?: string; afterName?: string };
}

// Splits on `sep` outside brackets and quotes.
function splitTop(text: string, sep: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quote !== null) {
      if (c === '\\') i++;
      else if (c === quote) quote = null;
    } else if (c === '"' || c === "'") quote = c;
    else if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    else if (c === sep && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

// The text inside the first balanced parentheses from `from`, with where it opens; null without any.
function parenGroup(text: string, from = 0): { open: number; inner: string } | null {
  const open = text.indexOf('(', from);
  if (open === -1) return null;
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === '(') depth++;
    else if (text[i] === ')' && --depth === 0) return { open, inner: text.slice(open + 1, i) };
  }
  return null;
}

// Less separates arguments with `;` when any is there, else `,`.
const argumentsOf = (inner: string, less: boolean) => splitTop(inner, less && splitTop(inner, ';').length > 1 ? ';' : ',');

/**
 * The variable definitions a node makes: an SCSS `$x: …` declaration, a Less `@x: …` variable at-rule, and each value
 * of a Less detached ruleset used as a map (`@spacers: { 1: @spacer; }`, read with `@spacers[1]`): its keys are never
 * values. Less variables carry `variable`; a detached ruleset has an empty value and child declarations.
 */
export function definitionsOf(node: PreprocessorNode): { name: string; value: string }[] {
  if (node.type === 'decl' && node.prop?.startsWith('$') && node.value !== undefined) return [{ name: node.prop, value: variableValue(node.value) }];
  if (node.type !== 'atrule' || node.variable !== true) return [];
  const name = `@${node.name ?? ''}`;
  if (typeof node.value === 'string' && node.value.trim() !== '') return [{ name, value: variableValue(node.value) }];
  return (node.nodes ?? []).flatMap((d) => (d.type === 'decl' && d.value !== undefined ? [{ name, value: variableValue(d.value) }] : []));
}

/** The one definition a declaration or a Less variable at-rule makes (not a detached ruleset), judged where it is made. */
export function definitionOf(node: PreprocessorNode): { name: string; value: string } | null {
  if (node.type === 'atrule' && (node.value ?? '').trim() === '') return null;
  return definitionsOf(node)[0] ?? null;
}

// An SCSS callee written right before its argument list: `pad(`, `mod.pad (`; `m using ($v)` has no arguments.
const SCSS_CALLEE = /^\s*([A-Za-z_][\w-]*(?:\.[A-Za-z_][\w-]*)?)\s*\(/;

/**
 * A mixin call and its arguments: SCSS `@include name(args)` (the group must follow the name), `@content(args)`, and a
 * postcss-less mixin call `.name(args);` (`mixin: true`).
 */
export function callOf(node: PreprocessorNode): { callee: string; args: string[]; snippet: string } | null {
  if (node.type !== 'atrule') return null;
  if (node.mixin === true) {
    const text = `${node.raws?.identifier ?? '.'}${node.name ?? ''}${node.raws?.afterName ?? ''}${node.params ?? ''}`;
    const group = parenGroup(text);
    return group === null ? null : { callee: text.slice(0, group.open).trim(), args: argumentsOf(group.inner, true), snippet: text.trim() };
  }
  if (isLessNonAtRule(node)) return null; // a Less variable, detached ruleset or each(): no SCSS directive of that name
  const params = node.params ?? '';
  if (node.name === 'content') {
    const group = /^\s*\(/.test(params) ? parenGroup(params) : null;
    return group === null ? null : { callee: '@content', args: splitTop(group.inner, ','), snippet: `@content${params}` };
  }
  if (node.name !== 'include') return null;
  const callee = SCSS_CALLEE.exec(params);
  const group = callee === null ? null : parenGroup(params);
  return group === null ? null : { callee: callee![1]!, args: splitTop(group.inner, ','), snippet: `@include ${params.trim()}` };
}

// A Less mixin definition: a rule whose selector is `.name(…)` or `#name(…)` (postcss-less).
const LESS_MIXIN_DEFINITION = /^\s*[.#][\w-]+\s*\(/;

// The parameter list of an SCSS `@mixin` / `@function` or a Less mixin definition, split; null for any other node.
function parametersOf(node: PreprocessorNode): string[] | null {
  if (node.type === 'atrule' && !isLessNonAtRule(node) && (node.name === 'mixin' || node.name === 'function')) return splitTop(parenGroup(node.params ?? '')?.inner ?? '', ',');
  if (node.type === 'rule' && LESS_MIXIN_DEFINITION.test(node.selector ?? '')) return argumentsOf(parenGroup(node.selector!)?.inner ?? '', true);
  return null;
}

/**
 * The parameters given a default value (`@mixin pad($size: 13px)`, Less `.pad(@size: 13px)`): each default is judged
 * as a variable definition is (checkPreprocessorVariable).
 */
export function parameterDefaultsOf(node: PreprocessorNode): { name: string; value: string }[] {
  return (parametersOf(node) ?? []).flatMap((p) => {
    const m = /^\s*([$@][A-Za-z_][\w-]*)\s*:\s*([\s\S]*\S)\s*$/.exec(p);
    return m ? [{ name: m[1]!, value: variableValue(m[2]!) }] : [];
  });
}

/** How a mixin or function definition is written: `@mixin pad($size: 13px)`, `.pad(@size: 13px)`. */
export function signatureOf(node: PreprocessorNode): string {
  const text = node.type === 'atrule' ? `@${node.name ?? ''} ${node.params ?? ''}` : (node.selector ?? '');
  return text.replace(/\s+/g, ' ').trim();
}

/** The SCSS function an `@function name(…)` at-rule defines. */
export function functionDefinitionOf(node: PreprocessorNode): string | null {
  return node.type === 'atrule' && !isLessNonAtRule(node) && node.name === 'function' ? (/^\s*([A-Za-z_][\w-]*)/.exec(node.params ?? '')?.[1] ?? null) : null;
}

/**
 * The preprocessor variables bound around a node: SCSS `@mixin` and `@function` parameters, `@each` and `@for`
 * variables, `@include … using (…)` parameters, and Less mixin parameters (with `@arguments`).
 */
export function localVariablesOf(node: PreprocessorNode): Set<string> {
  const names = new Set<string>();
  const param = (p: string) => {
    const m = /^\s*([$@][A-Za-z_][\w-]*)/.exec(p);
    if (m) names.add(m[1]!);
  };
  for (let n = node.parent; n !== undefined; n = n.parent) {
    const params = n.params ?? '';
    const definition = parametersOf(n);
    if (definition !== null) {
      for (const p of definition) param(p);
      if (n.type === 'rule') names.add('@arguments'); // Less binds @arguments in every mixin
    } else if (n.type === 'atrule' && isLessNonAtRule(n)) {
      // a Less variable (a detached ruleset's body is read as written) or an each() call binds no SCSS name
    } else if (n.type === 'atrule' && n.name === 'each') {
      for (const m of (params.split(/\sin\s/)[0] ?? '').matchAll(/\$[A-Za-z_][\w-]*/g)) names.add(m[0]);
    } else if (n.type === 'atrule' && n.name === 'for') {
      param(params);
    } else if (n.type === 'atrule' && n.name === 'include') {
      const using = /\busing\s*(\()/.exec(params);
      if (using) for (const p of splitTop(parenGroup(params, using.index)?.inner ?? '', ',')) param(p);
    }
  }
  return names;
}

/**
 * An at-rule whose params hold a `{…}` body (Less `each(@list, {…})`, a detached ruleset passed to a mixin): the body
 * is not parsed into nodes, so nothing in it can be checked. Interpolations (`#{…}`, `@{…}`) and braces inside quoted
 * strings are not bodies.
 */
export function hasParamsBody(node: PreprocessorNode): boolean {
  if (node.type !== 'atrule') return false;
  const text = `${node.params ?? ''} ${node.value ?? ''}`.replace(/(["'])(?:\\.|(?!\1)[^\\])*\1/g, '').replace(/[#@]\{[^{}]*\}/g, '');
  return /\{/.test(text);
}

/** Whether a property takes part in a constrained group, judged by its literal stem; a dynamic name may. */
const constrains = (prop: string) => {
  const stem = propertyStem(prop);
  return stem === null || groupsOf(stem).length > 0;
};

/**
 * The custom properties and preprocessor variables a declaration uses in a constrained property, each with what it
 * feeds there (FeedKey); `locals` excepted. `hole`: a template's run-time parts (value-check's Ctx), never a name. The
 * property comes decoded (cssIdentName).
 */
export function constrainedFeeds(
  decl: { prop: string; value: string },
  locals: ReadonlySet<string> = new Set(),
  hole?: string,
): { name: string; keys: FeedKey[] }[] {
  if (decl.prop.startsWith('--') || decl.prop.startsWith('$') || !constrains(decl.prop)) return [];
  return variableUses(decl.value, hole)
    .filter((u) => !(u.preprocessor && locals.has(u.name)))
    .map((u) => ({ name: u.name, keys: feedKeysOf(decl.prop, u.inMath) }));
}

/** Records that `name` feeds `keys`. */
export function addFeed(feeds: Map<string, Set<FeedKey>>, name: string, keys: readonly FeedKey[]): void {
  const set = feeds.get(name);
  if (set === undefined) feeds.set(name, new Set(keys));
  else for (const k of keys) set.add(k);
}

/**
 * A name a definition refers to (PR #13 round 2 row 3): what the defined name feeds reaches it too, as a math operand
 * when the reference is one in the definition (`--w: calc(var(--n) * 2)`).
 */
export interface Alias {
  name: string;
  inMath: boolean;
}
/** Each custom property and preprocessor variable -> the names its definitions refer to. */
export type Aliases = Map<string, Alias[]>;

/** Records the names `value`, a definition of `name`, refers to; `locals` (a mixin's, function's or loop's) excepted. */
export function addAliases(aliases: Aliases, name: string, value: string, locals: ReadonlySet<string> = new Set(), hole?: string): void {
  const refs = variableUses(value, hole).filter((u) => !(u.preprocessor && locals.has(u.name)));
  if (refs.length === 0) return;
  const list = aliases.get(name) ?? [];
  for (const r of refs) if (!list.some((a) => a.name === r.name && a.inMath === r.inMath)) list.push({ name: r.name, inMath: r.inMath });
  aliases.set(name, list);
}

// What a key becomes past a math operand: a unitless number is a factor there.
const throughMath = (key: FeedKey): FeedKey => (key === 'unknown' || key.endsWith(':math') ? key : (`${key}:math` as FeedKey));
const reachedKeys = (keys: Iterable<FeedKey>, inMath: boolean): FeedKey[] => [...keys].map((k) => (inMath ? throughMath(k) : k));

/**
 * Closes `feeds` over `aliases`: each name a fed name's definitions refer to feeds what that name does, through any
 * number of aliases, so `--w: var(--x); --x: var(--raw)` used in `font-weight` judges `--raw`'s definitions as
 * typography. A cycle ends: a name is visited again only when what it feeds grew.
 */
export function propagateFeeds(feeds: Map<string, Set<FeedKey>>, aliases: ReadonlyMap<string, readonly Alias[]>): void {
  const work = [...feeds.keys()];
  while (work.length > 0) {
    const name = work.pop()!;
    const keys = feeds.get(name)!;
    for (const a of aliases.get(name) ?? []) {
      const before = feeds.get(a.name)?.size ?? 0;
      addFeed(feeds, a.name, reachedKeys(keys, a.inMath));
      if (feeds.get(a.name)!.size > before) work.push(a.name);
    }
  }
}

/**
 * `@property --x { … }`: the name it registers, decoded; null for any other node. The at-rule's own name is read as the
 * browser reads it (cssAtRule): `@prop\65rty --x` is an `@property`.
 */
export function registeredName(node: PreprocessorNode | undefined): string | null {
  if (node?.type !== 'atrule' || isLessNonAtRule(node)) return null;
  const at = cssAtRule(node.name ?? '', node.params ?? '', node.raws?.afterName);
  if (asciiLower(at.name) !== 'property') return null;
  const params = at.params.trimStart();
  return cssIdentName(params.slice(0, cssIdentEnd(params, 0)));
}

/** An `@property` rule's `initial-value` descriptor: the registered name; null for any other node. */
export const initialValueOf = (d: PreprocessorNode): string | null =>
  d.type === 'decl' && asciiLower(cssIdentName(d.prop ?? '')) === 'initial-value' ? registeredName(d.parent) : null;

/** What a mixin's or function's own body uses in constrained properties: what its parameters feed. */
export function bodyFeeds(node: PreprocessorNode): Map<string, Set<FeedKey>> {
  const feeds = new Map<string, Set<FeedKey>>();
  (node as unknown as Container).walkDecls((d) => {
    for (const f of constrainedFeeds({ prop: cssIdentName(d.prop), value: d.value })) addFeed(feeds, f.name, f.keys);
  });
  return feeds;
}

/** The declarations a Tailwind `@apply` makes: each arbitrary value or property among its classes. */
export function applyDeclarations(node: PreprocessorNode): { token: string; prop: string; value: string }[] {
  if (node.type !== 'atrule' || isLessNonAtRule(node) || asciiLower(node.name ?? '') !== 'apply') return [];
  return applyTokens(node.params ?? '').flatMap((token) => {
    const arb = parseArbitrary(token);
    return arb === null || arb.property === null ? [] : [{ token, prop: arb.property, value: arb.value }];
  });
}

/** What one stylesheet tells a run: feeds, aliases, preprocessor variable definitions and SCSS functions. */
export interface StyleFacts {
  // custom properties and preprocessor variables (bare `$x`, `@x`) used in constrained properties, with what they feed;
  // a run closes them over `aliases` once every file is read (propagateFeeds)
  feeds: Map<string, Set<FeedKey>>;
  aliases: Aliases; // the names each definition refers to
  variables: Map<string, string[]>; // preprocessor variable definitions: bare name -> values, in source order
  functions: Set<string>; // SCSS functions defined (`@function name`)
}

export const emptyFacts = (): StyleFacts => ({ feeds: new Map(), aliases: new Map(), variables: new Map(), functions: new Set() });

// The parameter names of a mixin or function definition node itself.
const parameterNames = (node: PreprocessorNode) =>
  (parametersOf(node) ?? []).flatMap((p) => {
    const m = /^\s*([$@][A-Za-z_][\w-]*)/.exec(p);
    return m ? [m[1]!] : [];
  });

/**
 * Adds a parsed stylesheet's facts to `facts`: the one walk feeds.ts (across the run) and the stylelint plugin (per
 * file) share. A variable a mixin, function or loop binds feeds nothing outside it. A parameter default feeds the names
 * it refers to what the parameter feeds in its own body (`@mixin pad($s: $raw) { padding: $s }`: `$raw` feeds space).
 */
export function addStyleFacts(root: Container | Document, facts: StyleFacts): StyleFacts {
  root.walk((child) => {
    const node = child as unknown as PreprocessorNode;
    const locals = localVariablesOf(node);
    for (const def of definitionsOf(node)) {
      const list = facts.variables.get(def.name);
      if (list === undefined) facts.variables.set(def.name, [def.value]);
      else if (!list.includes(def.value)) list.push(def.value);
      addAliases(facts.aliases, def.name, def.value, locals);
    }
    const fn = functionDefinitionOf(node);
    if (fn !== null) facts.functions.add(fn);
    if (node.type === 'decl' && node.prop !== undefined && node.value !== undefined) {
      const prop = cssIdentName(node.prop);
      if (prop.startsWith('--')) addAliases(facts.aliases, prop, node.value, locals);
      const registered = initialValueOf(node);
      if (registered !== null) addAliases(facts.aliases, registered, node.value, locals);
      for (const f of constrainedFeeds({ prop, value: node.value }, locals)) addFeed(facts.feeds, f.name, f.keys);
    }
    for (const d of applyDeclarations(node)) {
      if (d.prop.startsWith('--')) addAliases(facts.aliases, d.prop, d.value, locals);
      for (const f of constrainedFeeds(d, locals)) addFeed(facts.feeds, f.name, f.keys);
    }
    const defaults = parameterDefaultsOf(node);
    if (defaults.length > 0) {
      const body = bodyFeeds(node);
      const own = new Set([...locals, ...parameterNames(node)]);
      for (const d of defaults) {
        const keys = body.get(d.name);
        if (keys === undefined) continue;
        for (const u of variableUses(d.value)) if (!(u.preprocessor && own.has(u.name))) addFeed(facts.feeds, u.name, reachedKeys(keys, u.inMath));
      }
    }
  });
  return facts;
}
