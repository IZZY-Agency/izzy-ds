// PR #56 review round 1 (Z01-Z03, Z10): edges the web graph must not drop, and the one `return` it may tolerate. Every
// source below is a test input written for this file.
import { symlinkSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { webDependencies } from '../../../src/adapters/web/graph.js';
import type { WebOptions } from '../../../src/adapters/web/options.js';
import type { AdapterContext } from '../../../src/core/adapter.js';
import { packageRoot } from '../../../src/core/package-root.js';
import { tempDir } from '../../helpers/temp.js';

let root: string;
let count = 0;
const ctx = () => ({ root, config: { packageDir: '.' } }) as unknown as AdapterContext<WebOptions>; // test input: the graph reads only root and packageDir
const write = async (rel: string, text: string) => {
  await mkdir(path.dirname(path.join(root, rel)), { recursive: true });
  await writeFile(path.join(root, rel), text);
};
const closureOf = async (source: string, ext = 'astro'): Promise<string[] | null> => {
  const file = `src/case-${++count}.${ext}`;
  await write(file, source);
  const deps = await webDependencies(ctx(), [file]);
  return deps === null ? null : deps[file]!;
};
const page = (frontmatter: string, rest = '<p>test input</p>') => `---\n${frontmatter}\n---\n${rest}\n`;

beforeAll(async () => {
  root = tempDir('izzy-web-review1-');
  // the kit's own install gives the Vue compiler (and no astro, so .astro files go to the kit's compiler-rs)
  symlinkSync(path.join(packageRoot(), 'node_modules'), path.join(root, 'node_modules'), 'dir');
  for (const m of ['a', 'b', 'client', 's']) await write(`src/${m}.ts`, 'export default 1;\n');
  await write('src/lib/client.ts', 'export default 1;\n');
  await write('src/icons/one.svg', '<svg xmlns="http://www.w3.org/2000/svg"/>\n');
  await write('src/icons/two.svg', '<svg xmlns="http://www.w3.org/2000/svg"/>\n');
  await write('src/icons/three.png', 'test input\n');
});

describe('Z01: a <script src> that Astro bundles is an edge', () => {
  const RET = "if (!Astro.props.ok) return Astro.redirect('/x/');";
  it('a local src beside a conditional return', async () => {
    expect(await closureOf(page(RET, '<script src="./client.ts"></script>'))).toEqual(['src/client.ts']);
  });
  it('a local src in any .astro file, nested in a component or an expression', async () => {
    expect(await closureOf('<script src="./lib/client.ts"></script>\n')).toEqual(['src/lib/client.ts']);
    expect(await closureOf('<Layout><script src="./client.ts"></script></Layout>\n')).toEqual(['src/client.ts']);
    expect(await closureOf('{true && <script src="./client.ts"></script>}\n')).toEqual(['src/client.ts']);
  });
  it('a local src that is missing is unknown', async () => {
    expect(await closureOf('<script src="./gone.ts"></script>\n')).toBeNull();
  });
  it('an expression src is unknown', async () => {
    expect(await closureOf(page("const s = './client.ts';", '<script src={s}></script>'))).toBeNull();
  });
  it('is:inline, any other attribute, a spread, a remote or a public root URL: not an edge, not unknown', async () => {
    expect(await closureOf('<script is:inline src="./client.ts"></script>\n')).toEqual([]);
    expect(await closureOf('<script type="module" src="./client.ts"></script>\n')).toEqual([]);
    expect(await closureOf('<script defer src="./client.ts"></script>\n')).toEqual([]);
    expect(await closureOf(page("const a = { src: './client.ts' };", '<script {...a}></script>'))).toEqual([]);
    expect(await closureOf('<script src="https://cdn.example/a.js"></script>\n')).toEqual([]);
    expect(await closureOf('<script src="/scripts/analytics.js"></script>\n')).toEqual([]);
  });
  it('a root URL that is a file under the package root is an edge', async () => {
    expect(await closureOf('<script src="/src/client.ts"></script>\n')).toEqual(['src/client.ts']);
  });
});

describe('Z02: new URL with a template and import.meta.url is the glob Vite makes of it', () => {
  const ICONS = ['src/icons/one.svg', 'src/icons/two.svg'];
  const URL_TPL = 'const u = (name: string) => new URL(`./icons/${name}.svg`, import.meta.url);';
  it('in an .astro frontmatter and <script>', async () => {
    expect(await closureOf(page(URL_TPL))).toEqual(ICONS);
    expect(await closureOf(`<script>\n${URL_TPL}\n</script>\n`)).toEqual(ICONS);
  });
  it('in a .ts module', async () => {
    expect(await closureOf(URL_TPL, 'ts')).toEqual(ICONS);
  });
  it('in a Vue script', async () => {
    expect(await closureOf(`<script setup lang="ts">\n${URL_TPL}\n</script>\n<template><p>test input</p></template>\n`, 'vue')).toEqual(ICONS);
  });
  it('a query is not part of the pattern, and expressions side by side are one star', async () => {
    expect(await closureOf('const u = (a: string, b: string) => new URL(`./icons/${a}${b}.svg?raw`, import.meta.url);', 'ts')).toEqual(ICONS);
  });
  it('a pattern that would start with a star is left to the runtime by Vite: no edge', async () => {
    expect(await closureOf('const u = (d: string) => new URL(`${d}/one.svg`, import.meta.url);', 'ts')).toEqual([]);
  });
});

describe('Z03: only a return in the component body is tolerated', () => {
  it('a return in a namespace is unknown', async () => {
    expect(await closureOf(page("import a from './a';\nnamespace N { return; }"))).toBeNull();
  });
  it('a return in a declared module or a class static block is unknown', async () => {
    expect(await closureOf(page("import a from './a';\ndeclare module 'x' { return; }"))).toBeNull();
    expect(await closureOf(page("import a from './a';\nclass C { static { return; } }"))).toBeNull();
  });
  it('a return in try/catch/finally, a loop, a switch, a labelled and a plain block is read', async () => {
    const frontmatter = [
      "import a from './a';",
      'try { return 1; } catch { return 2; } finally { return 3; }',
      'l: for (;;) { switch (a) { case 1: { return 1; } } }',
      'while (a) return;',
      '{ return; }',
      "import b from './b';",
    ].join('\n');
    expect(await closureOf(page(frontmatter))).toEqual(['src/a.ts', 'src/b.ts']);
  });
});

describe('Z10: the return beside other syntax', () => {
  it('try/catch, TypeScript syntax, CRLF and a BOM around the return: every import is read', async () => {
    const frontmatter = [
      "import a from './a';",
      'interface Props { id?: string }',
      'const { id } = Astro.props as Props;',
      'try {',
      "  if (!id) return Astro.redirect('/x/');",
      '} catch (e: unknown) {',
      '  return new Response(null, { status: 500 });',
      '}',
      "import b from './b';",
    ].join('\r\n');
    expect(await closureOf(`﻿---\r\n${frontmatter}\r\n---\r\n<p>test input</p>\r\n`)).toEqual(['src/a.ts', 'src/b.ts']);
  });
  it('require.context after a return still makes the graph unresolved, and a neighbouring static import was read', async () => {
    const file = `src/case-${++count}.astro`;
    await write(file, page("import a from './a';\nreturn;\nconst ctx = require.context('./parts', true);"));
    const named: string[] = [];
    expect(await webDependencies(ctx(), [file, 'src/a.ts'], (f) => named.push(f))).toBeNull();
    expect(named).toEqual([file]); // src/a.ts was read and resolved: it is not named
    const withoutContext = `src/case-${++count}.astro`;
    await write(withoutContext, page("import a from './a';\nreturn;"));
    expect((await webDependencies(ctx(), [withoutContext]))?.[withoutContext]).toEqual(['src/a.ts']);
  });
});

// Z04: Astro 7.4.2 compiles with @astrojs/compiler-rs and throws on any error diagnostic (core/compile/compile.js,
// handleCompileResultErrors), so with the project's own compiler-rs an error is one Astro refuses too. The kit's own
// compiler-rs is a fallback for a project whose astro has none: there, only an error that hides what the file imports
// (an unread frontmatter, a <script> after the error) makes the file unknown.
describe('Z04: which compiler errors make an .astro file unknown', () => {
  const LI = page("import a from './a';", '<ul><li>one<li>two</ul>');
  it('the fallback compiler: valid markup with optional end tags keeps its edges', async () => {
    expect(await closureOf(LI)).toEqual(['src/a.ts']);
    expect(await closureOf(page("import a from './a';", '<p>one<p>two'))).toEqual(['src/a.ts']);
  });
  it('the fallback compiler: a frontmatter syntax error is unknown, with or without non-ASCII text before it', async () => {
    expect(await closureOf(page("import a from './a';\nconst = ;"))).toBeNull();
    expect(await closureOf(page("import a from './a';\nconst s = 'éééééé';\nconst = ;"))).toBeNull();
  });
  it('the fallback compiler: a template error with a <script> after it is unknown', async () => {
    expect(await closureOf(page("import a from './a';", "<ul><li>one<li>two</ul>\n<script>import './s';</script>"))).toBeNull();
  });
  it("the project's own compiler: any error is unknown, as Astro refuses the file", async () => {
    const own = tempDir('izzy-web-review1-own-');
    // test input: a stand-in `astro` package whose only use is to locate the real @astrojs/compiler-rs beside it
    await mkdir(path.join(own, 'node_modules', 'astro'), { recursive: true });
    await writeFile(path.join(own, 'node_modules', 'astro', 'package.json'), '{"name":"astro","version":"7.4.2","type":"module","main":"index.js"}\n');
    await writeFile(path.join(own, 'node_modules', 'astro', 'index.js'), 'export {};\n');
    await mkdir(path.join(own, 'node_modules', '@astrojs'), { recursive: true });
    symlinkSync(path.join(packageRoot(), 'node_modules', '@astrojs', 'compiler-rs'), path.join(own, 'node_modules', '@astrojs', 'compiler-rs'), 'dir');
    await writeFile(path.join(own, 'package.json'), '{"name":"test-input","private":true,"dependencies":{"astro":"7.4.2"}}\n');
    await mkdir(path.join(own, 'src'), { recursive: true });
    await writeFile(path.join(own, 'src', 'a.ts'), 'export default 1;\n');
    await writeFile(path.join(own, 'src', 'li.astro'), LI);
    await writeFile(path.join(own, 'src', 'ok.astro'), page("import a from './a';"));
    const owned = { root: own, config: { packageDir: '.' } } as unknown as AdapterContext<WebOptions>;
    expect(await webDependencies(owned, ['src/ok.astro'])).toEqual({ 'src/ok.astro': ['src/a.ts'] });
    expect(await webDependencies(owned, ['src/li.astro'])).toBeNull();
  });
});
