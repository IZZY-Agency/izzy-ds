// Hardening row 2: postcss-less flags what it reads as no CSS at-rule, and the name of such a node says nothing. A mixin
// call `.apply();` (`mixin: true`), a variable or detached ruleset `@apply: { … }` (`variable: true`) are not the
// at-rule `@apply`, `.mixin(@x: 13px);` is no SCSS `@mixin`, `@function: foo;` defines no SCSS function. lessc output
// (PR #16 ledger, r15/probes/apply-sweep.txt and lessc-probe.txt): none of them emits what its name suggests. Every Less
// and SCSS source below is a test input.
import { createRequire } from 'node:module';
import postcss from 'postcss';
import { describe, expect, it } from 'vitest';
import { varsOf } from '../../../src/adapters/web/usage.js';
import { applySitesOf } from '../../../src/adapters/web/source/tailwind-compile.js';
import { importTargets } from '../../../src/adapters/web/source/preprocessor-compile.js';
import {
  applyDeclarations, callOf, functionDefinitionOf, localVariablesOf, parameterDefaultsOf, registeredName, type PreprocessorNode,
} from '../../../src/adapters/web/source/preprocessor.js';
import { runOn } from './run-on.js';

const require = createRequire(import.meta.url);
const less = require('postcss-less') as { parse(css: string): postcss.Root };
const scss = require('postcss-scss') as { parse(css: string): postcss.Root };

const atRules = (root: postcss.Root): PreprocessorNode[] => {
  const out: PreprocessorNode[] = [];
  root.walkAtRules((a) => void out.push(a as unknown as PreprocessorNode));
  return out;
};

describe('a Less call or variable named like a Tailwind directive', () => {
  it.each([
    ['a mixin call', '.a { .apply(); }'],
    ['a mixin call with a class', '.a { .apply(p-[13px]); }'],
    ['a detached ruleset', '.a { @apply: { color: red }; transition: all 1s; }'],
    ['a variable', '.a { @apply: p-[13px]; }'],
  ])('%s gives no class site, no @apply declaration and no token usage', (_label, css) => {
    const root = less.parse(css);
    expect(applySitesOf('a.less', root).map((s) => s.token)).toEqual([]);
    expect(atRules(root).flatMap((n) => applyDeclarations(n))).toEqual([]);
    const used = new Set<string>();
    varsOf(root, used);
    expect(used.size).toBe(0);
  });
  it.each([['a mixin call', '.a { .apply(text-(--izzy-x)); }'], ['a variable', '.a { @apply: text-(--izzy-x); }']])('%s is no token usage', (_label, css) => {
    const used = new Set<string>();
    varsOf(less.parse(css), used);
    expect([...used]).toEqual([]);
  });
  it('Tailwind\'s own @apply, in CSS and in Less, is unchanged', () => {
    for (const parse of [postcss.parse, less.parse]) {
      const root = parse('.a { @apply p-[13px] text-(--izzy-x); }');
      expect(applySitesOf('a.css', root).map((s) => s.token)).toEqual(['p-[13px]', 'text-(--izzy-x)']);
      const used = new Set<string>();
      varsOf(root, used);
      expect([...used]).toEqual(['--izzy-x']);
      expect(atRules(root).flatMap((n) => applyDeclarations(n)).map((d) => d.token)).toEqual(['p-[13px]', 'text-(--izzy-x)']);
    }
  });
});

describe('a Less call or variable named like an SCSS directive', () => {
  it.each([
    ['a mixin call', '.mixin(@x: 13px);'],
    ['a mixin call named function', '.function(@x: 13px);'],
  ])('%s defines no SCSS mixin parameters', (_label, css) => {
    expect(atRules(less.parse(css)).flatMap((n) => parameterDefaultsOf(n))).toEqual([]);
  });
  it('a Less variable named function defines no SCSS function', () => {
    expect(atRules(less.parse('@function: foo;')).map((n) => functionDefinitionOf(n))).toEqual([null]);
  });
  it('a Less variable named include or content is no SCSS call', () => {
    expect(atRules(less.parse('@include: foo(13px);')).map((n) => callOf(n))).toEqual([null]);
    expect(atRules(less.parse('@content: (13px);')).map((n) => callOf(n))).toEqual([null]);
  });
  it('a Less call or variable named property registers no custom property', () => {
    expect(atRules(less.parse('.property(--x);')).map((n) => registeredName(n))).toEqual([null]);
    expect(atRules(less.parse('@property: --x;')).map((n) => registeredName(n))).toEqual([null]);
  });
  it('a Less mixin call or variable named import is no import', () => {
    expect(atRules(less.parse(".a { .import('./x.less'); }")).map((n) => importTargets(n, 'less'))).toEqual([[]]);
    expect(atRules(less.parse("@import: './x.less';")).map((n) => importTargets(n, 'less'))).toEqual([[]]);
    expect(atRules(less.parse("@import './x.less';")).map((n) => importTargets(n, 'less'))).toEqual([['./x.less']]);
  });
  it('the real SCSS directives, and Less mixin calls, are unchanged', () => {
    const [mixin, fn, , include] = atRules(scss.parse('@mixin pad($s: 13px) { padding: $s }\n@function double($n) { @return $n * 2; }\n.a { @include pad(13px); }'));
    expect(parameterDefaultsOf(mixin!)).toEqual([{ name: '$s', value: '13px' }]);
    expect(functionDefinitionOf(fn!)).toBe('double');
    expect(callOf(include!)).toMatchObject({ callee: 'pad', args: ['13px'] });
    expect(atRules(less.parse('.a { .pad(13px); }')).map((n) => callOf(n)?.callee)).toEqual(['.pad']);
    expect(registeredName(atRules(postcss.parse('@property --x { syntax: "*"; inherits: false }'))[0] as PreprocessorNode)).toBe('--x');
  });
});

// Round 2, row 13: two reads of row 2 (localVariablesOf, atRuleSite) looked unreachable, because a flagged node holds no
// call a rule reads. A flagged node is an ancestor of the nodes in its block, though, and a site the warnings are located
// at: postcss-less gives `@each: $a in b { … }` the flag `variable` with the params of the SCSS directive.
describe('a flagged Less node that holds a block, or is reported on, is read as what it is', () => {
  it.each([
    ['@each: $a in b { .x { margin: 1px } }', '@each'],
    ['@for: $a from 1 through 3 { .x { margin: 1px } }', '@for'],
    ['@include: $a using ($b) { .x { margin: 1px } }', '@include'],
    ['@mixin: ($c: 1) { .x { margin: 1px } }', '@mixin'],
    ['@function: ($d) { .x { margin: 1px } }', '@function'],
  ])('%s binds no SCSS variable around its block', (css) => {
    const root = less.parse(css);
    let inner: postcss.Node | undefined;
    root.walkDecls((d) => void (inner = d));
    expect((inner!.parent!.parent as unknown as { variable?: boolean }).variable).toBe(true);
    expect([...localVariablesOf(inner as unknown as PreprocessorNode)]).toEqual([]);
  });
  it('the SCSS directives bind theirs, as before', () => {
    const bound = (css: string) => {
      let inner: postcss.Node | undefined;
      scss.parse(css).walkDecls((d) => void (inner = d));
      return [...localVariablesOf(inner as unknown as PreprocessorNode)].sort();
    };
    expect(bound('@each $a in b { .x { margin: 1px } }')).toEqual(['$a']);
    expect(bound('@for $a from 1 through 3 { .x { margin: 1px } }')).toEqual(['$a']);
    expect(bound('@include m using ($b) { .x { margin: 1px } }')).toEqual(['$b']);
    expect(bound('@mixin m($c: 1) { .x { margin: 1px } }')).toEqual(['$c']);
  });
  it('a warning on a Less variable named apply or property keeps the variable as its snippet, not an @apply or @property head', async () => {
    const text = ['@gap: 13px;', '@apply: 13px;', '@property: 14px;', '.a { margin: @gap; padding: @apply; gap: @property; }', ''].join('\n');
    const run = await runOn({ 'a.less': text }, { variables: 'run' });
    const snippets = run.findings.filter((f) => f.rule === 'web/no-raw-preprocessor-variable').map((f) => [f.line, f.snippet]);
    expect(snippets).toEqual([[1, '@gap: 13px'], [2, '@apply: 13px'], [3, '@property: 14px']]);
  }, 60_000);
});
