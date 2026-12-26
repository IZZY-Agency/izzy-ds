import { chmod, mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RepoGap } from '../../../src/core/glob.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { importsOf, webDependencies } from '../../../src/adapters/web/graph.js';
import { classifyProject, type WebProject } from '../../../src/adapters/web/project.js';
import type { AdapterContext } from '../../../src/core/adapter.js';
import type { WebOptions } from '../../../src/adapters/web/options.js';
import { tempDir } from '../../helpers/temp.js';

const fixture = path.resolve(fileURLToPath(new URL('../../fixtures/web-graph', import.meta.url)));
const ctxOf = (root: string, packageDir = '.'): AdapterContext<WebOptions> =>
  ({ root, config: { packageDir } }) as unknown as AdapterContext<WebOptions>; // test input: the graph reads only root and packageDir
const projectOf = (root: string): WebProject => ({ ...classifyProject({}, {}), root, dir: root });

describe('webDependencies on the fixture', () => {
  const ctx = ctxOf(fixture);
  const deps = (...files: string[]) => webDependencies(ctx, files);

  it('closes a.ts through the tsconfig alias and skips node:path and react', async () => {
    expect(await deps('src/a.ts')).toEqual({ 'src/a.ts': ['src/b.ts', 'src/c.ts'] });
  });
  it('reads Astro frontmatter, script and style imports', async () => {
    const r = await deps('src/B.astro');
    expect(r?.['src/B.astro']).toEqual(['src/b.ts', 'src/base.css', 'src/c.ts', 'src/styles.css']);
  });
  it('reads Vue and Svelte script imports', async () => {
    expect(await deps('src/C.vue', 'src/D.svelte')).toEqual({
      'src/C.vue': ['src/c.ts'],
      'src/D.svelte': ['src/b.ts', 'src/c.ts'],
    });
  });
  it('follows CSS @import but not url()', async () => {
    expect(await deps('src/styles.css')).toEqual({ 'src/styles.css': ['src/base.css'] });
  });
  it('expands import.meta.glob', async () => {
    expect(await deps('src/glob.ts')).toEqual({ 'src/glob.ts': ['src/parts/x.ts'] });
  });
  // issue #121: what the bundler would find in it is unknown, as for a glob the walk refuses
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('returns null, and names the file, for an import.meta.glob over a folder that cannot be listed', async () => {
    const root = tempDir('izzy-ds-graph-unread-');
    await mkdir(path.join(root, 'src/parts/locked'), { recursive: true });
    await writeFile(path.join(root, 'src/glob.ts'), "export const parts = import.meta.glob('./parts/**/*.ts');\n"); // test input
    await writeFile(path.join(root, 'src/parts/x.ts'), 'export {};\n');
    const named: string[] = [];
    const gaps: RepoGap[] = [];
    await chmod(path.join(root, 'src/parts/locked'), 0o000);
    try {
      expect(await webDependencies(ctxOf(root), ['src/glob.ts'], (f) => named.push(f), (g) => gaps.push(g))).toBeNull();
    } finally {
      await chmod(path.join(root, 'src/parts/locked'), 0o755);
    }
    expect(named).toEqual(['src/glob.ts']);
    expect(gaps).toEqual([{ path: 'src/parts/locked', kind: 'folder', why: 'unreadable', code: 'EACCES' }]);
    expect(await webDependencies(ctxOf(root), ['src/glob.ts'])).toEqual({ 'src/glob.ts': ['src/parts/x.ts'] });
  });
  it('terminates on cycles and leaves a file out of its own closure', async () => {
    expect(await deps('src/cycle-a.ts', 'src/cycle-b.ts')).toEqual({
      'src/cycle-a.ts': ['src/cycle-b.ts'],
      'src/cycle-b.ts': ['src/cycle-a.ts'],
    });
  });
  it('returns a key for a file without imports', async () => {
    expect(await deps('src/c.ts')).toEqual({ 'src/c.ts': [] });
  });
  it('returns null for an unresolvable relative import', async () => {
    expect(await deps('src/bad.ts')).toBeNull();
  });
  it('returns null for a non-literal dynamic import', async () => {
    expect(await deps('src/dyn.ts')).toBeNull();
  });
  it('returns null for a glob that keeps ".." after normalising', async () => {
    expect(await deps('src/glob-out.ts')).toBeNull();
    expect(await deps('src/glob-alt.ts')).toBeNull();
  });
  it('returns null when any asked file is unknown, even next to good ones', async () => {
    expect(await deps('src/a.ts', 'src/bad.ts')).toBeNull();
  });
});

describe('Vue <style lang="scss">', () => {
  it('uses the Sass lookup rules', async () => {
    expect(await webDependencies(ctxOf(fixture), ['src/S.vue'])).toEqual({ 'src/S.vue': ['src/_sass-vars.scss'] });
  });
});

describe('Vue SFC with a scss block and a plain block', () => {
  it('reads lang per style block: the scss block looks up partials, the plain one does not', async () => {
    expect(await webDependencies(ctxOf(fixture), ['src/M.vue'])).toEqual({ 'src/M.vue': ['src/_sass-vars.scss'] });
  });
});

describe('per-block style lang in Astro, Svelte and HTML', () => {
  const deps = (...files: string[]) => webDependencies(ctxOf(fixture), files);
  it('Astro: is:global and define:vars blocks keep their own lang', async () => {
    expect(await deps('src/L.astro')).toEqual({ 'src/L.astro': ['src/_sass-vars.scss'] });
  });
  it('Svelte: a scss block gets the lookup, a plain one does not', async () => {
    expect(await deps('src/SvScss.svelte', 'src/SvPlain.svelte')).toEqual({
      'src/SvScss.svelte': ['src/_sass-vars.scss'],
      'src/SvPlain.svelte': [],
    });
  });
  it('HTML: each style element keeps its own lang', async () => {
    expect(await deps('src/L.html')).toEqual({ 'src/L.html': ['src/_sass-vars.scss'] });
  });
});

describe('non-code files', () => {
  it('map to an empty closure (an HTML head fragment follows its style imports)', async () => {
    const files = ['.storybook/preview-head.html', 'assets/pixel.png', 'assets/icon.svg', 'assets/font.woff2', 'assets/data.json'];
    expect(await webDependencies(ctxOf(fixture), files)).toEqual({
      '.storybook/preview-head.html': ['src/base.css'],
      'assets/pixel.png': [],
      'assets/icon.svg': [],
      'assets/font.woff2': [],
      'assets/data.json': [],
    });
  });
});

describe('importsOf', () => {
  const p = projectOf(fixture);
  it('lists specifiers, glob patterns and dynamic-ness', async () => {
    const text = [
      "import a from './a';",
      "export * from './re';",
      "export { x } from './ex';",
      "const l = () => import('./lazy');",
      "const t = () => import(`./tpl`);",
      "const g = import.meta.glob(['./p/*.ts', '!./p/no.ts']);",
    ].join('\n');
    const r = await importsOf('src/f.ts', text, p);
    expect([...r.specifiers].sort()).toEqual(['./a', './ex', './lazy', './re', './tpl']);
    expect(r.globs).toEqual([['./p/*.ts', '!./p/no.ts']]);
    expect(r.unknownDynamic).toBe(false);
  });
  it('flags a template with substitutions, a variable glob and a computed require', async () => {
    expect((await importsOf('src/f.ts', 'import(`./${x}`);', p)).unknownDynamic).toBe(true);
    expect((await importsOf('src/f.ts', 'import.meta.glob(pattern);', p)).unknownDynamic).toBe(true);
    expect((await importsOf('src/f.ts', 'require(name);', p)).unknownDynamic).toBe(true);
  });
  it('reads a literal require', async () => {
    expect((await importsOf('src/f.js', "const x = require('./x');", p)).specifiers).toEqual(['./x']);
  });
});

describe('aliases and globs in a temp project', () => {
  let root: string;
  beforeEach(async () => { root = tempDir('izzy-web-graph-'); });
  afterEach(async () => { await rm(root, { recursive: true, force: true }); });

  const put = async (files: Record<string, string>) => {
    for (const [rel, text] of Object.entries(files)) {
      await mkdir(path.dirname(path.join(root, rel)), { recursive: true });
      await writeFile(path.join(root, rel), text);
    }
  };

  it('follows .pcss / .postcss imports and .htm / .xhtml stylesheet links (test inputs)', async () => {
    await put({
      'src/a.pcss': "@import './b.postcss';\n",
      'src/b.postcss': '.b { color: red; }\n',
      'src/page.htm': '<link rel="stylesheet" href="./a.pcss">\n',
      'src/page.xhtml': '<link rel="stylesheet" href="./b.postcss" />\n',
    });
    expect(await webDependencies(ctxOf(root), ['src/a.pcss', 'src/page.htm', 'src/page.xhtml'])).toEqual({
      'src/a.pcss': ['src/b.postcss'],
      'src/page.htm': ['src/a.pcss', 'src/b.postcss'],
      'src/page.xhtml': ['src/b.postcss'],
    });
  });
  it('root-relative glob is relative to the project root (packageDir)', async () => {
    await put({
      'web/src/m.ts': "export const g = import.meta.glob('/src/parts/*.ts');\n",
      'web/src/parts/p.ts': 'export const p = 1;\n',
      'src/parts/other.ts': 'export const o = 1;\n',
    });
    expect(await webDependencies(ctxOf(root, 'web'), ['web/src/m.ts'])).toEqual({ 'web/src/m.ts': ['web/src/parts/p.ts'] });
  });
  it('! patterns exclude', async () => {
    await put({
      'src/m.ts': "export const g = import.meta.glob(['./p/*.ts', '!./p/no.ts']);\n",
      'src/p/yes.ts': '', 'src/p/no.ts': '',
    });
    expect(await webDependencies(ctxOf(root), ['src/m.ts'])).toEqual({ 'src/m.ts': ['src/p/yes.ts'] });
  });
  it('rewrites an alias glob through paths, longest prefix first', async () => {
    await put({
      'tsconfig.json': '{ "compilerOptions": { "paths": { "@/*": ["src/*"], "@/ui/*": ["src/widgets/*"] } } }',
      'src/m.ts': "export const g = import.meta.glob('@/ui/*.ts');\n",
      'src/widgets/w.ts': '', 'src/ui/u.ts': '',
    });
    expect(await webDependencies(ctxOf(root), ['src/m.ts'])).toEqual({ 'src/m.ts': ['src/widgets/w.ts'] });
  });
  it('follows extends: paths from the parent resolve against its directory; a child baseUrl wins', async () => {
    await put({
      'base/tsconfig.base.json': '{ // comment\n "compilerOptions": { "paths": { "~/*": ["lib/*"], }, } }',
      'tsconfig.json': '{ "extends": "./base/tsconfig.base.json" }',
      'base/lib/z.ts': '',
      'src/m.ts': "export const g = import.meta.glob('~/*.ts');\n",
    });
    expect(await webDependencies(ctxOf(root), ['src/m.ts'])).toEqual({ 'src/m.ts': ['base/lib/z.ts'] });
    await put({
      'tsconfig.json': '{ "extends": "./base/tsconfig.base.json", "compilerOptions": { "baseUrl": "./src" } }',
    });
    expect(await webDependencies(ctxOf(root), ['src/m.ts'])).toEqual({ 'src/m.ts': [] });
  });
  it('an alias glob that no paths key matches is null, never []', async () => {
    await put({
      'tsconfig.json': '{ "compilerOptions": { "paths": { "@/*": ["src/*"] } } }',
      'src/m.ts': "export const g = import.meta.glob('#nope/*.ts');\n",
    });
    expect(await webDependencies(ctxOf(root), ['src/m.ts'])).toBeNull();
  });
  it('an alias glob with no paths config is null', async () => {
    await put({ 'src/m.ts': "export const g = import.meta.glob('@/x/*.ts');\n" });
    expect(await webDependencies(ctxOf(root), ['src/m.ts'])).toBeNull();
  });
  it('an unresolvable aliased import is null; an unresolvable bare package is skipped', async () => {
    await put({
      'tsconfig.json': '{ "compilerOptions": { "paths": { "@/*": ["src/*"] } } }',
      'src/ok.ts': "import 'left-pad-not-installed';\nimport 'virtual:foo';\nimport 'astro:content';\n",
      'src/alias.ts': "import '@/missing';\n",
    });
    expect(await webDependencies(ctxOf(root), ['src/ok.ts'])).toEqual({ 'src/ok.ts': [] });
    expect(await webDependencies(ctxOf(root), ['src/alias.ts'])).toBeNull();
  });
  it('skips packages that resolve into node_modules', async () => {
    await put({
      'node_modules/pkg/package.json': '{ "name": "pkg", "main": "index.js" }',
      'node_modules/pkg/index.js': "import './inner.js';\n",
      'node_modules/pkg/inner.js': '',
      'src/m.ts': "import 'pkg';\n",
    });
    expect(await webDependencies(ctxOf(root), ['src/m.ts'])).toEqual({ 'src/m.ts': [] });
  });
  it('resolves ./x.js to x.ts and strips ?query suffixes', async () => {
    await put({ 'src/m.ts': "import './x.js';\nimport './y.css?inline';\n", 'src/x.ts': '', 'src/y.css': '' });
    expect(await webDependencies(ctxOf(root), ['src/m.ts'])).toEqual({ 'src/m.ts': ['src/x.ts', 'src/y.css'] });
  });
  it('an unresolvable relative CSS import is null', async () => {
    await put({ 'src/s.css': "@import './gone.css';\n" });
    expect(await webDependencies(ctxOf(root), ['src/s.css'])).toBeNull();
  });

  it('HTML <link rel="stylesheet" href> relative to the file is an edge; a missing one is null', async () => {
    await put({
      'sb/head.html': '<link rel="stylesheet" href="../src/app.css?v=1">\n<link rel="alternate stylesheet" href="./alt.css">\n',
      'src/app.css': '', 'sb/alt.css': '',
      'sb/gone.html': '<link rel="stylesheet" href="./gone.css">\n',
    });
    expect(await depsOf('sb/head.html')).toEqual({ 'sb/head.html': ['sb/alt.css', 'src/app.css'] });
    expect(await depsOf('sb/gone.html')).toBeNull();
  });
  it('HTML root-relative hrefs resolve against <packageDir>/public; not found there is null', async () => {
    await put({
      'web/.storybook/head.html': '<link rel="stylesheet" href="/fonts/f.css">\n',
      'web/public/fonts/f.css': '',
      'web/.storybook/other.html': '<link rel="stylesheet" href="/static/x.css">\n',
      'web/static/x.css': '',
    });
    expect(await webDependencies(ctxOf(root, 'web'), ['web/.storybook/head.html'])).toEqual({ 'web/.storybook/head.html': ['web/public/fonts/f.css'] });
    expect(await webDependencies(ctxOf(root, 'web'), ['web/.storybook/other.html'])).toBeNull();
  });
  it('HTML skips http(s), data and protocol-relative hrefs, and rel values without stylesheet', async () => {
    await put({
      'h.html': [
        '<link rel="stylesheet" href="https://x.test/a.css">', '<link rel="stylesheet" href="http://x.test/a.css">',
        '<link rel="stylesheet" href="data:text/css,a{}">', '<link rel="stylesheet" href="//x.test/a.css">',
        '<link rel="icon" href="./missing.ico">', '<link rel="preload" as="font" href="./missing.woff2">',
        '<link rel="stylesheet">',
      ].join('\n'),
    });
    expect(await depsOf('h.html')).toEqual({ 'h.html': [] });
  });
  it('HTML <link rel="preload" as="style"> counts', async () => {
    await put({ 'p.html': '<link rel="preload" as="style" href="./p.css">\n<link rel="preload" as="style" href="./nope.css">\n', 'p.css': '' });
    expect(await depsOf('p.html')).toBeNull();
    await put({ 'q.html': '<link rel="preload" as="style" href="./p.css">\n' });
    expect(await depsOf('q.html')).toEqual({ 'q.html': ['p.css'] });
  });

  // ---- fix round 1 ----
  const depsOf = (...files: string[]) => webDependencies(ctxOf(root), files);

  it('SCSS bare names: partials, extensions, folders, "as", sass: built-ins', async () => {
    await put({
      'src/a.scss': [
        "@use 'vars';", "@import 'abstracts/mix';", "@use 'x' as o;", "@use 'folder';", "@use 'plain';",
        "@use 'sass:math';", "@use 'with-cfg' with ($a: 'str');",
      ].join('\n'),
      'src/_vars.scss': '', 'src/abstracts/_mix.scss': '', 'src/x.scss': '', 'src/folder/_index.scss': '',
      'src/plain.css': '', 'src/_with-cfg.scss': '',
    });
    expect(await depsOf('src/a.scss')).toEqual({
      'src/a.scss': ['src/_vars.scss', 'src/_with-cfg.scss', 'src/abstracts/_mix.scss', 'src/folder/_index.scss', 'src/plain.css', 'src/x.scss'],
    });
  });
  it('SCSS: an unresolvable bare name is null; a package in node_modules is skipped', async () => {
    await put({
      'node_modules/sasspkg/package.json': '{ "name": "sasspkg", "sass": "index.scss", "main": "index.scss" }',
      'node_modules/sasspkg/index.scss': '',
      'src/b.scss': "@use 'nowhere';\n",
      'src/c.scss': "@use 'sasspkg';\n",
    });
    expect(await depsOf('src/b.scss')).toBeNull();
    expect(await depsOf('src/c.scss')).toEqual({ 'src/c.scss': [] });
  });
  it('indented .sass files', async () => {
    await put({ 'src/d.sass': '@use "vars"\n@import "other"\n.a\n  color: red\n', 'src/_vars.sass': '', 'src/other.sass': '' });
    expect(await depsOf('src/d.sass')).toEqual({ 'src/d.sass': ['src/_vars.sass', 'src/other.sass'] });
  });
  it('jsconfig.json paths are the alias config when there is no tsconfig.json', async () => {
    await put({
      'jsconfig.json': '{ "compilerOptions": { "paths": { "@/*": ["./src/*"] } } }',
      'src/m.js': "import '@/b';\nexport const g = import.meta.glob('@/parts/*.js');\n",
      'src/b.js': '', 'src/parts/p.js': '',
    });
    expect(await depsOf('src/m.js')).toEqual({ 'src/m.js': ['src/b.js', 'src/parts/p.js'] });
    await put({ 'src/n.js': "import '@/missing';\n" });
    expect(await depsOf('src/n.js')).toBeNull();
  });
  it('an unreadable alias config makes an alias-looking specifier null, not a package name', async () => {
    await put({
      'tsconfig.json': '{ "extends": "./gone.json" }',
      'src/e.ts': "import 'lodash';\nimport '@scope/pkg';\n",
      'src/f.ts': "import '@/x';\n",
    });
    expect(await depsOf('src/e.ts')).toEqual({ 'src/e.ts': [] });
    expect(await depsOf('src/f.ts')).toBeNull();
  });
  it('parses JSX in .js and .mjs', async () => {
    await put({ 'src/j.js': 'export default () => <div/>;\n', 'src/k.mjs': 'export const k = () => <p/>;\n' });
    expect(await depsOf('src/j.js', 'src/k.mjs')).toEqual({ 'src/j.js': [], 'src/k.mjs': [] });
  });
  it('directory loads are unknown', async () => {
    await put({
      'src/r.js': "export const c = require.context('./x', true, /\\.js$/);\n",
      'src/w.js': "export const c = import.meta.webpackContext('./x');\n",
    });
    expect(await depsOf('src/r.js')).toBeNull();
    expect(await depsOf('src/w.js')).toBeNull();
  });
  it('.mdx imports are edges; an unparsable ESM block is null', async () => {
    await put({
      'src/Doc.mdx': "import { Meta } from '@storybook/blocks';\nimport * as S from './b';\n\n# Title\n\n<Meta of={S} />\n\n```js\nimport './fenced';\n```\n",
      'src/b.ts': '',
    });
    expect(await depsOf('src/Doc.mdx')).toEqual({ 'src/Doc.mdx': ['src/b.ts'] });
    await put({ 'src/Bad.mdx': 'import {{\n\ntext\n' });
    expect(await depsOf('src/Bad.mdx')).toBeNull();
  });
  it('new URL(literal, import.meta.url) is an edge', async () => {
    await put({
      'src/u.ts': "new Worker(new URL('./w.ts', import.meta.url));\nnew URL('https://x.test/a', import.meta.url);\n",
      'src/w.ts': '',
    });
    expect(await depsOf('src/u.ts')).toEqual({ 'src/u.ts': ['src/w.ts'] });
    await put({ 'src/u2.ts': "new URL('./gone.ts', import.meta.url);\n" });
    expect(await depsOf('src/u2.ts')).toBeNull();
  });
});
