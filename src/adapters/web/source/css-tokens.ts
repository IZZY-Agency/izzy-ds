// The one CSS Syntax Level 3 tokenizer izzy-ds reads selectors and values with (PR #16 round 10, rows 2, 6, 7, 9, 10 and
// 11): @csstools/css-tokenizer, wrapped here, so every caller (validSelector, scopePrelude, the An+B parse, var() and
// custom property names, slot substitution, `@scope` preludes, keyframe selectors, `@property` descriptors) goes through this file and swapping the tokenizer touches nothing else.
// It is linear and iterative, and forgiving: a parse error (an unclosed string or comment, an escape at the end) never
// stops it, so each reading counts them and decides what one means.
import { HashType, NumberType, TokenType, tokenize, type CSSToken } from '@csstools/css-tokenizer';

export { HashType, NumberType, TokenType, type CSSToken };

/** A text's tokens, the end-of-file token left out, and how many parse errors the tokenizer reported. */
export interface Tokens {
  tokens: CSSToken[];
  errors: number;
}
export function cssTokens(text: string): Tokens {
  let errors = 0;
  const tokens = tokenize({ css: text }, { onParseError: () => errors++ });
  if (tokens.length > 0 && tokens[tokens.length - 1]![0] === TokenType.EOF) tokens.pop();
  return { tokens, errors };
}

/**
 * A CSS name or keyword folded for comparison, ASCII case-insensitively (css-syntax-3 §2.1, selectors-4 §4.3): only A to Z
 * fold. Every name and keyword comparison goes through it (PR #16 round 11, row 1), never through toLowerCase(), which
 * folds U+212A KELVIN SIGN to `k`, so `:lin\u212A` would read as `:link`, a pseudo-class Chromium rejects it as.
 */
export const asciiLower = (name: string): string => (/[A-Z]/.test(name) ? name.replace(/[A-Z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 32)) : name);

// Whether a token is one a grammar never reads: a comment (it separates the tokens beside it, and produces none).
export const isComment = (t: CSSToken | undefined): boolean => t !== undefined && t[0] === TokenType.Comment;
export const isSpace = (t: CSSToken | undefined): boolean => t !== undefined && t[0] === TokenType.Whitespace;
// A token's parsed value, for the kinds that have one (an identifier's or function's name unescaped, a delim's
// character, a number's value), else undefined.
export const valueOf = (t: CSSToken | undefined): string | number | undefined => (t?.[4] as { value?: string | number } | undefined)?.value;
// Opens one level of parentheses: `(`, or a function's name and `(`.
export const opens = (t: CSSToken): boolean => t[0] === TokenType.OpenParen || t[0] === TokenType.Function;
// An identifier's or function's name, decoded and folded (asciiLower); null for any other token.
export const keywordOf = (t: CSSToken | undefined): string | null =>
  t !== undefined && (t[0] === TokenType.Ident || t[0] === TokenType.Function) ? asciiLower(String(valueOf(t))) : null;
const isVarFunction = (t: CSSToken | undefined): boolean => t?.[0] === TokenType.Function && keywordOf(t) === 'var';
// The tokens of a text a grammar reads, whitespace and comments left out; null when the tokenizer met a parse error.
function significant(text: string): CSSToken[] | null {
  const { tokens, errors } = cssTokens(text);
  return errors > 0 ? null : tokens.filter((t) => !isSpace(t) && !isComment(t));
}
/**
 * A value that is one keyword (PR #16 round 11, rows 3 and 6): a single identifier, with whitespace or comments around it
 * (a comment produces no token), decoded and folded, so `\69nitial` and `INITIAL` are `initial`. null for anything else
 * (`initial x`, a number, a parse error).
 */
export function soleKeyword(text: string): string | null {
  const ts = significant(text);
  return ts !== null && ts.length === 1 && ts[0]![0] === TokenType.Ident ? asciiLower(String(valueOf(ts[0]))) : null;
}
/** A value that is one string, decoded (`"\2a"` is `*`); null for anything else (two strings, an identifier). */
export function soleString(text: string): string | null {
  const ts = significant(text);
  return ts !== null && ts.length === 1 && ts[0]![0] === TokenType.String ? String(valueOf(ts[0])) : null;
}
/** A value that is one identifier, decoded, its case kept (a custom property's name); null for anything else. */
export function soleName(text: string): string | null {
  const ts = significant(text);
  return ts !== null && ts.length === 1 && ts[0]![0] === TokenType.Ident ? String(valueOf(ts[0])) : null;
}
/** Whether a value holds a `var()` anywhere, its name decoded and folded (`V\61R(` is one). */
export const hasVarFunction = (text: string): boolean => cssTokens(text).tokens.some(isVarFunction);

/**
 * Each outermost `var()` reference of a value (not one inside another's fallback), wherever a function holds it, with the
 * custom property it names, decoded (`--d\75r` is `--dur`, `--é` is itself), and its fallback's text, null when it has
 * none (an empty one is `''`). `start` and `end` are the reference's offsets in the text, `end` past its `)`.
 *
 * A reference is read by its whole grammar (PR #16 round 11, row 2): `var( <custom-property-name> [, <declaration-value>?]? )`,
 * whitespace and comments allowed around the name; any other token after the name (`var(--x/**\/foo)`), or no name
 * (`var(1)`), makes it malformed, and a malformed one has `name` null. `malformed` counts them at any depth, a fallback's
 * included: a declaration holding one is invalid (Chromium 143 drops `transition: all var(--a, var(1))`, probed), so it
 * decides nothing. Linear: each var()'s grammar check stops at the first token past its name.
 */
export interface VarReference {
  start: number;
  end: number;
  name: string | null;
  fallback: string | null;
}
export function varReferences(text: string): { references: VarReference[]; errors: number; malformed: number } {
  const { tokens, errors } = cssTokens(text);
  const references: VarReference[] = [];
  // every var()'s own grammar, at any depth: its name, or null when it is malformed
  const names = new Map<number, string | null>();
  for (let i = 0; i < tokens.length; i++) {
    if (!isVarFunction(tokens[i])) continue;
    let at = i + 1;
    const skip = () => {
      while (isSpace(tokens[at]) || isComment(tokens[at])) at++;
    };
    skip();
    const first = tokens[at];
    const named = first?.[0] === TokenType.Ident && String(valueOf(first)).startsWith('--');
    at++;
    skip();
    const after = tokens[at]?.[0];
    names.set(i, named && (after === TokenType.Comma || after === TokenType.CloseParen) ? String(valueOf(first)) : null);
  }
  let malformed = 0;
  for (const name of names.values()) if (name === null) malformed++;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    if (!names.has(i)) continue;
    const name = names.get(i)!;
    // the reference's own parentheses, and its first top-level comma
    let depth = 1;
    let comma = -1;
    let j = i + 1;
    for (; j < tokens.length; j++) {
      const u = tokens[j]!;
      if (opens(u)) depth++;
      else if (u[0] === TokenType.CloseParen && --depth === 0) break;
      else if (u[0] === TokenType.Comma && depth === 1 && comma === -1) comma = j;
    }
    if (j >= tokens.length) break; // never closed: no reference this reading can replace
    const end = tokens[j]![3] + 1;
    const fallback = comma === -1 ? null : text.slice(tokens[comma]![3] + 1, tokens[j]![2]);
    references.push({ start: t[2], end, name, fallback });
    i = j; // a reference inside its fallback is read when the fallback is
  }
  return { references, errors, malformed };
}

/** Every custom property a value names in a `var()`, fallbacks and nested references included, decoded. Linear. */
export function varNames(text: string): string[] {
  const { tokens } = cssTokens(text);
  const names: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    if (!isVarFunction(t)) continue;
    let at = i + 1;
    while (isSpace(tokens[at]) || isComment(tokens[at])) at++;
    const first = tokens[at];
    if (first?.[0] === TokenType.Ident && String(valueOf(first)).startsWith('--')) names.push(String(valueOf(first)));
  }
  return names;
}

/**
 * Whether texts joined end to end keep each one's tokens (PR #16 round 10, row 7): a substituted value keeps its own token
 * boundaries, as CSS substitutes token lists, so a join that merges two tokens (`1` and `s` into `1s`) or splits one is
 * no value CSS would make. Whitespace beside a boundary joins harmlessly (round 11, row 5): a run of whitespace is one
 * token whatever its length, so `all ` and ` 1s` are `all`, a space and `1s` either way. Each text is read whole, so the
 * check is linear in their length.
 */
export function joinKeepsTokens(parts: readonly string[]): boolean {
  // a token list's shape, each whitespace run one whitespace token, compared by kind alone
  const shape = (into: CSSToken[], t: CSSToken) => {
    if (isSpace(t) && isSpace(into[into.length - 1])) return;
    into.push(t);
  };
  const joined: CSSToken[] = [];
  for (const t of cssTokens(parts.join('')).tokens) shape(joined, t);
  const own: CSSToken[] = [];
  for (const part of parts) for (const t of cssTokens(part).tokens) shape(own, t);
  if (own.length !== joined.length) return false;
  return own.every((t, k) => t[0] === joined[k]![0] && (isSpace(t) || t[1] === joined[k]![1]));
}
