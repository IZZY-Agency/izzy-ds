// Closed-token-set value checking (Plan 4 Task 3): given a CSS property and value, report what is not a registry token.
import valueParser from 'postcss-value-parser';
import type { RegistryToken } from '../../../core/registry.js';
import { ALLOWED, groupsOf, type Group } from './constrained.js';
import { cssIdentEnd, cssIdentName, cssValueText } from './css-ident.js';
import { asciiLower } from './css-tokens.js';

export type ViolationKind =
  | 'raw-value'
  | 'unknown-var'
  | 'raw-fallback'
  | 'raw-custom-property'
  | 'token-redeclared'
  | 'dynamic-value'
  | 'unknown-variable' // a preprocessor variable with no definition in the run
  | 'raw-variable' // a preprocessor variable with a definition that isn't registry-clean
  | 'raw-preprocessor-variable' // a preprocessor variable definition holding a raw value
  | 'raw-argument' // a raw argument to a mixin or a preprocessor function
  | 'dynamic-property'; // an interpolated property name with no literal stem, holding a value that isn't clean
export interface Violation {
  kind: ViolationKind;
  text: string;
  message: string;
}
/**
 * What a custom property or preprocessor variable feeds: a constrained group it is used in, `<group>:math` when that use
 * is a math function's operand (a unitless number is a factor there), and `unknown` for a property whose name is
 * interpolated with no literal stem (`#{$p}`), where izzy-ds can't tell the group.
 */
export type FeedKey = Group | `${Group}:math` | 'unknown';
/** Each custom property and preprocessor variable used in a constrained property, with what it feeds there. */
export type Feeds = ReadonlyMap<string, ReadonlySet<FeedKey>>;

export interface ValueScope {
  index: Map<string, RegistryToken>; // indexRegistry + Tailwind theme names from themes.json
  prefix: string; // the registry's prefix, which messages name (var(--<prefix>-<token>))
  // custom properties declared in this file -> value; several declarations: a use is accepted when any one is
  locals: ReadonlyMap<string, string | readonly string[]>;
  feeds: Feeds; // custom properties and preprocessor variables used in constrained properties anywhere in the scanned set
  // SCSS `$x` and Less `@x` definitions seen across the run, by bare name -> their values; absent: none
  variables?: ReadonlyMap<string, readonly string[]>;
  // 'skip' when `variables` holds only the open file's definitions (an editor): a variable it doesn't define is unknown,
  // not reported. Default 'report' (izzy-ds check, with the run's definitions).
  unknownVariables?: 'report' | 'skip';
  localVariables?: ReadonlySet<string>; // bound by the enclosing mixin, function or loop: never judged (localVariablesOf)
  functions?: ReadonlySet<string>; // SCSS functions the run defines: their arguments are judged as a mixin's
}
type RawKind = 'color' | 'length' | 'duration' | 'font' | 'shadow' | 'easing';

// CSS Color 4 named colours, except `currentcolor` and `transparent` (allowed keywords).
const NAMED_COLORS = new Set(
  (
    'aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood ' +
    'cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray ' +
    'darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen ' +
    'darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue ' +
    'firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew ' +
    'hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan ' +
    'lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray ' +
    'lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue ' +
    'mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred ' +
    'midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid ' +
    'palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple ' +
    'rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue ' +
    'slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white ' +
    'whitesmoke yellow yellowgreen'
  ).split(' '),
);
const COLOR_FUNCTIONS = new Set(['rgb', 'rgba', 'hsl', 'hsla', 'hwb', 'lab', 'lch', 'oklab', 'oklch', 'color', 'color-mix']);
const MATH_FUNCTIONS = new Set(['calc', 'min', 'max', 'clamp', 'abs', 'sign', 'round', 'mod', 'rem', 'sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'atan2', 'pow', 'sqrt', 'hypot', 'log', 'exp',
  // SCSS's global math functions and Less's math functions: their unitless operands are factors, not raw values.
  'percentage', 'ceil', 'floor', 'div', 'pi']);
// SCSS built-in modules (`@use 'sass:math'`): their members are built-ins, not user functions. `math.*` is math.
const SASS_MODULES = /^(?:math|list|map|string|color|meta|selector)\./i;
const isMath = (name: string) => MATH_FUNCTIONS.has(name.replace(/^-(webkit|moz)-/, '')) || /^math\./i.test(name);
const EASING_KEYWORDS = new Set(['ease', 'ease-in', 'ease-out', 'ease-in-out', 'linear', 'step-start', 'step-end']);
const EASING_FUNCTIONS = new Set(['cubic-bezier', 'steps', 'linear']);
const FONT_GENERICS = new Set(['serif', 'sans-serif', 'monospace', 'cursive', 'fantasy', 'system-ui', 'ui-serif', 'ui-sans-serif', 'ui-monospace', 'ui-rounded', 'emoji', 'math', 'fangsong']);
const TIME_UNITS = new Set(['s', 'ms']);
const LENGTH_UNITS = new Set([
  'px', 'em', 'rem', 'ex', 'rex', 'ch', 'rch', 'cap', 'rcap', 'ic', 'ric', 'lh', 'rlh', 'vw', 'vh', 'vi', 'vb', 'vmin', 'vmax',
  'svw', 'svh', 'svi', 'svb', 'svmin', 'svmax', 'lvw', 'lvh', 'lvi', 'lvb', 'lvmin', 'lvmax', 'dvw', 'dvh', 'dvi', 'dvb', 'dvmin', 'dvmax',
  'cqw', 'cqh', 'cqi', 'cqb', 'cqmin', 'cqmax', 'cm', 'mm', 'q', 'in', 'pt', 'pc', '%',
]);
const HEX = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

// What the atom is, ignoring the property it sits in. `text` is as written, for messages; `name` is a keyword or an
// easing function (`cubic-bezier(`) as the browser reads it, decoded and lower-cased, for comparisons.
type Atom =
  | { type: 'color'; text: string }
  | { type: 'length'; text: string; unit: string; zero: boolean }
  | { type: 'time'; text: string; zero: boolean }
  | { type: 'number'; text: string; zero: boolean }
  | { type: 'easing'; text: string; name: string }
  | { type: 'string'; text: string }
  | { type: 'font-generic'; text: string }
  | { type: 'ident'; text: string; name: string };

// `word` is one token of cssValueText's (its escapes in six-digit form), `text` the same word as written. A hash, a
// keyword and a unit are compared decoded (cssIdentName); a number's digits are only ever literal, as the tokenizer
// reads them (`\31 3px` is the identifier "13px", not a length). Decoding never changes a token's kind: only a word that
// starts with a literal `#` is a hash token, so `#\66 00` is the colour #f00, and `\23 f00` the identifier `#f00`.
function classifyWord(word: string, text: string): Atom {
  const name = cssIdentName(word);
  const lower = asciiLower(name);
  if (word.startsWith('#') && HEX.test(name)) return { type: 'color', text };
  if (NAMED_COLORS.has(lower)) return { type: 'color', text };
  const u = valueParser.unit(word);
  if (u) {
    const zero = Number(u.number) === 0;
    const unit = asciiLower(cssIdentName(u.unit));
    if (unit === '') return { type: 'number', text, zero };
    if (TIME_UNITS.has(unit)) return { type: 'time', text, zero };
    if (LENGTH_UNITS.has(unit)) return { type: 'length', text, unit, zero };
    return { type: 'number', text, zero: false }; // angle, flex, resolution: never a raw length or time
  }
  if (EASING_KEYWORDS.has(lower)) return { type: 'easing', text, name: lower };
  if (FONT_GENERICS.has(lower)) return { type: 'font-generic', text };
  return { type: 'ident', text, name: lower };
}

interface Ctx {
  inMath: boolean;
  inFallback: boolean;
  calls: readonly string[]; // the enclosing function names, outermost first
  // text standing for a run-time part of a template (a `${…}` hole); absent from the template's own source, so only a
  // hole contains it. A word, string or var() name that contains it is dynamic: reported by its site, never judged here.
  hole?: string | undefined;
  written: (start: number, end: number) => string; // a span of the parsed text as the value wrote it (cssValueText)
}

interface Found {
  atom: Atom;
  text: string;
  start: number; // where `text` starts in the value as read (after unwrapInterpolation), for rawParts
  inFallback: boolean;
  inMath: boolean;
  calls: readonly string[];
}
interface VarRef {
  name: string;
  inFallback: boolean;
  inMath: boolean; // an operand of a math function: its definitions are judged as one
}
interface PreprocessorRef {
  name: string; // the bare name definitions are keyed by: `$x`, `@x` (`@@x` is Less's dynamic lookup)
  written: string; // as written, with a module namespace (`bootstrap.$spacer`)
  inFallback: boolean;
  inMath: boolean; // an operand of a math function: its definitions are judged as one (`math.div(1, $columns)`)
}

// SCSS `$x` / `module.$x` and Less `@x` / `@@x`, alone in a value word (with a sign), or several in one (`$a+$b`).
const SCSS_REF = /^[-+]?((?:[A-Za-z_][\w-]*\.)?\$[A-Za-z_][\w-]*)$/;
const LESS_REF = /^[-+]?(@@?[A-Za-z_][\w-]*)$/;
const ANY_REF = /(?:[A-Za-z_][\w-]*\.)?\$[A-Za-z_][\w-]*|@@?[A-Za-z_][\w-]*/g;
const bareName = (written: string) => written.slice(Math.max(0, written.indexOf('$')));

function preprocessorRefs(word: string): { name: string; written: string }[] | null {
  const one = SCSS_REF.exec(word)?.[1] ?? LESS_REF.exec(word)?.[1];
  const written = one !== undefined ? [one] : /[$@]/.test(word) ? [...word.matchAll(ANY_REF)].map((m) => m[0]) : [];
  return written.length === 0 ? null : written.map((w) => ({ name: bareName(w), written: w }));
}

// List and map lookups: past their first argument come indexes and keys.
const LOOKUPS = new Set(['nth', 'list.nth', 'extract', 'map-get', 'map.get', 'map-has-key', 'map.has-key']);

// The children of a call or a parenthesised group that hold values. A word or string followed by `:` is a map key or a
// keyword name, never a value; past the first argument of a lookup, an index or key (a unitless integer, a bare or
// quoted string) isn't one either.
// Exported for its step-count test. Linear: one backward pass finds each node's next non-space node (PR #44 review 1, S03).
export function valueNodes(fn: valueParser.FunctionNode, name: string): valueParser.Node[] {
  const nodes = fn.nodes;
  const keys: boolean[] = new Array<boolean>(nodes.length).fill(false);
  let next: valueParser.Node | undefined;
  for (let i = nodes.length - 1; i >= 0; i--) {
    keys[i] = next?.type === 'div' && next.value === ':';
    const n = nodes[i]!;
    if (n.type !== 'space') next = n;
  }
  const lookup = LOOKUPS.has(name);
  let argument = 0;
  return nodes.filter((n, i) => {
    if (n.type === 'div' && n.value === ',') argument++;
    if ((n.type === 'word' || n.type === 'string') && keys[i]) return false;
    return !(lookup && argument > 0 && (n.type === 'string' || (n.type === 'word' && /^(?:-?\d+|[A-Za-z_][\w-]*)$/.test(n.value))));
  });
}

// The custom property a var() names, from its first word on: read as the CSS tokenizer reads an identifier (in
// cssValueText's text a hex escape's following space is gone: `var(--bod\79 x)` names `--bodyx`), and decoded.
function varName(nodes: valueParser.Node[]): string {
  const text = valueParser.stringify(nodes);
  const end = cssIdentEnd(text, 0);
  return end === 0 ? (nodes[0] as valueParser.WordNode).value : cssIdentName(text.slice(0, end));
}

// A word's start in the parsed text: postcss-value-parser's own sourceIndex is off for an operator inside calc().
const startOf = (n: valueParser.Node) => (n.type === 'word' ? n.sourceEndIndex - n.value.length : n.sourceIndex);

// A word split as the CSS tokenizer splits it: `*` is a delim wherever it stands (postcss-value-parser splits it off
// only inside calc()), and an operator (`*`, `/`, `+`, `-` alone) is never a value. A six-digit escape holds no `*`.
function wordParts(word: valueParser.WordNode): { word: string; start: number }[] {
  const parts: { word: string; start: number }[] = [];
  let start = startOf(word);
  for (const part of word.value.split('*')) {
    if (part !== '' && !/^[-+/]$/.test(part)) parts.push({ word: part, start });
    start += part.length + 1;
  }
  return parts;
}

// Every atom, var() reference and preprocessor variable reference in a value, recursing into function arguments and
// var() fallbacks. Known sub-trees (a colour function, an easing function) are one atom. Nodes come from cssValueText's
// text: every name is compared decoded, and every text a finding shows is as written.
function scan(nodes: valueParser.Node[], ctx: Ctx, atoms: Found[], vars: VarRef[], pvars: PreprocessorRef[]): void {
  const dynamic = (text: string) => ctx.hole !== undefined && text.includes(ctx.hole);
  // a parsed offset back in the value: written() maps a span of the parsed text to the value's own text
  const found = (atom: Atom, text: string, at: number): Found => ({
    atom, text, start: ctx.written(0, at).length, inFallback: ctx.inFallback, inMath: ctx.inMath, calls: ctx.calls,
  });
  const written = (n: valueParser.Node) => ctx.written(startOf(n), n.sourceEndIndex);
  for (const node of nodes) {
    if (node.type === 'word') {
      for (const part of wordParts(node)) {
        const text = ctx.written(part.start, part.start + part.word.length);
        if (dynamic(text)) continue;
        const refs = preprocessorRefs(part.word);
        if (refs !== null) for (const r of refs) pvars.push({ ...r, inFallback: ctx.inFallback, inMath: ctx.inMath });
        else atoms.push(found(classifyWord(part.word, text), text, part.start));
      }
    } else if (node.type === 'string') {
      const text = written(node);
      if (!dynamic(text)) atoms.push(found({ type: 'string', text }, text, startOf(node)));
    } else if (node.type === 'function') {
      const fn = cssIdentName(node.value);
      const name = asciiLower(fn);
      const text = written(node);
      const comma = node.nodes.findIndex((n) => n.type === 'div' && n.value === ',');
      if (name === 'var') {
        const at = node.nodes.findIndex((n) => n.type === 'word');
        const name = at === -1 ? null : varName(node.nodes.slice(at));
        if (name !== null && !dynamic(written(node.nodes[at]!))) vars.push({ name, inFallback: ctx.inFallback, inMath: ctx.inMath });
        if (comma >= 0) scan(node.nodes.slice(comma + 1), { ...ctx, inFallback: true }, atoms, vars, pvars);
      } else if (COLOR_FUNCTIONS.has(name)) {
        if (!dynamic(text)) atoms.push(found({ type: 'color', text }, text, startOf(node)));
      } else if (EASING_FUNCTIONS.has(name)) {
        if (!dynamic(text)) atoms.push(found({ type: 'easing', text, name: `${name}(` }, text, startOf(node)));
      } else if (name === 'env' || name === 'attr') {
        // the platform reference (an environment variable, an attribute and its type) is the platform's; a fallback
        // after it is a value like any var() fallback
        if (comma >= 0) scan(node.nodes.slice(comma + 1), { ...ctx, inFallback: true }, atoms, vars, pvars);
      } else if (name === 'url') {
        // an asset reference: not a design value
      } else {
        const inMath = ctx.inMath || isMath(name);
        scan(valueNodes(node, name), { ...ctx, inMath, calls: [...ctx.calls, fn] }, atoms, vars, pvars);
      }
    }
  }
}

// Preprocessor expressions read as a parenthesised group: SCSS `#{expr}` and Less `~"expr"` escapes; Less `@{x}` is `@x`.
function unwrapInterpolation(value: string): string {
  let text = value.replace(/~(["'])((?:\\.|(?!\1)[^\\])*)\1/g, '($2)').replace(/@\{([A-Za-z_][\w-]*)\}/g, '@$1');
  for (let at = text.indexOf('#{'); at !== -1; at = text.indexOf('#{', at)) {
    let depth = 0;
    let end = -1;
    for (let i = at + 1; i < text.length; i++) {
      if (text[i] === '{') depth++;
      else if (text[i] === '}' && --depth === 0) {
        end = i;
        break;
      }
    }
    if (end === -1) break;
    const before = text.slice(0, at);
    // a space keeps `a#{…}` from reading as a call of `a`
    text = `${before}${/[\w-]$/.test(before) ? ' ' : ''}(${text.slice(at + 2, end)})${text.slice(end + 1)}`;
  }
  return text;
}

// `inMath`: the value stands where a math function's operand does, so its unitless numbers are factors. `hole`: see Ctx.
// Every value, whatever reads it (a check, a feed, a reference), is read here, through cssValueText: its escapes are
// decoded before anything is classified.
function parse(value: string, inMath = false, hole?: string): { atoms: Found[]; vars: VarRef[]; pvars: PreprocessorRef[] } {
  const atoms: Found[] = [];
  const vars: VarRef[] = [];
  const pvars: PreprocessorRef[] = [];
  const source = cssValueText(unwrapInterpolation(value));
  scan(valueParser(source.text).nodes, { inMath, inFallback: false, calls: [], hole, written: source.written }, atoms, vars, pvars);
  return { atoms, vars, pvars };
}

/** The custom properties (var()) and preprocessor variables (bare names) a value refers to. */
export function variableRefs(value: string, hole?: string): { custom: string[]; preprocessor: string[] } {
  const { vars, pvars } = parse(value, false, hole);
  return { custom: vars.map((v) => v.name), preprocessor: pvars.map((v) => v.name) };
}

/** The custom properties and preprocessor variables a value refers to, each with whether it stands as a math operand. */
export function variableUses(value: string, hole?: string): { name: string; inMath: boolean; preprocessor: boolean }[] {
  const { vars, pvars } = parse(value, false, hole);
  return [...vars.map((v) => ({ name: v.name, inMath: v.inMath, preprocessor: false })), ...pvars.map((v) => ({ name: v.name, inMath: v.inMath, preprocessor: true }))];
}

/** What a reference in `property` feeds (FeedKey); none for a property outside the constrained groups. */
export function feedKeysOf(property: string, inMath: boolean): FeedKey[] {
  const stem = propertyStem(property);
  if (stem === null) return ['unknown'];
  return groupsOf(stem).map((g): FeedKey => (inMath ? `${g}:math` : g));
}

/** A preprocessor variable's value without SCSS's `!default` and `!global` flags. */
export const variableValue = (value: string) => value.replace(/\s*!(?:default|global)\b/gi, '').trim();

/**
 * The literal part of a property name built by interpolation or Less merge, which decides its group: `padding-#{$side}`
 * and `padding-@{side}` → `padding`, `padding+` / `padding+_` → `padding`. Null when nothing literal comes first
 * (`#{$p}`, `@{prop}`): izzy-ds can't tell which scale applies.
 */
export function propertyStem(property: string): string | null {
  const merged = property.replace(/\+_?$/, '');
  const at = merged.search(/[#@]\{/);
  if (at === -1) return merged;
  const stem = merged.slice(0, at).replace(/-+$/, '');
  return stem === '' ? null : stem;
}

/** The raw design value `value` is, if it is one; null for keywords, plain numbers and anything built on var(). */
export function rawKind(value: string): 'color' | 'length' | 'duration' | 'font' | 'shadow' | 'easing' | null {
  const { atoms } = parse(value);
  const kinds = new Set<RawKind>();
  let lengths = 0;
  for (const { atom } of atoms) {
    switch (atom.type) {
      case 'color': kinds.add('color'); break;
      case 'length': lengths++; kinds.add('length'); break;
      case 'time': kinds.add('duration'); break;
      case 'easing': kinds.add('easing'); break;
      case 'string': case 'font-generic': kinds.add('font'); break;
      default: break;
    }
  }
  if (kinds.has('color') && lengths > 0) return 'shadow';
  if (lengths >= 3) return 'shadow';
  for (const k of ['color', 'length', 'duration', 'easing', 'font'] as const) if (kinds.has(k)) return k;
  return null;
}

const violation = (kind: ViolationKind, text: string, message: string): Violation => ({ kind, text, message });
const rawMessage = (property: string, text: string, prefix: string) =>
  `Raw value "${text}" in "${property}"; use a design token: var(--${prefix}-<token>) from the registry.` +
  (/^(-(webkit|moz|ms|o)-)?font$/i.test(property.trim()) ? ' For the font shorthand, use a typography token.' : '');

/** Whether `name` resolves to a registry token, directly or through this file's own custom properties. */
function varKnown(name: string, property: string, scope: ValueScope, seen: Set<string>, inMath = false): boolean {
  if (scope.index.has(name)) return true;
  const local = scope.locals.get(name);
  if (local === undefined || seen.has(name)) return false;
  seen.add(name);
  const values = typeof local === 'string' ? [local] : local;
  const ok = values.some((v) => collect(property, v, scope, new Set(seen), inMath).length === 0);
  seen.delete(name);
  return ok;
}

// `hole` only at the top: the definitions a value leads to (locals, preprocessor variables) are never templates.
function collect(property: string, value: string, scope: ValueScope, seen: Set<string>, inMath = false, hole?: string): Violation[] {
  const groups = groupsOf(propertyStem(property) ?? '');
  if (groups.length === 0) return [];
  const out: Violation[] = [];
  const { atoms, vars, pvars } = parse(value, inMath, hole);

  for (const v of vars) {
    if (!varKnown(v.name, property, scope, seen, v.inMath)) {
      out.push(violation('unknown-var', `var(${v.name})`, `"var(${v.name})" in "${property}" is not a registry token or an alias of one.`));
    }
  }
  // A preprocessor variable passes only when every definition the run has seen is registry-clean for this property.
  for (const v of pvars) {
    if (scope.localVariables?.has(v.name)) continue;
    const defs = v.name.startsWith('@@') ? [] : (scope.variables?.get(v.name) ?? []);
    if (defs.length === 0) {
      if (scope.unknownVariables === 'skip') continue;
      out.push(violation('unknown-variable', v.written, `preprocessor variable ${v.written} has no registry-clean definition in this repo; use the registry custom property`));
      continue;
    }
    // A definition that refers to the variable itself (`$c: map.merge($c, …)`, `$g: $g !default`) adds only its other
    // parts: the self-reference is the earlier definitions, judged on their own.
    if (seen.has(v.name)) continue;
    const clean = defs.every((d) => collect(property, variableValue(d), scope, new Set([...seen, v.name]), v.inMath).length === 0);
    if (!clean) {
      out.push(violation('raw-variable', v.written, `preprocessor variable ${v.written} has a definition in this repo that is not registry-clean for "${property}"; define it from the registry custom property`));
    }
  }

  const shadowRaw: string[] = [];
  for (const { group, f, text } of flagged(groups, atoms)) {
    if (group === 'shadow') {
      shadowRaw.push(text);
      continue;
    }
    const callee = f.calls.findLast((c) => isPreprocessorFunction(c, scope));
    out.push(
      callee !== undefined
        ? violation('raw-argument', text, argumentMessage(callee, text))
        : f.inFallback
          ? violation('raw-fallback', text, `Raw fallback "${text}" in "${property}"; a var() fallback must be a token too.`)
          : violation('raw-value', text, rawMessage(property, text, scope.prefix)),
    );
  }
  if (shadowRaw.length > 0) {
    const text = hole === undefined ? value.trim() : value.trim().split(hole).join('${…}');
    out.push(violation('raw-value', text, rawMessage(property, text, scope.prefix)));
  }
  const pos = (v: Violation) => Math.max(0, value.indexOf(v.text.replace(/^var\(|\)$/g, '')));
  // Source order across groups, for display only: a repeated substring can misplace a finding, never drop one.
  return out.sort((a, b) => pos(a) - pos(b));
}

// Each atom the closed-token-set rules flag as raw, per group of the property, in collect()'s order: the one loop both
// collect() and rawParts() read, so the rules and the adoption scan can never disagree.
function flagged(groups: readonly Group[], atoms: readonly Found[]): { group: Group; f: Found; text: string }[] {
  const out: { group: Group; f: Found; text: string }[] = [];
  for (const group of groups) for (const f of atoms) {
    const text = flag(group, f, ALLOWED[group].units);
    if (text !== null) out.push({ group, f, text });
  }
  return out;
}

/** A raw part of a declaration's value: its group, its text as written, and where it is in the value ([start, end)). */
export interface RawPart {
  group: Group;
  text: string;
  start: number;
  end: number;
}

/**
 * The raw parts of `value` in `property` exactly as the closed-token-set rules flag them (collect()), without a
 * registry: each flagged atom in the group its property gives it (`border: 1px solid red` is `1px` border-width and
 * `red` colour), a var() fallback's raw atoms included; a shadow's raw atoms make one part, the whole value. In source
 * order. Offsets are in `value`; in a value holding SCSS `#{…}` or a Less escape they are those of its unwrapped text.
 */
export function rawParts(property: string, value: string): RawPart[] {
  const groups = groupsOf(propertyStem(property) ?? '');
  if (groups.length === 0) return [];
  const out: RawPart[] = [];
  let shadow = false;
  for (const { group, f, text } of flagged(groups, parse(value).atoms)) {
    if (group === 'shadow') shadow = true;
    else out.push({ group, text, start: f.start, end: f.start + text.length });
  }
  if (shadow) {
    const start = value.length - value.trimStart().length;
    out.push({ group: 'shadow', text: value.trim(), start, end: start + value.trim().length });
  }
  return out.sort((a, b) => a.start - b.start);
}

// A call of an SCSS function the run defines, or of a user module's member (`fns.twice`); never a CSS function, and
// never a member of Sass's built-in modules (`math.div`, `map.get`).
const isPreprocessorFunction = (name: string, scope: ValueScope) =>
  (name.includes('.') && !SASS_MODULES.test(name)) || (scope.functions?.has(name) ?? false);
const argumentMessage = (callee: string, argument: string) => `pass a registry custom property to ${callee} (got ${argument})`;

// Units any group allows: an argument's group is unknown at the call.
const ARGUMENT_UNITS = new Set(Object.values(ALLOWED).flatMap((g) => g.units));

// Whether a value is registry-clean whatever group it lands in (a call argument, a dynamic property): no raw colour,
// length, time or easing function, every var() a registry token, and every preprocessor variable local or with only
// clean definitions. Strings, generic families and bare easing keywords pass: arguments are often media names, keys or
// keywords such as a gradient's `linear`; the compiled check catches a keyword that reaches a transition.
const EASING_CALL = /^(?:cubic-bezier|steps)\(/i;
function argumentClean(value: string, scope: ValueScope, seen: ReadonlySet<string>): boolean {
  const { atoms, vars, pvars } = parse(variableValue(value));
  const raw = (a: Atom) =>
    a.type === 'color' ||
    (a.type === 'easing' && EASING_CALL.test(a.name)) ||
    (a.type === 'time' && !a.zero) ||
    (a.type === 'length' && !a.zero && !ARGUMENT_UNITS.has(a.unit));
  if (atoms.some(({ atom }) => raw(atom))) return false;
  if (vars.some((v) => !scope.index.has(v.name))) return false;
  return pvars.every((v) => {
    if (scope.localVariables?.has(v.name)) return true;
    const defs = v.name.startsWith('@@') ? [] : (scope.variables?.get(v.name) ?? []);
    if (defs.length === 0) return scope.unknownVariables === 'skip';
    return seen.has(v.name) || defs.every((d) => argumentClean(d, scope, new Set([...seen, v.name]))); // self-reference: see collect
  });
}

/** The arguments of a mixin call (`@include pad(13px)`, Less `.pad(13px)`): each one that isn't registry-clean. */
export function checkArguments(callee: string, args: readonly string[], scope: ValueScope): Violation[] {
  const KEYWORD = /^\s*[$@][A-Za-z_][\w-]*\s*:\s*([\s\S]*)$/; // `$edge: #777` passes `#777`
  return args
    .map((a) => a.trim())
    .filter((a) => a !== '' && !argumentClean(KEYWORD.exec(a)?.[1] ?? a, scope, new Set()))
    .map((a) => violation('raw-argument', a, argumentMessage(callee, a)));
}

// The text of the raw atom if `f` is one in `group`, else null.
function flag(group: Group, f: Found, units: readonly string[]): string | null {
  const a = f.atom;
  switch (group) {
    case 'color':
      return a.type === 'color' ? a.text : null;
    case 'border-width':
    case 'space':
    case 'size':
    case 'radius':
      if (a.type === 'length') return a.zero || units.includes(a.unit) ? null : a.text;
      if (a.type === 'number') return a.zero || f.inMath ? null : a.text;
      return null;
    case 'typography':
      if (a.type === 'length') return a.zero ? null : a.text;
      if (a.type === 'number') return f.inMath ? null : a.text;
      if (a.type === 'time') return null;
      if (a.type === 'ident' || a.type === 'easing') return ALLOWED.typography.keywords.includes(a.name) ? null : a.text;
      return a.text; // colour, string, generic family
    case 'shadow':
      if (a.type === 'color') return a.text;
      if (a.type === 'length' || a.type === 'number') return f.inMath && a.type === 'number' ? null : a.text;
      return null;
    case 'motion':
      if (a.type === 'time') return a.zero ? null : a.text;
      if (a.type === 'easing') return a.text;
      return null;
  }
}

const DYNAMIC_PROPERTY = "dynamic property name; izzy-ds can't tell which scale applies — write the property literally";

/**
 * A use of `value` in `property`; `hole` marks a template's run-time parts (see Ctx), reported by the site itself. Here
 * and in every check below, a property or custom property name comes as its reader decoded it (cssIdentName); the
 * var() names inside a value are decoded here.
 */
export function checkUse(property: string, value: string, scope: ValueScope, hole?: string): Violation[] {
  if (propertyStem(property) === null) {
    return argumentClean(value, scope, new Set()) ? [] : [violation('dynamic-property', property, DYNAMIC_PROPERTY)];
  }
  return collect(property, value, scope, new Set(), false, hole);
}

/**
 * A declaration outside a stylesheet (a template style, a Tailwind arbitrary value or property, an `@apply` class):
 * a custom property is judged as a definition, any other property as a use.
 */
export function checkDeclaration(property: string, value: string, scope: ValueScope, hole?: string): Violation[] {
  return property.startsWith('--') ? checkCustomProperty(property, value, scope, hole) : checkUse(property, value, scope, hole);
}

// Length-like and time units that mean the value belongs to a closed scale; a % or a size-only unit is left alone
// because the group it feeds is unknown here.
const SCALE_LENGTH = (unit: string) => !ALLOWED.size.units.includes(unit);

/**
 * A custom property definition (a declaration, an `@property` initial-value, a template style, a Tailwind arbitrary
 * property): a registry name is never redeclared; a raw colour always fails; any other raw value fails when it is raw
 * in a group the property feeds (FeedKey), unitless numbers included.
 */
export function checkCustomProperty(name: string, value: string, scope: Pick<ValueScope, 'index' | 'feeds'>, hole?: string): Violation[] {
  if (scope.index.has(name)) {
    return [
      violation(
        'token-redeclared',
        name,
        `"${name}" is generated from the design-token registry; do not redeclare it. Change the token source instead.`,
      ),
    ];
  }
  const { atoms } = parse(value, false, hole);
  const color = atoms.find((f) => f.atom.type === 'color');
  if (color) {
    return [violation('raw-custom-property', color.text, `"${name}" holds the raw colour "${color.text}"; reference a color token with var() instead.`)];
  }
  const raw = rawForFeeds(atoms, scope.feeds.get(name));
  return raw === undefined
    ? []
    : [violation('raw-custom-property', raw.text, `"${name}" feeds a design-token property but holds the raw value "${raw.text}"; reference a token with var() instead.`)];
}

// Whether an atom is a raw value on a closed scale whatever its group (a length, a duration, an easing, a font): how a
// definition is judged when the property it feeds has no known group.
const rawOnAnyScale = (a: Atom) =>
  (a.type === 'length' && !a.zero && SCALE_LENGTH(a.unit)) || (a.type === 'time' && !a.zero) || a.type === 'easing' || a.type === 'string' || a.type === 'font-generic';

// The first atom, in source order, that is raw in some group `keys` names; undefined when it feeds nothing.
function rawForFeeds(atoms: Found[], keys: ReadonlySet<FeedKey> | undefined): Found | undefined {
  if (keys === undefined || keys.size === 0) return undefined;
  return atoms.find((f) =>
    [...keys].some((key) => {
      if (key === 'unknown') return rawOnAnyScale(f.atom);
      const [group, math] = key.split(':') as [Group, string | undefined];
      return flag(group, math === undefined ? f : { ...f, inMath: true }, ALLOWED[group].units) !== null;
    }));
}

/**
 * A preprocessor variable definition, judged as a custom property is: a raw colour always fails; any other raw value
 * fails when it is raw in a group the variable feeds.
 */
export function checkPreprocessorVariable(name: string, value: string, scope: Pick<ValueScope, 'feeds'>): Violation[] {
  const { atoms } = parse(variableValue(value));
  const color = atoms.find((f) => f.atom.type === 'color');
  if (color) {
    return [violation('raw-preprocessor-variable', color.text, `"${name}" holds the raw colour "${color.text}"; define it from a registry custom property (var()) instead.`)];
  }
  const raw = rawForFeeds(atoms, scope.feeds.get(name));
  return raw === undefined
    ? []
    : [violation('raw-preprocessor-variable', raw.text, `"${name}" feeds a design-token property but holds the raw value "${raw.text}"; define it from a registry custom property (var()) instead.`)];
}
