// Closed-token-set value checking (Plan 4 Task 3): given a CSS property and value, report what is not a registry token.
import valueParser from 'postcss-value-parser';
import type { RegistryToken } from '../../../core/registry.js';
import { ALLOWED, groupsOf, type Group } from './constrained.js';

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
  | 'raw-argument'; // a raw argument to a mixin or a preprocessor function
export interface Violation {
  kind: ViolationKind;
  text: string;
  message: string;
}
export interface ValueScope {
  index: Map<string, RegistryToken>; // indexRegistry + Tailwind theme names from themes.json
  // custom properties declared in this file -> value; several declarations: a use is accepted when any one is
  locals: ReadonlyMap<string, string | readonly string[]>;
  feeds: ReadonlySet<string>; // custom properties and preprocessor variables used in constrained properties anywhere in the scanned set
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
const MATH_FUNCTIONS = new Set(['calc', 'min', 'max', 'clamp', 'abs', 'sign', 'round', 'mod', 'rem', 'sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'atan2', 'pow', 'sqrt', 'hypot', 'log', 'exp']);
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

// What the atom is, ignoring the property it sits in.
type Atom =
  | { type: 'color'; text: string }
  | { type: 'length'; text: string; unit: string; zero: boolean }
  | { type: 'time'; text: string; zero: boolean }
  | { type: 'number'; text: string; zero: boolean }
  | { type: 'easing'; text: string }
  | { type: 'string'; text: string }
  | { type: 'font-generic'; text: string }
  | { type: 'ident'; text: string };

function classifyWord(value: string): Atom {
  const lower = value.toLowerCase();
  if (HEX.test(value)) return { type: 'color', text: value };
  if (NAMED_COLORS.has(lower)) return { type: 'color', text: value };
  const u = valueParser.unit(value);
  if (u) {
    const zero = Number(u.number) === 0;
    const unit = u.unit.toLowerCase();
    if (unit === '') return { type: 'number', text: value, zero };
    if (TIME_UNITS.has(unit)) return { type: 'time', text: value, zero };
    if (LENGTH_UNITS.has(unit)) return { type: 'length', text: value, unit, zero };
    return { type: 'number', text: value, zero: false }; // angle, flex, resolution: never a raw length or time
  }
  if (EASING_KEYWORDS.has(lower)) return { type: 'easing', text: value };
  if (FONT_GENERICS.has(lower)) return { type: 'font-generic', text: value };
  return { type: 'ident', text: value };
}

interface Ctx {
  inMath: boolean;
  inFallback: boolean;
  calls: readonly string[]; // the enclosing function names, outermost first
}

interface Found {
  atom: Atom;
  text: string;
  inFallback: boolean;
  inMath: boolean;
  calls: readonly string[];
}
interface VarRef {
  name: string;
  inFallback: boolean;
}
interface PreprocessorRef {
  name: string; // the bare name definitions are keyed by: `$x`, `@x` (`@@x` is Less's dynamic lookup)
  written: string; // as written, with a module namespace (`bootstrap.$spacer`)
  inFallback: boolean;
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

// Every atom, var() reference and preprocessor variable reference in a value, recursing into function arguments and
// var() fallbacks. Known sub-trees (a colour function, an easing function) are one atom.
function scan(nodes: valueParser.Node[], ctx: Ctx, atoms: Found[], vars: VarRef[], pvars: PreprocessorRef[]): void {
  for (const node of nodes) {
    if (node.type === 'word') {
      const refs = preprocessorRefs(node.value);
      if (refs !== null) for (const r of refs) pvars.push({ ...r, inFallback: ctx.inFallback });
      else atoms.push({ atom: classifyWord(node.value), text: node.value, ...ctx });
    } else if (node.type === 'string') {
      atoms.push({ atom: { type: 'string', text: valueParser.stringify(node) }, text: valueParser.stringify(node), ...ctx });
    } else if (node.type === 'function') {
      const name = node.value.toLowerCase();
      const text = valueParser.stringify(node);
      if (name === 'var') {
        const first = node.nodes.find((n) => n.type === 'word');
        const comma = node.nodes.findIndex((n) => n.type === 'div' && n.value === ',');
        if (first) vars.push({ name: first.value, inFallback: ctx.inFallback });
        if (comma >= 0) scan(node.nodes.slice(comma + 1), { ...ctx, inFallback: true }, atoms, vars, pvars);
      } else if (COLOR_FUNCTIONS.has(name)) {
        atoms.push({ atom: { type: 'color', text }, text, ...ctx });
      } else if (EASING_FUNCTIONS.has(name)) {
        atoms.push({ atom: { type: 'easing', text }, text, ...ctx });
      } else if (name === 'env' || name === 'attr' || name === 'url') {
        // platform-provided or an asset reference: not a design value
      } else {
        const inMath = ctx.inMath || MATH_FUNCTIONS.has(name.replace(/^-(webkit|moz)-/, ''));
        scan(node.nodes, { ...ctx, inMath, calls: [...ctx.calls, node.value] }, atoms, vars, pvars);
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

function parse(value: string): { atoms: Found[]; vars: VarRef[]; pvars: PreprocessorRef[] } {
  const atoms: Found[] = [];
  const vars: VarRef[] = [];
  const pvars: PreprocessorRef[] = [];
  scan(valueParser(unwrapInterpolation(value)).nodes, { inMath: false, inFallback: false, calls: [] }, atoms, vars, pvars);
  return { atoms, vars, pvars };
}

/** The custom properties (var()) and preprocessor variables (bare names) a value refers to. */
export function variableRefs(value: string): { custom: string[]; preprocessor: string[] } {
  const { vars, pvars } = parse(value);
  return { custom: vars.map((v) => v.name), preprocessor: pvars.map((v) => v.name) };
}

/** A preprocessor variable's value without SCSS's `!default` and `!global` flags. */
export const variableValue = (value: string) => value.replace(/\s*!(?:default|global)\b/gi, '').trim();

/**
 * The preprocessor variable a postcss node defines, if any: an SCSS `$x: …` declaration, or a Less `@x: …` variable
 * at-rule (postcss-less sets `variable`; a detached ruleset, with no value, defines no value).
 */
export function definitionOf(node: { type: string; prop?: string; value?: string; name?: string; variable?: boolean }): { name: string; value: string } | null {
  if (node.type === 'decl' && node.prop?.startsWith('$') && node.value !== undefined) return { name: node.prop, value: variableValue(node.value) };
  if (node.type === 'atrule' && node.variable === true && typeof node.value === 'string' && node.value.trim() !== '') {
    return { name: `@${node.name}`, value: variableValue(node.value) };
  }
  return null;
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
const rawMessage = (property: string, text: string) =>
  `Raw value "${text}" in "${property}"; use a design token: var(--<prefix>-<token>) from the registry.` +
  (/^(-(webkit|moz|ms|o)-)?font$/i.test(property.trim()) ? ' For the font shorthand, use a typography token.' : '');

/** Whether `name` resolves to a registry token, directly or through this file's own custom properties. */
function varKnown(name: string, property: string, scope: ValueScope, seen: Set<string>): boolean {
  if (scope.index.has(name)) return true;
  const local = scope.locals.get(name);
  if (local === undefined || seen.has(name)) return false;
  seen.add(name);
  const values = typeof local === 'string' ? [local] : local;
  const ok = values.some((v) => collect(property, v, scope, new Set(seen)).length === 0);
  seen.delete(name);
  return ok;
}

function collect(property: string, value: string, scope: ValueScope, seen: Set<string>): Violation[] {
  const groups = groupsOf(property);
  if (groups.length === 0) return [];
  const out: Violation[] = [];
  const { atoms, vars, pvars } = parse(value);

  for (const v of vars) {
    if (!varKnown(v.name, property, scope, seen)) {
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
    const clean = !seen.has(v.name) && defs.every((d) => collect(property, variableValue(d), scope, new Set([...seen, v.name])).length === 0);
    if (!clean) {
      out.push(violation('raw-variable', v.written, `preprocessor variable ${v.written} has a definition in this repo that is not registry-clean for "${property}"; define it from the registry custom property`));
    }
  }

  const shadowRaw: string[] = [];
  for (const group of groups) for (const f of atoms) {
    const text = flag(group, f, ALLOWED[group].units);
    if (text === null) continue;
    if (group === 'shadow') {
      shadowRaw.push(text);
      continue;
    }
    const callee = f.calls.findLast((c) => isPreprocessorFunction(c, scope));
    out.push(
      callee !== undefined
        ? violation('raw-argument', text, argumentMessage(callee))
        : f.inFallback
          ? violation('raw-fallback', text, `Raw fallback "${text}" in "${property}"; a var() fallback must be a token too.`)
          : violation('raw-value', text, rawMessage(property, text)),
    );
  }
  if (shadowRaw.length > 0) {
    const text = value.trim();
    out.push(violation('raw-value', text, rawMessage(property, text)));
  }
  const pos = (v: Violation) => Math.max(0, value.indexOf(v.text.replace(/^var\(|\)$/g, '')));
  // Source order across groups, for display only: a repeated substring can misplace a finding, never drop one.
  return out.sort((a, b) => pos(a) - pos(b));
}

// A call of an SCSS function the run defines, or of a module member (`math.div`, `fns.twice`); never a CSS function.
const isPreprocessorFunction = (name: string, scope: ValueScope) => name.includes('.') || (scope.functions?.has(name) ?? false);
const argumentMessage = (callee: string) => `pass a registry custom property to ${callee}`;

// Units any group allows: an argument's group is unknown at the call.
const ARGUMENT_UNITS = new Set(Object.values(ALLOWED).flatMap((g) => g.units));

// Whether an argument is registry-clean: no raw length or colour, every var() a registry token, and every
// preprocessor variable local or with only clean definitions.
function argumentClean(value: string, scope: ValueScope, seen: ReadonlySet<string>): boolean {
  const { atoms, vars, pvars } = parse(variableValue(value));
  if (atoms.some(({ atom: a }) => a.type === 'color' || (a.type === 'length' && !a.zero && !ARGUMENT_UNITS.has(a.unit)))) return false;
  if (vars.some((v) => !scope.index.has(v.name))) return false;
  return pvars.every((v) => {
    if (scope.localVariables?.has(v.name)) return true;
    const defs = v.name.startsWith('@@') ? [] : (scope.variables?.get(v.name) ?? []);
    if (defs.length === 0) return scope.unknownVariables === 'skip';
    return !seen.has(v.name) && defs.every((d) => argumentClean(d, scope, new Set([...seen, v.name])));
  });
}

/** The arguments of a mixin call (`@include pad(13px)`, Less `.pad(13px)`): each one that isn't registry-clean. */
export function checkArguments(callee: string, args: readonly string[], scope: ValueScope): Violation[] {
  const KEYWORD = /^\s*[$@][A-Za-z_][\w-]*\s*:\s*([\s\S]*)$/; // `$edge: #777` passes `#777`
  return args
    .map((a) => a.trim())
    .filter((a) => a !== '' && !argumentClean(KEYWORD.exec(a)?.[1] ?? a, scope, new Set()))
    .map((a) => violation('raw-argument', a, argumentMessage(callee)));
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

/** The postcss node fields mixins, functions and loops are read from (postcss-scss, postcss-less). */
export interface PreprocessorNode {
  type: string;
  parent?: PreprocessorNode | undefined;
  name?: string;
  params?: string;
  selector?: string;
  mixin?: boolean;
  raws?: { identifier?: string; afterName?: string };
}

/** A mixin call: SCSS `@include name(args)`, or a postcss-less mixin call `.name(args);` (`mixin: true`). */
export function callOf(node: PreprocessorNode): { callee: string; args: string[]; snippet: string } | null {
  if (node.type !== 'atrule') return null;
  const less = node.mixin === true;
  if (!less && node.name !== 'include') return null;
  const text = less ? `${node.raws?.identifier ?? '.'}${node.name ?? ''}${node.raws?.afterName ?? ''}${node.params ?? ''}` : (node.params ?? '');
  const group = parenGroup(text);
  if (group === null) return null;
  return { callee: text.slice(0, group.open).trim(), args: argumentsOf(group.inner, less), snippet: less ? text.trim() : `@include ${text.trim()}` };
}

// A Less mixin definition: a rule whose selector is `.name(…)` or `#name(…)` (postcss-less).
const LESS_MIXIN_DEFINITION = /^\s*[.#][\w-]+\s*\(/;

// The parameter list of an SCSS `@mixin` / `@function` or a Less mixin definition, split; null for any other node.
function parametersOf(node: PreprocessorNode): string[] | null {
  if (node.type === 'atrule' && (node.name === 'mixin' || node.name === 'function')) return splitTop(parenGroup(node.params ?? '')?.inner ?? '', ',');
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
  return node.type === 'atrule' && node.name === 'function' ? (/^\s*([A-Za-z_][\w-]*)/.exec(node.params ?? '')?.[1] ?? null) : null;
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
      if (a.type === 'ident' || a.type === 'easing') return ALLOWED.typography.keywords.includes(a.text.toLowerCase()) ? null : a.text;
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

export function checkUse(property: string, value: string, scope: ValueScope): Violation[] {
  return collect(property, value, scope, new Set());
}

// Length-like and time units that mean the value belongs to a closed scale; a % or a size-only unit is left alone
// because the group it feeds is unknown here.
const SCALE_LENGTH = (unit: string) => !ALLOWED.size.units.includes(unit);

export function checkCustomProperty(name: string, value: string, scope: ValueScope): Violation[] {
  if (scope.index.has(name)) {
    return [
      violation(
        'token-redeclared',
        name,
        `"${name}" is generated from the design-token registry; do not redeclare it. Change the token source instead.`,
      ),
    ];
  }
  const { atoms } = parse(value);
  const color = atoms.find((f) => f.atom.type === 'color');
  if (color) {
    return [violation('raw-custom-property', color.text, `"${name}" holds the raw colour "${color.text}"; reference a color token with var() instead.`)];
  }
  if (!scope.feeds.has(name)) return [];
  const raw = rawScaleAtom(atoms);
  return raw === undefined
    ? []
    : [violation('raw-custom-property', raw.text, `"${name}" feeds a design-token property but holds the raw value "${raw.text}"; reference a token with var() instead.`)];
}

// The first atom that is a raw value on a closed scale (a length, a duration, an easing, a font).
function rawScaleAtom(atoms: Found[]): Found | undefined {
  return atoms.find(({ atom: a }) =>
    (a.type === 'length' && !a.zero && SCALE_LENGTH(a.unit)) || (a.type === 'time' && !a.zero) || a.type === 'easing' || a.type === 'string' || a.type === 'font-generic');
}

/**
 * A preprocessor variable definition, judged as a custom property is: a raw colour always fails; a raw scale value
 * fails when the variable feeds a constrained property.
 */
export function checkPreprocessorVariable(name: string, value: string, scope: Pick<ValueScope, 'feeds'>): Violation[] {
  const { atoms } = parse(variableValue(value));
  const color = atoms.find((f) => f.atom.type === 'color');
  if (color) {
    return [violation('raw-preprocessor-variable', color.text, `"${name}" holds the raw colour "${color.text}"; define it from a registry custom property (var()) instead.`)];
  }
  if (!scope.feeds.has(name)) return [];
  const raw = rawScaleAtom(atoms);
  return raw === undefined
    ? []
    : [violation('raw-preprocessor-variable', raw.text, `"${name}" feeds a design-token property but holds the raw value "${raw.text}"; define it from a registry custom property (var()) instead.`)];
}
