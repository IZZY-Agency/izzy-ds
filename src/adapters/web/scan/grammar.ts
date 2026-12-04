// What a whole value is, by its grammar (PR #44 review 2, T15, T16): the scan imports a value under a name, or a
// font-family list as one stack, only when the whole text is one value of that type. Read with the kit's CSS
// tokenizer (source/css-tokens.ts): components are top-level tokens, a function or parenthesis with everything in it
// one component, and commas split layers.
import type { DtcgType } from '../../../core/names.js';
import { cssTokens, isComment, isSpace, keywordOf, opens, TokenType, valueOf, type CSSToken } from '../source/css-tokens.js';
import { rawKind, variableRefs } from '../source/value-check.js';

export type ValueKind = NonNullable<ReturnType<typeof rawKind>>;
export const TYPE_OF: Readonly<Record<ValueKind, DtcgType>> = {
  color: 'color', length: 'dimension', duration: 'duration', font: 'fontFamily', shadow: 'shadow', easing: 'cubicBezier',
};

interface Component {
  tokens: CSSToken[];
  text: string;
}

// The value's comma-separated layers of components; null when the tokenizer met a parse error or a bracket is unbalanced.
function layersOf(value: string): Component[][] | null {
  const { tokens, errors } = cssTokens(value);
  if (errors > 0) return null;
  const layers: Component[][] = [[]];
  let depth = 0;
  let current: CSSToken[] | null = null;
  for (const t of tokens) {
    if (depth === 0) {
      if (isSpace(t) || isComment(t)) continue;
      if (t[0] === TokenType.Comma) {
        layers.push([]);
        continue;
      }
      if (t[0] === TokenType.CloseParen) return null;
      current = [t];
      layers[layers.length - 1]!.push({ tokens: current, text: '' });
      if (opens(t)) depth = 1;
      continue;
    }
    current!.push(t);
    if (opens(t)) depth++;
    else if (t[0] === TokenType.CloseParen) depth--;
  }
  if (depth !== 0) return null;
  for (const layer of layers) {
    for (const c of layer) c.text = value.slice(c.tokens[0]![2], c.tokens[c.tokens.length - 1]![3] + 1);
  }
  return layers;
}

const FONT_GENERICS = new Set(['serif', 'sans-serif', 'monospace', 'cursive', 'fantasy', 'system-ui', 'ui-serif', 'ui-sans-serif', 'ui-monospace', 'ui-rounded', 'emoji', 'math', 'fangsong']);

/**
 * A `font-family` list by its grammar (css-fonts-4 `[ <family-name> | <generic-family> ]#`): every layer is one string,
 * or one or more identifiers. A family named like a colour (`Red`) is a family here.
 */
export function familyList(value: string): { layers: number; named: boolean } | null {
  const layers = layersOf(value);
  if (layers === null || layers.some((l) => l.length === 0)) return null;
  let named = false; // a quoted family or a generic one: what makes a list a font stack and not just a keyword
  for (const layer of layers) {
    const single = layer.length === 1 ? layer[0]!.tokens : null;
    if (single?.length === 1 && single[0]![0] === TokenType.String) {
      named = true;
      continue;
    }
    if (!layer.every((c) => c.tokens.length === 1 && c.tokens[0]![0] === TokenType.Ident)) return null;
    if (layer.length === 1 && FONT_GENERICS.has(keywordOf(layer[0]!.tokens[0]) ?? '')) named = true;
  }
  return { layers: layers.length, named };
}

const kindOf = (text: string): ReturnType<typeof rawKind> => {
  try {
    return rawKind(text);
  } catch {
    return null;
  }
};

// A box-shadow / text-shadow list by its grammar: each layer is two to four lengths (a zero may be unitless), at most
// one colour and, at most once, `inset`; nothing else.
function shadowList(value: string): boolean {
  const layers = layersOf(value);
  if (layers === null) return false;
  return layers.every((layer) => {
    let lengths = 0;
    let colors = 0;
    let inset = 0;
    for (const c of layer) {
      const t = c.tokens[0]!;
      if (c.tokens.length === 1 && t[0] === TokenType.Number && valueOf(t) === 0) lengths++;
      else if (c.tokens.length === 1 && keywordOf(t) === 'inset') inset++;
      else {
        const kind = kindOf(c.text);
        if (kind === 'length' && c.tokens.length === 1) lengths++;
        else if (kind === 'color') colors++;
        else return false;
      }
    }
    return lengths >= 2 && lengths <= 4 && colors <= 1 && inset <= 1;
  });
}

/**
 * A named value's kind when the whole value is one value of that kind (T15): no var() and no preprocessor variable in
 * it; a font stack by its grammar (one with a quoted or generic family); a shadow list by its grammar; any other kind
 * one component (`4px`, `#fff`, `cubic-bezier(…)`), never a list (`4px 8px`, `1px solid red`).
 */
export function namedKind(value: string): ValueKind | null {
  if (value === '') return null;
  try {
    const refs = variableRefs(value);
    if (refs.custom.length > 0 || refs.preprocessor.length > 0) return null;
  } catch {
    return null;
  }
  const family = familyList(value);
  if (family !== null && family.named) return 'font';
  const kind = kindOf(value);
  if (kind === null || kind === 'font') return null;
  if (kind === 'shadow') return shadowList(value) ? 'shadow' : null;
  const layers = layersOf(value);
  return layers !== null && layers.length === 1 && layers[0]!.length === 1 ? kind : null;
}
