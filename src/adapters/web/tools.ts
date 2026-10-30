import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ResolverFactory } from 'oxc-resolver';
import { ConfigError, loadConfig, type Config } from '../../core/config.js';
import { webOptionsSchema } from './options.js';
import { findPackage, installedVersion } from './packages.js';
import { classifyProject, fileKinds, readWebProject, type ProjectTraits } from './project.js';

export { installedVersion };

export class ToolMissingError extends Error {
  readonly tool: string;
  constructor(tool: string, message?: string) {
    super(message ?? `${tool} is not installed in the project. Install it, or run izzy-ds with the project's packages.`);
    this.name = 'ToolMissingError';
    this.tool = tool;
  }
}

// Caches the filesystem for the life of the process: a long-lived caller must create a new resolver after installs.
let resolver: ResolverFactory | undefined;

// Resolves `specifier` from the absolute `dir` (oxc-resolver; never createRequire().resolve).
export function resolveFromProject(dir: string, specifier: string): string {
  resolver ??= new ResolverFactory({ conditionNames: ['node', 'import'] });
  const result = resolver.sync(dir, specifier);
  if (result.error !== undefined || result.path === undefined) {
    throw new ToolMissingError(specifier, `cannot resolve ${specifier} from ${dir}${result.error ? `: ${result.error}` : ''}`);
  }
  return result.path;
}

export async function importFromProject<T = unknown>(dir: string, specifier: string): Promise<T> {
  return (await import(pathToFileURL(resolveFromProject(dir, specifier)).href)) as T;
}

// The absolute path of a package's bin, from its `bin` field. `bin` defaults to the unscoped package name.
export async function binOf(dir: string, pkg: string, bin?: string): Promise<string> {
  const found = await findPackage(dir, pkg);
  if (found === null) throw new ToolMissingError(pkg);
  const field = found.json.bin;
  let rel: string | undefined;
  if (typeof field === 'string') {
    if (bin === undefined || bin === pkg.split('/').pop()) rel = field;
  } else if (field !== null && typeof field === 'object') {
    const map = field as Record<string, unknown>;
    const key = bin ?? pkg.split('/').pop()!;
    const entry = Object.hasOwn(map, key) ? map[key] : undefined;
    if (typeof entry === 'string') rel = entry;
  }
  if (rel === undefined) throw new ToolMissingError(pkg, `${pkg} has no bin ${bin ?? pkg.split('/').pop()}`);
  return path.resolve(found.dir, rel);
}

export interface ToolNeeds {
  markup: boolean;
  scss: boolean;
  less: boolean;
  rendered: boolean;
  storybook: boolean;
}

const JSX_FRAMEWORKS = new Set(['react', 'preact', 'solid']);

// The npm packages (and compat entries) a check of this project drives. ESLint is the project's own choice, so the
// ESLint plugin packs are needed only where ESLint is installed.
export function requiredTools(t: ProjectTraits, needs: ToolNeeds): string[] {
  const tools = ['stylelint', 'stylelint-declaration-strict-value', 'impeccable'];
  if (needs.markup) tools.push('postcss-html');
  if (needs.scss) tools.push('postcss-scss');
  if (needs.less) tools.push('postcss-less');
  const eslint = t.eslintMajor;
  if (eslint !== null) {
    if (t.frameworks.some((f) => JSX_FRAMEWORKS.has(f))) tools.push(eslint >= 10 ? 'eslint-plugin-jsx-a11y-x' : 'eslint-plugin-jsx-a11y');
    if (t.i18nLibrary === 'lingui' && eslint >= 8 && eslint <= 10) tools.push('eslint-plugin-lingui');
    if (t.i18nLibrary === 'i18next' && eslint === 9) tools.push('eslint-plugin-i18next');
  }
  if (needs.rendered) {
    tools.push('@playwright/test');
    if (!needs.storybook) tools.push('@axe-core/playwright');
  }
  return tools;
}

// The project's own SCSS and Less compilers, which only the compiled check runs (Plan 4 Task 4). They are required only
// when a run has SCSS or Less (files or <style> blocks), checked against a supported range, and never pinned in
// compat.json: the project chooses its compiler version, so they stay out of requiredTools, whose every name compat
// pins.
export type CompilerName = 'sass' | 'sass-embedded' | 'less';
export interface CompilerRange {
  name: CompilerName;
  range: string;
}
const RANGES: Record<CompilerName, { min: [number, number, number]; belowMajor: number; range: string }> = {
  // Sass 1.71.0: the floor ruled when the compiled check passed NodePackageImporter (new in 1.71.0); its confining
  // importer now resolves pkg: itself, through the importer API that 1.71.0 has
  sass: { min: [1, 71, 0], belowMajor: 2, range: '>=1.71.0 <2' },
  'sass-embedded': { min: [1, 71, 0], belowMajor: 2, range: '>=1.71.0 <2' },
  less: { min: [4, 0, 0], belowMajor: 5, range: '>=4.0.0 <5' },
};
const range = (name: CompilerName): CompilerRange => ({ name, range: RANGES[name].range });

/** The compilers a run needs, each language with the ones that serve it (any one installed will do). */
export function requiredCompilers(needs: { scss: boolean; less: boolean }): { language: 'scss' | 'less'; anyOf: CompilerRange[] }[] {
  const out: { language: 'scss' | 'less'; anyOf: CompilerRange[] }[] = [];
  if (needs.scss) out.push({ language: 'scss', anyOf: [range('sass'), range('sass-embedded')] });
  if (needs.less) out.push({ language: 'less', anyOf: [range('less')] });
  return out;
}

/** Why an installed compiler version is unsupported, or null when it is in range. A pre-release counts as below its version. */
export function compilerVersionIssue(name: CompilerName, version: string): string | null {
  const { min, belowMajor, range: shown } = RANGES[name];
  const m = /^(\d+)\.(\d+)\.(\d+)(-.+)?$/.exec(version.trim());
  const v = m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
  const cmp = v === null ? -1 : v[0]! - min[0] || v[1]! - min[1] || v[2]! - min[2];
  const below = v === null || cmp < 0 || (cmp === 0 && m![4] !== undefined);
  const above = v !== null && v[0]! >= belowMajor;
  return below || above ? `${name} ${version} is outside izzy-ds's supported range ${shown}` : null;
}

// The installed version (null if absent) of every required tool.
export async function webToolVersions(
  root: string,
  lookup: typeof installedVersion = installedVersion,
): Promise<Record<string, string | null>> {
  let config: Config | null = null;
  try {
    config = await loadConfig(root);
  } catch (err) {
    if (!(err instanceof ConfigError && err.field === '(file)')) throw err;
  }
  const packageDir = config?.packageDir ?? '.';
  const web = config?.platforms.web;
  let project;
  try {
    project = await readWebProject(root, packageDir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    project = { ...classifyProject({}, {}), root, dir: path.resolve(root, packageDir) };
  }
  const kinds = await fileKinds(root, web?.source ?? []);
  const options = webOptionsSchema.parse(web?.options ?? {});
  const needs: ToolNeeds = {
    markup: kinds.markup.length > 0,
    scss: kinds.css.some((f) => f.endsWith('.scss')),
    less: kinds.css.some((f) => f.endsWith('.less')),
    rendered: options.rendered !== null,
    storybook: options.rendered?.gallery.kind === 'storybook',
  };
  const versions: Record<string, string | null> = {};
  for (const name of requiredTools(project, needs)) versions[name] = await lookup(project.dir, name);
  return versions;
}
