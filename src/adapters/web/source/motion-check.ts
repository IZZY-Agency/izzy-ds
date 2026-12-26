// The motion rules (unslop plan Task 3): what impeccable's detector misses on unslop's own examples. A transition of
// `all` (named, or implied by a shorthand that names no property), an animated layout property (transitioned, or moved
// by a @keyframes block), and a scale-up on hover. One pure function, run on declarations wherever the registry rule
// runs: the stylelint rules (source and compiled CSS), the template scanner's inline style sites, and the Tailwind
// check's compiled classes (Task 4). The source stage reports a motion finding only when one place proves it (PR #16
// round 4): one CSS block, one element's static class list or one element's static inline style; anything that needs a
// second place (another block, a utility or variant definition, a run-time condition) is the rendered stage's.
import valueParser from 'postcss-value-parser';
import { cssAtRule, cssIdentEnd, cssIdentName, cssValueText } from './css-ident.js';
import { asciiLower, cssTokens, HashType, isComment, isSpace as isSpaceToken, NumberType, opens, TokenType, valueOf, varReferences, type CSSToken } from './css-tokens.js';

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

/**
 * The properties whose animation re-runs layout on every frame: sizes, insets, margins, paddings and the font size (as
 * `font-size` or through its shorthand `font`). Each needs its longhands in physicalOf, or its transition is never reported.
 */
export const LAYOUT_PROPERTIES: ReadonlySet<string> = new Set([
  ...['width', 'height', 'inline-size', 'block-size'].flatMap((p) => [p, `min-${p}`, `max-${p}`]),
  'top', 'right', 'bottom', 'left',
  'inset', 'inset-block', 'inset-inline', 'inset-block-start', 'inset-block-end', 'inset-inline-start', 'inset-inline-end',
  ...['margin', 'padding'].flatMap((p) => [p, ...SIDES.map((s) => `${p}-${s}`)]),
  'font-size', 'font',
]);

// The physical longhands each layout property sets, in each writing mode and direction (CSS Writing Modes, Logical
// Properties, Box Model, Positioned Layout): `horizontal-tb`, `vertical-rl` and `vertical-lr`, each `ltr` and `rtl`. A
// transition list is judged per physical longhand in every one of them (PR #16 round 7, row 13), since no block decides
// the writing mode: `margin-inline-start` is `margin-left` in one and `margin-top` in another.
const PHYSICAL = ['top', 'right', 'bottom', 'left'] as const;
type Side = (typeof PHYSICAL)[number];
interface WritingMode {
  block: readonly [Side, Side]; // block-start, block-end
  inline: readonly [Side, Side]; // inline-start, inline-end
  vertical: boolean; // the inline axis is vertical: inline-size is height
}
const WRITING_MODES: readonly WritingMode[] = [
  { block: ['top', 'bottom'], inline: ['left', 'right'], vertical: false }, // horizontal-tb, ltr
  { block: ['top', 'bottom'], inline: ['right', 'left'], vertical: false }, // horizontal-tb, rtl
  { block: ['right', 'left'], inline: ['top', 'bottom'], vertical: true }, // vertical-rl, ltr
  { block: ['right', 'left'], inline: ['bottom', 'top'], vertical: true }, // vertical-rl, rtl
  { block: ['left', 'right'], inline: ['top', 'bottom'], vertical: true }, // vertical-lr, ltr
  { block: ['left', 'right'], inline: ['bottom', 'top'], vertical: true }, // vertical-lr, rtl
];
// One layout property's physical longhands in one writing mode, as `<box>-<side>`, `<side>` (an inset), a size or the
// font size, the one longhand of `font` the rule judges.
function physicalOf(name: string, mode: WritingMode): string[] {
  if (name === 'font-size' || name === 'font') return ['font-size'];
  const size = /^(min-|max-)?(width|height|inline-size|block-size)$/.exec(name);
  if (size !== null) {
    const pre = size[1] ?? '';
    const axis = size[2]!;
    if (axis === 'width' || axis === 'height') return [`${pre}${axis}`];
    return [`${pre}${(axis === 'inline-size') === mode.vertical ? 'height' : 'width'}`];
  }
  const m = /^(margin|padding|inset)(?:-(.+))?$/.exec(name) ?? (PHYSICAL.includes(name as Side) ? [name, 'inset', name] : null);
  if (m === null) return [];
  const box = m[1]!;
  const edge = (side: Side) => (box === 'inset' ? side : `${box}-${side}`);
  const part = m[2];
  if (part === undefined) return PHYSICAL.map(edge);
  if (PHYSICAL.includes(part as Side)) return [edge(part as Side)];
  const logical = /^(block|inline)(?:-(start|end))?$/.exec(part);
  if (logical === null) return [];
  const sides = logical[1] === 'block' ? mode.block : mode.inline;
  return logical[2] === undefined ? sides.map(edge) : [edge(sides[logical[2] === 'start' ? 0 : 1])];
}
// Each layout property's physical longhands, per writing mode (WRITING_MODES' order), and every longhand any of them sets.
const PHYSICAL_OF: readonly ReadonlyMap<string, readonly string[]>[] = WRITING_MODES.map((mode) => new Map([...LAYOUT_PROPERTIES].map((p) => [p, physicalOf(p, mode)])));
const EVERY_LONGHAND: readonly string[] = [...new Set(PHYSICAL_OF.flatMap((byName) => [...byName.values()].flat()))];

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
 * Read on the value's CSS tokens, from the end (PR #16 round 12, row 6): a `!` delim, then the identifier `important`,
 * decoded and folded (`!\69mportant`, `!IMPORTANT`), whitespace or comments allowed between and after. postcss sets its
 * `important` flag for a plain one and keeps an escaped one in the value, so this reading covers both. Linear (the
 * tokenizer), and only for a value that holds a `!`.
 */
export function splitImportant(value: string): { value: string; important: boolean } {
  if (!value.includes('!')) return { value, important: false };
  const { tokens } = cssTokens(value);
  let at = tokens.length - 1;
  const skip = () => {
    while (at >= 0 && (isSpaceToken(tokens[at]) || isComment(tokens[at]))) at--;
  };
  skip();
  const word = tokens[at];
  if (word === undefined || word[0] !== TokenType.Ident || asciiLower(String(valueOf(word))) !== 'important') return { value, important: false };
  at--;
  skip();
  const bang = tokens[at];
  if (bang === undefined || bang[0] !== TokenType.Delim || valueOf(bang) !== '!') return { value, important: false };
  let end = bang[2];
  while (end > 0 && isSpace(value[end - 1])) end--;
  return { value: value.slice(0, end), important: true };
}
const withoutImportant = (value: string) => splitImportant(value).value;
// A preprocessor reference or escape (`$x`, `@x`, `#{…}`, `@{…}`, Less `~"…"`): its value is the compiler's to give.
const PREPROCESSOR = /^[$@~]|#\{|@\{/;

// A property as the browser reads it: decoded, and for a standard property folded (asciiLower: PR #16 round 11, row 1)
// without its vendor prefix.
function propertyName(property: string): string {
  const name = cssIdentName(property.trim());
  return name.startsWith('--') ? name : asciiLower(name).replace(VENDOR_PREFIX, '');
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

const fnName = (node: valueParser.FunctionNode) => asciiLower(cssIdentName(node.value));
// A word as a name: custom properties keep their case, every other name is compared folded (asciiLower).
const wordName = (word: string) => {
  const name = cssIdentName(word);
  return name.startsWith('--') ? name : asciiLower(name);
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
    return TIME_UNITS.has(asciiLower(cssIdentName(unit.unit))) ? { kind: 'time', zero: Number(unit.number) === 0 } : { kind: 'none' };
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
// Whether a value holds a malformed `var()` (PR #16 round 11, row 2: `var(--x/**/foo)`, `var(1)`, one in a fallback
// included): its declaration is invalid, so it decides nothing.
export const malformedVar = (value: string): boolean => value.includes('(') && varReferences(value).malformed > 0;
const TRANSITION_PROPERTIES = new Set(['all', 'transition', 'transition-property', 'transition-duration']);

function transitionViolations(decls: readonly MotionDecl[]): BlockViolation[] {
  failWhenForced();
  let property: { items: PropertyItem[]; from: number; shorthand: boolean } | null = null;
  let duration: { items: Duration[]; from: number } | null = null;
  for (const { d, i } of cascadeOrder(decls)) {
    const name = propertyName(d.property);
    const value = withoutImportant(d.value);
    if (TRANSITION_PROPERTIES.has(name) && malformedVar(value)) return []; // the block's transition decides nothing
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
  // Whether the transition decided at entry `i` animates for sure: a non-zero duration, and no later entry that decides
  // nothing (which may be any property's last occurrence) with a duration that doesn't animate. One pass from the end
  // (PR #16 round 7, row 2): the last such entry.
  let lastUnsure = -1;
  for (let i = entries.length - 1; i >= 0 && lastUnsure === -1; i--) if (entries[i]!.item === null && entries[i]!.duration !== 'animates') lastUnsure = i;
  const animates = (i: number) => i >= 0 && i > lastUnsure && entries[i]!.duration === 'animates';
  let lastAll = -1;
  for (let i = entries.length - 1; i >= 0 && lastAll === -1; i--) if (isAll(entries[i]!.item)) lastAll = i;
  let all: 'explicit' | 'implicit' | null = null;
  if (animates(lastAll)) all = entries[lastAll]!.item!.names.includes('all') ? 'explicit' : 'implicit';
  // Each physical longhand's last occurrence, per writing mode (PR #16 round 7, rows 2 and 13): the last entry naming a
  // property that sets it, or `all`, in one pass from the end, linear in the list times the fixed expansion.
  const lastOf = WRITING_MODES.map(() => new Map<string, number>());
  for (let i = entries.length - 1; i >= 0; i--) {
    const item = entries[i]!.item;
    if (item === null) continue;
    const every = isAll(item);
    lastOf.forEach((last, m) => {
      const set = every ? EVERY_LONGHAND : item.names.flatMap((n) => PHYSICAL_OF[m]!.get(n) ?? []);
      for (const longhand of set) if (!last.has(longhand)) last.set(longhand, i);
    });
  }
  // A named layout property is reported on the entry that names it when, in every writing mode, one of its longhands
  // ends with this entry's transition, which animates for sure; one a later entry overrides in some writing mode (a
  // shorthand, `all`, or a physical or logical counterpart) is that entry's, or no one's.
  const layout: string[] = [];
  const named = new Set<string>();
  entries.forEach((entry, i) => {
    if (!animates(i)) return;
    for (const name of entry.item?.names ?? []) {
      if (!LAYOUT_PROPERTIES.has(name) || named.has(name)) continue;
      if (PHYSICAL_OF.every((byName, m) => byName.get(name)!.some((longhand) => lastOf[m]!.get(longhand) === i))) {
        named.add(name);
        layout.push(name);
      }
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

/**
 * A test seam (PR #16 round 7, row 15): while the environment variable holds a message, every motion rule throws it (each
 * pass reads a block's transitions first), so each pass's report of a failure can be tested. The process's environment,
 * so that every copy of this module reads it: the source and the built stylelint plugin.
 */
export const MOTION_FAILURE_ENV = 'IZZY_DS_TEST_MOTION_FAILURE';
function failWhenForced(): void {
  const message = process.env[MOTION_FAILURE_ENV];
  if (message !== undefined && message !== '') throw new Error(message);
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

// A layout property inside @keyframes: a rule one declaration breaks on its own. CSS Animations ignores an important
// declaration in a keyframe, so it animates nothing (PR #16 round 8, row 9).
function keyframeViolations(decl: MotionDecl, context: MotionContext): MotionViolation[] {
  if (!context.keyframes || decl.important === true || splitImportant(decl.value).important || malformedVar(decl.value)) return [];
  const name = propertyName(decl.property);
  return LAYOUT_PROPERTIES.has(name) ? [layoutViolation(name)] : [];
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
      const value = withoutImportant(d.value);
      const reset = !malformedVar(value) && allReset(value, d.hole) === 'initial' ? 'reset' : 'unknown';
      for (const p of ['scale', 'transform']) winners.set(p, reset);
    } else if (SCALE_PROPERTIES.has(name) || name === 'transform') {
      winners.set(name, malformedVar(withoutImportant(d.value)) ? 'unknown' : i); // round 11, row 2: decides nothing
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
  const memo: GuardMemo = new WeakMap(); // each block's guard, read once in this stylesheet
  const blocks = new Map<unknown, D[]>();
  for (const decl of decls) {
    const block = blocks.get(decl.parent);
    if (block === undefined) blocks.set(decl.parent, [decl]);
    else block.push(decl);
  }
  const out: { decl: D; quoted: D; violation: MotionViolation }[] = [];
  for (const [parent, block] of blocks) {
    if (mixedBlock(parent as BlockNode, memo)) continue;
    const guard = guardOfNode(parent as EnclosingNode, memo);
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
  nodes?: readonly { type: string; prop?: string; name?: string; params?: string; raws?: { afterName?: string }; selector?: string; variable?: boolean; mixin?: boolean; nodes?: unknown; isNested?: boolean }[];
}
// An at-rule child's name as a browser reads it (PR #16 round 12, row 5): decoded from the whole raw at-rule, postcss's
// `name` and the params it may have split an escape into (`@m\65 dia` is `m` and `\65 dia`), and folded.
const atRuleName = (n: { name?: string; params?: string; raws?: { afterName?: string } }) => asciiLower(cssAtRule(n.name ?? '', n.params ?? '', n.raws?.afterName).name);
// The properties an @apply beside them may set too, so that the block's motion depends on what the class gives (PR #16
// rounds 4 and 6): transitions, scale and transform, and `all`, which resets them.
const isMotionKind = (property: string) => {
  const name = propertyName(property);
  return name.startsWith('transition') || SCALE_PROPERTIES.has(name) || name === 'transform' || name === 'all';
};
/**
 * Whether a block holds an `@apply` and hand-written transition, scale, transform or `all` declarations (PR #16 rounds 4
 * and 6): what it applies may complete or override them, which only the rendered stage sees, so the motion rules skip
 * the block, its declarations and its `@apply` classes alike. postcss-less's flags come before the name (round 15, row
 * 12, by round 14 row 2's ruling): a Less detached ruleset named `apply` (`@apply: { … }`) is emitted only where it is
 * called, and a mixin call named so (`.apply();`) is preprocessorMixed's, so neither is Tailwind's `@apply`.
 */
export function applyMixed(block: BlockNode | undefined): boolean {
  const nodes = block?.nodes ?? [];
  return nodes.some((n) => n.type === 'atrule' && n.variable !== true && n.mixin !== true && atRuleName(n) === 'apply') && nodes.some((n) => n.type === 'decl' && isMotionKind(n.prop ?? ''));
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
export function preprocessorMixed(block: BlockNode | undefined, dialect: Dialect = 'css'): boolean {
  return (block?.nodes ?? []).some((n) => {
    if (n.type === 'comment') return false;
    if (n.type === 'decl') return n.isNested === true || /#\{|@\{/.test(n.prop ?? '');
    if (n.type === 'rule') return NESTED_PROPERTY.test(n.selector ?? '');
    if (n.type !== 'atrule') return true;
    if (n.variable === true) return false; // a Less variable or detached ruleset definition, never applied here
    // a Less mixin call (`.media();`, which postcss-less gives the name `media`) or detached ruleset call (`@r();`) brings
    // another place's declarations in, whatever its name says (PR #16 round 14, row 2): postcss-less's flag first, which
    // only a Less source has (whatever its file is named). An at-rule merely written `@name(` is a call in Less alone
    // (round 15, row 1): in SCSS and CSS it is judged by its name, so Sass's `@debug(1)` and `@warn("…")` are diagnostics,
    // and an unknown one still leaves the block mixed.
    if (n.mixin === true || (dialect === 'less' && n.nodes === undefined && n.raws?.afterName === '' && (n.params ?? '').startsWith('('))) return true;
    return !BLOCK_AT_RULES.has(atRuleName(n));
  });
}
/**
 * Whether a block's motion depends on what another place adds to it (applyMixed, preprocessorMixed): it is skipped. Its
 * stylesheet's dialect is the one its guard reads (stateOfNode, from the root), through the reading's `memo`, so each
 * block's is read once.
 */
export const mixedBlock = (block: BlockNode | undefined, memo: GuardMemo): boolean =>
  applyMixed(block) || preprocessorMixed(block, block === undefined ? 'css' : stateOfNode(block as EnclosingNode, memo).dialect);

/**
 * The motion rules a declaration breaks on its own, given where it stands: a block of that one declaration. `hole`, for
 * a template value (an inline style built at run time), is the text standing for each run-time part: a token holding it
 * may be a name or a non-zero duration.
 */
export function checkMotion(property: string, value: string, context: MotionContext, hole?: string): MotionViolation[] {
  return checkMotionBlock([{ property, value, ...(hole === undefined ? {} : { hole }) }], context).map(({ rule, message }) => ({ rule, message }));
}

// ---- selector validity, on CSS tokens (PR #16 round 8 follow-up; round 9, rows 5 and 6; round 10, rows 2, 9 and 10) ----

// The pseudo-classes the strict subset knows without an argument (PR #16 round 9, row 5): Selectors Level 4's and HTML's
// that every current browser implements, and CSS Scoping's `:host`. Any other name (`:local-link`, a vendor's
// `:-webkit-autofill`, a framework's `:global`) is unknown, so its selector is outside the subset.
const PSEUDO_CLASSES = new Set([
  'hover', 'active', 'focus', 'focus-visible', 'focus-within', 'any-link', 'link', 'visited', 'target', 'scope',
  'enabled', 'disabled', 'read-only', 'read-write', 'placeholder-shown', 'autofill', 'default', 'checked', 'indeterminate',
  'valid', 'invalid', 'in-range', 'out-of-range', 'required', 'optional', 'user-valid', 'user-invalid',
  'root', 'empty', 'first-child', 'last-child', 'only-child', 'first-of-type', 'last-of-type', 'only-of-type',
  'fullscreen', 'modal', 'popover-open', 'defined', 'host',
]);
// The pseudo-elements it knows (CSS Pseudo-Elements 4's that every current browser implements, Fullscreen's `::backdrop`,
// WebVTT's `::cue`), each written with `::` or, the four legacy ones (LEGACY_PSEUDO_ELEMENTS), with one colon.
const PSEUDO_ELEMENTS = new Set(['before', 'after', 'first-line', 'first-letter', 'marker', 'placeholder', 'selection', 'backdrop', 'file-selector-button', 'cue']);
const NTH = new Set(['nth-child', 'nth-last-child', 'nth-of-type', 'nth-last-of-type']);

/**
 * A selector's tokens (css-tokens.ts, PR #16 round 10, rows 2 and 10), comments taken out: a comment produces no token,
 * though the tokenizer has already kept the tokens on either side of it apart, so `div/**\/span` is two names and
 * `:is/**\/(` a name and a parenthesis, never `:is(`. null for a selector the tokenizer met a parse error in (an unclosed
 * string or comment, an escape at the end): no grammar repairs it. One linear pass.
 */
/** The syntax a selector is written in: plain CSS (`.css`, `<style>`, a Tailwind arbitrary variant) or a preprocessor's. */
export type SelectorSyntax = 'css' | 'preprocessor';
interface SelectorTokens {
  ts: CSSToken[];
  gap: boolean[]; // whether a comment came right before each token: tokens that must touch (`~=`, `*|`, `::`) can't
}
function selectorTokens(selector: string): SelectorTokens | null {
  const { tokens, errors } = cssTokens(selector);
  if (errors > 0) return null;
  const ts: CSSToken[] = [];
  const gap: boolean[] = [];
  let comment = false;
  for (const t of tokens) {
    if (isComment(t)) {
      comment = true;
      continue;
    }
    ts.push(t);
    gap.push(comment);
    comment = false;
  }
  return { ts, gap };
}
const isDelim = (t: CSSToken | undefined, c: string) => t?.[0] === TokenType.Delim && valueOf(t) === c;
const isIdent = (t: CSSToken | undefined): t is CSSToken => t?.[0] === TokenType.Ident;
// a name token's decoded value, folded ASCII case-insensitively (round 11, row 1: never toLowerCase)
const nameOf = (t: CSSToken) => asciiLower(String(valueOf(t)));
const numberOf = (t: CSSToken | undefined) => (t?.[4] ?? {}) as { type?: string; signCharacter?: string; unit?: string };

// Where a type or universal selector starting at token `i` ends (one past it), or -1 when none does: `div`, `*`, `*|*`,
// `|div`. A named namespace prefix (`svg|rect`) is none (PR #16 round 10, row 14: Chromium 143 drops one no `@namespace`
// declares, and the source doesn't read those, a ruled skip); the `|` and the name touch the prefix, with no comment.
function typeEnd(ts: readonly CSSToken[], gap: readonly boolean[], i: number): number {
  const named = (at: number) => (isDelim(ts[at], '*') || isIdent(ts[at])) && !gap[at];
  if (isDelim(ts[i], '|')) return named(i + 1) ? i + 2 : -1;
  if (isDelim(ts[i], '*')) {
    if (!isDelim(ts[i + 1], '|') || gap[i + 1]) return i + 1;
    return named(i + 2) ? i + 3 : -1;
  }
  if (!isIdent(ts[i])) return -1;
  return isDelim(ts[i + 1], '|') && !gap[i + 1] ? -1 : i + 1;
}

// Where the attribute selector opening at token `i` closes (its `]`), or -1 when it isn't one (Selectors 4 §6.1, as
// every current browser takes it; PR #16 round 10, row 14): `[name]` or `[name op value]`, an optional `*|` or `|` before
// the name (a named prefix is none, as in typeEnd), `op` one of `= ~= |= ^= $= *=` (its two characters touching, with no
// comment), `value` an identifier or a string, then an optional `i` flag (Chromium 143 drops `s`); whitespace around
// each part.
function attributeEnd(ts: readonly CSSToken[], gap: readonly boolean[], i: number): number {
  let at = i + 1;
  const skip = () => {
    while (isSpaceToken(ts[at])) at++;
  };
  skip();
  if (isDelim(ts[at], '*') && isDelim(ts[at + 1], '|') && !gap[at + 1] && !isDelim(ts[at + 2], '=')) {
    at += 2;
    if (gap[at]) return -1;
  } else if (isDelim(ts[at], '|') && !isDelim(ts[at + 1], '=')) {
    at += 1;
    if (gap[at]) return -1;
  } else if (isIdent(ts[at]) && isDelim(ts[at + 1], '|') && !isDelim(ts[at + 2], '=')) return -1;
  if (!isIdent(ts[at])) return -1;
  at++;
  skip();
  if (ts[at]?.[0] === TokenType.CloseSquare) return at;
  if (isDelim(ts[at], '=')) at++;
  else if (['~', '|', '^', '$', '*'].some((c) => isDelim(ts[at], c)) && isDelim(ts[at + 1], '=') && !gap[at + 1]) at += 2;
  else return -1;
  skip();
  if (!isIdent(ts[at]) && ts[at]?.[0] !== TokenType.String) return -1;
  at++;
  skip();
  if (isIdent(ts[at]) && nameOf(ts[at]!) === 'i') {
    at++;
    skip();
  }
  return ts[at]?.[0] === TokenType.CloseSquare ? at : -1;
}

/**
 * The An+B microsyntax (css-syntax-3 §6.2) from token `i`, on tokens, identifiers decoded (round 10, row 9: `\6e` is
 * `n`): the index after it, or -1. `odd`, `even`, an integer, or `An` (an `n`-dimension, `n`, `-n`, `+n`) with an
 * optional `B`: a signed integer, or `+`/`-` then a signless one, whitespace between them; `n-` forms take a signless
 * integer, and `n-<digits>` forms carry `B` themselves. No whitespace between `+` and `n`.
 */
function anPlusBEnd(ts: readonly CSSToken[], gap: readonly boolean[], i: number): number {
  const space = (from: number) => {
    let k = from;
    while (isSpaceToken(ts[k])) k++;
    return k;
  };
  const integer = (t: CSSToken | undefined) => t?.[0] === TokenType.Number && numberOf(t).type === NumberType.Integer;
  const signless = (t: CSSToken | undefined) => integer(t) && numberOf(t).signCharacter === undefined;
  // after `An`: nothing, a signed integer, or `+` or `-` and a signless integer
  const tail = (from: number) => {
    const k = space(from);
    if (integer(ts[k]) && numberOf(ts[k]).signCharacter !== undefined) return k + 1;
    if (isDelim(ts[k], '+') || isDelim(ts[k], '-')) {
      const m = space(k + 1);
      return signless(ts[m]) ? m + 1 : -1;
    }
    return from;
  };
  // after `An-`: a signless integer
  const dashTail = (from: number) => {
    const k = space(from);
    return signless(ts[k]) ? k + 1 : -1;
  };
  const named = (name: string, at: number, dashOk: boolean) => {
    if (name === 'n' || (dashOk && name === '-n')) return tail(at);
    if (name === 'n-' || (dashOk && name === '-n-')) return dashTail(at);
    return /^n-\d+$/.test(name) || (dashOk && /^-n-\d+$/.test(name)) ? at : -1;
  };
  const at = space(i);
  const t = ts[at];
  if (t === undefined) return -1;
  if (isIdent(t)) {
    const name = nameOf(t);
    return name === 'odd' || name === 'even' ? at + 1 : named(name, at + 1, true);
  }
  if (isDelim(t, '+')) return isIdent(ts[at + 1]) && !gap[at + 1] ? named(nameOf(ts[at + 1]!), at + 2, false) : -1;
  if (integer(t)) return at + 1;
  if (t[0] === TokenType.Dimension && numberOf(t).type === NumberType.Integer) return named(asciiLower(String(numberOf(t).unit)), at + 1, false);
  return -1;
}

// A functional pseudo-class's argument that isn't a selector list, from token `from`: the index after its `)`, or, for
// `An+B of <list>`, where the list starts (`of`); null when it isn't one. `:dir(<ident>)` and `:lang(<ident>)` (one
// identifier: Chromium 143 drops a string or a list, PR #16 round 10, row 14), and An+B for the nth ones.
function argumentEnd(ts: readonly CSSToken[], gap: readonly boolean[], from: number, name: string): { end: number } | { of: number } | null {
  let at = from;
  const space = () => {
    while (isSpaceToken(ts[at])) at++;
  };
  if (name === 'dir' || name === 'lang') {
    space();
    if (!isIdent(ts[at])) return null;
    at++;
    space();
    return ts[at]?.[0] === TokenType.CloseParen ? { end: at + 1 } : null;
  }
  const after = anPlusBEnd(ts, gap, at);
  if (after === -1) return null;
  at = after;
  space();
  if (ts[at]?.[0] === TokenType.CloseParen) return { end: at + 1 };
  // `of S`, for :nth-child() and :nth-last-child()
  const of = (name === 'nth-child' || name === 'nth-last-child') && isIdent(ts[at]) && nameOf(ts[at]!) === 'of';
  return of ? { of: at + 1 } : null;
}

/**
 * A selector list being read (validSelector): the whole selector, or a functional pseudo-class's argument, which ends
 * at its `)` (`closes`). `relative`: each complex selector may start with a combinator (a nested rule's, `:has()`'s);
 * `elements`: a pseudo-element may end a compound (the whole selector's only); `compound`: one compound selector alone
 * (`:host()`); `inHas`: under `:has()`, which can't hold another. `at`, where the reading is: `start`, a complex
 * selector is due (the list's start, after a comma); `compound`, inside a compound; `space`, whitespace after one;
 * `combinator`, after a combinator; `element`, after a pseudo-element, which nothing may follow but the complex
 * selector's end. `typed`: a type or universal selector may come next in the compound (only `&` before it).
 */
interface SelectorList {
  closes: boolean;
  relative: boolean;
  elements: boolean;
  compound: boolean;
  inHas: boolean;
  at: 'start' | 'compound' | 'space' | 'combinator' | 'element';
  typed: boolean;
}
const listOf = (over: Partial<SelectorList> & { inHas: boolean }): SelectorList => ({ closes: true, relative: false, elements: false, compound: false, at: 'start', typed: true, ...over });
const complete = (list: SelectorList) => list.at === 'compound' || list.at === 'space' || list.at === 'element';
// A simple selector other than `&` read in a compound: no type may follow it there.
const inCompound = (list: SelectorList) => {
  list.at = 'compound';
  list.typed = false;
};

/**
 * Whether a selector is valid CSS (PR #16 round 8 follow-up; round 9, rows 5 and 6; round 10, rows 2, 9 and 10). A
 * browser drops a rule whose selector isn't, so nothing in it applies, and no motion rule judges it: not an arbitrary
 * variant's, nor a stylesheet block's (with its nested blocks). Valid is a strict Selectors Level 4 subset, read on CSS
 * tokens (selectorTokens: comments produce none, escapes are decoded), in one pass with a stack of its own (no recursion
 * over its nesting):
 * - a list of complex selectors, separated by commas;
 * - the combinators: descendant (whitespace), `>`, `+` and `~`, never two in a row, never trailing, and leading only in
 *   a relative selector (`relative`: a nested rule's; and `:has()`'s argument);
 * - compounds of a type or `*` (an optional namespace; first, or after `&` alone), `&`, `.class`, `#id`, an attribute
 *   selector (attributeEnd), a pseudo-class it knows (PSEUDO_CLASSES) and, last, a pseudo-element it knows
 *   (PSEUDO_ELEMENTS), which nothing may follow;
 * - functional pseudo-classes: `:is()`, `:where()`, `:not()` and `:has()` take selector lists, with no pseudo-element
 *   and no `:has()` under `:has()`; the `:nth-*` ones An+B (anPlusBEnd), and `:nth-child()` and `:nth-last-child()`
 *   `An+B of <list>`; `:dir()` and `:lang()` one identifier (round 10, row 14: Chromium 143 drops a list or a string),
 *   `:host()` one compound.
 * Anything else is outside the subset, so invalid: a string outside an attribute selector or `:lang()`, an unknown
 * pseudo name, a repeated `.`, an empty argument, a parse error, and so on.
 */
export function validSelector(selector: string, relative = false, syntax: SelectorSyntax = 'css'): boolean {
  const read = selectorTokens(selector);
  if (read === null) return false;
  const { ts, gap } = read;
  const lists: SelectorList[] = [listOf({ closes: false, relative, elements: true, inHas: false })];
  let i = 0;
  while (i < ts.length) {
    const list = lists[lists.length - 1]!;
    const t = ts[i]!;
    if (isSpaceToken(t)) {
      if (list.at === 'compound') list.at = 'space';
      i++;
      continue;
    }
    if (t[0] === TokenType.Comma) {
      if (list.compound || !complete(list)) return false;
      list.at = 'start';
      i++;
      continue;
    }
    if (t[0] === TokenType.CloseParen) {
      if (!list.closes || !complete(list)) return false;
      lists.pop();
      const parent = lists[lists.length - 1]!;
      parent.at = 'compound';
      parent.typed = false;
      i++;
      continue;
    }
    if (isDelim(t, '>') || isDelim(t, '+') || isDelim(t, '~')) {
      if (list.compound) return false;
      if (list.at === 'compound' || list.at === 'space' || (list.at === 'start' && list.relative)) list.at = 'combinator';
      else return false;
      i++;
      continue;
    }
    // a simple selector: the first of a compound, or the next in one
    if (list.at === 'element') return false;
    if (list.at === 'space') {
      if (list.compound) return false;
      list.at = 'combinator'; // a descendant combinator
    }
    if (list.at !== 'compound') list.typed = true;
    if (isDelim(t, '&')) {
      // a simple selector, which a type, `*` or `|` may not follow in plain CSS (css-nesting-1; round 10, row 14: `&-x`,
      // `&x`, `&*`); in SCSS and Less a name after it is a suffix, the parent's selector concatenated (`&-x`)
      if (syntax === 'css') inCompound(list);
      else list.at = 'compound';
      i++;
    } else if (isDelim(t, '.')) {
      if (!isIdent(ts[i + 1])) return false;
      inCompound(list);
      i += 2;
    } else if (t[0] === TokenType.Hash) {
      if ((t[4] as { type?: string }).type !== HashType.ID) return false; // `#1a` is no id
      inCompound(list);
      i++;
    } else if (t[0] === TokenType.OpenSquare) {
      const end = attributeEnd(ts, gap, i);
      if (end === -1) return false;
      inCompound(list);
      i = end + 1;
    } else if (t[0] === TokenType.Colon) {
      if (ts[i + 1]?.[0] === TokenType.Colon && gap[i + 1]) return false; // `:` and `:` of a pseudo-element touch
      const element: boolean = ts[i + 1]?.[0] === TokenType.Colon;
      const at = element ? i + 2 : i + 1;
      const n = ts[at];
      if (n === undefined || (n[0] !== TokenType.Ident && n[0] !== TokenType.Function)) return false;
      const name = nameOf(n);
      const functional = n[0] === TokenType.Function;
      if (element || LEGACY_PSEUDO_ELEMENTS.has(name)) {
        if (functional || !list.elements || !PSEUDO_ELEMENTS.has(name)) return false;
        list.at = 'element';
        i = at + 1;
        continue;
      }
      if (!functional) {
        if (!PSEUDO_CLASSES.has(name)) return false;
        inCompound(list);
        i = at + 1;
        continue;
      }
      inCompound(list);
      if (name === 'is' || name === 'where' || name === 'not') lists.push(listOf({ inHas: list.inHas }));
      else if (name === 'has') {
        if (list.inHas) return false;
        lists.push(listOf({ relative: true, inHas: true }));
      } else if (name === 'host') lists.push(listOf({ compound: true, inHas: list.inHas }));
      else if (NTH.has(name) || name === 'dir' || name === 'lang') {
        const argument = argumentEnd(ts, gap, at + 1, name);
        if (argument === null) return false;
        if ('of' in argument) {
          lists.push(listOf({ inHas: list.inHas })); // its `)` closes the pseudo-class
          i = argument.of;
        } else i = argument.end;
        continue;
      } else return false;
      i = at + 1;
    } else {
      const end = list.typed ? typeEnd(ts, gap, i) : -1;
      if (end === -1) return false; // a string, a number, a bracket, `%`, `@`, `{`, `;` …, or a type after another selector
      inCompound(list);
      i = end;
    }
  }
  return lists.length === 1 && complete(lists[0]!);
}

// The `:hover` pseudo-classes a selector holds: `plain`, one inside an even number of `:not(…)`s, none included
// (`:not(:not(:hover))` is hover); `negated`, one inside an odd number, or the parent selector `&` there. One pass (PR #16
// round 7, row 15): the number of open `:not(`s is kept as the parentheses open and close.
function hoverIn(selector: string): { plain: boolean; negated: boolean } {
  // read on the selector's tokens (PR #16 round 10, row 14), as validSelector reads them: escapes decoded, strings and
  // comments never syntax, so `.x\:hover` and `[data-x=":hover"]` hold none, and `:not/**/(` is no `:not(`
  const read = selectorTokens(selector);
  if (read === null) return { plain: false, negated: true };
  const { ts } = read;
  const found = { plain: false, negated: false };
  const parens: boolean[] = []; // for each open parenthesis, whether it opens a :not(
  let nots = 0; // how many of them do
  for (let i = 0; i < ts.length; i++) {
    const t = ts[i]!;
    if (t[0] === TokenType.Colon) {
      if (ts[i + 1]?.[0] === TokenType.Colon) {
        i++; // a pseudo-element: its name is read next, as any other token
        continue;
      }
      const n = ts[i + 1];
      if (n?.[0] === TokenType.Function) {
        const not = nameOf(n) === 'not';
        parens.push(not);
        if (not) nots++;
        i++;
      } else if (isIdent(n)) {
        if (nameOf(n) === 'hover') {
          if (nots % 2 === 0) found.plain = true;
          else found.negated = true;
        }
        i++;
      }
    } else if (t[0] === TokenType.Function || t[0] === TokenType.OpenParen) {
      parens.push(false);
    } else if (t[0] === TokenType.CloseParen) {
      if (parens.pop() === true) nots--;
    } else if (isDelim(t, '&') && nots % 2 === 1) {
      // the parent selector inside :not() negates the parent's hover (PR #16 round 6, row 17)
      found.negated = true;
    }
  }
  return found;
}

// A keyframe timeline range name (scroll-animations-1): one may precede a keyframe's percentage (`entry 0%`).
const TIMELINE_RANGES = new Set(['cover', 'contain', 'entry', 'exit', 'entry-crossing', 'exit-crossing']);
/**
 * Whether a rule inside `@keyframes` (any vendor's) has a valid keyframe selector (PR #16 round 10, row 12), read on CSS
 * tokens end to end: a comma list of `from`, `to`, a `<percentage [0,100]>`, or a `<timeline-range-name> <percentage>`
 * (scroll-animations-1), whose percentage isn't limited (round 11, row 7: Chromium 143 keeps `entry 150%` and
 * `entry -50%`, drops a bare `150%`, probed). Names are decoded and folded (`EN\74RY`); a comment between a range name
 * and its percentage keeps them apart, as whitespace does. Anything else, a style selector among them, is invalid there.
 */
export function validKeyframeSelector(selector: string): boolean {
  const read = selectorTokens(selector);
  if (read === null) return false;
  const { ts } = read;
  const percentage = (t: CSSToken | undefined, bounded = true) =>
    t?.[0] === TokenType.Percentage && (!bounded || (Number(valueOf(t)) >= 0 && Number(valueOf(t)) <= 100));
  let at = 0;
  const space = () => {
    while (isSpaceToken(ts[at])) at++;
  };
  for (;;) {
    space();
    const t = ts[at];
    if (percentage(t)) at++;
    else if (isIdent(t) && (nameOf(t) === 'from' || nameOf(t) === 'to')) at++;
    else if (isIdent(t) && TIMELINE_RANGES.has(nameOf(t))) {
      at++;
      space();
      if (!percentage(ts[at], false)) return false;
      at++;
    } else return false;
    space();
    if (at >= ts.length) return true;
    if (ts[at]![0] !== TokenType.Comma) return false;
    at++;
  }
}

/**
 * An `@scope` prelude read by its whole grammar (PR #16 round 11, row 8): `[ ( <scope-start> ) ]? [ to ( <scope-end> ) ]?`,
 * on CSS tokens, nothing left over, the parentheses matched on tokens (round 10, row 11: a comment's or a string's `)`
 * closes nothing). Each selector list's text, null where it is absent; null for a prelude that isn't one (`to junk`, a
 * second `to`, a list of limits), which Chromium 143 drops with its rules (probed). `to` is one identifier, decoded and
 * folded (Chromium keeps `TO`, `\74o` and `t\6f  (`); `to(` is a function token, so `(.a)to(.c)`, and `t\6f (.c)`, whose
 * escape takes the space, are none. Empty parentheses hold no selector, so the strict subset refuses them.
 */
export function scopePrelude(prelude: string): { start: string | null; end: string | null } | null {
  const { tokens, errors } = cssTokens(prelude);
  if (errors > 0) return null;
  let at = 0;
  const skip = () => {
    while (isSpaceToken(tokens[at]) || isComment(tokens[at])) at++;
  };
  // the selector list in the parentheses opening at `at`, `at` moved past them; null when they don't open there or close
  const list = (): string | null => {
    if (tokens[at]?.[0] !== TokenType.OpenParen) return null;
    const open = tokens[at]!;
    let depth = 0;
    for (; at < tokens.length; at++) {
      const t = tokens[at]!;
      if (opens(t)) depth++;
      else if (t[0] === TokenType.CloseParen && --depth === 0) {
        at++;
        return prelude.slice(open[3] + 1, t[2]);
      }
    }
    return null;
  };
  skip();
  let start: string | null = null;
  if (tokens[at]?.[0] === TokenType.OpenParen) {
    start = list();
    if (start === null) return null;
    skip();
  }
  let end: string | null = null;
  const to = tokens[at];
  if (to !== undefined && to[0] === TokenType.Ident && nameOf(to) === 'to') {
    at++;
    skip();
    end = list();
    if (end === null) return null;
    skip();
  }
  return at === tokens.length ? { start, end } : null;
}

/** The postcss node fields the motion guard reads of a block's ancestors. */
export interface EnclosingNode {
  type: string;
  parent?: EnclosingNode | undefined;
  selector?: string;
  name?: string;
  params?: string;
  raws?: { afterName?: string };
  source?: { lang?: string; input?: { file?: string } } | undefined; // a root's: its dialect (dialectOf)
  variable?: boolean; // postcss-less's: a Less variable or detached ruleset definition (`@media: { … }`)
}
// A stylesheet's dialect (PR #16 round 10, row 14; round 12, row 3), from postcss-html's `lang` for a markup block or the file's extension: SCSS (`.scss`, `.sass`),
// Less, or plain CSS. Its selector syntax is a preprocessor's for either preprocessor (`&-x` is a suffix in both).
export type Dialect = 'css' | 'scss' | 'less';
function dialectOf(root: EnclosingNode): Dialect {
  // postcss-html gives a block's `lang` lower-cased (`lang="SCSS"` is `scss`: round 14, row 4, the review's Z23)
  const lang = root.source?.lang ?? /\.(scss|sass|less)$/i.exec(root.source?.input?.file ?? '')?.[1]?.toLowerCase();
  return lang === 'scss' || lang === 'sass' ? 'scss' : lang === 'less' ? 'less' : 'css';
}
const syntaxOfDialect = (d: Dialect): SelectorSyntax => (d === 'css' ? 'css' : 'preprocessor');

/**
 * Where a block or class stands for the motion rules (PR #16 rounds 4 to 7), read through one guard from its enclosing
 * rules and at-rules and, for a class, its variants. `judged` is the one verdict every motion rule reads (round 7, row 5):
 * false, so no rule judges the block or class, when
 * - a variant or a `@variant` is neither a hover variant nor an allowed condition (variantKind);
 * - something may negate a hover: `:hover` or `&` inside `:not(…)`, an interpolated selector, a negated arbitrary
 *   variant, so a stack like `hover:[&:not(:hover)]` that can never match is skipped too;
 * - a selector isn't valid CSS (validSelector), so a browser drops the block (PR #16 round 8 follow-up);
 * - the block sits in `@starting-style` or under `@at-root (with|without: …)`.
 * A judged guard says where it stands: `hovered`, an entry or variant holds a hover (`web/hover-scale` reads it);
 * `keyframes`, inside `@keyframes`.
 */
export interface MotionGuard {
  judged: boolean;
  hovered: boolean;
  keyframes: boolean;
}
export const OPEN_GUARD: MotionGuard = { judged: true, hovered: false, keyframes: false };
/** Whether a guard gives a hover context: judged and hovered. */
export const isHovered = (g: MotionGuard): boolean => g.judged && g.hovered;

// The guard as it is read, the selector's own flags apart: `@at-root <selector>` replaces the enclosing selectors, keeping
// the enclosing at-rules. A negation is folded into `judged` only at the end (guardOfState), since `@at-root` drops the
// selectors' one. `nested`: inside a style rule or an `@scope` block, where a rule's selector is a relative one, which may
// start with a combinator (PR #16 round 9, row 5). `syntax`: the stylesheet's (round 10, row 14), from its root.
export interface GuardState {
  judged: boolean;
  keyframes: boolean;
  nested: boolean;
  syntax: SelectorSyntax;
  dialect: Dialect; // the stylesheet's (round 12, row 3): which preprocessor's own at-rules it has, if any
  at: { hovered: boolean; negated: boolean };
  sel: { hovered: boolean; negated: boolean };
  atRoot?: boolean; // in a bare `@at-root`, before its first style rule, which starts from the root unless it holds `&`
}
const OPEN_STATE: GuardState = { judged: true, keyframes: false, nested: false, syntax: 'css', dialect: 'css', at: { hovered: false, negated: false }, sel: { hovered: false, negated: false } };
const guardOfState = (g: GuardState): MotionGuard => ({
  judged: g.judged && !g.at.negated && !g.sel.negated,
  keyframes: g.keyframes,
  hovered: g.at.hovered || g.sel.hovered,
});

// an at-rule's name decoded (`name`) and as written (`raw`), and postcss-less's `variable` flag on it (round 14, rows 2
// and 3). Its `mixin` flag is never on an ancestor (round 15, row 6): postcss-less 6.0.0 gives a mixin call no block, in
// every form it parses (a detached ruleset argument is its params), so preprocessorMixed alone reads it.
type Entry = { kind: 'rule'; selector: string } | { kind: 'atrule'; name: string; params: string; raw?: string; variable?: boolean };

function withSelector(flags: { hovered: boolean; negated: boolean }, selector: string, relative = false, syntax: SelectorSyntax = 'css', keyframes = false): { hovered: boolean; negated: boolean } {
  if (/#\{|@\{/.test(selector)) return { hovered: flags.hovered, negated: true }; // a preprocessor's interpolation
  // a keyframe's selector has its own grammar (round 10, row 12), and holds no hover
  if (keyframes) return validKeyframeSelector(selector) ? flags : { hovered: flags.hovered, negated: true };
  // a selector a browser drops, with the block and its nested ones: no hover context, and no rule judges them (PR #16
  // round 8 follow-up)
  if (!validSelector(selector, relative, syntax)) return { hovered: flags.hovered, negated: true };
  const found = hoverIn(selector);
  return { hovered: flags.hovered || found.plain, negated: flags.negated || found.negated };
}

// Whether a selector holds the nesting selector `&` as syntax, read on its tokens: a string's `&` or an escaped one is none.
function holdsNesting(selector: string): boolean {
  const read = selectorTokens(selector);
  return read === null || read.ts.some((t) => isDelim(t, '&'));
}

function step(state: GuardState, entry: Entry): GuardState {
  if (entry.kind === 'rule') {
    // a bare `@at-root`'s style rule starts from the root, unless its `&` stands for the parent's chain (round 14, row 7)
    const from = state.atRoot === true && !holdsNesting(entry.selector) ? { hovered: false, negated: false } : state.sel;
    return { ...state, atRoot: false, nested: true, sel: withSelector(from, entry.selector, state.nested, state.syntax, state.keyframes) };
  }
  // a CSS at-rule is matched ASCII case-insensitively (`@MEDIA`); a preprocessor's or Tailwind's directive by its exact,
  // decoded name, as Sass, Less and Tailwind match them (PR #16 round 13, row 4, each compiler probed: `@AT-ROOT`,
  // `@INCLUDE`, `@UTILITY` and `@VARIANT` pass through as unknown at-rules, while Sass reads an escaped `@\61t-root`)
  const name = asciiLower(entry.name);
  const directive = entry.name;
  const raw = entry.raw ?? entry.name;
  const params = entry.params.trim();
  // postcss-less's own flag before any name (round 14, row 2): a detached ruleset (`@media: { … }`) is emitted where it
  // is called; and Less mangles an escaped at-keyword (`@m\65 dia` becomes `@m \65 dia`), so one is unknown there (row 3)
  if (entry.variable === true) return { ...state, judged: false };
  if (state.dialect === 'less' && raw.includes('\\')) return { ...state, judged: false };
  if (raw === 'variant') {
    const kind = variantKind(cssIdentName(params));
    if (kind === 'other') return { ...state, judged: false };
    return { ...state, at: { hovered: state.at.hovered || kind === 'hover', negated: state.at.negated || kind === 'negated' } };
  }
  if (name === 'scope') {
    // an invalid prelude, or a start or limit outside the strict subset, drops the rule with every block in it (round 11,
    // row 8): a limit may be relative (`to (> .c)`, kept by Chromium 143), a start may not, and withSelector refuses an
    // invalid start as it refuses any selector. The limit excludes what it matches, as a :not() does, so its hover is left
    // out.
    const prelude = scopePrelude(params);
    if (prelude === null || (prelude.end !== null && !validSelector(prelude.end, true, state.syntax))) return { ...state, judged: false };
    if (prelude.start === null) return { ...state, nested: true };
    const found = withSelector({ hovered: false, negated: false }, prelude.start, false, state.syntax);
    return { ...state, nested: true, at: { hovered: state.at.hovered || found.hovered, negated: state.at.negated || found.negated } };
  }
  if (directive === 'at-root' && state.dialect === 'scss') {
    // SCSS's (round 12, row 3: in plain CSS, a `<style>` block and Less, which passes it through as written, it is an
    // unknown at-rule, so nothing in it is judged)
    if (params.startsWith('(')) return { ...state, judged: false }; // `(with: …)`, `(without: …)`: the at-rules it keeps decide
    // Sass resolves its selector as a nested rule's (round 14, row 7, the installed sass probed): one holding `&` keeps the
    // parent's whole chain in its place, with its hover and negation (`.a:not(:hover) { @at-root &:hover { … } }` is
    // `.a:not(:hover):hover`, `.a:hover { @at-root & { … } }` is `.a:hover`), one without starts from the root (`.b`); a
    // bare `@at-root` leaves that to each style rule in it (step's rule case), a bare one in a bare one too. One with a
    // selector in a bare one takes its place (round 15, row 3: `.a:hover { @at-root { @at-root & { .b { … } } } }` is
    // `.a:hover .b`): its selector is resolved, and the rules in it nest in it, so nothing is pending any more
    if (params === '') return { ...state, atRoot: true };
    return { ...state, atRoot: false, sel: withSelector(holdsNesting(params) ? state.sel : { hovered: false, negated: false }, params, false, state.syntax) };
  }
  if (KEYFRAMES_AT_RULES.has(name)) return { ...state, keyframes: true };
  if (CONDITION_AT_RULES.has(name)) return state;
  if (name === 'layer') return layerBlock(params) ? state : { ...state, judged: false };
  // a Tailwind source's own at-rules, which Tailwind compiles (its `@utility` is a class, its `@theme` keyframes are
  // emitted), and a preprocessor's, which its compiler reads (a `@mixin` is judged; `@include`, mixin calls and control
  // flow are second places, which mixedBlock skips)
  if (TAILWIND_AT_RULES.has(raw)) return state; // Tailwind matches the name as written: `@ut\69lity` is unknown (round 14, row 3)
  if (state.dialect === 'scss' && SCSS_AT_RULES.has(directive)) return state;
  if (state.dialect === 'less' && LESS_AT_RULES.has(directive)) return state;
  // any other at-rule (`@foo`, a vendor's, a forged `@\u212Aeyframes`, `@font-face`, `@page`, `@document`) a browser drops
  // with its block, or never applies a rule in: nothing in it is judged (PR #16 round 11 follow-up; Chromium 143, probed), and so is
  // `@starting-style`, which only sets the before-change style (css-transitions-2): a transition there never runs. A
  // preprocessor passes an at-rule it doesn't know through, so the browser drops it there too.
  return { ...state, judged: false };
}

// The at-rules a style rule stands in as a browser applies it (PR #16 round 11 follow-up, Chromium 143, probed): the grouping
// conditions, `@layer` in block form (layerBlock), `@scope` (scopePrelude); `@keyframes` and Chromium's one vendor form
// on their own path. Names are matched decoded and folded (`@m\65 dia`, `@KEYFRAMES`), as Chromium matches them.
const CONDITION_AT_RULES = new Set(['media', 'supports', 'container']);
const KEYFRAMES_AT_RULES = new Set(['keyframes', '-webkit-keyframes']);
// Tailwind 4's at-rules with a block: compiled before a browser sees them (`@variant` is read above)
const TAILWIND_AT_RULES = new Set(['utility', 'theme', 'custom-variant']);
// Each preprocessor's own at-rules (`@at-root` is read above). Less has none of SCSS's: it passes `@if`, `@mixin`,
// `@include` and `@at-root` through as written (less 4, probed), so the browser drops them there (round 12, row 3).
// A block whose emission or placement another place decides falls through to the unjudged at-rules below (round 12, row 7,
// the certain-only rule): an `@include` content block (the mixin puts it where `@content` stands, if at all), SCSS
// `@if`, `@else`, `@each`, `@for` and `@while`, and a Less detached ruleset (`@r: { … }`, emitted where it is called), so
// none of them is listed. The rendered stage judges what is emitted.
const SCSS_AT_RULES = new Set(['mixin', 'content', 'function', 'return', 'use', 'forward', 'import', 'extend', 'debug', 'warn', 'error']);
const LESS_AT_RULES = new Set(['import', 'plugin']);
/**
 * Whether an `@layer` prelude is a block's (PR #16 round 11 follow-up; round 12, row 4): no name, or one layer name, its parts joined by `.` with
 * nothing between them (`a.b`). Chromium 143 drops a block after a list (`a, b`) or two names (`a b`), probed.
 */
function layerBlock(params: string): boolean {
  const read = cssTokens(params);
  if (read.errors > 0) return false;
  // a comment produces no token (round 12, row 4: `a/**/.b` is `a.b`); whitespace stays, so `a .b` is two names
  const tokens = read.tokens.filter((t) => !isComment(t));
  let from = 0;
  let to = tokens.length;
  while (from < to && (isSpaceToken(tokens[from]) || isComment(tokens[from]))) from++;
  while (to > from && (isSpaceToken(tokens[to - 1]) || isComment(tokens[to - 1]))) to--;
  if ((to - from) % 2 === 0) return to === from; // an anonymous layer, or a name that ends in `.`
  for (let i = from; i < to; i++) if ((i - from) % 2 === 0 ? !isIdent(tokens[i]) : !isDelim(tokens[i], '.')) return false;
  return true;
}

/** Each node's guard state as one reading keeps them (guardOfNode): a stylesheet's, or a file's @apply blocks'. */
export type GuardMemo = WeakMap<object, GuardState>;
/**
 * The guard of everything a node holds: its enclosing rules and at-rules and its own, each node's read once and kept in
 * `memo` (PR #16 round 6, row 15), with no recursion over the nesting depth. The memo is one reading's (a stylesheet's,
 * a file's @apply blocks'), never kept between readings.
 */
export function guardOfNode(node: EnclosingNode | undefined, memo: GuardMemo = new WeakMap()): MotionGuard {
  return guardOfState(stateOfNode(node, memo));
}
function stateOfNode(node: EnclosingNode | undefined, guards: GuardMemo): GuardState {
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
    if (n.type === 'root') {
      const dialect = dialectOf(n);
      state = { ...state, dialect, syntax: syntaxOfDialect(dialect) };
    }
    else if (n.type === 'rule') state = step(state, { kind: 'rule', selector: n.selector ?? '' });
    else if (n.type === 'atrule') {
      const { name, params } = cssAtRule(n.name ?? '', n.params ?? '', n.raws?.afterName);
      // the at-keyword as written: postcss stops a name at an escape, which cssAtRule rejoins from the params
      const written = n.name ?? '';
      const raw = n.raws?.afterName === '' && (n.params ?? '').startsWith('\\') ? written + (n.params ?? '').slice(0, cssIdentEnd(n.params ?? '', 0)) : written;
      state = step(state, { kind: 'atrule', name, params, raw, variable: n.variable === true });
    }
    guards.set(n, state);
  }
  return state;
}

/** The guard of a chain of enclosing rules and at-rules as text, outermost first (`@media …` for an at-rule). */
export function guardOfChain(chain: readonly string[], dialect: Dialect = 'css'): MotionGuard {
  // the chain's stylesheet dialect (round 12, row 3): `@at-root` and a preprocessor's own at-rules are its alone
  let state: GuardState = { ...OPEN_STATE, dialect, syntax: syntaxOfDialect(dialect) };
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
    // a stack holding anything else, or a negated hover, is skipped by every motion rule (PR #16 round 7, row 5)
    if (kind === 'other' || kind === 'negated') return { ...guard, judged: false };
    if (kind === 'hover') guard = { ...guard, hovered: true };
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

// The pseudo-elements CSS still accepts with one colon (Selectors 4): `&:before` is no state of `&` (PR #16 round 7, row 11).
const LEGACY_PSEUDO_ELEMENTS = new Set(['before', 'after', 'first-line', 'first-letter']);
// Whether an arbitrary variant's selector is a compound on `&` itself (PR #16 rounds 6 to 8, rows 12, 11 and 7): it starts
// with `&`, holds no pseudo-element (`::x`, or one of the legacy single-colon ones) and no combinator outside parentheses,
// so it styles this element under a condition. Read on CSS tokens (PR #16 round 10): strings, escapes, comments and
// attribute selectors are never syntax (`[data-x=':before']`, `[data-x='(']`).
function onSelf(selector: string): boolean {
  const read = selectorTokens(selector);
  if (read === null || !isDelim(read.ts[0], '&')) return false;
  let depth = 0;
  for (let i = 0; i < read.ts.length; i++) {
    const t = read.ts[i]!;
    if (opens(t)) depth++;
    else if (t[0] === TokenType.CloseParen) depth = Math.max(0, depth - 1);
    else if (t[0] === TokenType.OpenSquare) {
      for (i++; i < read.ts.length && read.ts[i]![0] !== TokenType.CloseSquare; i++); // its content is never syntax
    } else if (t[0] === TokenType.Colon) {
      const n = read.ts[i + 1];
      if (n?.[0] === TokenType.Colon) return false;
      if (n !== undefined && (isIdent(n) || n[0] === TokenType.Function) && LEGACY_PSEUDO_ELEMENTS.has(nameOf(n))) return false;
    } else if (depth === 0 && (isSpaceToken(t) || isDelim(t, '>') || isDelim(t, '+') || isDelim(t, '~') || t[0] === TokenType.Comma)) return false;
  }
  return true;
}
// The arbitrary at-rule variants that only add a condition (PR #16 rounds 6 and 7, row 12): any other (`[@starting-style]`)
// isn't allowed.
const CONDITION_AT_RULE = /^@(?:media|supports|container)(?![\w-])/i;

/**
 * What a variant, as written, does to the motion rules (PR #16 rounds 5 to 7, rows 7, 8, 12, 14 and 18; round 7, rows 11,
 * 12 and 15):
 * - `hover`: a built-in hover variant, or an arbitrary one on `&` whose selector holds `:hover` outside `:not(…)`;
 * - `negated`: an arbitrary one on `&` with `:hover` or `&` inside `:not(…)`;
 * - `condition`: a built-in variant that only adds a media, container, colour-scheme or direction condition (and
 *   `not-<v>` of one, however many `not-`s, read in one pass), an arbitrary `[@media…]`, `[@supports…]` or
 *   `[@container…]`, or an arbitrary compound on `&` with no hover (`[&.active]`);
 * - `other`: anything else (`not-hover`, `focus`, `has-*`, a child or pseudo-element variant, a custom or package one,
 *   an arbitrary selector with a combinator or that isn't valid CSS (validSelector), another arbitrary at-rule): the
 *   source can't prove the state it gives, so no motion rule judges it.
 */
export function variantKind(name: string, breakpoints: ReadonlySet<string> = DEFAULT_BREAKPOINTS): 'hover' | 'negated' | 'condition' | 'other' {
  let at = 0;
  while (name.startsWith('not-', at)) at += 4;
  if (at === 0) return plainKind(name, breakpoints);
  const inner = name.slice(at);
  return !HOVER_VARIANT.test(inner) && !inner.startsWith('[') && plainKind(inner, breakpoints) === 'condition' ? 'condition' : 'other';
}
// variantKind of a variant that isn't `not-<v>`.
function plainKind(name: string, breakpoints: ReadonlySet<string>): 'hover' | 'negated' | 'condition' | 'other' {
  if (HOVER_VARIANT.test(name)) return 'hover';
  if (CONDITION_VARIANTS.has(name) || name.startsWith('@') || /^supports-./.test(name)) return 'condition';
  const point = /^(?:min-|max-)?(.+)$/.exec(name)![1]!;
  if (breakpoints.has(point) || /^(?:min|max)-\[[^\]]+\]$/.test(name)) return 'condition';
  if (name.startsWith('[') && name.endsWith(']')) {
    const inner = name.slice(1, -1).replace(/_/g, ' ').trim();
    if (inner.startsWith('@')) return CONDITION_AT_RULE.test(inner) ? 'condition' : 'other';
    // a selector that isn't valid CSS: the browser drops the rule, so it gives no state (PR #16 round 8 follow-up)
    if (!validSelector(inner) || !onSelf(inner)) return 'other';
    const found = hoverIn(inner);
    if (found.negated) return 'negated';
    return found.plain ? 'hover' : 'condition';
  }
  return 'other';
}

/** Whether a chain of enclosing rules and at-rules, as text, gives a hover context (guardOfChain, isHovered). */
export const hoverContext = (chain: readonly string[], dialect: Dialect = 'css'): boolean => isHovered(guardOfChain(chain, dialect));
