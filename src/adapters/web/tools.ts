import { realpathSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ResolverFactory } from 'oxc-resolver';
import { ConfigError, FILE_FIELD, loadConfig, type Config } from '../../core/config.js';
import type { Stage } from '../../core/types.js';
import { webOptionsSchema } from './options.js';
import { GitError } from '../../check/git.js';
import { ToolRefusals } from '../../check/tool-refusals.js';
import {
  assertTrustedExecutable, boundaryRefusal, findPackage, installedVersion, locatePackage, PackageCommitted, PackageReadRefused, PackageUncheckable, projectBound, repoOf,
  resetPackageChecks,
  trustBoundary, type TrustBoundary,
} from './packages.js';
import { guarded } from './tool-guard.js';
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

/**
 * A tool izzy-ds found but won't load or read: its package.json or its entry leads outside the repo (PR #13 row 1), or
 * its package.json isn't a small regular file (row 9). A ToolMissingError, so every caller that can do without a
 * missing tool does without this one too, with this message.
 */
export class ToolRefusedError extends ToolMissingError {
  // the refused file (repo-relative) and why, when the module hook refused a load (PR #14 re-review 3: they cross the
  // compile child's channel as structured fields)
  readonly file: string | undefined;
  readonly reason: string | undefined;
  constructor(tool: string, message: string, detail: { file?: string; reason?: string } = {}) {
    super(tool, message);
    this.name = 'ToolRefusedError';
    this.file = detail.file;
    this.reason = detail.reason;
  }
}

const within = (dir: string, file: string) => {
  const rel = path.relative(dir, file);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
};
// A committed package's refusal is its own sentence, with the way out (packages.ts committedRefusal).
const refusedRead = (tool: string, err: PackageReadRefused) =>
  err instanceof PackageCommitted
    ? new ToolRefusedError(tool, err.message)
    : new ToolRefusedError(tool, `izzy-ds doesn't load ${tool}: ${err.file} ${err.reason ?? 'leads outside the repo'}`);
const nameOf = (specifier: string) => specifier.split('/').slice(0, specifier.startsWith('@') ? 2 : 1).join('/');

// The package directory `specifier` loads from (packages.ts `locatePackage`: node_modules only, never the project's
// own package.json, read only in the repo or izzy-ds's install); `installedVersion` reads the same package.
function toolDir(dir: string, specifier: string, root: string): string {
  let found;
  try {
    found = locatePackage(dir, nameOf(specifier), projectBound(dir, root));
  } catch (err) {
    if (err instanceof PackageReadRefused) throw refusedRead(specifier, err);
    throw err;
  }
  if (found === null) throw new ToolMissingError(specifier, `cannot resolve ${specifier} from ${dir}`);
  return found.dir;
}

// One resolver per node_modules directory, which is its only module directory. Each caches the filesystem for the
// life of the process: a long-lived caller must start a new process after installs.
const resolvers = new Map<string, ResolverFactory>();

/**
 * Resolves `specifier` (a package, or a package subpath) from the absolute `dir`, with oxc-resolver (never
 * createRequire().resolve), inside the one package `locatePackage` finds: resolved from that package's own directory,
 * whose package.json is its nearest, with its node_modules directory as the only one searched. The file must lie in
 * the package by real path (not in its own node_modules), so what loads is what `installedVersion` read.
 */
export function resolveFromProject(dir: string, specifier: string, root: string = repoOf(dir)): string {
  const pkgDir = toolDir(dir, specifier, root);
  const modules = path.dirname(nameOf(specifier).includes('/') ? path.dirname(pkgDir) : pkgDir);
  let resolver = resolvers.get(modules);
  if (resolver === undefined) {
    resolver = new ResolverFactory({ conditionNames: ['node', 'import'], modules: [modules] });
    resolvers.set(modules, resolver);
  }
  const result = resolver.sync(pkgDir, specifier);
  if (result.error !== undefined || result.path === undefined) {
    throw new ToolMissingError(specifier, `cannot resolve ${specifier} from ${dir}${result.error ? `: ${result.error}` : ''}`);
  }
  const realPkg = realpathSync.native(pkgDir);
  const real = realpathSync.native(result.path);
  if (!within(realPkg, real) || within(path.join(realPkg, 'node_modules'), real)) {
    throw new ToolRefusedError(specifier, `izzy-ds doesn't load ${specifier}: its entry leads outside its package ${pkgDir}`);
  }
  // the trust boundary (tool-guard.ts, packages.ts boundaryRefusal): inside the repo's work tree, only code under
  // node_modules runs as a tool, so a node_modules link to a workspace folder (`node_modules/stylelint` →
  // `tools/stylelint`) is refused here already
  let boundary: TrustBoundary;
  try {
    boundary = trustBoundary(root);
  } catch (err) {
    if (err instanceof GitError) throw new ToolRefusedError(specifier, `izzy-ds doesn't load ${specifier}: the repo can't be checked against git: ${err.message}`);
    throw err;
  }
  if (boundaryRefusal(boundary, real) === 'not-installed') {
    const rel = path.relative(boundary.top, real).split(path.sep).join('/');
    throw new ToolRefusedError(specifier, `izzy-ds doesn't load ${specifier}: it resolves to ${rel}, and inside the repo only installed code under node_modules runs as a tool`);
  }
  return result.path;
}

/**
 * Imports `specifier` (resolveFromProject) under the trust-boundary hook (tool-guard.ts), so everything its load pulls
 * in is checked: a repo file outside node_modules, or one git tracks under it, rejects the import with a
 * ToolRefusedError naming the file and its importer. git failing to answer in a work tree refuses the load too.
 */
export async function importFromProject<T = unknown>(dir: string, specifier: string, root: string = repoOf(dir)): Promise<T> {
  const entry = resolveFromProject(dir, specifier, root);
  try {
    return await guarded(root, async () => (await import(pathToFileURL(entry).href)) as T);
  } catch (err) {
    if (err instanceof GitError) throw new ToolRefusedError(specifier, `izzy-ds doesn't load ${specifier}: the repo can't be checked against git: ${err.message}`);
    throw err;
  }
}

/**
 * A tool's package as izzy-ds loads it: its directory and version (null when its package.json names none); null when
 * it isn't installed. ToolRefusedError when its package.json may not be read.
 */
export async function toolPackage(dir: string, name: string, root: string = repoOf(dir)): Promise<{ dir: string; version: string | null } | null> {
  let found;
  try {
    found = await findPackage(dir, name, projectBound(dir, root));
  } catch (err) {
    if (err instanceof PackageReadRefused) throw refusedRead(name, err);
    throw err;
  }
  return found === null ? null : { dir: found.dir, version: typeof found.json.version === 'string' ? found.json.version : null };
}

// The absolute path of a package's bin, from its `bin` field. `bin` defaults to the unscoped package name. It must lie
// in the package by real path.
export async function binOf(dir: string, pkg: string, bin?: string, root: string = repoOf(dir)): Promise<string> {
  let found;
  try {
    found = await findPackage(dir, pkg, projectBound(dir, root));
  } catch (err) {
    if (err instanceof PackageReadRefused) throw refusedRead(pkg, err);
    throw err;
  }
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
  const file = path.resolve(found.dir, rel);
  let real: string | null;
  try {
    real = realpathSync.native(file);
  } catch {
    real = null; // missing: running it fails, and names it
  }
  if (real === null ? !within(found.dir, file) : !within(realpathSync.native(found.dir), real)) {
    throw new ToolRefusedError(pkg, `izzy-ds doesn't run ${pkg}: its bin leads outside its package ${found.dir}`);
  }
  // a bin is spawned, outside the module hook: the same trust boundary, for the executable (packages.ts)
  try {
    assertTrustedExecutable(file, found.dir, root);
  } catch (err) {
    if (err instanceof PackageCommitted) throw new ToolRefusedError(pkg, `izzy-ds won't run ${pkg}: ${err.refusal}`);
    if (err instanceof PackageReadRefused) throw new ToolRefusedError(pkg, `izzy-ds doesn't run ${pkg}: its bin ${err.reason ?? 'leads outside the repo'}`);
    throw err;
  }
  return file;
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

/**
 * Why `version` of `name` is outside `range` (`>=a.b.c <x.y.z`, as compat.json gives tailwindcss's), or null when it is
 * inside. A pre-release counts as below its version; a range izzy-ds can't read is an issue too, never a pass.
 */
export function versionRangeIssue(name: string, version: string, range: string): string | null {
  const r = /^>=(\d+)\.(\d+)\.(\d+) <(\d+)\.(\d+)\.(\d+)$/.exec(range.trim());
  if (r === null) return `compat.json's range for ${name}, "${range}", isn't of the form ">=a.b.c <x.y.z"`;
  const m = /^(\d+)\.(\d+)\.(\d+)(-.+)?$/.exec(version.trim());
  const outside = `${name} ${version} is outside izzy-ds's supported range ${range}`;
  if (m === null) return outside;
  const v = [Number(m[1]), Number(m[2]), Number(m[3])];
  const cmp = (a: number[], b: number[]) => a[0]! - b[0]! || a[1]! - b[1]! || a[2]! - b[2]!;
  const low = cmp(v, [Number(r[1]), Number(r[2]), Number(r[3])]);
  const high = cmp(v, [Number(r[4]), Number(r[5]), Number(r[6])]);
  if (low < 0 || (low === 0 && m[4] !== undefined) || high >= 0) return outside;
  return null;
}

// The installed version (null if absent) of every required tool. The rendered tools are required only when `stages`
// selects the rendered stage, or when no stages are given (Adapter.toolVersions).
export async function webToolVersions(
  root: string,
  lookup: typeof installedVersion = installedVersion,
  stages?: readonly Stage[],
): Promise<Record<string, string | null>> {
  // A check run compares its tools first, so the git verdicts of the tool lookups start afresh here: one per run.
  // A GitRefusedError thrown below becomes the platform's one compat error unit (its stages don't run).
  resetPackageChecks();
  let config: Config | null = null;
  try {
    config = await loadConfig(root);
  } catch (err) {
    if (!(err instanceof ConfigError && err.field === FILE_FIELD)) throw err;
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
    rendered: options.rendered !== null && (stages === undefined || stages.includes('rendered')),
    storybook: options.rendered?.gallery.kind === 'storybook',
  };
  // A refusal of one tool is that tool's compat error (ToolRefusals); git failing to list the repo refuses every tool
  // alike and is the platform's one error, as git refusing the repo (GitRefusedError) is.
  const versions: Record<string, string | null> = {};
  const refusals = new Map<string, string>();
  for (const name of requiredTools(project, needs)) {
    try {
      // the bound classification read the project with: the command's root, not the nearest config (PR #47 review W13)
      versions[name] = await lookup(project.dir, name, projectBound(project.dir, root));
    } catch (err) {
      if (err instanceof PackageUncheckable) throw new Error(`izzy-ds can't check the web tools against git: ${err.gitMessage}`, { cause: err });
      if (!(err instanceof PackageReadRefused)) throw err;
      refusals.set(name, refusedRead(name, err).message);
    }
  }
  if (refusals.size > 0) throw new ToolRefusals(versions, refusals);
  return versions;
}
