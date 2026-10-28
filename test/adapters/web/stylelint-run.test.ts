import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { loadConfig, parseConfig } from '../../../src/core/config.js';
import { packageRoot } from '../../../src/core/package-root.js';
import { loadRegistry, type Registry } from '../../../src/core/registry.js';
import { isRepoPath } from '../../../src/core/safe-fs.js';
import { ALLOWED, STRICT_VALUE_PROPERTIES } from '../../../src/adapters/web/source/constrained.js';
import { editorRoot } from '../../../src/adapters/web/source/editor-root.js';
import { collectFeeds } from '../../../src/adapters/web/source/feeds.js';
import { kitStylelintConfig } from '../../../src/adapters/web/source/stylelint-config.js';
import { pluginPath, RULES } from '../../../src/adapters/web/source/stylelint-plugin.js';
import { runStylelint, type ToolRun } from '../../../src/adapters/web/source/stylelint-run.js';
import { classifyProject, type WebProject } from '../../../src/adapters/web/project.js';
import { installedVersion, resolveFromProject } from '../../../src/adapters/web/tools.js';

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
  let feeds: Set<string>;
  let run: ToolRun;

  beforeAll(async () => {
    registry = await loadRegistry(root);
    generated = (await loadConfig(root)).platforms.web!.generated;
    feeds = await collectFeeds(files.map((f) => ({ path: f, text: readFileSync(path.join(root, f), 'utf8') })), p);
    run = await runStylelint(p, files, { registry, tailwind: {}, feeds, generated });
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

  it('collects feeds across files: custom properties used in constrained properties', () => {
    expect([...feeds].sort()).toEqual(['--fx-color-text-default', '--gap']);
  });

  it('needs the cross-file feeds to report a raw custom property used in another file', async () => {
    const alone = await runStylelint(p, ['src/a.css'], { registry, tailwind: {}, feeds: new Set(), generated });
    expect(alone.findings.filter((f) => f.rule === 'web/no-raw-custom-property')).toEqual([]);
  });

  it('exempts generated files from the izzy-ds rules, with config globs relative to the repo root', async () => {
    const asGenerated = await runStylelint(p, ['src/a.css'], { registry, tailwind: {}, feeds, generated: ['src/a.css'] });
    expect(asGenerated.findings.filter((f) => !f.rule.startsWith('web/stylelint/'))).toEqual([]);
    expect(asGenerated.findings.some((f) => f.rule === 'web/stylelint/color-no-hex')).toBe(true);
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
    expect([...feeds].sort()).toEqual(['--w', '--x', '--y', '--z']);
  });

  it('skips a file it cannot parse', async () => {
    const feeds = await collectFeeds([{ path: 'src/x.css', text: '.a { padding: var(--p);' }, { path: 'src/y.css', text: '.b { margin: var(--m); }' }], p);
    expect([...feeds]).toEqual(['--m']);
  });
});

describe('kitStylelintConfig', () => {
  const registry: Registry = { version: 1, prefix: 'fx', tokens: [], generated: { web: [], ios: [], android: [] } }; // test input
  const input = {
    strictValuePlugin: '/abs/strict.js',
    izzyPlugin: '/abs/izzy.js',
    syntaxes: { html: '/abs/html.js', scss: '/abs/scss.js', less: null },
    registry,
    tailwind: { '--color-x': 'color.x' },
    feeds: ['--gap'],
    generated: ['dist/**'],
    root: '/abs/repo',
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
    expect(rules['color-no-hex']).toBe(true);
    const units = rules['declaration-property-unit-allowed-list'] as Record<string, string[]>;
    expect(Object.values(units)).toContainEqual([...ALLOWED.size.units]);
    for (const r of ['property-layout-mappings', 'unit-layout-mappings', 'value-keyword-layout-mappings']) expect(rules[r]).toBe('flow-relative');
    for (const r of Object.values(RULES)) {
      expect(rules[r]).toEqual([true, { registry, tailwind: input.tailwind, feeds: ['--gap'], generated: ['dist/**'], root: '/abs/repo' }]);
    }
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
    for (const f of ['src/a/Page.astro', 'src/Card.vue', 'src/Item.svelte', 'index.html']) expect(syntaxFor(f)).toBe('/abs/html.js');
    expect(syntaxFor('src/b.scss')).toBe('/abs/scss.js');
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
    const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'izzy-editor-root-')));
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
  const load = (cwd: string) =>
    JSON.parse(
      execFileSync(process.execPath, ['--input-type=module', '-e', `const m = await import(${JSON.stringify(pathToFileURL(editor).href)}); console.log(JSON.stringify(m.default));`], {
        cwd,
        timeout: 60_000,
        encoding: 'utf8',
      }),
    ) as { plugins: string[]; rules: Record<string, unknown> };

  it('gives the kit config for the project the editor starts in, from the root or from below it', () => {
    const fromRoot = load(root);
    for (const r of [...Object.values(RULES), 'property-layout-mappings', 'unit-layout-mappings', 'value-keyword-layout-mappings']) {
      expect(Object.keys(fromRoot.rules)).toContain(r);
    }
    expect(fromRoot.plugins).toContain(pluginPath());
    expect(load(path.join(root, 'src'))).toEqual(fromRoot);
  });

  it('exempts a file the config lists as generated, from the root or from below it', () => {
    const stylelintUrl = pathToFileURL(resolveFromProject(root, 'stylelint')).href;
    const script = [
      `const { default: config } = await import(${JSON.stringify(pathToFileURL(editor).href)});`,
      `const { default: stylelint } = await import(${JSON.stringify(stylelintUrl)});`,
      // Test input: dist/** is generated in the fixture's config.
      `const res = await stylelint.lint({ code: '.a { color: #777; }', codeFilename: ${JSON.stringify(path.join(root, 'dist/gen.css'))}, config });`,
      'console.log(JSON.stringify(res.results[0].warnings.map((w) => w.rule).sort()));',
    ].join('\n');
    for (const cwd of [root, path.join(root, 'src')]) {
      const rules = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script], { cwd, timeout: 60_000, encoding: 'utf8' })) as string[];
      expect(rules).toContain('color-no-hex');
      expect(rules.filter((r) => r.startsWith('izzy-ds/'))).toEqual([]);
    }
  });

  it('loads in a directory with no .izzy-ds/config.json', () => {
    const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'izzy-editor-none-')));
    try {
      const config = load(dir);
      for (const r of ['color-no-hex', 'property-layout-mappings', 'unit-layout-mappings', 'value-keyword-layout-mappings']) {
        expect(Object.keys(config.rules)).toContain(r);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
