// The web source set and the run-wide value scope (Plan 4 Task 9): which files the source stage checks, and what every
// check of them shares (the registry index with the Tailwind theme names, feeds, preprocessor variables, functions).
import path from 'node:path';
import type { AdapterContext } from '../../../core/adapter.js';
import { expandRepoGlobs } from '../../../core/glob.js';
import { homeLayout } from '../../../core/layout.js';
import { indexRegistry, type RegistryToken } from '../../../core/registry.js';
import { readTextSafe, resolveInside } from '../../../core/safe-fs.js';
import type { WebOptions } from '../options.js';
import { classifyProject, fileKinds, readWebProject, type FileKinds, type WebProject } from '../project.js';
import { readTailwindMap } from '../tokens/output.js';
import { collectScope } from './feeds.js';
import type { ValueScope } from './value-check.js';

/** The source set by kind, plus the stylesheets izzy-ds can't check (`.sass`, `.styl`), which are reported, never skipped. */
export interface SourceFiles extends FileKinds {
  unsupported: string[];
}

const UNSUPPORTED_EXT = new Set(['.sass', '.styl']);
// UTF-8 byte order is code point order.
const byCodePoint = (a: string, b: string) => Buffer.compare(Buffer.from(a), Buffer.from(b));

/** The generated files of the web platform: the config's globs, and the registry's list (relative to its root). */
export function generatedOf(ctx: Pick<AdapterContext<WebOptions>, 'config' | 'registry'>): { globs: string[]; files: Set<string> } {
  const registryRoot = homeLayout(ctx.config).registryRoot;
  return {
    globs: ctx.config.platforms.web?.generated ?? [],
    files: new Set(ctx.registry.generated.web.map((f) => path.posix.join(registryRoot, f))),
  };
}

/**
 * Task 1's `fileKinds` over `platforms.web.source`, minus the generated files (config globs and `registry.generated.web`),
 * intersected with `scope.files` when the scope isn't the whole set.
 */
export async function sourceFiles(ctx: AdapterContext<WebOptions>): Promise<SourceFiles> {
  return narrow(await wholeSourceFiles(ctx), ctx.scope);
}

/** The whole source set, whatever the context's scope. */
export async function wholeSourceFiles(ctx: AdapterContext<WebOptions>): Promise<SourceFiles> {
  const globs = ctx.config.platforms.web?.source ?? [];
  const generated = generatedOf(ctx);
  const keep = (file: string) => !generated.files.has(file) && !generated.globs.some((g) => path.posix.matchesGlob(file, g));
  const kinds = await fileKinds(ctx.root, globs);
  const unsupported = (await expandRepoGlobs(ctx.root, globs)).filter((f) => UNSUPPORTED_EXT.has(path.posix.extname(f).toLowerCase()));
  return {
    css: kinds.css.filter(keep),
    markup: kinds.markup.filter(keep),
    scripts: kinds.scripts.filter(keep),
    unsupported: unsupported.filter(keep).sort(byCodePoint),
  };
}

/** A source set intersected with `scope.files` (unchanged for the whole scope). */
export function narrow(files: SourceFiles, scope: AdapterContext<WebOptions>['scope']): SourceFiles {
  if (scope.all) return files;
  const scoped = new Set(scope.files);
  const keep = (file: string) => scoped.has(file);
  return { css: files.css.filter(keep), markup: files.markup.filter(keep), scripts: files.scripts.filter(keep), unsupported: files.unsupported.filter(keep) };
}

/** The project in `packageDir`; without a package.json there, a project with no traits (as the module graph reads it). */
export async function webProjectOf(ctx: Pick<AdapterContext<WebOptions>, 'root' | 'config'>): Promise<WebProject> {
  const packageDir = ctx.config.packageDir;
  try {
    return await readWebProject(ctx.root, packageDir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    return { ...classifyProject({}, {}), root: ctx.root, dir: await resolveInside(ctx.root, packageDir) };
  }
}

/** Each file's text, read once per run; a file that can't be read is absent (the tool runs report it). */
export async function readTexts(root: string, files: Iterable<string>, into: Map<string, string> = new Map()): Promise<Map<string, string>> {
  for (const file of files) {
    if (into.has(file)) continue;
    try {
      into.set(file, await readTextSafe(root, file));
    } catch {
      // unreadable: left out
    }
  }
  return into;
}

/** `indexRegistry` plus each Tailwind theme variable of `<webDistDir(config)>/themes.json`, under its `--` name. */
export async function tokenIndex(ctx: Pick<AdapterContext<WebOptions>, 'root' | 'config' | 'registry'>): Promise<{
  index: Map<string, RegistryToken>;
  tailwind: Record<string, string>;
}> {
  const tailwind = await readTailwindMap(ctx.root, ctx.config);
  const index = indexRegistry(ctx.registry);
  const byName = new Map(ctx.registry.tokens.map((t) => [t.name, t]));
  for (const [themeVar, tokenName] of Object.entries(tailwind)) {
    const token = byName.get(tokenName);
    if (token) index.set(themeVar.startsWith('--') ? themeVar : `--${themeVar}`, token);
  }
  return { index, tailwind };
}

export type RunScope = Pick<ValueScope, 'index' | 'feeds' | 'variables' | 'functions'>;

/**
 * The value scope every check of the run shares, always over the whole source set: the registry index (with the
 * Tailwind theme names), and Task 4's `collectScope` over every stylesheet, markup and script file plus the
 * `preprocessor.prepend` files, whose definitions every entry sees.
 */
export async function valueScope(ctx: AdapterContext<WebOptions>): Promise<RunScope> {
  return (await runScope(ctx, new Map())).scope;
}

/** valueScope, reading through the run's text cache; also gives the project, the Tailwind map and the whole source set. */
export async function runScope(ctx: AdapterContext<WebOptions>, texts: Map<string, string>): Promise<{
  scope: RunScope;
  tailwind: Record<string, string>;
  project: WebProject;
  whole: SourceFiles;
}> {
  const project = await webProjectOf(ctx);
  const whole = await wholeSourceFiles(ctx);
  const files = [...whole.css, ...whole.markup, ...whole.scripts, ...(ctx.options.preprocessor?.prepend ?? [])];
  await readTexts(ctx.root, files, texts);
  const inputs = [...new Set(files)].filter((f) => texts.has(f)).map((f) => ({ path: f, text: texts.get(f)! }));
  const facts = await collectScope(inputs, project);
  const { index, tailwind } = await tokenIndex(ctx);
  return { scope: { index, feeds: facts.feeds, variables: facts.variables, functions: facts.functions }, tailwind, project, whole };
}
