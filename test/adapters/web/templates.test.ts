import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { classifyProject, type WebProject } from '../../../src/adapters/web/project.js';
import { indexRegistry, type Registry, type RegistryToken } from '../../../src/core/registry.js';
import { ToolMissingError } from '../../../src/adapters/web/tools.js';
import {
  checkSites, extractSites, scriptBlocks, styleBlocks, type StyleSite,
} from '../../../src/adapters/web/source/templates/index.js';

const repoRoot = path.resolve(fileURLToPath(new URL('../../..', import.meta.url)));
const fixtures = path.join(repoRoot, 'test/fixtures/web-templates');
const project: WebProject = { ...classifyProject({}, {}), root: repoRoot, dir: repoRoot };

// Test inputs: a minimal registry with prefix `izzy`.
const tok = (name: string, type: RegistryToken['type']): RegistryToken => ({
  name, type, tier: 'semantic', names: { web: `--izzy-${name.replace(/\./g, '-')}`, ios: name, android: name }, aliases: [],
});
const registry: Registry = {
  version: 1,
  prefix: 'izzy',
  tokens: [tok('color.text.default', 'color'), tok('color.surface.page', 'color'), tok('space.inline.md', 'dimension')],
  generated: { web: [], ios: [], android: [] },
};
const scope = { index: indexRegistry(registry), feeds: new Set<string>() };

async function read(file: string): Promise<string> {
  return readFile(path.join(fixtures, file), 'utf8');
}
async function findings(file: string, locals?: ReadonlyMap<string, string>) {
  const sites = await extractSites(file, await read(file), project);
  return checkSites(sites, scope, locals).map((f) => [f.rule, f.line]);
}
const R = 'web/registry-only';
const A = 'web/tailwind-arbitrary-value';
const D = 'web/style-dynamic-value';

describe('checkSites(extractSites(...)) on the fixtures', () => {
  it('Button.tsx', async () => {
    expect(await findings('Button.tsx')).toEqual([[R, 10], [R, 11], [D, 14], [A, 15], [A, 15], [A, 16]]);
  });
  it('Card.jsx has none', async () => {
    expect(await findings('Card.jsx')).toEqual([]);
  });
  it('Page.astro', async () => {
    expect(await findings('Page.astro')).toEqual([[R, 5], [A, 5]]);
  });
  it('Nav.vue', async () => {
    expect(await findings('Nav.vue')).toEqual([[R, 5]]);
  });
  it('Item.svelte', async () => {
    expect(await findings('Item.svelte')).toEqual([[R, 4]]);
  });
  it('page.html', async () => {
    expect(await findings('page.html')).toEqual([[A, 3]]);
  });
});

describe('extractSites', () => {
  it('describes the sites it finds', async () => {
    const sites = await extractSites('Button.tsx', await read('Button.tsx'), project);
    const first = sites[0] as StyleSite;
    expect(first).toMatchObject({ file: 'Button.tsx', line: 10, symbol: 'Button', kind: 'style', property: 'padding', value: '13px' });
    expect(sites.find((s) => s.line === 14)).toMatchObject({ dynamic: true, property: 'padding' });
    expect(sites.filter((s) => s.line === 15).map((s) => [s.kind, s.property, s.value])).toEqual([
      ['class', 'padding', '13px'],
      ['class', 'background-color', '#777'],
      ['class', 'color', 'var(--izzy-color-text-default)'],
    ]);
  });

  it('checks only the final unit of a template literal and ignores unconstrained properties', async () => {
    const code = [
      'export const A = () => <>',
      '<i style={{ inlineSize: `${a}%` }} />',
      '<i style={{ padding: `${a}px` }} />',
      '<i style={{ transform: `translate(${a}px)`, color: `var(--izzy-${n})` }} />',
      '</>;',
    ].join('\n');
    const sites = await extractSites('A.tsx', code, project);
    expect(checkSites(sites, scope).map((f) => [f.rule, f.line])).toEqual([[R, 3]]);
  });

  it('resolves a conditional to both branches and treats unitless numbers as unitless', async () => {
    const code = 'export const A = () => <i style={{ fontWeight: 700, padding: a ? 4 : "var(--izzy-space-inline-md)" }} />;\n';
    const sites = await extractSites('A.tsx', code, project);
    expect(sites.map((s) => [s.property, s.value])).toEqual([['font-weight', '700'], ['padding', '4px'], ['padding', 'var(--izzy-space-inline-md)']]);
  });

  it('does not trust a name that is bound twice', async () => {
    const code = 'const gap = 13;\nexport const A = ({ gap }) => <i style={{ gap }} />;\n';
    const sites = await extractSites('A.tsx', code, project);
    expect(sites.map((s) => s.dynamic)).toEqual([true]);
  });

  it('finds class strings in cva, clsx and template literals', async () => {
    const code = [
      "const v = cva('p-[3px]', { variants: { size: { sm: 'm-[5px]' } } });",
      "export const A = () => <i className={clsx('gap-[2px]', { 'w-[9px]': on })} />;",
      'export const B = () => <i className={`h-[4px] ${x}`} />;',
    ].join('\n');
    const sites = await extractSites('A.tsx', code, project);
    expect(sites.map((s) => [s.line, s.snippet])).toEqual([[1, 'p-[3px]'], [1, 'm-[5px]'], [2, 'gap-[2px]'], [2, 'w-[9px]'], [3, 'h-[4px]']]);
  });

  it('reads Vue :class objects, Svelte class expressions and directives', async () => {
    const vue = '<template>\n  <i :class="{ \'p-[3px]\': on }" v-bind:style="{ gap: g }" />\n</template>\n';
    const vs = await extractSites('A.vue', vue, project);
    expect(vs.map((s) => [s.line, s.kind, s.snippet])).toEqual([[2, 'class', 'p-[3px]'], [2, 'style', 'gap: g']]);
    const svelte = '<i class="a {on ? \'p-[3px]\' : \'\'}" class:m-[2px]={on} style:gap={g}></i>\n';
    const ss = await extractSites('A.svelte', svelte, project);
    expect(ss.map((s) => [s.kind, s.snippet])).toEqual([['class', 'p-[3px]'], ['class', 'm-[2px]'], ['style', 'style:gap={g}']]);
  });

  it('judges Vue sites against per-file locals', async () => {
    const vue = '<template>\n  <i :style="{ padding: \'var(--gap)\' }" />\n</template>\n';
    const sites = await extractSites('A.vue', vue, project);
    expect(checkSites(sites, scope).map((f) => f.rule)).toEqual([R]);
    expect(checkSites(sites, scope, new Map([['--gap', 'var(--izzy-space-inline-md)']]))).toEqual([]);
  });

  it('gives every finding its file, symbol, snippet and a stage of source', async () => {
    const sites = await extractSites('Nav.vue', await read('Nav.vue'), project);
    const [f] = checkSites(sites, scope);
    expect(f).toMatchObject({ rule: R, scope: 'web', stage: 'source', file: 'Nav.vue', line: 5, symbol: 'nav' });
    expect(f?.snippet).toBe("padding: '13px'");
  });

  it('returns no sites for a file kind it does not scan', async () => {
    expect(await extractSites('a.css', 'a { padding: 13px }', project)).toEqual([]);
  });

  it('throws ToolMissingError when the parser is not installed', async () => {
    const nowhere: WebProject = { ...project, root: '/', dir: '/nonexistent-izzy-project' };
    // vue resolves from the project dir only; the kit has no fallback for it
    await expect(extractSites('A.vue', '<template><i/></template>', nowhere)).rejects.toBeInstanceOf(ToolMissingError);
  });
});

describe('scriptBlocks and styleBlocks', () => {
  it('Page.astro: frontmatter and <script>, then the <style> contents', async () => {
    const text = await read('Page.astro');
    const blocks = await scriptBlocks('Page.astro', text, project);
    expect(blocks.map((b) => b.lang)).toEqual(['ts', 'ts']);
    expect(blocks[0]?.code).toContain("const title = 'x';");
    expect(blocks[1]?.code).toContain('const el = document.body;');
    const styles = await styleBlocks('Page.astro', text, project);
    expect(styles).toHaveLength(1);
    expect(styles[0]).toContain('div { color: var(--izzy-color-text-default); }');
  });

  it('Nav.vue and Item.svelte', async () => {
    expect((await scriptBlocks('Nav.vue', await read('Nav.vue'), project))[0]).toMatchObject({ lang: 'ts' });
    expect((await scriptBlocks('Item.svelte', await read('Item.svelte'), project))[0]).toMatchObject({ lang: 'ts' });
    expect((await styleBlocks('Nav.vue', await read('Nav.vue'), project))[0]).toContain('nav { color');
    expect((await styleBlocks('Item.svelte', await read('Item.svelte'), project))[0]).toContain('li { color');
    expect((await styleBlocks('page.html', await read('page.html'), project))[0]).toContain('p { color');
  });

  it('script files are one block, and have no style blocks', async () => {
    const text = await read('Button.tsx');
    expect(await scriptBlocks('Button.tsx', text, project)).toEqual([{ code: text, lang: 'tsx' }]);
    expect(await styleBlocks('Button.tsx', text, project)).toEqual([]);
    // .js may hold JSX (Next, Vite, webpack), so it is read as JSX, as the module graph and the ESLint packs read it
    expect(await scriptBlocks('a.js', 'x', project)).toEqual([{ code: 'x', lang: 'jsx' }]);
  });
});

// Fix round 1 (review): binding rules, template scopes, string styles, aliases and spreads.
describe('bindings that shadow a const', () => {
  const rules = async (file: string, code: string) =>
    checkSites(await extractSites(file, code, project), scope).map((f) => f.rule);

  it('an import counts as a binding', async () => {
    const raw = "import { pad } from './pad';\nexport const A = () => { const pad = 13; return <i style={{ padding: pad }} />; };\n";
    expect((await extractSites('A.tsx', raw, project)).map((x) => [x.value, x.dynamic])).toEqual([['pad', true]]);
    const token = "import { pad } from './pad';\nexport const A = () => { const pad = 'var(--izzy-space-inline-md)'; return <i style={{ padding: pad }} />; };\n";
    expect(await rules('A.tsx', token)).toEqual([D]);
  });

  it('function, class, enum and namespace declarations count as bindings', async () => {
    for (const decl of ['function pad() {}', 'class pad {}', 'enum pad { X }', 'namespace pad { export const x = 1; }']) {
      const code = `${decl}\nexport const A = () => { const pad = 13; return <i style={{ padding: pad }} />; };\n`;
      expect(await rules('A.tsx', code), decl).toEqual([D]);
    }
  });

  const vueCases: [string, string][] = [
    ['v-for alias', '<i v-for="gap in list" :style="{ gap }" />'],
    ['v-for with index', '<i v-for="(gap, index) in list" :style="{ gap }" />'],
    ['v-for destructuring', '<i v-for="{ gap } of list" :style="{ gap }" />'],
    ['v-slot', '<Comp v-slot="{ gap }"><i :style="{ gap }" /></Comp>'],
    ['# shorthand', '<Comp #default="{ gap }"><i :style="{ gap }" /></Comp>'],
    ['slot-scope', '<Comp><template slot-scope="{ gap }"><i :style="{ gap }" /></template></Comp>'],
  ];
  const vueScript = '<script setup lang="ts">\nconst gap = 13;\n</script>\n';
  it('Vue: the script const resolves outside a template scope', async () => {
    const sites = await extractSites('A.vue', `${vueScript}<template><i :style="{ gap }" /></template>\n`, project);
    expect(sites.map((x) => [x.value, x.dynamic])).toEqual([['13', undefined]]);
  });
  it.each(vueCases)('Vue %s makes the name dynamic', async (_n, markup) => {
    const sites = await extractSites('A.vue', `${vueScript}<template>${markup}</template>\n`, project);
    expect(sites.map((x) => x.dynamic)).toEqual([true]);
  });

  const svelteCases: [string, string][] = [
    ['each', '{#each list as gap}<i style:gap={gap}></i>{/each}'],
    ['each with index', '{#each list as item, gap}<i style:gap={gap}></i>{/each}'],
    ['each destructuring', '{#each list as { gap }}<i style:gap={gap}></i>{/each}'],
    ['@const', '{#if x}{@const gap = 5}<i style:gap={gap}></i>{/if}'],
    ['snippet parameter', '{#snippet row(gap)}<i style:gap={gap}></i>{/snippet}'],
    ['await then', '{#await p then gap}<i style:gap={gap}></i>{/await}'],
    ['await catch', '{#await p}{:catch gap}<i style:gap={gap}></i>{/await}'],
    ['let: directive', '<Comp let:gap><i style:gap={gap}></i></Comp>'],
  ];
  const svelteScript = '<script lang="ts">\n  const gap = 13;\n</script>\n';
  it('Svelte: the script const resolves outside a template scope', async () => {
    const sites = await extractSites('A.svelte', `${svelteScript}<i style:gap={gap}></i>\n`, project);
    expect(sites.map((x) => [x.value, x.dynamic])).toEqual([['13', undefined]]);
  });
  it.each(svelteCases)('Svelte %s makes the name dynamic', async (_n, markup) => {
    const sites = await extractSites('A.svelte', `${svelteScript}${markup}\n`, project);
    expect(sites.map((x) => x.dynamic)).toEqual([true]);
  });

  it('Vue counts bindings across <script> and <script setup> together', async () => {
    const vue = '<script>\nconst gap = 1;\n</script>\n<script setup>\nconst gap = 13;\n</script>\n<template><i :style="{ gap }" /></template>\n';
    expect((await extractSites('A.vue', vue, project)).map((x) => x.dynamic)).toEqual([true]);
  });
});

describe('string-valued and object-shaped style expressions', () => {
  const rules = async (file: string, code: string) =>
    checkSites(await extractSites(file, code, project), scope).map((f) => f.rule);

  it('parses a string or an expression-free template as declarations', async () => {
    const str = 'export const A = () => <i style={"padding: 13px; color: var(--izzy-color-text-default)"} />;\n';
    expect((await extractSites('A.tsx', str, project)).map((x) => [x.property, x.value])).toEqual([
      ['padding', '13px'], ['color', 'var(--izzy-color-text-default)'],
    ]);
    expect(await rules('A.tsx', str)).toEqual([R]);
    expect(await rules('A.tsx', 'export const A = () => <i style={`padding: 13px`} />;\n')).toEqual([R]);
    expect(await rules('A.vue', '<template><i :style="\'padding: 13px\'" /></template>\n')).toEqual([R]);
  });

  it('a template literal with ${} is dynamic', async () => {
    const code = 'export const A = ({ n }) => <i style={`padding: ${n}px`} />;\n';
    expect(await rules('A.tsx', code)).toEqual([D]);
  });

  it('checks spread object literals; a computed key is dynamic', async () => {
    expect(await rules('A.tsx', 'export const A = () => <i style={{ ...{ padding: 13 } }} />;\n')).toEqual([R]);
    expect(await rules('A.tsx', 'export const A = ({ k }) => <i style={{ [k]: 1 }} />;\n')).toEqual([D]);
  });

  it('resolves a once-bound const object; any other style value is a dynamic site', async () => {
    expect(await rules('A.tsx', 'const sx = { padding: 13 };\nexport const A = () => <i style={sx} />;\n')).toEqual([R]);
    expect(await rules('A.tsx', 'export const A = ({ sx }) => <i style={sx} />;\n')).toEqual([D]);
    expect(await rules('A.tsx', 'export const A = () => <i style={make()} />;\n')).toEqual([D]);
    expect(await rules('A.tsx', 'export const A = ({ sx }) => <i style={{ ...sx }} />;\n')).toEqual([D]);
  });

  it('a Vue script const object is resolved with the right line', async () => {
    const vue = '<script setup>\nconst sx = {\n  padding: 13,\n};\n</script>\n<template><i :style="sx" /></template>\n';
    const [f] = checkSites(await extractSites('A.vue', vue, project), scope);
    expect(f).toMatchObject({ rule: R, line: 3 });
  });
});

describe('class helpers', () => {
  it('knows cx and aliased imports', async () => {
    const code = [
      "import { clsx as c } from 'clsx';",
      "import { cva as v } from 'class-variance-authority';",
      "import merge from 'classnames';",
      "export const A = () => <i className={c('p-[1px]', cx('m-[2px]'))} />;",
      "const x = v('gap-[3px]', { variants: { s: { a: 'w-[4px]' } } });",
      "const y = merge('h-[5px]');",
    ].join('\n');
    const sites = await extractSites('A.tsx', code, project);
    expect(sites.map((x) => x.snippet)).toEqual(['p-[1px]', 'm-[2px]', 'gap-[3px]', 'w-[4px]', 'h-[5px]']);
  });
});
