// Hardening row 4: the symbol and snippet a stylelint warning gets (locateAll, one walk of the file and one sweep over its
// warnings). The expectations are what the walk-per-warning reading of f146d77 gave for the same inputs (every fixture of
// test/fixtures and these inputs, at every node's start and end, agreed: red/row4-differential.txt). Every stylesheet below
// is a test input.
import { createRequire } from 'node:module';
import type { Document, Root } from 'postcss';
import type stylelint from 'stylelint';
import { describe, expect, it } from 'vitest';
import { lineStarts } from '../../../src/adapters/web/source/lines.js';
import { locateAll } from '../../../src/adapters/web/source/stylelint-run.js';

const require = createRequire(import.meta.url);
const parsers = { css: require('postcss'), scss: require('postcss-scss'), less: require('postcss-less') } as Record<string, { parse(css: string): Root | Document }>;
const warning = (line: number, column: number) => ({ line, column, rule: 'izzy-ds/x', text: 'm (izzy-ds/x)', severity: 'error' }) as stylelint.Warning;
const place = (lang: string, text: string, at: [number, number][]) => {
  const warnings = at.map(([line, column]) => warning(line, column));
  const found = locateAll(parsers[lang]!.parse(text), warnings, text, lineStarts(text));
  return warnings.map((w) => found.get(w));
};

const SCSS = '@mixin pad($s: 13px) {\n  padding: $s;\n}\n.a {\n  .b {\n    @include pad(13px);\n    margin: 1px;\n  }\n}\n';
const LESS = '.a {\n  .m(13px);\n  @v: 1px;\n}\n';
const CSS = '@media (x) {\n  .a {\n    @apply p-[13px];\n    color: red;\n  }\n}\n\n.c { }\n';

describe('locateAll gives each warning its innermost declaration, call or definition, else its container', () => {
  it('SCSS: a mixin with parameter defaults, a declaration in it, a call, a rule, the end of a rule', () => {
    expect(place('scss', SCSS, [[1, 1], [2, 3], [6, 5], [7, 5], [5, 3], [9, 1]])).toEqual([
      { symbol: '(root)', snippet: '@mixin pad($s: 13px)' },
      { symbol: '@mixin pad($s: 13px)', snippet: 'padding: $s' },
      { symbol: '.a > .b', snippet: '@include pad(13px)' },
      { symbol: '.a > .b', snippet: 'margin: 1px' },
      { symbol: '.a > .b', snippet: '.b {' },
      { symbol: '.a', snippet: '}' },
    ]);
  });
  it('Less: a mixin call and a variable', () => {
    expect(place('less', LESS, [[2, 3], [3, 3], [1, 2]])).toEqual([
      { symbol: '.a', snippet: '.m(13px)' },
      { symbol: '.a', snippet: '@v: 1px' },
      { symbol: '.a', snippet: '.a {' },
    ]);
  });
  it('CSS: an @apply, a declaration, a rule, an empty rule, the root', () => {
    expect(place('css', CSS, [[3, 5], [4, 5], [2, 2], [8, 6], [7, 1]])).toEqual([
      { symbol: '@media (x) > .a', snippet: '@apply p-[13px]' },
      { symbol: '@media (x) > .a', snippet: 'color: red' },
      { symbol: '@media (x)', snippet: '.a {' },
      { symbol: '.c', snippet: '.c { }' },
      { symbol: '(root)', snippet: '' },
    ]);
  });
  it('warnings in any order, and the same position twice, each get theirs', () => {
    const at: [number, number][] = [[7, 5], [2, 3], [7, 5], [1, 1]];
    expect(place('scss', SCSS, at).map((p) => p?.snippet)).toEqual(['margin: 1px', 'padding: $s', 'margin: 1px', '@mixin pad($s: 13px)']);
  });
  // postcss's own walk recurses, so a file deeper than about ten thousand levels never gets here and a timing test can't
  // show an unshift per level (quadratic in the depth, a few ms at the most reachable depth); the call count does
  it('builds a chain by push and one reverse, never an unshift per level', () => {
    const depth = 300;
    const text = `${'.a { '.repeat(depth)}padding: 13px;${' }'.repeat(depth)}\n`;
    const real = Array.prototype.unshift;
    let calls = 0;
    Array.prototype.unshift = function (this: unknown[], ...items: unknown[]) {
      calls++;
      return real.apply(this, items);
    };
    let found: ({ symbol: string } | undefined)[];
    try {
      found = place('css', text, [[1, depth * 5 + 2]]);
    } finally {
      Array.prototype.unshift = real;
    }
    expect(found[0]?.symbol).toBe(Array.from({ length: depth }, () => '.a').join(' > '));
    expect(calls).toBe(0);
  });
});
