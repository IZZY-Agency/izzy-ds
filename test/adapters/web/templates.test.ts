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
    expect(await scriptBlocks('a.js', 'x', project)).toEqual([{ code: 'x', lang: 'js' }]);
  });
});
