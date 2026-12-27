import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { gapsOnce, listingGap, walkRepo, type RepoGap } from '../../core/glob.js';
import { OUTPUT_DIR } from '../../core/layout.js';
import { projectFileGap } from '../project-files.js';
import { readTextSafe, resolveInside } from '../../core/safe-fs.js';
import { installedVersion, projectBound } from './packages.js';
import { byCodePoint } from '../../core/order.js';

export type WebFramework = 'astro' | 'react' | 'preact' | 'solid' | 'vue' | 'svelte';
export interface PackageJson {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}
export interface ProjectTraits {
  frameworks: WebFramework[];
  tailwind4: boolean;
  tailwindListed: boolean; // tailwindcss in package.json dependencies or devDependencies (Task 22)
  storybook: { major: number; a11y: boolean; vitest: boolean } | null;
  eslintMajor: number | null;
  i18nLibrary: 'lingui' | 'i18next' | null;
  cssInJs: string[];
  tsxParser: 'typescript-eslint' | '@typescript-eslint/parser' | null;
}
export interface WebProject extends ProjectTraits {
  root: string; // absolute
  dir: string; // absolute
  classHelpers?: readonly string[]; // platforms.web.options.classHelpers: the project's own class helpers (Task 22)
}

export const CSS_IN_JS: readonly string[] = [
  'styled-components', '@emotion/react', '@emotion/styled', '@emotion/css', '@stitches/react', '@linaria/core',
  '@linaria/react', 'goober', 'styled-jsx', '@vanilla-extract/css', '@pandacss/dev',
];

// The dependency name that marks each framework, in the order `frameworks` lists them.
const FRAMEWORK_PACKAGES: readonly [WebFramework, string][] = [
  ['astro', 'astro'], ['react', 'react'], ['preact', 'preact'], ['solid', 'solid-js'], ['vue', 'vue'], ['svelte', 'svelte'],
];
// Packages whose installed version `readWebProject` looks up for `classifyProject`.
const INSTALLED_PROBES = [
  'tailwindcss', 'storybook', '@storybook/addon-a11y', '@storybook/addon-vitest', 'eslint', 'typescript-eslint',
  '@typescript-eslint/parser', '@lingui/core', 'i18next',
];

const majorOf = (version: string | null | undefined): number | null => {
  const m = /^\d+/.exec(version ?? '');
  return m ? Number(m[0]) : null;
};

export function classifyProject(pkg: PackageJson, installed: Record<string, string | null>): ProjectTraits {
  const listed = (name: string) =>
    Object.hasOwn(pkg.dependencies ?? {}, name) || Object.hasOwn(pkg.devDependencies ?? {}, name);
  const version = (name: string) => (Object.hasOwn(installed, name) ? installed[name] ?? null : null);
  const has = (name: string) => listed(name) || version(name) !== null;

  const storybookMajor = majorOf(version('storybook'));
  return {
    frameworks: FRAMEWORK_PACKAGES.filter(([, dep]) => has(dep)).map(([fw]) => fw),
    tailwind4: majorOf(version('tailwindcss')) === 4,
    tailwindListed: listed('tailwindcss'),
    storybook: storybookMajor === null ? null : {
      major: storybookMajor,
      a11y: version('@storybook/addon-a11y') !== null,
      vitest: version('@storybook/addon-vitest') !== null,
    },
    eslintMajor: majorOf(version('eslint')),
    i18nLibrary: has('@lingui/core') ? 'lingui' : has('i18next') ? 'i18next' : null,
    cssInJs: CSS_IN_JS.filter(has).sort(),
    tsxParser: version('typescript-eslint') !== null ? 'typescript-eslint'
      : version('@typescript-eslint/parser') !== null ? '@typescript-eslint/parser' : null,
  };
}

async function readPackageJson(root: string, rel: string): Promise<PackageJson> {
  const parsed: unknown = JSON.parse(await readTextSafe(root, rel));
  return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as PackageJson) : {};
}

/**
 * The project in `packageDir` of the izzy-ds root `root`. Its packages are looked up bounded by `root` itself, not by
 * the nearest .izzy-ds/config.json: on a first scaffold that file is only planned, and a package hoisted to the root
 * is still the project's own (issue #31).
 */
export async function readWebProject(root: string, packageDir: string): Promise<WebProject> {
  const dir = await resolveInside(root, packageDir);
  const pkg = await readPackageJson(root, path.posix.join(packageDir, 'package.json'));
  const bound = projectBound(dir, root);
  const installed: Record<string, string | null> = {};
  for (const name of INSTALLED_PROBES) installed[name] = await installedVersion(dir, name, bound);
  return { ...classifyProject(pkg, installed), root, dir };
}

// Build output, caches and generated folders: not the project's own source. APP_BUILD is an app's own build folder;
// OUTPUT_DIR is izzy-ds's generated token output. The adoption scan prunes a path with one of these as any segment during its
// walk, at every depth, dot entries under it included (node_modules is skipped by walkRepo itself); a package.json in one that
// can't be read is no gap of looking for a project.
const APP_BUILD = 'dist';
export const GENERATED_DIRS: readonly string[] = [
  '.git', APP_BUILD, 'build', '.astro', '.next', '.svelte-kit', '.output', '.vercel', '.netlify', 'coverage', '.izzy-ds', OUTPUT_DIR,
  'storybook-static',
];
const SKIP_DIRS = new Set(['node_modules', APP_BUILD, '.git']);

/**
 * `dirs`: repo-relative POSIX directories (`.` for the root) to depth 2 whose package.json lists a web framework. `gaps`:
 * the folders it could not look in and each package.json it could not read. It lists folders itself: walkRepo has no
 * depth limit, so it would read the whole tree.
 */
export async function findWebPackageDirs(root: string): Promise<{ dirs: string[]; gaps: RepoGap[] }> {
  const found: string[] = [];
  const gaps: RepoGap[] = [];
  const visit = async (rel: string, depth: number): Promise<void> => {
    const abs = rel === '.' ? root : path.join(root, rel);
    let pkg: PackageJson | null = null;
    try {
      pkg = await readPackageJson(root, rel === '.' ? 'package.json' : `${rel}/package.json`);
    } catch (err) {
      // no package.json, or not JSON: not a web package; but a folder at the last depth is only ever read, never listed
      const gap = await projectFileGap(root, rel === '.' ? 'package.json' : `${rel}/package.json`, err, { generated: GENERATED_DIRS });
      if (gap !== null) gaps.push(gap);
    }
    if (pkg !== null && classifyProject(pkg, {}).frameworks.length > 0) found.push(rel);
    if (depth === 2) return;
    let entries;
    try {
      entries = await readdir(abs, { withFileTypes: true });
    } catch (err) {
      const gap = await listingGap(root, rel, err);
      if (gap === null) throw err;
      gaps.push(gap);
      return;
    }
    for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      if (!e.isDirectory() || SKIP_DIRS.has(e.name)) continue; // a symlink is not a directory here
      await visit(rel === '.' ? e.name : `${rel}/${e.name}`, depth + 1);
    }
  };
  await visit('.', 0);
  return { dirs: found.sort(), gaps: gapsOnce(gaps) };
}

export interface FileKinds {
  css: string[];
  markup: string[];
  scripts: string[];
}
/**
 * Stylesheet, markup and script file extensions (lowercase, with the dot): the one definition every web module uses.
 * `.pcss` and `.postcss` are plain CSS for postcss; `.htm` and `.xhtml` are HTML; `.mjs`, `.cjs`, `.mts` and `.cts` are
 * scripts.
 */
export const CSS_EXT: ReadonlySet<string> = new Set(['.css', '.pcss', '.postcss', '.scss', '.less']);
export const MARKUP_EXT: ReadonlySet<string> = new Set(['.astro', '.vue', '.svelte', '.html', '.htm', '.xhtml']);
export const HTML_EXT: ReadonlySet<string> = new Set(['.html', '.htm', '.xhtml']);
export const SCRIPT_EXT: ReadonlySet<string> = new Set(['.jsx', '.tsx', '.js', '.mjs', '.cjs', '.ts', '.mts', '.cts']);
/** Source files izzy-ds can't check: indented Sass, Stylus, SugarSS and MDX. Each is reported, never skipped. */
export const UNSUPPORTED_EXT: ReadonlySet<string> = new Set(['.sass', '.styl', '.sss', '.mdx']);

const KINDS = { css: CSS_EXT, markup: MARKUP_EXT, scripts: SCRIPT_EXT, unsupported: UNSUPPORTED_EXT } as const;
/** The endings of the files kindsOf gives a kind. */
export const SOURCE_ENDINGS: readonly string[] = Object.values(KINDS).flatMap((exts) => [...exts]);

/** Files by kind (KINDS), each list sorted by code point; anything else is left out. */
export function kindsOf(files: readonly string[]): FileKinds & { unsupported: string[] } {
  const kinds = { css: [] as string[], markup: [] as string[], scripts: [] as string[], unsupported: [] as string[] };
  for (const file of files) {
    const ext = path.posix.extname(file).toLowerCase();
    for (const kind of Object.keys(KINDS) as (keyof typeof KINDS)[]) if (KINDS[kind].has(ext)) kinds[kind].push(file);
  }
  for (const list of Object.values(kinds)) list.sort(byCodePoint);
  return kinds;
}

export async function fileKinds(root: string, globs: string[]): Promise<FileKinds> {
  // gaps: only which tools the project needs is read from these; the source stage walks the same globs and names each gap.
  // Where a tool is missing or not the pinned one the source stage does not run: the run fails with that error, and the
  // next one that gets to the source stage names the gap (review 1 of #255, finding 12)
  const { files } = await walkRepo(root, globs);
  const { css, markup, scripts } = kindsOf(files);
  return { css, markup, scripts };
}
