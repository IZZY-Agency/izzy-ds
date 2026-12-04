// The other readers of an .astro frontmatter (the module graph is graph-astro-frontmatter.test.ts): the style and class
// scanner, the comment markers, token usage, and the text readers of <style> blocks. None may lose anything to a
// top-level `return` or `await`. The project is a copy of test/fixtures/web-source, the page a test input.
import { cpSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import postcssHtml from 'postcss-html';
import { beforeAll, describe, expect, it } from 'vitest';
import { webOptionsSchema, type WebOptions } from '../../../src/adapters/web/options.js';
import { classifyProject, type WebProject } from '../../../src/adapters/web/project.js';
import { markupStyleBlocks } from '../../../src/adapters/web/source/preprocessor-compile.js';
import { classTokens, extractSites, parseTemplate, styleBlocks } from '../../../src/adapters/web/source/templates/index.js';
import { markerSourcesOf } from '../../../src/adapters/web/source/templates/markers.js';
import { webTokenUsage } from '../../../src/adapters/web/usage.js';
import type { AdapterContext } from '../../../src/core/adapter.js';
import { loadConfig } from '../../../src/core/config.js';
import { packageRoot } from '../../../src/core/package-root.js';
import { loadRegistry } from '../../../src/core/registry.js';
import { tempDir } from '../../helpers/temp.js';

const FRONTMATTER = [
  "const post = await Astro.locals.load('x');",
  'if (!post) {',
  '  return new Response(null, { status: 404 });',
  '}',
  'return post.moved;',
  '// after the returns',
  "const box = { color: 'var(--izzy-color-text-default)' };",
  "const cls = clsx('p-[3px]');",
];
const PAGE = ['---', ...FRONTMATTER, '---', '<p style={box} class={cls}><b class="text-(--bg)">x</b></p>', '<style>', '  p { margin: var(--izzy-space-inline-md); }', '</style>', ''].join('\n');
const STYLE = '\n  p { margin: var(--izzy-space-inline-md); }\n';

let root: string;
let project: WebProject;
beforeAll(() => {
  root = path.join(realpathSync(tempDir('izzy-web-fm-readers-')), 'project');
  cpSync(realpathSync(path.join(import.meta.dirname, '../../fixtures/web-source')), root, { recursive: true });
  symlinkSync(path.join(packageRoot(), 'node_modules'), path.join(root, 'node_modules'), 'dir');
  writeFileSync(path.join(root, 'src/Page.astro'), PAGE);
  project = { ...classifyProject({}, {}), root, dir: root };
});

describe('readers of an .astro frontmatter with a top-level await and return', () => {
  it('the Astro compiler accepts it', async () => {
    expect(await parseTemplate('src/Page.astro', PAGE, project)).toMatchObject({ kind: 'astro', refused: false });
  });
  it('the scanner reads the sites and classes after the returns', async () => {
    expect((await extractSites('src/Page.astro', PAGE, project)).map((s) => s.value)).toEqual(expect.arrayContaining(['var(--izzy-color-text-default)', '3px']));
    expect(await classTokens('src/Page.astro', PAGE, project)).toEqual(expect.arrayContaining(['p-[3px]', 'text-(--bg)']));
  });
  it('the markers read a comment after the returns', async () => {
    const { comments } = markerSourcesOf(await parseTemplate('src/Page.astro', PAGE, project));
    expect(comments.map((c) => c.body)).toContain('after the returns');
  });
  it('the <style> block is the same one, for the parser and for the text readers', async () => {
    expect((await styleBlocks('src/Page.astro', PAGE, project))).toEqual([STYLE]);
    expect(markupStyleBlocks(PAGE, true).map((b) => b.content)).toEqual([STYLE]);
    const found: string[] = [];
    postcssHtml.parse!(PAGE, { from: 'src/Page.astro' }).walkDecls((d) => { found.push(d.prop); });
    expect(found).toEqual(['margin']);
  });
  it('token usage counts the frontmatter, the template and the <style> block', async () => {
    const config = await loadConfig(root);
    const ctx: AdapterContext<WebOptions> = {
      root, config, options: webOptionsSchema.parse(config.platforms.web?.options ?? {}), registry: await loadRegistry(root),
      specs: [], tier: 'pr', scope: { all: true },
    };
    expect(await webTokenUsage(ctx, ['src/Page.astro'])).toEqual({ 'src/Page.astro': ['color.surface.page', 'color.text.default', 'space.inline.md'] });
  });
});
