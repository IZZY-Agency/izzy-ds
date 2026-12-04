// Astro frontmatter is the body of an async function: a top-level `return` (a redirect, a 404) and a top-level `await`
// are normal there, and must not hide what the file imports. Every source below is a test input written for this file.
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseSync } from 'oxc-parser';
import { beforeAll, describe, expect, it } from 'vitest';
import { importsOf, RETURN_OUTSIDE_FUNCTION, webDependencies } from '../../../src/adapters/web/graph.js';
import { classifyProject, type WebProject } from '../../../src/adapters/web/project.js';
import type { WebOptions } from '../../../src/adapters/web/options.js';
import type { AdapterContext } from '../../../src/core/adapter.js';
import { tempDir } from '../../helpers/temp.js';

const MODULES = ['a', 'b', 'c', 'd', 'e', 's'];
const page = (frontmatter: string, rest = '<p>test input</p>') => `---\n${frontmatter}\n---\n${rest}\n`;

let root: string;
let project: WebProject;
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
const mods = (...names: string[]) => names.map((n) => `src/${n}.ts`);

beforeAll(async () => {
  root = tempDir('izzy-web-fm-');
  project = { ...classifyProject({}, {}), root, dir: root };
  for (const m of MODULES) await write(`src/${m}.ts`, 'export default 1;\n');
  await write('src/parts/one.ts', 'export default 1;\n');
});

describe('a top-level return in Astro frontmatter', () => {
  it('alone: the closure is empty, not unknown', async () => {
    expect(await closureOf(page("return Astro.redirect('/x/');"))).toEqual([]);
  });
  it('after imports: they are read', async () => {
    expect(await closureOf(page("import a from './a';\nimport b from './b';\nreturn new Response(null, { status: 404 });"))).toEqual(mods('a', 'b'));
  });
  it('inside an if: what stands before and after it is read', async () => {
    expect(await closureOf(page("import a from './a';\nif (!a) {\n  return Astro.redirect('/404');\n}\nconst b = await import('./b');"))).toEqual(mods('a', 'b'));
  });
  it('first: a static import, a re-export, a dynamic import, a glob, a URL and a second return after it are all read', async () => {
    const frontmatter = [
      'return;',
      "import a from './a';",
      "export * from './b';",
      "const c = await import('./c');",
      "const g = import.meta.glob('./parts/*.ts');",
      "const u = new URL('./d.ts', import.meta.url);",
      'if (c) return c;',
      "const e = await import('./e');",
    ].join('\n');
    expect(await closureOf(page(frontmatter))).toEqual([...mods('a', 'b', 'c', 'd', 'e'), 'src/parts/one.ts'].sort());
  });
  it('is read the same as the frontmatter without it', async () => {
    const body = "import a from './a';\nexport { b } from './b';\nconst c = await import('./c');\nconst g = import.meta.glob(['./parts/*.ts']);";
    const without = await importsOf('src/f.astro', page(body), project);
    expect(without.unknownDynamic).toBe(false);
    expect(await importsOf('src/f.astro', page(`${body}\nreturn;`), project)).toEqual(without);
  });
  it('still reports a computed import after it', async () => {
    expect(await closureOf(page("return;\nconst m = await import(`./${name}`);"))).toBeNull();
  });
  it('keeps the <script> block a module: both are read', async () => {
    expect(await closureOf(page("import a from './a';\nreturn;", "<script>\n  import './s';\n</script>"))).toEqual(mods('a', 's'));
  });
});

describe('only that script kind, and only that error', () => {
  it('a <script> block with a top-level return is unknown', async () => {
    expect(await closureOf(page("import a from './a';", "<script>return;</script>"))).toBeNull();
  });
  it.each(['ts', 'tsx', 'js', 'jsx', 'mjs'])('a .%s module with a top-level return is unknown', async (ext) => {
    expect(await closureOf("import a from './a';\nreturn;\n", ext)).toBeNull();
  });
  it('a Vue and a Svelte script with a top-level return stay unreadable', async () => {
    // the repository root has vue and svelte installed; the temp project has neither
    const installed = { ...project, root: process.cwd(), dir: process.cwd() };
    expect((await importsOf('src/f.vue', "<script setup>\nimport a from './a';\nreturn;\n</script>\n", installed)).unknownDynamic).toBe(true);
    await expect(importsOf('src/f.svelte', "<script>\nimport a from './a';\nreturn;\n</script>\n", installed)).rejects.toThrow("'return' outside of function");
  });
  it.each([
    ['a yield', 'return;\nyield 1;'],
    ['a return in a class static block', 'class C { static { return; } }'],
  ])('another error beside the return is still unknown: %s', async (_, frontmatter) => {
    expect(await closureOf(page(`import a from './a';\n${frontmatter}`))).toBeNull();
  });
});

describe('a top-level await in Astro frontmatter', () => {
  it('is read, with and without imports', async () => {
    expect(await closureOf(page("import a from './a';\nconst x = await a();"))).toEqual(mods('a'));
    expect(await closureOf(page("const x = await import('./a');"))).toEqual(mods('a'));
  });
  it('is an await, not a name, in a frontmatter with no import or export', async () => {
    expect(await closureOf(page("const hit = await /x/.exec('x');"))).toEqual([]);
    expect(await closureOf(page("await /x/.test('x');\nconst a = await import('./a');\nreturn;"))).toEqual(mods('a'));
  });
});

// The graph accepts this one diagnostic by its text (oxc gives no error code). A parser upgrade that rewords it, or
// that stops returning the whole tree with it, must fail here and not silently make every redirect page unknown.
describe('the parser the allowance relies on', () => {
  const parse = (code: string) => parseSync('block.ts', code, { lang: 'ts', sourceType: 'module', preserveParens: false });

  it('words a top-level return exactly as the graph expects', () => {
    expect(parse('return;').errors.map((e) => [String(e.severity), e.message])).toEqual([['Error', RETURN_OUTSIDE_FUNCTION]]);
  });
  it('returns the whole tree and module record with it', () => {
    const r = parse("return;\nimport a from './a';\nexport * from './b';\nimport('./c');\nif (a) return 1;");
    expect(r.errors.map((e) => e.message)).toEqual([RETURN_OUTSIDE_FUNCTION, RETURN_OUTSIDE_FUNCTION]);
    expect(r.program.body.map((n) => n.type)).toEqual(['ReturnStatement', 'ImportDeclaration', 'ExportAllDeclaration', 'ExpressionStatement', 'IfStatement']);
    expect(r.module.staticImports.map((i) => i.moduleRequest.value)).toEqual(['./a']);
    expect(r.module.staticExports.flatMap((x) => x.entries.map((e) => e.moduleRequest?.value))).toEqual(['./b']);
    expect(r.module.dynamicImports).toHaveLength(1);
  });
});

// A file @astrojs/compiler-rs refuses comes back without the broken block (the frontmatter's program is empty, a
// <script> may be missing), so what it imports is unknown, never "nothing".
describe('an .astro file the compiler refuses', () => {
  it.each([
    ['a syntax error in the frontmatter', page("import a from './a';\nconst = ;")],
    ['an unterminated string in the frontmatter', page("import a from './a';\nconst x = '")],
    ['a syntax error beside a top-level return', page("import a from './a';\nreturn 1;\nconst = ;")],
    ['a syntax error in a <script> block', page("import a from './a';", "<script>\n  import './s';\n  const = ;\n</script>")],
    ['a broken template expression', page("import a from './a';", "<p>{ </p>\n<script>import './s';</script>")],
  ])('%s: unknown', async (_, source) => {
    expect(await closureOf(source)).toBeNull();
  });
});

describe('which files made the closures unknown', () => {
  const report = async (...files: string[]) => {
    const named: string[] = [];
    const deps = await webDependencies(ctx(), files, (file) => named.push(file));
    return { deps, named };
  };

  it('names every one, an imported one included, once and sorted, and none that was read', async () => {
    await write('src/named/ok.ts', "import b from '../b';\n");
    await write('src/named/z.ts', "import x from './missing';\n");
    await write('src/named/page.astro', page("import ok from './ok';\nimport bad from './broken';"));
    await write('src/named/broken.ts', 'const = ;\n');
    await write('src/named/other.astro', page("import bad from './broken';"));
    expect(await report('src/named/z.ts', 'src/named/page.astro', 'src/named/other.astro')).toEqual({ deps: null, named: ['src/named/broken.ts', 'src/named/z.ts'] });
  });
  it('names none when everything resolves', async () => {
    await write('src/named/fine.ts', "import b from '../b';\n");
    expect(await report('src/named/fine.ts')).toEqual({ deps: { 'src/named/fine.ts': ['src/b.ts'] }, named: [] });
  });
  it('a file a parser throws on is named in the error', async () => {
    await write('src/named/s.svelte', "<script>\nreturn;\n</script>\n");
    // this temp project has no svelte, so reading the file throws
    await expect(webDependencies(ctx(), ['src/named/s.svelte'])).rejects.toThrow(/^src\/named\/s\.svelte: svelte is not installed/);
  });
});
