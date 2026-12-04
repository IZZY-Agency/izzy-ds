// Types for the parts of the scan's pinned parsers that ship none (postcss-less 6.0.0; the tokenizers of postcss
// 8.5.31 and postcss-scss 4.0.9, read in their lib/ files).
declare module 'postcss-less' {
  import type { Parser, Root } from 'postcss';
  const syntax: { parse: Parser<Root> };
  export default syntax;
}

declare module 'postcss/lib/tokenize' {
  type Token = [string, string, number?, number?, string?];
  export default function tokenize(input: { css: string }, options: { ignoreErrors: boolean }): { nextToken(): Token | undefined; endOfFile(): boolean };
}

declare module 'postcss-scss/lib/scss-tokenize' {
  type Token = [string, string, number?, number?, string?];
  export default function tokenize(input: { css: string }, options: { ignoreErrors: boolean }): { nextToken(): Token | undefined; endOfFile(): boolean };
}
