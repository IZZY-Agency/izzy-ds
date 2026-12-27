import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { classifyProject, type WebProject } from '../../../src/adapters/web/project.js';
import { indexRegistry, type Registry, type RegistryToken } from '../../../src/core/registry.js';
import { ToolMissingError } from '../../../src/adapters/web/tools.js';
import { forAliases } from '../../../src/adapters/web/source/templates/vue.js';
import {
  checkSites, classTokens, extractSites, scriptBlocks, styleBlocks, type StyleSite,
} from '../../../src/adapters/web/source/templates/index.js';
import { leastOf, logCost } from '../../helpers/cpu.js';
import { limit } from '../../helpers/limits.js';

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
const scope = { index: indexRegistry(registry), feeds: new Map(), prefix: registry.prefix };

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
    // line 4's var() built at run time is a dynamic site (PR #13 row 12); its static parts hold nothing raw
    const code = [
      'export const A = () => <>',
      '<i style={{ inlineSize: `${a}%` }} />',
      '<i style={{ padding: `${a}px` }} />',
      '<i style={{ transform: `translate(${a}px)`, color: `var(--izzy-${n})` }} />',
      '</>;',
    ].join('\n');
    const sites = await extractSites('A.tsx', code, project);
    expect(checkSites(sites, scope).map((f) => [f.rule, f.line])).toEqual([[R, 3], [D, 4]]);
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

describe('dynamic var() templates (PR #13 row 12)', () => {
  const found = async (code: string) => checkSites(await extractSites('A.tsx', code, project), scope).map((f) => [f.rule, f.line, f.message]);

  it('keeps a dynamic site and judges the static fallback', async () => {
    const code = 'export const A = ({ id }) => <i style={{ color: `var(--missing-${id}, red)` }} />;\n';
    expect(await found(code)).toEqual([
      [D, 1, 'Dynamic value "`var(--missing-${id}, red)`" in "color" cannot be checked; use a design token (var(--izzy-<token>)) or a static registry value.'],
      [R, 1, 'Raw fallback "red" in "color"; a var() fallback must be a token too.'],
    ]);
  });

  it('a token fallback leaves only the dynamic site', async () => {
    const code = 'export const A = ({ id }) => <i style={{ color: `var(--izzy-${id}, var(--izzy-color-text-default))` }} />;\n';
    expect((await found(code)).map(([rule]) => rule)).toEqual([D]);
  });

  it('judges a name the source itself writes like the placeholder for the run-time part', async () => {
    const code = 'export const A = ({ x }) => <i style={{ color: `var(--izzy-ds-hole) ${x}` }} />;\n';
    expect((await found(code)).map(([rule, , message]) => [rule, String(message).slice(0, 26)])).toEqual([
      [D, 'Dynamic value "`var(--izzy'],
      [R, '"var(--izzy-ds-hole)" in "'],
    ]);
  });
});

describe('custom-property declarations in JSX, Vue, Svelte and Tailwind (PR #13 row 7)', () => {
  const RD = 'web/registry-redeclared';
  const RC = 'web/no-raw-custom-property';
  const fed = { index: scope.index, prefix: scope.prefix, feeds: new Map([['--gap', new Set(['space'])]]) as never };
  const rules = async (file: string, code: string, s: Parameters<typeof checkSites>[1] = scope) =>
    checkSites(await extractSites(file, code, project), s).map((f) => [f.rule, f.line]);

  it('a JSX style object and a Tailwind arbitrary property redeclaring a registry token', async () => {
    const jsx = "export const A = () => <i style={{ '--izzy-color-text-default': 'red', color: 'var(--izzy-color-text-default)' }} />;\n";
    expect(await rules('A.tsx', jsx)).toEqual([[RD, 1]]);
    const tw = 'export const B = () => <i className="[--izzy-color-text-default:red] text-(--izzy-color-text-default)" />;\n';
    expect(await rules('B.tsx', tw)).toEqual([[RD, 1]]);
  });

  it('a raw definition: judged against what it feeds, and seen by the use in the same file', async () => {
    const raw = "export const C = () => <i style={{ '--gap': '13px', padding: 'var(--gap)' }} />;\n";
    expect(await rules('C.tsx', raw, fed)).toEqual([[RC, 1], [R, 1]]);
    const clean = "export const C = () => <i style={{ '--gap': 'var(--izzy-space-inline-md)', padding: 'var(--gap)' }} />;\n";
    expect(await rules('C.tsx', clean, fed)).toEqual([]);
    expect(await rules('D.tsx', 'export const D = () => <i className="[--gap:13px] p-(--gap)" />;\n', fed)).toEqual([[RC, 1], [A, 1]]);
  });

  it('Vue style bindings and Svelte style directives', async () => {
    expect(await rules('A.vue', "<template>\n  <i :style=\"{ '--gap': '13px' }\" />\n</template>\n", fed)).toEqual([[RC, 2]]);
    expect(await rules('A.svelte', '<i style:--gap="13px"></i>\n', fed)).toEqual([[RC, 1]]);
    expect(await rules('B.svelte', '<i style:--izzy-color-text-default="red"></i>\n')).toEqual([[RD, 1]]);
  });

  it('a Svelte component custom-property prop and an Astro define:vars key', async () => {
    expect(await rules('C.svelte', '<Card --gap="13px" />\n', fed)).toEqual([[RC, 1]]);
    const astro = "---\n---\n<style define:vars={{ gap: '13px', tone: 'var(--izzy-color-text-default)' }}>\n  .a { padding: var(--gap); }\n</style>\n";
    expect(await rules('A.astro', astro, fed)).toEqual([[RC, 3]]);
  });

  it('keeps the case of a custom property name', async () => {
    const sites = await extractSites('A.tsx', "export const A = () => <i style={{ '--myGap': 4 }} />;\n", project);
    expect(sites.map((s) => [s.property, s.value])).toEqual([['--myGap', '4']]);
  });
});

describe('HTML class attributes, however they are quoted (PR #13 row 15)', () => {
  it('reads unquoted, single- and double-quoted class values, from the parsed attributes', async () => {
    const html = [
      '<div class=p-[13px]></div>',
      "<div class='m-[2px]'></div>",
      '<div class="gap-[3px] x"></div>',
      '<p data-x="class=w-[9px]" CLASS=h-[4px]></p>',
      '',
    ].join('\n');
    const sites = await extractSites('a.html', html, project);
    expect(sites.map((s) => [s.line, s.snippet, s.symbol])).toEqual([[1, 'p-[13px]', 'div'], [2, 'm-[2px]', 'div'], [3, 'gap-[3px]', 'div'], [4, 'h-[4px]', 'p']]);
  });
});

describe('the motion rules on inline style sites (unslop plan Task 3)', () => {
  const MOTION = new Set(['web/transition-all', 'web/animated-layout-property', 'web/hover-scale']);
  const motion = async (file: string, code: string) => checkSites(await extractSites(file, code, project), scope).filter((f) => MOTION.has(f.rule));

  it('fails a transition of all at the site its registry findings use', async () => {
    // Test input: `200ms` is a raw duration, so the site has a registry finding too
    const jsx = "export const A = () => <i style={{ transition: 'all 200ms' }} />;\n";
    const all = checkSites(await extractSites('A.tsx', jsx, project), scope);
    const registryOnly = all.find((f) => f.rule === R);
    expect(registryOnly).toBeDefined();
    expect(all.filter((f) => MOTION.has(f.rule))).toEqual([{
      rule: 'web/transition-all',
      scope: 'web',
      stage: 'source',
      message: '"transition: all 200ms" animates every property, layout included; name the properties instead (transition-property: color, background-color, opacity, transform)',
      file: registryOnly!.file,
      line: registryOnly!.line,
      symbol: registryOnly!.symbol,
      snippet: registryOnly!.snippet,
    }]);
  });

  it('fails a transitioned layout property in a Vue style binding and a Svelte style directive', async () => {
    // Test inputs
    const vue = "<template>\n  <i :style=\"{ transition: 'width 200ms' }\" />\n</template>\n";
    expect((await motion('A.vue', vue)).map((f) => [f.rule, f.line])).toEqual([['web/animated-layout-property', 2]]);
    expect((await motion('A.svelte', '<i style:transition="width 200ms"></i>\n')).map((f) => [f.rule, f.line])).toEqual([['web/animated-layout-property', 1]]);
  });

  it('never reads an inline style as hovered', async () => {
    // Test input: a Tailwind scale variable set to a scale-up, which fails only under :hover
    expect(await motion('A.tsx', "export const A = () => <i style={{ '--tw-scale-x': '105%' }} />;\n")).toEqual([]);
  });

  it('passes a template that names a property it may animate, and decides nothing for a value with no static text', async () => {
    // Test inputs
    expect(await motion('A.tsx', 'export const A = ({ ms }) => <i style={{ transition: `opacity ${ms}ms` }} />;\n')).toEqual([]);
    expect(await motion('A.tsx', 'export const A = ({ t }) => <i style={{ transition: t }} />;\n')).toEqual([]);
  });

  it('review item 3: a trailing !important in a Vue style object hides no implicit all', async () => {
    // Test input
    const vue = "<template>\n  <i :style=\"{ transition: '200ms ease !important' }\" />\n</template>\n";
    expect((await motion('A.vue', vue)).map((f) => [f.rule, f.line, f.message])).toEqual([
      ['web/transition-all', 2, '"transition: 200ms ease" names no property, so it transitions all of them; name the properties instead'],
    ]);
  });

  it("review item 4: a template's static text is judged, each run-time part an unknown name or non-zero duration", async () => {
    // Test inputs
    const tsx = (value: string) => `export const A = ({ ms }) => <i style={{ transition: \`${value}\` }} />;\n`;
    expect((await motion('A.tsx', tsx('all ${ms}ms'))).map((f) => [f.rule, f.message])).toEqual([
      ['web/transition-all', '"transition: all …ms" animates every property, layout included; name the properties instead (transition-property: color, background-color, opacity, transform)'],
    ]);
    expect((await motion('A.tsx', tsx('width ${ms}ms'))).map((f) => f.rule)).toEqual(['web/animated-layout-property']);
    expect(await motion('A.tsx', tsx('${ms}ms'))).toEqual([]);
    expect(await motion('A.tsx', tsx('opacity ${ms}ms'))).toEqual([]);
    expect((await motion('A.svelte', '<i style:transition="all {ms}ms"></i>\n')).map((f) => f.rule)).toEqual(['web/transition-all']);
  });

  it("PR #16 row 5: judges a style object's effective transition, on the property that completes it", async () => {
    // Test inputs
    const jsx = "export const A = () => (\n  <i style={{\n    transition: 'width',\n    transitionDuration: '200ms',\n  }} />\n);\n";
    expect((await motion('A.tsx', jsx)).map((f) => [f.rule, f.line, f.snippet])).toEqual([['web/animated-layout-property', 4, "transitionDuration: '200ms'"]]);
    const css = "export const A = () => <i style={'transition: width; transition-duration: 200ms'} />;\n"; // a style string (Solid, Preact)
    expect((await motion('A.tsx', css)).map((f) => f.rule)).toEqual(['web/animated-layout-property']);
    expect(await motion('A.tsx', "export const A = () => <i style={{ transition: 'width' }} />;\n")).toEqual([]);
  });

  // PR #16 round 2, row 8, and round 3, rows 9 and 10: an element's static inline style is one block, in the order it
  // applies, each declaration with its priority
  const at = (found: { rule: string; line?: number }[]) => found.map((f) => [f.rule, f.line]);

  it('row 8: a style string keeps !important, which beats a later normal declaration', async () => {
    // Test inputs
    const vue = (css: string) => `<template>\n  <i :style="'${css}'" />\n</template>\n`;
    expect(await motion('A.vue', vue('transition: width !important; transition-duration: 200ms'))).toEqual([]);
    expect(at(await motion('A.vue', vue('transition: width; transition-duration: 200ms')))).toEqual([['web/animated-layout-property', 2]]);
  });

  it('reads a duration known only at run time as a var() is: unknown, and possibly non-zero', async () => {
    // Test inputs
    expect(at(await motion('A.tsx', "export const A = ({ dur }) => <i style={{ transition: 'width', transitionDuration: dur }} />;\n"))).toEqual([
      ['web/animated-layout-property', 1],
    ]);
    expect(await motion('A.tsx', "export const A = ({ t }) => <i style={{ transition: t, transitionDuration: '200ms' }} />;\n")).toEqual([]);
  });

  it("a Svelte element's style directives reach it together: one block", async () => {
    // Test input
    const svelte = '<i style:transition="width" style:transition-duration="200ms"></i>\n';
    expect(at(await motion('A.svelte', svelte))).toEqual([['web/animated-layout-property', 1]]);
  });

  // PR #16 round 3. Test inputs throughout.
  it("row 9: a Svelte style directive's |important beats a later normal declaration", async () => {
    expect(await motion('A.svelte', '<i style:transition|important="width" style:transition-duration="200ms"></i>\n')).toEqual([]);
    expect(at(await motion('A.svelte', '<i style:transition="width" style:transition-duration="200ms"></i>\n'))).toEqual([['web/animated-layout-property', 1]]);
  });

  it('row 10: a commented !important in a style string is still a priority', async () => {
    const vue = "<template>\n  <i :style=\"'transition: width !/**/important; transition-duration: 200ms'\" />\n</template>\n";
    expect(await motion('A.vue', vue)).toEqual([]);
  });


  it("round 4: a Svelte style attribute's static declarations are judged, an expression in a value a run-time part", async () => {
    expect(at(await motion('A.svelte', '<i style="transition: width 200ms; color: {c}"></i>\n'))).toEqual([['web/animated-layout-property', 1]]);
    expect(at(await motion('A.svelte', '<i style="transition: width {ms}ms"></i>\n'))).toEqual([['web/animated-layout-property', 1]]);
    // an expression where a declaration's name stands may be any declaration: the rendered stage's
    expect(await motion('A.svelte', '<i style="transition: width 200ms; {p}: 0s"></i>\n')).toEqual([]);
  });

  // PR #16 round 4: an inline style is judged only when one place proves it. Each repro below gave a source finding on
  // 4e97987 and gives none now; the rendered stage (Plan 4 Task 12) reads the element's computed transition instead
  // (web/animated-layout-property, web/transition-all).
  describe('round 4: what needs a second place is the rendered stage\'s', () => {
    it('a conditional spread (Codex r2 #4, r3 #6)', async () => {
      const spread = "export const A = ({ disabled }) => (\n  <i style={{ transition: 'width 200ms', ...(disabled && { transitionDuration: '0s' }) }} />\n);\n";
      expect(await motion('A.tsx', spread)).toEqual([]);
      const together = "export const A = ({ a, b }) => (\n  <i style={{\n    ...(a && { transition: 'width' }),\n    ...(b && { transitionDuration: '200ms' }),\n  }} />\n);\n";
      expect(await motion('A.tsx', together)).toEqual([]);
      for (const op of ['||', '??']) {
        const reset = `export const A = ({ x }) => <i style={{ transition: 'width 200ms', ...(x ${op} { transitionDuration: '0s' }) }} />;\n`;
        expect(await motion('A.tsx', reset), op).toEqual([]);
      }
    });

    it('a value chosen at run time', async () => {
      expect(await motion('A.tsx', "export const A = ({ on }) => <i style={{ transition: on ? 'width 1s' : 'none' }} />;\n")).toEqual([]);
      expect(await motion('A.tsx', "export const A = ({ on }) => <i style={{ transition: on ? 'width 200ms' : 'width 300ms' }} />;\n")).toEqual([]);
    });

    it('a shared style object, reused or spread (Codex r2 #5 and #6, r3 #8)', async () => {
      const trans = "const trans = { transition: 'width 200ms' };\n";
      for (const style of ['trans', "{ ...trans, transitionDuration: '0s' }", "{ transitionDuration: '0s', ...trans }", "{ ...trans, transitionDuration: '0s', ...trans }"]) {
        expect(await motion('A.tsx', `${trans}export const A = () => <i style={${style}} />;\nexport const B = () => <b style={trans} />;\n`), style).toEqual([]);
      }
    });

    it('nested guards and deep conditional spreads finish fast (the heap repro)', async () => {
      let value = "{ transition: 'width 200ms' }";
      for (let i = 29; i >= 0; i--) value = `(g${i} && ${value})`;
      const deep = (i: number) => `...(c${i}a ? (c${i}b ? (c${i}c ? { transitionDuration: '${i + 1}ms' } : null) : null) : null)`;
      const spreads = Array.from({ length: 40 }, (_, i) => deep(i)).join(', ');
      // both, in this thread's CPU time, the least of three (round 15, row 7: test/helpers/cpu.ts)
      const m = await leastOf(async () => [
        await motion('A.tsx', `export const A = (p) => <i style={${value}} />;\n`),
        await motion('A.tsx', `export const A = (p) => <i style={{ transition: 'width 0s', ${spreads} }} />;\n`),
      ]);
      logCost('templates: nested guards and deep conditional spreads', m);
      expect(m.value).toEqual([[], []]);
      // CI's most in run 43504684526 (four jobs, 67a5bfa): 5 ms, this Mac's median 1: under the 20 ms floor
      // (test/helpers/cpu.ts)
      expect(m.cpu).toBeLessThan(20);
    });

    it("a computed key, a name the scan can't read, a duplicated key", async () => {
      expect(await motion('A.tsx', "export const A = ({ k }) => <i style={{ transition: 'width 200ms', [k]: '0s' }} />;\n")).toEqual([]);
      expect(await motion('A.tsx', "export const A = ({ rest }) => <i style={{ transition: 'width 200ms', ...rest }} />;\n")).toEqual([]);
      expect(await motion('A.tsx', "export const A = () => <i style={{ transition: 'width 200ms', transitionDuration: '0s', transition: 'width 300ms' }} />;\n")).toEqual([]);
    });

    it("a component's style, and an element with a spread attribute", async () => {
      expect(await motion('A.tsx', "export const A = () => <Box style={{ transition: 'width 200ms' }} />;\n")).toEqual([]);
      expect(await motion('A.tsx', "export const A = (p) => <i {...p} style={{ transition: 'width 200ms' }} />;\n")).toEqual([]);
      expect(await motion('A.vue', "<template>\n  <Box :style=\"{ transition: 'width 200ms' }\" />\n</template>\n")).toEqual([]);
      expect(await motion('A.vue', "<template>\n  <i v-bind=\"attrs\" :style=\"{ transition: 'width 200ms' }\" />\n</template>\n")).toEqual([]);
      expect(await motion('A.svelte', '<i {...p} style:transition="width 200ms"></i>\n')).toEqual([]);
    });
  });

  // PR #16 round 5. Test inputs throughout; each comment names the rendered rule that covers a skipped case.
  describe('round 5: one element, as written', () => {
    it('row 2: a mixed Svelte style beside a comment holding every UTF-16 code unit finishes fast, with one finding', async () => {
      let every = '';
      // valid UTF-8: every code unit outside the surrogates, and 1,024 astral characters whose pairs hold every surrogate
      for (let c = 0; c <= 0xffff; c++) if (c < 0xd800 || c > 0xdfff) every += String.fromCharCode(c);
      for (let k = 0; k < 1024; k++) every += String.fromCodePoint(0x10000 + k * 1024 + k);
      const svelte = `<i style="transition: width 200ms; color: {c}"></i>\n<!-- ${every.replace(/-->/g, '')} -->\n`;
      // in this thread's CPU time, the least of three (round 15, row 7: test/helpers/cpu.ts)
      const m = await leastOf(() => motion('A.svelte', svelte));
      logCost('templates: a mixed Svelte style beside every UTF-16 code unit', m);
      // CI's most in run 43504684526 (four jobs, 67a5bfa): 0 ms, this Mac's median 0.1: under the 20 ms floor
      // (test/helpers/cpu.ts)
      expect(m.cpu).toBeLessThan(20);
      expect(at(m.value)).toEqual([['web/animated-layout-property', 1]]);
    });

    it("rows 4 and 24: a mixed Svelte style reads comments and a commented !important; a finding's snippet is the source", async () => {
      // rendered web/animated-layout-property
      expect(await motion('A.svelte', '<i style="transition: width 200ms; /* reset */ transition-duration: 0s; color: {c}"></i>\n')).toEqual([]);
      const important = await motion('A.svelte', '<i style="transition: width 200ms !/**/important; transition-duration: 0s; color: {c}"></i>\n');
      expect(important.map((f) => [f.rule, f.snippet])).toEqual([['web/animated-layout-property', 'transition: width 200ms !/**/important']]);
      const hole = await motion('A.svelte', '<i style="color: {c}; transition: width {ms}ms"></i>\n');
      expect(hole.map((f) => f.snippet)).toEqual(['transition: width {ms}ms']);
    });

    it('row 3: a Vue same-name :style or :class, or a v-bind object, beside a static style is a bound one', async () => {
      // rendered web/animated-layout-property
      expect(await motion('A.vue', '<template>\n  <i style="transition: width 200ms" :style />\n</template>\n')).toEqual([]);
      expect(await motion('A.vue', '<template>\n  <i style="transition: width 200ms" v-bind:style />\n</template>\n')).toEqual([]);
      expect(await motion('A.vue', '<template>\n  <i v-bind="obj" style="transition: width 200ms" />\n</template>\n')).toEqual([]);
    });

    it('rows 10 and 14: a longhand without a duration, and an all reset, in an inline style', async () => {
      // rendered web/animated-layout-property and web/transition-all
      expect(await motion('A.tsx', "export const A = () => <i style={{ transitionProperty: 'width' }} />;\n")).toEqual([]);
      expect(await motion('A.tsx', "export const A = () => <i style={{ transition: 'width' }} />;\n")).toEqual([]);
      expect(await motion('A.tsx', "export const A = () => <i style={{ transition: 'all 1s', all: 'initial' }} />;\n")).toEqual([]);
      expect(at(await motion('A.tsx', "export const A = () => <i style={{ all: 'initial', transition: 'all 1s' }} />;\n")).map(([rule]) => rule)).toEqual(['web/transition-all']);
      expect(await motion('A.vue', '<template>\n  <i style="transition: all 1s; all: unset" />\n</template>\n')).toEqual([]);
    });

    it("row 16: an Astro element's static style is the template pass's, with the element skips", async () => {
      const astro = '---\nimport Card from "./Card.astro";\n---\n<div style="transition: width 1s"></div>\n<Card style="transition: width 1s" />\n<div {...Astro.props} style="transition: all 1s"></div>\n';
      expect(at(await motion('A.astro', astro))).toEqual([['web/animated-layout-property', 4]]);
    });

    it('rows 25 and 26: a string JSX style is one static inline style; a repeated style attribute is skipped', async () => {
      expect(at(await motion('A.tsx', 'export const A = () => <div style="transition: all 1s" />;\n')).map(([rule]) => rule)).toEqual(['web/transition-all']);
      // a component decides where its style goes: rendered web/transition-all
      expect(await motion('A.tsx', 'export const A = () => <Comp style="transition: all 1s" />;\n')).toEqual([]);
      // the browser's choice between two style attributes: rendered web/animated-layout-property
      expect(await motion('A.tsx', "export const A = () => <div style={{ transition: 'width 1s' }} style={{ transitionDuration: '0s' }} />;\n")).toEqual([]);
    });

    it("row 23: one element's style of 40,000 declarations is judged fast", async () => {
      const decls = Array.from({ length: 40_000 }, (_, i) => `transition-duration: ${i}ms`).join('; ');
      // in this thread's CPU time, the least of three (round 15, row 7: test/helpers/cpu.ts)
      const m = await leastOf(() => motion('A.tsx', `export const A = () => <div style={'transition-property: width; ${decls}'} />;\n`));
      logCost("templates: one element's style of 40,000 declarations", m);
      // CI's most in run 43504684526 (four jobs, 67a5bfa): 508.8 ms, this Mac's median 160; the bound is 2.5 times
      // that, rounded up (test/helpers/cpu.ts)
      expect(m.cpu).toBeLessThan(1280);
    }, limit(30_000)); // four runs: over five times CI's wall median for them
  });

  // PR #16 round 6 (Codex rows 1, 3 and 8; the confirm's 5 and 20). Test inputs throughout.
  describe('round 6: one element, as written', () => {
    it('row 1: 12,000 expressions beside a long digit run finish fast in a 256 MB child, and keep the certain finding', () => {
      // the child loads the source as Codex's repro does: `.js` imports resolved to the `.ts` files beside them
      const script = `
        const { registerHooks } = await import('node:module');
        const { existsSync } = await import('node:fs');
        registerHooks({ resolve(s, c, next) {
          if (s.startsWith('.') && s.endsWith('.js') && c.parentURL?.includes('/src/')) {
            const u = new URL(s.slice(0, -3) + '.ts', c.parentURL);
            if (existsSync(u)) return { url: u.href, shortCircuit: true };
          }
          return next(s, c);
        } });
        const repo = ${JSON.stringify(repoRoot)};
        const t = await import(repo + '/src/adapters/web/source/templates/index.ts');
        const { classifyProject } = await import(repo + '/src/adapters/web/project.ts');
        const { indexRegistry } = await import(repo + '/src/core/registry.ts');
        const project = { ...classifyProject({}, {}), root: repo, dir: repo };
        const scope = { index: indexRegistry({ version: 1, prefix: 'izzy', tokens: [], generated: { web: [], ios: [], android: [] } }), feeds: new Map(), prefix: 'izzy' };
        const input = '<!-- izzy-ds-hole-' + '1'.repeat(24000) + ' -->\\n<i style="transition: width 200ms; color: ' + '{c}'.repeat(12000) + '"></i>\\n';
        const cpu = () => { const { user, system } = process.threadCpuUsage(); return (user + system) / 1000; };
        // one warm run, then the least of three, in this thread's CPU and wall ms (round 15, row 7: test/helpers/cpu.ts)
        const least = async (run) => {
          let value = await run();
          let best = { ms: Infinity, cpu: Infinity };
          for (let i = 0; i < 3; i++) {
            const [w, c] = [performance.now(), cpu()];
            value = await run();
            best = { ms: Math.min(best.ms, performance.now() - w), cpu: Math.min(best.cpu, cpu() - c) };
          }
          return { ...best, value };
        };
        const m = await least(async () => t.checkSites(await t.extractSites('A.svelte', input, project), scope).map((f) => [f.rule, f.line]));
        console.log(JSON.stringify({ ms: m.ms, cpu: m.cpu, found: m.value }));
      `;
      const child = spawnSync(process.execPath, ['--max-old-space-size=256', '--input-type=module', '-e', script], { encoding: 'utf8', timeout: 30_000, killSignal: 'SIGKILL' });
      expect(child.status, child.stderr.slice(0, 400)).toBe(0);
      const { ms, cpu, found } = JSON.parse(child.stdout.trim().split('\n').pop()!) as { ms: number; cpu: number; found: [string, number][] };
      expect(found).toEqual([['web/animated-layout-property', 2]]);
      // its cost in the child's own CPU time; the wall time only a hang guard (round 15, row 7: test/helpers/cpu.ts)
      logCost('templates: 12,000 expressions beside a long digit run', { cpu, wall: ms });
      // CI's most in run 43504684526 (four jobs, 67a5bfa): 48 ms, this Mac's median 25; the bound, already over 2.5
      // times that, stays (test/helpers/cpu.ts); the wall guard over five times CI's wall median
      expect(cpu).toBeLessThan(140);
      expect(ms).toBeLessThan(1000);
    }, 60_000);

    it('row 8: a mixed Svelte style with entities reads them decoded', async () => {
      const found = await motion('A.svelte', '<i style="transition: width 1s; font-family: &quot;Arial&quot;; color: {c}"></i>\n');
      expect(found.map((f) => [f.rule, f.snippet])).toEqual([['web/animated-layout-property', 'transition: width 1s']]);
    });

    it("row 20 (X7): a top-level comment in a mixed Svelte style is no declaration", async () => {
      expect(at(await motion('A.svelte', '<i style="transition: width 200ms; /* note */ color: {c}"></i>\n'))).toEqual([['web/animated-layout-property', 1]]);
    });

    it('row 3: a Svelte style:all directive resets the static transition', async () => {
      // static plus a directive touching motion: rendered web/transition-all
      expect(await motion('A.svelte', '<i style="transition: all 1s" style:all="initial"></i>\n')).toEqual([]);
      expect(await motion('A.svelte', '<i style:transition="all 1s" style:all="initial"></i>\n')).toEqual([]);
      expect(at(await motion('A.svelte', '<i style:all="initial" style:transition="all 1s"></i>\n')).map(([rule]) => rule)).toEqual(['web/transition-all']);
    });

    it("row 15's audit: a v-for's aliases are read in linear time, and still shadow a script binding", async () => {
      // Vue's own compiler-sfc parse of the same template runs a similar pattern (forAliasRE) and is far slower still:
      // that is the project's vue, upstream of the scan
      // in this thread's CPU time, the least of five (round 15, row 7: test/helpers/cpu.ts)
      const m = await leastOf(() => forAliases(`a${' '.repeat(160_000)}x`), 5);
      logCost("templates: a v-for's aliases after 160 KB", m);
      expect(m.value).toBeNull();
      // CI's most in run 43504684526 (four jobs, 67a5bfa): 0 ms, this Mac's median 0.05: under the 20 ms floor
      // (test/helpers/cpu.ts)
      expect(m.cpu).toBeLessThan(20);
      expect(forAliases('(item, i)  in  items')).toBe('(item, i)');
      const vue = "<script setup>\nconst s = { transition: 'width 1s' };\n</script>\n<template>\n  <i v-for=\"s in items\" :style=\"s\" />\n</template>\n";
      expect(await motion('A.vue', vue)).toEqual([]);
    });

    it("row 13 (the confirm's 5): a repeated HTML style attribute is the browser's choice; one alone is judged here", async () => {
      // rendered web/animated-layout-property
      expect(await motion('A.html', '<p style="transition: none" style="transition: width 1s">x</p>\n')).toEqual([]);
      expect(await motion('A.html', '<p style="transition: width 1s" style="transition: none">x</p>\n')).toEqual([]);
      expect(at(await motion('A.html', '<p style="transition: width 1s">x</p>\n'))).toEqual([['web/animated-layout-property', 1]]);
    });
  });

  // PR #16 round 7 (Codex rows 1, 3, 4 and 16; the confirm's 1 and 14; the confirm's mutants R3 and R4). Test inputs
  // throughout; each skipped case names the rendered rule that reads it instead.
  describe('round 7: one element, as written', () => {
    // runs `body` in a child with a 256 MB heap, loading the source as Codex's repro does (`.js` imports resolved to the
    // `.ts` files beside them), with `t` (the template scanner), `project` and `scope`; its last line of output is JSON
    const inChild = (body: string) => {
      const script = `
        const { registerHooks } = await import('node:module');
        const { existsSync } = await import('node:fs');
        registerHooks({ resolve(s, c, next) {
          if (s.startsWith('.') && s.endsWith('.js') && c.parentURL?.includes('/src/')) {
            const u = new URL(s.slice(0, -3) + '.ts', c.parentURL);
            if (existsSync(u)) return { url: u.href, shortCircuit: true };
          }
          return next(s, c);
        } });
        const repo = ${JSON.stringify(repoRoot)};
        const t = await import(repo + '/src/adapters/web/source/templates/index.ts');
        const { classifyProject } = await import(repo + '/src/adapters/web/project.ts');
        const { indexRegistry } = await import(repo + '/src/core/registry.ts');
        const project = { ...classifyProject({}, {}), root: repo, dir: repo };
        const scope = { index: indexRegistry({ version: 1, prefix: 'izzy', tokens: [], generated: { web: [], ios: [], android: [] } }), feeds: new Map(), prefix: 'izzy' };
        ${body}
      `;
      const child = spawnSync(process.execPath, ['--max-old-space-size=256', '--input-type=module', '-e', script], { encoding: 'utf8', timeout: 20_000, killSignal: 'SIGKILL' });
      expect(child.status, `${child.signal ?? ''} ${child.stderr.slice(0, 400)}`).toBe(0);
      return JSON.parse(child.stdout.trim().split('\n').pop()!) as Record<string, unknown>;
    };

    it("row 1: 12,000 nested style attributes finish in linear time in a 256 MB child: no element copies its ancestors' tags", () => {
      const out = inChild(`
        const input = '<i style="">'.repeat(12000) + '</i>'.repeat(12000);
        const cpu = () => { const { user, system } = process.threadCpuUsage(); return (user + system) / 1000; };
        // one warm run, then the least of three, in this thread's CPU and wall ms (round 15, row 7: test/helpers/cpu.ts)
        const least = async (run) => {
          let value = await run();
          let best = { ms: Infinity, cpu: Infinity };
          for (let i = 0; i < 3; i++) {
            const [w, c] = [performance.now(), cpu()];
            value = await run();
            best = { ms: Math.min(best.ms, performance.now() - w), cpu: Math.min(best.cpu, cpu() - c) };
          }
          return { ...best, value };
        };
        const m = await least(() => t.extractSites('A.html', input, project));
        console.log(JSON.stringify({ ms: m.ms, cpu: m.cpu, sites: m.value.length }));
      `) as { ms: number; cpu: number; sites: number };
      expect(out.sites).toBe(0);
      // its cost in the child's own CPU time; the wall time only a hang guard (round 15, row 7: test/helpers/cpu.ts)
      logCost('templates: 12,000 nested style attributes', { cpu: out.cpu, wall: out.ms });
      // CI's most in run 43504684526 (four jobs, 67a5bfa): 47.7 ms, this Mac's median 17; the bound is 2.5 times that,
      // rounded up (test/helpers/cpu.ts); the wall guard over five times CI's wall median
      expect(out.cpu).toBeLessThan(120);
      expect(out.ms).toBeLessThan(1000);
    }, limit(30_000));

    it('row 1: a site still names its whole tag path', async () => {
      const found = await motion('A.html', '<div><p><i style="transition: width 1s"></i></p></div>\n');
      expect(found.map((f) => f.symbol)).toEqual(['div>p>i']);
      const vue = await motion('A.vue', '<template><div><p><i style="transition: width 1s"></i></p></div></template>\n');
      expect(vue.map((f) => f.symbol)).toEqual(['div>p>i']);
    });

    it('row 3: a Svelte style holding an entity, with 16,000 declarations (160 KB), is read in linear time', async () => {
      await extractSites('A.svelte', '<i style="color:{c}"></i>', project); // the compiler loaded
      const input = `<i style="font-family: &quot;Arial&quot;;${'color:red;'.repeat(16_000)}opacity:{o}"></i>`;
      // in this thread's CPU time, the least of three (round 15, row 7: test/helpers/cpu.ts)
      const m = await leastOf(() => extractSites('A.svelte', input, project));
      logCost('templates: a Svelte style with an entity and 16,000 declarations', m);
      // CI's most in run 43504684526 (four jobs, 67a5bfa): 45.9 ms, this Mac's median 12; the bound is 2.5 times that,
      // rounded up (test/helpers/cpu.ts)
      expect(m.cpu).toBeLessThan(120);
    });

    it('row 4: an attribute written without a value is present, with the value "": the first of a repeated pair', async () => {
      // rendered web/animated-layout-property: the browser keeps the first, empty, style
      expect(await motion('A.html', '<p style style="transition: width 1s"></p>\n')).toEqual([]);
      expect(await motion('A.vue', '<template><p style style="transition: width 1s"></p></template>\n')).toEqual([]);
      expect(await motion('A.astro', '<p style style="transition: width 1s"></p>\n')).toEqual([]);
      // the same style alone is the element's
      expect(at(await motion('A.html', '<p style="transition: width 1s"></p>\n'))).toEqual([['web/animated-layout-property', 1]]);
      expect(at(await motion('A.vue', '<template><p style="transition: width 1s"></p></template>\n'))).toEqual([['web/animated-layout-property', 1]]);
      // Svelte refuses a repeated attribute
      await expect(extractSites('A.svelte', '<p style style="transition: width 1s"></p>\n', project)).rejects.toThrow();
    });

    it("row 8: a Svelte style's finding sits where it is written, past any character reference", async () => {
      for (const reference of ['&amp;amp;', '&#38;', '&#x26;', '&amp;']) {
        const found = await motion('A.svelte', `<i style="background: url(a?x=1${reference}y=2);\ntransition: width 1s; color: {c}"></i>\n`);
        expect(found.map((f) => [f.rule, f.line, f.snippet]), reference).toEqual([['web/animated-layout-property', 2, 'transition: width 1s']]);
      }
      // a reference at a declaration's end ends where it is written
      expect((await motion('A.svelte', '<i style="color: {c}; transition: width 1&#115;"></i>\n')).map((f) => f.snippet)).toEqual(['transition: width 1&#115;']);
      // the confirm's R4: the snippet is the source as written
      expect((await motion('A.svelte', '<i style="font-family: &quot;A&quot;; transition: width 1s; color: {c}"></i>\n')).map((f) => f.snippet)).toEqual(['transition: width 1s']);
      // a static Svelte style, an HTML and a Vue one: their lines too
      for (const file of ['A.svelte', 'A.html']) {
        const found = await motion(file, '<i style="background: url(a?x=1&amp;amp;amp;amp;amp;amp;y=2);\ntransition: width 1s"></i>\n');
        expect(found.map((f) => [f.line, f.snippet]), file).toEqual([[2, 'transition: width 1s']]);
      }
      const vue = await motion('A.vue', '<template><i style="background: url(a?x=1&amp;amp;amp;amp;amp;amp;y=2);\ntransition: width 1s"></i></template>\n');
      expect(vue.map((f) => [f.line, f.snippet])).toEqual([[2, 'transition: width 1s']]);
    });

    it("the confirm's R3: a run-time part after a comment is still the value's", async () => {
      expect((await motion('A.svelte', '<i style="transition: width /* c */ {d}; color: red"></i>\n')).map((f) => [f.rule, f.line])).toEqual([['web/animated-layout-property', 1]]);
    });

    it("row 16: a style attribute PostCSS can't read gives no motion finding, in any framework", async () => {
      // stylelint reports its parse error (run-source); rendered web/transition-all
      const text = `<p style="font-family: 'a;transition: all 1s'; x: 'oops">x</p>\n`;
      expect(await motion('A.html', text)).toEqual([]);
      expect(await motion('A.vue', `<template>${text}</template>\n`)).toEqual([]);
      expect(await motion('A.astro', text)).toEqual([]);
      expect(await motion('A.tsx', `export const A = () => <p style={"font-family: 'a;transition: all 1s'; x: 'oops"} />;\n`)).toEqual([]);
    });
  });
  // PR #16 round 8 (Codex rows 1, 4, 5 and 6; the confirm's 2 and its mutant X4). Test inputs throughout.
  describe('round 8: one element, as written', () => {
    // runs `body` in a child with a 256 MB heap, as round 7's tests do; its last line of output is JSON
    const inChild = (body: string) => {
      const script = `
        const { registerHooks } = await import('node:module');
        const { existsSync } = await import('node:fs');
        registerHooks({ resolve(s, c, next) {
          if (s.startsWith('.') && s.endsWith('.js') && c.parentURL?.includes('/src/')) {
            const u = new URL(s.slice(0, -3) + '.ts', c.parentURL);
            if (existsSync(u)) return { url: u.href, shortCircuit: true };
          }
          return next(s, c);
        } });
        const repo = ${JSON.stringify(repoRoot)};
        const t = await import(repo + '/src/adapters/web/source/templates/index.ts');
        const { classifyProject } = await import(repo + '/src/adapters/web/project.ts');
        const project = { ...classifyProject({}, {}), root: repo, dir: repo };
        const outcome = async (file, text) => {
          try { return { sites: (await t.extractSites(file, text, project)).length }; } catch (err) { return { error: err.message }; }
        };
        ${body}
      `;
      const child = spawnSync(process.execPath, ['--max-old-space-size=256', '--input-type=module', '-e', script], { encoding: 'utf8', timeout: 30_000, killSignal: 'SIGKILL' });
      expect(child.signal, child.stderr.slice(0, 300)).toBeNull();
      expect(child.status, child.stderr.slice(0, 400)).toBe(0);
      return JSON.parse(child.stdout.trim().split('\n').pop()!) as Record<string, { sites?: number; error?: string }>;
    };
    const REFUSED = /nest more than 2,000 deep, which @astrojs\/compiler-rs can't parse without crashing/;

    it('rows 1 and 12: an Astro file nested past the limit as its compiler nests it is an error, never a crash', () => {
      const out = inChild(`
        const deep = (tag, n) => ('<' + tag + '>').repeat(n) + ('</' + tag + '>').repeat(n);
        const fm = '---\\ninterface Row { id: number }\\n' + Array.from({ length: 2001 }, (_, i) => 'const r' + i + ': Array<Row> = [];\\n').join('') + '---\\n';
        console.log(JSON.stringify({
          p: await outcome('A.astro', deep('p', 6000)),
          li: await outcome('A.astro', deep('li', 6000)),
          option: await outcome('A.astro', deep('option', 6000)),
          td: await outcome('A.astro', deep('td', 6000)),
          inExpression: await outcome('A.astro', '<div>{' + deep('p', 6000) + '}</div>'),
          inAttributes: await outcome('A.astro', '<d a={'.repeat(6000) + '1' + '}></d>'.repeat(6000)),
          frontmatterBrackets: await outcome('A.astro', '---\\nconst a = ' + '('.repeat(6000) + '1' + ')'.repeat(6000) + ';\\n---\\n<p>x</p>'),
          scriptBrackets: await outcome('A.astro', '<script>const a = ' + '['.repeat(6000) + '1' + ']'.repeat(6000) + ';</script>'),
          explicit1999: await outcome('A.astro', deep('div', 1999)),
          frontmatterGenerics: await outcome('A.astro', fm + '<p style="transition: width 1s">x</p>\\n'),
          frontmatterGenericsAndDivs: await outcome('A.astro', fm + deep('div', 2001)),
        }));
      `);
      for (const k of ['p', 'li', 'option', 'td', 'inExpression', 'inAttributes', 'frontmatterBrackets', 'scriptBrackets', 'frontmatterGenericsAndDivs']) {
        expect(out[k]!.error, k).toMatch(k === 'frontmatterBrackets' || k === 'scriptBrackets' || k === 'inAttributes' || k === 'inExpression' ? /nest more than 2,000 deep/ : REFUSED);
      }
      expect(out.explicit1999).toEqual({ sites: 0 });
      // as on origin/main: the frontmatter's type arguments are no elements
      expect(out.frontmatterGenerics).toEqual({ sites: 1 });
    }, 60_000);

    it('row 5: a script nested past the limit is an error before oxc reads it, never a crash', () => {
      const out = inChild(`
        console.log(JSON.stringify({
          parens: await outcome('A.ts', 'export const A = ' + '('.repeat(6000) + '1' + ')'.repeat(6000) + ';\\n'),
          arrays: await outcome('A.tsx', 'import clsx from "clsx"; export const A = () => <i className={clsx(' + '['.repeat(10000) + '"p-[13px]"' + ']'.repeat(10000) + ')} />;\\n'),
          vue: await outcome('A.vue', '<template><i :class="' + '['.repeat(10000) + '\\'p-[13px]\\'' + ']'.repeat(10000) + '"></i></template>\\n'),
          jsx: await outcome('A.tsx', 'export const A = () => ' + '<i>'.repeat(28000) + '</i>'.repeat(28000) + ';\\n'),
        }));
      `);
      for (const k of ['parens', 'arrays', 'jsx']) expect(out[k]!.error, k).toMatch(/nest more than 2,000 deep, which oxc-parser can't parse without crashing/);
      // a Vue directive's expression past the limit is one the scan can't read, as one oxc can't parse
      expect(out.vue).toEqual({ sites: 0 });
    }, 60_000);

    it('row 5: a literal class is read at any depth, for every check', async () => {
      // 64 levels: the cap round 7 set marked the expression unknown, so no class and no finding
      const text = `import clsx from "clsx"; export const A = () => <i className={clsx(${'['.repeat(64)}"p-[13px]"${']'.repeat(64)})} />;\n`;
      const found = checkSites(await extractSites('A.tsx', text, project), scope).map((f) => f.rule);
      expect(found).toEqual(['web/tailwind-arbitrary-value']);
      const deeper = `export const A = () => <i style={{ padding: ${'('.repeat(1)}c ? ${'(d ? '.repeat(500)}'13px'${' : 1)'.repeat(500)} : 2${')'.repeat(1)} }} />;\n`;
      expect(checkSites(await extractSites('A.tsx', deeper, project), scope).map((f) => f.rule)).toContain('web/registry-only');
    });

    it('row 4: a run-time style template is built with a fixed filler, never by searching the file for an absent marker', async () => {
      const input = `/* izzy-ds-hole${'-x'.repeat(100_000)} */\nexport const A = ({ d }) => <i style={{ transition: \`width \${d}ms\` }} />;\n`;
      await extractSites('A.tsx', 'export const B = () => <i />;\n', project); // oxc loaded
      // in this thread's CPU time, the least of three (round 15, row 7: test/helpers/cpu.ts)
      const m = await leastOf(() => motion('A.tsx', input));
      logCost('templates: a run-time style template beside a 200 KB marker stem', m);
      // CI's most in run 43504684526 (four jobs, 67a5bfa): 1 ms, this Mac's median 0.2: under the 20 ms floor
      // (test/helpers/cpu.ts)
      expect(m.cpu).toBeLessThan(20);
      expect(at(m.value)).toEqual([['web/animated-layout-property', 2]]);
      // a template's own text that looks like a marker is static text
      expect(at(await motion('A.tsx', 'export const A = ({ d }) => <i style={{ transition: `width izzy-ds-hole ${d}ms` }} />;\n'))).toEqual([['web/animated-layout-property', 1]]);
      // the filler is one code unit a template's own text can't hold: a lone U+DBFF written there (`\uDBFF`) is replaced
      const sites = await extractSites('A.tsx', 'export const A = ({ d }) => <i style={{ transition: `\\uDBFF width ${d}ms ${d}` }} />;\n', project);
      const written = sites.find((x) => x.written !== undefined)!.written!;
      expect(written.text.split(written.hole)).toHaveLength(3); // two expressions, two fillers
      expect(written.text.startsWith(String.fromCharCode(0xfffd))).toBe(true);
    });

    it('row 6: a character reference that decodes to two code points, or two code units, keeps the finding and its place', async () => {
      for (const [file, wrap] of [['A.html', (b: string) => b], ['A.vue', (b: string) => `<template>${b}</template>`], ['A.svelte', (b: string) => b]] as const) {
        for (const reference of ['&NotEqualTilde;', '&#x1F600;']) {
          const found = await motion(file, `${wrap(`<p style="--x: ${reference};\ntransition: width 1s"></p>`)}\n`);
          expect(found.map((f) => [f.rule, f.line, f.snippet]), `${file} ${reference}`).toEqual([['web/animated-layout-property', 2, 'transition: width 1s']]);
        }
      }
    });

    it("the confirm's X4: a value holding `\"` is read in single quotes, so its references still map", async () => {
      for (const [file, wrap] of [['A.html', (b: string) => b], ['A.vue', (b: string) => `<template>${b}</template>`], ['A.svelte', (b: string) => b]] as const) {
        const found = await motion(file, `${wrap(`<i style='font-family: "a&amp;b"; transition: width 1s'></i>`)}\n`);
        expect(found.map((f) => [f.rule, f.snippet]), file).toEqual([['web/animated-layout-property', 'transition: width 1s']]);
      }
    });
  });
  // PR #16 round 9 (Codex xhigh on 0fea543..d1e8452, rows 1, 2 and 4). Test inputs throughout.
  describe('round 9: one element, as written', () => {
    // runs `body` in a child with a 256 MB heap, as round 8's tests do; its last line of output is JSON
    const inChild = (body: string): Record<string, unknown> => {
      const script = `
        const { registerHooks } = await import('node:module');
        const { existsSync } = await import('node:fs');
        registerHooks({ resolve(s, c, next) {
          if (s.startsWith('.') && s.endsWith('.js') && c.parentURL?.includes('/src/')) {
            const u = new URL(s.slice(0, -3) + '.ts', c.parentURL);
            if (existsSync(u)) return { url: u.href, shortCircuit: true };
          }
          return next(s, c);
        } });
        const repo = ${JSON.stringify(repoRoot)};
        const t = await import(repo + '/src/adapters/web/source/templates/index.ts');
        const { classifyProject } = await import(repo + '/src/adapters/web/project.ts');
        const project = { ...classifyProject({}, {}), root: repo, dir: repo };
        const scope = { index: new Map(), feeds: new Map(), prefix: 'izzy' };
        const outcome = async (file, text) => {
          try { return { sites: (await t.extractSites(file, text, project)).length }; } catch (err) { return { error: err.message }; }
        };
        ${body}
      `;
      const child = spawnSync(process.execPath, ['--max-old-space-size=256', '--input-type=module', '-e', script], { encoding: 'utf8', timeout: 30_000, killSignal: 'SIGKILL' });
      expect(child.signal, child.stderr.slice(0, 300)).toBeNull();
      expect(child.status, child.stderr.slice(0, 400)).toBe(0);
      return JSON.parse(child.stdout.trim().split('\n').pop()!) as Record<string, unknown>;
    };

    it('row 1: shared style objects spread twice over and over are read once each, in a 256 MB child, in linear time', () => {
      const out = inChild(`
        // a0's one declaration, then each object spreading the one before twice: 2^n paths to a0 at depth n
        const dag = (n) => "const a0 = { transition: 'width 1s' };\\n" + Array.from({ length: n }, (_, i) => 'const a' + (i + 1) + ' = {...a' + i + ',...a' + i + '};\\n').join('') + 'export const A = () => <i style={a' + n + '}/>;';
        const cpu = () => { const { user, system } = process.threadCpuUsage(); return (user + system) / 1000; };
        // the scan and check of a fresh parse (a parse's scan is kept), the least of three in CPU and wall ms (round 15, row 7)
        const once = async (n) => {
          const parsed = await t.parseTemplate('A.tsx', dag(n), project);
          const [start, c] = [performance.now(), cpu()];
          const sites = t.scanOf(parsed).sites;
          const findings = t.checkSites(sites, scope).map((f) => f.rule);
          return { ms: performance.now() - start, cpu: cpu() - c, sites: sites.length, findings };
        };
        const run = async (n) => {
          const all = [await once(n), await once(n), await once(n)];
          return { ...all[2], ms: Math.min(...all.map((r) => r.ms)), cpu: Math.min(...all.map((r) => r.cpu)) };
        };
        await run(1); // oxc loaded
        console.log(JSON.stringify({ d23: await run(23), d40: await run(40) }));
      `) as Record<string, { ms: number; cpu: number; sites: number; findings: string[] }>;
      for (const k of ['d23', 'd40']) {
        // as on origin/main: a0's declaration is one site, with its registry finding; the motion rules skip a shared object
        expect({ sites: out[k]!.sites, findings: out[k]!.findings }, k).toEqual({ sites: 1, findings: ['web/registry-only'] });
        // its cost in the child's own CPU time; the wall time only a hang guard (round 15, row 7: test/helpers/cpu.ts)
        logCost(`templates: shared style objects spread twice, ${k}`, { cpu: out[k]!.cpu, wall: out[k]!.ms });
        // CI's most in run 43504684526 (four jobs, 67a5bfa): 1 ms, this Mac's median 0.3: under the 20 ms floor
        // (test/helpers/cpu.ts); the wall guard over five times CI's wall median
        expect(out[k]!.cpu, k).toBeLessThan(20);
        expect(out[k]!.ms, k).toBeLessThan(500);
      }
    }, 60_000);

    it('row 1: what a shared object means for the motion rules is kept, so every later spread of it gives the same verdict', async () => {
      // a transition in a shared object leaves each element that spreads it unjudged, the first and every later one:
      // rendered web/transition-all
      const moving = "const a0 = { transition: 'all 1s' };\nconst a1 = { ...a0, ...a0 };\nexport const A = () => <>\n<i style={a1} />\n<b style={{ ...a1, transition: 'all 1s' }} />\n<u style={{ ...a1, transition: 'all 1s' }} />\n</>;\n";
      expect(await motion('A.tsx', moving)).toEqual([]);
      // so does one the scan can't read (a computed key)
      const unread = "const d0 = { [k]: 'x' };\nconst d1 = { ...d0, ...d0 };\nexport const A = ({ k }) => <>\n<i style={{ ...d1, transition: 'all 1s' }} />\n<b style={{ ...d1, transition: 'all 1s' }} />\n</>;\n";
      expect(await motion('A.tsx', unread)).toEqual([]);
      // one with no transition leaves each element's own transitions judged
      const plain = "const c0 = { color: 'red' };\nconst c1 = { ...c0, ...c0 };\nexport const A = () => <>\n<i style={{ ...c1, transition: 'all 1s' }} />\n<b style={{ ...c1, transition: 'all 1s' }} />\n</>;\n";
      expect(at(await motion('A.tsx', plain))).toEqual([['web/transition-all', 4], ['web/transition-all', 5]]);
      // the non-motion checks see each declaration once, as on origin/main
      const padded = "const p0 = { padding: '13px' };\nconst p1 = { ...p0, ...p0 };\nexport const A = () => <>\n<i style={p1} />\n<b style={{ ...p1 }} />\n</>;\n";
      expect(checkSites(await extractSites('A.tsx', padded, project), scope).map((f) => [f.rule, f.line])).toEqual([['web/registry-only', 1]]);
    });

    it("row 2: an Astro tag is void or raw text only by HTML's exact lowercase name; any other spelling nests, so past the limit it is an error, never a crash", () => {
      const out = inChild(`
        const deep = (tag, n) => ('<' + tag + '>').repeat(n) + ('</' + tag + '>').repeat(n);
        const holding = (tag, n) => '<' + tag + '>' + deep('i', n) + '</' + tag + '>';
        console.log(JSON.stringify({
          BR: await outcome('A.astro', deep('BR', 6000)),
          Br: await outcome('A.astro', deep('Br', 6000)),
          INPUT: await outcome('A.astro', deep('INPUT', 6000)),
          'Foo.Bar': await outcome('A.astro', deep('Foo.Bar', 6000)),
          SCRIPT: await outcome('A.astro', holding('SCRIPT', 6000)),
          Style: await outcome('A.astro', holding('Style', 6000)),
          br: await outcome('A.astro', '<br>'.repeat(6000)),
          input: await outcome('A.astro', '<p>' + '<input class="a">'.repeat(6000) + '</p>'),
          script: await outcome('A.astro', holding('script', 6000)),
        }));
      `) as Record<string, { sites?: number; error?: string }>;
      for (const k of ['BR', 'Br', 'INPUT', 'Foo.Bar', 'SCRIPT', 'Style']) expect(out[k]!.error, k).toMatch(/nest more than 2,000 deep, which @astrojs\/compiler-rs can't parse without crashing/);
      // HTML's own void and raw-text names, in lowercase, still parse
      expect(out.br).toEqual({ sites: 0 });
      expect(out.input).toEqual({ sites: 0 });
      expect(out.script).toEqual({ sites: 0 });
    }, 60_000);

    it('row 4: a whole class in one operand of a join is a site for every non-motion check; one across a join is a fragment', async () => {
      const rules = async (text: string) => checkSites(await extractSites('A.tsx', text, project), scope).map((f) => f.rule);
      expect(await rules('export const A = () => <p className={"p-[13px]" + " bg-red-500"}/>;\n')).toEqual(['web/tailwind-arbitrary-value']);
      expect(await rules('export const A = () => <p className={"bg-red-500 " + "p-[13px]"}/>;\n')).toEqual(['web/tailwind-arbitrary-value']);
      expect(await rules('export const A = () => <p className={"p-[13px]".concat(" bg-red-500")}/>;\n')).toEqual(['web/tailwind-arbitrary-value']);
      expect(await rules('export const A = ({ x }) => <p className={`p-[13px] ` + x + " m-1"}/>;\n')).toEqual(['web/tailwind-arbitrary-value']);
      // `p-[13px]x` runs across the join: neither side is a class
      expect(await rules('export const A = () => <p className={"p-[13px]" + "x"}/>;\n')).toEqual([]);
      expect(await rules('export const A = () => <p className={"p-[13px]" + "" + "x"}/>;\n')).toEqual([]);
      expect(await rules('export const A = ({ x }) => <p className={"p-[13px]" + x}/>;\n')).toEqual([]);
      expect(await rules('export const A = ({ c }) => <p className={"p-" + (c ? "[13px]" : "[14px]")}/>;\n')).toEqual([]);
    });
  });
  // PR #16 round 10 (Codex xhigh on d1e8452..89311a9, rows 1 and 3). Test inputs throughout.
  describe('round 10: a join is read once, where a class expression is read', () => {
    it('row 1: a chain of 12,000 .concat calls is read once, from its outermost call: one site per token, in a 256 MB child', () => {
      const script = `
        const { registerHooks } = await import('node:module');
        const { existsSync } = await import('node:fs');
        registerHooks({ resolve(s, c, next) {
          if (s.startsWith('.') && s.endsWith('.js') && c.parentURL?.includes('/src/')) {
            const u = new URL(s.slice(0, -3) + '.ts', c.parentURL);
            if (existsSync(u)) return { url: u.href, shortCircuit: true };
          }
          return next(s, c);
        } });
        const repo = ${JSON.stringify(repoRoot)};
        const t = await import(repo + '/src/adapters/web/source/templates/index.ts');
        const { classifyProject } = await import(repo + '/src/adapters/web/project.ts');
        const project = { ...classifyProject({}, {}), root: repo, dir: repo };
        const input = 'export const A = () => <p className={"x"' + '.concat(" y")'.repeat(12000) + '} />;';
        const cpu = () => { const { user, system } = process.threadCpuUsage(); return (user + system) / 1000; };
        // one warm run, then the least of three, in this thread's CPU and wall ms (round 15, row 7: test/helpers/cpu.ts)
        const least = async (run) => {
          let value = await run();
          let best = { ms: Infinity, cpu: Infinity };
          for (let i = 0; i < 3; i++) {
            const [w, c] = [performance.now(), cpu()];
            value = await run();
            best = { ms: Math.min(best.ms, performance.now() - w), cpu: Math.min(best.cpu, cpu() - c) };
          }
          return { ...best, value };
        };
        const m = await least(async () => t.scanOf(await t.parseTemplate('A.tsx', input, project)));
        console.log(JSON.stringify({ classes: m.value.classes.length, sites: m.value.classSites.length, ms: m.ms, cpu: m.cpu }));
      `;
      const child = spawnSync(process.execPath, ['--max-old-space-size=256', '--input-type=module', '-e', script], { encoding: 'utf8', timeout: 30_000, killSignal: 'SIGKILL' });
      expect(child.signal, child.stderr.slice(0, 300)).toBeNull();
      expect(child.status, child.stderr.slice(0, 400)).toBe(0);
      const out = JSON.parse(child.stdout.trim().split('\n').pop()!) as { classes: number; sites: number; ms: number; cpu: number };
      expect({ classes: out.classes, sites: out.sites }).toEqual({ classes: 12_001, sites: 12_001 });
      // its cost in the child's own CPU time; the wall time only a hang guard (round 15, row 7: test/helpers/cpu.ts)
      logCost('templates: a chain of 12,000 .concat calls', { cpu: out.cpu, wall: out.ms });
      // CI's most in run 43504684526 (four jobs, 67a5bfa): 126.2 ms, this Mac's median 41; the bound is 2.5 times that,
      // rounded up (test/helpers/cpu.ts); the wall guard over five times CI's wall median
      expect(out.cpu).toBeLessThan(320);
      expect(out.ms).toBeLessThan(2000);
    }, 60_000);

    it('row 3: a string .concat outside a class expression gives nothing, as on origin/main', async () => {
      const rules = async (text: string) => checkSites(await extractSites('A.tsx', text, project), scope).map((f) => f.rule);
      expect(await rules('export const caption = "Use p-[13px]".concat(" for spacing");\n')).toEqual([]);
      expect(await rules('export const caption = "Use p-[13px]" + " for spacing";\n')).toEqual([]);
      // a class expression's own concat is a join
      expect(await rules('export const A = () => <p className={"p-[13px] ".concat("x")} />;\n')).toEqual(['web/tailwind-arbitrary-value']);
    });
  });

  // PR #16 round 12, rows 1 and 2 (Codex xhigh on c41c338..72275a5; origin/main gives the same numbers for row 1). Test
  // inputs throughout.
  describe('round 12: each node of a class expression is read once', () => {
    it('row 1: 1,990 nested helper calls are read once each, in a 256 MB child: one class entry per token', () => {
      const script = `
        const { registerHooks } = await import('node:module');
        const { existsSync } = await import('node:fs');
        registerHooks({ resolve(s, c, next) {
          if (s.startsWith('.') && s.endsWith('.js') && c.parentURL?.includes('/src/')) {
            const u = new URL(s.slice(0, -3) + '.ts', c.parentURL);
            if (existsSync(u)) return { url: u.href, shortCircuit: true };
          }
          return next(s, c);
        } });
        const repo = ${JSON.stringify(repoRoot)};
        const t = await import(repo + '/src/adapters/web/source/templates/index.ts');
        const { classifyProject } = await import(repo + '/src/adapters/web/project.ts');
        const project = { ...classifyProject({}, {}), root: repo, dir: repo };
        const item = 'cn("' + Array.from({ length: 16 }, (_, i) => 'c' + i).join(' ') + '",';
        const input = 'export const A = () => <p className={' + item.repeat(1990) + 'cn("p-[13px]")' + ')'.repeat(1990) + '} />;';
        const cpu = () => { const { user, system } = process.threadCpuUsage(); return (user + system) / 1000; };
        // one warm run, then the least of three, in this thread's CPU and wall ms (round 15, row 7: test/helpers/cpu.ts)
        const least = async (run) => {
          let value = await run();
          let best = { ms: Infinity, cpu: Infinity };
          for (let i = 0; i < 3; i++) {
            const [w, c] = [performance.now(), cpu()];
            value = await run();
            best = { ms: Math.min(best.ms, performance.now() - w), cpu: Math.min(best.cpu, cpu() - c) };
          }
          return { ...best, value };
        };
        const m = await least(async () => t.scanOf(await t.parseTemplate('A.tsx', input, project)));
        console.log(JSON.stringify({ classes: m.value.classes.length, sites: m.value.classSites.length, ms: m.ms, cpu: m.cpu }));
      `;
      const child = spawnSync(process.execPath, ['--max-old-space-size=256', '--input-type=module', '-e', script], { encoding: 'utf8', timeout: 30_000, killSignal: 'SIGKILL' });
      // it ran out of heap: each nested helper was read again from the walker, and every reading added its tokens
      expect(child.signal, child.stderr.slice(0, 300)).toBeNull();
      expect(child.status, child.stderr.slice(0, 400)).toBe(0);
      const out = JSON.parse(child.stdout.trim().split('\n').pop()!) as { classes: number; sites: number; ms: number; cpu: number };
      expect({ classes: out.classes, sites: out.sites }).toEqual({ classes: 1990 * 16 + 1, sites: 1990 * 16 + 1 });
      // its cost in the child's own CPU time; the wall time only a hang guard (round 15, row 7: test/helpers/cpu.ts)
      logCost('templates: 1,990 nested helper calls', { cpu: out.cpu, wall: out.ms });
      // CI's most in run 43504684526 (four jobs, 67a5bfa): 54.2 ms, this Mac's median 19; the bound is 2.5 times that,
      // rounded up (test/helpers/cpu.ts); the wall guard over five times CI's wall median
      expect(out.cpu).toBeLessThan(140);
      expect(out.ms).toBeLessThan(2000);
    }, 60_000);

    it('row 1: a token read twice, by a class expression and by the walker, is one class entry', async () => {
      expect(await classTokens('A.tsx', 'import { cn } from "./cn";\nexport const A = () => <p className={cn("a", cn("b", cn("c")))} />;\n', project)).toEqual(['a', 'b', 'c']);
      expect(await classTokens('A.tsx', 'import { cn } from "./cn";\nconst s = cn("a", cn("b"));\n', project)).toEqual(['a', 'b']);
    });
  });
});
