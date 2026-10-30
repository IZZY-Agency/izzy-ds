// Needs both fixtures installed: npm ci --prefix test/fixtures/web-react && npm ci --prefix test/fixtures/web-react-eslint10,
// and npm run build for the editor config.
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../../../src/core/config.js';
import { packageRoot } from '../../../src/core/package-root.js';
import { isRepoPath } from '../../../src/core/safe-fs.js';
import { webOptionsSchema } from '../../../src/adapters/web/options.js';
import { choosePacks, kitEslintConfig } from '../../../src/adapters/web/source/eslint-packs.js';
import { runEslint } from '../../../src/adapters/web/source/eslint-run.js';
import type { ToolRun } from '../../../src/adapters/web/source/stylelint-run.js';
import { readWebProject, type WebProject } from '../../../src/adapters/web/project.js';
import { importFromProject, resolveFromProject } from '../../../src/adapters/web/tools.js';

const fixture = (name: string) => realpathSync(path.join(import.meta.dirname, '../../fixtures', name));
const FILE = 'src/App.tsx';
const CHILD = { timeout: 60_000, encoding: 'utf8', killSignal: 'SIGKILL' } as const;

type Row = [line: number, rule: string, symbol: string, snippet: string, marker: string, reason: string];
const cell = (c: string) => c.trim().replace(/^`(.*)`$/, '$1');
const byRow = (a: Row, b: Row) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : JSON.stringify(a) > JSON.stringify(b) ? 1 : 0);

// The "Expected findings" table of a fixture README, written with the fixture before the runner.
function expectedRows(root: string): Row[] {
  const readme = readFileSync(path.join(root, 'README.md'), 'utf8');
  const section = readme.split(/^## /m).find((s) => s.startsWith('Expected findings'));
  if (section === undefined) throw new Error(`${root}/README.md has no "## Expected findings" section`);
  return section
    .split('\n')
    .filter((l) => l.startsWith('|'))
    .slice(2)
    .map((l) => l.slice(1, -1).split('|').map(cell))
    .map(([line, rule, symbol, snippet, marker, reason]) => [Number(line), rule!, symbol!, snippet!, marker!, reason!] as Row)
    .sort(byRow);
}
const rowsOf = (run: ToolRun): Row[] =>
  run.findings
    .map((f) => [f.line!, f.rule, f.symbol!, f.snippet!, f.suppression?.marker ?? '', f.suppression?.reason ?? ''] as Row)
    .sort(byRow);

// The project's own ESLint CLI with the project's own config: what the fixture's markers hide from it.
function projectCliRules(root: string): [number, string | null][] {
  const res = spawnSync(process.execPath, [path.join(root, 'node_modules/eslint/bin/eslint.js'), '--format', 'json', FILE], { cwd: root, ...CHILD });
  if (res.error !== undefined) throw res.error;
  const [result] = JSON.parse(res.stdout) as { messages: { line: number; ruleId: string | null }[] }[];
  return result!.messages.map((m) => [m.line, m.ruleId]);
}

const cases = [
  { name: 'web-react', eslint: 9, packs: ['jsx-a11y', 'i18next'], altText: 'web/eslint/jsx-a11y/alt-text', literal: 'web/eslint/i18next/no-literal-string' },
  { name: 'web-react-eslint10', eslint: 10, packs: ['jsx-a11y-x', 'lingui'], altText: 'web/eslint/jsx-a11y-x/alt-text', literal: 'web/eslint/lingui/no-unlocalized-strings' },
] as const;

describe.each(cases)('runEslint on test/fixtures/$name (ESLint $eslint)', ({ name, eslint, packs, altText, literal }) => {
  const root = fixture(name);
  let p: WebProject;
  let run: ToolRun;

  beforeAll(async () => {
    p = await readWebProject(root, '.');
    const result = await runEslint(p, [FILE]);
    if (result === null) throw new Error('runEslint gave null: no pack applied');
    run = result;
  });

  it('reads the project as React with this ESLint major, a TSX parser and the packs for it', () => {
    expect(p.frameworks).toContain('react');
    expect(p.eslintMajor).toBe(eslint);
    expect(p.tsxParser).toBe('typescript-eslint');
    expect(choosePacks(p)).toEqual(packs);
  });

  it('reports exactly the expected findings table in the fixture README', () => {
    expect(rowsOf(run)).toEqual(expectedRows(root));
  });

  it("reports <img src=\"logo.svg\"> as the pack's alt-text rule, although eslint-suppressions.json suppresses it", () => {
    const suppressions = JSON.parse(readFileSync(path.join(root, 'eslint-suppressions.json'), 'utf8')) as Record<string, Record<string, { count: number }>>;
    expect(suppressions[FILE]![altText.slice('web/eslint/'.length)]!.count).toBe(3);
    expect(run.findings.filter((f) => f.rule === altText).map((f) => f.line)).toEqual([3, 12, 20]);
  });

  it('reports the test-input literal <button>Save</button>', () => {
    expect(run.findings.filter((f) => f.rule === literal).map((f) => [f.line, f.snippet])).toEqual([[7, 'return <button>Save</button>;']]);
  });

  it('reports the line under eslint-disable-next-line, with the marker and its reason (Review Focus 2)', () => {
    const f = run.findings.find((x) => x.line === 12);
    expect(f?.rule).toBe(altText);
    expect(f?.suppression).toEqual({ marker: 'eslint-disable-next-line', reason: 'decorative, test input' });
  });

  it("does not report console.log: the project's eslint.config.js (no-console: error) is not loaded", () => {
    expect(readFileSync(path.join(root, 'eslint.config.js'), 'utf8')).toContain("'no-console': 'error'");
    expect(run.findings.filter((f) => f.rule.includes('no-console') || f.line === 16)).toEqual([]);
  });

  it("hides from the project's own ESLint CLI what izzy-ds reports: the markers are real", () => {
    const rules = projectCliRules(root);
    expect(rules.filter(([, r]) => r === altText.slice('web/eslint/'.length))).toEqual([]);
    expect(rules).toContainEqual([16, 'no-console']);
  });

  it('gives every finding the web scope, the source stage, a repo-relative file and a message', () => {
    expect(run.findings.length).toBeGreaterThan(0);
    for (const f of run.findings) {
      expect(f.scope).toBe('web');
      expect(f.stage).toBe('source');
      expect(f.file).toBe(FILE);
      expect(isRepoPath(f.file!)).toBe(true);
      expect(f.message).not.toBe('');
    }
  });

  it('lists the file it was given and fails none', () => {
    expect(run.files).toEqual([FILE]);
    expect(run.failed).toEqual([]);
  });

  it('puts TSX files in failed, naming typescript-eslint, when no TSX parser is installed', async () => {
    const noParser = await runEslint({ ...p, tsxParser: null }, [FILE]);
    expect(noParser?.findings).toEqual([]);
    expect(noParser?.files).toEqual([FILE]);
    expect(noParser?.failed.map((f) => f.file)).toEqual([FILE]);
    expect(noParser?.failed[0]?.error).toContain('typescript-eslint');
  });

  it('has a valid .izzy-ds/config.json (test input) with valid web options', async () => {
    const config = await loadConfig(root);
    expect(config.role).toBe('both');
    expect(config.platforms.web?.source).toEqual(['src/**/*.tsx']);
    const options = webOptionsSchema.parse(config.platforms.web?.options);
    if (name === 'web-react') {
      expect(options.rendered?.gallery.kind).toBe('storybook');
      const build = options.rendered!.build!;
      const bin = (JSON.parse(readFileSync(path.join(root, 'node_modules/storybook/package.json'), 'utf8')) as { bin: string }).bin;
      expect(build[1]).toBe(path.posix.join('node_modules/storybook', bin));
      expect(existsSync(path.join(root, build[1]!))).toBe(true);
    } else {
      expect(options.rendered).toBeNull();
    }
  });
});

// A temporary project with a fixture's package.json and a link to its node_modules, holding `files` (test inputs).
// Removing it removes the link, never what it points to.
function linkedProject(name: string, files: Record<string, string>): string {
  const dir = path.join(realpathSync(mkdtempSync(path.join(tmpdir(), 'izzy-eslint-run-'))), 'project');
  mkdirSync(dir);
  const from = fixture(name);
  symlinkSync(path.join(from, 'node_modules'), path.join(dir, 'node_modules'));
  copyFileSync(path.join(from, 'package.json'), path.join(dir, 'package.json'));
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), text);
  }
  return dir;
}

describe("runEslint on a temporary project that links the web-react fixture's packages", () => {
  const LS = String.fromCharCode(0x2028); // ESLint counts U+2028 as a line break; editors, git and the markers count '\n'
  let dir: string;
  let run: ToolRun;

  beforeAll(async () => {
    dir = linkedProject('web-react', {
      'src/Card.jsx': [
        '// Test input',
        `const note = 'é😀${LS}test input';`,
        '// eslint-disable-next-line jsx-a11y/alt-text -- test input',
        'export const Card = () => <img src="card.svg" />;',
        '',
      ].join('\n'),
      'src/Off.jsx': '/* eslint jsx-a11y/alt-text: off */\n// Test input\nexport const Off = () => <img src="off.svg" />;\n',
      // markers in a string and in a template literal: text, not comments
      'src/Str.tsx': [
        '// Test input',
        'export const note = "/* eslint jsx-a11y/alt-text: off */";',
        'export const Tpl = () => <img src={`tpl.svg // eslint-disable-line -- test input`} />;',
        'export const Str = () => <img src="str.svg" />;',
        '',
      ].join('\n'),
      'src/Broken.tsx': '// Test input\nexport const Broken = () => <div>;\n',
      'src/util.ts': '// Test input\nexport const util = 1;\n',
    });
    const result = await runEslint(await readWebProject(dir, '.'), ['src/util.ts', 'src/Card.jsx', 'src/Off.jsx', 'src/Str.tsx', 'src/Broken.tsx']);
    if (result === null) throw new Error('runEslint gave null: no pack applied');
    run = result;
  });
  afterAll(() => rmSync(path.dirname(dir), { recursive: true, force: true }));

  it("lints .jsx with ESLint's own parser, JSX on, and counts lines by '\\n' as the markers do", () => {
    expect(rowsIn(run, 'src/Card.jsx')).toEqual([
      [4, 'web/eslint/jsx-a11y/alt-text', 'Card', 'export const Card = () => <img src="card.svg" />;', 'eslint-disable-next-line', 'test input'],
    ]);
  });

  it('reports a finding whose rule an /* eslint <rule>: off */ config comment turns off, with that marker and no reason', () => {
    expect(rowsIn(run, 'src/Off.jsx')).toEqual([
      [3, 'web/eslint/jsx-a11y/alt-text', 'Off', 'export const Off = () => <img src="off.svg" />;', 'eslint-config-comment', ''],
    ]);
  });

  it('reads markers only from comments: one in a string or a template literal annotates nothing', () => {
    expect(rowsIn(run, 'src/Str.tsx')).toEqual([
      [3, 'web/eslint/jsx-a11y/alt-text', 'Tpl', 'export const Tpl = () => <img src={`tpl.svg // eslint-disable-line -- test input`} />;', '', ''],
      [4, 'web/eslint/jsx-a11y/alt-text', 'Str', 'export const Str = () => <img src="str.svg" />;', '', ''],
    ]);
  });

  it('puts a file that is not JavaScript, JSX or TSX, and a file ESLint cannot parse, in failed, in the order given', () => {
    expect(run.files).toEqual(['src/util.ts', 'src/Card.jsx', 'src/Off.jsx', 'src/Str.tsx', 'src/Broken.tsx']);
    expect(run.failed.map((f) => f.file)).toEqual(['src/util.ts', 'src/Broken.tsx']);
    expect(run.failed[0]!.error).toContain('not a .js, .jsx, .mjs, .cjs or .tsx file');
    expect(run.failed[1]!.error).toMatch(/^2:\d+ /);
    expect(run.findings.filter((f) => f.file === 'src/util.ts' || f.file === 'src/Broken.tsx')).toEqual([]);
  });
});

// One file's findings as rows.
const rowsIn = (run: ToolRun, file: string): Row[] => rowsOf({ ...run, findings: run.findings.filter((f) => f.file === file) });

// i18next checks JSX text everywhere (its default mode); Lingui's no-unlocalized-strings, which has no JSX-only mode,
// is off in .js, .mjs and .cjs and on in .jsx and .tsx.
const jsCases = [
  { name: 'web-react', altText: 'web/eslint/jsx-a11y/alt-text', literal: 'web/eslint/i18next/no-literal-string', jsxTextInJs: true },
  { name: 'web-react-eslint10', altText: 'web/eslint/jsx-a11y-x/alt-text', literal: 'web/eslint/lingui/no-unlocalized-strings', jsxTextInJs: false },
] as const;

describe.each(jsCases)('runEslint on JavaScript files, with the packages of test/fixtures/$name', ({ name, altText, literal, jsxTextInJs }) => {
  const FILES = ['src/page.js', 'src/route.js', 'src/config.cjs', 'src/Note.jsx'];
  let dir: string;
  let run: ToolRun;

  beforeAll(async () => {
    dir = linkedProject(name, {
      // Test inputs: a JavaScript Next.js-style page and route handler, CommonJS config, and a .jsx component.
      'src/page.js': [
        '// Test input: a JavaScript Next.js-style page.',
        "export const greeting = 'Welcome back, friend';",
        '',
        'export default function Page() {',
        '  return <img src="x" />;',
        '}',
        '',
        'export function Save() {',
        '  return <button>Save</button>;',
        '}',
        '',
      ].join('\n'),
      'src/route.js': [
        '// Test input: a Next.js app/api/route.js-style handler.',
        'export async function GET() {',
        "  return Response.json({ message: 'Welcome back, friend', status: 'Signed in as guest' });",
        '}',
        '',
      ].join('\n'),
      'src/config.cjs': [
        '// Test input: CommonJS, where package is a plain identifier and a top-level return is allowed.',
        "const package = require('x');",
        'if (!package) return;',
        'const Logo = () => <img src="x" />;',
        'module.exports = { package, Logo };',
        '',
      ].join('\n'),
      'src/Note.jsx': '// Test input\nexport const Note = () => <p>Welcome back, friend</p>;\n',
    });
    const result = await runEslint(await readWebProject(dir, '.'), FILES);
    if (result === null) throw new Error('runEslint gave null: no pack applied');
    run = result;
  });
  afterAll(() => rmSync(path.dirname(dir), { recursive: true, force: true }));

  it('lints every file it was given and fails none', () => {
    expect(run.files).toEqual(FILES);
    expect(run.failed).toEqual([]);
  });

  it('reports alt-text in a .js page, and its JSX text only where the pack checks .js', () => {
    const literalRow: Row[] = jsxTextInJs ? [[9, literal, 'Save', 'return <button>Save</button>;', '', '']] : [];
    expect(rowsIn(run, 'src/page.js')).toEqual([[5, altText, 'Page', 'return <img src="x" />;', '', ''], ...literalRow]);
  });

  it("gives no literal-string findings for plain multi-word strings in .js ('Welcome back, friend')", () => {
    expect(rowsIn(run, 'src/route.js')).toEqual([]);
    expect(run.findings.filter((f) => f.file === 'src/page.js' && f.line === 2)).toEqual([]);
  });

  it('parses .cjs as CommonJS with JSX on', () => {
    expect(rowsIn(run, 'src/config.cjs')).toEqual([[4, altText, 'Logo', 'const Logo = () => <img src="x" />;', '', '']]);
  });

  it('keeps the literal-string rule on .jsx, where UI strings live', () => {
    expect(rowsIn(run, 'src/Note.jsx')).toEqual([[2, literal, 'Note', 'export const Note = () => <p>Welcome back, friend</p>;', '', '']]);
  });
});

describe('runEslint with a root reached through a symlinked parent', () => {
  let real: string;
  let links: string;
  let run: ToolRun;

  beforeAll(async () => {
    const project = linkedProject('web-react', { 'src/Logo.jsx': '// Test input\nexport const Logo = () => <img src="logo.svg" />;\n' });
    real = path.dirname(project);
    links = realpathSync(mkdtempSync(path.join(tmpdir(), 'izzy-eslint-link-')));
    symlinkSync(real, path.join(links, 'parent'));
    const root = path.join(links, 'parent', path.basename(project)); // not canonical: realpath gives the project path
    expect(realpathSync(root)).toBe(project);
    const result = await runEslint(await readWebProject(root, '.'), ['src/Logo.jsx']);
    if (result === null) throw new Error('runEslint gave null: no pack applied');
    run = result;
  });
  afterAll(() => {
    rmSync(links, { recursive: true, force: true }); // the link only
    rmSync(real, { recursive: true, force: true });
  });

  it("lints the file: its path is built from the real root, as ESLint's cwd is", () => {
    expect(run.failed).toEqual([]);
    expect(rowsIn(run, 'src/Logo.jsx')).toEqual([[2, 'web/eslint/jsx-a11y/alt-text', 'Logo', 'export const Logo = () => <img src="logo.svg" />;', '', '']]);
  });
});

describe('runEslint on test/fixtures/web-react-eslint8 (ESLint 8.57, through loadESLint)', () => {
  const root = fixture('web-react-eslint8');
  let p: WebProject;
  let run: ToolRun;

  beforeAll(async () => {
    p = await readWebProject(root, '.');
    // ESLint 8's `ESLint` export is its eslintrc class, which refuses overrideConfigFile: true; only the flat class
    // that loadESLint gives takes the kit's options. ESLint 8 also refuses an applySuppressions key.
    const result = await runEslint(p, ['src/App.jsx']);
    if (result === null) throw new Error('runEslint gave null: no pack applied');
    run = result;
  });

  it('reads the project as React on ESLint 8 without a TSX parser, with the jsx-a11y pack', () => {
    expect(p.eslintMajor).toBe(8);
    expect(p.tsxParser).toBeNull();
    expect(choosePacks(p)).toEqual(['jsx-a11y']);
  });

  it('reports exactly the expected findings table in the fixture README, and fails no file', () => {
    expect(run.failed).toEqual([]);
    expect(rowsOf(run)).toEqual(expectedRows(root));
  });
});

describe('kitEslintConfig', () => {
  const lingui = fixture('web-react-eslint10');
  let p: WebProject;
  let config: Record<string, unknown>[];

  beforeAll(async () => {
    p = await readWebProject(lingui, '.');
    config = (await kitEslintConfig(p, ['jsx-a11y-x', 'lingui'])) as Record<string, unknown>[];
  });

  it('applies every entry to JavaScript, JSX and TSX files only, and turns inline config off', () => {
    for (const entry of config) {
      const globs = ['**/*.{js,jsx,mjs,cjs}', '**/*.{js,jsx,mjs}', '**/*.cjs', '**/*.{js,mjs,cjs}', '**/*.tsx'];
      expect((entry.files as string[]).every((g) => globs.includes(g))).toBe(true);
    }
    expect(config.some((e) => (e.linterOptions as { noInlineConfig?: boolean } | undefined)?.noInlineConfig === true)).toBe(true);
  });

  it("parses .js, .jsx and .mjs as modules and .cjs as CommonJS, with ESLint's own parser, JSX on", () => {
    const only = (glob: string) => config.filter((e) => JSON.stringify(e.files) === JSON.stringify([glob]));
    expect(only('**/*.{js,jsx,mjs}').map((e) => e.languageOptions)).toEqual([{ sourceType: 'module', parserOptions: { ecmaFeatures: { jsx: true } } }]);
    expect(only('**/*.cjs').map((e) => e.languageOptions)).toEqual([{ sourceType: 'commonjs', parserOptions: { ecmaFeatures: { jsx: true } } }]);
  });

  it("turns lingui/no-unlocalized-strings off in .js, .mjs and .cjs, and keeps it on .jsx and .tsx (the project's ESLint)", async () => {
    const { loadESLint } = await importFromProject<{ loadESLint: (o: { useFlatConfig: boolean }) => Promise<new (o: object) => { calculateConfigForFile(f: string): Promise<{ rules: Record<string, unknown[]> }> }> }>(p.dir, 'eslint');
    const ESLint = await loadESLint({ useFlatConfig: true });
    const eslint = new ESLint({ cwd: p.dir, overrideConfigFile: true, overrideConfig: config });
    const severity = async (file: string) => (await eslint.calculateConfigForFile(path.join(p.dir, file))).rules['lingui/no-unlocalized-strings']?.[0];
    for (const file of ['src/a.js', 'src/a.mjs', 'src/a.cjs']) expect(await severity(file), file).toBe(0);
    for (const file of ['src/a.jsx', 'src/a.tsx']) expect(await severity(file), file).toBe(2);
  });

  it('applies every pack to both the JavaScript and the TSX files', () => {
    for (const entry of config.filter((e) => e.plugins !== undefined)) expect(entry.files).toEqual(['**/*.{js,jsx,mjs,cjs}', '**/*.tsx']);
  });

  it("parses .tsx with the project's typescript-eslint parser, JSX on", async () => {
    const { parser } = await importFromProject<{ parser: unknown }>(p.dir, 'typescript-eslint');
    const tsx = config.find((e) => (e.languageOptions as { parser?: unknown } | undefined)?.parser !== undefined);
    expect(tsx?.files).toEqual(['**/*.tsx']);
    expect((tsx!.languageOptions as { parser: unknown }).parser).toBe(parser);
    expect((tsx!.languageOptions as { parserOptions: unknown }).parserOptions).toEqual({ ecmaFeatures: { jsx: true } });
  });

  it("uses the project's plugins and their strict / flat/recommended rules", async () => {
    const jsxA11yX = (await importFromProject<{ default: { configs: { strict: { rules: Record<string, unknown> } } } }>(p.dir, 'eslint-plugin-jsx-a11y-x')).default;
    const plugins = Object.assign({}, ...config.map((e) => e.plugins ?? {})) as Record<string, unknown>;
    expect(plugins['jsx-a11y-x']).toBe(jsxA11yX);
    const rules = Object.assign({}, ...config.map((e) => e.rules ?? {})) as Record<string, unknown>;
    for (const [rule, setting] of Object.entries(jsxA11yX.configs.strict.rules)) expect(rules[rule]).toEqual(setting);
    expect(rules['lingui/t-call-in-function']).toBe('error');
  });

  it("turns on lingui/no-unlocalized-strings in the Lingui pack with the documented options, minus useTsTypes", () => {
    const pack = config.find((e) => (e.plugins as Record<string, unknown> | undefined)?.['lingui'] !== undefined);
    const [severity, options] = (pack!.rules as Record<string, unknown>)['lingui/no-unlocalized-strings'] as [string, Record<string, unknown>];
    expect(severity).toBe('error');
    expect(Object.keys(options).sort()).toEqual(['ignore', 'ignoreFunctions', 'ignoreMethodsOnTypes', 'ignoreNames']);
    expect(options.ignoreFunctions).toContain('console.*');
    expect(options.ignoreNames).toContain('src');
  });

  it("turns on i18next/no-literal-string as an error", async () => {
    const react = await readWebProject(fixture('web-react'), '.');
    const rules = Object.assign({}, ...((await kitEslintConfig(react, ['i18next'])) as Record<string, unknown>[]).map((e) => e.rules ?? {}));
    expect(rules['i18next/no-literal-string']).toBe('error');
  });

  it('is empty without packs', async () => {
    expect(await kitEslintConfig(p, [])).toEqual([]);
  });
});

describe('izzy-ds/eslint/editor (built)', () => {
  const editor = pathToFileURL(path.join(packageRoot(), 'dist/web/eslint-editor.js')).href;
  const plugins = (cwd: string) =>
    JSON.parse(
      execFileSync(process.execPath, ['--input-type=module', '-e', `const m = await import(${JSON.stringify(editor)}); console.log(JSON.stringify(m.default.flatMap((c) => Object.keys(c.plugins ?? {}))));`], { cwd, ...CHILD }),
    ) as string[];

  it('gives a flat config array with the jsx-a11y and i18next plugins in test/fixtures/web-react, from the root or below it', () => {
    const root = fixture('web-react');
    const names = plugins(root);
    expect(names).toEqual(expect.arrayContaining(['jsx-a11y', 'i18next']));
    expect(plugins(path.join(root, 'src'))).toEqual(names);
  });

  it('gives the jsx-a11y-x and lingui plugins in test/fixtures/web-react-eslint10', () => {
    expect(plugins(fixture('web-react-eslint10'))).toEqual(expect.arrayContaining(['jsx-a11y-x', 'lingui']));
  });

  it("makes the project's ESLint ignore inline disables (noInlineConfig): the disabled line is still reported", () => {
    const root = fixture('web-react');
    const eslintUrl = pathToFileURL(resolveFromProject(root, 'eslint')).href;
    const script = [
      `const { default: config } = await import(${JSON.stringify(editor)});`,
      `const { loadESLint } = await import(${JSON.stringify(eslintUrl)});`,
      'const ESLint = await loadESLint({ useFlatConfig: true });',
      'const eslint = new ESLint({ cwd: process.cwd(), overrideConfigFile: true, overrideConfig: config });',
      `const [result] = await eslint.lintFiles([${JSON.stringify(path.join(root, FILE))}]);`,
      'console.log(JSON.stringify(result.messages.map((m) => [m.line, m.ruleId])));',
    ].join('\n');
    const messages = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script], { cwd: root, ...CHILD })) as [number, string | null][];
    expect(messages.filter(([, r]) => r === 'jsx-a11y/alt-text').map(([l]) => l)).toEqual([3, 12, 20]);
  });

  it('is an empty config in a directory with no .izzy-ds/config.json and no package.json', () => {
    const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'izzy-eslint-editor-')));
    try {
      const out = execFileSync(process.execPath, ['--input-type=module', '-e', `const m = await import(${JSON.stringify(editor)}); console.log(JSON.stringify(m.default));`], { cwd: dir, ...CHILD });
      expect(JSON.parse(out)).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
