import { existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as sass from 'sass';
import { describe, expect, it } from 'vitest';
import { packageRoot } from '../../../src/core/package-root.js';
import { webOptionsSchema } from '../../../src/adapters/web/options.js';
import { compiledRows, LINTERS, linkKitPackages, runOn } from './run-on.js';
import { oneName } from '../../helpers/mac-only.js';
import { tempDir } from '../../helpers/temp.js';
import { formsAreOne } from '../../support/unicode.js';

// Every source below is a test input.
const fnLeak = (name: string) => ['@function gap() {', '  @return 13px;', '}', `.${name} {`, '  padding: gap();', '}', ''].join('\n');
const lessEach = (name: string) => ['@list: 13px, 14px;', `.${name} {`, '  each(@list, {', '    margin-block: @value;', '  });', '}', ''].join('\n');
const of = (label: string) => `(in the compiled CSS of ${label})`;

describe('the compiled check: robustness', () => {
  it('puts an entry whose compiled CSS cannot be parsed in failed, and checks the rest', async () => {
    const run = await runOn(
      {
        'u.scss': ['@use "sass:string";', '.a {', '  b: string.unquote("{");', '}', ''].join('\n'),
        'u.less': ['@x: ~"{";', '.a { b: @x; }', ''].join('\n'),
        'ok.scss': fnLeak('ok'),
      },
      { variables: 'run', compile: true },
    );
    expect(run.failed).toEqual([
      { file: 'u.less', error: expect.stringMatching(/^u\.less: the compiled CSS can't be parsed: \d+:\d+ \S/) },
      { file: 'u.scss', error: expect.stringMatching(/^u\.scss: the compiled CSS can't be parsed: \d+:\d+ \S/) },
    ]);
    expect(compiledRows(run)).toEqual([['ok.scss', 5, 'web/registry-only', 'padding: 13px', of('ok.scss')]]);
  });

  it('reports a finding in a partial once, however many entries include it', async () => {
    const run = await runOn({ '_t.scss': fnLeak('t'), 'a.scss': "@use 't';\n", 'b.scss': "@use 't';\n" }, { variables: 'run', compile: true });
    expect(compiledRows(run)).toEqual([['_t.scss', 5, 'web/registry-only', 'padding: 13px', of('a.scss')]]);
  });

  it('puts a one-value Less each(), which crashes the compiler, in failed', async () => {
    const one = ['@list: 13px;', '.a {', '  each(@list, {', '    margin-block: @value;', '  });', '}', ''].join('\n');
    const run = await runOn({ 'one.less': one }, { variables: 'run', compile: true });
    expect(run.failed).toEqual([{ file: 'one.less', error: expect.stringContaining('chunk.split is not a function') }]);
  });

  it('adds a hint when a bare import does not resolve, and not for a relative one', async () => {
    const run = await runOn({ 'bare.scss': "@use 'nopkg';\n", 'rel.scss': "@use './nope';\n" }, { variables: 'run', compile: true });
    expect(run.failed).toEqual([
      { file: 'bare.scss', error: "bare.scss:1: Can't find stylesheet to import.; check the package is installed or add its folder to preprocessor.loadPaths" },
      { file: 'rel.scss', error: "rel.scss:1: Can't find stylesheet to import." },
    ]);
  });
});

describe('the compiled check: entries', () => {
  it('compiles an SCSS file only as an entry nobody in the run imports, markup blocks included', async () => {
    const run = await runOn(
      {
        'a.scss': "@use 'b';\n",
        'b.scss': fnLeak('b'),
        'C.vue': ['<template><p>test input</p></template>', '<style lang="scss">', "@use 'd';", '</style>', ''].join('\n'),
        'd.scss': fnLeak('d'),
      },
      { variables: 'run', compile: true },
    );
    expect(compiledRows(run)).toEqual([
      ['b.scss', 5, 'web/registry-only', 'padding: 13px', of('a.scss')],
      ['d.scss', 5, 'web/registry-only', 'padding: 13px', of('C.vue <style lang="scss"> at line 2')],
    ]);
  });

  it('reads Less imports from the parse tree: a commented or quoted @import imports nothing', async () => {
    const run = await runOn({ 'a.less': ["// @import 'b';", ".a { content: \"@import 'b'\"; }", ''].join('\n'), 'b.less': lessEach('b') }, { variables: 'run', compile: true });
    expect(compiledRows(run)).toEqual([
      ['b.less', 4, 'web/registry-only', 'margin-block: 13px', of('b.less')],
      ['b.less', 4, 'web/registry-only', 'margin-block: 14px', of('b.less')],
    ]);
  });

  it('fails a Less file whose each() no compiled CSS covers', async () => {
    const run = await runOn({ 'e.less': ["@import (reference) 'c';", '.e { margin: 0; }', ''].join('\n'), 'c.less': lessEach('c') }, { variables: 'run', compile: true });
    expect(run.failed).toEqual([{ file: 'c.less', error: "Less each() at line 3 is in no compiled CSS, so izzy-ds can't check it; unroll it or use a mixin" }]);
  });

  it('uses the next installed compiler when the first is out of range', async () => {
    const tools = (dir: string) => {
      linkKitPackages(dir, LINTERS);
      mkdirSync(path.join(dir, 'node_modules/sass'));
      writeFileSync(path.join(dir, 'node_modules/sass/package.json'), JSON.stringify({ name: 'sass', version: '1.60.0', main: 'index.js' }));
      writeFileSync(path.join(dir, 'node_modules/sass/index.js'), '');
      // the kit's sass, installed under the other name
      mkdirSync(path.join(dir, 'node_modules/sass-embedded'), { recursive: true });
      writeFileSync(path.join(dir, 'node_modules/sass-embedded/package.json'), JSON.stringify({ name: 'sass-embedded', version: '1.106.1', type: 'module', exports: { '.': { default: './index.mjs' } } }));
      writeFileSync(path.join(dir, 'node_modules/sass-embedded/index.mjs'), `export * from ${JSON.stringify(path.join(packageRoot(), 'node_modules/sass/sass.node.mjs'))};\n`);
      return dir;
    };
    const run = await runOn({ 'fn.scss': fnLeak('fn') }, { variables: 'run', compile: true, tools });
    expect(run.failed).toEqual([]);
    expect(compiledRows(run)).toEqual([['fn.scss', 5, 'web/registry-only', 'padding: 13px', of('fn.scss')]]);
  });
});

describe('the compiled check: where findings go', () => {
  it('sends a finding in a repo file outside the run to the importing line, and drops one in a generated file', async () => {
    const run = await runOn(
      {
        'main.scss': ['// test input', "@use 'lib/x';", ''].join('\n'),
        'lib/_x.scss': ['.x {', '  padding: 13px;', '}', ''].join('\n'),
        'gen.scss': "@use 'lib/gen';\n",
        'lib/_gen.scss': ['.g {', '  padding: 13px;', '}', ''].join('\n'),
      },
      { variables: 'run', compile: true, run: ['main.scss', 'gen.scss'], generated: ['lib/_gen.scss'] },
    );
    expect(compiledRows(run)).toEqual([['main.scss', 2, 'web/registry-only', 'padding: 13px', '(in the compiled CSS of main.scss, from lib/_x.scss)']]);
  });

  // issue #277
  it.runIf(formsAreOne()).each([['ge\u0301ne\u0301re\u0301', 'g\u00e9n\u00e9r\u00e9'], ['g\u00e9n\u00e9r\u00e9', 'ge\u0301ne\u0301re\u0301']])('drops one in a generated file listed under %j when the config holds %j', async (disk, typed) => {
    const files = { 'main.scss': `@use '${disk}/x';\n`, [`${disk}/_x.scss`]: '.g {\n  padding: 13px;\n}\n' }; // test input
    const rows = async (generated: string[]) => compiledRows(await runOn(files, { variables: 'run', compile: true, run: ['main.scss'], generated }));
    expect(await rows([])).toHaveLength(1);
    expect(await rows([`${typed}/_x.scss`])).toEqual([]);
  });

  it('sends a node_modules finding to the line that imports the package, matched exactly', async () => {
    const pkg = (name: string, body: string) => ({
      [`node_modules/${name}/package.json`]: JSON.stringify({ name, version: '1.0.0' }),
      [`node_modules/${name}/_index.scss`]: body,
    });
    const run = await runOn(
      {
        ...pkg('fakepkg', ['.f {', '  padding: 13px;', '}', ''].join('\n')),
        ...pkg('fakepkg-theme', ['.t {', '  margin: 0;', '}', ''].join('\n')),
        '_mid.scss': ["@use 'fakepkg-theme';", "@use 'fakepkg';", ''].join('\n'),
        'main.scss': ['// test input', "@use 'mid';", ''].join('\n'),
        'direct.scss': ["@use 'fakepkg-theme';", "@use 'fakepkg';", ''].join('\n'),
      },
      {
        variables: 'run',
        compile: true,
        run: ['_mid.scss', 'main.scss', 'direct.scss'],
        preprocessor: { loadPaths: ['node_modules'] },
        tools: (dir) => linkKitPackages(dir, [...LINTERS, 'sass']),
      },
    );
    expect(compiledRows(run)).toEqual([
      ['_mid.scss', 2, 'web/registry-only', 'padding: 13px', '(in the compiled CSS of main.scss, from fakepkg)'],
      ['direct.scss', 2, 'web/registry-only', 'padding: 13px', '(in the compiled CSS of direct.scss, from fakepkg)'],
    ]);
  });
});

describe('preprocessor.prepend', () => {
  const vue = [
    '<template><p>test input</p></template>',
    '<style lang="scss">',
    '.a {',
    '  margin: $pad;',
    '}',
    '@each $k, $v in (sm: 4px) {',
    '  .p-#{$k} {',
    '    padding: $v;',
    '  }',
    '}',
    '</style>',
    '',
  ].join('\n');
  const entry = ['.e {', '  margin: $pad;', '}', '@function gap() {', '  @return 13px;', '}', '.f {', '  padding: gap();', '}', ''].join('\n');
  const sources = { '_globals.scss': '$pad: var(--fx-space-inline-md);\n', 'P.vue': vue, 'e.scss': entry };

  it('is injected before every entry and markup block, and lines still map exactly', async () => {
    const run = await runOn(sources, { variables: 'run', compile: true, preprocessor: { prepend: ['_globals.scss'] } });
    expect(run.failed).toEqual([]);
    expect(compiledRows(run)).toEqual([
      ['P.vue', 8, 'web/registry-only', 'padding: 4px', of('P.vue <style lang="scss"> at line 2')],
      ['e.scss', 8, 'web/registry-only', 'padding: 13px', of('e.scss')],
    ]);
  });

  it('is what defines the globals: without it, neither compiles', async () => {
    const run = await runOn(sources, { variables: 'run', compile: true });
    expect(run.failed.map((f) => f.file)).toEqual(['P.vue', 'e.scss']);
  });

  it('takes repo-relative POSIX paths', () => {
    expect(webOptionsSchema.parse({ preprocessor: { prepend: ['src/_globals.scss'] } }).preprocessor).toEqual({ loadPaths: [], prepend: ['src/_globals.scss'], timeoutSeconds: 60 });
    expect(() => webOptionsSchema.parse({ preprocessor: { prepend: ['../g.scss'] } })).toThrow();
  });
});

describe('the compiled check: entries come from what was loaded', () => {
  it('compiles a sheet whose only "import" loaded nothing, or loaded another file', async () => {
    const run = await runOn(
      {
        'a1.scss': "@import 'b1.css';\n",
        'b1.scss': fnLeak('b1'),
        'a2.scss': "@import 'b2' screen;\n",
        'b2.scss': fnLeak('b2'),
        'a3.scss': "@import url('b3');\n",
        'b3.scss': fnLeak('b3'),
        'a4.scss': "@use 'b4.css';\n",
        'b4.css': '.x {\n  margin: 0;\n}\n',
        'b4.scss': fnLeak('b4'),
        'a5.scss': "@use 'b5';\n",
        '_b5.scss': '$x: 0;\n',
        'lp/b5.scss': fnLeak('b5'),
      },
      { variables: 'run', compile: true, preprocessor: { loadPaths: ['lp'] } },
    );
    expect(run.failed).toEqual([]);
    expect(compiledRows(run)).toEqual([
      ['b1.scss', 5, 'web/registry-only', 'padding: 13px', of('b1.scss')],
      ['b2.scss', 5, 'web/registry-only', 'padding: 13px', of('b2.scss')],
      ['b3.scss', 5, 'web/registry-only', 'padding: 13px', of('b3.scss')],
      ['b4.scss', 5, 'web/registry-only', 'padding: 13px', of('b4.scss')],
      ['lp/b5.scss', 5, 'web/registry-only', 'padding: 13px', of('lp/b5.scss')],
    ]);
  });
});

describe('the compiled check: same-line findings', () => {
  it('keeps a compiled finding on a line where a source finding of the same rule names another property', async () => {
    const scss = ['@function gap() {', '  @return 13px;', '}', '.a { color: #777; padding: gap(); }', ''].join('\n');
    const run = await runOn({ 'line.scss': scss }, { variables: 'run', compile: true });
    const registry = run.findings.filter((f) => f.rule === 'web/registry-only').map((f) => [f.line, f.snippet, f.message.includes('compiled')]);
    expect(registry).toEqual([
      [4, 'color: #777', false],
      [4, 'padding: 13px', true],
    ]);
  });
});

describe('the compiled check: transitive attribution', () => {
  it('walks loaded files back to the run file import that brought a finding in', async () => {
    const run = await runOn(
      {
        'chain.scss': ["@use 'other';", '// test input', "@use 'lib/a';", ''].join('\n'),
        '_other.scss': '$o: 0;\n',
        'lib/_a.scss': "@use 'b';\n",
        'lib/_b.scss': ['.b {', '  padding: 13px;', '}', ''].join('\n'),
      },
      { variables: 'run', compile: true, run: ['chain.scss', '_other.scss'] },
    );
    expect(compiledRows(run)).toEqual([['chain.scss', 3, 'web/registry-only', 'padding: 13px', '(in the compiled CSS of chain.scss, from lib/_b.scss)']]);
  });
});

describe('the compiled check: Sass lookup', () => {
  it('loads an import-only file for @import, as Sass does', async () => {
    const run = await runOn(
      { 'imp.scss': "@import 'x';\n", '_x.scss': '.x {\n  margin: 0;\n}\n', '_x.import.scss': fnLeak('y') },
      { variables: 'run', compile: true },
    );
    expect(run.failed).toEqual([]);
    expect(compiledRows(run)).toEqual([['_x.import.scss', 5, 'web/registry-only', 'padding: 13px', of('imp.scss')]]);
  });

  it('fails an ambiguous load, as Sass does', async () => {
    const run = await runOn(
      { 'amb.scss': "@use 'z';\n", '_z.scss': '.z {\n  margin: 0;\n}\n', 'z.scss': '.z {\n  margin: 0;\n}\n' },
      { variables: 'run', compile: true, run: ['amb.scss'] },
    );
    expect(run.failed).toEqual([{ file: 'amb.scss', error: expect.stringMatching(/^amb\.scss:1: It's not clear which file to import/) }]);
  });
});

// Whether this machine's temp filesystem ignores case (APFS and NTFS by default do; Linux CI's ext4 doesn't).
const caseInsensitive = (() => {
  const dir = tempDir('izzy-case-');
  try {
    writeFileSync(path.join(dir, 'a'), '');
    return existsSync(path.join(dir, 'A'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
})();

describe('the compiled check: pkg: as Sass resolves it', () => {
  // test inputs: four package layouts; every stylesheet sets a distinct raw padding, so the output names the file loaded
  const leak = (n: number) => `@function g() {\n  @return ${n}px;\n}\n.m${n} {\n  padding: g();\n}\n`;
  const json = (o: object) => JSON.stringify(o);
  const layout: Record<string, string> = {
    'pk.scss': "@use 'pkg:theme-pkg/theme';\n@use 'pkg:pat/button';\n@use 'pkg:short';\n@use 'pkg:a';\n",
    // a subpath export with a sass condition (and a decoy where the subpath would be on disk)
    'node_modules/theme-pkg/package.json': json({ name: 'theme-pkg', exports: { './theme': { sass: './scss/_theme.scss', default: './theme.js' } } }),
    'node_modules/theme-pkg/scss/_theme.scss': leak(13),
    'node_modules/theme-pkg/_theme.scss': leak(23),
    // a subpath pattern
    'node_modules/pat/package.json': json({ name: 'pat', exports: { './*': { sass: './scss/*.scss' } } }),
    'node_modules/pat/scss/button.scss': leak(14),
    'node_modules/pat/_button.scss': leak(24),
    // the shorthand: conditions at the top of exports
    'node_modules/short/package.json': json({ name: 'short', exports: { sass: './short.scss', default: './index.js' } }),
    'node_modules/short/short.scss': leak(15),
    'node_modules/short/_index.scss': leak(25),
    // a nested node_modules: b resolves from the file that loads it, not from the project
    'node_modules/a/package.json': json({ name: 'a', sass: '_a.scss' }),
    'node_modules/a/_a.scss': "@use 'pkg:b';\n",
    'node_modules/a/node_modules/b/package.json': json({ name: 'b', sass: '_b.scss' }),
    'node_modules/a/node_modules/b/_b.scss': leak(16),
    'node_modules/b/package.json': json({ name: 'b', sass: '_b.scss' }),
    'node_modules/b/_b.scss': leak(26),
  };
  const paddings = (css: string) => [...css.matchAll(/padding: (\d+px)/g)].map((m) => `padding: ${m[1]}`).sort();

  it('loads the files Sass NodePackageImporter loads: subpath exports, patterns, the shorthand, nested node_modules', async () => {
    const dir = realpathSync(tempDir('izzy-pkg-'));
    let real: string[];
    try {
      for (const [file, text] of Object.entries(layout)) {
        mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
        writeFileSync(path.join(dir, file), text);
      }
      const out = await sass.compileStringAsync(layout['pk.scss']!, { url: pathToFileURL(path.join(dir, 'pk.scss')), importers: [new sass.NodePackageImporter(dir)] });
      real = paddings(out.css);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    expect(real).toEqual(['padding: 13px', 'padding: 14px', 'padding: 15px', 'padding: 16px']);
    const run = await runOn(layout, { variables: 'run', compile: true, run: ['pk.scss'], tools: (d) => linkKitPackages(d, [...LINTERS, 'sass']) });
    expect(run.failed).toEqual([]);
    expect(compiledRows(run).map((r) => r[3]).sort()).toEqual(real);
  });
});

describe('the compiled check: Sass URLs and paths', () => {
  it.runIf(oneName(caseInsensitive))('loads one module for the same file named in another case, as Dart Sass does', async () => {
    const run = await runOn({ 'two.scss': "@use 'x';\n@use 'X';\n", '_x.scss': fnLeak('x') }, { variables: 'run', compile: true });
    expect(run.failed).toEqual([]);
    expect(compiledRows(run)).toEqual([['_x.scss', 5, 'web/registry-only', 'padding: 13px', of('two.scss')]]);
  });

  it('decodes a URL before joining it to a load path: a space, a non-ASCII name', async () => {
    const run = await runOn({ 'sp.scss': "@use 'my dir/tök';\n", 'lp/my dir/_tök.scss': fnLeak('t') }, { variables: 'run', compile: true, preprocessor: { loadPaths: ['lp'] } });
    expect(run.failed).toEqual([]);
    expect(compiledRows(run)).toEqual([['lp/my dir/_tök.scss', 5, 'web/registry-only', 'padding: 13px', of('sp.scss')]]);
  });
});
