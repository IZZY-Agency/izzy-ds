import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { loadConfig, parseConfig } from '../../../src/core/config.js';
import { packageRoot } from '../../../src/core/package-root.js';
import { HOME_DIR } from '../../../src/core/layout.js';
import { loadRegistry, REGISTRY_PATH, type Registry } from '../../../src/core/registry.js';
import { isRepoPath } from '../../../src/core/safe-fs.js';
import { ALLOWED, STRICT_VALUE_PROPERTIES } from '../../../src/adapters/web/source/constrained.js';
import { editorRoot } from '../../../src/adapters/web/source/editor-root.js';
import { collectFeeds, collectScope } from '../../../src/adapters/web/source/feeds.js';
import { compiledStylelintConfig, kitStylelintConfig, type KitSyntax } from '../../../src/adapters/web/source/stylelint-config.js';
import { pluginPath, RULES } from '../../../src/adapters/web/source/stylelint-plugin.js';
import { runStylelint, type ToolRun } from '../../../src/adapters/web/source/stylelint-run.js';
import type { Feeds } from '../../../src/adapters/web/source/value-check.js';
import { webOptionsSchema } from '../../../src/adapters/web/options.js';
import { classifyProject, type WebProject } from '../../../src/adapters/web/project.js';
import { installedVersion, resolveFromProject } from '../../../src/adapters/web/tools.js';
import { compiledRows as compiled, LINTERS, linkKitPackages, runOn } from './run-on.js';
import { tempDir } from '../../helpers/temp.js';
import { kitVersion } from '../../../src/lifecycle/package.js';
import { psWord, shellWord } from '../../../src/lifecycle/shell.js';
import { installKit } from '../../lifecycle/helpers/install-kit.js';

// test/fixtures/web-css is a test input; its README.md holds the expected findings, written before the runner.
const root = realpathSync(path.join(import.meta.dirname, '../../fixtures/web-css'));
const p: WebProject = { ...classifyProject({}, {}), root, dir: root };
const files = readdirSync(path.join(root, 'src')).sort().map((f) => `src/${f}`);
const readme = readFileSync(path.join(root, 'README.md'), 'utf8');

type Row = [file: string, line: number, rule: string, symbol: string, snippet: string, marker: string, reason: string];
const cell = (c: string) => c.trim().replace(/^`(.*)`$/, '$1');
const byRow = (a: Row, b: Row) => JSON.stringify(a) < JSON.stringify(b) ? -1 : JSON.stringify(a) > JSON.stringify(b) ? 1 : 0;

// The rows of the README table under `heading`.
function table(heading: string): string[][] {
  const section = readme.split(/^## /m).find((s) => s.startsWith(heading));
  if (section === undefined) throw new Error(`README has no "## ${heading}" section`);
  return section
    .split('\n')
    .filter((l) => l.startsWith('|'))
    .slice(2)
    .map((l) => l.slice(1, -1).split('|').map(cell));
}

const expectedRows = (): Row[] =>
  table('Expected findings').map(([file, line, rule, symbol, snippet, marker, reason]) => [file!, Number(line), rule!, symbol!, snippet!, marker!, reason!] as Row).sort(byRow);

describe('runStylelint on test/fixtures/web-css', () => {
  let registry: Registry;
  let generated: string[];
  let feeds: Feeds;
  let variables: Map<string, string[]>;
  let run: ToolRun;
  const texts = () => files.map((f) => ({ path: f, text: readFileSync(path.join(root, f), 'utf8') }));

  beforeAll(async () => {
    registry = await loadRegistry(root);
    const web = (await loadConfig(root)).platforms.web!;
    generated = web.generated;
    let functions: Set<string>;
    ({ feeds, variables, functions } = await collectScope(texts(), p));
    const { preprocessor } = webOptionsSchema.parse(web.options ?? {});
    run = await runStylelint(p, files, { registry, tailwind: {}, feeds, generated, variables, functions, preprocessor });
  });

  it('reports exactly the expected findings table in the fixture README', () => {
    const actual: Row[] = run.findings
      .map((f) => [f.file!, f.line!, f.rule, f.symbol!, f.snippet!, f.suppression?.marker ?? '', f.suppression?.reason ?? ''] as Row)
      .sort(byRow);
    expect(actual).toEqual(expectedRows());
  });

  it('gives every finding the web scope, the source stage, a repo-relative file and a message', () => {
    expect(run.findings.length).toBeGreaterThan(0);
    for (const f of run.findings) {
      expect(f.scope).toBe('web');
      expect(f.stage).toBe('source');
      expect(isRepoPath(f.file!)).toBe(true);
      expect(f.message).not.toBe('');
    }
  });

  it('puts a file with a parse error in failed, not in findings', () => {
    expect(run.failed.map((f) => f.file)).toEqual(table('Expected failures').map(([file]) => file));
    for (const f of run.failed) expect(f.error).not.toBe('');
    const failed = new Set(run.failed.map((f) => f.file));
    expect(run.findings.filter((f) => failed.has(f.file!))).toEqual([]);
    expect(run.files).toEqual(files);
  });

  it('collects feeds across files: custom properties and preprocessor variables used in constrained properties', async () => {
    expect([...feeds.keys()].sort()).toEqual(['$edge', '$gap', '$ink', '$spacer', '--fx-color-text-default', '--gap', '@gap', '@ink', '@spacer']);
    expect(await collectFeeds(texts(), p)).toEqual(feeds);
  });

  it('collects the SCSS functions the run defines', async () => {
    // Test input
    const scope = await collectScope([{ path: 'f.scss', text: '@function twice($n) { @return $n * 2; }\n' }], p);
    expect([...scope.functions]).toEqual(['twice']);
  });

  it('collects every preprocessor variable definition across files', () => {
    expect(Object.fromEntries([...variables].sort(([a], [b]) => (a < b ? -1 : 1)))).toEqual({
      $edge: ['var(--fx-color-text-default)', '#777'],
      $gap: ['13px'],
      $ink: ['var(--fx-color-text-default)'],
      '@gap': ['13px'],
      '@ink': ['var(--fx-color-text-default)'],
    });
  });

  it('names a preprocessor variable defined nowhere in the repo', () => {
    const message = (file: string, line: number) => run.findings.find((f) => f.file === file && f.line === line && f.rule === 'web/registry-only')?.message;
    expect(message('src/vars.scss', 12)).toBe('preprocessor variable bootstrap.$spacer has no registry-clean definition in this repo; use the registry custom property');
    expect(message('src/vars.less', 9)).toBe('preprocessor variable @spacer has no registry-clean definition in this repo; use the registry custom property');
  });

  it('needs the cross-file feeds to report a raw custom property used in another file', async () => {
    const alone = await runStylelint(p, ['src/a.css'], { registry, tailwind: {}, feeds: new Map(), generated, variables: new Map(), functions: new Set() });
    expect(alone.findings.filter((f) => f.rule === 'web/no-raw-custom-property')).toEqual([]);
  });

  it("still sees a file's own variable definitions without the run's", async () => {
    const alone = await runStylelint(p, ['src/vars.scss'], { registry, tailwind: {}, feeds, generated, variables: new Map(), functions: new Set(), compile: false });
    const lines = alone.findings.filter((f) => f.rule === 'web/registry-only').map((f) => f.line);
    expect(lines).toEqual([8, 9, 11, 12]); // $gap and $edge are raw here; $ink (line 10) is clean
  });

  it('exempts generated files from the izzy-ds rules, with config globs relative to the repo root', async () => {
    const asGenerated = await runStylelint(p, ['src/a.css'], { registry, tailwind: {}, feeds, generated: ['src/a.css'], variables, functions: new Set() });
    expect(asGenerated.findings.filter((f) => !f.rule.startsWith('web/stylelint/'))).toEqual([]);
    expect(asGenerated.findings.some((f) => f.rule === 'web/stylelint/color-no-hex')).toBe(true);
  });
});

describe('preprocessor variables across the run', () => {
  // Test inputs
  const sources = { 'tokens.scss': '$gap: var(--fx-space-inline-md);\n', 'use.scss': '.a {\n  padding: $gap;\n}\n' };

  it('accept a use whose every definition in the run is registry-clean', async () => {
    expect((await runOn(sources, { variables: 'run' })).findings).toEqual([]);
  });

  it('report a use whose definition the run has not seen', async () => {
    const run = await runOn(sources);
    expect(run.findings.map((f) => [f.file, f.line, f.rule])).toEqual([['use.scss', 2, 'web/registry-only']]);
  });
});

describe('preprocessor mixins, functions and loops', () => {
  const izzy = (run: ToolRun) => run.findings.filter((f) => !f.rule.startsWith('web/stylelint/')).map((f) => [f.line, f.rule, f.message]);

  it('leave SCSS parameters and loop variables unjudged, and judge the arguments of a call', async () => {
    // Test input
    const scss = [
      '$gap: var(--fx-space-inline-md);',
      '@mixin pad($size, $edge: var(--fx-color-text-default)) {',
      '  padding: $size;',
      '  border-color: $edge;',
      '}',
      '@function twice($n) {',
      '  @return $n * 2;',
      '}',
      '@each $s in (1, 2) {',
      '  .p-#{$s} { margin-block: $s; }',
      '}',
      '@for $i from 1 through 3 {',
      '  .m-#{$i} { margin-inline: $i; }',
      '}',
      '.a {',
      '  @include pad(13px);',
      '  @include pad(var(--fx-space-inline-md));',
      '  @include pad($gap, $edge: #777);',
      '  padding-block: twice(13px);',
      '}',
      '',
    ].join('\n');
    expect(izzy(await runOn({ 'm.scss': scss }, { variables: 'run' }))).toEqual([
      [16, 'web/registry-only', 'pass a registry custom property to pad (got 13px)'],
      [18, 'web/registry-only', 'pass a registry custom property to pad (got $edge: #777)'],
      [19, 'web/registry-only', 'pass a registry custom property to twice (got 13px)'],
    ]);
  });

  it('judge parameter defaults as variable definitions: raw ones fail, registry custom properties and clean variables pass', async () => {
    const defaults = (run: ToolRun) =>
      run.findings.filter((f) => f.rule === 'web/no-raw-preprocessor-variable').map((f) => [f.line, f.symbol, f.snippet]);
    // Test inputs
    const scss = [
      '$ok: var(--fx-space-inline-md);',
      '@mixin pad($size: 13px, $edge: var(--fx-color-text-default)) {',
      '  padding: $size;',
      '  border-color: $edge;',
      '}',
      '@mixin spaced($g: $ok) {',
      '  gap: $g;',
      '}',
      '@function tone($c: #777) {',
      '  @return $c;',
      '}',
      '',
    ].join('\n');
    expect(defaults(await runOn({ 'd.scss': scss }, { variables: 'run' }))).toEqual([
      [2, '(root)', '@mixin pad($size: 13px, $edge: var(--fx-color-text-default))'],
      [9, '(root)', '@function tone($c: #777)'],
    ]);
    const less = ['.pad(@size: 13px; @edge: var(--fx-color-text-default)) {', '  padding: @size;', '  border-color: @edge;', '}', ''].join('\n');
    expect(defaults(await runOn({ 'd.less': less }, { variables: 'run' }))).toEqual([
      [1, '(root)', '.pad(@size: 13px; @edge: var(--fx-color-text-default))'],
    ]);
  });

  it('do the same for Less mixins', async () => {
    // Test input
    const less = [
      '.pad(@size; @edge: var(--fx-color-text-default)) {',
      '  padding: @size;',
      '  border-color: @edge;',
      '}',
      '.a {',
      '  .pad(13px);',
      '  .pad(var(--fx-space-inline-md));',
      '}',
      '',
    ].join('\n');
    expect(izzy(await runOn({ 'm.less': less }, { variables: 'run' }))).toEqual([[6, 'web/registry-only', 'pass a registry custom property to .pad (got 13px)']]);
  });

  it('reject times and easing functions as arguments, naming each; bare easing keywords pass', async () => {
    // Test input
    const scss = [
      '@mixin fade($d) { transition-duration: $d; }',
      '@mixin ease($e) { transition-timing-function: $e; }',
      '@mixin gradient($type, $c) { background-image: linear-gradient($c, $c); }',
      '.a {',
      '  @include fade(300ms);',
      '  @include ease(cubic-bezier(0.4, 0, 0.2, 1));',
      '  @include ease(steps(4));',
      '  @include ease(ease-in);',
      '  @include gradient(linear, var(--fx-color-text-default));',
      '  @include fade(0s);',
      '  @include ease(var(--fx-space-inline-md));',
      '}',
      '',
    ].join('\n');
    expect(izzy(await runOn({ 'a.scss': scss }, { variables: 'run' }))).toEqual([
      [5, 'web/registry-only', 'pass a registry custom property to fade (got 300ms)'],
      [6, 'web/registry-only', 'pass a registry custom property to ease (got cubic-bezier(0.4, 0, 0.2, 1))'],
      [7, 'web/registry-only', 'pass a registry custom property to ease (got steps(4))'],
    ]);
  });

  it('read `using (…)` as content parameters, and judge @content(…) arguments as a call', async () => {
    // Test input
    const scss = [
      '@mixin each-gap {',
      '  @content(13px);',
      '  @content(var(--fx-space-inline-md));',
      '}',
      '.a {',
      '  @include each-gap using ($v) {',
      '    padding: $v;',
      '  }',
      '}',
      '',
    ].join('\n');
    expect(izzy(await runOn({ 'c.scss': scss }, { variables: 'run' }))).toEqual([
      [2, 'web/registry-only', 'pass a registry custom property to @content (got 13px)'],
    ]);
  });
});

describe('interpolated and merged property names', () => {
  const izzy = (run: ToolRun) => run.findings.filter((f) => !f.rule.startsWith('web/stylelint/')).map((f) => [f.line, f.rule, f.message]);
  const dynamic = "dynamic property name; izzy-ds can't tell which scale applies — write the property literally";

  it('are judged against their literal stem, or reported when there is none and the value is raw', async () => {
    // Test inputs
    const scss = ['.a {', '  padding-#{$side}: 13px;', '  #{$p}: 13px;', '  #{$q}: var(--fx-space-inline-md);', '}', ''].join('\n');
    const less = ['.a {', '  padding-@{side}: 13px;', '  @{prop}: 13px;', '  padding+: 13px;', '}', ''].join('\n');
    const raw = (property: string) => `Raw value "13px" in "${property}"; use a design token: var(--fx-<token>) from the registry.`;
    expect(izzy(await runOn({ 'p.scss': scss }, { variables: 'run' }))).toEqual([
      [2, 'web/registry-only', raw('padding-#{$side}')],
      [3, 'web/registry-only', dynamic],
    ]);
    expect(izzy(await runOn({ 'p.less': less }, { variables: 'run' }))).toEqual([
      [2, 'web/registry-only', raw('padding-@{side}')],
      [3, 'web/registry-only', dynamic],
      [4, 'web/registry-only', raw('padding+')],
    ]);
  });
});

describe('preprocessor maps and lists', () => {
  it('judge values, never keys or indexes: Bootstrap-style maps from registry custom properties give no findings', async () => {
    // Test inputs
    const scss = [
      '$spacer: var(--fx-space-inline-md);',
      '$primary: var(--fx-color-text-default);',
      '$spacers: (0: 0, 1: $spacer, 2: $spacer);',
      '$theme-colors: ("primary": $primary);',
      '$tones: (white: var(--fx-color-text-default));',
      '$list: (var(--fx-space-inline-md), var(--fx-space-inline-md));',
      '.a {',
      '  padding: map-get($spacers, 1);',
      '  margin: nth($list, 1);',
      '  margin-block: list.nth($list, 2);',
      '  color: map-get($theme-colors, "primary");',
      '  border-color: map-get($tones, white);',
      '}',
      '',
    ].join('\n');
    const less = [
      '@spacer: var(--fx-space-inline-md);',
      '@list: var(--fx-space-inline-md), var(--fx-space-inline-md);',
      '@spacers: { 1: @spacer; primary: @spacer; };',
      '.a {',
      '  padding: extract(@list, 1);',
      '  margin: @spacers[1];',
      '}',
      '',
    ].join('\n');
    const run = await runOn({ 'maps.scss': scss, 'maps.less': less }, { variables: 'run' });
    expect(run.failed).toEqual([]);
    expect(run.findings.filter((f) => !f.rule.startsWith('web/stylelint/'))).toEqual([]);
  });

  it('still judge a raw map value', async () => {
    // Test input
    const scss = ['$spacers: (1: 13px);', '.a { padding: map-get($spacers, 1); }', ''].join('\n');
    const run = await runOn({ 'raw.scss': scss }, { variables: 'run' });
    expect(run.findings.filter((f) => !f.rule.startsWith('web/stylelint/')).map((f) => [f.line, f.rule])).toEqual([
      [1, 'web/no-raw-preprocessor-variable'],
      [2, 'web/registry-only'],
    ]);
  });
});

describe('Less each()', () => {
  it('puts the file in failed when only the source-level rules run', async () => {
    // Test input
    const less = ['.a {', '  each(@list, {', '    margin: @value;', '  });', '}', ''].join('\n');
    const run = await runOn({ 'e.less': less }, { variables: 'run' });
    expect(run.failed).toEqual([{ file: 'e.less', error: "Less each() bodies can't be checked; unroll it or use a mixin" }]);
  });
});

describe('the compiled check (SCSS and Less entries, mapped to source)', () => {
  const of = (entry: string) => `(in the compiled CSS of ${entry})`;

  it('finds raw values that reach the CSS through locals, functions and module configuration, at their source line', async () => {
    // Test inputs
    const run = await runOn(
      {
        'each.scss': ['@each $k, $v in (sm: 4px) {', '  .p-#{$k} {', '    padding: $v;', '  }', '}', ''].join('\n'),
        'fn.scss': ['@function gap() {', '  @return 13px;', '}', '.a {', '  padding: gap();', '}', ''].join('\n'),
        '_t.scss': ['$gap: var(--fx-space-inline-md) !default;', '.t {', '  padding: $gap;', '}', ''].join('\n'),
        'with.scss': ["@use 't' with ($gap: 13px);", ''].join('\n'),
        'nested.scss': ['@mixin inner($s) {', '  padding: $s;', '}', '@mixin outer($s: 13px) {', '  @include inner($s);', '}', '.a {', '  @include outer;', '}', ''].join('\n'),
        'each.less': ['@list: 13px, 14px;', '.a {', '  each(@list, {', '    margin-block: @value;', '  });', '}', ''].join('\n'),
      },
      { variables: 'run', compile: true },
    );
    expect(run.failed).toEqual([]);
    expect(compiled(run)).toEqual([
      ['_t.scss', 3, 'web/registry-only', 'padding: 13px', of('with.scss')],
      ['each.less', 4, 'web/registry-only', 'margin-block: 13px', of('each.less')],
      ['each.less', 4, 'web/registry-only', 'margin-block: 14px', of('each.less')],
      ['each.scss', 3, 'web/registry-only', 'padding: 4px', of('each.scss')],
      ['fn.scss', 5, 'web/registry-only', 'padding: 13px', of('fn.scss')],
      ['nested.scss', 2, 'web/registry-only', 'padding: 13px', of('nested.scss')],
    ]);
  });

  it('gives no compiled finding for a clean Bootstrap-style map', async () => {
    // Test input
    const scss = [
      "@use 'sass:list';",
      '$spacer: var(--fx-space-inline-md);',
      '$spacers: (0: 0, 1: $spacer);',
      '$theme-colors: ("primary": var(--fx-color-text-default));',
      '.a {',
      '  padding: map-get($spacers, 1);',
      '  margin: list.nth((var(--fx-space-inline-md), 0), 1);',
      '  color: map-get($theme-colors, "primary");',
      '}',
      '',
    ].join('\n');
    const run = await runOn({ 'map.scss': scss }, { variables: 'run', compile: true });
    expect(run.failed).toEqual([]);
    expect(run.findings.filter((f) => !f.rule.startsWith('web/stylelint/'))).toEqual([]);
  });

  it('drops a compiled finding where a source-level finding with the same rule sits', async () => {
    // Test input
    const run = await runOn({ 'x.scss': ['.a {', '  padding: 13px;', '}', ''].join('\n') }, { variables: 'run', compile: true });
    const registry = run.findings.filter((f) => f.rule === 'web/registry-only');
    expect(registry.map((f) => [f.line, f.message.includes('compiled')])).toEqual([[2, false]]);
  });

  it('puts an entry that does not compile in failed, with the first error line', async () => {
    // Test inputs
    const run = await runOn(
      { 'bad.scss': ["@use 'nope';", '.a { color: #777; }', ''].join('\n'), 'bad.less': ['.a { color: @nope; }', ''].join('\n') },
      { variables: 'run', compile: true },
    );
    expect(run.failed).toEqual([
      { file: 'bad.less', error: 'bad.less:1: variable @nope is undefined' },
      { file: 'bad.scss', error: "bad.scss:1: Can't find stylesheet to import.; check the package is installed or add its folder to preprocessor.loadPaths" },
    ]);
    expect(run.findings.filter((f) => f.file === 'bad.scss' || f.file === 'bad.less')).toEqual([]);
  });

  it('compiles <style lang="scss"> and <style lang="less"> blocks in markup, reported at the markup line', async () => {
    // Test inputs
    const vue = ['<template><p>test input</p></template>', '<style lang="scss">', '@each $k, $v in (sm: 4px) {', '  .p-#{$k} {', '    padding: $v;', '  }', '}', '</style>', ''].join('\n');
    // (A one-value list would hit a Less 4.9.1 source-map crash in each(); two values compile.)
    const svelte = ['<p>test input</p>', '<style lang="less">', '@list: 13px, 14px;', '.a {', '  each(@list, {', '    margin-block: @value;', '  });', '}', '</style>', ''].join('\n');
    const run = await runOn({ 'C.vue': vue, 'L.svelte': svelte }, { variables: 'run', compile: true });
    expect(run.failed).toEqual([]);
    expect(compiled(run)).toEqual([
      ['C.vue', 5, 'web/registry-only', 'padding: 4px', '(in the compiled CSS of C.vue <style lang="scss"> at line 2)'],
      ['L.svelte', 6, 'web/registry-only', 'margin-block: 13px', '(in the compiled CSS of L.svelte <style lang="less"> at line 2)'],
      ['L.svelte', 6, 'web/registry-only', 'margin-block: 14px', '(in the compiled CSS of L.svelte <style lang="less"> at line 2)'],
    ]);
  });

  it('puts a markup file whose style block does not compile in failed, naming the block line', async () => {
    // Test input
    const vue = ['<template><p>test input</p></template>', '<style lang="scss">', "@use 'nope';", '</style>', ''].join('\n');
    const run = await runOn({ 'B.vue': vue }, { variables: 'run', compile: true });
    expect(run.failed).toEqual([
      { file: 'B.vue', error: 'B.vue:3: Can\'t find stylesheet to import.; check the package is installed or add its folder to preprocessor.loadPaths (<style lang="scss"> at line 2)' },
    ]);
  });

  it('puts the files of a compiler outside its supported range in failed', async () => {
    // The project's packages: the linters link to the kit's; sass and less are test-input manifests at old versions.
    const tools = (dir: string) => {
      linkKitPackages(dir, LINTERS);
      for (const [name, version] of [['sass', '1.70.0'], ['less', '3.13.1']]) {
        mkdirSync(path.join(dir, 'node_modules', name));
        writeFileSync(path.join(dir, 'node_modules', name, 'package.json'), JSON.stringify({ name, version, main: 'index.js' }));
        writeFileSync(path.join(dir, 'node_modules', name, 'index.js'), '');
      }
      return dir;
    };
    // Test inputs
    const run = await runOn(
      { 'a.scss': '.a { margin: 0; }\n', 'b.less': '.b { margin: 0; }\n', 'V.vue': '<style lang="scss">\n.v { margin: 0; }\n</style>\n' },
      { variables: 'run', compile: true, tools },
    );
    expect(run.failed).toEqual([
      { file: 'V.vue', error: "sass 1.70.0 is outside izzy-ds's supported range >=1.71.0 <2" },
      { file: 'a.scss', error: "sass 1.70.0 is outside izzy-ds's supported range >=1.71.0 <2" },
      { file: 'b.less', error: "less 3.13.1 is outside izzy-ds's supported range >=4.0.0 <5" },
    ]);
  });

  it('puts every .scss and .less file in failed when its compiler is not installed', async () => {
    // The project's packages, without sass or less: the linters and syntaxes link to the kit's.
    const tools = (dir: string) => linkKitPackages(dir, LINTERS);
    // Test inputs
    const run = await runOn(
      {
        'a.scss': '.a { margin: 0; }\n', '_p.scss': '$x: 0;\n', 'b.less': '.b { margin: 0; }\n', 'c.css': '.c { margin: 0; }\n',
        'S.vue': '<style lang="scss">\n.s { margin: 0; }\n</style>\n', 'P.vue': '<style>\n.p { margin: 0; }\n</style>\n',
      },
      { variables: 'run', compile: true, tools },
    );
    expect(run.failed).toEqual([
      { file: 'S.vue', error: "sass isn't installed; the compiled check can't run" },
      { file: '_p.scss', error: "sass isn't installed; the compiled check can't run" },
      { file: 'a.scss', error: "sass isn't installed; the compiled check can't run" },
      { file: 'b.less', error: "less isn't installed; the compiled check can't run" },
    ]);
  });
});

describe('<style> blocks postcss-html cannot parse', () => {
  it('put the file in failed, naming the lang', async () => {
    // Test inputs
    const run = await runOn({
      'a.vue': '<template><p>test input</p></template>\n<style lang="sass">\n.a\n  color: red\n</style>\n',
      'b.svelte': '<p>test input</p>\n<style lang="stylus">\n.a\n  color red\n</style>\n',
      'c.html': '<style lang="foo">.a { color: red; }</style>\n',
      'd.html': '<style type="text/less">.a { margin-inline: 0; }</style>\n<style lang="scss">.b { margin-inline: 0; }</style>\n<style type="text/css">.c { margin-inline: 0; }</style>\n',
    });
    expect(run.failed).toEqual([
      { file: 'a.vue', error: 'unsupported <style lang="sass">; izzy-ds can\'t check it' },
      { file: 'b.svelte', error: 'unsupported <style lang="stylus">; izzy-ds can\'t check it' },
      { file: 'c.html', error: 'unsupported <style lang="foo">; izzy-ds can\'t check it' },
    ]);
  });
});

describe('suppression markers stylelint never sees', () => {
  it('do not annotate: a marker in a string, and one in an HTML comment', async () => {
    // Test inputs
    const run = await runOn({
      's.css': '.a {\n  content: "/* stylelint-disable -- test input */";\n  color: #777;\n}\n',
      't.vue': '<template>\n  <!-- stylelint-disable -- test input -->\n  <p>test input</p>\n</template>\n<style>\n.a { color: #777; }\n</style>\n',
    });
    const hex = run.findings.filter((f) => f.rule === 'web/stylelint/color-no-hex');
    expect(hex.map((f) => [f.file, f.line])).toEqual([['s.css', 3], ['t.vue', 6]]);
    for (const f of hex) expect(f.suppression).toBeUndefined();
  });

  it('do not annotate: a postcss directive inside a script string', async () => {
    // Test input
    const vue = ['<template><p>test input</p></template>', '<script>', "const marker = '<!-- postcss-ignore -->';", '</script><style>.a { color: #777; }</style>', ''].join('\n');
    const hex = (await runOn({ 'w.vue': vue })).findings.filter((f) => f.rule === 'web/stylelint/color-no-hex');
    expect(hex.map((f) => [f.line, f.suppression])).toEqual([[4, undefined]]);
  });

  it('annotate: a marker in a // comment, and one inside a declaration value', async () => {
    // Test inputs
    const run = await runOn({
      'u.scss': '.a {\n  // stylelint-disable-next-line color-no-hex -- test input\n  color: #777;\n}\n',
      'v.css': '.a { color: #777 /* stylelint-disable-line color-no-hex -- test input */; }\n',
    });
    const hex = run.findings.filter((f) => f.rule === 'web/stylelint/color-no-hex');
    expect(hex.map((f) => [f.file, f.line, f.suppression])).toEqual([
      ['u.scss', 3, { marker: 'stylelint-disable-next-line', reason: 'test input' }],
      ['v.css', 1, { marker: 'stylelint-disable-line', reason: 'test input' }],
    ]);
  });
});

describe("the fixture's tools", () => {
  it("resolve to the kit's pinned stylelint, the one the built plugin imports", async () => {
    const kit = packageRoot();
    const pinned = (JSON.parse(readFileSync(path.join(kit, 'package.json'), 'utf8')) as { devDependencies: Record<string, string> }).devDependencies.stylelint;
    expect(resolveFromProject(root, 'stylelint')).toBe(path.join(kit, 'node_modules/stylelint/lib/index.mjs'));
    expect(resolveFromProject(path.join(kit, 'dist/web'), 'stylelint')).toBe(path.join(kit, 'node_modules/stylelint/lib/index.mjs'));
    expect(await installedVersion(root, 'stylelint')).toBe(pinned);
  });
});

describe('collectFeeds in markup and scripts', () => {
  it('reads style blocks, static and dynamic style attributes and Tailwind arbitrary values', async () => {
    // Test input
    const vue = [
      '<template>',
      '  <div :style="{ padding: \'var(--x)\' }" class="p-[var(--y)]" style="margin: var(--z); display: var(--d)">test input</div>',
      '</template>',
      '<style>',
      '.a { gap: var(--w); }',
      '</style>',
    ].join('\n');
    const feeds = await collectFeeds([{ path: 'src/T.vue', text: vue }], p);
    expect([...feeds.keys()].sort()).toEqual(['--w', '--x', '--y', '--z']);
  });

  it('skips a file it cannot parse', async () => {
    const feeds = await collectFeeds([{ path: 'src/x.css', text: '.a { padding: var(--p);' }, { path: 'src/y.css', text: '.b { margin: var(--m); }' }], p);
    expect([...feeds.keys()]).toEqual(['--m']);
  });
});

describe('kitStylelintConfig', () => {
  const registry: Registry = { version: 1, prefix: 'fx', tokens: [], generated: { web: [], ios: [], android: [] } }; // test input
  // test inputs: stand-ins for the syntax objects the kit loads (loadSyntaxes)
  const htmlSyntax: KitSyntax = { parse: () => { throw new Error('test input'); } };
  const scssSyntax: KitSyntax = { parse: () => { throw new Error('test input'); } };
  const input = {
    strictValuePlugin: '/abs/strict.js',
    izzyPlugin: '/abs/izzy.js',
    syntaxes: { html: htmlSyntax, scss: scssSyntax, less: null },
    registry,
    tailwind: { '--color-x': 'color.x' },
    feeds: { '--gap': ['space'] },
    generated: ['tokens-dist/**'],
    root: '/abs/repo',
    variables: { $gap: ['13px'] },
    functions: ['twice'],
  };

  it('loads the two plugins and sets the strict-value, unit, hex, layout and izzy-ds rules', () => {
    const config = kitStylelintConfig(input);
    expect(config.plugins).toEqual(['/abs/strict.js', '/abs/izzy.js']);
    const rules = config.rules!;
    const [properties, options] = rules['scale-unlimited/declaration-strict-value'] as [string[], { ignoreValues: string[]; ignoreFunctions: boolean }];
    expect(properties).toEqual(STRICT_VALUE_PROPERTIES);
    expect(options.ignoreFunctions).toBe(true);
    const ignored = options.ignoreValues.map((r) => new RegExp(r.slice(1, r.lastIndexOf('/')), r.slice(r.lastIndexOf('/') + 1)));
    for (const k of new Set(Object.values(ALLOWED).flatMap((g) => g.keywords))) expect(ignored.some((re) => re.test(k))).toBe(true);
    expect(ignored.some((re) => re.test('currentColor'))).toBe(true);
    expect(ignored.some((re) => re.test('13px'))).toBe(false);
    for (const v of ['#{$gap}', '~"@{gap}"']) expect(ignored.some((re) => re.test(v)), v).toBe(true);
    expect(rules['color-no-hex']).toBe(true);
    const units = rules['declaration-property-unit-allowed-list'] as Record<string, string[]>;
    expect(Object.values(units)).toContainEqual([...ALLOWED.size.units]);
    for (const r of ['property-layout-mappings', 'unit-layout-mappings', 'value-keyword-layout-mappings']) expect(rules[r]).toBe('flow-relative');
    for (const r of Object.values(RULES)) {
      expect(rules[r]).toEqual([true, {
        registry, tailwind: input.tailwind, feeds: { '--gap': ['space'] }, generated: ['tokens-dist/**'], root: '/abs/repo',
        variables: { $gap: ['13px'] }, functions: ['twice'], unknownVariables: 'report',
      }]);
    }
  });

  it('enables the motion rules wherever the registry rule is on source, never on compiled SCSS or Less (unslop plan Task 3; PR #16 round 5)', () => {
    const motion = ['izzy-ds/transition-all', 'izzy-ds/animated-layout-property', 'izzy-ds/hover-scale'];
    const source = kitStylelintConfig(input).rules!;
    const compiled = compiledStylelintConfig({ izzyPlugin: '/abs/izzy.js', registry, tailwind: {}, feeds: {}, root: '/abs/repo', generated: [] }).rules!;
    expect(compiled[RULES.use]).toBeDefined();
    for (const r of motion) {
      expect(source[r], r).toBeDefined();
      expect(compiled[r], r).toBeUndefined(); // a variable's value or a mixin's body is a second place
    }
    const none = kitStylelintConfig({ ...input, registry: null }).rules!;
    for (const r of [RULES.use, ...motion]) expect(none[r], r).toBeUndefined();
  });

  it('in an editor (no run-wide definitions), passes none and leaves undefined variables unreported', () => {
    const rules = kitStylelintConfig({ ...input, variables: null }).rules!;
    for (const r of Object.values(RULES)) expect((rules[r] as [true, Record<string, unknown>])[1]).toMatchObject({ variables: {}, unknownVariables: 'skip' });
  });

  it('leaves out strict-value without its plugin, and the izzy-ds rules without a registry', () => {
    const config = kitStylelintConfig({ ...input, strictValuePlugin: null, registry: null });
    expect(config.plugins).toEqual([]);
    expect(Object.keys(config.rules!).sort()).toEqual(
      ['color-no-hex', 'declaration-property-unit-allowed-list', 'property-layout-mappings', 'unit-layout-mappings', 'value-keyword-layout-mappings'],
    );
  });

  it('maps markup to postcss-html, .scss to postcss-scss and .less to postcss-less, when installed', () => {
    const overrides = kitStylelintConfig(input).overrides!;
    const syntaxFor = (file: string) => overrides.find((o) => [o.files].flat().some((g) => path.posix.matchesGlob(file, g)))?.customSyntax;
    for (const f of ['src/a/Page.astro', 'src/Card.vue', 'src/Item.svelte', 'index.html']) expect(syntaxFor(f)).toBe(htmlSyntax);
    expect(syntaxFor('src/b.scss')).toBe(scssSyntax);
    expect(syntaxFor('src/c.less')).toBeUndefined();
  });
});

describe('editorRoot', () => {
  it('finds the nearest directory holding .izzy-ds/config.json', async () => {
    const found = await editorRoot(path.join(root, 'src'));
    expect(found.root).toBe(root);
    expect(found.config.prefix).toBe('fx');
  });

  it('falls back to the directory itself with a schema-valid config, packageDir "." when there is none', async () => {
    const dir = realpathSync(tempDir('izzy-editor-root-'));
    try {
      const found = await editorRoot(dir);
      expect(found.root).toBe(dir);
      expect(found.config.packageDir).toBe('.');
      expect(parseConfig(JSON.stringify(found.config))).toEqual(found.config);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('izzy-ds/stylelint/editor (built)', () => {
  const editor = path.join(packageRoot(), 'dist/web/stylelint-editor.js');
  const importEditor = (cwd: string) =>
    spawnSync(process.execPath, ['--input-type=module', '-e', `const m = await import(${JSON.stringify(pathToFileURL(editor).href)}); console.log(JSON.stringify(m.default));`], {
      cwd,
      timeout: 60_000,
      encoding: 'utf8',
    });
  const load = (cwd: string, stderr = '') => {
    const r = importEditor(cwd);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stderr).toBe(stderr);
    return JSON.parse(r.stdout) as { plugins: string[]; rules: Record<string, unknown> };
  };

  it('gives the kit config for the project the editor starts in, from the root or from below it', () => {
    const fromRoot = load(root);
    for (const r of [...Object.values(RULES), 'property-layout-mappings', 'unit-layout-mappings', 'value-keyword-layout-mappings']) {
      expect(Object.keys(fromRoot.rules)).toContain(r);
    }
    expect(fromRoot.plugins).toContain(pluginPath());
    expect(load(path.join(root, 'src'))).toEqual(fromRoot);
  });

  it('enables the motion rules (unslop plan Task 3)', () => {
    const rules = Object.keys(load(root).rules);
    for (const r of ['izzy-ds/transition-all', 'izzy-ds/animated-layout-property', 'izzy-ds/hover-scale']) expect(rules).toContain(r);
  });

  it('exempts a file the config lists as generated, from the root or from below it', () => {
    const stylelintUrl = pathToFileURL(resolveFromProject(root, 'stylelint')).href;
    const script = [
      `const { default: config } = await import(${JSON.stringify(pathToFileURL(editor).href)});`,
      `const { default: stylelint } = await import(${JSON.stringify(stylelintUrl)});`,
      // Test input: tokens-dist/** is generated in the fixture's config.
      `const res = await stylelint.lint({ code: '.a { color: #777; }', codeFilename: ${JSON.stringify(path.join(root, 'tokens-dist/gen.css'))}, config });`,
      'console.log(JSON.stringify(res.results[0].warnings.map((w) => w.rule).sort()));',
    ].join('\n');
    for (const cwd of [root, path.join(root, 'src')]) {
      const rules = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script], { cwd, timeout: 60_000, encoding: 'utf8' })) as string[];
      expect(rules).toContain('color-no-hex');
      expect(rules.filter((r) => r.startsWith('izzy-ds/'))).toEqual([]);
    }
  });

  it('loads in a directory with no .izzy-ds/config.json, and says so on one stderr line', () => {
    const dir = realpathSync(tempDir('izzy-editor-none-'));
    try {
      const config = load(dir, `izzy-ds: no .izzy-ds/config.json at or above ${dir}; stylelint runs without the registry rules\n`);
      for (const r of ['color-no-hex', 'property-layout-mappings', 'unit-layout-mappings', 'value-keyword-layout-mappings']) {
        expect(Object.keys(config.rules)).toContain(r);
      }
      for (const r of Object.values(RULES)) expect(Object.keys(config.rules)).not.toContain(r);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('leaves a variable the open file does not define unjudged: only izzy-ds check reports undefined variables', () => {
    const stylelintUrl = pathToFileURL(resolveFromProject(root, 'stylelint')).href;
    // Test input: $nowhere has no definition in the file; $tone has a raw one.
    const code = '$tone: 13px;\n.a {\n  padding: $nowhere;\n  margin: $tone;\n}\n';
    const script = [
      `const { default: config } = await import(${JSON.stringify(pathToFileURL(editor).href)});`,
      `const { default: stylelint } = await import(${JSON.stringify(stylelintUrl)});`,
      `const res = await stylelint.lint({ code: ${JSON.stringify(code)}, codeFilename: ${JSON.stringify(path.join(root, 'src/editing.scss'))}, config });`,
      'console.log(JSON.stringify(res.results[0].warnings.filter((w) => w.rule.startsWith("izzy-ds/")).map((w) => [w.line, w.rule]).sort((a, b) => a[0] - b[0])));',
    ].join('\n');
    const out = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script], { cwd: root, timeout: 60_000, encoding: 'utf8' })) as [number, string][];
    expect(out).toEqual([[1, 'izzy-ds/no-raw-preprocessor-variable'], [4, 'izzy-ds/registry-only']]);
  });

  it('never compiles: a raw value that only reaches the compiled CSS is not reported in the editor', () => {
    expect(readFileSync(editor, 'utf8')).not.toContain('compileAsync');
    const stylelintUrl = pathToFileURL(resolveFromProject(root, 'stylelint')).href;
    // Test input: gap() returns a raw length the source-level rules can't see.
    const code = '@function gap() {\n  @return 13px;\n}\n.a {\n  padding: gap();\n}\n';
    const script = [
      `const { default: config } = await import(${JSON.stringify(pathToFileURL(editor).href)});`,
      `const { default: stylelint } = await import(${JSON.stringify(stylelintUrl)});`,
      `const res = await stylelint.lint({ code: ${JSON.stringify(code)}, codeFilename: ${JSON.stringify(path.join(root, 'src/compiled.scss'))}, config });`,
      'console.log(JSON.stringify(res.results[0].warnings.filter((w) => w.rule.startsWith("izzy-ds/")).map((w) => [w.line, w.rule])));',
    ].join('\n');
    expect(JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script], { cwd: root, timeout: 60_000, encoding: 'utf8' }))).toEqual([]);
  });

  it('names themes.json when it is not valid JSON', () => {
    const dir = realpathSync(tempDir('izzy-editor-themes-'));
    try {
      // Test input: the fixture's config and registry, a broken themes.json, and the kit's packages.
      mkdirSync(path.join(dir, '.izzy-ds'));
      mkdirSync(path.join(dir, 'tokens-dist/css'), { recursive: true });
      copyFileSync(path.join(root, '.izzy-ds/config.json'), path.join(dir, '.izzy-ds/config.json'));
      copyFileSync(path.join(root, 'tokens-dist/registry.json'), path.join(dir, 'tokens-dist/registry.json'));
      writeFileSync(path.join(dir, 'tokens-dist/css/themes.json'), '{ "tailwind": ');
      symlinkSync(path.join(packageRoot(), 'node_modules'), path.join(dir, 'node_modules'), 'dir');
      const r = importEditor(dir);
      expect(r.status).not.toBe(0);
      expect(r.stderr).toContain('tokens-dist/css/themes.json: not valid JSON');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // Plans 0-2's printed commands (pinned2): the editor's error is printed only, to a reader whose shell folder the kit
  // can't know, so it names runnableCli's form with --root: the install under packageDir by its absolute path when it is
  // at this version and runs, else the neutral pinned npx form naming the root. PR #37 review G11: each expected form is
  // written out for the shell that reads it, not derived from the helper under test.
  const launcher = (dir: string) => {
    if (process.platform !== 'win32') return `${shellWord(path.join(dir, 'node_modules', '.bin', 'izzy-ds'))} --root ${shellWord(dir)}`;
    const exe = psWord(path.win32.join(dir, 'node_modules', '.bin', 'izzy-ds.cmd'));
    return `${exe.startsWith("'") ? `& ${exe}` : exe} --root ${psWord(dir)}`;
  };
  const neutral = (dir: string) => `npx --prefix=/ izzy-ds@${kitVersion()} --root ${process.platform === 'win32' ? psWord(dir) : shellWord(dir)}`;
  it.each([
    ['at this version', () => kitVersion(), launcher],
    ['at another version', () => '0.0.1', neutral],
  ])('names a runnable, pinned izzy-ds to build with when the registry is missing and the install is %s', async (_name, version, expected) => {
    const dir = realpathSync(tempDir('izzy-editor-registry-'));
    try {
      // Test input: the fixture's config, no registry, the kit's packages, and an izzy-ds install at `version`.
      mkdirSync(path.join(dir, '.izzy-ds'));
      copyFileSync(path.join(root, '.izzy-ds/config.json'), path.join(dir, '.izzy-ds/config.json'));
      linkKitPackages(dir, readdirSync(path.join(packageRoot(), 'node_modules')).filter((n) => !n.startsWith('.') && n !== 'izzy-ds'));
      installKit(dir, version());
      const r = importEditor(dir);
      expect(r.status).not.toBe(0);
      expect(r.stderr).toContain(`izzy-ds: no ${REGISTRY_PATH} under ${dir}; run ${expected(dir)} build`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // PR #37 review G09: a consumer's registry is its home's, synced under .izzy-ds/home; its build never writes it, so the
  // editor names sync
  it('names sync, not build, when a consumer’s synced registry is missing', async () => {
    const dir = realpathSync(tempDir('izzy-editor-consumer-'));
    try {
      // Test input: the fixture's config as a consumer's (a home pin, no outputs), no synced home, the kit's packages.
      mkdirSync(path.join(dir, '.izzy-ds'));
      const own = JSON.parse(readFileSync(path.join(root, '.izzy-ds/config.json'), 'utf8')) as Record<string, unknown>;
      const home = { url: 'https://example.com/home.git', ref: 'main', commit: 'a'.repeat(40), digest: `sha256:${'b'.repeat(64)}` };
      writeFileSync(path.join(dir, '.izzy-ds/config.json'), JSON.stringify({ ...own, role: 'consumer', home, outputs: [] }));
      linkKitPackages(dir, readdirSync(path.join(packageRoot(), 'node_modules')).filter((n) => !n.startsWith('.') && n !== 'izzy-ds'));
      const r = importEditor(dir);
      expect(r.status).not.toBe(0);
      expect(r.stderr).toContain(`izzy-ds: no ${REGISTRY_PATH} under ${path.join(dir, HOME_DIR)}; run ${neutral(dir)} sync`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
