// The motion rules (unslop plan Task 3): what impeccable's detector misses on unslop's own examples. A transition of
// `all` (named, or implied by a shorthand that names no property), an animated layout property (transitioned, or moved
// by a @keyframes block), and a scale-up on hover. One pure function, run on declarations wherever the registry rule
// runs: the stylelint rules (source and compiled CSS), the template scanner's inline style sites, and the Tailwind
// check's compiled classes (Task 4).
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

// One item of `transition` (a single transition) or `transition-property` (a list entry): the property names it gives,
// and whether it animates; null when it decides nothing. A single transition animates only when its duration may be
// non-zero: its duration is its first time, and an unknown before that may hold it; an omitted one is the default, 0s.
// A `transition-property` entry's duration is another declaration's, so it always counts as animating.
function itemOf(item: valueParser.Node[], shorthand: boolean, hole: string | undefined): { names: string[]; animates: boolean } | null {
  const tokens = item.map((node) => tokenOf(node, shorthand, hole));
  if (tokens.some((t) => t.kind === 'opaque' || t.kind === 'keyword')) return null;
  const names = tokens.flatMap((t) => (t.kind === 'name' ? [t.name] : []));
  // with no name, an unknown may be it; with one, whatever an unknown beside it stands for, the name decides
  if (names.length === 0 && tokens.some((t) => t.kind === 'unknown')) return null;
  const duration = tokens.find((t) => t.kind === 'time' || t.kind === 'unknown');
  return { names, animates: !shorthand || (duration !== undefined && !(duration.kind === 'time' && duration.zero)) };
}

function transitionViolations(property: string, value: string, shorthand: boolean, hole: string | undefined): MotionViolation[] {
  const shown = `${property}: ${shownValue(value, hole)}`;
  let all: 'explicit' | 'implicit' | null = null;
  const layout: string[] = [];
  for (const item of items(value)) {
    const read = item.length === 0 ? null : itemOf(item, shorthand, hole);
    if (read === null || !read.animates) continue;
    // a single transition that names no property transitions all of them
    if (read.names.length === 0 && shorthand) all ??= 'implicit';
    for (const name of read.names) {
      if (name === 'all') all = 'explicit';
      else if (LAYOUT_PROPERTIES.has(name) && !layout.includes(name)) layout.push(name);
    }
  }
  const out: MotionViolation[] = [];
  if (all === 'explicit') {
    out.push({ rule: 'web/transition-all', message: `"${shown}" animates every property, layout included; name the properties instead (transition-property: color, background-color, opacity, transform)` });
  } else if (all === 'implicit') {
    out.push({ rule: 'web/transition-all', message: `"${shown}" names no property, so it transitions all of them; name the properties instead` });
  }
  for (const name of layout) out.push(layoutViolation(name));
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

/**
 * The motion rules a declaration breaks, given where it stands. `hole`, for a template value (an inline style built at
 * run time), is the text standing for each run-time part: a token holding it may be a name or a non-zero duration.
 */
export function checkMotion(property: string, value: string, context: MotionContext, hole?: string): MotionViolation[] {
  const name = propertyName(property);
  const own = withoutImportant(value);
  const out: MotionViolation[] = [];
  if (name === 'transition' || name === 'transition-property') out.push(...transitionViolations(property, own, name === 'transition', hole));
  if (context.keyframes && LAYOUT_PROPERTIES.has(name)) out.push(layoutViolation(name));
  // a mirrored scale-up (`scale(-1.05)`) is a scale-up too
  if (context.hover && scaleFactors(name, own).some((f) => Math.abs(f) > 1)) {
    out.push({
      rule: 'web/hover-scale',
      message: `scaling up on hover ("${property}: ${shownValue(own, hole)}") moves what's under the pointer; use a color or surface step on hover, and keep scale for press (:active)`,
    });
  }
  return out;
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

/**
 * Whether a declaration under this chain of enclosing rules and at-rules (outermost first) applies on hover: a selector
 * in it, or the scoping root of an `@scope` prelude, holds a `:hover` that isn't negated. Other at-rules
 * (`@media (hover: hover)`) are conditions, never a hover state.
 */
export function hoverContext(selectors: readonly string[]): boolean {
  return selectors.some((entry) => {
    const s = entry.trimStart();
    if (!s.startsWith('@')) return hasHover(s);
    const start = scopeStart(s);
    return start !== null && hasHover(start);
  });
}
