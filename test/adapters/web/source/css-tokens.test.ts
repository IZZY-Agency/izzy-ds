// PR #16 round 11: the one CSS reading (css-tokens.ts): names folded ASCII case-insensitively, keywords and strings read
// whole, var() read by its whole grammar, and joins whose whitespace collapses. Test inputs throughout.
import { describe, expect, it } from 'vitest';
import { asciiLower, joinKeepsTokens, soleKeyword, soleName, soleString, varReferences } from '../../../../src/adapters/web/source/css-tokens.js';

describe('css-tokens, round 11', () => {
  it('row 1: asciiLower folds A to Z only, never U+212A KELVIN SIGN to `k`', () => {
    expect(asciiLower('LINK')).toBe('link');
    expect(asciiLower('lin\u212A')).toBe('lin\u212A');
    expect(asciiLower('İnitial')).toBe('İnitial'); // U+0130, which toLowerCase() makes `i` and a combining dot
    expect(asciiLower('--My-Dur')).toBe('--my-dur');
  });

  it('rows 3 and 6: a keyword, a string or a name is one token, whitespace and comments around it, decoded', () => {
    expect(soleKeyword('\\69nitial')).toBe('initial');
    expect(soleKeyword(' INITIAL ')).toBe('initial');
    expect(soleKeyword('/**/initial/**/')).toBe('initial');
    expect(soleKeyword('f\\61lse')).toBe('false');
    for (const value of ['initial x', 'false x', '"false"', '1s', '', 'initial(']) expect(soleKeyword(value), value).toBeNull();
    expect(soleString('"\\2a"')).toBe('*');
    expect(soleString(' " * " ')).toBe(' * ');
    for (const value of ['*', '"*" "*"', 'x', '"*" x']) expect(soleString(value), value).toBeNull();
    expect(soleName('--d\\75r')).toBe('--dur');
    expect(soleName('--x junk')).toBeNull();
  });

  it('row 2: a var() is read by its whole grammar; a malformed one, at any depth, is counted and names nothing', () => {
    const one = (text: string) => {
      const { references, malformed } = varReferences(text);
      return { refs: references.map((r) => [r.name, r.fallback]), malformed };
    };
    expect(one('var( --x )')).toEqual({ refs: [['--x', null]], malformed: 0 });
    expect(one('var(--x,)')).toEqual({ refs: [['--x', '']], malformed: 0 });
    expect(one('var(/**/--x/**/, 1s)')).toEqual({ refs: [['--x', ' 1s']], malformed: 0 });
    expect(one('v\\61r(--x)')).toEqual({ refs: [['--x', null]], malformed: 0 });
    expect(one('var(--x/**/foo)')).toEqual({ refs: [[null, null]], malformed: 1 });
    expect(one('var(--x foo)')).toEqual({ refs: [[null, null]], malformed: 1 });
    expect(one('var(1)')).toEqual({ refs: [[null, null]], malformed: 1 });
    // a malformed one in a fallback: the outer reference stands, and the value holds one malformed var()
    expect(one('var(--a, var(1))')).toEqual({ refs: [['--a', ' var(1)']], malformed: 1 });
  });

  it('row 5: whitespace beside a substitution joins harmlessly; a join that merges or splits tokens does not', () => {
    expect(joinKeepsTokens(['all ', ' 1s', ''])).toBe(true);
    expect(joinKeepsTokens(['all', ' 1s'])).toBe(true);
    expect(joinKeepsTokens(['a ', 'b'])).toBe(true);
    expect(joinKeepsTokens(['all ', '1', 's'])).toBe(false); // `var(--n)s` with `--n: 1`
    expect(joinKeepsTokens(['a', 'b'])).toBe(false);
    expect(joinKeepsTokens(['/', '*x*/'])).toBe(false); // the join opens a comment
  });
});
