import { mkdtemp, mkdir, realpath, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { findPackage, PackageReadRefused } from '../../../src/adapters/web/packages.js';
import { readWebProject, type ProjectTraits } from '../../../src/adapters/web/project.js';
import {
  binOf, compilerVersionIssue, importFromProject, installedVersion, requiredCompilers, requiredTools, resolveFromProject, ToolMissingError, webToolVersions,
  type ToolNeeds,
} from '../../../src/adapters/web/tools.js';
import { loadCompat } from '../../../src/core/compat.js';

const repoRoot = path.resolve(fileURLToPath(new URL('../../..', import.meta.url)));
// Test inputs: literal traits and needs, not real projects.
const traits = (over: Partial<ProjectTraits> = {}): ProjectTraits => ({
  frameworks: [], tailwind4: false, storybook: null, eslintMajor: null, i18nLibrary: null, cssInJs: [], tsxParser: null,
  ...over,
});
const none: ToolNeeds = { markup: false, scss: false, less: false, rendered: false, storybook: false };
const all: ToolNeeds = { markup: true, scss: true, less: true, rendered: true, storybook: false };

describe('requiredTools', () => {
  it('always needs stylelint, the strict-value plugin and impeccable', () => {
    expect(requiredTools(traits(), none)).toEqual(['stylelint', 'stylelint-declaration-strict-value', 'impeccable']);
  });

  it('adds the syntax packages by need', () => {
    expect(requiredTools(traits(), { ...none, markup: true })).toContain('postcss-html');
    expect(requiredTools(traits(), { ...none, scss: true })).toContain('postcss-scss');
    expect(requiredTools(traits(), { ...none, less: true })).toContain('postcss-less');
    expect(requiredTools(traits(), none)).not.toContain('postcss-html');
  });

  it('picks the jsx-a11y plugin by ESLint major', () => {
    expect(requiredTools(traits({ frameworks: ['react'], eslintMajor: 9 }), none)).toContain('eslint-plugin-jsx-a11y');
    const ten = requiredTools(traits({ frameworks: ['react'], eslintMajor: 10 }), none);
    expect(ten).toContain('eslint-plugin-jsx-a11y-x');
    expect(ten).not.toContain('eslint-plugin-jsx-a11y');
  });

  it('adds no ESLint plugin without ESLint', () => {
    const r = requiredTools(traits({ frameworks: ['react'], i18nLibrary: 'lingui' }), none);
    expect(r.filter((n) => n.startsWith('eslint-plugin'))).toEqual([]);
  });

  it('adds lingui on ESLint 8 to 10, i18next on ESLint 9 only', () => {
    for (const m of [8, 9, 10]) expect(requiredTools(traits({ eslintMajor: m, i18nLibrary: 'lingui' }), none)).toContain('eslint-plugin-lingui');
    expect(requiredTools(traits({ eslintMajor: 9, i18nLibrary: 'i18next' }), none)).toContain('eslint-plugin-i18next');
    expect(requiredTools(traits({ eslintMajor: 10, i18nLibrary: 'i18next' }), none)).not.toContain('eslint-plugin-i18next');
  });

  it('adds playwright and axe for rendered, axe not for storybook', () => {
    const r = requiredTools(traits(), { ...none, rendered: true });
    expect(r).toContain('@playwright/test');
    expect(r).toContain('@axe-core/playwright');
    const s = requiredTools(traits(), { ...none, rendered: true, storybook: true });
    expect(s).toContain('@playwright/test');
    expect(s).not.toContain('@axe-core/playwright');
  });

  it('names only tools that compat.json pins', async () => {
    const { tools } = await loadCompat();
    const cases = [
      traits({ frameworks: ['react'], eslintMajor: 9, i18nLibrary: 'i18next' }),
      traits({ frameworks: ['react'], eslintMajor: 10, i18nLibrary: 'lingui' }),
    ];
    for (const t of cases) for (const name of requiredTools(t, all)) expect(Object.keys(tools)).toContain(name);
  });

  it('pins the playwright image by digest', async () => {
    expect((await loadCompat()).tools['playwright-image']).toMatch(
      /^mcr\.microsoft\.com\/playwright:v1\.64\.1-noble@sha256:[0-9a-f]{64}$/,
    );
  });
});

describe('requiredCompilers', () => {
  it("names the project's own compilers, with their supported ranges, only when the run has SCSS or Less", () => {
    expect(requiredCompilers({ scss: false, less: false })).toEqual([]);
    expect(requiredCompilers({ scss: true, less: true })).toEqual([
      { language: 'scss', anyOf: [{ name: 'sass', range: '>=1.71.0 <2' }, { name: 'sass-embedded', range: '>=1.71.0 <2' }] },
      { language: 'less', anyOf: [{ name: 'less', range: '>=4.0.0 <5' }] },
    ]);
  });

  it('are not compat-pinned tools', async () => {
    const { tools } = await loadCompat();
    for (const name of ['sass', 'sass-embedded', 'less']) expect(Object.hasOwn(tools, name)).toBe(false);
  });

  it('judge a version against the range', () => {
    expect(compilerVersionIssue('sass', '1.106.1')).toBeNull();
    expect(compilerVersionIssue('sass', '1.71.0')).toBeNull();
    expect(compilerVersionIssue('sass', '1.70.0')).toBe("sass 1.70.0 is outside izzy-ds's supported range >=1.71.0 <2"); // NodePackageImporter came in 1.71.0
    expect(compilerVersionIssue('sass-embedded', '2.0.0')).toBe("sass-embedded 2.0.0 is outside izzy-ds's supported range >=1.71.0 <2");
    expect(compilerVersionIssue('less', '4.9.1')).toBeNull();
    expect(compilerVersionIssue('less', '5.0.0-beta.1')).toBe("less 5.0.0-beta.1 is outside izzy-ds's supported range >=4.0.0 <5");
  });
});

describe('installedVersion', () => {
  it('reads a root dev dependency', async () => {
    expect(await installedVersion(repoRoot, 'stylelint')).toBe('17.16.0');
  });
  it('is null for a missing package', async () => {
    expect(await installedVersion(repoRoot, 'no-such-pkg')).toBeNull();
  });
  it('refuses a name that climbs', async () => {
    expect(await installedVersion(repoRoot, '../x')).toBeNull();
  });
});

describe('findPackage with a bound', () => {
  it('stops at the bound root, and refuses a package.json the bound refuses, unread', async () => {
    // test inputs: a package above the repo, and one in it whose package.json is refused
    const outer = await realpath(await mkdtemp(path.join(tmpdir(), 'izzy-bound-')));
    try {
      const repo = path.join(outer, 'repo');
      await mkdir(path.join(outer, 'node_modules/above'), { recursive: true });
      await writeFile(path.join(outer, 'node_modules/above/package.json'), JSON.stringify({ name: 'above' }));
      await mkdir(path.join(repo, 'src'), { recursive: true });
      await mkdir(path.join(repo, 'node_modules/held'), { recursive: true });
      await writeFile(path.join(repo, 'node_modules/held/package.json'), JSON.stringify({ name: 'held' }));
      const from = path.join(repo, 'src');
      expect((await findPackage(from, 'above'))?.dir).toBe(path.join(outer, 'node_modules/above')); // unbounded
      expect(await findPackage(from, 'above', { root: repo, allowed: () => true })).toBeNull();
      const held = path.join(repo, 'node_modules/held/package.json');
      await expect(findPackage(from, 'held', { root: repo, allowed: (file) => file !== held })).rejects.toEqual(new PackageReadRefused(held));
    } finally {
      await rm(outer, { recursive: true, force: true });
    }
  });
});

describe('webToolVersions', () => {
  it('has one key per required tool, null where the lookup says so', async () => {
    const lookup = async (_dir: string, name: string) => (name === 'impeccable' ? null : '1.0.0');
    const v = await webToolVersions(repoRoot, lookup);
    expect(v.impeccable).toBeNull();
    expect(v.stylelint).toBe('1.0.0');
    // No .izzy-ds/config.json at the repo root, so packageDir is '.' and no need is on.
    const expected = requiredTools(await readWebProject(repoRoot, '.'), none);
    expect(Object.keys(v).sort()).toEqual([...expected].sort());
    expect(Object.hasOwn(v, 'impeccable')).toBe(true);
  });
});

describe('resolving from a project', () => {
  let dir: string;
  beforeEach(async () => { dir = await mkdtemp(path.join(tmpdir(), 'izzy-web-tools-')); });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });
  const pkg = async (name: string, json: object, files: Record<string, string> = {}) => {
    const d = path.join(dir, 'node_modules', name);
    await mkdir(d, { recursive: true });
    await writeFile(path.join(d, 'package.json'), JSON.stringify(json));
    for (const [f, body] of Object.entries(files)) {
      await mkdir(path.dirname(path.join(d, f)), { recursive: true });
      await writeFile(path.join(d, f), body);
    }
  };

  it('resolves a specifier to an absolute path', async () => {
    await pkg('demo', { name: 'demo', version: '1.2.3', main: 'index.js' }, { 'index.js': 'export default 1;' });
    expect(resolveFromProject(dir, 'demo')).toBe(await realpath(path.join(dir, 'node_modules/demo/index.js')));
  });

  it('throws ToolMissingError for a missing package', () => {
    expect(() => resolveFromProject(dir, 'no-such-pkg')).toThrow(ToolMissingError);
    try { resolveFromProject(dir, 'no-such-pkg'); } catch (e) { expect((e as ToolMissingError).tool).toBe('no-such-pkg'); }
  });

  it('imports from the project', async () => {
    await pkg('demo-esm', { name: 'demo-esm', version: '1.0.0', type: 'module', exports: { '.': { import: './i.js' } } },
      { 'i.js': 'export const answer = 42;' });
    const m = await importFromProject<{ answer: number }>(dir, 'demo-esm');
    expect(m.answer).toBe(42);
  });

  it('finds a bin from a string or object field and walks up', async () => {
    await pkg('one', { name: 'one', version: '1.0.0', bin: 'cli.js' }, { 'cli.js': '' });
    await pkg('@s/two', { name: '@s/two', version: '1.0.0', bin: { two: 'bin/two.js', other: 'o.js' } }, { 'bin/two.js': '' });
    const deep = path.join(dir, 'a/b');
    await mkdir(deep, { recursive: true });
    expect(await binOf(deep, 'one')).toBe(path.join(dir, 'node_modules/one/cli.js'));
    expect(await binOf(dir, '@s/two')).toBe(path.join(dir, 'node_modules/@s/two/bin/two.js'));
    expect(await binOf(dir, '@s/two', 'other')).toBe(path.join(dir, 'node_modules/@s/two/o.js'));
  });

  it('binOf throws ToolMissingError for a missing package or bin', async () => {
    await pkg('nobin', { name: 'nobin', version: '1.0.0' });
    await expect(binOf(dir, 'missing')).rejects.toBeInstanceOf(ToolMissingError);
    await expect(binOf(dir, 'nobin')).rejects.toBeInstanceOf(ToolMissingError);
  });
});
