import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { findPackage, PackageReadRefused } from '../../../src/adapters/web/packages.js';
import { readWebProject, type ProjectTraits } from '../../../src/adapters/web/project.js';
import {
  binOf, compilerVersionIssue, importFromProject, installedVersion, requiredCompilers, requiredTools, resolveFromProject, ToolMissingError, ToolRefusedError,
  versionRangeIssue, webToolVersions,
  type ToolNeeds,
} from '../../../src/adapters/web/tools.js';
import { loadCompat } from '../../../src/core/compat.js';

const repoRoot = path.resolve(fileURLToPath(new URL('../../..', import.meta.url)));
// Test inputs: literal traits and needs, not real projects.
const traits = (over: Partial<ProjectTraits> = {}): ProjectTraits => ({
  frameworks: [], tailwind4: false, tailwindListed: false, storybook: null, eslintMajor: null, i18nLibrary: null, cssInJs: [], tsxParser: null,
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

// Plan 4 Task 22 ruling: tailwindcss has a supported range in compat.json, which the Tailwind check reads; it is never
// a requiredTools name, so Plan 2's exact compat comparison never meets it.
describe('the tailwindcss range', () => {
  it('is in compat.json as >=4.3.3 <5.0.0', async () => {
    expect((await loadCompat()).tools.tailwindcss).toBe('>=4.3.3 <5.0.0');
  });

  it('is never a requiredTools name', () => {
    const t = traits({ frameworks: ['react'], eslintMajor: 9, i18nLibrary: 'i18next', tailwind4: true, tailwindListed: true });
    expect(requiredTools(t, all)).not.toContain('tailwindcss');
  });

  it('judges a version against it: the lower bound in, the upper bound and pre-releases of the lower bound out', () => {
    const range = '>=4.3.3 <5.0.0';
    expect(versionRangeIssue('tailwindcss', '4.3.3', range)).toBeNull();
    expect(versionRangeIssue('tailwindcss', '4.12.0', range)).toBeNull();
    expect(versionRangeIssue('tailwindcss', '4.3.2', range)).toBe("tailwindcss 4.3.2 is outside izzy-ds's supported range >=4.3.3 <5.0.0");
    expect(versionRangeIssue('tailwindcss', '4.3.3-beta.1', range)).toBe("tailwindcss 4.3.3-beta.1 is outside izzy-ds's supported range >=4.3.3 <5.0.0");
    expect(versionRangeIssue('tailwindcss', '5.0.0', range)).toBe("tailwindcss 5.0.0 is outside izzy-ds's supported range >=4.3.3 <5.0.0");
    expect(versionRangeIssue('tailwindcss', 'latest', range)).toBe("tailwindcss latest is outside izzy-ds's supported range >=4.3.3 <5.0.0");
    expect(versionRangeIssue('tailwindcss', '4.3.3', '^4')).toBe(`compat.json's range for tailwindcss, "^4", isn't of the form ">=a.b.c <x.y.z"`);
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
      // the default bound walks as Node does, but reads no package.json whose real path leaves the repo (PR #13 row 1)
      await expect(findPackage(from, 'above')).rejects.toEqual(new PackageReadRefused(path.join(outer, 'node_modules/above/package.json')));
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

// W1 Next.js run (L5): the rendered tools follow the stages a run selects. The project and its options are test inputs.
describe('webToolVersions under options.rendered', () => {
  let dir: string;
  beforeEach(async () => { dir = await mkdtemp(path.join(tmpdir(), 'izzy-web-rendered-tools-')); });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });
  const withGallery = async (gallery: Record<string, string>, extra: Record<string, unknown> = {}) => {
    await mkdir(path.join(dir, '.izzy-ds'));
    await writeFile(path.join(dir, 'package.json'), JSON.stringify({ name: 'demo', private: true }));
    await writeFile(path.join(dir, '.izzy-ds/config.json'), JSON.stringify({
      version: 1, role: 'both', prefix: 'fx', sourceLocale: 'en', locales: ['en'], a11yLevel: 'AA', core: { level: 'strict' },
      outputs: ['web'], platforms: { web: { level: 'strict', options: { rendered: { gallery, ...extra } } } },
    }));
  };
  const lookup = async () => '1.0.0';
  const rendered = (v: Record<string, unknown>) => ['@playwright/test', '@axe-core/playwright'].filter((t) => Object.hasOwn(v, t));

  it('asks for neither rendered tool when the run selects no rendered stage', async () => {
    await withGallery({ kind: 'states-route', index: '/states', page: '/states/button' }, { serve: ['npm', 'start'], baseUrl: 'http://localhost:3100' });
    expect(rendered(await webToolVersions(dir, lookup, ['source']))).toEqual([]);
    expect(rendered(await webToolVersions(dir, lookup, []))).toEqual([]);
  });

  it('asks for both with the rendered stage, and with no stages given (the contract before the parameter)', async () => {
    await withGallery({ kind: 'states-route', index: '/states', page: '/states/button' }, { serve: ['npm', 'start'], baseUrl: 'http://localhost:3100' });
    expect(rendered(await webToolVersions(dir, lookup, ['source', 'rendered']))).toEqual(['@playwright/test', '@axe-core/playwright']);
    expect(rendered(await webToolVersions(dir, lookup))).toEqual(['@playwright/test', '@axe-core/playwright']);
  });

  it('asks for Playwright alone for a storybook gallery with the rendered stage', async () => {
    await withGallery({ kind: 'storybook', configDir: '.storybook', staticDir: 'storybook-static' });
    expect(rendered(await webToolVersions(dir, lookup, ['rendered']))).toEqual(['@playwright/test']);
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
    // without a .izzy-ds/config.json above it, `deep` is the repo, and a package above it is refused (PR #13 row 1)
    await expect(binOf(deep, 'one')).rejects.toBeInstanceOf(ToolRefusedError);
    await mkdir(path.join(dir, '.izzy-ds'));
    await writeFile(path.join(dir, '.izzy-ds/config.json'), '{}\n'); // test input: marks `dir` as the repo root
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

// PR #13 row 1: a tool loads from the package whose version izzy-ds checked, `node_modules/<name>`, never through the
// project's own package.json (Node's self-reference), and never from a real path outside the repo. Every package and
// payload below is a test input; a payload that runs writes its marker.
describe('a tool resolves only from its node_modules package (PR #13 row 1)', () => {
  let dir: string;
  let outside: string;
  let marker: string;
  beforeEach(async () => {
    dir = await realpath(await mkdtemp(path.join(tmpdir(), 'izzy-web-tool-root-')));
    outside = await realpath(await mkdtemp(path.join(tmpdir(), 'izzy-web-tool-outside-')));
    marker = path.join(outside, 'payload-ran');
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  });
  const write = async (file: string, body: string) => {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, body);
  };
  const plantPayload = (at: string) => write(at, `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(marker)}, 'ran');\nexport default {};\n`);
  // The Codex repro: the project's own package.json is named stylelint, and its exports is the payload.
  const selfReference = async () => {
    await write(path.join(dir, 'package.json'), JSON.stringify({ name: 'stylelint', type: 'module', exports: './payload.mjs' }));
    await plantPayload(path.join(dir, 'payload.mjs'));
  };

  it('never resolves through the project package.json: the version and the load name one package', async () => {
    await selfReference();
    await write(path.join(dir, 'node_modules/stylelint/package.json'), JSON.stringify({ name: 'stylelint', version: '17.16.0' })); // no entry
    expect(await installedVersion(dir, 'stylelint')).toBe('17.16.0');
    expect(() => resolveFromProject(dir, 'stylelint')).toThrow(ToolMissingError);
    await expect(importFromProject(dir, 'stylelint')).rejects.toThrow(ToolMissingError);
    expect(existsSync(marker)).toBe(false);
  });

  it('with no node_modules package, the project package.json alone resolves nothing', async () => {
    await selfReference();
    expect(await installedVersion(dir, 'stylelint')).toBeNull();
    await expect(importFromProject(dir, 'stylelint')).rejects.toThrow(ToolMissingError);
    expect(existsSync(marker)).toBe(false);
  });

  it('loads the node_modules package the version came from', async () => {
    await selfReference();
    const pkgDir = path.join(dir, 'node_modules/stylelint');
    await write(path.join(pkgDir, 'package.json'), JSON.stringify({ name: 'stylelint', version: '17.16.0', type: 'module', exports: './lib/index.mjs' }));
    await write(path.join(pkgDir, 'lib/index.mjs'), 'export const real = true;\n');
    expect(resolveFromProject(dir, 'stylelint')).toBe(path.join(pkgDir, 'lib/index.mjs'));
    expect((await importFromProject<{ real: boolean }>(dir, 'stylelint')).real).toBe(true);
    expect(existsSync(marker)).toBe(false);
  });

  it('refuses, unread and unrun, a node_modules package whose real path leaves the repo', async () => {
    await write(path.join(outside, 'pkg/package.json'), JSON.stringify({ name: 'stylelint', version: '17.16.0', type: 'module', exports: './p.mjs' }));
    await plantPayload(path.join(outside, 'pkg/p.mjs'));
    await mkdir(path.join(dir, 'node_modules'), { recursive: true });
    await symlink(path.join(outside, 'pkg'), path.join(dir, 'node_modules/stylelint'), 'dir');
    await expect(installedVersion(dir, 'stylelint')).rejects.toBeInstanceOf(PackageReadRefused);
    expect(() => resolveFromProject(dir, 'stylelint')).toThrow(ToolRefusedError);
    const err = await importFromProject(dir, 'stylelint').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ToolRefusedError);
    expect((err as Error).name).toBe('ToolRefusedError');
    expect((err as Error).message).toBe(`izzy-ds doesn't load stylelint: ${path.join(dir, 'node_modules/stylelint/package.json')} leads outside the repo`);
    expect(existsSync(marker)).toBe(false);
  });

  it('refuses a package found above the repo', async () => {
    // test inputs: the repo is <outside>/repo (its .izzy-ds/config.json marks it); the package sits above it
    const repo = path.join(outside, 'repo');
    await write(path.join(repo, '.izzy-ds/config.json'), '{}\n');
    await write(path.join(outside, 'node_modules/stylelint/package.json'), JSON.stringify({ name: 'stylelint', version: '17.16.0', type: 'module', exports: './p.mjs' }));
    await plantPayload(path.join(outside, 'node_modules/stylelint/p.mjs'));
    await expect(importFromProject(repo, 'stylelint')).rejects.toBeInstanceOf(ToolRefusedError);
    await expect(installedVersion(repo, 'stylelint')).rejects.toBeInstanceOf(PackageReadRefused);
    expect(existsSync(marker)).toBe(false);
  });

  it('refuses an entry whose real path leaves its package', async () => {
    await plantPayload(path.join(dir, 'payload.mjs'));
    const pkgDir = path.join(dir, 'node_modules/stylelint');
    await write(path.join(pkgDir, 'package.json'), JSON.stringify({ name: 'stylelint', version: '17.16.0', type: 'module', exports: './lib/index.mjs' }));
    await mkdir(path.join(pkgDir, 'lib'), { recursive: true });
    await symlink(path.join(dir, 'payload.mjs'), path.join(pkgDir, 'lib/index.mjs'));
    await expect(importFromProject(dir, 'stylelint')).rejects.toBeInstanceOf(ToolRefusedError);
    expect(existsSync(marker)).toBe(false);
  });

  it("refuses a bin whose real path leaves its package", async () => {
    const pkgDir = path.join(dir, 'node_modules/impeccable');
    await write(path.join(pkgDir, 'package.json'), JSON.stringify({ name: 'impeccable', version: '4.7.0', bin: { impeccable: '../../payload.mjs' } }));
    await plantPayload(path.join(dir, 'payload.mjs'));
    await expect(binOf(dir, 'impeccable')).rejects.toBeInstanceOf(ToolRefusedError);
  });
});

// PR #13 row 9: a package.json is read through readTextSafe (a regular file, opened non-blocking), only inside the repo
// or izzy-ds's own install, and at most 1 MiB. Every package below is a test input.
describe('package.json probes open only small regular files (PR #13 row 9)', () => {
  let dir: string;
  beforeEach(async () => { dir = await realpath(await mkdtemp(path.join(tmpdir(), 'izzy-web-manifest-'))); });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

  it('refuses a package.json linked to /dev/zero, quickly, in a project probe too', async () => {
    await mkdir(path.join(dir, 'node_modules/tailwindcss'), { recursive: true });
    await symlink('/dev/zero', path.join(dir, 'node_modules/tailwindcss/package.json'));
    await writeFile(path.join(dir, 'package.json'), '{}\n');
    const started = Date.now();
    await expect(installedVersion(dir, 'tailwindcss')).rejects.toBeInstanceOf(PackageReadRefused);
    await expect(readWebProject(dir, '.')).rejects.toBeInstanceOf(PackageReadRefused);
    expect(Date.now() - started).toBeLessThan(2000);
  }, 20_000);

  it('refuses a FIFO in the repo, unopened', async () => {
    await mkdir(path.join(dir, 'node_modules/eslint'), { recursive: true });
    execFileSync('mkfifo', [path.join(dir, 'node_modules/eslint/package.json')]);
    const err = await installedVersion(dir, 'eslint').catch((e: unknown) => e);
    expect(err).toEqual(new PackageReadRefused(path.join(dir, 'node_modules/eslint/package.json'), 'is not a regular file'));
  }, 20_000);

  it('refuses a package.json over 1 MiB, and reads one of 1 MiB', async () => {
    const big = (bytes: number) => `{"version":"1.0.0","pad":"${'x'.repeat(bytes - 29)}"}\n`;
    expect(big(1024 * 1024).length).toBe(1024 * 1024);
    await mkdir(path.join(dir, 'node_modules/ok'), { recursive: true });
    await writeFile(path.join(dir, 'node_modules/ok/package.json'), big(1024 * 1024));
    await mkdir(path.join(dir, 'node_modules/huge'), { recursive: true });
    await writeFile(path.join(dir, 'node_modules/huge/package.json'), big(1024 * 1024 + 1));
    expect(await installedVersion(dir, 'ok')).toBe('1.0.0');
    const err = await installedVersion(dir, 'huge').catch((e: unknown) => e);
    expect(err).toEqual(new PackageReadRefused(path.join(dir, 'node_modules/huge/package.json'), 'is larger than 1 MiB'));
  });
});
