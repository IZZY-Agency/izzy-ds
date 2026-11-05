// The one CSS Syntax Level 3 tokenizer izzy-ds reads selectors and values with (PR #16 round 10, rows 2, 6, 7, 9, 10 and
// 11): @csstools/css-tokenizer, wrapped here, so every caller (validSelector, scopeStart, the An+B parse, var() and
// custom property names, slot substitution) goes through this file and swapping the tokenizer touches nothing else.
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

// Whether a token is one a grammar never reads: a comment (it separates the tokens beside it, and produces none).
export const isComment = (t: CSSToken | undefined): boolean => t !== undefined && t[0] === TokenType.Comment;
export const isSpace = (t: CSSToken | undefined): boolean => t !== undefined && t[0] === TokenType.Whitespace;
// A token's parsed value, for the kinds that have one (an identifier's or function's name unescaped, a delim's
// character, a number's value), else undefined.
export const valueOf = (t: CSSToken | undefined): string | number | undefined => (t?.[4] as { value?: string | number } | undefined)?.value;
// Opens one level of parentheses: `(`, or a function's name and `(`.
export const opens = (t: CSSToken): boolean => t[0] === TokenType.OpenParen || t[0] === TokenType.Function;

/**
 * Each outermost `var()` reference of a value (not one inside another's fallback), wherever a function holds it, with the
 * custom property it names, decoded (`--d\75r` is `--dur`, `--é` is itself), and its fallback's text, null when it has
 * none (an empty one is `''`). `start` and `end` are the reference's offsets in the text, `end` past its `)`. A reference
 * whose first token isn't a custom property name has `name` null. One pass over the tokens: linear.
 */
export interface VarReference {
  start: number;
  end: number;
  name: string | null;
  fallback: string | null;
}
export function varReferences(text: string): { references: VarReference[]; errors: number } {
  const { tokens, errors } = cssTokens(text);
  const references: VarReference[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    if (t[0] !== TokenType.Function || String(valueOf(t)).toLowerCase() !== 'var') continue;
    let at = i + 1;
    while (isSpace(tokens[at]) || isComment(tokens[at])) at++;
    const first = tokens[at];
    const name = first?.[0] === TokenType.Ident && String(valueOf(first)).startsWith('--') ? String(valueOf(first)) : null;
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
  return { references, errors };
}

/** Every custom property a value names in a `var()`, fallbacks and nested references included, decoded. Linear. */
export function varNames(text: string): string[] {
  const { tokens } = cssTokens(text);
  const names: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    if (t[0] !== TokenType.Function || String(valueOf(t)).toLowerCase() !== 'var') continue;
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
 * no value CSS would make. Each text is read whole, so the check is linear in their length.
 */
export function joinKeepsTokens(parts: readonly string[]): boolean {
  const joined = cssTokens(parts.join('')).tokens;
  let k = 0;
  for (const part of parts) {
    for (const t of cssTokens(part).tokens) {
      const u = joined[k++];
      if (u === undefined || u[0] !== t[0] || u[1] !== t[1]) return false;
    }
  }
  return k === joined.length;
}
