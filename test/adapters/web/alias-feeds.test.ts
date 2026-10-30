// PR #13 round 2, row 3: what a custom property or preprocessor variable feeds reaches, transitively, every name its
// definitions refer to, so a clean definition can't mask a raw value one alias away. Every stylesheet, script and
// registry below is a test input.
import { createRequire } from 'node:module';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import stylelint from 'stylelint';
import { describe, expect, it } from 'vitest';
import { indexRegistry, loadRegistry, type Registry } from '../../../src/core/registry.js';
import { collectScope } from '../../../src/adapters/web/source/feeds.js';
import { runStylelint, type ToolRun } from '../../../src/adapters/web/source/stylelint-run.js';
import { pluginPath, RULES } from '../../../src/adapters/web/source/stylelint-plugin.js';
import { checkSites, extractSites } from '../../../src/adapters/web/source/templates/index.js';
import { classifyProject, type WebProject } from '../../../src/adapters/web/project.js';
import { fixtureRoot, runOn } from './run-on.js';

const resolvePackage = createRequire(import.meta.url).resolve;

// Test input: a minimal registry with prefix `izzy` and a font weight token.
const registry: Registry = {
  version: 1,
  prefix: 'izzy',
  tokens: [
    { name: 'font.weight.body', type: 'fontWeight', tier: 'semantic', names: { web: '--izzy-font-weight-body', ios: 'x', android: 'x' }, aliases: [] },
    { name: 'space.inline.md', type: 'dimension', tier: 'semantic', names: { web: '--izzy-space-inline-md', ios: 'x', android: 'x' }, aliases: [] },
  ],
  generated: { web: [], ios: [], android: [] },
};

// Lints one file with every izzy-ds rule and no run feeds (as the editor does): only the file's own facts.
async function warnings(code: string, syntax?: 'scss') {
  const res = await stylelint.lint({
    code,
    codeFilename: syntax === undefined ? 'a.css' : 'a.scss',
    config: {
      plugins: [pluginPath()],
      ...(syntax ? { customSyntax: resolvePackage('postcss-scss') } : {}),
      rules: Object.fromEntries(Object.values(RULES).map((r) => [r, [true, { registry }]])),
    },
  });
  expect(res.results[0]!.invalidOptionWarnings).toEqual([]);
  return res.results[0]!.warnings.map((w) => [w.rule, w.line] as const).sort((a, b) => a[1] - b[1] || (a[0] < b[0] ? -1 : 1));
}

const RC = 'izzy-ds/no-raw-custom-property';
const RV = 'izzy-ds/no-raw-preprocessor-variable';
const RO = 'izzy-ds/registry-only';

describe('feeds reach every name an alias chain leads to (round 2 row 3)', () => {
  it('the Codex repro: a clean definition no longer masks `--weight: var(--raw); --raw: 950`', async () => {
    const css = '.ok { --weight: var(--izzy-font-weight-body); }\n.bad {\n  --weight: var(--raw);\n  --raw: 950;\n  font-weight: var(--weight);\n}\n';
    expect(await warnings(css)).toEqual([[RC, 4]]);
  });

  it('a three-hop chain', async () => {
    const css = ':root {\n  --w: var(--x);\n  --x: var(--y);\n  --y: var(--z);\n  --z: 950;\n}\n.a { font-weight: var(--w); }\n';
    expect(await warnings(css)).toEqual([[RC, 5], [RO, 7]]);
  });

  it('a cycle ends, and its raw definition is still judged', async () => {
    const css = ':root {\n  --a: var(--b);\n  --a: var(--a);\n  --b: var(--a);\n  --b: var(--izzy-font-weight-body);\n  --b: 950;\n}\n.a { font-weight: var(--a); }\n';
    expect(await warnings(css)).toEqual([[RC, 6]]);
  });

  it('a math operand stays one along the chain: a factor passes, a raw length does not', async () => {
    expect(await warnings(':root {\n  --w: calc(var(--n) * 2);\n  --n: 3;\n}\n.a { padding: var(--w); }\n')).toEqual([]);
    expect(await warnings(':root {\n  --w: calc(var(--n) * 2);\n  --n: 13px;\n}\n.a { padding: var(--w); }\n')).toEqual([[RC, 3], [RO, 5]]);
  });

  it('a fallback is an alias too', async () => {
    expect(await warnings(':root {\n  --w: var(--missing, var(--raw));\n  --raw: 950;\n}\n.a { font-weight: var(--w); }\n')).toEqual([[RC, 3], [RO, 5]]);
  });

  it('preprocessor variable aliases, and custom properties and variables aliasing each other', async () => {
    expect(await warnings('$w: $raw;\n$raw: 950;\n.a { font-weight: $w; }\n', 'scss')).toEqual([[RV, 2], [RO, 3]]);
    expect(await warnings('$raw: 950;\n:root { --w: #{$raw}; }\n.a { font-weight: var(--w); }\n', 'scss')).toEqual([[RV, 1], [RO, 3]]);
    expect(await warnings(':root { --raw: 950; }\n$w: var(--raw);\n.a { font-weight: $w; }\n', 'scss')).toEqual([[RC, 1], [RO, 3]]);
  });

  it('a parameter default reaches the variable it names', async () => {
    const scss = '$raw: 13px;\n@mixin pad($s: $raw) {\n  padding: $s;\n}\n.a { @include pad; }\n';
    expect(await warnings(scss, 'scss')).toEqual([[RV, 1]]);
  });

  it('a local variable feeds nothing outside its mixin', async () => {
    const scss = '$v: 13px;\n@mixin m($v) {\n  $w: $v;\n  padding: $w;\n}\n';
    expect(await warnings(scss, 'scss')).toEqual([]);
  });
});

describe('across a run (round 2 row 3)', () => {
  const rows = (run: ToolRun) => run.findings.map((f) => [f.file, f.line, f.rule]).sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1));

  it('an alias chain over three stylesheets', async () => {
    const run = await runOn({ 'a.css': ':root { --w: var(--x); }\n', 'b.css': ':root { --x: 950; }\n', 'c.css': '.c { font-weight: var(--w); }\n' });
    expect(rows(run)).toEqual([['b.css', 1, 'web/no-raw-custom-property'], ['c.css', 1, 'web/registry-only']]);
  });

  it('a JSX definition aliases a stylesheet definition, and a stylesheet alias reaches a JSX definition', async () => {
    const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'izzy-alias-feeds-')));
    try {
      const sources = {
        'a.css': ':root { --raw: 950; --v: var(--tone); }\n.a { font-weight: var(--v); }\n',
        'B.tsx': "export const B = () => <i style={{ '--w': 'var(--raw)', fontWeight: 'var(--w)' }} />;\n",
        'C.tsx': "export const C = () => <i style={{ '--tone': 950 }} />;\n",
      };
      for (const [file, text] of Object.entries(sources)) writeFileSync(path.join(dir, file), text);
      const p: WebProject = { ...classifyProject({}, {}), root: dir, dir: fixtureRoot };
      const scope = await collectScope(Object.entries(sources).map(([file, text]) => ({ path: file, text })), p);
      const run = await runStylelint(p, ['a.css'], { registry: await loadRegistry(fixtureRoot), tailwind: {}, generated: [], compile: false, ...scope });
      expect(rows(run)).toEqual([['a.css', 1, 'web/no-raw-custom-property'], ['a.css', 2, 'web/registry-only']]);
      const fxRegistry = await loadRegistry(fixtureRoot);
      const fx = { index: indexRegistry(fxRegistry), prefix: fxRegistry.prefix, feeds: scope.feeds };
      const c = checkSites(await extractSites('C.tsx', sources['C.tsx'], p), fx).map((f) => [f.rule, f.line]);
      expect(c).toEqual([['web/no-raw-custom-property', 1]]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
