// PR #13 round 3, finding 1: a value written with CSS escapes is the value the browser reads. Function names (var, rgb,
// calc, env, url), keywords, named colours, hash colours and units are decoded before they are classified or give a
// feed, and a finding keeps the text as written. An `@property` whose name is escaped still registers its name.
// `\61` is "a", `\67 ` is "g", `\65 ` is "e", `\72 ` is "r", `\78` is "x", `\73` is "s", `\68` is "h", `\6e` is "n",
// `\6f ` is "o", `\66 ` is "f", `\69` is "i", `\000067` is "g". Chrome renders each value below as its unescaped
// spelling (checked with a page of these declarations). Every value, stylesheet, class, script and registry below is a
// test input.
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import stylelint from 'stylelint';
import { describe, expect, it } from 'vitest';
import { indexRegistry, type Registry } from '../../../src/core/registry.js';
import { runStylelint } from '../../../src/adapters/web/source/stylelint-run.js';
import { pluginPath, RULES } from '../../../src/adapters/web/source/stylelint-plugin.js';
import { checkSites, extractSites } from '../../../src/adapters/web/source/templates/index.js';
import { checkCustomProperty, checkUse, variableUses, type ValueScope } from '../../../src/adapters/web/source/value-check.js';
import { classifyProject, type WebProject } from '../../../src/adapters/web/project.js';
import { fixtureRoot } from './run-on.js';

// Test input: a minimal registry with prefix `izzy`.
const registry: Registry = {
  version: 1,
  prefix: 'izzy',
  tokens: [
    { name: 'font.weight.body', type: 'fontWeight', tier: 'semantic', names: { web: '--izzy-font-weight-body', ios: 'x', android: 'x' }, aliases: [] },
    { name: 'font.size.md', type: 'dimension', tier: 'semantic', names: { web: '--izzy-font-size-md', ios: 'x', android: 'x' }, aliases: [] },
    { name: 'space.inline.md', type: 'dimension', tier: 'semantic', names: { web: '--izzy-space-inline-md', ios: 'x', android: 'x' }, aliases: [] },
  ],
  generated: { web: [], ios: [], android: [] },
};
// `--raw: 13px` is the file's own definition
const scope: ValueScope = { index: indexRegistry(registry), prefix: registry.prefix, locals: new Map([['--raw', '13px']]), feeds: new Map() };
const found = (property: string, value: string) => checkUse(property, value, scope).map((v) => [v.kind, v.text]);
const kinds = (property: string, value: string) => checkUse(property, value, scope).map((v) => v.kind);

// [property, the value with escapes, the same value unescaped, what the escaped one gives: kind and text as written]
const ROWS: [string, string, string, [string, string][]][] = [
  ['padding', String.raw`v\61r(--raw)`, 'var(--raw)', [['unknown-var', 'var(--raw)']]],
  ['padding', String.raw`v\61 r(--raw)`, 'var(--raw)', [['unknown-var', 'var(--raw)']]],
  ['background', String.raw`r\67 b(255,0,0)`, 'rgb(255,0,0)', [['raw-value', String.raw`r\67 b(255,0,0)`]]],
  ['background', String.raw`r\65 d`, 'red', [['raw-value', String.raw`r\65 d`]]],
  ['color', String.raw`\72 ed`, 'red', [['raw-value', String.raw`\72 ed`]]],
  ['color', String.raw`r\000065d`, 'red', [['raw-value', String.raw`r\000065d`]]],
  ['color', String.raw`#\66 00`, '#f00', [['raw-value', String.raw`#\66 00`]]],
  ['padding', String.raw`13p\78`, '13px', [['raw-value', String.raw`13p\78`]]],
  ['transition-duration', String.raw`300m\73`, '300ms', [['raw-value', String.raw`300m\73`]]],
  ['width', String.raw`50c\68`, '50ch', []],
  ['padding', String.raw`c\61lc(13px*2)`, 'calc(13px*2)', [['raw-value', '13px']]],
  ['margin-inline', String.raw`c\61lc(var(--izzy-space-inline-md) * -1)`, 'calc(var(--izzy-space-inline-md) * -1)', []],
  ['padding', String.raw`e\6ev(safe-area-inset-top, 13px)`, 'env(safe-area-inset-top, 13px)', [['raw-fallback', '13px']]],
  ['font-size', String.raw`e\6ev(safe-area-inset-top)`, 'env(safe-area-inset-top)', []],
  ['fill', String.raw`u\72l(#abc)`, 'url(#abc)', []],
  ['font-weight', String.raw`n\6f rmal`, 'normal', []],
  ['transition-timing-function', String.raw`e\61se`, 'ease', [['raw-value', String.raw`e\61se`]]],
];

describe('escaped value identifiers (PR #13 round 3, finding 1)', () => {
  it.each(ROWS)('%s: %s is judged as %s is, with its text as written', (property, escaped, plain, expected) => {
    expect(found(property, escaped)).toEqual(expected);
    expect(kinds(property, escaped)).toEqual(kinds(property, plain));
  });

  it('an escaped var() and math function give the same feeds as unescaped ones', () => {
    expect(variableUses(String.raw`v\61r(--raw)`)).toEqual(variableUses('var(--raw)'));
    expect(variableUses(String.raw`v\61r(--raw)`)).toEqual([{ name: '--raw', inMath: false, preprocessor: false }]);
    expect(variableUses(String.raw`c\61lc(var(--a) * 2)`)).toEqual([{ name: '--a', inMath: true, preprocessor: false }]);
  });

  it('a custom property definition is judged after decoding', () => {
    const feeds = new Map([['--d', new Set(['motion'] as const)]]);
    const def = (name: string, value: string) => checkCustomProperty(name, value, { index: scope.index, feeds }).map((v) => [v.kind, v.text]);
    expect(def('--x', String.raw`r\65 d`)).toEqual([['raw-custom-property', String.raw`r\65 d`]]);
    expect(def('--d', String.raw`300m\73`)).toEqual([['raw-custom-property', String.raw`300m\73`]]);
  });

  it('an escape the browser reads as no colour stays no colour: `r\\67b(` is U+067B, not "g" then "b"', () => {
    // Chrome leaves `color: r\67b(255 0 0)` unset (checked), as CSS Syntax 3 reads up to six hex digits
    expect(found('color', String.raw`r\67b(255 0 0)`)).toEqual([]);
  });

  it('`*` is an operator inside any math function, and an operator is never a value', () => {
    expect(found('margin', String.raw`m\69n(13px*2, var(--izzy-space-inline-md))`)).toEqual([['raw-value', '13px']]);
    expect(found('margin', 'min(13px*2, var(--izzy-space-inline-md))')).toEqual([['raw-value', '13px']]);
    expect(found('font-size', 'calc(var(--izzy-font-size-md) * 2)')).toEqual([]);
    expect(found('font-size', String.raw`c\61lc(var(--izzy-font-size-md) / 2 + var(--izzy-font-size-md))`)).toEqual([]);
  });
});

const RO = 'izzy-ds/registry-only';
const RC = 'izzy-ds/no-raw-custom-property';
const RD = 'izzy-ds/registry-redeclared';

async function warnings(code: string, codeFilename = 'a.css') {
  const res = await stylelint.lint({
    code,
    codeFilename,
    config: { plugins: [pluginPath()], rules: Object.fromEntries(Object.values(RULES).map((r) => [r, [true, { registry }]])) },
  });
  expect(res.results[0]!.invalidOptionWarnings).toEqual([]);
  return res.results[0]!.warnings.map((w) => [w.rule, w.line] as const).sort((a, b) => a[1] - b[1] || (a[0] < b[0] ? -1 : 1));
}

describe('escaped value identifiers in stylesheets (PR #13 round 3, finding 1)', () => {
  it('the three repros give what their unescaped spellings give', async () => {
    const repros: [string, string][] = [
      [String.raw`.x { --raw: 13px; padding: v\61r(--raw); }`, '.x { --raw: 13px; padding: var(--raw); }'],
      [String.raw`.x { background: r\67 b(255,0,0); }`, '.x { background: rgb(255,0,0); }'],
      [String.raw`.x { background: r\65 d; }`, '.x { background: red; }'],
    ];
    for (const [escaped, plain] of repros) {
      expect(await warnings(`${escaped}\n`)).toEqual(await warnings(`${plain}\n`));
      expect((await warnings(`${escaped}\n`)).length).toBeGreaterThan(0);
    }
    expect(await warnings(String.raw`.x { --raw: 13px; padding: v\61r(--raw); }` + '\n')).toEqual([[RC, 1], [RO, 1]]);
  });

  it('an @property whose name is written with escapes registers the token name', async () => {
    // postcss reads `@prop\65rty --x` as the at-rule `prop` with params `\65rty --x`; the browser reads `@property`
    expect(await warnings(String.raw`@prop\65rty --izzy-font-weight-body { syntax: "<number>"; inherits: true; initial-value: 400; }` + '\n')).toEqual([[RD, 1]]);
    expect(await warnings(String.raw`@pr\6f perty --izzy-font-weight-body { syntax: "<number>"; inherits: true; initial-value: 400; }` + '\n')).toEqual([[RD, 1]]);
    expect(await warnings(String.raw`@prop\65rty --weight { syntax: "<number>"; inherits: true; initial-value: 950; }` + '\n.a { font-weight: var(--weight); }\n')).toEqual([[RC, 1], [RO, 2]]);
  });

  it('an escaped @property in a .css file and in a .vue <style> block gives registry-redeclared through the kit run', async () => {
    const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'izzy-escaped-values-')));
    try {
      const rule = String.raw`@prop\65rty --izzy-font-weight-body { syntax: "<number>"; inherits: true; initial-value: 400; }`;
      writeFileSync(path.join(dir, 'a.css'), `/* Test input */\n${rule}\n`);
      writeFileSync(path.join(dir, 'A.vue'), `<!-- Test input -->\n<template><p>x</p></template>\n<style>\n${rule}\n</style>\n`);
      const p: WebProject = { ...classifyProject({}, {}), root: dir, dir: fixtureRoot };
      const run = await runStylelint(p, ['a.css', 'A.vue'], {
        registry, tailwind: {}, generated: [], compile: false, feeds: new Map(), variables: new Map(), functions: new Set(),
      });
      expect(run.failed).toEqual([]);
      expect(run.findings.filter((f) => f.rule === 'web/registry-redeclared').map((f) => [f.file, f.line])).toEqual([['a.css', 2], ['A.vue', 4]]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('escaped value identifiers in templates and Tailwind classes (PR #13 round 3, finding 1)', () => {
  const project: WebProject = { ...classifyProject({}, {}), root: fixtureRoot, dir: fixtureRoot };
  const sites = async (file: string, code: string) => checkSites(await extractSites(file, code, project), { index: indexRegistry(registry), prefix: registry.prefix, feeds: new Map() });
  const rules = async (file: string, code: string) => (await sites(file, code)).map((f) => [f.rule, f.line]);

  it('a Tailwind hash colour and an arbitrary property holding an escaped rgb()', async () => {
    // Tailwind 4.3.3 compiles these to `color: #\66 00`, `color: r\67 b(255 0 0)` and `color: r\000067b(255 0 0)`
    expect(await rules('A.tsx', String.raw`export const A = () => <i className="text-[#\66_00]" />;` + '\n')).toEqual([['web/tailwind-arbitrary-value', 1]]);
    expect(await rules('B.tsx', String.raw`export const B = () => <i className="[color:r\67_b(255_0_0)]" />;` + '\n')).toEqual([['web/tailwind-arbitrary-value', 1]]);
    expect(await rules('C.tsx', String.raw`export const C = () => <i className="[color:r\000067b(255_0_0)]" />;` + '\n')).toEqual([['web/tailwind-arbitrary-value', 1]]);
    // `color: r\67b(255 0 0)` is no colour in Chrome (U+067B), as above
    expect(await rules('D.tsx', String.raw`export const D = () => <i className="[color:r\67b(255_0_0)]" />;` + '\n')).toEqual([]);
  });

  it('a JSX style string with an escaped var() template is a var() template', async () => {
    const plain = await rules('A.tsx', 'export const A = ({ n }) => <i style={{ padding: `var(--x-${n}, 13px)` }} />;\n');
    expect(plain.length).toBe(2);
    expect(await rules('B.tsx', 'export const B = ({ n }) => <i style={{ padding: `v\\\\61r(--x-${n}, 13px)` }} />;\n')).toEqual(plain);
  });

  it('a JSX style string with an escaped unit after an expression is that unit', async () => {
    const plain = await rules('A.tsx', 'export const A = ({ n }) => <i style={{ padding: `${n}px` }} />;\n');
    expect(await rules('B.tsx', 'export const B = ({ n }) => <i style={{ padding: `${n}p\\\\78` }} />;\n')).toEqual(plain);
  });
});
