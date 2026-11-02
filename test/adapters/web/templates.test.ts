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

  // PR #16 round 2, rows 4-6, 8 and 11: a block is what reaches one element, in the order it applies; a conditional
  // declaration is present or absent, and every combination is judged
  const at = (found: { rule: string; line?: number }[]) => found.map((f) => [f.rule, f.line]);

  it('row 4: a conditional spread never hides an unconditional animation, and two conditions can complete one', async () => {
    // Test inputs
    const spread = "export const A = ({ disabled }) => (\n  <i style={{ transition: 'width 200ms', ...(disabled && { transitionDuration: '0s' }) }} />\n);\n";
    expect(at(await motion('A.tsx', spread))).toEqual([['web/animated-layout-property', 2]]);
    const together = "export const A = ({ a, b }) => (\n  <i style={{\n    ...(a && { transition: 'width' }),\n    ...(b && { transitionDuration: '200ms' }),\n  }} />\n);\n";
    expect(at(await motion('A.tsx', together))).toEqual([['web/animated-layout-property', 4]]);
    const zero = "export const A = ({ on }) => <i style={{ transition: 'width 0s', ...(on && { transitionDuration: '0s' }) }} />;\n";
    expect(await motion('A.tsx', zero)).toEqual([]);
  });

  it("row 5: each application of a shared style object is judged, and its finding sits on the object's declaration once", async () => {
    // Test inputs
    const reused = [
      "const trans = { transition: 'width 200ms' };",
      "export const A = () => <i style={{ ...trans, transitionDuration: '0s' }} />;",
      'export const B = () => <b style={trans} />;',
      '',
    ].join('\n');
    expect(at(await motion('A.tsx', reused))).toEqual([['web/animated-layout-property', 1]]);
    const twice = ["const trans = { transition: 'width 200ms' };", 'export const A = () => <i style={trans} />;', 'export const B = () => <b style={trans} />;', ''].join('\n');
    expect(at(await motion('A.tsx', twice))).toEqual([['web/animated-layout-property', 1]]);
  });

  it('row 6: a spread applies where it is spread, not where it is defined', async () => {
    // Test inputs
    const later = ["const trans = { transition: 'width 200ms' };", "export const A = () => <i style={{ transitionDuration: '0s', ...trans }} />;", ''].join('\n');
    expect(at(await motion('A.tsx', later))).toEqual([['web/animated-layout-property', 1]]);
    const earlier = ["const trans = { transition: 'width 200ms' };", "export const A = () => <i style={{ ...trans, transitionDuration: '0s' }} />;", ''].join('\n');
    expect(await motion('A.tsx', earlier)).toEqual([]);
  });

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

  it('row 11 (R5g): one value of several is a choice: a ternary that can animate width fails once', async () => {
    // Test input
    const ternary = "export const A = ({ on }) => <i style={{ transition: on ? 'width 1s' : 'none' }} />;\n";
    expect(at(await motion('A.tsx', ternary))).toEqual([['web/animated-layout-property', 1]]);
  });

  // PR #16 round 3. Test inputs throughout.
  const timed = async (file: string, code: string) => {
    const start = performance.now();
    const found = await motion(file, code);
    return { found, ms: performance.now() - start };
  };
  const spreads = (n: number, body: (i: number) => string) => Array.from({ length: n }, (_, i) => body(i)).join(', ');

  it('row 1: nested guards on one declaration are one site, judged at once', async () => {
    let value = "{ transition: 'width 200ms' }";
    for (let i = 29; i >= 0; i--) value = `(g${i} && ${value})`;
    const { found, ms } = await timed('A.tsx', `export const A = (p) => <i style={${value}} />;\n`);
    expect(found.map((f) => f.rule)).toEqual(['web/animated-layout-property']);
    expect(ms).toBeLessThan(1000);
  });

  it('row 1: beyond 256 states, judges all present, all absent, each one absent and each one alone, fast', async () => {
    // 12 conditional zero durations before an unconditional shorthand that resets them: every state animates width
    const twelve = `export const A = (p) => <i style={{ ${spreads(12, (i) => `...(c${i} && { transitionDuration: '0s' })`)}, transition: 'width 200ms' }} />;\n`;
    const a = await timed('A.tsx', twelve);
    expect(a.found.map((f) => [f.rule, f.snippet])).toEqual([['web/animated-layout-property', "transition: 'width 200ms'"]]);
    expect(a.ms).toBeLessThan(1000);
    // nine conditional zero durations after it: only the state with all of them absent animates width
    const nine = `export const A = (p) => <i style={{ transition: 'width 200ms', ${spreads(9, (i) => `...(c${i} && { transitionDuration: '0s' })`)} }} />;\n`;
    expect((await motion('A.tsx', nine)).map((f) => [f.rule, f.snippet])).toEqual([['web/animated-layout-property', "transition: 'width 200ms'"]]);
    // 40 sites: 2^40 states, never enumerated
    const forty = `export const A = (p) => <i style={{ transition: 'width 200ms', ${spreads(40, (i) => `...(c${i} && { transitionDuration: '0s' })`)} }} />;\n`;
    const b = await timed('A.tsx', forty);
    expect(b.found.map((f) => f.rule)).toEqual(['web/animated-layout-property']);
    expect(b.ms).toBeLessThan(1000);
  });

  it('row 1: the fallback judges each conditional declaration absent, and each one alone', async () => {
    const neutral = (n: number) => spreads(n, (i) => `...(n${i} && { transitionProperty: 'opacity' })`);
    // width animates only with the width property and the duration present, and the opacity property absent: all present
    // but one; nine conditional declarations, 512 states
    const allButOne = `export const A = (p) => <i style={{ transition: 'opacity 0s', ${neutral(6)}, ...(a && { transitionProperty: 'width' }), ...(b && { transitionProperty: 'opacity' }), ...(c && { transitionDuration: '200ms' }) }} />;\n`;
    expect((await motion('A.tsx', allButOne)).map((f) => f.rule)).toEqual(['web/animated-layout-property']);
    // width animates only with the first duration present alone: every later one resets it to 0s
    const alone = `export const A = (p) => <i style={{ transition: 'width 0s', ...(a && { transitionDuration: '200ms' }), ${spreads(8, (i) => `...(z${i} && { transitionDuration: '0s' })`)} }} />;\n`;
    expect((await motion('A.tsx', alone)).map((f) => [f.rule, f.snippet])).toEqual([['web/animated-layout-property', "transitionDuration: '200ms'"]]);
  });

  it('row 1: eight spreads, three conditions deep each, finish fast: 256 states, judged lazily', async () => {
    const deep = (i: number) => `...(c${i}a ? (c${i}b ? (c${i}c ? { transitionDuration: '${i + 1}ms' } : null) : null) : null)`;
    const { found, ms } = await timed('A.tsx', `export const A = (p) => <i style={{ transition: 'width 0s', ${spreads(8, deep)} }} />;\n`);
    // each duration completes the animation in the states where it is the last one present
    expect(found.map((f) => f.rule)).toEqual(Array(8).fill('web/animated-layout-property'));
    expect(new Set(found.map((f) => f.snippet)).size).toBe(8);
    expect(ms).toBeLessThan(1000);
  });

  it('row 1: within 256 states, every combination is judged, also one the fallback would miss', async () => {
    // width animates only with the width property and the 200ms duration present, and the opacity and 0s ones absent
    const mix = "export const A = ({ a, b, c, d }) => <i style={{ transition: 'opacity 0s', ...(a && { transitionProperty: 'width' }), ...(b && { transitionProperty: 'opacity' }), ...(c && { transitionDuration: '200ms' }), ...(d && { transitionDuration: '0s' }) }} />;\n";
    expect((await motion('A.tsx', mix)).map((f) => f.rule)).toEqual(['web/animated-layout-property']);
  });

  it('row 8: a repeated spread keeps a key where it was first set, with its last value', async () => {
    const trans = "const trans = { transition: 'width 200ms' };\n";
    expect(await motion('A.tsx', `${trans}export const A = () => <i style={{ ...trans, transitionDuration: '0s', ...trans }} />;\n`)).toEqual([]);
    expect(at(await motion('A.tsx', `${trans}export const A = () => <i style={{ transitionDuration: '0s', ...trans }} />;\n`))).toEqual([['web/animated-layout-property', 1]]);
  });

  it("row 9: a Svelte style directive's |important beats a later normal declaration", async () => {
    expect(await motion('A.svelte', '<i style:transition|important="width" style:transition-duration="200ms"></i>\n')).toEqual([]);
    expect(at(await motion('A.svelte', '<i style:transition="width" style:transition-duration="200ms"></i>\n'))).toEqual([['web/animated-layout-property', 1]]);
  });

  it('row 10: a commented !important in a style string is still a priority', async () => {
    const vue = "<template>\n  <i :style=\"'transition: width !/**/important; transition-duration: 200ms'\" />\n</template>\n";
    expect(await motion('A.vue', vue)).toEqual([]);
  });

  it("row 11: a declaration's alternatives share its identity: one finding", async () => {
    const both = "export const A = ({ on }) => <i style={{ transition: on ? 'width 200ms' : 'width 300ms' }} />;\n";
    expect(at(await motion('A.tsx', both))).toEqual([['web/animated-layout-property', 1]]);
  });

  it('row 14 (N21): || and ?? apply their right side only when the left is falsy, so it may be absent', async () => {
    for (const op of ['||', '??']) {
      const reset = `export const A = ({ x }) => <i style={{ transition: 'width 200ms', ...(x ${op} { transitionDuration: '0s' }) }} />;\n`;
      expect((await motion('A.tsx', reset)).map((f) => f.rule), op).toEqual(['web/animated-layout-property']);
      const together = `export const A = ({ x, y }) => <i style={{ ...(x ${op} { transition: 'width' }), ...(y ${op} { transitionDuration: '200ms' }) }} />;\n`;
      expect((await motion('A.tsx', together)).map((f) => f.rule), op).toEqual(['web/animated-layout-property']);
    }
  });
});
