import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import stylelint from 'stylelint';
import { describe, expect, it } from 'vitest';
import type { Registry } from '../../../src/core/registry.js';
import { pluginPath, RULES } from '../../../src/adapters/web/source/stylelint-plugin.js';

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
        [RULES.declaration]: [true, { ...useRegistry, feeds: ['--gap'], generated: opts.generated }],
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
  ['izzy-ds/no-token-redeclare', 2, 22],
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
          rules: { [RULES.use]: [true, options], [RULES.declaration]: [true, { ...options, feeds: ['--gap'] }], [RULES.redeclare]: [true, options] },
        },
      });
      expect(res.results[0]!.invalidOptionWarnings).toEqual([]);
      return res.results[0]!.warnings.map((w) => [w.rule, w.line, w.column] as const).sort((a, b) => a[1] - b[1] || a[2] - b[2]);
    };
    expect(await run('src/gen/a.css')).toEqual([]);
    expect(await run('src/a.css')).toEqual(expected);
  });

  it('reads the registry from registryPath relative to the working directory', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'izzy-plugin-'));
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
      redeclare: 'izzy-ds/no-token-redeclare',
      variable: 'izzy-ds/no-raw-preprocessor-variable',
    });
    const out = execFileSync(process.execPath, ['--input-type=module', '-e', `import(${JSON.stringify(pluginPath())}).then(m => console.log(Array.isArray(m.default) ? m.default.length : -1))`]);
    expect(out.toString().trim()).toBe('4');
  });
});
