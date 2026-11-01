// The motion rules (unslop plan Task 3): what impeccable's detector misses on unslop's own examples. A transition of
// `all` (named, or implied by a shorthand that names no property), an animated layout property (transitioned, or moved
// by a @keyframes block), and a scale-up on hover. One pure function, run on declarations wherever the registry rule
// runs: the stylelint rules (source and compiled CSS) and the template scanner's inline style sites.
import valueParser from 'postcss-value-parser';
import { cssIdentEnd, cssIdentName, cssValueText } from './css-ident.js';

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

// In a single transition, the words that are never its property name (functions never are).
const EASING_WORDS = new Set(['ease', 'linear', 'ease-in', 'ease-out', 'ease-in-out', 'step-start', 'step-end']);
const BEHAVIOUR_WORDS = new Set(['normal', 'allow-discrete']);
const CSS_WIDE = new Set(['initial', 'inherit', 'unset', 'revert', 'revert-layer']);

const VENDOR_PREFIX = /^-(webkit|moz|ms|o)-/;
// The scale Tailwind's scale utilities set (v4: `--tw-scale-x: 105%`, then `scale: var(--tw-scale-x) var(--tw-scale-y)`).
const SCALE_PROPERTIES = new Set(['scale', '--tw-scale-x', '--tw-scale-y', '--tw-scale-z']);
const SCALE_FUNCTIONS = new Set(['scale', 'scalex', 'scaley', 'scalez', 'scale3d']);

const squash = (s: string) => s.replace(/\s+/g, ' ').trim();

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
const isVar = (node: valueParser.Node) => node.type === 'function' && fnName(node) === 'var';
// A word as a name: custom properties keep their case, every other name is compared lower-cased.
const wordName = (word: string) => {
  const name = cssIdentName(word);
  return name.startsWith('--') ? name : name.toLowerCase();
};

interface Named {
  names: string[]; // the property names the item names (lower-cased, custom properties as written)
  decides: boolean; // false: a var() may stand where the name does, or a CSS-wide keyword: the item says nothing
}

// One item of `transition` (a single transition) or `transition-property` (one name): the words that can be a property.
function namedBy(item: valueParser.Node[], shorthand: boolean): Named {
  const names: string[] = [];
  let decides = true;
  for (const node of item) {
    if (isVar(node)) decides = false;
    if (node.type !== 'word') continue; // a function (steps(), cubic-bezier(), linear(), calc()) is never the name
    if (valueParser.unit(node.value) !== false) continue; // a time, or a number
    const name = wordName(node.value);
    if (CSS_WIDE.has(name)) decides = false;
    else if (!shorthand || (!EASING_WORDS.has(name) && !BEHAVIOUR_WORDS.has(name))) names.push(name);
  }
  // a name the item does give decides, whatever a var() beside it stands for
  return { names, decides: decides || names.length > 0 };
}

function transitionViolations(property: string, value: string, shorthand: boolean): MotionViolation[] {
  const shown = `${property}: ${squash(value)}`;
  let all: 'explicit' | 'implicit' | null = null;
  const layout: string[] = [];
  for (const item of items(value)) {
    const { names, decides } = namedBy(item, shorthand);
    if (!decides) continue;
    if (names.length === 0) {
      if (shorthand && item.length > 0) all ??= 'implicit';
      continue;
    }
    for (const name of names) {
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

const layoutViolation = (name: string): MotionViolation => ({
  rule: 'web/animated-layout-property',
  message: `animating "${name}" re-runs layout on every frame; animate transform or opacity instead`,
});

// A scale factor: a number, or a percentage divided by 100; null for anything else (a var(), a length, `none`).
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

/** The motion rules a declaration breaks, given where it stands. */
export function checkMotion(property: string, value: string, context: MotionContext): MotionViolation[] {
  const name = propertyName(property);
  const out: MotionViolation[] = [];
  if (name === 'transition' || name === 'transition-property') out.push(...transitionViolations(property, value, name === 'transition'));
  if (context.keyframes && LAYOUT_PROPERTIES.has(name)) out.push(layoutViolation(name));
  if (context.hover && scaleFactors(name, value).some((f) => f > 1)) {
    out.push({
      rule: 'web/hover-scale',
      message: `scaling up on hover ("${property}: ${squash(value)}") moves what's under the pointer; use a color or surface step on hover, and keep scale for press (:active)`,
    });
  }
  return out;
}

// Whether a selector holds a `:hover` pseudo-class outside any `:not(…)`. Escapes, strings, attribute selectors and
// comments are skipped, so `.x\:hover` and `[data-x=":hover"]` hold none.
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
        if (name === 'hover' && !parens.includes(true)) return true;
        i = end - 1;
      }
    }
  }
  return false;
}

/**
 * Whether a declaration under this chain of enclosing rules and at-rules (outermost first) applies on hover: a selector
 * in it holds `:hover` outside `:not(…)`. At-rules (`@media (hover: hover)`) are conditions, never a hover state.
 */
export function hoverContext(selectors: readonly string[]): boolean {
  return selectors.some((s) => !s.trimStart().startsWith('@') && hasHover(s));
}
