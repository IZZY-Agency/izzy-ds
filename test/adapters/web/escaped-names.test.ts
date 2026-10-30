// PR #13 round 2, row 4: a property name written with CSS escapes is the name the browser reads, wherever izzy-ds
// compares it: the registry, feeds, redeclaration, @property, Tailwind arbitrary properties, and template style objects.
// `\79` is "y", `\65 ` is "e", `\74` is "t", `\64 ` is "d" and `\2d` is "-". Every stylesheet, script and registry below is a
// test input.
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import stylelint from 'stylelint';
import { describe, expect, it } from 'vitest';
import { indexRegistry, loadRegistry, type Registry } from '../../../src/core/registry.js';
import { collectScope } from '../../../src/adapters/web/source/feeds.js';
import { runStylelint } from '../../../src/adapters/web/source/stylelint-run.js';
import { pluginPath, RULES } from '../../../src/adapters/web/source/stylelint-plugin.js';
import { checkSites, extractSites } from '../../../src/adapters/web/source/templates/index.js';
import { classifyProject, type WebProject } from '../../../src/adapters/web/project.js';
import { fixtureRoot } from './run-on.js';

// Test input: a minimal registry with prefix `izzy`.
const registry: Registry = {
  version: 1,
  prefix: 'izzy',
  tokens: [
    { name: 'font.weight.body', type: 'fontWeight', tier: 'semantic', names: { web: '--izzy-font-weight-body', ios: 'x', android: 'x' }, aliases: [] },
    { name: 'space.inline.md', type: 'dimension', tier: 'semantic', names: { web: '--izzy-space-inline-md', ios: 'x', android: 'x' }, aliases: [] },
  ],
  generated: { web: [], ios: [], android: [] },
};

async function warnings(code: string) {
  const res = await stylelint.lint({
    code,
    codeFilename: 'a.css',
    config: { plugins: [pluginPath()], rules: Object.fromEntries(Object.values(RULES).map((r) => [r, [true, { registry }]])) },
  });
  expect(res.results[0]!.invalidOptionWarnings).toEqual([]);
  return res.results[0]!.warnings.map((w) => [w.rule, w.line] as const).sort((a, b) => a[1] - b[1] || (a[0] < b[0] ? -1 : 1));
}

const RD = 'izzy-ds/registry-redeclared';
const RC = 'izzy-ds/no-raw-custom-property';
const RO = 'izzy-ds/registry-only';

describe('escaped names in stylesheets (round 2 row 4)', () => {
  it('a declaration, a dashed start written as escapes, @property and an @apply class redeclare the token', async () => {
    expect(await warnings(String.raw`:root { --izzy-font-weight-bod\79: 950; }` + '\n')).toEqual([[RD, 1]]);
    expect(await warnings(String.raw`:root { \2d\2d izzy-font-weight-body: 950; }` + '\n')).toEqual([[RD, 1]]);
    expect(await warnings(String.raw`@property --izzy-font-weight-bod\79 { syntax: "<number>"; inherits: true; initial-value: 400; }` + '\n')).toEqual([[RD, 1]]);
    expect(await warnings(String.raw`.a { @apply [--izzy-font-weight-bod\79:950]; }` + '\n')).toEqual([[RD, 1]]);
  });

  it('a var() of an escaped token name is the token', async () => {
    expect(await warnings(String.raw`.a { font-weight: var(--izzy-font-weight-bod\79); padding: var(--izzy-space-inline-m\64 ); }` + '\n')).toEqual([]);
  });

  it('feeds and the file’s own definitions use the decoded name, whichever side is escaped', async () => {
    expect(await warnings(String.raw`.a { font-weight: var(--w\65 ight); }` + '\n:root { --weight: 950; }\n')).toEqual([[RO, 1], [RC, 2]]);
    expect(await warnings(String.raw`:root { --w\65 ight: 950; }` + '\n.a { font-weight: var(--weight); }\n')).toEqual([[RC, 1], [RO, 2]]);
    expect(await warnings(String.raw`:root { --w\65 ight: var(--izzy-font-weight-body); }` + '\n.a { font-weight: var(--weight); }\n')).toEqual([]);
  });

  it('an escaped standard property name is that property', async () => {
    expect(await warnings(String.raw`.a { font-weigh\74: 950; }` + '\n')).toEqual([[RO, 1]]);
  });
});

describe('escaped names in templates and Tailwind classes (round 2 row 4)', () => {
  const project: WebProject = { ...classifyProject({}, {}), root: fixtureRoot, dir: fixtureRoot };
  const scope = { index: indexRegistry(registry), prefix: registry.prefix, feeds: new Map() };
  const rules = async (file: string, code: string) => checkSites(await extractSites(file, code, project), scope).map((f) => [f.rule, f.line]);
  const TRD = 'web/registry-redeclared';

  it('a JSX style object key and a style string', async () => {
    expect(await rules('A.tsx', String.raw`export const A = () => <i style={{ '--izzy-font-weight-bod\\79': 950 }} />;` + '\n')).toEqual([[TRD, 1]]);
    expect(await rules('B.tsx', String.raw`export const B = () => <i style={'--izzy-font-weight-bod\\79: 950'} />;` + '\n')).toEqual([[TRD, 1]]);
  });

  it('a Tailwind arbitrary property, and an escaped standard property in one', async () => {
    expect(await rules('A.tsx', String.raw`export const A = () => <i className="[--izzy-font-weight-bod\79:950]" />;` + '\n')).toEqual([[TRD, 1]]);
    expect(await rules('B.tsx', String.raw`export const B = () => <i className="[font-weigh\74:950]" />;` + '\n')).toEqual([['web/tailwind-arbitrary-value', 1]]);
  });

  it('a Vue style binding, a Svelte style directive and a Svelte component prop', async () => {
    expect(await rules('A.vue', String.raw`<template>
  <i :style="{ '--izzy-font-weight-bod\\79': '950' }" />
</template>
`)).toEqual([[TRD, 2]]);
    expect(await rules('A.svelte', String.raw`<i style:--izzy-font-weight-bod\79="950"></i>` + '\n')).toEqual([[TRD, 1]]);
    expect(await rules('B.svelte', String.raw`<Card --izzy-font-weight-bod\79="950" />` + '\n')).toEqual([[TRD, 1]]);
  });

  it('a template use feeds the decoded name across the run', async () => {
    const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'izzy-escaped-names-')));
    try {
      const sources = { 'a.css': ':root { --weight: 950; }\n', 'B.tsx': String.raw`export const B = () => <i style={{ fontWeight: 'var(--w\\65 ight)' }} />;` + '\n' };
      for (const [file, text] of Object.entries(sources)) writeFileSync(path.join(dir, file), text);
      const p: WebProject = { ...classifyProject({}, {}), root: dir, dir: fixtureRoot };
      const facts = await collectScope(Object.entries(sources).map(([file, text]) => ({ path: file, text })), p);
      expect([...facts.feeds.keys()]).toEqual(['--weight']);
      const run = await runStylelint(p, ['a.css'], { registry: await loadRegistry(fixtureRoot), tailwind: {}, generated: [], compile: false, ...facts });
      expect(run.findings.map((f) => [f.file, f.line, f.rule])).toEqual([['a.css', 1, 'web/no-raw-custom-property']]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
