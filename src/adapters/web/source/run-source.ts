// The web source stage (Plan 4 Task 9): what `izzy-ds check --platform web` runs on the project's source files. Units:
// - web:source:stylelint:<file>: stylelint and the compiled SCSS/Less check (stylesheets and markup), plus an `error`
//   for each `.sass`, `.styl` and `.sss` file izzy-ds can't check;
// - web:source:templates:<file>: the template/JSX scanner (markup and scripts), plus an `error` for each `.mdx` file;
// - web:source:tailwind:<file>: the Tailwind check (Task 22), each class compiled with the project's own Tailwind and
//   judged; one web:source:tailwind `error` or `not-run` when the entry can't be compiled or found;
// - web:source:eslint:<file>: the ESLint packs, when one applies (JS/JSX/TSX inside packageDir; one outside it is an
//   `error` and never reaches ESLint);
// - web:source:impeccable:<file>: impeccable on every source file, and on an impeccable config file a finding lands on;
//   an `error` for a file impeccable would read a stylesheet or DESIGN.md outside the repo for, which it isn't given;
// - web:source:design-md: `not-run` when impeccable finds no DESIGN.md for some file, to judge drift against;
// - web:source:design-md:<path>: `fail` (web/design-md-copy) when a DESIGN.md impeccable loads for some file, or a
//   design-system DESIGN.md elsewhere in the git work tree, isn't the home's, its current mirror or a consumer's copy
//   that sync writes;
// - web:source:pseudo-locale:<pseudo file>: `fail` when the committed pseudo-locale differs from what build generates;
// - web:source:copy:<catalog>: `fail` for each emoji and exclamation mark in a real-locale catalog's strings (copy.ts).
// Each is `pass`, `fail` (findings) or `error` (that file's tool failure); a tool that can't start at all gives one
// `error` unit web:source:<tool>.
// Under AdapterContext.noTools (at edit, no compatibility check stands behind the run) nothing of the project's is loaded or
// started: the catalogs are judged, gaps and links named, and a source file in scope is an `error` unit web:source:<file>.
import { existsSync, lstatSync } from 'node:fs';
import path from 'node:path';
import { workTreeDesignMdFiles } from '../../../check/git.js';
import type { AdapterContext } from '../../../core/adapter.js';
import { homeLayout } from '../../../core/layout.js';
import { readBytesSafe, readTextSafe } from '../../../core/safe-fs.js';
import type { CheckUnitResult, Finding } from '../../../core/types.js';
import { isDesignMdDocument } from '../../../tokens/design-md/files.js';
import { webDependencies } from '../graph.js';
import { kindsOf, MARKUP_EXT, type WebProject } from '../project.js';
import { catalogFile, pseudoLocaleOf, type WebOptions } from '../options.js';
import { pseudoFiles } from '../pseudo/catalogs.js';
import { catalogNames, copyUnits } from './copy.js';
import { choosePacks } from './eslint-packs.js';
import { runEslint } from './eslint-run.js';
import { markupLocals } from './feeds.js';
import { generatedOf, narrow, readTexts, runScope, sourceFiles, summaryOf, webProjectOf, wholeSourceFiles, withResolvedStylesheets, type ParseCache, type RunScope, type SourceFiles } from './files.js';
import { designLookups, type DesignLookup } from './impeccable-design.js';
import { runImpeccable, sourceFindings } from './impeccable-run.js';
import { markupStyleBlocks, SASS_EXTENSIONS } from './preprocessor-compile.js';
import { runStylelint, type ToolRun } from './stylelint-run.js';
import { annotate, suppressionsOf } from './suppressions.js';
import { mergedFacts } from './tailwind-compile.js';
import { cachedReader, findTailwindEntry } from './tailwind-entry.js';
import { prepareTailwind, tailwindUnitsOf } from './tailwind-judge.js';
import { motionFailure } from './stylelint-rules.js';
import { checkSites } from './templates/index.js';
import { gapUnits } from '../../../check/gaps.js';
import { repoPaths } from '../../../core/glob.js';
import { linksOf, linkUnits } from '../../../check/links.js';
import { withHint } from '../../../check/hints.js';
import { byCodePoint } from '../../../core/order.js';
import { cliCommand } from '../../../lifecycle/package.js';
import { copiesJudgedByHomeCheck, designCopyJudgement, isPlainFileAt, type DesignCopyJudgement } from '../../../lifecycle/home/artifact.js';

// Every unsupported-file message ends by saying what to do (W1 Next.js run: Storybook's init adds an .mdx file).
const EXCLUDE_IT = 'exclude it from platforms.web.source';
export const UNSUPPORTED_STYLESHEET = withHint("unsupported stylesheet syntax (.sass / .styl); izzy-ds can't check it", EXCLUDE_IT);

const sorted = (xs: Iterable<string>) => [...new Set(xs)].sort(byCodePoint);
const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));
const extOf = (file: string) => path.posix.extname(file).toLowerCase();

const result = (unit: string, findings: Finding[]): CheckUnitResult => ({
  unit, scope: 'web', stage: 'source', outcome: findings.length > 0 ? 'fail' : 'pass', findings,
});
const errorUnit = (unit: string, detail: string): CheckUnitResult => ({ unit, scope: 'web', stage: 'source', outcome: 'error', findings: [], detail });

// What each unsupported extension is reported as: its tool's unit and why.
const UNSUPPORTED: Record<string, { tool: 'stylelint' | 'templates'; detail: string }> = {
  '.sass': { tool: 'stylelint', detail: UNSUPPORTED_STYLESHEET },
  '.styl': { tool: 'stylelint', detail: UNSUPPORTED_STYLESHEET },
  '.sss': { tool: 'stylelint', detail: withHint("unsupported stylesheet syntax (.sss, SugarSS); izzy-ds can't check it", EXCLUDE_IT) },
  '.mdx': { tool: 'templates', detail: withHint("unsupported markup (.mdx); izzy-ds can't check it", EXCLUDE_IT) },
};
const unsupportedUnits = (files: readonly string[], tool: 'stylelint' | 'templates') =>
  files.flatMap((file) => {
    const u = UNSUPPORTED[extOf(file)];
    return u?.tool === tool ? [errorUnit(`web:source:${tool}:${file}`, u.detail)] : [];
  });
const notRun = (unit: string, detail: string): CheckUnitResult => ({ unit, scope: 'web', stage: 'source', outcome: 'not-run', findings: [], detail });

/** A tool run as units: each of `files` passes or fails, a failed file is an error, and any other file a finding lands on fails. */
function toolUnits(tool: string, files: readonly string[], run: Pick<ToolRun, 'findings' | 'failed' | 'notes'>): CheckUnitResult[] {
  const byFile = new Map<string, Finding[]>();
  const loose: Finding[] = [];
  for (const f of run.findings) {
    if (f.file === undefined) loose.push(f);
    else byFile.set(f.file, [...(byFile.get(f.file) ?? []), f]);
  }
  const failed = new Map(run.failed.map((x) => [x.file, x.error]));
  const units = sorted([...files, ...byFile.keys(), ...failed.keys()]).map((file) => {
    const error = failed.get(file);
    if (error !== undefined) return errorUnit(`web:source:${tool}:${file}`, error);
    const done = result(`web:source:${tool}:${file}`, byFile.get(file) ?? []);
    const note = run.notes?.get(file); // PR #16 round 7, row 15: a failure of the motion rules
    return note === undefined ? done : { ...done, detail: note };
  });
  if (loose.length > 0) units.push(result(`web:source:${tool}`, loose));
  return units;
}

// What the stage says with no tool, and of a source file that would need one. The check holds back every one it knows of
// (filesForWebTools), so one here came to light after it asked (a file made meanwhile).
async function unitsWithoutTools(ctx: AdapterContext<WebOptions>): Promise<CheckUnitResult[]> {
  const files = await sourceFiles(ctx);
  const why = withHint('no tool checked this file: the tools were not compared with compat.json for it', 'run the check again');
  return [
    ...gapUnits(files.gaps, { prefix: 'web:source', scope: 'web', stage: 'source', globs: 'platforms.web.source' }),
    ...linkUnits('web', files.links),
    ...filesOf(files).map((file) => errorUnit(`web:source:${file}`, why)),
    ...(await pseudoUnits(ctx)),
    ...(await copyUnits(ctx)),
  ].sort((a, b) => byCodePoint(a.unit, b.unit));
}

const filesOf = (files: SourceFiles) => sorted([...files.css, ...files.markup, ...files.scripts, ...files.unsupported]);

/** The changed paths that name a catalog of `options.i18n.catalogs` (Adapter.sourceAlsoReads): no source glob has to match one. */
export const catalogsAmong = (ctx: AdapterContext<WebOptions>, files: readonly string[]): string[] => naming(ctx, files, catalogNames(ctx));

// Those of `files` that name one of `listed`: each pair is compared the way round the stage does it (finder), so what the file
// system says of a name is asked once for both.
function naming({ root, run }: Pick<AdapterContext<WebOptions>, 'root' | 'run'>, files: readonly string[], listed: readonly string[]): string[] {
  const find = repoPaths(root, run).finder(listed);
  return files.filter((f) => find(f).length > 0);
}

// neither a stylesheet, a template nor a script: a kind the stage reports as unsupported is one of these
const ofNoKind = (file: string) => {
  const kinds = kindsOf([file]);
  return kinds.css.length + kinds.markup.length + kinds.scripts.length === 0;
};

/**
 * The files of the scope that need a tool (Adapter.filesForTools): those the source walk takes, and those only a compile
 * reads, which the walk need not take or find (one `generated` leaves out, or a deleted one that another file still
 * imports): a stylesheet or a file of a kind Sass reads; a `preprocessor.prepend` file; a script a Tailwind entry may load;
 * and, as Less and a Tailwind entry read an import whatever its name, a file of the source globs that is of no kind the
 * walk knows. Those only a compile reads count where the edit holds a path of the source set, a link or a name no path can
 * hold included: an edit of catalogs alone starts no tool for a path beside them, wherever the catalogs are. A catalog
 * needs none, whatever else the project holds, unless `source` also takes it as a file of a kind the stage knows.
 */
export async function filesForWebTools(ctx: AdapterContext<WebOptions>): Promise<string[]> {
  return (await webToolFiles(ctx)).files;
}

/** Those of them that no walk takes and a compile may read (Adapter.filesForCompile). */
export async function filesForWebCompile(ctx: AdapterContext<WebOptions>): Promise<string[]> {
  return (await webToolFiles(ctx)).compiled;
}

async function webToolFiles(ctx: AdapterContext<WebOptions>): Promise<{ files: string[]; compiled: string[] }> {
  if (ctx.scope.all) return { files: filesOf(await sourceFiles(ctx)), compiled: [] };
  const { files } = ctx.scope;
  const whole = await wholeSourceFiles(ctx);
  const needed = new Set(naming(ctx, files, filesOf(whole)));
  const globbed = (f: string) => repoPaths(ctx.root, ctx.run).matches(f, ctx.config.platforms.web?.source ?? []);
  const compiled = new Set<string>();
  const answer = () => ({ files: files.filter((f) => needed.has(f)), compiled: files.filter((f) => compiled.has(f)) });
  // a catalog of a kind the stage knows (`fr.js`) is a source file as well
  const catalogs = new Set(catalogsAmong(ctx, files).filter((f) => ofNoKind(f) && !needed.has(f)));
  const edited = files.filter((f) => !catalogs.has(f));
  if (![...edited, ...(ctx.rejected ?? [])].some(globbed) && naming(ctx, files, whole.links.map((l) => l.path)).length === 0) return answer();
  const links = new Set(linksOf(ctx.root, files)); // the stage names a link, and gives it to no tool
  const others = files.filter((f) => !needed.has(f) && !links.has(f));
  const sheets = others.filter((f) => kindsOf([f]).css.length > 0 || SASS_EXTENSIONS.has(extOf(f)));
  const scripts = others.filter((f) => /\.[cm]?[jt]s$/i.test(f) && globbed(f));
  const anyName = others.filter((f) => ofNoKind(f) && !catalogs.has(f) && globbed(f));
  const prepended = naming(ctx, others, ctx.options.preprocessor?.prepend ?? []);
  if (sheets.length + scripts.length + anyName.length + prepended.length > 0) {
    const texts = new Map<string, string>();
    const found = await findTailwindEntry(ctx, await webProjectOf(ctx), whole.css, cachedReader(ctx.root, texts));
    const tailwind = found !== null; // where the stage says why it has no entry, a stylesheet or script may be the one it lost
    const entry = found !== null && 'entry' in found; // what is compiled, and so reads a file
    await readTexts(ctx.root, whole.markup, texts);
    const compiles = preprocessorEntries(whole, texts).length > 0;
    const less = preprocessorEntries(whole, texts, ['less']).length > 0;
    for (const f of [...(entry || compiles ? sheets : []), ...(entry ? scripts : []), ...(entry || less ? anyName : []), ...(compiles ? prepended : [])]) compiled.add(f);
    for (const f of [...compiled, ...(tailwind ? [...sheets, ...scripts] : [])]) needed.add(f);
  }
  return answer();
}

export async function runSource(ctx: AdapterContext<WebOptions>): Promise<CheckUnitResult[]> {
  if (ctx.noTools) return unitsWithoutTools(ctx);
  const texts = new Map<string, string>();
  const parses: ParseCache = new Map();
  const scoped = await runScope(ctx, texts, parses);
  const { tailwind, project } = scoped;
  // Tailwind first (PR #14 row 5): what its output feeds (`--tw-duration` read by `transition-opacity`) reaches every
  // definition the source pass and the templates judge; and the stylesheets its loader resolves that the source globs
  // miss (an entry outside them, a `#` import) join the run (re-review 1)
  const tw = await prepareTailwind(ctx, { project, whole: scoped.whole, texts, parses, entry: scoped.tailwindEntry });
  const { whole, scope: sourceScope } = await withResolvedStylesheets(ctx, { project, whole: scoped.whole, scope: scoped.scope, texts, parses }, tw.added);
  const files = narrow(whole, ctx);
  const scope = tw.build === undefined ? sourceScope : { ...sourceScope, ...mergedFacts(tw.build, sourceScope) };
  const stylelint = await stylelintUnits(ctx, project, files, whole, scope, tailwind, texts);
  // the run's feeds with the compiled entries' facts merged in, so a template definition one compiled alias away is judged
  const templates = await templateUnits(project, sorted([...files.markup, ...files.scripts]), { ...scope, feeds: stylelint.feeds }, texts, parses);
  const reported = [...stylelint.units, ...templates].flatMap((u) => u.findings);
  const units = [
    ...gapUnits(files.gaps, { prefix: 'web:source', scope: 'web', stage: 'source', globs: 'platforms.web.source' }),
    ...linkUnits('web', files.links),
    ...stylelint.units,
    ...unsupportedUnits(files.unsupported, 'templates'),
    ...templates,
    ...(await tailwindUnitsOf(ctx, tw, { project, files, scope: { ...scope, feeds: stylelint.feeds }, texts, parses, reported })),
    ...(await eslintUnits(ctx, project, files.scripts)),
    ...(await impeccableUnits(ctx, project, sorted([...files.css, ...files.markup, ...files.scripts, ...files.unsupported]), parses)),
    ...(await pseudoUnits(ctx)),
    ...(await copyUnits(ctx)),
  ];
  return units.sort((a, b) => byCodePoint(a.unit, b.unit));
}

/**
 * What the stage says of the links in scope: Adapter.sourceLinkUnits. A catalog the config names is read through a link, so
 * a linked one is its copy and pseudo-locale units.
 */
export async function sourceLinkUnits(ctx: AdapterContext<WebOptions>): Promise<CheckUnitResult[]> {
  const catalogs = { ...ctx, scope: ctx.scope.all ? { all: false as const, files: [], components: [] } : ctx.scope, rejected: [] };
  return [...linkUnits('web', (await sourceFiles(ctx)).links), ...(await pseudoUnits(catalogs)), ...(await copyUnits(catalogs))];
}

// ---- stylelint and the compiled check ----

async function stylelintUnits(
  ctx: AdapterContext<WebOptions>,
  p: WebProject,
  files: SourceFiles,
  whole: SourceFiles,
  scope: RunScope,
  tailwind: Record<string, string>,
  texts: Map<string, string>,
): Promise<{ units: CheckUnitResult[]; feeds: RunScope['feeds'] }> {
  const units = unsupportedUnits(files.unsupported, 'stylelint');
  const lint = sorted([...files.css, ...files.markup]);
  const entries = ctx.scope.all ? [] : preprocessorEntries(whole, texts);
  const compileFiles = ctx.scope.all ? undefined : await compiledScope(ctx, whole, entries);
  // Under an edit scope every entry of the whole source set still compiles, for the run's facts: an alias only the
  // compiled CSS spells out can feed a scoped file's definition, so a scoped run never reports less on it than a full
  // run. Only the scope's own compiled closure (compileFiles) is linted and reported.
  const factFiles = ctx.scope.all || entries.length === 0 ? undefined : sorted([...whole.css, ...whole.markup]);
  if (lint.length === 0 && (compileFiles ?? []).length === 0 && factFiles === undefined) return { units, feeds: scope.feeds };
  const generated = await generatedOf(ctx);
  let run: ToolRun;
  try {
    run = await runStylelint(p, lint, {
      registry: ctx.registry,
      tailwind,
      feeds: scope.feeds,
      aliases: scope.aliases,
      generated: [...generated.globs, ...generated.files],
      run: ctx.run,
      tokenDefinitions: [...generated.tokenDefinitions],
      variables: scope.variables ?? new Map(),
      functions: scope.functions ?? new Set(),
      ...(ctx.options.preprocessor ? { preprocessor: ctx.options.preprocessor } : {}),
      ...(compileFiles ? { compileFiles } : {}),
      ...(factFiles ? { factFiles } : {}),
    });
  } catch (err) {
    return { units: [...units, errorUnit('web:source:stylelint', errorText(err))], feeds: scope.feeds };
  }
  return { units: [...units, ...toolUnits('stylelint', lint, run)], feeds: run.feeds ?? scope.feeds };
}

/**
 * Every entry of the whole source set, a superset: each `.scss` and `.less` file, and each markup file with a scss or
 * less `<style>` block (compileEntries applies the entry rule). `langs` narrows them to those languages.
 */
const preprocessorEntries = (whole: SourceFiles, texts: Map<string, string>, langs: readonly string[] = ['scss', 'less']): string[] => [
  ...whole.css.filter((file) => langs.includes(extOf(file).slice(1))),
  ...whole.markup.filter((file) => {
    const text = texts.get(file);
    return text !== undefined && markupStyleBlocks(text, extOf(file) === '.astro').some((b) => !b.external && langs.includes(b.lang));
  }),
];

/**
 * The compiled check's files under `scope.files`: every entry of the whole source set (preprocessorEntries) whose
 * import closure, or itself, holds a scoped file (every entry when a scoped file is a `preprocessor.prepend` file),
 * with those entries' closures, within the source set. Without a resolved import graph, the whole set.
 */
async function compiledScope(ctx: AdapterContext<WebOptions>, whole: SourceFiles, entries: readonly string[]): Promise<string[]> {
  if (ctx.scope.all) return [];
  const runFiles = new Set([...whole.css, ...whole.markup]);
  if (entries.length === 0) return [];
  let closures: Record<string, string[]> | null;
  try {
    closures = await webDependencies(ctx, [...entries]);
  } catch {
    closures = null;
  }
  if (closures === null) return sorted(runFiles);
  const prepend = ctx.options.preprocessor?.prepend ?? [];
  const scoped = new Set(repoPaths(ctx.root, ctx.run).named([...prepend, ...entries, ...Object.values(closures).flat()], ctx.scope.files));
  const every = prepend.some((f) => scoped.has(f));
  const chosen = new Set<string>();
  for (const entry of entries) {
    const closure = closures[entry] ?? [];
    if (!every && !scoped.has(entry) && !closure.some((f) => scoped.has(f))) continue;
    chosen.add(entry);
    for (const f of closure) if (runFiles.has(f)) chosen.add(f);
  }
  return sorted(chosen);
}

// ---- the template and JSX scanner ----


async function templateUnits(
  p: WebProject, files: readonly string[], scope: RunScope, texts: Map<string, string>, parses: ParseCache,
): Promise<CheckUnitResult[]> {
  const units: CheckUnitResult[] = [];
  for (const file of files) {
    const id = `web:source:templates:${file}`;
    try {
      const text = texts.get(file) ?? (await readTextSafe(p.root, file));
      const summary = await summaryOf(parses, file, text, p); // the value scope's parse of it, when it had one
      const locals = MARKUP_EXT.has(extOf(file)) ? await markupLocals(summary.styleBlocks, p) : new Map<string, string[]>();
      let motionError: string | undefined;
      const findings = checkSites(summary.sites, scope, locals, (reason) => (motionError = reason));
      const markers = suppressionsOf(summary.markers.comments, summary.lines); // the framework parser's comments only
      const done = result(id, annotate(findings, new Map([[file, markers]])));
      // PR #16 round 7, row 15: a failure of the motion rules is said in the unit's detail
      units.push(motionError === undefined ? done : { ...done, detail: motionFailure(file, motionError, 'its inline styles') });
    } catch (err) {
      units.push(errorUnit(id, errorText(err)));
    }
  }
  return units;
}

// ---- ESLint ----

// What the ESLint packs lint (eslint-run.ts): JavaScript that may hold JSX, and TSX. TypeScript without JSX is left out.
const ESLINT_FILE = /\.(?:jsx|tsx|js|mjs|cjs)$/i;

async function eslintUnits(ctx: AdapterContext<WebOptions>, p: WebProject, scripts: readonly string[]): Promise<CheckUnitResult[]> {
  if (choosePacks(p).length === 0) return [];
  const packageDir = ctx.config.packageDir;
  const inside = (file: string) => packageDir === '.' || file.startsWith(`${packageDir}/`);
  const lintable = scripts.filter((f) => ESLINT_FILE.test(f));
  const units = lintable
    .filter((f) => !inside(f))
    .map((f) => errorUnit(`web:source:eslint:${f}`, `outside packageDir ${packageDir}: ESLint runs from the project there, so izzy-ds does not lint this file`));
  const files = lintable.filter(inside);
  if (files.length === 0) return units;
  let run: ToolRun | null;
  try {
    run = await runEslint(p, files);
  } catch (err) {
    return [...units, errorUnit('web:source:eslint', errorText(err))];
  }
  return run === null ? units : [...units, ...toolUnits('eslint', files, run)];
}

// ---- impeccable and DESIGN.md ----

/**
 * Why impeccable's design-system rules can't run for some target, or null when they run for all: the targets whose
 * DESIGN.md lookup (impeccable-design.ts, the engine's own walk) ends without one, by the folder it ends at. A target
 * whose lookup would leave the repo isn't passed to impeccable, and its unit says so. The same walk in a consumer
 * (issue #97 finding 1): its DESIGN.md is the home's, and sync writes a copy of it where the walk finds it, at the root
 * and beside packageDir (consumerCopies), so the unit says only where a copy is missing.
 */
async function designMdGap(root: string, targets: readonly string[], design: (target: string) => Promise<DesignLookup>): Promise<string | null> {
  // The files whose walk finds none, by the folder their walk stops at: each named with the first few and the count.
  const missed = new Map<string, string[]>();
  for (const file of targets) {
    const found = await design(path.join(root, file));
    if (found.kind !== 'none') continue;
    const stop = path.relative(root, found.dir).split(path.sep).join('/') || '.';
    missed.set(stop, [...(missed.get(stop) ?? []), file]);
  }
  if (missed.size === 0) return null;
  const parts = [...missed].map(([stop, files]) => {
    const shown = files.slice(0, DESIGN_MD_NAMED).join(', ');
    const more = files.length > DESIGN_MD_NAMED ? ` (and ${files.length - DESIGN_MD_NAMED} more)` : '';
    return `from ${shown}${more} up to ${stop} and finds none`;
  });
  return `impeccable looks for DESIGN.md ${parts.join('; ')}; design-system drift rules did not run there`;
}
// How many files the design-md detail names before it counts the rest.
const DESIGN_MD_NAMED = 3;

const LENIENT_UTF8 = new TextDecoder('utf-8');
// DESIGN.md and the sidecar as impeccable finds them in a folder: the paths a home holds them at, from its root
const { sidecar: ROOT_SIDECAR } = homeLayout({ role: 'both' });

/**
 * One unit `web:source:design-md:<path>` per DESIGN.md or sidecar impeccable could read that izzy-ds doesn't vouch
 * for. It vouches only for files at their plain paths, judged as written (review codex-1 F03: a link named like one,
 * or a path through a link, is never vouched for, whatever it points at): in a home its DESIGN.md and sidecar
 * (`homeLayout(config)`) and the build's mirror in packageDir (design-md/mirror.ts) only when it holds what the build
 * generates (build/freshness.ts mirrorJudgement, review codex-2 H03); in a consumer the copies sync writes of the
 * home's (consumerCopies), and only those this run verified against the pinned artifact (designCopyJudgement, F01; one
 * verdict per run, shared with core:freshness:home-artifact). A copy or mirror that didn't verify (edited, not plain,
 * or listed and missing) is reported once per run (H08): by the freshness stage in a whole check, by the copy-integrity
 * step (check/copy-integrity.ts) in any other selection, and here only when neither ran (an adapter called on its own);
 * it is never a stray copy too. A copy the pinned artifact doesn't list isn't vouched for (F02): it is judged like any
 * other. Judged: every file impeccable's lookup reads for a
 * target (the DESIGN.md and the sidecar it selects, F06), whatever it holds, and every design-system document
 * (isDesignMdDocument: the kit's frontmatter) in the git work tree (tracked, or untracked and not ignored, outside
 * node_modules), so a mirror left behind when packageDir moves counts too (W1 Next.js run, M3), with the sidecars
 * beside it (`.impeccable/design.json` and `DESIGN.json`). Each `fail`s (web/design-md-copy) whatever it holds, a copy
 * identical to the home's included: izzy-ds never deletes one (PR #14 Codex re-review), and an identical copy goes
 * stale with the next token change. None before the first build. Under scope.files, a work-tree one counts only when
 * it is in scope.
 */
async function designMdCopies(
  ctx: AdapterContext<WebOptions>, targets: readonly string[], design: (target: string) => Promise<DesignLookup>,
): Promise<CheckUnitResult[]> {
  const { root, config, scope } = ctx;
  const layout = homeLayout(config);
  const units: CheckUnitResult[] = [];
  const vouched = new Set<string>();
  const judged = new Set<string>(); // a copy a unit of this run is for (here or elsewhere): never a stray copy too (H08)
  if (config.role === 'consumer') {
    // sync's copies of the home's DESIGN.md and sidecar, and the mounted ones under HOME_DIR it copies them from
    let copies: DesignCopyJudgement;
    try {
      copies = await designCopyJudgement(root, config, ctx.run, false);
    } catch (err) {
      return [errorUnit('web:source:design-md-copy', `can't verify the copies of the home's DESIGN.md: ${errorText(err)}`)];
    }
    for (const at of copies.vouched) vouched.add(at);
    for (const at of copies.judged) judged.add(at);
    if (!copiesJudgedByHomeCheck(ctx.run)) units.push(...copies.units);
  } else {
    for (const at of [layout.design, layout.sidecar]) if (await isPlainFileAt(root, at)) vouched.add(at);
    // the package mirror: vouched for only when its generated content matches (review codex-2 H03)
    // (imported when used: build/freshness.ts reaches the generators, which reach this adapter)
    const { mirrorJudgement, mirrorsReported } = await import('../../../build/freshness.js');
    const mirror = await mirrorJudgement(root, config, ctx.run, false);
    for (const at of mirror.vouched) vouched.add(at);
    for (const at of mirror.judged) judged.add(at);
    if (!mirrorsReported(ctx.run)) units.push(...mirror.units);
  }
  const candidates = new Set<string>();
  const onLookup = new Set<string>(); // impeccable loads these: judged whatever they hold
  for (const file of targets) {
    const found = await design(path.join(root, file));
    if (found.kind !== 'found') continue;
    for (const read of found.reads) {
      const rel = path.relative(root, read).split(path.sep).join('/'); // as written: a link is judged by its own name
      if (rel !== '' && !rel.startsWith('../')) onLookup.add(rel);
    }
  }
  let listed: string[] | null;
  try {
    listed = await workTreeDesignMdFiles(root);
  } catch (err) {
    return [...units, errorUnit('web:source:design-md-copy', `can't list the DESIGN.md files in the work tree: ${errorText(err)}`)];
  }
  // One document is one unit, by git's name, which a lookup may find in the other Unicode form, as the disk lists its folder: so a
  // folder git has a document in goes by git's name for it, with all that lies in it.
  const paths = repoPaths(root, ctx.run);
  const gitFolder = paths.finder(sorted((listed ?? []).map((md) => path.posix.dirname(md))));
  const gitName = (rel: string): string => {
    for (let dir = path.posix.dirname(rel); dir !== '.'; dir = path.posix.dirname(dir)) {
      const [named] = gitFolder(dir);
      if (named !== undefined) return named + rel.slice(dir.length);
    }
    return rel;
  };
  const loaded = new Set([...onLookup].map(gitName));
  for (const md of [...loaded, ...(scope.all ? (listed ?? []) : paths.named(listed ?? [], scope.files)).map(gitName)]) candidates.add(md);
  // vouched for, or already an error, under whichever form of its name
  const known = [...vouched, ...judged];
  for (const at of paths.named([...candidates], known)) candidates.delete(at);
  if (candidates.size === 0 || !existsSync(path.join(root, layout.design))) return sortUnits(units);
  const copy = (rel: string) =>
    result(`web:source:design-md:${rel}`, [{ rule: 'web/design-md-copy', scope: 'web', stage: 'source', file: rel, message: `${rel} isn't generated by izzy-ds any more (or never was); delete it` }]);
  const reported = new Set<string>(units.map((u) => u.unit));
  const report = (rel: string) => {
    const unit = `web:source:design-md:${rel}`;
    if (reported.has(unit) || vouched.has(rel) || judged.has(rel)) return;
    reported.add(unit);
    units.push(copy(rel));
  };
  for (const md of sorted(candidates)) {
    let bytes: Uint8Array;
    try {
      bytes = await readBytesSafe(root, md);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue; // tracked, but deleted from the work tree
      units.push(errorUnit(`web:source:design-md:${md}`, errorText(err)));
      continue;
    }
    // off the lookup path, only a design-system document counts: many repos keep an architecture doc as DESIGN.md
    if (!loaded.has(md) && !isDesignMdDocument(LENIENT_UTF8.decode(bytes))) continue;
    report(md);
    if (!/^design\.md$/i.test(path.posix.basename(md))) continue; // a sidecar on the lookup has no sidecar of its own
    // the sidecars impeccable pairs with a document in its own folder (impeccable-design.ts designFiles)
    for (const name of [ROOT_SIDECAR, DESIGN_JSON]) {
      const sidecar = path.posix.join(path.posix.dirname(md), name);
      if (existsLexically(root, sidecar)) report(sidecar);
    }
  }
  return sortUnits(units);
}

// The sidecar spelling impeccable reads beside a DESIGN.md besides `.impeccable/design.json` (impeccable-design.ts).
const DESIGN_JSON = 'DESIGN.json';
const sortUnits = (units: CheckUnitResult[]) => units.sort((a, b) => (a.unit < b.unit ? -1 : a.unit > b.unit ? 1 : 0));
// Whether an entry is at `rel` itself, a dangling link included.
function existsLexically(root: string, rel: string): boolean {
  try {
    lstatSync(path.join(root, rel));
    return true;
  } catch {
    return false;
  }
}

async function impeccableUnits(
  ctx: AdapterContext<WebOptions>, p: WebProject, targets: readonly string[], parses: ParseCache,
): Promise<CheckUnitResult[]> {
  if (targets.length === 0) return []; // impeccable with no target would scan its working directory
  const units: CheckUnitResult[] = [];
  const design = designLookups(p.root);
  const gap = await designMdGap(ctx.root, targets, design);
  if (gap !== null) units.push(notRun('web:source:design-md', gap));
  units.push(...(await designMdCopies(ctx, targets, design)));
  try {
    // a file's markers come from the run's one parse of it
    const markers = (file: string, text: string) => summaryOf(parses, file, text, p).then((s) => s.markers);
    const out = await runImpeccable(p, targets.map((f) => path.join(ctx.root, f)), { markers, design, cli: await cliCommand(ctx.root, ctx.config.packageDir) });
    if (out.error !== undefined) return [...units, errorUnit('web:source:impeccable', out.error)];
    return [...units, ...toolUnits('impeccable', targets, { findings: sourceFindings(out.raw, ctx.root), failed: out.failed })];
  } catch (err) {
    return [...units, errorUnit('web:source:impeccable', errorText(err))];
  }
}

// ---- the pseudo-locale ----

/**
 * One unit per pseudo-locale file: `fail` (web/pseudo-locale-stale) when its committed bytes differ from what
 * `pseudoFiles` derives from the source catalogs. This is the pseudo files' only staleness report (the generator is
 * `checkedElsewhere`). Under `scope.files` it runs only for a catalog whose source or pseudo file is in scope.
 */
async function pseudoUnits(ctx: AdapterContext<WebOptions>): Promise<CheckUnitResult[]> {
  const catalogs = ctx.options.i18n.catalogs;
  if (catalogs.length === 0) return [];
  const pseudo = pseudoLocaleOf(ctx.options, ctx.config);
  const pairs = catalogs.map((c) => ({
    source: catalogFile(ctx.config, c, ctx.config.sourceLocale),
    pseudo: catalogFile(ctx.config, c, pseudo),
  }));
  const scoped = ctx.scope.all ? null : new Set(repoPaths(ctx.root, ctx.run).named(pairs.flatMap((x) => [x.source, x.pseudo]), ctx.scope.files));
  const wanted = (pair: { source: string; pseudo: string }) => scoped === null || scoped.has(pair.source) || scoped.has(pair.pseudo);
  if (!pairs.some(wanted)) return [];
  let generated;
  try {
    generated = await pseudoFiles(ctx.root, ctx.config);
  } catch (err) {
    return [errorUnit('web:source:pseudo-locale', errorText(err))];
  }
  const units: CheckUnitResult[] = [];
  // the izzy-ds a finding names, in cliCommand's form (stored in the report; check's terminal output rewrites it for the
  // reader), worked out once and only when a finding needs it
  let cliOnce: Promise<string> | undefined;
  const cli = (): Promise<string> => (cliOnce ??= cliCommand(ctx.root, ctx.config.packageDir));
  for (const file of generated) {
    const pair = pairs.find((x) => x.pseudo === file.path) ?? { source: '', pseudo: file.path };
    if (!wanted(pair)) continue;
    const id = `web:source:pseudo-locale:${file.path}`;
    let committed: Uint8Array | null;
    try {
      committed = await readBytesSafe(ctx.root, file.path);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        units.push(errorUnit(id, errorText(err)));
        continue;
      }
      committed = null;
    }
    const expected = Buffer.from(file.contents);
    if (committed !== null && Buffer.compare(Buffer.from(committed), expected) === 0) {
      units.push(result(id, []));
      continue;
    }
    const from = pair.source === '' ? 'its source catalog' : pair.source;
    units.push(result(id, [{
      rule: 'web/pseudo-locale-stale',
      scope: 'web',
      stage: 'source',
      message: committed === null
        ? `${file.path}, the pseudo-locale of ${from}, is missing; run ${await cli()} build`
        : `${file.path} is not the pseudo-locale of ${from}; run ${await cli()} build`,
      file: file.path,
      symbol: '(file)',
      snippet: file.path,
    }]));
  }
  return units;
}
