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
// - time: a time; or a math function holding a var(), a preprocessor reference or a template hole, a run-time duration
//   taken as non-zero (the convention: PR #16 round 4);
// - math: any other math function (`calc(0s)`): a time not known here, never assumed non-zero (PR #16 round 5, row 11);
// - unknown: a var(), a preprocessor reference or interpolation (`$x`, `@x`, `#{…}`, `@{…}`), a string, or a token
//   holding a template hole: it may stand for a name, or for a duration, which the convention takes as non-zero;
// - opaque: any other function (`map.get()`, `unquote()`, Less `e()`, `env()`, `attr()`): the item decides nothing;
// - keyword: a CSS-wide keyword: the item decides nothing;
// - none: an easing or a behaviour word, an easing function, or a number that is no time.
type Token = { kind: 'name'; name: string } | { kind: 'time'; zero: boolean } | { kind: 'math' | 'unknown' | 'opaque' | 'keyword' | 'none' };

// Whether a value's text holds a part known only elsewhere: a var(), a preprocessor reference or a template hole.
const runTime = (text: string, hole: string | undefined) =>
  (hole !== undefined && text.includes(hole)) || /(?:^|[^\w-])var\(/i.test(cssValueText(text).text) || /[$@][\w{-]|#\{/.test(text);

function tokenOf(node: valueParser.Node, shorthand: boolean, hole: string | undefined): Token {
  if (hole !== undefined && valueParser.stringify(node).includes(hole)) return { kind: 'unknown' };
  if (node.type === 'string') return { kind: 'unknown' };
  if (node.type === 'function') {
    const fn = fnName(node);
    if (fn === 'var') return { kind: 'unknown' };
    if (EASING_FUNCTIONS.has(fn)) return { kind: 'none' };
    if (MATH_FUNCTIONS.has(fn)) return runTime(valueParser.stringify(node), hole) ? { kind: 'time', zero: false } : { kind: 'math' };
    return { kind: 'opaque' };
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

// The duration of one transition: `zero` animates nothing; `animates` is a non-zero duration, or a run-time one (a
// var(), a preprocessor reference, a template hole: the convention); `unknown` is one this place can't tell (a literal
// math function, another function, `inherit`), so the transition decides nothing.
type Duration = 'zero' | 'animates' | 'unknown';
// One transition's property: the names it gives (none: a single transition that names no property, so `all`), or null
// when it decides nothing (an unknown where the name stands, another function, a CSS-wide keyword).
type PropertyItem = { names: string[] } | null;

// One item of `transition` (a single transition) or `transition-property` (a list entry): the property names it gives,
// and, for a single transition, its duration: its first time, or a run-time part before that, which may hold it; an
// omitted one is the default, 0s.
function itemOf(item: valueParser.Node[], shorthand: boolean, hole: string | undefined): { property: PropertyItem; duration: Duration } {
  const tokens = item.map((node) => tokenOf(node, shorthand, hole));
  if (tokens.some((t) => t.kind === 'opaque' || t.kind === 'keyword')) return { property: null, duration: 'unknown' };
  const names = tokens.flatMap((t) => (t.kind === 'name' ? [t.name] : []));
  const first = tokens.find((t) => t.kind === 'time' || t.kind === 'unknown' || t.kind === 'math');
  const duration: Duration = first === undefined || (first.kind === 'time' && first.zero) ? 'zero' : first.kind === 'math' ? 'unknown' : 'animates';
  // with no name, an unknown may be it, or the whole transition: only a time written beside it gives the duration;
  // with a name, whatever an unknown beside it stands for, the name decides
  if (names.length === 0 && tokens.some((t) => t.kind === 'unknown')) {
    const time = tokens.find((t) => t.kind === 'time' || t.kind === 'math');
    return { property: null, duration: time?.kind === 'time' ? (time.zero ? 'zero' : 'animates') : 'unknown' };
  }
  return { property: { names }, duration };
}

// A CSS-wide keyword (PR #16 round 2, row 7). transition-property and transition-duration aren't inherited, and no
// user-agent sheet sets them, so `initial`, `unset` and `revert` give their initial values, `all` and 0s; `inherit` and
// `revert-layer` give a value set elsewhere, which this place can't tell (PR #16 round 5).
const INITIAL_KEYWORDS = new Set(['initial', 'unset', 'revert']);
function keywordOf(item: readonly valueParser.Node[]): 'initial' | 'unknown' | null {
  if (item.length !== 1 || item[0]!.type !== 'word') return null;
  const name = wordName(item[0]!.value);
  if (!CSS_WIDE.has(name)) return null;
  return INITIAL_KEYWORDS.has(name) ? 'initial' : 'unknown';
}

// One entry of `transition-duration`: a time, a run-time one (non-zero, by the convention), or one this place can't
// tell; a CSS-wide keyword as keywordOf reads it.
function durationOf(item: valueParser.Node[], hole: string | undefined): Duration {
  const keyword = keywordOf(item);
  if (keyword !== null) return keyword === 'initial' ? 'zero' : 'unknown';
  const [token] = item.map((node) => tokenOf(node, false, hole));
  if (token?.kind === 'time') return token.zero ? 'zero' : 'animates';
  return token?.kind === 'unknown' ? 'animates' : 'unknown';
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
 * The `all` shorthand at its place in a block (PR #16 round 5, row 14): it sets every longhand of `transition`, and
 * `scale` and `transform`. `initial`, `unset` and `revert` give their initial values (no transition, no scale);
 * anything else (`inherit`, `revert-layer`, a var(), a template hole) leaves them to another place.
 */
function allReset(value: string, hole: string | undefined): 'initial' | 'unknown' {
  const list = items(value).filter((item) => item.length > 0);
  if (hole !== undefined && value.includes(hole)) return 'unknown';
  return list.length === 1 && keywordOf(list[0]!) === 'initial' ? 'initial' : 'unknown';
}

// A block's declarations in the order the cascade applies them: the normal ones in source order, then the important ones.
const cascadeOrder = (decls: readonly MotionDecl[]) => {
  const order = decls.map((d, i) => ({ d, i, important: d.important === true || IMPORTANT.test(d.value) }));
  return [...order.filter((o) => !o.important), ...order.filter((o) => o.important)];
};

/**
 * A block's effective transition (PR #16 row 5): `transition`, its longhands `transition-property` and
 * `transition-duration`, and `all`, merged in the cascade's order (cascadeOrder), each replacing what the earlier ones
 * set. The duration list repeats to the length of the property list. A block that sets no property (only a duration),
 * or a property and no duration at all, leaves the rest to another place: the rendered stage judges it (PR #16 round 5,
 * row 10). A shorthand that omits a duration sets it to 0s. Each property is judged by its last occurrence in the list,
 * on its own or through `all`, as CSS Transitions does (row 12); a later item that decides nothing, and doesn't
 * animate for sure, may be that occurrence, so the property is skipped. A violation sits on the declaration that
 * completes it, the later of the one that gives the property and the one that gives the duration; its message quotes the
 * declaration that gives the property.
 */
function transitionViolations(decls: readonly MotionDecl[]): BlockViolation[] {
  let property: { items: PropertyItem[]; from: number; shorthand: boolean } | null = null;
  let duration: { items: Duration[]; from: number } | null = null;
  for (const { d, i } of cascadeOrder(decls)) {
    const name = propertyName(d.property);
    const value = withoutImportant(d.value);
    const list = items(value).filter((item) => item.length > 0);
    const keyword = list.length === 1 ? keywordOf(list[0]!) : null;
    if (name === 'all') {
      const reset = allReset(value, d.hole);
      property = { items: [reset === 'initial' ? { names: ['all'] } : null], from: i, shorthand: false };
      duration = { items: [reset === 'initial' ? 'zero' : 'unknown'], from: i };
    } else if (name === 'transition' && keyword !== null) {
      // the whole shorthand set to a CSS-wide keyword: every longhand takes it
      property = { items: [keyword === 'initial' ? { names: ['all'] } : null], from: i, shorthand: false };
      duration = { items: [keyword === 'initial' ? 'zero' : 'unknown'], from: i };
    } else if (name === 'transition') {
      const read = list.map((item) => itemOf(item, true, d.hole));
      property = { items: read.map((r) => r.property), from: i, shorthand: true };
      duration = { items: read.length > 0 ? read.map((r) => r.duration) : ['zero'], from: i };
    } else if (name === 'transition-property' && keyword !== null) {
      property = { items: [keyword === 'initial' ? { names: ['all'] } : null], from: i, shorthand: false };
    } else if (name === 'transition-property') {
      property = { items: list.map((item) => itemOf(item, false, d.hole).property), from: i, shorthand: false };
    } else if (name === 'transition-duration') {
      duration = { items: list.length > 0 ? list.map((item) => durationOf(item, d.hole)) : ['unknown'], from: i };
    }
  }
  if (property === null || duration === null) return [];
  const { items: names, from, shorthand } = property;
  const durations = duration.items;
  const at = Math.max(from, duration.from);
  const entries = names.map((item, n) => ({ item, duration: durations[n % durations.length]! }));
  // `all` itself: a single transition that names no property transitions all of them
  const isAll = (item: PropertyItem) => item !== null && (item.names.includes('all') || (item.names.length === 0 && shorthand));
  // whether the transition of a property decided at entry `last` animates for sure: no later entry that decides
  // nothing could be the property's last occurrence with a duration that doesn't animate
  const animates = (last: number) =>
    last >= 0 && entries[last]!.duration === 'animates' && !entries.slice(last + 1).some((e) => e.item === null && e.duration !== 'animates');
  const lastAll = entries.map((e) => isAll(e.item)).lastIndexOf(true);
  let all: 'explicit' | 'implicit' | null = null;
  if (animates(lastAll)) all = entries[lastAll]!.item!.names.includes('all') ? 'explicit' : 'implicit';
  const layout: string[] = [];
  for (const name of new Set(entries.flatMap((e) => e.item?.names ?? []))) {
    if (!LAYOUT_PROPERTIES.has(name)) continue;
    const last = entries.map((e) => e.item !== null && (e.item.names.includes(name) || isAll(e.item))).lastIndexOf(true);
    // through `all`, the property isn't named: web/transition-all reports it
    if (!isAll(entries[last]!.item) && animates(last)) layout.push(name);
  }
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

// A layout property inside @keyframes: a rule one declaration breaks on its own.
function keyframeViolations(decl: MotionDecl, context: MotionContext): MotionViolation[] {
  const name = propertyName(decl.property);
  return context.keyframes && LAYOUT_PROPERTIES.has(name) ? [layoutViolation(name)] : [];
}

/**
 * A block's scale-up on hover (PR #16 round 5, rows 13 and 14): `scale`, `transform` and each `--tw-scale-*`, merged per
 * property in the cascade's order (cascadeOrder), as the transition is; `all` sets `scale` and `transform` too (allReset).
 * The declaration that wins each property is judged, and the violation sits on it; a property `all` leaves to another
 * place is skipped.
 */
function scaleViolations(decls: readonly MotionDecl[]): BlockViolation[] {
  const winners = new Map<string, number | 'reset' | 'unknown'>();
  for (const { d, i } of cascadeOrder(decls)) {
    const name = propertyName(d.property);
    if (name === 'all') {
      const reset = allReset(withoutImportant(d.value), d.hole) === 'initial' ? 'reset' : 'unknown';
      for (const p of ['scale', 'transform']) winners.set(p, reset);
    } else if (SCALE_PROPERTIES.has(name) || name === 'transform') {
      winners.set(name, i);
    }
  }
  const out: BlockViolation[] = [];
  for (const [name, winner] of winners) {
    if (typeof winner !== 'number') continue;
    const decl = decls[winner]!;
    const own = withoutImportant(decl.value);
    // a mirrored scale-up (`scale(-1.05)`) is a scale-up too
    if (!scaleFactors(name, own).some((f) => Math.abs(f) > 1)) continue;
    out.push({
      rule: 'web/hover-scale',
      message: `scaling up on hover ("${decl.property}: ${shownValue(own, decl.hole)}") moves what's under the pointer; use a color or surface step on hover, and keep scale for press (:active)`,
      at: winner,
      quoted: winner,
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
 * context), each on the declaration it belongs to: the block's effective transition (transitionViolations), its
 * effective scale on hover (scaleViolations), and each declaration's own keyframes rule. In source order; on one
 * declaration, the transition's violations first.
 */
export function checkMotionBlock(decls: readonly MotionDecl[], context: MotionContext): BlockViolation[] {
  const block = [...transitionViolations(decls), ...(context.hover ? scaleViolations(decls) : [])];
  const out: BlockViolation[] = [];
  decls.forEach((decl, at) => {
    out.push(...block.filter((v) => v.at === at && v.rule !== 'web/hover-scale'));
    out.push(...keyframeViolations(decl, context).map((v) => ({ ...v, at, quoted: at })));
    out.push(...block.filter((v) => v.at === at && v.rule === 'web/hover-scale'));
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
 * violation with the declaration it sits on and the one its message quotes. A block that something else completes is
 * skipped (mixedBlock).
 */
export function stylesheetMotion<D extends MotionDeclNode>(decls: Iterable<D>): { decl: D; quoted: D; violation: MotionViolation }[] {
  const blocks = new Map<unknown, D[]>();
  for (const decl of decls) {
    const block = blocks.get(decl.parent);
    if (block === undefined) blocks.set(decl.parent, [decl]);
    else block.push(decl);
  }
  const out: { decl: D; quoted: D; violation: MotionViolation }[] = [];
  for (const [parent, block] of blocks) {
    if (mixedBlock(parent as BlockNode)) continue;
    const { chain, keyframes } = enclosingOf(block[0] as { parent?: EnclosingNode });
    const read = block.map((d) => ({ property: cssIdentName(d.prop), value: d.value, important: d.important === true }));
    for (const { rule, message, at, quoted } of checkMotionBlock(read, { hover: hoverContext(chain), keyframes })) {
      out.push({ decl: block[at]!, quoted: block[quoted]!, violation: { rule, message } });
    }
  }
  return out;
}

/** A postcss container as mixedBlock reads it: its own children. */
export interface BlockNode {
  nodes?: readonly { type: string; prop?: string; name?: string; params?: string; selector?: string; mixin?: boolean; variable?: boolean; nodes?: unknown[] }[];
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

// SCSS at-rules that add declarations from another place (`@include`, `@content`) or under a condition (control flow).
const PREPROCESSOR_AT_RULES = new Set(['include', 'content', 'if', 'else', 'each', 'for', 'while']);
// An SCSS nested property of a motion property: `transition: { duration: 0s }` (postcss-scss reads it as a rule).
const NESTED_MOTION = /^\s*(?:-[a-z]+-)?(?:transition|transform|scale|all)\s*:/i;
/**
 * Whether a block holds a preprocessor construct that adds declarations to it from another place or under a condition
 * (PR #16 round 5, row 15): an SCSS `@include`, `@content` or control flow (`@if`, `@else`, `@each`, `@for`,
 * `@while`); a Less mixin call (`.m();`, `.m;`, `#ns > .m();`) or detached ruleset call (`@detached();`); or an SCSS
 * nested motion property. `@extend` adds this selector to another block, which leaves this one as written.
 */
export function preprocessorMixed(block: BlockNode | undefined): boolean {
  return (block?.nodes ?? []).some((n) => {
    if (n.type === 'rule') return NESTED_MOTION.test(n.selector ?? '');
    if (n.type !== 'atrule') return false;
    if (n.mixin === true) return true; // postcss-less: a mixin call
    if (PREPROCESSOR_AT_RULES.has(cssIdentName(n.name ?? '').toLowerCase())) return true;
    // a Less detached ruleset call: `@name();`, with no block of its own and no variable definition
    return n.variable !== true && (n.params ?? '').trimStart().startsWith('(') && (n.nodes ?? []).length === 0 && !/^(?:media|supports|container|scope|layer|import)$/i.test(n.name ?? '');
  });
}
/** Whether a block's motion depends on what another place adds to it (applyMixed, preprocessorMixed): it is skipped. */
export const mixedBlock = (block: BlockNode | undefined): boolean => applyMixed(block) || preprocessorMixed(block);

/**
 * The motion rules a declaration breaks on its own, given where it stands: a block of that one declaration. `hole`, for
 * a template value (an inline style built at run time), is the text standing for each run-time part: a token holding it
 * may be a name or a non-zero duration.
 */
export function checkMotion(property: string, value: string, context: MotionContext, hole?: string): MotionViolation[] {
  return checkMotionBlock([{ property, value, ...(hole === undefined ? {} : { hole }) }], context).map(({ rule, message }) => ({ rule, message }));
}

// The `:hover` pseudo-classes a selector holds: `plain`, one inside an even number of `:not(…)`s, none included
// (`:not(:not(:hover))` is hover); `negated`, one inside an odd number. Escapes, strings, attribute selectors and
// comments are skipped, so `.x\:hover` and `[data-x=":hover"]` hold none.
function hoverIn(selector: string): { plain: boolean; negated: boolean } {
  const found = { plain: false, negated: false };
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
        if (name === 'hover') {
          if (parens.filter(Boolean).length % 2 === 0) found.plain = true;
          else found.negated = true;
        }
        i = end - 1;
      }
    }
  }
  return found;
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

// The variant a `@variant <name>` chain entry names, as written (escapes decoded); null for another entry.
function variantName(entry: string): string | null {
  const head = /^@variant(?![\w-])\s*/i.exec(entry.trimStart());
  return head === null ? null : cssIdentName(entry.trimStart().slice(head[0].length).trim());
}
// Tailwind's built-in hover variants (PR #16 round 4): `hover`, `group-hover` and `peer-hover`, each with an optional
// `/name` modifier (a group's name, never a negation: `group-hover/not` is hover). Read by name: a project that
// redefines a built-in variant (`@custom-variant hover (&:focus)`) is out of scope.
const HOVER_VARIANT = /^(?:group-|peer-)?hover(?:\/[\w-]+)?$/;
// Tailwind 4.3.3's built-in variants that only add a media, container, colour-scheme or direction condition (PR #16
// round 5, row 8; each compiled and read, as the unslop plan records): the breakpoints with their `min-`/`max-` forms,
// the `@` container variants, and these.
const CONDITION_VARIANTS = new Set(['dark', 'motion-safe', 'motion-reduce', 'ltr', 'rtl', 'print', 'portrait', 'landscape', 'contrast-more', 'contrast-less', 'forced-colors']);
/** Tailwind's default breakpoints; a class check adds the theme's own (`--breakpoint-*`). */
export const DEFAULT_BREAKPOINTS: ReadonlySet<string> = new Set(['sm', 'md', 'lg', 'xl', '2xl']);

/**
 * What a variant, as written, does to a hover context (PR #16 round 5, rows 8 and 18):
 * - `hover`: a built-in hover variant, or an arbitrary one whose selector holds `:hover` outside `:not(…)`;
 * - `condition`: a built-in variant that only adds a media, container, colour-scheme or direction condition, or an
 *   arbitrary one that holds no `:hover` (`[&.active]`, `[@supports(…)]`);
 * - `other`: anything else, which may negate or contradict hover (`not-hover`, `focus`, `has-*`, a custom or package
 *   variant, an arbitrary one with `:hover` inside `:not(…)`): no hover context.
 */
export function variantKind(name: string, breakpoints: ReadonlySet<string> = DEFAULT_BREAKPOINTS): 'hover' | 'condition' | 'other' {
  if (HOVER_VARIANT.test(name)) return 'hover';
  if (CONDITION_VARIANTS.has(name) || name.startsWith('@')) return 'condition';
  const point = /^(?:min-|max-)?(.+)$/.exec(name)![1]!;
  if (breakpoints.has(point) || /^(?:min|max)-\[[^\]]+\]$/.test(name)) return 'condition';
  if (name.startsWith('[') && name.endsWith(']')) {
    const inner = name.slice(1, -1).replace(/_/g, ' ');
    if (inner.startsWith('@')) return 'condition';
    const found = hoverIn(inner);
    if (found.negated) return 'other';
    return found.plain ? 'hover' : 'condition';
  }
  return 'other';
}

/**
 * Whether a declaration under this chain of enclosing rules and at-rules (outermost first) applies on hover (PR #16
 * rounds 4 and 5): one entry is a hover one, a selector (or an `@scope` prelude's scoping root) holding `:hover` outside
 * `:not(…)`, or `@variant` naming a built-in hover variant; and no entry can negate or contradict it: no selector holds
 * `:hover` inside `:not(…)` or a preprocessor's interpolation (`#{…}`, `@{…}`), and every other `@variant` is a
 * condition (variantKind). Other at-rules (`@media (hover: hover)`) are conditions, never a hover state.
 */
export function hoverContext(selectors: readonly string[]): boolean {
  let hover = false;
  for (const entry of selectors) {
    const s = entry.trimStart();
    let found: { plain: boolean; negated: boolean } | null = null;
    if (s.startsWith('@')) {
      const variant = variantName(s);
      if (variant !== null) {
        const kind = variantKind(variant);
        if (kind === 'other') return false;
        hover ||= kind === 'hover';
        continue;
      }
      const start = scopeStart(s);
      if (start === null) continue;
      found = hoverIn(start);
    } else {
      if (/#\{|@\{/.test(s)) return false;
      found = hoverIn(s);
    }
    if (found.negated) return false;
    hover ||= found.plain;
  }
  return hover;
}
