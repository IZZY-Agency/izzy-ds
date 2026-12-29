// The web source set and the run-wide value scope (Plan 4 Task 9): which files the source stage checks, and what every
// check of them shares (the registry index with the Tailwind theme names, feeds, preprocessor variables, functions).
import type { AdapterContext, LeftOutFile } from '../../../core/adapter.js';
import { gapsInScope } from '../../../check/gaps.js';
import { byGenerated, leftOutFiles } from '../../../check/left-out.js';
import { linksInScope, sourceLinks, type SourceLink } from '../../../check/links.js';
import { keepEndings, repoPaths, walkRepo, type RepoGap } from '../../../core/glob.js';
import { indexRegistry, type RegistryToken } from '../../../core/registry.js';
import { readTextSafe, resolveInside } from '../../../core/safe-fs.js';
import type { WebOptions } from '../options.js';
import { classifyProject, kindsOf, readWebProject, SOURCE_ENDINGS, type FileKinds, type WebProject } from '../project.js';
import { readTailwindMap, webGeneratedCss } from '../tokens/output.js';
import { collectScope } from './feeds.js';
import { propagateFeeds, type Aliases } from './preprocessor.js';
import { parseTemplate, scanOf, styleBlocksOf, type ClassSite, type StyleBlock, type StyleSite } from './templates/index.js';
import { cachedReader, findTailwindEntry, type TailwindEntry } from './tailwind-entry.js';
import { markerSourcesOf, type MarkerSources } from './templates/markers.js';
import type { FeedKey, ValueScope } from './value-check.js';

/** The source set by kind, plus the files izzy-ds can't check (`.sass`, `.styl`, `.sss`, `.mdx`), reported, never skipped. */
export interface SourceFiles extends FileKinds {
  unsupported: string[];
  gaps: RepoGap[]; // what the walk of the source globs could not look at: each an `error` unit (issue #121)
  links: SourceLink[]; // the symbolic links the source globs match, or could match below: each an `error` unit (issue #252)
}

/** The whole source set, and how its walk judges one file, for the scope of a run (narrow). */
export interface WholeSource extends SourceFiles {
  takes: (file: string) => boolean;
}

/** The web platform's generated files: what the source scan skips, and the kit files only partly exempt. */
export interface GeneratedFiles {
  globs: string[]; // the config's `platforms.web.generated`: skipped
  files: Set<string>; // the kit's own web CSS a registered check verifies byte for byte: skipped whole
  tokenDefinitions: Set<string>; // the kit's own web CSS nothing verifies yet: checked, its registry token definitions exempt
}

/**
 * The generated files of the web platform: the config's globs, and the kit's own web CSS from the config's generators
 * (`webGeneratedCss`, both roles, with how much of each is exempt), never `registry.generated.web`: a pull request can
 * edit the committed registry, and a forged entry there would take any file out of the stylelint scan (PR #14 fixes 5,
 * row 2). A whole kit file is skipped only where freshness fails a hand edit of it at the PR tier (round 5 row 1).
 */
export async function generatedOf(ctx: Pick<AdapterContext<WebOptions>, 'root' | 'config'>): Promise<GeneratedFiles> {
  const kit = await webGeneratedCss(ctx.root, ctx.config);
  return {
    globs: ctx.config.platforms.web?.generated ?? [],
    files: new Set(kit.filter((k) => k.exempt === 'file').map((k) => k.path)),
    tokenDefinitions: new Set(kit.filter((k) => k.exempt === 'tokens').map((k) => k.path)),
  };
}

/**
 * The files of `platforms.web.source` by kind (Task 1's kinds), minus the generated files (generatedOf: config globs and
 * the kit's own web CSS), intersected with `scope.files` when the scope isn't the whole set.
 */
export async function sourceFiles(ctx: AdapterContext<WebOptions>): Promise<SourceFiles> {
  return narrow(await wholeSourceFiles(ctx), ctx);
}

// a name counts as a gap only for a file some check reads: one of a known kind
const known = (file: string) => Object.values(kindsOf([file])).some((list) => list.length > 0);

/** The changed files the walk below doesn't take, and why (Adapter.sourceLeavesOut). A compile may still read one through an import. */
export async function webLeftOut(ctx: AdapterContext<WebOptions>): Promise<LeftOutFile[]> {
  const { takes, globs, generated } = await sourceRules(ctx);
  const leftByGenerated = byGenerated(ctx, 'web', globs, generated.globs);
  const why = (file: string): string | undefined =>
    generated.files.has(file) ? 'izzy-ds generates the file at this path, and the freshness check compares it'
    : leftByGenerated(file) ?? (known(file) ? undefined : 'it is no stylesheet, template or script');
  return leftOutFiles(ctx, [{ globs, takes, why }]);
}

// how the walk of the source globs judges a path
async function sourceRules(ctx: AdapterContext<WebOptions>) {
  const generated = await generatedOf(ctx);
  const globs = ctx.config.platforms.web?.source ?? [];
  const keep = keepEndings(SOURCE_ENDINGS, { anyCase: true, and: (file) => !generated.files.has(file) && known(file) });
  return { generated, globs, keep, takes: (file: string) => repoPaths(ctx.root, ctx.run).takes(file, globs, generated.globs, keep) };
}

/** The whole source set, whatever the context's scope: one walk of the source globs. */
export async function wholeSourceFiles(ctx: AdapterContext<WebOptions>): Promise<WholeSource> {
  const { generated, globs, keep, takes } = await sourceRules(ctx);
  const { files, links, linkedFolders, gaps } = await walkRepo(ctx.root, globs, generated.globs, { keep, linkedFolders: true, run: ctx.run });
  return { ...kindsOf(files), gaps, links: sourceLinks(links, linkedFolders), takes };
}

/** A source set intersected with `scope.files` (unchanged for the whole scope), with the gaps and links those files, or the run's rejected paths, lie in. */
export function narrow({ takes, ...files }: WholeSource, { root, scope, rejected, run }: Pick<AdapterContext<WebOptions>, 'root' | 'scope' | 'rejected' | 'run'>): SourceFiles {
  if (scope.all) return files;
  const named = (list: string[]) => repoPaths(root, run).named(list, scope.files);
  return { css: named(files.css), markup: named(files.markup), scripts: named(files.scripts), unsupported: named(files.unsupported), gaps: gapsInScope(root, files.gaps, scope, takes, rejected), links: linksInScope(root, files.links, scope, takes, rejected) };
}

/**
 * What a run's readers take from a template or script: its style sites, `<style>` blocks and line count, and the
 * comments and `<style>` blocks its own parsers found (markerSourcesOf), which the markers of its template findings and
 * of impeccable's are read from.
 */
export interface TemplateSummary {
  sites: StyleSite[];
  classSites: ClassSite[]; // every class token, where it is written (the Tailwind check, Task 22)
  styleBlocks: StyleBlock[];
  lines: number;
  markers: MarkerSources;
}
/** A run's summaries, by file: each template or script is parsed once, and its parse tree dropped once summarised. */
export type ParseCache = Map<string, Promise<TemplateSummary>>;

export function summaryOf(cache: ParseCache, file: string, text: string, p: WebProject): Promise<TemplateSummary> {
  let hit = cache.get(file);
  if (hit === undefined) {
    hit = parseTemplate(file, text, p).then((parsed) => ({
      sites: scanOf(parsed).sites,
      classSites: scanOf(parsed).classSites,
      styleBlocks: styleBlocksOf(parsed),
      lines: parsed.starts.length,
      markers: markerSourcesOf(parsed),
    }));
    hit.catch(() => {}); // a failed parse is each reader's to report
    cache.set(file, hit);
  }
  return hit;
}

/** The project in `packageDir`; without a package.json there, a project with no traits (as the module graph reads it). */
export async function webProjectOf(ctx: Pick<AdapterContext<WebOptions>, 'root' | 'config'> & { options?: Pick<WebOptions, 'classHelpers'> }): Promise<WebProject> {
  const packageDir = ctx.config.packageDir;
  const helpers = ctx.options?.classHelpers ?? [];
  let project: WebProject;
  try {
    project = await readWebProject(ctx.root, packageDir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    project = { ...classifyProject({}, {}), root: ctx.root, dir: await resolveInside(ctx.root, packageDir) };
  }
  return helpers.length > 0 ? { ...project, classHelpers: helpers } : project;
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

// `aliases`: the names each source definition refers to, so the compiled check can close compiled-only aliases over
// the same graph (stylelint-run.ts)
export type RunScope = Pick<ValueScope, 'index' | 'prefix' | 'feeds' | 'variables' | 'functions'> & { aliases: Aliases };

/**
 * The value scope every check of the run shares, always over the whole source set: the registry index (with the
 * Tailwind theme names), and Task 4's `collectScope` over every stylesheet, markup and script file plus the
 * `preprocessor.prepend` files, whose definitions every entry sees.
 */
export async function valueScope(ctx: AdapterContext<WebOptions>): Promise<RunScope> {
  return (await runScope(ctx, new Map(), new Map())).scope;
}

/**
 * valueScope, reading through the run's text and parse caches; also gives the project, the Tailwind map and the whole
 * source set.
 */
export async function runScope(ctx: AdapterContext<WebOptions>, texts: Map<string, string>, parses: ParseCache): Promise<{
  scope: RunScope;
  tailwind: Record<string, string>;
  project: WebProject;
  whole: WholeSource;
  tailwindEntry: TailwindEntry;
}> {
  const project = await webProjectOf(ctx);
  const whole = await wholeSourceFiles(ctx);
  const tailwindEntry = await findTailwindEntry(ctx, project, whole.css, cachedReader(ctx.root, texts));
  const files = [...whole.css, ...whole.markup, ...whole.scripts, ...(ctx.options.preprocessor?.prepend ?? [])];
  await readTexts(ctx.root, files, texts);
  const inputs = [...new Set(files)].filter((f) => texts.has(f)).map((f) => ({ path: f, text: texts.get(f)! }));
  const facts = await collectScope(inputs, project, async (file, text) => (await summaryOf(parses, file, text, project)).sites);
  const { index, tailwind } = await tokenIndex(ctx);
  const scope = { index, prefix: ctx.registry.prefix, feeds: facts.feeds, aliases: facts.aliases, variables: facts.variables, functions: facts.functions };
  return { scope, tailwind, project, whole, tailwindEntry };
}

/**
 * The run with the stylesheets Tailwind's loader resolved that the source globs miss (PR #14 row 3, re-review 1: the
 * entry and what it imports, through a relative, package or `#` import): added to the source set, and their facts
 * (feeds, aliases, preprocessor variables) to the run's, closed again. Generated files stay out.
 */
export async function withResolvedStylesheets(
  ctx: AdapterContext<WebOptions>,
  run: { project: WebProject; whole: WholeSource; scope: RunScope; texts: Map<string, string>; parses: ParseCache },
  added: readonly string[],
): Promise<{ whole: WholeSource; scope: RunScope }> {
  if (added.length === 0) return { whole: run.whole, scope: run.scope };
  await readTexts(ctx.root, added, run.texts);
  const inputs = added.filter((f) => run.texts.has(f)).map((f) => ({ path: f, text: run.texts.get(f)! }));
  const facts = await collectScope(inputs, run.project, async (file, text) => (await summaryOf(run.parses, file, text, run.project)).sites);
  const feeds = new Map<string, Set<FeedKey>>([...run.scope.feeds].map(([k, v]) => [k, new Set(v)]));
  for (const [k, v] of facts.feeds) feeds.set(k, new Set([...(feeds.get(k) ?? []), ...v]));
  const aliases: Aliases = new Map(run.scope.aliases);
  for (const [k, v] of facts.aliases) aliases.set(k, [...(aliases.get(k) ?? []), ...v]);
  const variables = new Map<string, string[]>([...(run.scope.variables ?? new Map())].map(([k, v]) => [k, [...v]]));
  for (const [k, v] of facts.variables) variables.set(k, [...(variables.get(k) ?? []), ...v]);
  propagateFeeds(feeds, aliases);
  return {
    whole: { ...run.whole, css: kindsOf([...run.whole.css, ...added]).css },
    scope: { ...run.scope, feeds, aliases, variables, functions: new Set([...(run.scope.functions ?? []), ...facts.functions]) },
  };
}

/** The stylesheets of `resolved` the source set lacks: not generated (generatedOf), a kind the source pass checks. */
export function resolvedAdditions({ root, run }: Pick<AdapterContext<WebOptions>, 'root' | 'run'>, generated: GeneratedFiles, whole: SourceFiles, resolved: readonly string[]): string[] {
  const known = new Set(whole.css);
  const leftOut = (f: string) => generated.files.has(f) || repoPaths(root, run).leavesOut(f, generated.globs);
  return resolved.filter((f) => !known.has(f) && !leftOut(f) && kindsOf([f]).css.length === 1);
}
