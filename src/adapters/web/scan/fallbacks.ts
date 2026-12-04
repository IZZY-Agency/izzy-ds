// The literal var() fallbacks of a named value that refers to another (`--accent: var(--brand, #369)`), in one pass
// (PR #44 review 2, T03): one tokenization, a stack of open functions; a fallback holding no further var() is a terminal
// one and is classified once, as a raw value without a name, at its own offset. Linear in the value.
import type { DtcgType } from '../../../core/names.js';
import { cssTokens, keywordOf, TokenType } from '../source/css-tokens.js';
import { namedKind, TYPE_OF } from './grammar.js';

interface Open {
  isVar: boolean;
  comma: number; // the var()'s first top-level comma (its fallback starts after it); -1 before one
  hasVar: boolean; // a var() somewhere inside
}

export function literalFallbacks(value: string, push: (type: DtcgType, value: string, offset: number) => void, steps: { n: number } = { n: 0 }): void {
  const { tokens } = cssTokens(value);
  const stack: Open[] = [];
  for (let i = 0; i < tokens.length; i++) {
    steps.n++;
    const t = tokens[i]!;
    if (t[0] === TokenType.Function) stack.push({ isVar: keywordOf(t) === 'var', comma: -1, hasVar: false });
    else if (t[0] === TokenType.OpenParen) stack.push({ isVar: false, comma: -1, hasVar: false });
    else if (t[0] === TokenType.Comma) {
      const top = stack[stack.length - 1];
      if (top?.isVar && top.comma === -1) top.comma = i;
    } else if (t[0] === TokenType.CloseParen) {
      const open = stack.pop();
      if (open === undefined) continue;
      if (open.isVar && open.comma !== -1 && !open.hasVar) {
        const raw = value.slice(tokens[open.comma]![3] + 1, t[2]);
        steps.n += raw.length;
        const text = raw.trim();
        const kind = namedKind(text);
        if (kind !== null) push(TYPE_OF[kind], text, tokens[open.comma]![3] + 1 + (raw.length - raw.trimStart().length));
      }
      const parent = stack[stack.length - 1];
      if (parent !== undefined && (open.isVar || open.hasVar)) parent.hasVar = true;
    }
  }
}
