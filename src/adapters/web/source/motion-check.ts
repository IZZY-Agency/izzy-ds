// The motion rules (unslop plan Task 3): what impeccable's detector misses on unslop's own examples. A transition of
// `all` (named, or implied by a shorthand that names no property), an animated layout property (transitioned, or moved
// by a @keyframes block), and a scale-up on hover. One pure function, run on declarations wherever the registry rule
// runs: the stylelint rules (source and compiled CSS), the template scanner's inline style sites, and the Tailwind
// check's compiled classes (Task 4). The source stage reports a motion finding only when one place proves it (PR #16
// round 4): one CSS block, one element's static class list or one element's static inline style; anything that needs a
// second place (another block, a utility or variant definition, a run-time condition) is the rendered stage's.
import valueParser from 'postcss-value-parser';
import { cssAtRule, cssIdentEnd, cssIdentName, cssValueText } from './css-ident.js';

export type MotionRule = 'web/transition-all' | 'web/animated-layout-property' | 'web/hover-scale';
export interface MotionViolation {
  rule: MotionRule;
  message: string;
}
/** Where a declaration stands: under a `:hover` selector (hoverContext), inside a `@keyframes` block. */
export interface MotionContext {
  hover: boolean;
  keyframes: boolean;
}

const SIDES = ['top', 'right', 'bottom', 'left', 'block', 'inline', 'block-start', 'block-end', 'inline-start', 'inline-end'];

/** The properties whose animation re-runs layout on every frame: sizes, insets, margins and paddings. */
export const LAYOUT_PROPERTIES: ReadonlySet<string> = new Set([
  ...['width', 'height', 'inline-size', 'block-size'].flatMap((p) => [p, `min-${p}`, `max-${p}`]),
  'top', 'right', 'bottom', 'left',
  'inset', 'inset-block', 'inset-inline', 'inset-block-start', 'inset-block-end', 'inset-inline-start', 'inset-inline-end',
  ...['margin', 'padding'].flatMap((p) => [p, ...SIDES.map((s) => `${p}-${s}`)]),
]);

// In a single transition, the words and functions that are never its property name.
const EASING_WORDS = new Set(['ease', 'linear', 'ease-in', 'ease-out', 'ease-in-out', 'step-start', 'step-end']);
const BEHAVIOUR_WORDS = new Set(['normal', 'allow-discrete']);
const CSS_WIDE = new Set(['initial', 'inherit', 'unset', 'revert', 'revert-layer']);
const EASING_FUNCTIONS = new Set(['steps', 'cubic-bezier', 'linear']);
const MATH_FUNCTIONS = new Set(['calc', 'min', 'max', 'clamp', 'round', 'mod', 'rem', 'abs', 'sign']);
const TIME_UNITS = new Set(['s', 'ms']);

const VENDOR_PREFIX = /^-(webkit|moz|ms|o)-/;
// The scale Tailwind's scale utilities set (v4: `--tw-scale-x: 105%`, then `scale: var(--tw-scale-x) var(--tw-scale-y)`).
const SCALE_PROPERTIES = new Set(['scale', '--tw-scale-x', '--tw-scale-y', '--tw-scale-z']);
const SCALE_FUNCTIONS = new Set(['scale', 'scalex', 'scaley', 'scalez', 'scale3d']);

const squash = (s: string) => s.replace(/\s+/g, ' ').trim();
// A trailing `!important` is the declaration's priority, never part of its value (a Vue or JSX style object keeps it).
const withoutImportant = (value: string) => value.replace(/\s*!\s*important\s*$/i, '');
// A preprocessor reference or escape (`$x`, `@x`, `#{…}`, `@{…}`, Less `~"…"`): its value is the compiler's to give.
const PREPROCESSOR = /^[$@~]|#\{|@\{/;

// A property as the browser reads it: decoded, and for a standard property lower-cased without its vendor prefix.
function propertyName(property: string): string {
  const name = cssIdentName(property.trim());
  return name.startsWith('--') ? name : name.toLowerCase().replace(VENDOR_PREFIX, '');
}

// A value's top-level comma-separated items, each its words, functions and strings; escapes decoded where read.
function items(value: string): valueParser.Node[][] {
  const out: valueParser.Node[][] = [[]];
  for (const node of valueParser(cssValueText(value).text).nodes) {
    if (node.type === 'div' && node.value === ',') out.push([]);
    else if (node.type === 'word' || node.type === 'function' || node.type === 'string') out[out.length - 1]!.push(node);
  }
  return out;
}

const fnName = (node: valueParser.FunctionNode) => cssIdentName(node.value).toLowerCase();
// A word as a name: custom properties keep their case, every other name is compared lower-cased.
const wordName = (word: string) => {
  const name = cssIdentName(word);
  return name.startsWith('--') ? name : name.toLowerCase();
};

// What one token of a transition item can be:
// - name: a property name;
// - time: a time, or a math function (a time not known here, taken as non-zero);
// - unknown: a var(), a preprocessor reference, a string, or a token holding a template hole: it may stand for a name or
//   a non-zero duration;
// - opaque: any other function (`map.get()`, `unquote()`, Less `e()`, `env()`, `attr()`): the item decides nothing, and
//   a compiled pass, where there is one, judges the value it gives;
// - keyword: a CSS-wide keyword: the item decides nothing;
// - none: an easing or a behaviour word, an easing function, or a number that is no time.
type Token = { kind: 'name'; name: string } | { kind: 'time'; zero: boolean } | { kind: 'unknown' | 'opaque' | 'keyword' | 'none' };

function tokenOf(node: valueParser.Node, shorthand: boolean, hole: string | undefined): Token {
  if (hole !== undefined && valueParser.stringify(node).includes(hole)) return { kind: 'unknown' };
  if (node.type === 'string') return { kind: 'unknown' };
  if (node.type === 'function') {
    const fn = fnName(node);
    if (fn === 'var') return { kind: 'unknown' };
    if (EASING_FUNCTIONS.has(fn)) return { kind: 'none' };
    return MATH_FUNCTIONS.has(fn) ? { kind: 'time', zero: false } : { kind: 'opaque' };
  }
  if (PREPROCESSOR.test(node.value)) return { kind: 'unknown' };
  const unit = valueParser.unit(node.value);
  if (unit !== false) {
    return TIME_UNITS.has(cssIdentName(unit.unit).toLowerCase()) ? { kind: 'time', zero: Number(unit.number) === 0 } : { kind: 'none' };
  }
  const name = wordName(node.value);
  if (CSS_WIDE.has(name)) return { kind: 'keyword' };
  if (shorthand && (EASING_WORDS.has(name) || BEHAVIOUR_WORDS.has(name))) return { kind: 'none' };
  return { kind: 'name', name };
}

// The durations of a block's transitions: `zero` animates nothing; `animates` is a non-zero duration, or one not known
// here (a var(), a math function, a preprocessor reference, a template hole), which may be non-zero.
type Duration = 'zero' | 'animates';
// One transition's property: the names it gives (none: a single transition that names no property, so `all`), or null
// when it decides nothing (an unknown where the name stands, another function, a CSS-wide keyword).
type PropertyItem = { names: string[] } | null;

// One item of `transition` (a single transition) or `transition-property` (a list entry): the property names it gives,
// and, for a single transition, its duration: its first time, an unknown before that may hold it, and an omitted one is
// the default, 0s. An item that decides nothing still has a duration (unknown), which a later transition-property uses.
function itemOf(item: valueParser.Node[], shorthand: boolean, hole: string | undefined): { property: PropertyItem; duration: Duration } {
  const tokens = item.map((node) => tokenOf(node, shorthand, hole));
  if (tokens.some((t) => t.kind === 'opaque' || t.kind === 'keyword')) return { property: null, duration: 'animates' };
  const names = tokens.flatMap((t) => (t.kind === 'name' ? [t.name] : []));
  const first = tokens.find((t) => t.kind === 'time' || t.kind === 'unknown');
  const duration: Duration = first === undefined || (first.kind === 'time' && first.zero) ? 'zero' : 'animates';
  // with no name, an unknown may be it; with one, whatever an unknown beside it stands for, the name decides
  if (names.length === 0 && tokens.some((t) => t.kind === 'unknown')) return { property: null, duration };
  return { property: { names }, duration };
}

// A CSS-wide keyword (PR #16 round 2, row 7). transition-property and transition-duration aren't inherited, and no
// user-agent sheet sets them, so `initial`, `unset` and `revert` give their initial values, `all` and 0s; `inherit` and
// `revert-layer` give a value set elsewhere, unknown here (as a var() is).
const INITIAL_KEYWORDS = new Set(['initial', 'unset', 'revert']);
function keywordOf(item: readonly valueParser.Node[]): 'initial' | 'unknown' | null {
  if (item.length !== 1 || item[0]!.type !== 'word') return null;
  const name = wordName(item[0]!.value);
  if (!CSS_WIDE.has(name)) return null;
  return INITIAL_KEYWORDS.has(name) ? 'initial' : 'unknown';
}

// One entry of `transition-duration`: a time, or an unknown (non-zero unless known to be 0s); a CSS-wide keyword as
// keywordOf reads it.
function durationOf(item: valueParser.Node[], hole: string | undefined): Duration {
  const keyword = keywordOf(item);
  if (keyword !== null) return keyword === 'initial' ? 'zero' : 'animates';
  const [token] = item.map((node) => tokenOf(node, false, hole));
  if (token?.kind === 'time') return token.zero ? 'zero' : 'animates';
  return 'animates';
}

/** A declaration of a block, for checkMotionBlock: as written, `!important` either in `important` or at the end of `value`. */
export interface MotionDecl {
  property: string;
  value: string;
  important?: boolean;
  hole?: string; // a template value's run-time part (checkMotion)
}
/**
 * A violation of a block, on the declaration (`at`, its index) it sits on; `quoted` is the declaration its message
 * quotes or names (for a transition, the one that gives the property; else `at`).
 */
export interface BlockViolation extends MotionViolation {
  at: number;
  quoted: number;
}

const IMPORTANT = /\s*!\s*important\s*$/i;

/**
 * A block's effective transition (PR #16 row 5): `transition` and its longhands `transition-property` and
 * `transition-duration`, merged in source order (an `!important` one after the others, as the cascade does), each
 * replacing what the earlier ones set. The duration list repeats to the length of the property list. A block that sets
 * no property (only a duration) is the cascade's: the rendered stage judges it. A block's longhand transition-property
 * with no duration in the block takes its duration from the cascade, so it counts as animating. A violation sits on the
 * declaration that completes it, the later of the one that gives the property and the one that gives the duration; its
 * message quotes the declaration that gives the property.
 */
function transitionViolations(decls: readonly MotionDecl[]): BlockViolation[] {
  let property: { items: PropertyItem[]; from: number; shorthand: boolean } | null = null;
  let duration: { items: Duration[]; from: number } | null = null;
  const order = decls.map((d, i) => ({ d, i, important: d.important === true || IMPORTANT.test(d.value) }));
  for (const { d, i } of [...order.filter((o) => !o.important), ...order.filter((o) => o.important)]) {
    const name = propertyName(d.property);
    const value = withoutImportant(d.value);
    const list = items(value).filter((item) => item.length > 0);
    const keyword = list.length === 1 ? keywordOf(list[0]!) : null;
    if (name === 'transition' && keyword !== null) {
      // the whole shorthand set to a CSS-wide keyword: every longhand takes it
      property = { items: [keyword === 'initial' ? { names: ['all'] } : null], from: i, shorthand: false };
      duration = { items: [keyword === 'initial' ? 'zero' : 'animates'], from: i };
    } else if (name === 'transition') {
      const read = list.map((item) => itemOf(item, true, d.hole));
      property = { items: read.map((r) => r.property), from: i, shorthand: true };
      duration = { items: read.length > 0 ? read.map((r) => r.duration) : ['zero'], from: i };
    } else if (name === 'transition-property' && keyword !== null) {
      property = { items: [keyword === 'initial' ? { names: ['all'] } : null], from: i, shorthand: false };
    } else if (name === 'transition-property') {
      property = { items: list.map((item) => itemOf(item, false, d.hole).property), from: i, shorthand: false };
    } else if (name === 'transition-duration') {
      duration = { items: list.length > 0 ? list.map((item) => durationOf(item, d.hole)) : ['animates'], from: i };
    }
  }
  if (property === null) return [];
  const { items: names, from, shorthand } = property;
  const durations = duration;
  const at = Math.max(from, durations?.from ?? from);
  let all: 'explicit' | 'implicit' | null = null;
  const layout: string[] = [];
  names.forEach((item, n) => {
    const animates = durations === null ? !shorthand : durations.items[n % durations.items.length] !== 'zero';
    if (item === null || !animates) return;
    // a single transition that names no property transitions all of them
    if (item.names.length === 0 && shorthand) all ??= 'implicit';
    for (const name of item.names) {
      if (name === 'all') all = 'explicit';
      else if (LAYOUT_PROPERTIES.has(name) && !layout.includes(name)) layout.push(name);
    }
  });
  const source = decls[from]!;
  const shown = `${source.property}: ${shownValue(withoutImportant(source.value), source.hole)}`;
  const out: BlockViolation[] = [];
  if (all === 'explicit') {
    out.push({ rule: 'web/transition-all', message: `"${shown}" animates every property, layout included; name the properties instead (transition-property: color, background-color, opacity, transform)`, at, quoted: from });
  } else if (all === 'implicit') {
    out.push({ rule: 'web/transition-all', message: `"${shown}" names no property, so it transitions all of them; name the properties instead`, at, quoted: from });
  }
  for (const name of layout) out.push({ ...layoutViolation(name), at, quoted: from });
  return out;
}

// A value as a message shows it: one line, each template hole as `…`.
const shownValue = (value: string, hole: string | undefined) => squash(hole === undefined ? value : value.split(hole).join('…'));

const layoutViolation = (name: string): MotionViolation => ({
  rule: 'web/animated-layout-property',
  message: `animating "${name}" re-runs layout on every frame; animate transform or opacity instead`,
});

// A scale factor: a number, or a percentage divided by 100; null for anything else (a var(), a calc(), a length, `none`).
function factorOf(node: valueParser.Node): number | null {
  if (node.type !== 'word') return null;
  const unit = valueParser.unit(node.value);
  if (unit === false) return null;
  const n = Number(unit.number);
  if (unit.unit === '') return n;
  return unit.unit === '%' ? n / 100 : null;
}

// The scale factors a declaration sets: a scale property's words, or the arguments of a transform's scale functions.
function scaleFactors(name: string, value: string): number[] {
  const nodes = valueParser(cssValueText(value).text).nodes;
  if (name === 'transform') {
    return nodes
      .filter((n): n is valueParser.FunctionNode => n.type === 'function' && SCALE_FUNCTIONS.has(fnName(n)))
      .flatMap((fn) => fn.nodes.map(factorOf).filter((f): f is number => f !== null));
  }
  return SCALE_PROPERTIES.has(name) ? nodes.map(factorOf).filter((f): f is number => f !== null) : [];
}

// The rules one declaration breaks on its own: a layout property inside @keyframes, a scale-up on hover.
function declarationViolations(decl: MotionDecl, context: MotionContext): MotionViolation[] {
  const name = propertyName(decl.property);
  const own = withoutImportant(decl.value);
  const out: MotionViolation[] = [];
  if (context.keyframes && LAYOUT_PROPERTIES.has(name)) out.push(layoutViolation(name));
  // a mirrored scale-up (`scale(-1.05)`) is a scale-up too
  if (context.hover && scaleFactors(name, own).some((f) => Math.abs(f) > 1)) {
    out.push({
      rule: 'web/hover-scale',
      message: `scaling up on hover ("${decl.property}: ${shownValue(own, decl.hole)}") moves what's under the pointer; use a color or surface step on hover, and keep scale for press (:active)`,
    });
  }
  return out;
}

/**
 * A block's transition rules alone (its effective transition): an inline style's, which never stands under :hover or
 * in a keyframes block.
 */
export function checkTransitions(decls: readonly MotionDecl[]): BlockViolation[] {
  return transitionViolations(decls);
}

/**
 * The motion rules a declaration block breaks, given where it stands (every declaration of the block shares its
 * context), each on the declaration it belongs to: the block's effective transition (transitionViolations), and each
 * declaration's own rules. In source order; on one declaration, the transition's violations first.
 */
export function checkMotionBlock(decls: readonly MotionDecl[], context: MotionContext): BlockViolation[] {
  const transitions = transitionViolations(decls);
  const out: BlockViolation[] = [];
  decls.forEach((decl, at) => {
    out.push(...transitions.filter((v) => v.at === at));
    out.push(...declarationViolations(decl, context).map((v) => ({ ...v, at, quoted: at })));
  });
  return out;
}

/** A postcss declaration, as stylesheetMotion reads it. */
export interface MotionDeclNode {
  prop: string;
  value: string;
  important?: boolean;
  parent?: unknown;
}

/**
 * The motion rules a stylesheet's declarations break, as the stylelint rules judge them: each block (the declarations
 * of one rule or at-rule) through checkMotionBlock, in the context of its enclosing rules and at-rules (enclosingOf), each
 * violation with the declaration it sits on and the one its message quotes. A block that also holds an `@apply` beside
 * hand-written transition, scale or transform declarations is skipped (applyMixed). `variants: false` for a
 * preprocessor's compiled CSS, where a `@variant` name may be one a variable made (`@variant #{$state}`): only the
 * source's own `@variant hover` counts, judged there.
 */
export function stylesheetMotion<D extends MotionDeclNode>(decls: Iterable<D>, variants = true): { decl: D; quoted: D; violation: MotionViolation }[] {
  const blocks = new Map<unknown, D[]>();
  for (const decl of decls) {
    const block = blocks.get(decl.parent);
    if (block === undefined) blocks.set(decl.parent, [decl]);
    else block.push(decl);
  }
  const out: { decl: D; quoted: D; violation: MotionViolation }[] = [];
  for (const [parent, block] of blocks) {
    if (applyMixed(parent as BlockNode)) continue;
    const { chain, keyframes } = enclosingOf(block[0] as { parent?: EnclosingNode });
    const read = block.map((d) => ({ property: cssIdentName(d.prop), value: d.value, important: d.important === true }));
    for (const { rule, message, at, quoted } of checkMotionBlock(read, { hover: hoverContext(chain, variants), keyframes })) {
      out.push({ decl: block[at]!, quoted: block[quoted]!, violation: { rule, message } });
    }
  }
  return out;
}

/** A postcss container as applyMixed reads it: its own children. */
export interface BlockNode {
  nodes?: readonly { type: string; prop?: string; name?: string }[];
}
// The properties an @apply beside them may set too, so that the block's motion depends on what the class gives (PR #16
// round 4): transitions, and scale and transform.
const isMotionKind = (property: string) => {
  const name = propertyName(property);
  return name.startsWith('transition') || SCALE_PROPERTIES.has(name) || name === 'transform';
};
/**
 * Whether a block holds an `@apply` and hand-written transition, scale or transform declarations (PR #16 round 4): what
 * it applies may complete or override them, which only the rendered stage sees, so the motion rules skip the block, its
 * declarations and its `@apply` classes alike.
 */
export function applyMixed(block: BlockNode | undefined): boolean {
  const nodes = block?.nodes ?? [];
  return nodes.some((n) => n.type === 'atrule' && cssIdentName(n.name ?? '').toLowerCase() === 'apply') && nodes.some((n) => n.type === 'decl' && isMotionKind(n.prop ?? ''));
}

/**
 * The motion rules a declaration breaks on its own, given where it stands: a block of that one declaration. `hole`, for
 * a template value (an inline style built at run time), is the text standing for each run-time part: a token holding it
 * may be a name or a non-zero duration.
 */
export function checkMotion(property: string, value: string, context: MotionContext, hole?: string): MotionViolation[] {
  return checkMotionBlock([{ property, value, ...(hole === undefined ? {} : { hole }) }], context).map(({ rule, message }) => ({ rule, message }));
}

// Whether a selector holds a `:hover` pseudo-class that isn't negated: inside an even number of `:not(…)`s, none
// included (`:not(:not(:hover))` is hover). Escapes, strings, attribute selectors and comments are skipped, so
// `.x\:hover` and `[data-x=":hover"]` hold none.
function hasHover(selector: string): boolean {
  const parens: boolean[] = []; // for each open parenthesis, whether it opens a :not(
  for (let i = 0; i < selector.length; i++) {
    const c = selector[i]!;
    if (c === '\\') {
      i++; // the escaped character, or the first hex digit: never syntax
    } else if (c === '"' || c === "'") {
      for (i++; i < selector.length && selector[i] !== c; i++) if (selector[i] === '\\') i++;
    } else if (c === '/' && selector[i + 1] === '*') {
      const close = selector.indexOf('*/', i + 2);
      i = close === -1 ? selector.length : close + 1;
    } else if (c === '[') {
      for (i++; i < selector.length && selector[i] !== ']'; i++) {
        const q = selector[i];
        if (q === '\\') i++;
        else if (q === '"' || q === "'") for (i++; i < selector.length && selector[i] !== q; i++) if (selector[i] === '\\') i++;
      }
    } else if (c === '(') {
      parens.push(false);
    } else if (c === ')') {
      parens.pop();
    } else if (c === ':') {
      if (selector[i + 1] === ':') {
        i++; // a pseudo-element
        continue;
      }
      const end = cssIdentEnd(selector, i + 1);
      const name = cssIdentName(selector.slice(i + 1, end)).toLowerCase();
      if (selector[end] === '(') {
        parens.push(name === 'not');
        i = end;
      } else {
        if (name === 'hover' && parens.filter(Boolean).length % 2 === 0) return true;
        i = end - 1;
      }
    }
  }
  return false;
}

// The scoping root of an `@scope (<start>) [to (<limit>)]` prelude: the selector list in its first parentheses; null for
// another at-rule, or an @scope with no prelude. Its limit excludes what it matches, as a :not() does: it is left out.
function scopeStart(atRule: string): string | null {
  const head = /^@scope(?![\w-])\s*/i.exec(atRule);
  if (head === null || atRule[head[0].length] !== '(') return null;
  let depth = 0;
  for (let i = head[0].length; i < atRule.length; i++) {
    const c = atRule[i]!;
    if (c === '\\') {
      i++;
    } else if (c === '"' || c === "'") {
      for (i++; i < atRule.length && atRule[i] !== c; i++) if (atRule[i] === '\\') i++;
    } else if (c === '(') {
      depth++;
    } else if (c === ')' && --depth === 0) {
      return atRule.slice(head[0].length + 1, i);
    }
  }
  return null;
}

/** The postcss node fields an enclosing chain reads. */
export interface EnclosingNode {
  type: string;
  parent?: EnclosingNode | undefined;
  selector?: string;
  name?: string;
  params?: string;
  raws?: { afterName?: string };
}
// What encloses a node: its rules' selectors and at-rules (`@media …`), outermost first; whether one is a keyframes
// block.
export interface Enclosing {
  chain: string[];
  keyframes: boolean;
}

/**
 * A node's enclosing rules and at-rules, outermost first, for hoverContext; and whether one of those at-rules is a
 * keyframes block (`@keyframes`, `@-webkit-keyframes`, escapes decoded). Read for a declaration (the stylelint rules) and
 * for an `@apply` (the Tailwind check: the classes it applies stand where it does).
 */
export function enclosingOf(node: { parent?: EnclosingNode | undefined }): Enclosing {
  const chain: string[] = [];
  let keyframes = false;
  for (let n = node.parent; n !== undefined; n = n.parent) {
    if (n.type === 'rule') chain.unshift(n.selector ?? '');
    else if (n.type === 'atrule') {
      const { name, params } = cssAtRule(n.name ?? '', n.params ?? '', n.raws?.afterName);
      keyframes ||= name.toLowerCase().endsWith('keyframes');
      chain.unshift(`@${name} ${params}`);
    }
  }
  return { chain, keyframes };
}

/** The variant a `@variant <name>` chain entry names, as written (escapes decoded); null for another entry. */
export function variantName(entry: string): string | null {
  const head = /^@variant(?![\w-])\s*/i.exec(entry.trimStart());
  return head === null ? null : cssIdentName(entry.trimStart().slice(head[0].length).trim());
}
// Tailwind's built-in hover variants (PR #16 round 4): `hover`, `group-hover` and `peer-hover`, each with an optional
// `/name` modifier (a group's name, never a negation: `group-hover/not` is hover). Only the name is read, so a project
// that redefines a built-in variant (`@custom-variant hover (&:focus)`) is out of scope; every other variant, a custom
// one (`pointer`), a package's (`hocus`) or a compound one (`group-pointer`), is defined in a second place, and gives no
// hover context: the rendered stage hovers the element.
const HOVER_VARIANT = /^(?:group-|peer-)?hover(?:\/[\w-]+)?$/;
/** Whether a variant name, as written, is one of Tailwind's built-in hover variants. */
export const isHoverVariant = (name: string): boolean => HOVER_VARIANT.test(name);

/**
 * Whether a declaration under this chain of enclosing rules and at-rules (outermost first) applies on hover: a selector
 * in it, or the scoping root of an `@scope` prelude, holds a `:hover` that isn't negated, or Tailwind's `@variant` names
 * a built-in hover variant (isHoverVariant), unless `variants` is false. Other at-rules (`@media (hover: hover)`) are
 * conditions, never a hover state.
 */
export function hoverContext(selectors: readonly string[], variants = true): boolean {
  return selectors.some((entry) => {
    const s = entry.trimStart();
    if (!s.startsWith('@')) return hasHover(s);
    const variant = variantName(s);
    if (variant !== null) return variants && isHoverVariant(variant);
    const start = scopeStart(s);
    return start !== null && hasHover(start);
  });
}
