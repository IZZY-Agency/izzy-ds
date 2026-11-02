import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import stylelint from 'stylelint';
import { describe, expect, it } from 'vitest';
import type { Registry } from '../../../src/core/registry.js';
import { pluginPath, RULES } from '../../../src/adapters/web/source/stylelint-plugin.js';
import { tempDir } from '../../helpers/temp.js';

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
    const [warning] = await lintMotion('.a { transition-property: width; }\n');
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
    // a custom, package or compound variant is defined in a second place: the rendered stage hovers the element
    for (const v of ['pointer', 'hocus', 'group-pointer', 'not-hover', 'can-hover']) expect(await motion(scaled(v)), v).toEqual([]);
    expect(await motion('$state: hover;\n.card {\n  @variant #{$state} {\n    scale: 1.05;\n  }\n}\n', { customSyntax: scss })).toEqual([]);
    // a preprocessor's compiled CSS, where that one reads `@variant hover`: no variant name is read as hover there
    expect(await motion(scaled('hover'), { options: { compiled: true } })).toEqual([]);
    expect(await motion('.card:hover {\n  scale: 1.05;\n}\n', { options: { compiled: true } })).toEqual([['izzy-ds/hover-scale', 2]]);
  });

  it('PR #16 round 4: skips a block that holds an @apply beside hand-written transition, scale or transform declarations', async () => {
    // Test inputs: what the @apply sets may complete or override them (the rendered stage's)
    expect(await motion('.side {\n  transition-property: width;\n  @apply duration-300;\n}\n')).toEqual([]);
    expect(await motion('.btn {\n  @apply px-4;\n  transition: all 200ms;\n}\n.btn:hover {\n  @apply shadow;\n  scale: 1.05;\n}\n')).toEqual([]);
    // an @apply beside other declarations, or none at all: judged
    expect(await motion('.btn {\n  @apply px-4;\n  color: red;\n}\n.btn:hover {\n  scale: 1.05;\n}\n')).toEqual([['izzy-ds/hover-scale', 6]]);
  });

  it("PR #16 round 4: under izzy-ds (templateStyles), a Vue or Svelte static style attribute is the template pass's", async () => {
    // Test inputs
    const html = resolvePackage('postcss-html');
    const vue = '<template>\n  <p style="transition: width 200ms">x</p>\n</template>\n';
    expect(await motion(vue, { customSyntax: html, file: 'm.vue' })).toEqual([['izzy-ds/animated-layout-property', 2]]);
    expect(await motion(vue, { customSyntax: html, file: 'm.vue', options: { templateStyles: true } })).toEqual([]);
    const svelte = '<p style="transition: width 200ms">x</p>\n';
    expect(await motion(svelte, { customSyntax: html, file: 'm.svelte', options: { templateStyles: true } })).toEqual([]);
    // an HTML file's is stylelint's either way
    expect(await motion(svelte, { customSyntax: html, file: 'm.html', options: { templateStyles: true } })).toEqual([['izzy-ds/animated-layout-property', 1]]);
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
