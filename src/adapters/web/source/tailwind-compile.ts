// The Tailwind check, compile side (Plan 4 Task 22): the project's Tailwind entry, compiled once with the project's own
// tailwindcss through izzy-ds's confined loaders, every class candidate of the run built in one batch, and the output
// split back into each candidate's own declarations.
//
// Tailwind 4's public API (tailwindcss `dist/lib.d.mts`, 4.3.3; Context7 /tailwindlabs/tailwindcss.com):
// `compile(css, { base, from, loadStylesheet, loadModule })` resolves to `{ features, build(candidates), buildSourceMap() }`.
// `build` accumulates: each call returns the CSS of every candidate given so far. So the batch is one `build([])` (the
// entry's own output, the baseline) and one `build(<every candidate>)`, split by owner: the longest candidate class in
// a declaration's nearest enclosing style rule (a variant only adds names that are part of the candidate). Measured on
// about 2,000 candidates: 17-45 ms batched against 2.2-2.5 s with a compile per candidate, and the split equal to each
// candidate's own build. tailwindcss's `dist/lib.mjs` imports no Node built-in: every read goes through the loaders.
import { realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { ResolverFactory } from 'oxc-resolver';
import postcss, { type AtRule, type ChildNode, type Container, type Declaration, type Root } from 'postcss';
import { loadCompat } from '../../../core/compat.js';
import { readTextSafe } from '../../../core/safe-fs.js';
import { locatePackage, PackageReadRefused, projectBound } from '../packages.js';
import type { WebProject } from '../project.js';
import { importFromProject, toolPackage, ToolMissingError, versionRangeIssue } from '../tools.js';
import { cssIdentName } from './css-ident.js';
import { addStyleFacts, emptyFacts, propagateFeeds, type Aliases, type StyleFacts } from './preprocessor.js';
import { applyTokens } from './tailwind.js';
import type { ClassSite } from './templates/index.js';
import type { FeedKey, Feeds } from './value-check.js';

/** A declaration Tailwind generated for a candidate. */
export interface CompiledDecl {
  property: string; // as the browser reads it (cssIdentName), lowercased unless a custom property
  value: string;
  important: boolean;
  context: string; // its at-rules and selector, outermost first, for the message
  written?: { file: string; line: number }; // copied as is from a run stylesheet (buildSourceMap): judged there by stylelint
}
export interface TailwindBuild {
  entry: string;
  version: string;
  byClass: ReadonlyMap<string, readonly CompiledDecl[]>; // each candidate's own declarations; absent: it generates nothing
  inline: readonly { site: ClassSite; decls: readonly CompiledDecl[] }[]; // what each `@source inline(…)` generates
  theme: ReadonlyMap<string, string>; // the build's `@layer theme` definitions (the locals a use resolves to)
  facts: StyleFacts; // the candidates' rules: what each custom property feeds, closed over their aliases
}

/** The entry can't be compiled: Tailwind's (or a loader's) first error line. */
export class TailwindCompileError extends Error {
  readonly entry: string;
  constructor(entry: string, message: string) {
    super(`Tailwind can't compile ${entry}: ${message}`);
    this.name = 'TailwindCompileError';
    this.entry = entry;
  }
}

// Tailwind's `Features.Utilities` (a const enum in its types, so the number): the stylesheet emits utilities.
const FEATURE_UTILITIES = 16;
const MAX_LOADS = 1000; // Tailwind caps import depth at 100, not breadth: a branching @import cycle would never end

type Compile = (css: string, opts: Record<string, unknown>) => Promise<{
  features: number;
  build(candidates: string[]): string;
  buildSourceMap(): { mappings: { generatedPosition: { line: number; column: number }; originalPosition: { source: { url: string | null }; line: number; column: number } | null }[] };
}>;

const within = (dir: string, file: string) => {
  const rel = path.relative(dir, file);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
};
const realOr = (file: string): string | null => {
  try {
    return realpathSync.native(file);
  } catch {
    return null;
  }
};
const posix = (root: string, file: string) => path.relative(root, file).split(path.sep).join('/');
const firstLine = (err: unknown) => (err instanceof Error ? err.message : String(err)).split('\n')[0]!;

// ---- the entry ----

/** A stylesheet that imports Tailwind: a top-level `@import "tailwindcss…"` or `@tailwind utilities`. */
export function importsTailwind(css: string): boolean {
  if (!/@(?:import|tailwind)\b/i.test(css)) return false;
  let root: Root;
  try {
    root = postcss.parse(css, { map: false });
  } catch {
    return false; // stylelint reports the file
  }
  return root.nodes.some((n) => {
    if (n.type !== 'atrule') return false;
    const name = cssIdentName(n.name).toLowerCase();
    if (name === 'tailwind') return /^utilities\b/i.test(n.params.trim());
    if (name !== 'import') return false;
    const target = /^(?:url\(\s*)?["']([^"']+)["']/.exec(n.params.trim())?.[1];
    return target === 'tailwindcss' || target?.startsWith('tailwindcss/') === true;
  });
}

// ---- the confined loaders ----

interface StyleResolvers {
  forPackage: Map<string, ResolverFactory>;
  project?: ResolverFactory;
}
const STYLE = { conditionNames: ['style'], mainFields: ['style'], extensions: ['.css'] };

/**
 * `loadStylesheet` and `loadModule` for one compile. A stylesheet is data: a relative one resolves against the
 * importer's directory and must lie in the repo (path and real path), or in the package the importer came from; a
 * bare one resolves inside the package `locatePackage` finds from packageDir (Tailwind's own `style` condition), and
 * must lie in it; each is a regular file, read with `readTextSafe` from the read root its real path lies in. A module
 * is code: a package loads with `importFromProject` (the tool boundary and the module hook); a repo file outside
 * node_modules isn't run.
 */
function loaders(p: WebProject, entry: string, keepInline: string | null, onInline: (site: InlineSource) => void, onUtility: () => void) {
  const bound = projectBound(p.dir);
  const readRoots = (bound.readRoots ?? [p.root]).map(realOr).filter((r): r is string => r !== null);
  const repo = realOr(p.root) ?? p.root;
  const packages: string[] = []; // the real directories of the packages a bare import resolved into
  const resolvers: StyleResolvers = { forPackage: new Map() };
  let loads = 0;

  const read = async (abs: string, shown: string): Promise<{ path: string; content: string }> => {
    const real = realOr(abs);
    if (real === null) throw new Error(`can't load ${shown}: no such file`);
    const inRepo = within(repo, real) && within(repo, path.resolve(abs));
    if (!inRepo && !packages.some((pkg) => within(pkg, real))) throw new Error(`import outside the repo refused: ${shown}`);
    if (!statSync(real).isFile()) throw new Error(`not a regular file, not read: ${shown}`);
    const at = readRoots.find((r) => within(r, real));
    if (at === undefined) throw new Error(`import outside the repo refused: ${shown}`);
    return { path: real, content: await readTextSafe(at, posix(at, real)) };
  };

  const bare = (id: string): string => {
    const name = id.split('/').slice(0, id.startsWith('@') ? 2 : 1).join('/');
    let found;
    try {
      found = locatePackage(p.dir, name, bound);
    } catch (err) {
      if (err instanceof PackageReadRefused) throw new Error(`izzy-ds doesn't read ${id}: ${err.file} ${err.reason ?? 'leads outside the repo'}`);
      throw err;
    }
    if (found === null) throw new Error(`${id} isn't installed in ${posix(p.root, p.dir) || '.'}`);
    const modules = path.dirname(name.includes('/') ? path.dirname(found.dir) : found.dir);
    let resolver = resolvers.forPackage.get(modules);
    if (resolver === undefined) {
      resolver = new ResolverFactory({ ...STYLE, modules: [modules] });
      resolvers.forPackage.set(modules, resolver);
    }
    const result = resolver.sync(found.dir, id);
    if (result.error !== undefined || result.path === undefined) throw new Error(`can't resolve ${id}${result.error ? `: ${result.error}` : ''}`);
    const realPkg = realOr(found.dir) ?? found.dir;
    const real = realOr(result.path) ?? result.path;
    if (!within(realPkg, real) || within(path.join(realPkg, 'node_modules'), real)) throw new Error(`izzy-ds doesn't read ${id}: it leads outside its package ${found.dir}`);
    if (!packages.includes(realPkg)) packages.push(realPkg);
    return result.path;
  };

  const loadStylesheet = async (id: string, base: string) => {
    if (++loads > MAX_LOADS) throw new Error(`more than ${MAX_LOADS} stylesheet loads; an @import cycle?`);
    let abs: string;
    if (id.startsWith('.') || path.isAbsolute(id)) {
      const plain = path.resolve(base, id);
      abs = realOr(plain) === null && realOr(`${plain}.css`) !== null ? `${plain}.css` : plain;
    } else if (id.startsWith('#')) {
      resolvers.project ??= new ResolverFactory(STYLE);
      const result = resolvers.project.sync(base, id);
      if (result.error !== undefined || result.path === undefined) throw new Error(`can't resolve ${id}${result.error ? `: ${result.error}` : ''}`);
      abs = result.path;
    } else {
      abs = bare(id);
    }
    const shown = within(repo, path.resolve(abs)) ? posix(p.root, path.resolve(abs)) : id;
    const file = await read(abs, shown);
    return { path: file.path, base: path.dirname(file.path), content: stripInline(file.path, file.content, p.root, keepInline, onInline, onUtility) };
  };

  const loadModule = async (id: string, base: string, hint: 'plugin' | 'config') => {
    if (id.startsWith('.') || path.isAbsolute(id) || id.startsWith('#')) {
      throw new Error(`Tailwind @${hint} ${id} runs JavaScript from the repo; izzy-ds doesn't run it`);
    }
    const mod = await importFromProject<Record<string, unknown>>(p.dir, id);
    return { path: id, base, module: (mod.default ?? mod) as unknown };
  };

  return { loadStylesheet, loadModule, entryText: async () => read(path.join(p.root, entry), entry) };
}

// ---- @source inline(…) ----

interface InlineSource {
  key: string; // `<file>:<line>:<column>`
  file: string; // repo-relative
  line: number;
  column: number;
}

/**
 * A stylesheet's text with its `@source inline(…)` at-rules removed, except `keep` (one at-rule's key, in its own
 * compile): the main compile's baseline is then the stylesheets' own CSS. `@source not inline(…)` stays. Each removed
 * at-rule is reported to `onInline`; any `@utility` to `onUtility` (the source map is read only then).
 */
function stripInline(abs: string, text: string, repoRoot: string, keep: string | null, onInline: (s: InlineSource) => void, onUtility: () => void): string {
  if (/@utility\b/i.test(text)) onUtility();
  if (!/@source\b/i.test(text)) return text;
  let root: Root;
  try {
    root = postcss.parse(text, { map: false });
  } catch {
    return text; // Tailwind reports it
  }
  // blanked, not removed: every other line keeps its number, so the source map still points where a rule is written
  let out = text;
  root.walkAtRules((rule: AtRule) => {
    if (cssIdentName(rule.name).toLowerCase() !== 'source' || !/^inline\s*\(/i.test(rule.params.trim())) return;
    const start = rule.source?.start;
    const end = rule.source?.end;
    if (start?.offset === undefined || end?.offset === undefined) return;
    const real = realOr(repoRoot) ?? repoRoot;
    const file = within(real, abs) ? posix(real, abs) : abs;
    const site: InlineSource = { key: `${file}:${start.line}:${start.column}`, file, line: start.line, column: start.column };
    if (site.key === keep) return;
    onInline(site);
    let stop = end.offset;
    while (stop < out.length && /[ \t]/.test(out[stop]!)) stop++;
    if (out[stop] === ';') stop++;
    out = out.slice(0, start.offset) + out.slice(start.offset, stop).replace(/[^\n]/g, ' ') + out.slice(stop);
  });
  return out;
}

// ---- the split ----

const SKIPPED_LAYERS = new Set(['theme', 'base', 'properties']);
const CLASS = /\.((?:\\[0-9a-fA-F]{1,6}\s?|\\[^\n\r\f0-9a-fA-F]|[\w-]|[^\x00-\x7f])+)/g;

function contextOf(node: ChildNode): { context: string; skipped: boolean; theme: boolean } {
  const parts: string[] = [];
  let skipped = false;
  let theme = false;
  for (let cur = node.parent as Container | undefined; cur !== undefined && cur.type !== 'root'; cur = cur.parent as Container | undefined) {
    if (cur.type === 'atrule') {
      const a = cur as AtRule;
      const name = a.name.toLowerCase();
      if (name === 'property' || name === 'keyframes') skipped = true;
      if (name === 'layer') {
        if (SKIPPED_LAYERS.has(a.params.trim())) skipped = true;
        if (a.params.trim() === 'theme') theme = true;
        continue;
      }
      parts.unshift(`@${a.name} ${a.params}`);
    } else if (cur.type === 'rule') {
      parts.unshift((cur as postcss.Rule).selector);
    }
  }
  return { context: parts.join(' » '), skipped, theme };
}

/** The candidate a declaration belongs to: the longest candidate class in its nearest enclosing rule that has one. */
function ownerOf(node: ChildNode, candidates: ReadonlySet<string>): string | null {
  for (let cur = node.parent as Container | undefined; cur !== undefined && cur.type !== 'root'; cur = cur.parent as Container | undefined) {
    if (cur.type !== 'rule') continue;
    const names = [...(cur as postcss.Rule).selector.matchAll(CLASS)].map((m) => cssIdentName(m[1]!)).filter((n) => candidates.has(n));
    if (names.length > 0) return names.sort((a, b) => b.length - a.length)[0]!;
  }
  return null;
}

const declKey = (d: Declaration, context: string) => `${context}|${d.prop}:${d.value}${d.important ? '!' : ''}`;
const propOf = (prop: string) => {
  const name = cssIdentName(prop);
  return name.startsWith('--') ? name : name.toLowerCase();
};

interface Split {
  byClass: Map<string, CompiledDecl[]>;
  orphans: string[];
  theme: Map<string, string>;
  nodes: Map<CompiledDecl, Declaration>;
}

function split(css: string, baseline: string, candidates: ReadonlySet<string>): Split {
  const seen = new Map<string, number>();
  postcss.parse(baseline, { map: false }).walkDecls((d) => {
    const { context } = contextOf(d);
    seen.set(declKey(d, context), (seen.get(declKey(d, context)) ?? 0) + 1);
  });
  const out: Split = { byClass: new Map(), orphans: [], theme: new Map(), nodes: new Map() };
  postcss.parse(css, { map: false }).walkDecls((d) => {
    const { context, skipped, theme } = contextOf(d);
    if (theme) {
      const name = propOf(d.prop);
      if (name.startsWith('--')) out.theme.set(name, d.value);
    }
    if (skipped) return;
    const key = declKey(d, context);
    const left = seen.get(key) ?? 0;
    if (left > 0) {
      seen.set(key, left - 1); // the entry's own CSS: stylelint judges it as source
      return;
    }
    const owner = ownerOf(d, candidates);
    if (owner === null) {
      out.orphans.push(context === '' ? `${d.prop}: ${d.value}` : context);
      return;
    }
    const decl: CompiledDecl = { property: propOf(d.prop), value: d.value, important: d.important === true, context };
    out.nodes.set(decl, d);
    const list = out.byClass.get(owner);
    if (list === undefined) out.byClass.set(owner, [decl]);
    else list.push(decl);
  });
  return out;
}

// ---- the source map: a declaration written as is in a run stylesheet ----

type SourceMap = ReturnType<Awaited<ReturnType<Compile>>['buildSourceMap']>;

async function markWritten(split: Split, map: SourceMap, root: string, runStylesheets: ReadonlySet<string>): Promise<void> {
  const byLine = new Map<number, SourceMap['mappings']>();
  for (const m of map.mappings) {
    const list = byLine.get(m.generatedPosition.line);
    if (list === undefined) byLine.set(m.generatedPosition.line, [m]);
    else list.push(m);
  }
  const real = realOr(root) ?? root;
  const parsed = new Map<string, Root | null>();
  const declsAt = async (file: string, line: number): Promise<Declaration[]> => {
    if (!parsed.has(file)) {
      try {
        parsed.set(file, postcss.parse(await readTextSafe(root, file), { map: false }));
      } catch {
        parsed.set(file, null);
      }
    }
    const out: Declaration[] = [];
    parsed.get(file)?.walkDecls((d) => {
      if (d.source?.start?.line === line) out.push(d);
    });
    return out;
  };
  for (const [decl, node] of split.nodes) {
    const start = node.source?.start;
    if (start === undefined) continue;
    const near = (byLine.get(start.line) ?? []).filter((m) => m.originalPosition !== null).sort((a, b) => Math.abs(a.generatedPosition.column - start.column) - Math.abs(b.generatedPosition.column - start.column))[0];
    const url = near?.originalPosition?.source.url;
    if (near === undefined || url === null || url === undefined) continue;
    const abs = url.startsWith('file://') ? new URL(url).pathname : url;
    const rel = within(real, realOr(abs) ?? abs) ? posix(real, realOr(abs) ?? abs) : null;
    if (rel === null || !runStylesheets.has(rel)) continue;
    const line = near.originalPosition!.line;
    const same = (await declsAt(rel, line)).some((d) => propOf(d.prop) === decl.property && d.value.replace(/\s+/g, ' ').trim() === decl.value.replace(/\s+/g, ' ').trim());
    if (same) decl.written = { file: rel, line };
  }
}

// ---- the build ----

/** tailwindcss from packageDir, once its version is inside compat.json's range: the JS isn't loaded otherwise. */
async function loadTailwind(p: WebProject, entry: string): Promise<{ compile: Compile; version: string }> {
  const pkg = await toolPackage(p.dir, 'tailwindcss');
  if (pkg === null) throw new ToolMissingError('tailwindcss', `${entry} imports tailwindcss, which isn't installed in ${posix(p.root, p.dir) || '.'}`);
  if (pkg.version === null) throw new ToolMissingError('tailwindcss', "tailwindcss's package.json names no version, so izzy-ds can't check it");
  const range = (await loadCompat()).tools.tailwindcss;
  if (range === undefined) throw new ToolMissingError('tailwindcss', 'compat.json gives no range for tailwindcss');
  const issue = versionRangeIssue('tailwindcss', pkg.version, range);
  if (issue !== null) throw new ToolMissingError('tailwindcss', issue);
  const mod = await importFromProject<{ compile?: unknown }>(p.dir, 'tailwindcss');
  if (typeof mod.compile !== 'function') throw new ToolMissingError('tailwindcss', `tailwindcss ${pkg.version} has no compile() izzy-ds can use`);
  return { compile: mod.compile as Compile, version: pkg.version };
}

async function compileOnce(compile: Compile, p: WebProject, entry: string, keepInline: string | null, onInline: (s: InlineSource) => void, onUtility: () => void) {
  const l = loaders(p, entry, keepInline, onInline, onUtility);
  const file = await l.entryText();
  const text = stripInline(file.path, file.content, p.root, keepInline, onInline, onUtility);
  try {
    return await compile(text, { base: path.dirname(file.path), from: file.path, loadStylesheet: l.loadStylesheet, loadModule: l.loadModule });
  } catch (err) {
    throw new TailwindCompileError(entry, firstLine(err));
  }
}

function apiCall<T>(entry: string, version: string, run: () => T): T {
  try {
    return run();
  } catch (err) {
    if (err instanceof TypeError) throw new ToolMissingError('tailwindcss', `tailwindcss ${version} doesn't have the compile API izzy-ds uses (${firstLine(err)})`);
    throw new TailwindCompileError(entry, firstLine(err));
  }
}

/**
 * Compiles `entry` (repo-relative) once and builds `candidates` in one batch. Throws TailwindCompileError (the entry
 * doesn't compile, or a loader refused a file), ToolMissingError / ToolRefusedError (tailwindcss missing, outside its
 * range, without the API, or refused), and an Error for a declaration no candidate owns.
 */
export async function buildTailwind(p: WebProject, entry: string, candidates: readonly string[], runStylesheets: ReadonlySet<string>): Promise<TailwindBuild> {
  const { compile, version } = await loadTailwind(p, entry);
  const inlineSources: InlineSource[] = [];
  let utilities = false;
  const compiler = await compileOnce(compile, p, entry, null, (s) => inlineSources.push(s), () => (utilities = true));
  if (typeof compiler?.build !== 'function') throw new ToolMissingError('tailwindcss', `tailwindcss ${version} doesn't have the compile API izzy-ds uses (no build())`);
  if ((compiler.features & FEATURE_UTILITIES) === 0) throw new NoUtilitiesError(entry);
  const set = new Set(candidates);
  const baseline = apiCall(entry, version, () => compiler.build([]));
  const css = apiCall(entry, version, () => compiler.build([...set]));
  const parts = split(css, baseline, set);
  if (parts.orphans.length > 0) throw new TailwindCompileError(entry, `Tailwind generated "${parts.orphans[0]}" for no class izzy-ds found`);
  if (utilities) await markWritten(parts, apiCall(entry, version, () => compiler.buildSourceMap()), p.root, runStylesheets);

  // each @source inline(…) at-rule alone: what its own compile's baseline adds to the stylesheets' own CSS
  const inline: { site: ClassSite; decls: CompiledDecl[] }[] = [];
  const unique = [...new Map(inlineSources.map((s) => [s.key, s])).values()];
  for (const source of unique) {
    const alone = await compileOnce(compile, p, entry, source.key, () => {}, () => {});
    const generated = apiCall(entry, version, () => alone.build([]));
    const classes = new Set<string>();
    postcss.parse(generated, { map: false }).walkRules((r) => {
      for (const m of r.selector.matchAll(CLASS)) classes.add(cssIdentName(m[1]!));
    });
    const own = split(generated, baseline, classes);
    for (const [token, decls] of own.byClass) {
      inline.push({ site: { file: source.file, line: source.line, column: source.column, symbol: '@source inline', token, group: `s:${source.key}` }, decls });
    }
  }

  // what the candidates' custom properties feed, closed over their aliases (Tailwind's --tw-* slots among them)
  const facts = emptyFacts();
  const root = postcss.root();
  for (const decls of parts.byClass.values()) {
    const rule = postcss.rule({ selector: `.c${root.nodes.length}` });
    for (const d of decls) rule.append(postcss.decl({ prop: d.property, value: d.value }));
    if (rule.nodes.length > 0) root.append(rule);
  }
  addStyleFacts(root, facts);
  return { entry, version, byClass: parts.byClass, inline, theme: parts.theme, facts };
}

/** The entry compiles, but loads none of Tailwind's utilities: there is nothing to judge the classes against. */
export class NoUtilitiesError extends Error {
  readonly entry: string;
  constructor(entry: string) {
    super(`${entry} doesn't load Tailwind's utilities (no @import "tailwindcss" or @tailwind utilities reaches them), so no Tailwind class was judged`);
    this.name = 'NoUtilitiesError';
    this.entry = entry;
  }
}

// ---- @apply classes ----

/** Each class of each `@apply` in a parsed stylesheet or markup file, where it is written. */
export function applySitesOf(file: string, parsed: Root | postcss.Document): ClassSite[] {
  const sites: ClassSite[] = [];
  parsed.walkAtRules((rule: AtRule) => {
    if (cssIdentName(rule.name).toLowerCase() !== 'apply') return;
    const start = rule.source?.start;
    if (start === undefined) return;
    const symbol = selectorChain(rule);
    // the params start after `@`, the name and what separates them; a class's place is its offset in them
    const head = 1 + rule.name.length + (rule.raws.afterName ?? ' ').length;
    const raw = (rule.raws as { params?: { raw?: string } }).params?.raw ?? rule.params;
    for (const m of raw.matchAll(/\S+/g)) {
      const token = m[0];
      if (!applyTokens(token).includes(token)) continue; // `!important`
      const before = raw.slice(0, m.index);
      const breaks = before.split('\n');
      const line = start.line + breaks.length - 1;
      const column = breaks.length === 1 ? start.column + head + m.index : breaks.at(-1)!.length + 1;
      sites.push({ file, line, column, symbol, token, group: `a:${start.line}:${start.column}`, apply: true });
    }
  });
  return sites;
}

function selectorChain(node: ChildNode): string {
  const chain: string[] = [];
  for (let cur = node.parent as Container | undefined; cur !== undefined && cur.type !== 'root'; cur = cur.parent as Container | undefined) {
    if (cur.type === 'rule') chain.unshift((cur as postcss.Rule).selector);
  }
  return chain.length === 0 ? '(root)' : chain.join(' > ');
}

/** The feeds of a build merged into the run's, closed over both runs' aliases (as collectScope closes a run's). */
export function mergedFeeds(build: TailwindBuild, run: { feeds: Feeds; aliases?: Aliases }): Feeds {
  const feeds = new Map<string, Set<FeedKey>>();
  for (const source of [run.feeds, build.facts.feeds]) {
    for (const [name, keys] of source) feeds.set(name, new Set([...(feeds.get(name) ?? []), ...keys]));
  }
  const aliases: Aliases = new Map();
  for (const source of [run.aliases ?? new Map(), build.facts.aliases]) {
    for (const [name, list] of source) aliases.set(name, [...(aliases.get(name) ?? []), ...list]);
  }
  propagateFeeds(feeds, aliases);
  return feeds;
}
