import { execFileSync } from 'node:child_process';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import fs, { mkdirSync, rmSync, writeFileSync, type BigIntStats } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import stylelint from 'stylelint';
import { formsAreOne } from '../../support/unicode.js';
import { describe, expect, it } from 'vitest';
import type { Registry } from '../../../src/core/registry.js';
import { pluginPath, RULES } from '../../../src/adapters/web/source/stylelint-plugin.js';
import { tempDir } from '../../helpers/temp.js';
import { leastOf, logCost } from '../../helpers/cpu.js';

const resolvePackage = createRequire(import.meta.url).resolve;

// Test inputs: a minimal registry with prefix `izzy`.
const registry: Registry = {
  version: 1,
  prefix: 'izzy',
  tokens: [
    { name: 'color.text.default', type: 'color', tier: 'semantic', names: { web: '--izzy-color-text-default', ios: 'x', android: 'x' }, aliases: [] },
    { name: 'space.inline.md', type: 'dimension', tier: 'semantic', names: { web: '--izzy-space-inline-md', ios: 'x', android: 'x' }, aliases: [] },
  ],
  generated: { web: [], ios: [], android: [] },
};

// Test input
const code = `.a { color: #777; padding: var(--gap); }
:root { --gap: 13px; --izzy-color-text-default: #fff; }
`;

const lint = async (opts: { generated?: string[]; registryPath?: string } = {}, filename = 'a.css') => {
  const useRegistry = opts.registryPath ? { registryPath: opts.registryPath } : { registry };
  const res = await stylelint.lint({
    code,
    codeFilename: filename,
    config: {
      plugins: [pluginPath()],
      rules: {
        [RULES.use]: [true, { ...useRegistry, generated: opts.generated }],
        [RULES.declaration]: [true, { ...useRegistry, feeds: { '--gap': ['space'] }, generated: opts.generated }],
        [RULES.redeclare]: [true, { ...useRegistry, generated: opts.generated }],
      },
    },
  });
  return res.results[0]!.warnings
    .map((w) => [w.rule, w.line, w.column] as const)
    .sort((a, b) => a[1] - b[1] || a[2] - b[2]);
};

const expected = [
  ['izzy-ds/registry-only', 1, 6],
  ['izzy-ds/registry-only', 1, 19],
  ['izzy-ds/no-raw-custom-property', 2, 9],
  ['izzy-ds/registry-redeclared', 2, 22],
];

describe('izzy-ds stylelint plugin', () => {
  it('reports the four violations at their declarations', async () => {
    expect(await lint()).toEqual(expected);
  });

  it('accepts a var() when any declaration of the custom property is accepted (Fix round 1)', async () => {
    const res = await stylelint.lint({
      // Test input
      code: '.a { padding: var(--gap); }\n:root { --gap: 13px; }\n.dark { --gap: var(--izzy-space-inline-md); }\n',
      codeFilename: 'a.css',
      config: {
        plugins: [pluginPath()],
        rules: { [RULES.use]: [true, { registry }], [RULES.declaration]: [true, { registry }] },
      },
    });
    expect(res.results[0]!.warnings.map((w) => [w.rule, w.line, w.column])).toEqual([['izzy-ds/no-raw-custom-property', 2, 9]]);
  });

  it('skips generated files', async () => {
    expect(await lint({ generated: ['a.css'] })).toEqual([]);
    expect(await lint({ generated: ['src/**/*.css'] })).toEqual(expected);
  });

  it('judges SCSS and Less variables by their definitions: the file\'s own and the run\'s', async () => {
    // Test inputs
    const scss = resolvePackage('postcss-scss');
    const lessSyntax = resolvePackage('postcss-less');
    const warnings = async (text: string, customSyntax: string, variables?: Record<string, string[]>) => {
      const options = { registry, ...(variables ? { variables } : {}) };
      const res = await stylelint.lint({
        code: text,
        codeFilename: customSyntax === scss ? 'v.scss' : 'v.less',
        config: { plugins: [pluginPath()], customSyntax, rules: { [RULES.use]: [true, options], [RULES.variable]: [true, options] } },
      });
      expect(res.results[0]!.invalidOptionWarnings).toEqual([]);
      return res.results[0]!.warnings.map((w) => [w.rule, w.line] as const).sort((a, b) => a[1] - b[1]);
    };
    expect(await warnings('.a { padding: $gap; }', scss, { $gap: ['var(--izzy-space-inline-md)'] })).toEqual([]);
    expect(await warnings('.a { padding: $gap; }', scss)).toEqual([['izzy-ds/registry-only', 1]]);
    expect(await warnings('$gap: 13px;\n.a { padding: $gap; }', scss)).toEqual([['izzy-ds/no-raw-preprocessor-variable', 1], ['izzy-ds/registry-only', 2]]);
    expect(await warnings('$tone: #777 !default;', scss)).toEqual([['izzy-ds/no-raw-preprocessor-variable', 1]]);
    expect(await warnings('@gap: 13px;\n.a { padding: @gap; }', lessSyntax)).toEqual([['izzy-ds/no-raw-preprocessor-variable', 1], ['izzy-ds/registry-only', 2]]);
    expect(await warnings('.a { padding: @gap; }', lessSyntax, { '@gap': ['var(--izzy-space-inline-md)'] })).toEqual([]);
  });

  it('matches generated globs against paths relative to the root option, whatever the working directory', async () => {
    // Test inputs: a project root that is not process.cwd(), and files under it.
    const projectRoot = join(tmpdir(), 'izzy-plugin-root');
    const run = async (file: string) => {
      const options = { registry, generated: ['src/gen/**'], root: projectRoot };
      const res = await stylelint.lint({
        code,
        codeFilename: join(projectRoot, file),
        config: {
          plugins: [pluginPath()],
          rules: { [RULES.use]: [true, options], [RULES.declaration]: [true, { ...options, feeds: { '--gap': ['space'] } }], [RULES.redeclare]: [true, options] },
        },
      });
      expect(res.results[0]!.invalidOptionWarnings).toEqual([]);
      return res.results[0]!.warnings.map((w) => [w.rule, w.line, w.column] as const).sort((a, b) => a[1] - b[1] || a[2] - b[2]);
    };
    expect(await run('src/gen/a.css')).toEqual([]);
    expect(await run('src/a.css')).toEqual(expected);
  });

  // issue #277: a stylesheet of the run is judged by the plugin too, in either Unicode form of its name
  it.runIf(formsAreOne()).each([['Cafe\u0301', 'Caf\u00e9'], ['Caf\u00e9', 'Cafe\u0301']])('a generated glob takes out a folder listed as %j when it holds %j', async (disk, typed) => {
    const projectRoot = tempDir('izzy-plugin-forms-');
    mkdirSync(join(projectRoot, 'src', disk), { recursive: true });
    writeFileSync(join(projectRoot, 'src', disk, 'a.css'), code); // test input
    const run = async (generated: string[]) => {
      const res = await stylelint.lint({
        code, codeFilename: join(projectRoot, 'src', disk, 'a.css'),
        config: { plugins: [pluginPath()], rules: { [RULES.use]: [true, { registry, generated, root: projectRoot }] } },
      });
      return res.results[0]!.warnings.length;
    };
    expect(await run([`src/${typed}/**`])).toBe(0);
    expect(await run(['src/other/**'])).toBeGreaterThan(0);
  });

  // The plugin runs from dist, so node:fs itself is counted. The folder in the other form is not there, as on a volume that keeps
  // the forms apart, so each rule goes on to judge the sheet.
  it('asks the file system of a folder once for a sheet, whatever its rules, and once for a run', async () => {
    const [disk, typed] = ['Cafe\u0301', 'Caf\u00e9'];
    const projectRoot = tempDir('izzy-plugin-asks-');
    mkdirSync(join(projectRoot, 'src', disk), { recursive: true });
    const other = join(projectRoot, 'src', typed);
    const real = fs.lstatSync;
    let calls = 0;
    fs.lstatSync = ((p: string, o?: { bigint: true }): BigIntStats => {
      if (o?.bigint === true) calls++;
      if (p === other) throw Object.assign(new Error('ENOENT: test input'), { code: 'ENOENT' });
      return real(p, o!);
    }) as typeof real;
    syncBuiltinESMExports();
    const asks = async (options: Record<string, unknown>) => {
      calls = 0;
      for (const file of ['a.css', 'b.css', 'c.css']) {
        const on = [true, { registry, generated: [`src/${typed}/**`], root: projectRoot, ...options }];
        const res = await stylelint.lint({
          code, codeFilename: join(projectRoot, 'src', disk, file), // test input
          config: { plugins: [pluginPath()], rules: { [RULES.use]: on, [RULES.declaration]: on, [RULES.redeclare]: on, [RULES.transitionAll]: on } } as never,
        });
        expect(res.results[0]!.invalidOptionWarnings).toEqual([]);
        expect(res.results[0]!.warnings.length).toBeGreaterThan(0);
      }
      return calls;
    };
    try {
      expect(await asks({})).toBe(3 * 2); // by itself, Stylelint is asked of one sheet at a time
      expect(await asks({ run: {} })).toBe(2);
    } finally {
      fs.lstatSync = real;
      syncBuiltinESMExports();
    }
  });

  it('reads the registry from registryPath relative to the working directory', async () => {
    const dir = tempDir('izzy-plugin-');
    try {
      writeFileSync(join(dir, 'registry.json'), JSON.stringify(registry));
      const abs = join(dir, 'registry.json');
      expect(await lint({ registryPath: relative(process.cwd(), abs) })).toEqual(expected);
      expect(await lint({ registryPath: abs })).toEqual(expected); // an absolute path is also accepted
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('warns about an invalid option and a missing registry', async () => {
    const res = await stylelint.lint({
      code,
      codeFilename: 'a.css',
      config: { plugins: [pluginPath()], rules: { [RULES.use]: [true, {}] } },
    });
    expect(res.results[0]!.invalidOptionWarnings.length).toBeGreaterThan(0);
  });

  it('exports its rule names and a loadable plugin file', () => {
    expect(RULES).toEqual({
      use: 'izzy-ds/registry-only',
      declaration: 'izzy-ds/no-raw-custom-property',
      redeclare: 'izzy-ds/registry-redeclared',
      variable: 'izzy-ds/no-raw-preprocessor-variable',
      apply: 'izzy-ds/tailwind-arbitrary-value',
      transitionAll: 'izzy-ds/transition-all',
      layoutProperty: 'izzy-ds/animated-layout-property',
      hoverScale: 'izzy-ds/hover-scale',
    });
    const out = execFileSync(process.execPath, ['--input-type=module', '-e', `import(${JSON.stringify(pluginPath())}).then(m => console.log(Array.isArray(m.default) ? m.default.length : -1))`]);
    expect(out.toString().trim()).toBe('8');
  });
});

describe('the motion rules (unslop plan Task 3)', () => {
  const MOTION = ['izzy-ds/transition-all', 'izzy-ds/animated-layout-property', 'izzy-ds/hover-scale'];
  const scss = resolvePackage('postcss-scss');
  // The three rules, each enabled with `options` as its secondary option, or with none at all.
  const lintMotion = async (text: string, opts: { customSyntax?: string; options?: Record<string, unknown>; file?: string } = {}) => {
    const res = await stylelint.lint({
      code: text,
      codeFilename: opts.file ?? (opts.customSyntax === undefined ? 'm.css' : 'm.scss'),
      config: {
        plugins: [pluginPath()],
        ...(opts.customSyntax === undefined ? {} : { customSyntax: opts.customSyntax }),
        rules: Object.fromEntries(MOTION.map((r) => [r, opts.options === undefined ? true : [true, opts.options]])),
      },
    });
    expect(res.results[0]!.invalidOptionWarnings).toEqual([]);
    return res.results[0]!.warnings;
  };
  const motion = async (text: string, opts: { customSyntax?: string; options?: Record<string, unknown>; file?: string } = {}) =>
    (await lintMotion(text, opts)).map((w) => [w.rule, w.line] as const).sort((a, b) => a[1] - b[1]);

  it('runs with no registry option, and with the options the registry rules take, and warns about neither', async () => {
    // Test inputs
    expect(await motion('.a { transition: all 200ms; }\n')).toEqual([['izzy-ds/transition-all', 1]]);
    expect(await motion('.a { transition: all 200ms; }\n', { options: { registry, feeds: {}, tailwind: {} } })).toEqual([['izzy-ds/transition-all', 1]]);
  });

  it("reports checkMotion's messages", async () => {
    // Test input
    const [warning] = await lintMotion('.a { transition-property: width; transition-duration: 1s; }\n'); // PR #16 round 5, row 10: a duration beside it
    expect(warning!.text).toBe('animating "width" re-runs layout on every frame; animate transform or opacity instead (izzy-ds/animated-layout-property)');
  });

  it('takes the hover context from the ancestor chain: nested SCSS, and a hover rule inside @media (hover: hover)', async () => {
    // Test inputs
    expect(await motion('.card {\n  &:hover {\n    transform: scale(1.05);\n  }\n}\n', { customSyntax: scss })).toEqual([['izzy-ds/hover-scale', 3]]);
    expect(await motion('@media (hover: hover) {\n  .a:hover { scale: 1.05; }\n}\n')).toEqual([['izzy-ds/hover-scale', 2]]);
    expect(await motion('.a:not(:hover) { scale: 1.05; }\n.a:active { scale: 0.95; }\n.a:hover { scale: 0.98; }\n')).toEqual([]);
  });

  it('review item 6: an @scope prelude is part of the chain, and :not(:not(:hover)) is hover', async () => {
    // Test inputs
    expect(await motion('@scope (.card:hover) {\n  :scope { scale: 1.05; }\n}\n')).toEqual([['izzy-ds/hover-scale', 2]]);
    expect(await motion('.a:not(:not(:hover)) { transform: scale(-1.05); }\n')).toEqual([['izzy-ds/hover-scale', 1]]);
  });

  it('fails a @keyframes or @-webkit-keyframes block that moves a layout property, once each', async () => {
    // Test input
    const css = '@keyframes slide { to { left: 10px; } }\n@-webkit-keyframes slide { to { left: 10px; } }\n@keyframes fade { to { opacity: 1; } }\n';
    expect(await motion(css)).toEqual([['izzy-ds/animated-layout-property', 1], ['izzy-ds/animated-layout-property', 2]]);
  });

  it('skips generated files, as the registry rules do', async () => {
    // Test input
    expect(await motion('.a { transition: all 200ms; }\n', { options: { generated: ['m.css'] } })).toEqual([]);
  });

  it("PR #16 row 5: judges a block's effective transition, on the declaration that completes it", async () => {
    // Test inputs
    expect(await motion('.a {\n  transition: width;\n  transition-duration: var(--izzy-motion-duration-fast);\n}\n')).toEqual([['izzy-ds/animated-layout-property', 3]]);
    expect(await motion('.a {\n  transition: width;\n}\n.a {\n  transition-duration: 200ms;\n}\n')).toEqual([]); // two blocks: the cascade's
  });

  it("PR #16 rounds 3 and 4: a declaration inside @variant <name> is under hover for Tailwind's built-in hover variants only", async () => {
    // Test inputs
    const scaled = (variant: string) => `.card {\n  @variant ${variant} {\n    scale: 1.05;\n  }\n}\n`;
    for (const v of ['hover', 'group-hover', 'peer-hover/menu', 'group-hover/not']) expect(await motion(scaled(v)), v).toEqual([['izzy-ds/hover-scale', 3]]);
    // a custom, package or compound variant is defined in a second place: the rendered stage's web/hover-scale hovers
    // the element
    for (const v of ['pointer', 'hocus', 'group-pointer', 'not-hover', 'can-hover']) expect(await motion(scaled(v)), v).toEqual([]);
    // an interpolated variant name: rendered web/hover-scale
    expect(await motion('$state: hover;\n.card {\n  @variant #{$state} {\n    scale: 1.05;\n  }\n}\n', { customSyntax: scss })).toEqual([]);
  });

  it('PR #16 round 4: skips a block that holds an @apply beside hand-written transition, scale or transform declarations', async () => {
    // Test inputs: what the @apply sets may complete or override them (the rendered stage's web/animated-layout-property,
    // web/transition-all and web/hover-scale)
    expect(await motion('.side {\n  transition-property: width;\n  @apply duration-300;\n}\n')).toEqual([]);
    expect(await motion('.btn {\n  @apply px-4;\n  transition: all 200ms;\n}\n.btn:hover {\n  @apply shadow;\n  scale: 1.05;\n}\n')).toEqual([]);
    // an @apply beside other declarations, or none at all: judged
    expect(await motion('.btn {\n  @apply px-4;\n  color: red;\n}\n.btn:hover {\n  scale: 1.05;\n}\n')).toEqual([['izzy-ds/hover-scale', 6]]);
  });

  it("PR #16 rounds 4 to 6: a markup file's style attribute is the template pass's, in every mode", async () => {
    // Test inputs: whether the style is the element's own needs the element (a component, a spread, a bound style),
    // which only the template pass sees (row 16)
    const html = resolvePackage('postcss-html');
    expect(await motion('<template>\n  <p style="transition: width 200ms">x</p>\n</template>\n', { customSyntax: html, file: 'm.vue' })).toEqual([]);
    expect(await motion('<p style="transition: width 200ms">x</p>\n', { customSyntax: html, file: 'm.svelte' })).toEqual([]);
    const astro = '---\nimport Card from "./Card.astro";\n---\n<Card style="transition: width 1s" />\n<div {...Astro.props} style="transition: all 1s"></div>\n<div style="transition: width 1s"></div>\n';
    expect(await motion(astro, { customSyntax: html, file: 'm.astro' })).toEqual([]);
    // PR #16 round 6, row 13: an HTML element's style attribute too (a repeated one is the browser's choice)
    expect(await motion('<p style="transition: width 200ms">x</p>\n', { customSyntax: html, file: 'm.html' })).toEqual([]);
  });

  // PR #16 round 5: SCSS and Less are judged as written, block by block; a variable's value, a mixin's body and an
  // interpolated selector are second places (the compiled pass no longer runs the motion rules). Test inputs throughout.
  describe('round 5: SCSS and Less as written', () => {
    const scssMotion = (text: string) => motion(text, { customSyntax: scss, file: 'm.scss' });
    const lessMotion = (text: string) => motion(text, { customSyntax: resolvePackage('postcss-less'), file: 'm.less' });

    it("row 15 (the confirm's 1): a block with an @include, a Less mixin call or control flow is the rendered stage's", async () => {
      // rendered web/animated-layout-property and web/transition-all read the computed transition
      expect(await scssMotion('@mixin instant {\n  transition-duration: 0s;\n}\n.a {\n  transition: width 1s;\n  @include instant;\n}\n')).toEqual([]);
      expect(await scssMotion('@mixin named($p) {\n  transition-property: $p;\n}\n.b {\n  transition: all 200ms;\n  @include named(opacity);\n}\n')).toEqual([]);
      expect(await lessMotion('.instant() {\n  transition-duration: 0s;\n}\n.c {\n  transition: width 1s;\n  .instant();\n}\n')).toEqual([]);
      expect(await lessMotion('.instant {\n  transition-duration: 0s;\n}\n.c {\n  transition: width 1s;\n  .instant;\n}\n')).toEqual([]);
      expect(await lessMotion('@instant: {\n  transition-duration: 0s;\n};\n.c {\n  transition: width 1s;\n  @instant();\n}\n')).toEqual([]);
      expect(await scssMotion('.a {\n  transition: width 1s;\n  @if $x {\n    transition-duration: 0s;\n  }\n}\n')).toEqual([]);
      expect(await scssMotion('.a {\n  transition: width 1s;\n  transition: {\n    duration: 0s;\n  }\n}\n')).toEqual([]);
    });

    it('row 15: what a block holds as written still fails, a mixin definition and an @extend included', async () => {
      expect(await scssMotion('.a {\n  transition: width 1s;\n}\n.b {\n  @include x;\n}\n')).toEqual([['izzy-ds/animated-layout-property', 2]]);
      expect(await scssMotion('.a {\n  transition: all $speed;\n}\n')).toEqual([['izzy-ds/transition-all', 2]]);
      expect(await scssMotion('.a {\n  transition: $p 1s;\n}\n')).toEqual([]);
      expect(await scssMotion('.a:hover {\n  scale: 1.05;\n}\n')).toEqual([['izzy-ds/hover-scale', 2]]);
      expect(await scssMotion('@mixin m {\n  transition: all 1s;\n}\n')).toEqual([['izzy-ds/transition-all', 2]]);
      expect(await scssMotion('@mixin m($p) {\n  transition: $p 1s;\n}\n')).toEqual([]);
      expect(await scssMotion('.a {\n  @extend .b;\n  transition: width 1s;\n}\n')).toEqual([['izzy-ds/animated-layout-property', 3]]);
    });

    it("row 15 (the confirm's 11): an interpolated selector gives no hover context", async () => {
      expect(await scssMotion('.a {\n  &:#{$s} {\n    scale: 1.05;\n  }\n}\n')).toEqual([]);
      // rendered web/hover-scale: the interpolation may be `not(:hover)`
      expect(await scssMotion('.a:hover {\n  &:#{$s} {\n    scale: 1.05;\n  }\n}\n')).toEqual([]);
      expect(await lessMotion('@sel: ~".btn";\n@{sel}:hover {\n  transform: scale(1.05);\n}\n')).toEqual([]);
    });
  });
});

// PR #16 round 6 (Codex rows 3 and 4; the confirm's 3, 7, 15, 17 and 18). Test inputs throughout; each skipped case
// names the rendered rule that reads it instead.
describe('the motion rules, round 6', () => {
  const MOTION = ['izzy-ds/transition-all', 'izzy-ds/animated-layout-property', 'izzy-ds/hover-scale'];
  const lint = async (code: string, file = 'a.css', syntax?: string) => {
    const res = await stylelint.lint({ code, codeFilename: file, config: { plugins: [pluginPath()], ...(syntax === undefined ? {} : { customSyntax: resolvePackage(syntax) }), rules: Object.fromEntries(MOTION.map((r) => [r, true])) } });
    return res.results[0]!.warnings.map((w) => [w.rule, w.line]);
  };

  it('row 3: an all beside an @apply makes the block another place\'s (rendered web/transition-all, web/hover-scale)', async () => {
    expect(await lint('.a {\n  @apply transition-all;\n  all: initial;\n}\n.b:hover {\n  @apply scale-105;\n  all: initial;\n}\n')).toEqual([]);
  });

  it('row 4: a later shorthand in a transition list overrides its longhands', async () => {
    expect(await lint('.a { transition: margin-left 1s, margin 0s }\n')).toEqual([]);
    expect(await lint('.a { transition: margin 1s, margin-left 0s }\n')).toEqual([['izzy-ds/animated-layout-property', 1]]);
  });

  it("row 11 (the confirm's 3): a nested property, an interpolated name or a nested @import is another place's", async () => {
    // rendered web/animated-layout-property, web/transition-all and web/hover-scale
    expect(await lint('.a { transition: width 1s { duration: 0s; } }\n', 'a.scss', 'postcss-scss')).toEqual([]);
    expect(await lint('.b { transition: all 1s { property: opacity; } }\n', 'a.scss', 'postcss-scss')).toEqual([]);
    expect(await lint('$k: duration;\n.c { transition: width 1s; transition-#{$k}: 0s; }\n', 'a.scss', 'postcss-scss')).toEqual([]);
    expect(await lint('$j: scale;\n.d:hover { scale: 1.1; #{$j}: 1; }\n', 'a.scss', 'postcss-scss')).toEqual([]);
    expect(await lint('@k: duration;\n.c { transition: width 1s; transition-@{k}: 0s; }\n', 'a.less', 'postcss-less')).toEqual([]);
    expect(await lint('.h { transition: width 1s; @import (multiple) "part.less"; }\n', 'a.less', 'postcss-less')).toEqual([]);
    // a condition block beside it adds nothing to it
    expect(await lint('.a { @media (width > 1px) { color: red } transition: width 1s }\n')).toEqual([['izzy-ds/animated-layout-property', 1]]);
  });

  it("row 15 (the confirm's 7): a 160 KB value costs each rule little; 8,000 nested blocks cost them linear time", async () => {
    // each rule's own cost: the lint with it, less the lint with none (stylelint's parse), each in this thread's CPU time,
    // the least of three (round 15, row 7: test/helpers/cpu.ts)
    const lintWith = (code: string, rules: string[]) => stylelint.lint({ code, codeFilename: 'a.css', config: { plugins: [pluginPath()], rules: Object.fromEntries(rules.map((r) => [r, true])) } });
    const own = async (code: string, rules: string[]) => (await leastOf(() => lintWith(code, rules))).cpu - (await leastOf(() => lintWith(code, []))).cpu;
    for (const code of [`.a { color: red${' '.repeat(160_000)}blue; }\n`, `.a { color: red${' '.repeat(80_000)}!${' '.repeat(80_000)}x; }\n`]) {
      for (const rule of MOTION) {
        const cpu = await own(code, [rule]);
        logCost(`stylelint plugin: ${rule} on a 160 KB value`, { cpu });
        // CI's most in run 43504684526 (four jobs, 67a5bfa): 13 ms, this Mac's median 4; the bound is 2.5 times that,
        // rounded up (test/helpers/cpu.ts)
        expect(cpu, rule).toBeLessThan(40);
      }
    }
    // 8,000 nested blocks: linear work is 4 times the cost of 2,000; the per-declaration chain walk this replaced was 16
    // times (33 s at 8,000)
    const nest = (n: number) => '.a:hover { transition: all 1s; '.repeat(n) + '}'.repeat(n);
    const quarter = await own(nest(2000), MOTION);
    const full = await own(nest(8000), MOTION);
    logCost('stylelint plugin: the motion rules on 2,000 and 8,000 nested blocks', { quarter, full });
    // CI's most in run 43504684526 (four jobs, 67a5bfa): 202 ms, this Mac's median 53; the bound is 2.5 times that,
    // rounded up (test/helpers/cpu.ts)
    expect(full, `${Math.round(full)} ms at 8,000, ${Math.round(quarter)} ms at 2,000`).toBeLessThan(510);
    expect((await lint(nest(8000))).length).toBe(8000);
  }, 120_000);

  it("row 17: `&` inside :not() negates the parent's hover; @at-root's own selector decides it", async () => {
    // rendered web/hover-scale
    expect(await lint('.btn:hover { :not(&) { scale: 1.05 } }\n')).toEqual([]);
    expect(await lint('.btn:hover { &:not(&) { scale: 1.05 } }\n')).toEqual([]);
    expect(await lint('.a {\n  @at-root .b:hover {\n    scale: 1.05;\n  }\n}\n', 'a.scss', 'postcss-scss')).toEqual([['izzy-ds/hover-scale', 3]]);
  });

  it('row 18: a starting style under :hover is no hovered state', async () => {
    expect(await lint('.a:hover { @starting-style { scale: 1.05 } }\n')).toEqual([]);
  });
});

// PR #16 round 7 (Codex row 5; the confirm's 9 and 10; the confirm's mutant R5). Test inputs throughout; each skipped
// case names the rendered rule that reads it instead.
describe('the motion rules, round 7', () => {
  const MOTION = ['izzy-ds/transition-all', 'izzy-ds/animated-layout-property', 'izzy-ds/hover-scale'];
  const warnings = async (code: string, rules: Record<string, unknown> = Object.fromEntries(MOTION.map((r) => [r, true]))) =>
    (await stylelint.lint({ code, codeFilename: 'a.css', config: { plugins: [pluginPath()], rules } })).results[0]!.warnings;
  const lint = async (code: string) => (await warnings(code)).map((w) => [w.rule, w.line] as const).sort((a, b) => a[1] - b[1]);

  it("row 15 (the confirm's 9): a 24 KB not- chain is read without recursing, so the file's other blocks keep their findings", async () => {
    const code = `.a:hover {\n  @variant ${'not-'.repeat(6000)}md {\n    scale: 1.05;\n  }\n}\n.b { transition: width 1s; }\n`;
    expect(code.length).toBeGreaterThan(24_000);
    expect(await lint(code)).toEqual([['izzy-ds/hover-scale', 3], ['izzy-ds/animated-layout-property', 6]]);
  });

  it('row 15: when the motion rules throw, the plugin says so once, on the root, and the other rules keep their findings', async () => {
    process.env.IZZY_DS_TEST_MOTION_FAILURE = 'test input: a forced failure'; // the seam: motion-check.ts's MOTION_FAILURE_ENV
    let found: stylelint.Warning[];
    try {
      found = await warnings('.a { transition: width 1s; color: #777; }\n', {
        ...Object.fromEntries(MOTION.map((r) => [r, true])),
        [RULES.use]: [true, { registry }],
      });
    } finally {
      delete process.env.IZZY_DS_TEST_MOTION_FAILURE;
    }
    const motion = found.filter((w) => MOTION.includes(w.rule));
    expect(motion.map((w) => [w.line, w.column])).toEqual([[1, 1]]);
    expect(motion[0]!.text).toMatch(/^the motion rules couldn't judge \/\S+\/a\.css: test input: a forced failure \(izzy-ds\/[a-z-]+\)$/);
    expect(found.filter((w) => w.rule === RULES.use).map((w) => w.line)).toEqual([1, 1]);
  });

  it('row 5: a block under a negated hover is judged by no motion rule', async () => {
    // rendered web/transition-all and web/hover-scale
    expect(await lint('.a:not(:hover) { transition: all 1s; }\n')).toEqual([]);
    expect(await lint('.a:hover:not(:hover) { scale: 1.05; }\n')).toEqual([]);
    expect(await lint('.a:not(.b) { transition: all 1s; }\n')).toEqual([['izzy-ds/transition-all', 1]]);
  });

  it("the confirm's R5: a comment in a block leaves it judged", async () => {
    expect(await lint('.a { /* c */ transition: width 1s }\n')).toEqual([['izzy-ds/animated-layout-property', 1]]);
  });
});

// PR #16 round 8 (Codex row 9). Test inputs throughout.
describe('the motion rules, round 8', () => {
  const lint = async (code: string) =>
    (await stylelint.lint({ code, codeFilename: 'a.css', config: { plugins: [pluginPath()], rules: { 'izzy-ds/animated-layout-property': true } } })).results[0]!.warnings.map((w) => [w.rule, w.line]);

  it('row 9: an important declaration in a keyframe is ignored, as CSS Animations ignores it', async () => {
    // CSS Animations: it animates nothing
    expect(await lint('@keyframes demo { to { width: 10px !important } }\n')).toEqual([]);
    expect(await lint('@keyframes demo { to { width: 10px } }\n')).toEqual([['izzy-ds/animated-layout-property', 1]]);
  });

  it("follow-up: a block whose selector isn't valid CSS is never judged, as the browser drops it", async () => {
    const all = async (code: string) =>
      (await stylelint.lint({ code, codeFilename: 'a.css', config: { plugins: [pluginPath()], rules: { 'izzy-ds/transition-all': true, 'izzy-ds/hover-scale': true } } })).results[0]!.warnings.map((w) => [w.rule, w.line]);
    expect(await all('.a[data-x=a:after]:hover { scale: 1.05 }\n.b[data-x=a:after] { transition: all 1s }\n')).toEqual([]);
    expect((await all(".a[data-x='a:after']:hover { scale: 1.05 }\n.b[data-x='a:after'] { transition: all 1s }\n")).sort()).toEqual([
      ['izzy-ds/hover-scale', 1],
      ['izzy-ds/transition-all', 2],
    ]);
  });
});

describe('PR #13: definitions, registrations and @apply', () => {
  // Test inputs: the registry above plus a font weight token.
  const withWeight: Registry = {
    ...registry,
    tokens: [...registry.tokens, { name: 'font.weight.body', type: 'fontWeight', tier: 'semantic', names: { web: '--izzy-font-weight-body', ios: 'x', android: 'x' }, aliases: [] }],
  };
  const warnings = async (text: string, rules: string[], customSyntax?: string) => {
    const res = await stylelint.lint({
      code: text,
      codeFilename: customSyntax === undefined ? 'a.css' : 'a.scss',
      config: { plugins: [pluginPath()], ...(customSyntax ? { customSyntax } : {}), rules: Object.fromEntries(rules.map((r) => [r, [true, { registry: withWeight }]])) },
    });
    expect(res.results[0]!.invalidOptionWarnings).toEqual([]);
    return res.results[0]!.warnings.map((w) => [w.rule, w.line, w.column] as const).sort((a, b) => a[1] - b[1] || a[2] - b[2] || (a[0] < b[0] ? -1 : 1));
  };
  const all = () => Object.values(RULES);

  it('row 14: every definition is judged against the groups its custom property feeds, unitless numbers included', async () => {
    const css = '.ok { --weight: var(--izzy-font-weight-body); }\n.bad { --weight: 950; font-weight: var(--weight); }\n';
    expect(await warnings(css, all())).toEqual([['izzy-ds/no-raw-custom-property', 2, 8]]);
    const scss = '$weight: 950;\n.a { font-weight: $weight; }\n';
    expect(await warnings(scss, all(), resolvePackage('postcss-scss'))).toEqual([['izzy-ds/no-raw-preprocessor-variable', 1, 1], ['izzy-ds/registry-only', 2, 6]]);
  });

  it('row 8: @property registering a registry name is registry-redeclared; another name has its initial-value judged', async () => {
    const css = [
      '@property --izzy-color-text-default { syntax: "<color>"; inherits: true; initial-value: red; }',
      '@property --gap { syntax: "<length>"; inherits: false; initial-value: 13px; }',
      '.a { padding: var(--gap); }',
      '@property --tone { syntax: "<color>"; inherits: false; initial-value: #777; }',
      '',
    ].join('\n');
    expect(await warnings(css, all())).toEqual([
      ['izzy-ds/registry-redeclared', 1, 1],
      ['izzy-ds/no-raw-custom-property', 2, 56],
      ['izzy-ds/registry-only', 3, 6],
      ['izzy-ds/no-raw-custom-property', 4, 56],
    ]);
  });

  it('row 16: @apply arbitrary values go through the class checker', async () => {
    const css = '.a { @apply p-[13px] hover:m-[var(--izzy-space-inline-md)] text-[#777] bg-surface; }\n.b { @apply [--izzy-color-text-default:red] [--gap:13px] p-(--gap); }\n';
    expect(await warnings(css, all())).toEqual([
      ['izzy-ds/tailwind-arbitrary-value', 1, 6],
      ['izzy-ds/tailwind-arbitrary-value', 1, 6],
      ['izzy-ds/no-raw-custom-property', 2, 6],
      ['izzy-ds/registry-redeclared', 2, 6],
      ['izzy-ds/tailwind-arbitrary-value', 2, 6],
    ]);
  });
});

// PR #16 round 12, row 8 (the confirm review of c41c338's surviving Y10): a markup block's `lang` is its stylesheet's
// dialect, read before the file's extension. Test inputs throughout.
describe('the motion rules, round 12', () => {
  const MOTION = ['izzy-ds/transition-all', 'izzy-ds/animated-layout-property', 'izzy-ds/hover-scale'];
  const lint = async (code: string, file: string) => {
    const res = await stylelint.lint({ code, codeFilename: file, config: { plugins: [pluginPath()], customSyntax: resolvePackage('postcss-html'), rules: Object.fromEntries(MOTION.map((r) => [r, true])) } });
    return res.results[0]!.warnings.map((w) => w.rule);
  };
  const BLOCK = '.p { &-x:hover { transition: width 1s; scale: 1.05 } }';
  const both = ['izzy-ds/animated-layout-property', 'izzy-ds/hover-scale'];

  it("Y10: a <style lang> block is read in its language: SCSS reads `&-x` as a suffix, plain CSS drops the rule", async () => {
    expect(await lint(`<template><p /></template>\n<style lang="scss">${BLOCK}</style>\n`, 'A.vue')).toEqual(both);
    expect(await lint(`<p></p>\n<style lang="scss">${BLOCK}</style>\n`, 'A.svelte')).toEqual(both);
    expect(await lint(`<template><p /></template>\n<style>${BLOCK}</style>\n`, 'A.vue')).toEqual([]);
    expect(await lint(`<p></p>\n<style>${BLOCK}</style>\n`, 'A.svelte')).toEqual([]);
    // the confirm review of 2f8c163's Z23: a `lang` in any case names its language
    expect(await lint(`<template><p /></template>\n<style lang="SCSS">${BLOCK}</style>\n`, 'A.vue')).toEqual(both);
  });

  it('round 14, row 2: a Vue `<style lang="less">` block reads a Less mixin call by its flag, not its name', async () => {
    expect(await lint('<template><p /></template>\n<style lang="less">.media() { transition-duration: 0s } .a { transition: all 1s; .media(); }</style>\n', 'A.vue')).toEqual([]);
    expect(await lint('<template><p /></template>\n<style lang="less">.a { transition: all 1s; }</style>\n', 'A.vue')).toEqual(['izzy-ds/transition-all']);
  });
});

// PR #16 round 14, row 7 (Codex xhigh on 2f8c163..980ada3): the plugin reads `@at-root` as Sass resolves it.
describe('the motion rules, round 14', () => {
  const MOTION = ['izzy-ds/transition-all', 'izzy-ds/animated-layout-property', 'izzy-ds/hover-scale'];
  const lint = async (code: string, file: string, syntax: string) => {
    const res = await stylelint.lint({ code, codeFilename: file, config: { plugins: [pluginPath()], customSyntax: resolvePackage(syntax), rules: Object.fromEntries(MOTION.map((r) => [r, true])) } });
    return res.results[0]!.warnings.map((w) => [w.rule, w.line]);
  };

  it("row 7: @at-root's `&` keeps the parent's hover and negation, as Sass emits them", async () => {
    // sass emits `.a:not(:hover):hover` and `.a:hover`: this gave hover-scale, then none
    expect(await lint('.a:not(:hover) {\n  @at-root &:hover {\n    scale: 1.05;\n  }\n}\n', 'a.scss', 'postcss-scss')).toEqual([]);
    expect(await lint('.a:hover {\n  @at-root & {\n    scale: 1.05;\n  }\n}\n', 'a.scss', 'postcss-scss')).toEqual([['izzy-ds/hover-scale', 3]]);
    expect(await lint('.a:hover {\n  @at-root .b {\n    scale: 1.05;\n  }\n}\n', 'a.scss', 'postcss-scss')).toEqual([]);
  });
});
