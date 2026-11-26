// Tailwind class names -> the CSS property and value an arbitrary value sets (Plan 4 Task 5).
import { groupsOf } from './constrained.js';
import { cssIdentName } from './css-ident.js';
import { asciiLower } from './css-tokens.js';

export interface ArbitraryValue {
  utility: string;
  property: string | null; // a constrained property, or the custom property `[--x:v]` declares; null: neither
  value: string;
}

// Utilities whose arbitrary value is always one property.
const SIMPLE: Record<string, string> = {
  p: 'padding', px: 'padding-inline', py: 'padding-block', pt: 'padding-top', pr: 'padding-right', pb: 'padding-bottom',
  pl: 'padding-left', ps: 'padding-inline-start', pe: 'padding-inline-end',
  m: 'margin', mx: 'margin-inline', my: 'margin-block', mt: 'margin-top', mr: 'margin-right', mb: 'margin-bottom',
  ml: 'margin-left', ms: 'margin-inline-start', me: 'margin-inline-end',
  gap: 'gap', 'gap-x': 'column-gap', 'gap-y': 'row-gap', 'space-x': 'margin-inline', 'space-y': 'margin-block',
  w: 'width', h: 'height', size: 'width', 'min-w': 'min-width', 'max-w': 'max-width', 'min-h': 'min-height', 'max-h': 'max-height',
  leading: 'line-height', tracking: 'letter-spacing', shadow: 'box-shadow', duration: 'transition-duration',
  ease: 'transition-timing-function', fill: 'fill', stroke: 'stroke', accent: 'accent-color', caret: 'caret-color',
  decoration: 'text-decoration-color',
};
for (const u of ['rounded', 'rounded-t', 'rounded-r', 'rounded-b', 'rounded-l', 'rounded-s', 'rounded-e', 'rounded-tl', 'rounded-tr',
  'rounded-br', 'rounded-bl', 'rounded-ss', 'rounded-se', 'rounded-ee', 'rounded-es']) SIMPLE[u] = 'border-radius';

const BORDERS = new Set(['border', 'border-x', 'border-y', 'border-t', 'border-r', 'border-b', 'border-l', 'border-s', 'border-e']);

const TYPE_HINT = /^(length|color|percentage|number|url|image|position|size|family-name|absolute-size|relative-size|line-width|angle|ratio|integer|any|bg-size|shadow|weight|vector|line)\s*:/;
const LENGTH_VALUE = /^-?(?:\d*\.)?\d+[a-z%]*$/i;
const isLength = (v: string) => LENGTH_VALUE.test(v) || /^(?:calc|clamp|min|max)\(/i.test(v);

function propertyOf(utility: string, value: string, hint: string | null): string | null {
  const simple = SIMPLE[utility];
  if (simple !== undefined) return simple;
  const length = hint === 'length' || (hint === null && isLength(value));
  if (utility === 'text') return hint === 'color' ? 'color' : length ? 'font-size' : 'color';
  if (utility === 'bg') return hint === null || hint === 'color' ? 'background-color' : null;
  if (utility === 'outline') return length ? 'outline-width' : 'outline-color';
  if (BORDERS.has(utility)) return length ? 'border-width' : 'border-color';
  if (utility === 'font') return hint === 'weight' || (hint === null && /^\d+$/.test(value)) ? 'font-weight' : 'font-family';
  return null;
}

// Splits on top-level `:` (outside [] and ()), the Tailwind variant separator.
function splitVariants(token: string): string {
  let depth = 0;
  let last = 0;
  for (let i = 0; i < token.length; i++) {
    const c = token[i];
    if (c === '[' || c === '(') depth++;
    else if (c === ']' || c === ')') depth--;
    else if (c === ':' && depth === 0) last = i + 1;
  }
  return token.slice(last);
}

const stripModifiers = (base: string) => base.replace(/^!/, '').replace(/!$/, '').replace(/^-/, '');
const unscore = (v: string) => v.replace(/(?<!\\)_/g, ' ').replace(/\\_/g, '_');

// The text between the bracket at `open` and its match, or null when unbalanced.
function balanced(s: string, open: number): string | null {
  const [o, c] = s[open] === '[' ? ['[', ']'] : ['(', ')'];
  let depth = 0;
  for (let i = open; i < s.length; i++) {
    if (s[i] === o) depth++;
    else if (s[i] === c && --depth === 0) return s.slice(open + 1, i);
  }
  return null;
}

// An arbitrary property's name, CSS escapes included (Tailwind writes it into the CSS as it is, and the browser decodes
// it: `[--x\79:1]` sets `--xy`); a hex escape takes no space here, which would end the class.
const ARBITRARY_PROPERTY = /^((?:[\w-]|[^\x00-\x7f]|\\[0-9a-fA-F]{1,6}|\\[^\n\r\f0-9a-fA-F])+):(.+)$/s;

/** The arbitrary value a class sets, or null when the class has none. An arbitrary property's name comes decoded. */
export function parseArbitrary(className: string): ArbitraryValue | null {
  const base = stripModifiers(splitVariants(className.trim()));
  if (base.startsWith('[')) {
    const inner = balanced(base, 0);
    const m = inner === null ? null : ARBITRARY_PROPERTY.exec(inner);
    if (m === null) return null;
    // a custom property keeps its case: `[--myGap:4px]` declares --myGap
    const decoded = cssIdentName(m[1]!);
    const name = decoded.startsWith('--') ? decoded : asciiLower(decoded);
    return { utility: name, property: name.startsWith('--') || groupsOf(name).length > 0 ? name : null, value: unscore(m[2]!) };
  }
  const at = base.search(/-[[(]/);
  if (at <= 0) return null;
  const utility = base.slice(0, at);
  if (!/^[a-z]+(?:-[a-z]+)*$/.test(utility)) return null;
  const open = at + 1;
  const inner = balanced(base, open);
  if (inner === null) return null;
  let value: string;
  let hint: string | null = null;
  if (base[open] === '(') {
    const m = /^(?:([a-z-]+):)?(--.+)$/.exec(inner);
    if (m === null) return null;
    hint = m[1] ?? null;
    value = `var(${m[2]})`;
  } else {
    const h = TYPE_HINT.exec(inner);
    hint = h ? h[1]! : null;
    value = unscore(h ? inner.slice(h[0].length) : inner);
  }
  const property = propertyOf(utility, value, hint);
  return { utility, property: property !== null && groupsOf(property).length > 0 ? property : null, value };
}

/** The classes of an `@apply` rule's params, without `!important`. */
export function applyTokens(params: string): string[] {
  return params.split(/\s+/).filter((t) => t !== '' && asciiLower(t) !== '!important');
}

// Utility -> the Tailwind theme namespaces (spec §7.2) its named values come from.
const NAMESPACES: Record<string, string[]> = {
  bg: ['--color'], text: ['--color', '--text'], fill: ['--color'], stroke: ['--color'], accent: ['--color'], caret: ['--color'],
  decoration: ['--color'], outline: ['--color'], font: ['--font', '--font-weight'], leading: ['--leading'],
  tracking: ['--tracking'], shadow: ['--shadow'], ease: ['--ease'],
};
for (const u of Object.keys(SIMPLE)) if (/^(p[xytrblse]?|m[xytrblse]?|gap(-[xy])?|space-[xy]|w|h|size|min-[wh]|max-[wh])$/.test(u)) NAMESPACES[u] = ['--spacing'];
for (const u of Object.keys(SIMPLE)) if (u.startsWith('rounded')) NAMESPACES[u] = ['--radius'];
for (const u of BORDERS) NAMESPACES[u] = ['--color'];
const BY_LENGTH = Object.keys(NAMESPACES).sort((a, b) => b.length - a.length);

/** The theme variables a class with a named (non-arbitrary) value could read, e.g. `bg-surface-raised` -> `--color-surface-raised`. */
export function themeCandidates(className: string): string[] {
  const base = stripModifiers(splitVariants(className.trim()));
  if (base.includes('[') || base.includes('(')) return [];
  const utility = BY_LENGTH.find((u) => base.startsWith(`${u}-`) && base.length > u.length + 1);
  if (utility === undefined) return [];
  const name = base.slice(utility.length + 1).replace(/\/[^/]*$/, '');
  return NAMESPACES[utility]!.map((ns) => `${ns}-${name}`);
}
