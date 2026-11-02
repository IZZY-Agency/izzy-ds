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

// The longhands each layout shorthand sets (CSS Box Model, Logical Properties, Positioned Layout): a later shorthand in a
// transition list is an occurrence of each (PR #16 round 6, row 4).
const PHYSICAL = ['top', 'right', 'bottom', 'left'];
const LOGICAL = ['block-start', 'block-end', 'inline-start', 'inline-end'];
const SHORTHANDS = new Map<string, string[]>([
  ...['margin', 'padding'].flatMap((p): [string, string[]][] => [
    [p, PHYSICAL.map((s) => `${p}-${s}`)],
    [`${p}-block`, [`${p}-block-start`, `${p}-block-end`]],
    [`${p}-inline`, [`${p}-inline-start`, `${p}-inline-end`]],
  ]),
  ['inset', PHYSICAL],
  ['inset-block', ['inset-block-start', 'inset-block-end']],
  ['inset-inline', ['inset-inline-start', 'inset-inline-end']],
]);
const longhandsOf = (name: string): readonly string[] => SHORTHANDS.get(name) ?? [name];
// The physical or logical counterparts of a layout longhand: which of them is the same box edge or size depends on the
// writing mode, which no block decides (`margin-left` and `margin-inline-start`).
function counterpartsOf(longhand: string): readonly string[] {
  for (const box of ['margin', 'padding']) {
    if (PHYSICAL.some((s) => longhand === `${box}-${s}`)) return LOGICAL.map((s) => `${box}-${s}`);
    if (LOGICAL.some((s) => longhand === `${box}-${s}`)) return PHYSICAL.map((s) => `${box}-${s}`);
  }
  if (PHYSICAL.includes(longhand)) return LOGICAL.map((s) => `inset-${s}`);
  if (LOGICAL.some((s) => longhand === `inset-${s}`)) return PHYSICAL;
  const size = /^(min-|max-)?(width|height|inline-size|block-size)$/.exec(longhand);
  if (size !== null) {
    const pre = size[1] ?? '';
    return ['width', 'height'].includes(size[2]!) ? [`${pre}inline-size`, `${pre}block-size`] : [`${pre}width`, `${pre}height`];
  }
  return [];
}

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
const isSpace = (c: string | undefined) => c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\f';
/**
 * A trailing `!important` is the declaration's priority, never part of its value (a Vue or JSX style object keeps it).
 * Read by one scan from the end (PR #16 round 5, row 15): `/\s*!\s*important\s*$/` backtracks over every whitespace
 * run, quadratic on a long one.
 */
export function splitImportant(value: string): { value: string; important: boolean } {
  let end = value.length;
  while (end > 0 && isSpace(value[end - 1])) end--;
  if (end < 9 || value.slice(end - 9, end).toLowerCase() !== 'important') return { value, important: false };
  let at = end - 9;
  while (at > 0 && isSpace(value[at - 1])) at--;
  if (at === 0 || value[at - 1] !== '!') return { value, important: false };
  at--;
  while (at > 0 && isSpace(value[at - 1])) at--;
  return { value: value.slice(0, at), important: true };
}
const withoutImportant = (value: string) => splitImportant(value).value;
// A preprocessor reference or escape (`$x`, `@x`, `#{…}`, `@{…}`, Less `~"…"`): its value is the compiler's to give.
const PREPROCESSOR = /^[$@~]|#\{|@\{/;

// A property as the browser reads it: decoded, and for a standard property lower-cased without its vendor prefix.
function propertyName(property: string): string {
  const name = cssIdentName(property.trim());
  return name.startsWith('--') ? name : name.toLowerCase().replace(VENDOR_PREFIX, '');
}

// Each top-level node's source text, read by slicing, never by stringify, which recurses over the nesting depth.
const nodeTexts = new WeakMap<valueParser.Node, string>();
const textOf = (node: valueParser.Node) => nodeTexts.get(node) ?? node.value;
// A value's top-level comma-separated items, each its words, functions and strings; escapes decoded where read.
function items(value: string): valueParser.Node[][] {
  const out: valueParser.Node[][] = [[]];
  const text = cssValueText(value).text;
  for (const node of valueParser(text).nodes) {
    nodeTexts.set(node, text.slice(node.sourceIndex, node.sourceEndIndex));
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
  if (hole !== undefined && textOf(node).includes(hole)) return { kind: 'unknown' };
  if (node.type === 'string') return { kind: 'unknown' };
  if (node.type === 'function') {
    const fn = fnName(node);
    if (fn === 'var') return { kind: 'unknown' };
    if (EASING_FUNCTIONS.has(fn)) return { kind: 'none' };
    if (MATH_FUNCTIONS.has(fn)) return runTime(textOf(node), hole) ? { kind: 'time', zero: false } : { kind: 'math' };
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
  const order = decls.map((d, i) => ({ d, i, important: d.important === true || splitImportant(d.value).important }));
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
  // each named layout property, by the entries that decide its longhands: the last one covering each (naming it, a
  // shorthand holding it, or `all`); one decided by a later shorthand or `all` isn't this name's, and one a later
  // entry may override through a physical or logical counterpart is skipped (PR #16 round 6, row 4)
  const covers = (item: PropertyItem, longhand: string) => item !== null && (isAll(item) || item.names.some((n) => longhandsOf(n).includes(longhand)));
  const layout: string[] = [];
  entries.forEach((entry, i) => {
    for (const name of entry.item?.names ?? []) {
      if (!LAYOUT_PROPERTIES.has(name) || layout.includes(name)) continue;
      const decided = longhandsOf(name).some((longhand) => {
        const last = entries.map((e) => covers(e.item, longhand)).lastIndexOf(true);
        if (last !== i || !animates(last)) return false;
        const counterparts = counterpartsOf(longhand);
        return !entries.slice(last + 1).some((e) => e.item !== null && e.item.names.some((n) => longhandsOf(n).some((l) => counterparts.includes(l))));
      });
      if (decided) layout.push(name);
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

// A scale factor: a number, or a percentage divided by 100; Tailwind's negative form `calc(<n>% * -1)` (`-scale-105`) as
// `-<n>%` (PR #16 round 6, row 19); null for anything else (a var(), any other calc(), a length, `none`).
function factorOf(node: valueParser.Node): number | null {
  if (node.type === 'function' && fnName(node) === 'calc') {
    const parts = node.nodes.filter((n) => n.type !== 'space');
    if (parts.length === 3 && parts[1]!.type === 'word' && parts[1]!.value === '*' && parts[2]!.type === 'word' && parts[2]!.value === '-1') {
      const inner = factorOf(parts[0]!.type === 'word' ? parts[0]! : { type: 'space', value: '' } as valueParser.Node);
      return inner === null ? null : -inner;
    }
    return null;
  }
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
 * of one rule or at-rule) through checkMotionBlock, under the guard of everything that encloses it (guardOfNode), each
 * violation with the declaration it sits on and the one its message quotes. A block another place may complete is
 * skipped (mixedBlock), and so is one the guard doesn't judge.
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
    const guard = guardOfNode(parent as EnclosingNode);
    if (!guard.judged) continue;
    const read = block.map((d) => ({ property: cssIdentName(d.prop), value: d.value, important: d.important === true }));
    for (const { rule, message, at, quoted } of checkMotionBlock(read, { hover: isHovered(guard), keyframes: guard.keyframes })) {
      out.push({ decl: block[at]!, quoted: block[quoted]!, violation: { rule, message } });
    }
  }
  return out;
}

/** A postcss container as mixedBlock reads it: its own children. */
export interface BlockNode {
  nodes?: readonly { type: string; prop?: string; name?: string; params?: string; selector?: string; variable?: boolean; isNested?: boolean }[];
}
// The properties an @apply beside them may set too, so that the block's motion depends on what the class gives (PR #16
// rounds 4 and 6): transitions, scale and transform, and `all`, which resets them.
const isMotionKind = (property: string) => {
  const name = propertyName(property);
  return name.startsWith('transition') || SCALE_PROPERTIES.has(name) || name === 'transform' || name === 'all';
};
/**
 * Whether a block holds an `@apply` and hand-written transition, scale, transform or `all` declarations (PR #16 rounds 4
 * and 6): what it applies may complete or override them, which only the rendered stage sees, so the motion rules skip
 * the block, its declarations and its `@apply` classes alike.
 */
export function applyMixed(block: BlockNode | undefined): boolean {
  const nodes = block?.nodes ?? [];
  return nodes.some((n) => n.type === 'atrule' && cssIdentName(n.name ?? '').toLowerCase() === 'apply') && nodes.some((n) => n.type === 'decl' && isMotionKind(n.prop ?? ''));
}

// The at-rules that can't add a declaration to the block holding them (PR #16 round 6, row 11): conditions and layers
// that hold blocks of their own, Tailwind's `@variant` and `@apply` (applyMixed judges the latter), and SCSS's
// `@extend` (it adds this selector to another block), `@at-root` (its block is another) and diagnostics.
const BLOCK_AT_RULES = new Set(['media', 'supports', 'container', 'layer', 'scope', 'starting-style', 'variant', 'apply', 'extend', 'at-root', 'debug', 'warn', 'error']);
// An SCSS nested property (`transition: { duration: 0s }`, which postcss-scss reads as a rule), or a selector so written.
const NESTED_PROPERTY = /^\s*[-\w]+\s*:\s*$/;
/**
 * Whether a block holds anything that may add declarations to it from another place or under a condition (PR #16 rounds
 * 5 and 6, rows 15 and 11), by an allow-list: every child must be a declaration with a plain name, a comment, a nested
 * style rule, a Less variable, or one of BLOCK_AT_RULES. Anything else (an SCSS `@include`, `@content` or control flow, a
 * Less mixin or detached-ruleset call, a nested `@import`, a nested property in either form, an interpolated property
 * name) leaves the block to the rendered stage.
 */
export function preprocessorMixed(block: BlockNode | undefined): boolean {
  return (block?.nodes ?? []).some((n) => {
    if (n.type === 'comment') return false;
    if (n.type === 'decl') return n.isNested === true || /#\{|@\{/.test(n.prop ?? '');
    if (n.type === 'rule') return NESTED_PROPERTY.test(n.selector ?? '');
    if (n.type !== 'atrule') return true;
    if (n.variable === true) return false; // a Less variable or detached ruleset definition, never applied here
    return !BLOCK_AT_RULES.has(cssIdentName(n.name ?? '').toLowerCase());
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
// (`:not(:not(:hover))` is hover); `negated`, one inside an odd number, or the parent selector `&` there. Escapes, strings, attribute selectors and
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
    } else if (c === '&') {
      // the parent selector inside :not() negates the parent's hover (PR #16 round 6, row 17)
      if (parens.filter(Boolean).length % 2 === 1) found.negated = true;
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

/** The postcss node fields the motion guard reads of a block's ancestors. */
export interface EnclosingNode {
  type: string;
  parent?: EnclosingNode | undefined;
  selector?: string;
  name?: string;
  params?: string;
  raws?: { afterName?: string };
}

/**
 * Where a block or class stands for the motion rules (PR #16 rounds 4 to 6), read through one guard from its enclosing
 * rules and at-rules and, for a class, its variants:
 * - `judged`: false when a variant or a `@variant` is neither a hover variant nor an allowed condition (variantKind), or
 *   the block sits in `@starting-style` or under `@at-root (with|without: …)`: no motion rule judges it;
 * - `hovered`: an entry or variant holds a hover; `negated`: one may negate it (`:hover` or `&` inside `:not(…)`, an
 *   interpolated selector, a negated arbitrary variant), so no `web/hover-scale`;
 * - `keyframes`: inside `@keyframes`.
 */
export interface MotionGuard {
  judged: boolean;
  hovered: boolean;
  negated: boolean;
  keyframes: boolean;
}
export const OPEN_GUARD: MotionGuard = { judged: true, hovered: false, negated: false, keyframes: false };
/** Whether a guard gives a hover context: judged, hovered and never negated. */
export const isHovered = (g: MotionGuard): boolean => g.judged && g.hovered && !g.negated;

// The guard with the selector's own flags apart: `@at-root <selector>` replaces the enclosing selectors, keeping the
// enclosing at-rules.
interface GuardState {
  judged: boolean;
  keyframes: boolean;
  at: { hovered: boolean; negated: boolean };
  sel: { hovered: boolean; negated: boolean };
}
const OPEN_STATE: GuardState = { judged: true, keyframes: false, at: { hovered: false, negated: false }, sel: { hovered: false, negated: false } };
const guardOfState = (g: GuardState): MotionGuard => ({ judged: g.judged, keyframes: g.keyframes, hovered: g.at.hovered || g.sel.hovered, negated: g.at.negated || g.sel.negated });

type Entry = { kind: 'rule'; selector: string } | { kind: 'atrule'; name: string; params: string };

function withSelector(flags: { hovered: boolean; negated: boolean }, selector: string): { hovered: boolean; negated: boolean } {
  if (/#\{|@\{/.test(selector)) return { hovered: flags.hovered, negated: true }; // a preprocessor's interpolation
  const found = hoverIn(selector);
  return { hovered: flags.hovered || found.plain, negated: flags.negated || found.negated };
}

function step(state: GuardState, entry: Entry): GuardState {
  if (entry.kind === 'rule') return { ...state, sel: withSelector(state.sel, entry.selector) };
  const name = entry.name.toLowerCase();
  const params = entry.params.trim();
  if (name === 'variant') {
    const kind = variantKind(cssIdentName(params));
    if (kind === 'other') return { ...state, judged: false };
    return { ...state, at: { hovered: state.at.hovered || kind === 'hover', negated: state.at.negated || kind === 'negated' } };
  }
  if (name === 'scope') {
    const start = scopeStart(`@scope ${params}`);
    if (start === null) return state;
    const found = withSelector({ hovered: false, negated: false }, start);
    return { ...state, at: { hovered: state.at.hovered || found.hovered, negated: state.at.negated || found.negated } };
  }
  if (name === 'at-root') {
    if (params.startsWith('(')) return { ...state, judged: false }; // `(with: …)`, `(without: …)`: the at-rules it keeps decide
    const sel = { hovered: false, negated: false };
    return { ...state, sel: params === '' ? sel : withSelector(sel, params) };
  }
  if (name === 'starting-style') return { ...state, judged: false }; // a transition's starting values, not a state
  if (name.endsWith('keyframes')) return { ...state, keyframes: true };
  return state; // a condition: @media, @supports, @container, @layer, a preprocessor's
}

const guards = new WeakMap<object, GuardState>();
/**
 * The guard of everything a node holds: its enclosing rules and at-rules and its own, each node's read once and kept
 * (PR #16 round 6, row 15), with no recursion over the nesting depth.
 */
export function guardOfNode(node: EnclosingNode | undefined): MotionGuard {
  return guardOfState(stateOfNode(node));
}
function stateOfNode(node: EnclosingNode | undefined): GuardState {
  const path: EnclosingNode[] = [];
  let state = OPEN_STATE;
  for (let n = node; n !== undefined; n = n.parent) {
    const known = guards.get(n);
    if (known !== undefined) {
      state = known;
      break;
    }
    path.push(n);
  }
  for (const n of path.reverse()) {
    if (n.type === 'rule') state = step(state, { kind: 'rule', selector: n.selector ?? '' });
    else if (n.type === 'atrule') {
      const { name, params } = cssAtRule(n.name ?? '', n.params ?? '', n.raws?.afterName);
      state = step(state, { kind: 'atrule', name, params });
    }
    guards.set(n, state);
  }
  return state;
}

/** The guard of a chain of enclosing rules and at-rules as text, outermost first (`@media …` for an at-rule). */
export function guardOfChain(chain: readonly string[]): MotionGuard {
  let state = OPEN_STATE;
  for (const entry of chain) {
    const s = entry.trimStart();
    const at = /^@([\w-]+)\s*/.exec(s);
    state = step(state, at === null ? { kind: 'rule', selector: s } : { kind: 'atrule', name: at[1]!, params: s.slice(at[0].length) });
  }
  return guardOfState(state);
}

/** A class's guard: its variants, one by one, on top of where it stands (an `@apply`'s block; nothing for a template). */
export function guardOfVariants(base: MotionGuard, variants: readonly string[], breakpoints: ReadonlySet<string> = DEFAULT_BREAKPOINTS): MotionGuard {
  let guard = base;
  for (const v of variants) {
    const kind = variantKind(v, breakpoints);
    if (kind === 'other') return { ...guard, judged: false };
    if (kind === 'hover') guard = { ...guard, hovered: true };
    if (kind === 'negated') guard = { ...guard, negated: true };
  }
  return guard;
}

// Tailwind's built-in hover variants (PR #16 round 4): `hover`, `group-hover` and `peer-hover`, each with an optional
// `/name` modifier (a group's name, never a negation: `group-hover/not` is hover). Read by name: a project that
// redefines a built-in variant (`@custom-variant hover (&:focus)`) is out of scope.
const HOVER_VARIANT = /^(?:group-|peer-)?hover(?:\/[\w-]+)?$/;
// Tailwind 4.3.3's built-in variants that only add a media, container, colour-scheme or direction condition (PR #16
// rounds 5 and 6; each compiled and read, as the unslop plan records): the default breakpoints with their `min-`/`max-`
// forms, the `@` container variants, `supports-*`, `not-<v>` of one of these, and these.
const CONDITION_VARIANTS = new Set([
  'dark', 'motion-safe', 'motion-reduce', 'ltr', 'rtl', 'print', 'portrait', 'landscape', 'contrast-more', 'contrast-less', 'forced-colors',
  'pointer-fine', 'pointer-coarse', 'pointer-none', 'any-pointer-fine', 'any-pointer-coarse', 'any-pointer-none', 'noscript', 'inverted-colors',
]);
/**
 * Tailwind's default breakpoints. A theme's own (`--breakpoint-wide`) can't be read: Tailwind 4.3.3's `compile()` exposes
 * no theme, and emits no `--breakpoint-*` variable, so only a second compile would give them (PR #16 round 6, row 14).
 */
export const DEFAULT_BREAKPOINTS: ReadonlySet<string> = new Set(['sm', 'md', 'lg', 'xl', '2xl']);

// Whether an arbitrary variant's selector is a compound on `&` itself (PR #16 round 6, row 12): it starts with `&`, and
// holds no combinator and no pseudo-element outside parentheses, so it styles this element under a condition.
function onSelf(selector: string): boolean {
  if (!selector.startsWith('&') || selector.includes('::')) return false;
  let depth = 0;
  for (let i = 0; i < selector.length; i++) {
    const c = selector[i]!;
    if (c === '\\') i++;
    else if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    else if (depth === 0 && (c === ' ' || c === '>' || c === '+' || c === '~' || c === ',')) return false;
  }
  return true;
}

/**
 * What a variant, as written, does to the motion rules (PR #16 rounds 5 and 6, rows 7, 8, 12, 14 and 18):
 * - `hover`: a built-in hover variant, or an arbitrary one on `&` whose selector holds `:hover` outside `:not(…)`;
 * - `negated`: an arbitrary one on `&` with `:hover` or `&` inside `:not(…)`;
 * - `condition`: a built-in variant that only adds a media, container, colour-scheme or direction condition, an
 *   arbitrary at-rule (`[@supports(…)]`), or an arbitrary compound on `&` with no hover (`[&.active]`);
 * - `other`: anything else (`not-hover`, `focus`, `has-*`, a child or pseudo-element variant, a custom or package one,
 *   an arbitrary selector with a combinator): the source can't prove the state it gives, so no motion rule judges it.
 */
export function variantKind(name: string, breakpoints: ReadonlySet<string> = DEFAULT_BREAKPOINTS): 'hover' | 'negated' | 'condition' | 'other' {
  if (HOVER_VARIANT.test(name)) return 'hover';
  if (CONDITION_VARIANTS.has(name) || name.startsWith('@') || /^supports-./.test(name)) return 'condition';
  if (name.startsWith('not-')) {
    const inner = name.slice(4);
    return !HOVER_VARIANT.test(inner) && !inner.startsWith('[') && variantKind(inner, breakpoints) === 'condition' ? 'condition' : 'other';
  }
  const point = /^(?:min-|max-)?(.+)$/.exec(name)![1]!;
  if (breakpoints.has(point) || /^(?:min|max)-\[[^\]]+\]$/.test(name)) return 'condition';
  if (name.startsWith('[') && name.endsWith(']')) {
    const inner = name.slice(1, -1).replace(/_/g, ' ').trim();
    if (inner.startsWith('@')) return 'condition';
    if (!onSelf(inner)) return 'other';
    const found = hoverIn(inner);
    if (found.negated) return 'negated';
    return found.plain ? 'hover' : 'condition';
  }
  return 'other';
}

/** Whether a chain of enclosing rules and at-rules, as text, gives a hover context (guardOfChain, isHovered). */
export const hoverContext = (chain: readonly string[]): boolean => isHovered(guardOfChain(chain));
