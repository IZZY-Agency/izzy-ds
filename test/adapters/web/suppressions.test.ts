import postcssHtml from 'postcss-html';
import { describe, expect, it } from 'vitest';
import type { Finding } from '../../../src/core/types.js';
import { annotate, findSuppressions, neutralisePostcssMarkers, suppressionsOf, type MarkerComment, type Suppression } from '../../../src/adapters/web/source/suppressions.js';

// Every text below is a test input.
const lines = (...ls: string[]) => ls.join('\n');

describe('findSuppressions', () => {
  it('reads a stylelint next-line marker with its rule and reason', () => {
    const text = lines('.a {', '  padding: 0;', '  /* stylelint-disable-next-line color-no-hex -- legal red, test input */', '  color: #c00;', '}');
    expect(findSuppressions(text)).toEqual([
      { marker: 'stylelint-disable-next-line', rules: ['color-no-hex'], from: 4, to: 4, reason: 'legal red, test input' },
    ]);
  });

  it('reads postcss-ignore as the next line, every rule, no reason', () => {
    const text = lines('<div>', '<!-- postcss-ignore -->', '<p style="color: #777">test input</p>', '</div>');
    const [s, ...rest] = findSuppressions(text);
    expect(rest).toEqual([]);
    expect(s).toEqual({ marker: 'postcss-ignore', rules: '*', from: 3, to: 3 });
    expect(Object.hasOwn(s!, 'reason')).toBe(false);
  });

  it('reads an impeccable reason after ": " or " -- "', () => {
    expect(findSuppressions(lines('// impeccable-disable-next-line overused-font: brand face', 'const a = 1;'))).toEqual([
      { marker: 'impeccable-disable-next-line', rules: ['overused-font'], from: 2, to: 2, reason: 'brand face' },
    ]);
    expect(findSuppressions('.a { font-family: x; } /* impeccable-disable-line overused-font -- test input */')).toEqual([
      { marker: 'impeccable-disable-line', rules: ['overused-font'], from: 1, to: 1, reason: 'test input' },
    ]);
  });

  it('covers the lines between stylelint-disable and stylelint-enable', () => {
    const text = lines('/* stylelint-disable */', '.a { color: #777; }', '.b { color: #888; }', '/* stylelint-enable */', '.c { color: #999; }');
    const [s, ...rest] = findSuppressions(text);
    expect(rest).toEqual([]);
    expect(s!.marker).toBe('stylelint-disable');
    expect(s!.rules).toBe('*');
    for (const line of [2, 3]) expect(line >= s!.from && line <= s!.to).toBe(true);
    expect(5 >= s!.from && 5 <= s!.to).toBe(false);
  });

  it('runs an unclosed disable to the end of the file', () => {
    const text = lines('.a {}', '/* stylelint-disable color-no-hex */', '.b { color: #777; }', '.c { color: #888; }');
    expect(findSuppressions(text)).toEqual([{ marker: 'stylelint-disable', rules: ['color-no-hex'], from: 2, to: 4 }]);
  });

  it('ends only the rules an enable names', () => {
    const text = lines('/* stylelint-disable a, b -- test input */', 'x', '/* stylelint-enable a */', 'y', 'z');
    expect(findSuppressions(text)).toEqual([
      { marker: 'stylelint-disable', rules: ['a'], from: 1, to: 3, reason: 'test input' },
      { marker: 'stylelint-disable', rules: ['b'], from: 1, to: 5, reason: 'test input' },
    ]);
  });

  it('reads -line markers with several rules, and ESLint markers', () => {
    expect(findSuppressions('.a { color: #777; } /* stylelint-disable-line color-no-hex, izzy-ds/registry-only -- test input */')).toEqual([
      { marker: 'stylelint-disable-line', rules: ['color-no-hex', 'izzy-ds/registry-only'], from: 1, to: 1, reason: 'test input' },
    ]);
    const jsx = lines('{/* eslint-disable-next-line jsx-a11y/alt-text -- decorative, test input */}', '<img src="logo.svg" />');
    expect(findSuppressions(jsx)).toEqual([
      { marker: 'eslint-disable-next-line', rules: ['jsx-a11y/alt-text'], from: 2, to: 2, reason: 'decorative, test input' },
    ]);
  });

  it('reads impeccable-disable as the whole file, and * as every rule', () => {
    const text = lines('.a {}', '<!-- impeccable-disable * -- exported doc, test input -->', '.b {}');
    expect(findSuppressions(text)).toEqual([{ marker: 'impeccable-disable', rules: '*', from: 1, to: 3, reason: 'exported doc, test input' }]);
  });

  it('reads postcss-disable up to postcss-enable', () => {
    const text = lines('<!-- postcss-disable -->', '<a style="color: red">x</a>', '<!-- postcss-enable -->', '<a style="color: red">y</a>');
    expect(findSuppressions(text)).toEqual([{ marker: 'postcss-disable', rules: '*', from: 1, to: 3 }]);
  });

  it('ignores comments that are not markers', () => {
    const text = lines(
      '/* stylelint is the CSS linter */',
      '/* stylelint-disabled is not a command */',
      '.a { background: url(https://example.com/a.png); }',
      '// see the docs: eslint-disable-next-line is only a marker at the start',
      '/* postcss-ignore is honoured only in HTML comments */',
    );
    expect(findSuppressions(text)).toEqual([]);
  });

  it('reads an /* eslint <rule>: off */ config comment as a file-wide marker for the rules it turns off, with no reason', () => {
    const text = lines(
      '/* eslint jsx-a11y/alt-text: "off", i18next/no-literal-string: 0, quotes: ["error", "double"] -- decorative, test input */',
      'const a = 1;',
      'const b = 2;',
    );
    const [s, ...rest] = findSuppressions(text);
    expect(rest).toEqual([]);
    expect(s).toEqual({ marker: 'eslint-config-comment', rules: ['jsx-a11y/alt-text', 'i18next/no-literal-string'], from: 1, to: 3 });
    expect(Object.hasOwn(s!, 'reason')).toBe(false);
  });

  it('reads every way a config comment turns a rule off: off, "off", \'off\', 0, ["off", …] and [0]', () => {
    for (const value of ['off', '"off"', "'off'", '0', '["off"]', '[0, { "max": 1 }]']) {
      expect(findSuppressions(lines(`/*eslint eqeqeq: ${value}*/`, 'x;')), value).toEqual([{ marker: 'eslint-config-comment', rules: ['eqeqeq'], from: 1, to: 2 }]);
    }
  });

  it('reads a config comment only from a block comment: never an HTML comment', () => {
    expect(findSuppressions(lines('<template><p>test input</p></template>', '<!-- eslint eqeqeq: off -->', 'x;'))).toEqual([]);
  });

  it('reads a config comment from the parsed comments a runner passes, block comments only', () => {
    const at = (body: string, block: boolean): MarkerComment => ({ body, offset: 0, startLine: 1, endLine: 1, reads: 'tools', ...(block ? { block: true as const } : {}) });
    expect(suppressionsOf([at('eslint eqeqeq: off', true)], 3)).toEqual([{ marker: 'eslint-config-comment', rules: ['eqeqeq'], from: 1, to: 3 }]);
    expect(suppressionsOf([at('eslint eqeqeq: off', false)], 3)).toEqual([]); // a `//` comment
    expect(suppressionsOf([{ ...at('eslint eqeqeq: off', true), reads: 'postcss' }], 3)).toEqual([]); // an HTML comment
  });

  it('ignores config comments that only turn rules on, line comments, and eslint-env', () => {
    expect(findSuppressions(lines('/* eslint eqeqeq: "error", curly: 2, quotes: ["warn", "single"] */', '// eslint eqeqeq: off', '/* eslint-env browser */', 'x;'))).toEqual([]);
  });

  it('reads the next line after a comment that spans lines', () => {
    const text = lines('/* stylelint-disable-next-line color-no-hex', '   -- test input */', '.a { color: #777; }');
    expect(findSuppressions(text)).toEqual([
      { marker: 'stylelint-disable-next-line', rules: ['color-no-hex'], from: 3, to: 3, reason: 'test input' },
    ]);
  });
});

describe('neutralisePostcssMarkers', () => {
  const html = lines(
    '<!-- postcss-ignore -->',
    '<p style="color: #777">a</p>',
    '<!-- postcss-disable -->',
    '<p style="color: #888">b</p>',
    '<!-- postcss-enable -->',
    '<p style="color: #999">c</p>',
  );
  const declCount = (text: string) => {
    let n = 0;
    postcssHtml.parse!(text, { from: 'x.html' }).walkDecls(() => {
      n++;
    });
    return n;
  };

  it('keeps the length and the line breaks', () => {
    const out = neutralisePostcssMarkers(html);
    expect(out.length).toBe(html.length);
    expect([...out.matchAll(/\n/g)].map((m) => m.index)).toEqual([...html.matchAll(/\n/g)].map((m) => m.index));
  });

  it('removes the effect of postcss-ignore and postcss-disable', () => {
    expect(declCount(html)).toBe(1);
    expect(declCount(neutralisePostcssMarkers(html))).toBe(3);
  });

  it('leaves text without postcss markers unchanged', () => {
    const text = lines('<!-- a comment -->', '<p style="color: #777">a</p>', '/* postcss-ignore in CSS is not a marker */');
    expect(neutralisePostcssMarkers(text)).toBe(text);
  });
});

describe('annotate', () => {
  const finding = (rule: string, line: number, file = 'src/a.css'): Finding => ({
    rule,
    scope: 'web',
    stage: 'source',
    message: 'test input',
    file,
    line,
    symbol: '.a',
    snippet: 'color: #777',
  });
  const byFile = (file: string, text: string) => new Map<string, Suppression[]>([[file, findSuppressions(text)]]);

  it('matches an izzy-ds rule id to its web/ finding on the next line', () => {
    const text = lines('.a {', '  /* stylelint-disable-next-line izzy-ds/registry-only -- test input */', '  padding: 13px;', '}');
    const out = annotate([finding('web/registry-only', 3), finding('web/registry-only', 4)], byFile('src/a.css', text));
    expect(out[0]!.suppression).toEqual({ marker: 'stylelint-disable-next-line', reason: 'test input' });
    expect(out[1]!.suppression).toBeUndefined();
  });

  it('matches a tool rule by the part after web/<tool>/', () => {
    const text = lines('/* stylelint-disable-next-line color-no-hex */', '.a { color: #777; }');
    const out = annotate(
      [finding('web/stylelint/color-no-hex', 2), finding('web/stylelint/scale-unlimited/declaration-strict-value', 2), finding('web/registry-only', 2)],
      byFile('src/a.css', text),
    );
    expect(out.map((f) => f.suppression)).toEqual([{ marker: 'stylelint-disable-next-line' }, undefined, undefined]);
  });

  it('lets a marker cover only the findings of the tool it speaks to', () => {
    const text = lines('/* eslint-disable -- test input */', '<!-- postcss-ignore -->', '<p style="color:#777">x</p>');
    const out = annotate(
      [finding('web/stylelint/color-no-hex', 3, 'src/P.vue'), finding('web/registry-only', 3, 'src/P.vue'), finding('web/eslint/jsx-a11y/alt-text', 3, 'src/P.vue')],
      byFile('src/P.vue', text),
    );
    expect(out.map((f) => f.suppression)).toEqual([
      { marker: 'postcss-ignore' },
      { marker: 'postcss-ignore' },
      { marker: 'eslint-disable', reason: 'test input' },
    ]);
  });

  it('attributes an ESLint finding to a config comment that turns its rule off, with no reason, so it still fails', () => {
    const text = lines('/* eslint jsx-a11y/alt-text: off */', 'export const A = () => <img src="a.svg" />;');
    const [out, other] = annotate([finding('web/eslint/jsx-a11y/alt-text', 2, 'src/A.jsx'), finding('web/eslint/i18next/no-literal-string', 2, 'src/A.jsx')], byFile('src/A.jsx', text));
    expect(out!.suppression).toEqual({ marker: 'eslint-config-comment' });
    expect(other!.suppression).toBeUndefined();
  });

  it('prefers the nearest marker', () => {
    const text = lines('/* stylelint-disable */', '.a {', '  /* stylelint-disable-next-line color-no-hex -- test input */', '  color: #777;', '}');
    const [f] = annotate([finding('web/stylelint/color-no-hex', 4)], byFile('src/a.css', text));
    expect(f!.suppression).toEqual({ marker: 'stylelint-disable-next-line', reason: 'test input' });
  });

  it('leaves findings in other files, and without a line, as they are', () => {
    const text = lines('/* stylelint-disable */', '.a { color: #777; }');
    const other = finding('web/stylelint/color-no-hex', 2, 'src/b.css');
    const noLine: Finding = { rule: 'web/stylelint/color-no-hex', scope: 'web', stage: 'source', message: 'test input', file: 'src/a.css' };
    const out = annotate([other, noLine], byFile('src/a.css', text));
    expect(out).toEqual([other, noLine]);
  });
});
