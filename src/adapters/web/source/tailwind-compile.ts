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
import { inNodeModulesFolder } from '../../../check/git.js';
import { coveringEntry, locatePackage, PackageReadRefused, projectBound, trustBoundary } from '../packages.js';
import type { WebProject } from '../project.js';
import { importFromProject, toolPackage, ToolMissingError, versionRangeIssue } from '../tools.js';
import { cssAtRule, cssIdentName, isLessNonAtRule, selectedClasses } from './css-ident.js';
import { asciiLower, hasVarFunction, soleKeyword, soleName, soleString } from './css-tokens.js';
import { guardOfNode, mixedBlock, type BlockNode, type EnclosingNode, type GuardMemo } from './motion-check.js';
import { addStyleFacts, emptyFacts, propagateFeeds, registeredName, type Alias, type Aliases, type PreprocessorNode, type StyleFacts } from './preprocessor.js';
import { childRunner, routedRefusal, type ChildRefusal } from './preprocessor-compile.js';
import { groupsOf } from './constrained.js';
import { applyTokens } from './tailwind.js';
import type { ClassSite } from './templates/index.js';
import type { FeedKey, Feeds } from './value-check.js';

/** A declaration Tailwind generated for a candidate. */
export interface CompiledDecl {
  property: string; // as the browser reads it (cssIdentName), lowercased unless a custom property
  value: string;
  important: boolean;
  context: string; // its at-rules and selector, outermost first, for the message
  // the same at-rules and selectors, one entry each (PR #16 round 5, row 9): the sibling check compares conditions by
  // them, never by splitting `context`, whose text a selector can hold (`[data-key="a » b"]`)
  chain: string[];
  written?: { file: string; line: number }; // copied as is from a run stylesheet (buildSourceMap): judged there by stylelint
}
/**
 * A custom property the compiled CSS registers (PR #16 round 9, second follow-up; round 10, rows 4 and 5): a valid
 * universal-syntax (`"*"`) registration, as its `@property` rule says, whether it inherits and its `initial-value` (null
 * when it has none: guaranteed-invalid where nothing sets it); or `undecided`, one the reader can't validate (a typed
 * syntax, whose values it doesn't parse, or a rule nested where a condition or a layer decides it), which decides
 * nothing, so a transition that reads it is skipped.
 */
export type RegisteredProperty = { inherits: boolean; initial: string | null } | { undecided: true };
export interface TailwindBuild {
  entry: string;
  version: string;
  // each candidate's own declarations, in output order; absent: it generates nothing. Its keys come in the order Tailwind
  // emits the candidates, the cascade of its single-class rules (the motion rules read it: tailwind-motion.ts)
  byClass: ReadonlyMap<string, readonly CompiledDecl[]>;
  inline: readonly { site: ClassSite; decls: readonly CompiledDecl[] }[]; // what each `@source inline(…)` generates
  theme: ReadonlyMap<string, string>; // the build's `@layer theme` definitions (the locals a use resolves to)
  facts: StyleFacts; // the candidates' rules: what each custom property feeds, closed over their aliases
  resolved: string[]; // the repo stylesheets the loader returned, repo-relative, outside node_modules
  unscanned: UnscannedDecl[]; // the declarations of a loaded repo file the run doesn't scan: judged there (round 3 row 3)
  offScale: ReadonlyMap<string, OffScale>; // classes only Tailwind's default theme builds (empty without `themeVars`)
  properties: ReadonlyMap<string, RegisteredProperty>; // the build's registered custom properties (the motion rules read them)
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
    const name = asciiLower(cssIdentName(n.name));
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
function loaders(p: WebProject, entry: string, keepInline: string | null, onInline: (site: InlineSource) => void, onUtility: () => void, dropResets = false) {
  const bound = projectBound(p.dir, p.root);
  const readRoots = (bound.readRoots ?? [p.root]).map(realOr).filter((r): r is string => r !== null);
  const repo = realOr(p.root) ?? p.root;
  const packages: string[] = []; // the real directories of the packages a bare import resolved into
  const resolved = new Set<string>(); // the real path of every stylesheet returned, the entry's included (re-review 1)
  const resolvers: StyleResolvers = { forPackage: new Map() };
  const guard = { total: 0 };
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

  // PR #14 row 8: a package resolves from its importer's folder, as Node does (a pnpm package's own dependency sits
  // beside it in .pnpm; npm nests a version only its importer gets), within the project's bound
  const bare = (id: string, base: string): string => {
    const name = id.split('/').slice(0, id.startsWith('@') ? 2 : 1).join('/');
    let found;
    try {
      found = locatePackage(base, name, bound);
    } catch (err) {
      if (err instanceof PackageReadRefused) throw new Error(`izzy-ds doesn't read ${id}: ${err.file} ${err.reason ?? 'leads outside the repo'}`);
      throw err;
    }
    if (found === null) throw new Error(`${id} isn't installed for ${within(repo, path.resolve(base)) ? posix(p.root, path.resolve(base)) || '.' : base}`);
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
      abs = bare(id, base);
    }
    const shown = within(repo, path.resolve(abs)) ? posix(p.root, path.resolve(abs)) : id;
    const file = await read(abs, shown);
    resolved.add(file.path);
    guardSources(file.content, shown, guard);
    const content = stripInline(file.path, file.content, p.root, keepInline, onInline, onUtility);
    return { path: file.path, base: path.dirname(file.path), content: dropResets ? blankResets(content) : content };
  };

  const loadModule = async (id: string, base: string, hint: 'plugin' | 'config') => {
    if (id.startsWith('.') || path.isAbsolute(id) || id.startsWith('#')) {
      throw new Error(`Tailwind @${hint} ${id} runs JavaScript from the repo; izzy-ds doesn't run it`);
    }
    const mod = await importFromProject<Record<string, unknown>>(base, id, p.root); // from the importer, as a stylesheet (row 8)
    return { path: id, base, module: (mod.default ?? mod) as unknown };
  };

  const entryText = async () => {
    const file = await read(path.join(p.root, entry), entry);
    resolved.add(file.path);
    guardSources(file.content, entry, guard);
    return file;
  };
  return { loadStylesheet, loadModule, entryText, resolved };
}

// ---- @source brace expansions (PR #14 row 2) ----

const PER_DIRECTIVE = 10_000;
const PER_ENTRY = 50_000;

// How many classes a brace pattern expands to (`{a,b}` lists, `{1..9}` and `{100..900..100}` ranges, nested), or an
// issue: a range bound or step that isn't a safe integer, a step of 0. Counts saturate far above the limits.
function expansions(pattern: string): number {
  const open = pattern.indexOf('{');
  if (open === -1) return 1;
  let depth = 0;
  let close = -1;
  for (let i = open; i < pattern.length; i++) {
    if (pattern[i] === '{') depth++;
    else if (pattern[i] === '}' && --depth === 0) {
      close = i;
      break;
    }
  }
  if (close === -1) return 1; // unbalanced: Tailwind takes it as text
  const inner = pattern.slice(open + 1, close);
  const parts: string[] = [];
  let start = 0;
  depth = 0;
  for (let i = 0; i < inner.length; i++) {
    if (inner[i] === '{') depth++;
    else if (inner[i] === '}') depth--;
    else if (inner[i] === ',' && depth === 0) {
      parts.push(inner.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(inner.slice(start));
  let group: number;
  const range = parts.length === 1 ? /^(-?\d+)\.\.(-?\d+)(?:\.\.(-?\d+))?$/.exec(parts[0]!.trim()) : null;
  if (range !== null) {
    for (const bound of [range[1]!, range[2]!]) {
      if (!Number.isSafeInteger(Number(bound))) throw new SourceIssue(`has a range bound that isn't a safe integer (${bound})`);
    }
    const step = range[3] === undefined ? 1 : Number(range[3]);
    if (!Number.isSafeInteger(step)) throw new SourceIssue(`has a range step that isn't a safe integer (${range[3]})`);
    if (step === 0) throw new SourceIssue('has a range step of 0');
    group = Math.floor(Math.abs(Number(range[2]) - Number(range[1])) / Math.abs(step)) + 1;
  } else {
    group = parts.reduce((sum, part) => sum + expansions(part), 0);
  }
  return Math.min(group * expansions(pattern.slice(close + 1)), Number.MAX_SAFE_INTEGER);
}
class SourceIssue extends Error {}

/**
 * Refuses, before Tailwind sees a stylesheet, any `@source inline(…)` or `@source not inline(…)` whose brace expansion
 * has a bound or step that isn't a safe integer, a step of 0, more than 10,000 classes, or that takes the entry's total
 * over 50,000: Tailwind expands them in memory, and `p-{9007199254740992..9007199254740994}` never ends.
 */
function guardSources(text: string, shown: string, guard: { total: number }): void {
  if (!/@source\b/i.test(text)) return;
  let root: Root;
  try {
    root = postcss.parse(text, { map: false });
  } catch {
    return; // Tailwind reports it
  }
  root.walkAtRules((rule: AtRule) => {
    if (asciiLower(cssIdentName(rule.name)) !== 'source') return;
    const m = /^(not\s+)?inline\s*\(\s*(["'])([\s\S]*)\2\s*\)\s*$/i.exec(rule.params.trim());
    if (m === null) return;
    const where = `${shown}:${rule.source?.start?.line ?? 0}: @source ${m[1] === undefined ? '' : 'not '}inline(…)`;
    let count = 0;
    try {
      for (const pattern of m[3]!.split(/\s+/).filter((x) => x !== '')) count = Math.min(count + expansions(pattern), Number.MAX_SAFE_INTEGER);
    } catch (err) {
      if (err instanceof SourceIssue) throw new Error(`${where} ${err.message}`);
      throw err;
    }
    if (count > PER_DIRECTIVE) throw new Error(`${where} expands to ${count} classes, more than ${PER_DIRECTIVE}`);
    guard.total += count;
    if (guard.total > PER_ENTRY) throw new Error(`${where}: the @source inline directives expand to ${guard.total} classes in all, more than ${PER_ENTRY}`);
  });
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
    if (asciiLower(cssIdentName(rule.name)) !== 'source' || !/^inline\s*\(/i.test(rule.params.trim())) return;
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

function contextOf(node: ChildNode): { context: string; chain: string[]; skipped: boolean; theme: boolean } {
  const parts: string[] = [];
  let skipped = false;
  let theme = false;
  for (let cur = node.parent as Container | undefined; cur !== undefined && cur.type !== 'root'; cur = cur.parent as Container | undefined) {
    if (cur.type === 'atrule') {
      const a = cur as AtRule;
      const name = asciiLower(a.name);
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
  return { context: parts.join(' » '), chain: parts, skipped, theme };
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

/**
 * Each candidate a rule of `css` with a declaration selects (selectedClasses: every class of the selector list and of
 * each enclosing rule, never one a selector only refers to), before any baseline subtraction: the classes that emit any
 * CSS (PR #15 second Codex review: `.p-4, .custom-padding` emits for both; `:not(.p-4)` for neither).
 */
function emittersOf(css: string, candidates: ReadonlySet<string>): Set<string> {
  const out = new Set<string>();
  const selected = new Map<postcss.Rule, string[]>();
  postcss.parse(css, { map: false }).walkDecls((d) => {
    for (let cur = d.parent as Container | undefined; cur !== undefined && cur.type !== 'root'; cur = cur.parent as Container | undefined) {
      if (cur.type !== 'rule') continue;
      const rule = cur as postcss.Rule;
      let classes = selected.get(rule);
      if (classes === undefined) {
        classes = selectedClasses(rule.selector);
        selected.set(rule, classes);
      }
      for (const name of classes) if (candidates.has(name)) out.add(name);
    }
  });
  return out;
}

/** The class names in the selectors of `css`. */
function selectorClasses(css: string): Set<string> {
  const classes = new Set<string>();
  postcss.parse(css, { map: false }).walkRules((r) => {
    for (const m of r.selector.matchAll(CLASS)) classes.add(cssIdentName(m[1]!));
  });
  return classes;
}

const declKey = (d: Declaration, context: string) => `${context}|${d.prop}:${d.value}${d.important ? '!' : ''}`;
const propOf = (prop: string) => {
  const name = cssIdentName(prop);
  return name.startsWith('--') ? name : asciiLower(name);
};

interface Split {
  byClass: Map<string, CompiledDecl[]>;
  orphans: string[];
  theme: Map<string, string>;
  nodes: Map<CompiledDecl, Declaration>;
  unscanned: UnscannedDecl[]; // round 4 row 3: a repo file's theme, base, keyframes or @property rule a class wrote
}

/**
 * The entry's own output (`build([])`), split by where each rule is written (re-review 1): `covered`, a rule in a
 * stylesheet the run scans (the source pass judges it there, and its `@apply` classes are candidates), subtracted from
 * the build; `other`, a rule from anywhere else (a CSS package), never subtracted: a class that owns it is judged with
 * it, and one no class owns is left alone. Without a source map every rule is `other`.
 */
export interface Baseline {
  covered: Map<string, number>;
  other: Map<string, number>;
  unscanned: Map<string, number>; // round 3 row 3: a repo file's rule the run doesn't scan: judged here, at that file
  unscannedDecls: UnscannedDecl[];
}
/** A declaration of a loaded repo stylesheet the run doesn't scan (round 3 row 3): judged by the Tailwind check there. */
export interface UnscannedDecl {
  file: string; // repo-relative
  line: number;
  selector: string; // its rule's context, for the symbol
  property: string;
  value: string;
}
// Where a declaration of the output is written: `covered` (a stylesheet the run scans), `kit` (the kit's own CSS
// output), `unscanned` (any other repository content: repoContent), or `other` (an installed package's CSS).
type Origin = { kind: 'covered' } | { kind: 'kit'; file: string } | { kind: 'unscanned'; file: string } | { kind: 'other' };
// `skip`: never judged as a property (an @property rule's syntax and inherits descriptors; Tailwind's restatement of a
// repo @property's initial-value, judged at the @property itself)
type Placed = { kind: 'covered' | 'other' | 'skip' } | { kind: 'unscanned'; decl: UnscannedDecl };

// The repo file and line Tailwind wrote a node of its output from, by its source map: the nearest mapping on the node's
// own generated line.
function originOf(byLine: ReadonlyMap<number, SourceMap['mappings']>, node: ChildNode): { file: string; line: number } | null {
  const start = node.source?.start;
  if (start === undefined) return null;
  const near = (byLine.get(start.line) ?? []).filter((m) => m.originalPosition !== null).sort((a, b) => Math.abs(a.generatedPosition.column - start.column) - Math.abs(b.generatedPosition.column - start.column))[0];
  const url = near?.originalPosition?.source.url;
  if (url === null || url === undefined) return null;
  const abs = url.startsWith('file://') ? new URL(url).pathname : url;
  return { file: realOr(abs) ?? abs, line: near!.originalPosition!.line };
}

/**
 * Where each declaration of one build's output is written, from that build's source map. Trust is decided per
 * declaration, from the declaration's own origin, never from the rule Tailwind merged it into (PR #14 round 5 row 2:
 * a repo file's `@theme` variable lands in the `:root, :host` rule of Tailwind's own theme); a declaration with no
 * origin is repo content (fail closed), judged where its rule comes from when that is a repo file, else at the entry.
 * In the kit's own output only a registry token's own custom property is covered (round 4 row 5): anything else written
 * there is judged as source, like an unscanned file's. In a repo file's `@property` rule, at any depth, the
 * `initial-value` is a definition of the registered name and its other descriptors are never judged (round 5 row 4);
 * Tailwind restates a top-level one's initial-value in its `@layer properties` fallback, from the @property's own
 * position, which is skipped: the @property is judged once, at its initial-value.
 */
function placerOf(
  map: SourceMap | null,
  classify: (file: string) => Origin,
  registryNames: ReadonlySet<string>,
  unmapped: (rule: { file: string; line: number } | null) => { file: string; line: number },
): (d: Declaration, context: string) => Placed {
  const byLine = new Map<number, SourceMap['mappings']>();
  for (const m of map?.mappings ?? []) {
    const list = byLine.get(m.generatedPosition.line);
    if (list === undefined) byLine.set(m.generatedPosition.line, [m]);
    else list.push(m);
  }
  const origin = (node: ChildNode) => originOf(byLine, node);
  // per output: each repo @property's origin, name and initial-value, which Tailwind's fallback restates
  const registrations = new WeakMap<Root, Set<string>>();
  const registered = (root: Root): Set<string> => {
    let keys = registrations.get(root);
    if (keys === undefined) {
      keys = new Set();
      registrations.set(root, keys);
      root.walkAtRules((a) => {
        const name = registeredName(a as unknown as PreprocessorNode);
        const at = name === null ? null : origin(a);
        if (name === null || at === null) return;
        a.each((child) => {
          if (child.type === 'decl' && asciiLower(cssIdentName(child.prop)) === 'initial-value') keys!.add(`${at.file}\0${at.line}\0${name}\0${child.value}`);
        });
      });
    }
    return keys;
  };
  const ruleOf = (d: Declaration): ChildNode | null => {
    for (let cur = d.parent as Container | undefined; cur !== undefined && cur.type !== 'root'; cur = cur.parent as Container | undefined) {
      if (cur.type === 'rule') return cur as ChildNode;
    }
    return null;
  };
  return (d, context) => {
    const own = origin(d);
    if (own === null) {
      const rule = ruleOf(d);
      const at = unmapped(rule === null ? null : origin(rule));
      return { kind: 'unscanned', decl: { file: at.file, line: at.line, selector: context, property: propOf(d.prop), value: d.value } };
    }
    const where = classify(own.file);
    if (where.kind === 'covered' || where.kind === 'other') return { kind: where.kind };
    let property = propOf(d.prop);
    const name = registeredName(d.parent as unknown as PreprocessorNode);
    if (name !== null) {
      if (property !== 'initial-value') return { kind: 'skip' };
      property = name;
    } else if (property.startsWith('--') && registered(d.root()).has(`${own.file}\0${own.line}\0${property}\0${d.value}`)) {
      return { kind: 'skip' };
    }
    if (where.kind === 'kit' && registryNames.has(property)) return { kind: 'covered' };
    return { kind: 'unscanned', decl: { file: where.file, line: own.line, selector: context, property, value: d.value } };
  };
}

function baselineOf(css: string, place: (d: Declaration, context: string) => Placed): Baseline {
  const out: Baseline = { covered: new Map(), other: new Map(), unscanned: new Map(), unscannedDecls: [] };
  postcss.parse(css, { map: false }).walkDecls((d) => {
    const { context } = contextOf(d);
    const key = declKey(d, context);
    const where = place(d, context);
    if (where.kind === 'skip') return;
    const into = where.kind === 'covered' ? out.covered : where.kind === 'unscanned' ? out.unscanned : out.other;
    into.set(key, (into.get(key) ?? 0) + 1);
    // round 4 row 3: a repo file's rule is judged in any context (base, theme, properties, keyframes): the exclusions are
    // for a package's rules and Tailwind's own
    if (where.kind === 'unscanned') out.unscannedDecls.push(where.decl);
  });
  return out;
}

/**
 * The custom properties an output registers (PR #16 round 9, second follow-up; round 10, rows 4 and 5). A rule CSS
 * ignores is ignored (CSS Properties and Values API 1: no `syntax`, `inherits` other than true or false, or a typed syntax
 * with no `initial-value`), and so is one inside a style rule, which a browser drops (Chromium 143, probed). Its prelude
 * and descriptors are read on CSS tokens, whole (round 11, row 3): the prelude one custom property name; `syntax` one
 * string, decoded (`"\2a"` is `"*"`); `inherits` one identifier, decoded and folded (`f\61lse`, `FALSE`); descriptor
 * names decoded and folded. A descriptor whose value is anything else (`inherits: false x`, `syntax: *`) is invalid, as
 * Chromium 143 drops it (probed), so one written again later stands. Of the rest:
 * - a top-level universal-syntax (`"*"`) rule is honoured, the last one of a name winning, its `initial-value` read as
 *   written (one holding a `var()` is undecided: an initial value is never substituted);
 * - a rule with a typed syntax makes its name undecided, whatever else registers it: the reader doesn't parse the
 *   values a type accepts, so it can't tell whether a value, its initial one or one a class assigns, is valid;
 * - one nested in an at-rule (`@supports`, `@media`, `@layer`) does too: a browser honours it where the condition
 *   holds, with layer order between rules of one name (css-cascade-5), which the source can't tell. Never read as
 *   unregistered.
 * Read iteratively (postcss's walk), linear in the output.
 */
// One class for each slot family the motion rules read (round 10, row 13), each built under any theme: duration, ease,
// scale, rotate, translate, skew and transform.
const SLOT_PROBES = ['duration-0', 'ease-linear', 'scale-100', 'rotate-x-0', 'translate-x-px', 'skew-x-0', 'transform'];

export function registeredProperties(root: Root): Map<string, RegisteredProperty> {
  const honoured = new Map<string, { inherits: boolean; initial: string | null }>();
  const undecided = new Set<string>();
  // where a container stands (PR #16 round 11, row 9): at the top level, nested in at-rules only, or inside a style rule,
  // each container's read once and kept, so many rules deep in one nesting cost one walk of it, not one each (one walk
  // per rule was quadratic in the depth: 13.7 times the time for 4 times the input)
  const places = new WeakMap<Container, 'top' | 'nested' | 'rule'>();
  const placeOf = (from: Container | undefined): 'top' | 'nested' | 'rule' => {
    const path: Container[] = [];
    let place: 'top' | 'nested' | 'rule' = 'top';
    for (let at = from; at !== undefined && at.type !== 'root'; at = at.parent as Container | undefined) {
      const known = places.get(at);
      if (known !== undefined) {
        place = known;
        break;
      }
      path.push(at);
    }
    for (let i = path.length - 1; i >= 0; i--) {
      const at = path[i]!;
      place = place === 'rule' || at.type === 'rule' ? 'rule' : 'nested';
      places.set(at, place);
    }
    return place;
  };
  root.walkAtRules((node) => {
    const at = cssAtRule(node.name, node.params, node.raws.afterName);
    if (asciiLower(at.name) !== 'property') return;
    const name = soleName(at.params);
    if (name === null || !name.startsWith('--')) return; // `@property --x junk`, or no custom property name: invalid
    const where = placeOf(node.parent as Container | undefined);
    if (where === 'rule') return; // inside a style rule: dropped
    const nested = where === 'nested';
    let syntax: string | undefined;
    let inherits: boolean | undefined;
    let initial: string | null = null;
    node.each((child) => {
      if (child.type !== 'decl') return;
      const descriptor = asciiLower(cssIdentName(child.prop));
      if (descriptor === 'syntax') syntax = soleString(child.value) ?? syntax;
      else if (descriptor === 'inherits') {
        const word = soleKeyword(child.value);
        if (word === 'true' || word === 'false') inherits = word === 'true';
      } else if (descriptor === 'initial-value') initial = child.value.trim();
    });
    if (syntax === undefined || inherits === undefined) return; // invalid: ignored
    const universal = syntax.replace(/^[ \t\n\r\f]+|[ \t\n\r\f]+$/g, '') === '*'; // the string's own whitespace trimmed
    if (!universal && initial === null) return; // a typed syntax needs an initial-value: invalid, ignored
    if (!universal || nested || (initial !== null && hasVarFunction(initial))) undecided.add(name);
    else honoured.set(name, { inherits, initial });
  });
  const out = new Map<string, RegisteredProperty>(honoured);
  for (const name of undecided) out.set(name, { undecided: true });
  return out;
}

function split(css: string, baseline: Baseline, candidates: ReadonlySet<string>, place: (d: Declaration, context: string) => Placed): Split {
  // an unscanned file's rule is judged at that file (unscannedDecls), never again at a class that uses it
  const seen = new Map(baseline.covered);
  for (const [k, n] of baseline.unscanned) seen.set(k, (seen.get(k) ?? 0) + n);
  const other = new Map(baseline.other);
  const root = postcss.parse(css, { map: false });
  const out: Split = { byClass: new Map(), orphans: [], theme: new Map(), nodes: new Map(), unscanned: [] };
  root.walkDecls((d) => {
    const { context, chain, skipped, theme } = contextOf(d);
    if (theme) {
      const name = propOf(d.prop);
      if (name.startsWith('--')) out.theme.set(name, d.value);
    }
    const key = declKey(d, context);
    const left = seen.get(key) ?? 0;
    if (left > 0) {
      seen.set(key, left - 1); // the entry's own CSS: stylelint judges it as source, or the Tailwind check at its file
      return;
    }
    if (skipped) {
      // theme variables, base styles, keyframes and @property a class makes Tailwind write: a package's or Tailwind's
      // own are left alone; a repo file's are judged at that file (round 4 row 3), and a run stylesheet's by stylelint
      const where = place(d, context);
      if (where.kind === 'unscanned') out.unscanned.push(where.decl);
      return;
    }
    const owner = ownerOf(d, candidates);
    if (owner === null) {
      const rest = other.get(key) ?? 0;
      if (rest > 0) {
        other.set(key, rest - 1); // a CSS package's own rule no class uses
        return;
      }
      out.orphans.push(context === '' ? `${d.prop}: ${d.value}` : context);
      return;
    }
    const decl: CompiledDecl = { property: propOf(d.prop), value: d.value, important: d.important === true, context, chain };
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

// ---- Tailwind's default scale (off-scale) ----

/**
 * A stylesheet with every theme namespace reset (`--<namespace>-*: initial`, `--*: initial`) in an `@theme` block
 * blanked, line breaks kept: compiled so, the project's entry builds Tailwind's default scale under its own utilities,
 * variants, plugins and prefix. The kit's `tailwind.css` stays imported (its token mapping changes nothing here); a reset
 * the project wrote itself is blanked too, so a default it removed by hand is reported as well.
 */
export function blankResets(text: string): string {
  if (!/@theme\b/i.test(text) || !/-\*\s*:/.test(text)) return text;
  let root: Root;
  try {
    root = postcss.parse(text, { map: false });
  } catch {
    return text; // Tailwind reports it
  }
  let out = text;
  root.walkAtRules((rule: AtRule) => {
    if (asciiLower(cssIdentName(rule.name)) !== 'theme') return;
    rule.walkDecls((d) => {
      if (!/^--(?:[\w-]*-)?\*$/.test(d.prop)) return;
      const start = d.source?.start?.offset;
      const end = d.source?.end?.offset;
      if (start === undefined || end === undefined) return;
      let stop = end;
      while (stop < out.length && /[ \t]/.test(out[stop]!)) stop++;
      if (out[stop] === ';') stop++;
      out = out.slice(0, start) + out.slice(start, stop).replace(/[^\n]/g, ' ') + out.slice(stop);
    });
  });
  return out;
}

/** A class the project builds to nothing that Tailwind's default theme builds: what it sets there, and what to use instead. */
export interface OffScale {
  property: string; // the first constrained property Tailwind's default theme gives it (else its first property)
  value: string; // that declaration's value, the default theme's variables resolved
  root: string; // the shortest utility root of the class (`p` for `md:p-4`), for a message without suggestions
  negative: boolean; // a negative utility (`-m-4`): ranked by its size, its suggestions written with the sign
  suggestions: { utility: string; themeVar: string }[]; // the kit's token utilities of the class's root, built by the project
}

// The theme namespaces the kit's tailwind.css maps registry tokens into (tailwindName), by the property they serve.
const KIT_NAMESPACES = ['--color', '--spacing', '--radius', '--text', '--font', '--font-weight', '--tracking', '--leading', '--shadow', '--ease'];
const BY_PROPERTY: Record<string, string[]> = {
  'font-size': ['--text'], 'font-weight': ['--font-weight'], 'font-family': ['--font'], 'line-height': ['--leading'],
  'letter-spacing': ['--tracking'], 'transition-timing-function': ['--ease'],
};
const BY_GROUP: Record<string, string[]> = { color: ['--color'], space: ['--spacing'], size: ['--spacing'], radius: ['--radius'], shadow: ['--shadow'] };
function namespacesFor(property: string): string[] {
  return BY_PROPERTY[property] ?? groupsOf(property).flatMap((g) => BY_GROUP[g] ?? []);
}
// The namespace a theme variable belongs to: the longest one it starts with (`--font-weight-bold` isn't `--font`'s).
const namespaceOf = (themeVar: string) => KIT_NAMESPACES.filter((ns) => themeVar.startsWith(`${ns}-`)).sort((a, b) => b.length - a.length)[0];

/** A class token's parts: its variants (`md:hover:`), important marks, a negative sign, and the utility (`p-4`). */
export function classParts(token: string): { variants: string; important: { before: boolean; after: boolean }; negative: boolean; base: string } {
  let depth = 0;
  let cut = 0;
  for (let i = 0; i < token.length; i++) {
    const c = token[i];
    if (c === '[' || c === '(') depth++;
    else if (c === ']' || c === ')') depth--;
    else if (c === ':' && depth === 0) cut = i + 1;
  }
  let base = token.slice(cut);
  const before = base.startsWith('!');
  if (before) base = base.slice(1);
  const after = base.endsWith('!');
  if (after) base = base.slice(0, -1);
  const negative = base.startsWith('-');
  if (negative) base = base.slice(1);
  return { variants: token.slice(0, cut), important: { before, after }, negative, base };
}

function resolveVars(value: string, theme: ReadonlyMap<string, string>): string {
  let out = value;
  for (let i = 0; i < 5 && /var\(/i.test(out); i++) {
    const next = out.replace(/var\(\s*(--[\w-]+)\s*(?:,[^()]*)?\)/g, (m, name: string) => theme.get(name) ?? m);
    if (next === out) break;
    out = next;
  }
  return out;
}

/**
 * The off-scale classes of a build, each with its kit token utilities (those the project's compiler builds): each
 * candidate that emits no CSS at all in the project's build (`emitted`, before any baseline subtraction: a `.p-4` the
 * project writes itself emits its own rule, PR #15 Codex review) and does build under Tailwind's default theme
 * (`defaults`). `splitProject` builds more classes with the project's compiler and splits the output as the batch is.
 */
function offScaleOf(
  candidates: ReadonlySet<string>,
  emitted: ReadonlySet<string>,
  defaults: { byClass: ReadonlyMap<string, readonly CompiledDecl[]>; theme: ReadonlyMap<string, string> },
  themeVars: readonly string[],
  splitProject: (classes: string[]) => Split,
): Map<string, OffScale> {
  const found = new Map<string, OffScale>();
  const tries = new Map<string, { utility: string; themeVar: string; root: string }[]>();
  for (const token of candidates) {
    const decls = defaults.byClass.get(token);
    if (decls === undefined || emitted.has(token)) continue;
    const main = decls.find((d) => !d.property.startsWith('--') && groupsOf(d.property).length > 0) ?? decls.find((d) => !d.property.startsWith('--')) ?? decls[0]!;
    const parts = classParts(token);
    const segments = parts.base.split('-');
    const roots = segments.slice(0, -1).map((_, i) => segments.slice(0, segments.length - 1 - i).join('-')); // longest first
    const namespaces = new Set(namespacesFor(main.property));
    const vars = themeVars.filter((v) => namespaces.has(namespaceOf(v) ?? ''));
    const list: { utility: string; themeVar: string; root: string }[] = [];
    for (const root of roots) {
      for (const themeVar of vars) {
        const rest = themeVar.slice(namespaceOf(themeVar)!.length + 1);
        const utility = `${parts.variants}${parts.important.before ? '!' : ''}${parts.negative ? '-' : ''}${root}-${rest}${parts.important.after ? '!' : ''}`;
        list.push({ utility, themeVar, root });
      }
    }
    tries.set(token, list);
    found.set(token, { property: main.property, value: resolveVars(main.value, defaults.theme), root: segments[0]!, negative: parts.negative, suggestions: [] });
  }
  const asked = [...new Set([...tries.values()].flat().map((t) => t.utility))];
  if (asked.length > 0) {
    const built = splitProject(asked).byClass;
    for (const [token, list] of tries) {
      // the longest root whose token utilities the project builds: `bg-red-500` gives `bg-…`, never `bg-red-…`
      const roots = [...new Set(list.map((t) => t.root))];
      const root = roots.find((r) => list.some((t) => t.root === r && built.has(t.utility)));
      if (root === undefined) continue;
      found.get(token)!.suggestions = list.filter((t) => t.root === root && built.has(t.utility)).map(({ utility, themeVar }) => ({ utility, themeVar }));
    }
  }
  return found;
}

// ---- the build ----

/**
 * Whether a stylesheet's real path is repository content, which the Tailwind check judges in any context, rather than
 * an installed package's (PR #14 round 5 row 3): in the repo, and outside node_modules or under a node_modules folder
 * git tracks there. "Package" is the tool guard's own rule (packages.ts `trustBoundary` and `coveringEntry` over the
 * shared `trackedNodeModulesSync` listing: node_modules folders and tracked paths compared folded, a tracked entry
 * covering everything beneath it). A tracked file under node_modules is still loaded, as CSS, but judged as source.
 * Anything outside the repo is a package only where the loader's own boundary lets it be read at all. git failing in a
 * work tree throws, as it does for the tool guard.
 */
function repoContent(root: string): (file: string) => boolean {
  const repo = realOr(root) ?? root;
  let boundary: ReturnType<typeof trustBoundary> | undefined;
  return (file) => {
    if (!within(repo, file)) return false;
    if (!inNodeModulesFolder(posix(repo, file))) return true;
    boundary ??= trustBoundary(repo);
    return coveringEntry(boundary, file) !== undefined;
  };
}

/** tailwindcss from packageDir, once its version is inside compat.json's range: the JS isn't loaded otherwise. */
async function loadTailwind(p: WebProject, entry: string): Promise<{ compile: Compile; version: string }> {
  const pkg = await toolPackage(p.dir, 'tailwindcss');
  if (pkg === null) throw new ToolMissingError('tailwindcss', `${entry} imports tailwindcss, which isn't installed in ${posix(p.root, p.dir) || '.'}`);
  if (pkg.version === null) throw new ToolMissingError('tailwindcss', "tailwindcss's package.json names no version, so izzy-ds can't check it");
  const range = (await loadCompat()).tools.tailwindcss;
  if (range === undefined) throw new ToolMissingError('tailwindcss', 'compat.json gives no range for tailwindcss');
  const issue = versionRangeIssue('tailwindcss', pkg.version, range);
  if (issue !== null) throw new ToolMissingError('tailwindcss', issue);
  const mod = await importFromProject<{ compile?: unknown }>(p.dir, 'tailwindcss', p.root);
  if (typeof mod.compile !== 'function') throw new ToolMissingError('tailwindcss', `tailwindcss ${pkg.version} has no compile() izzy-ds can use`);
  return { compile: mod.compile as Compile, version: pkg.version };
}

async function compileOnce(
  compile: Compile,
  p: WebProject,
  entry: string,
  keepInline: string | null,
  onInline: (s: InlineSource) => void,
  onUtility: () => void,
  resolved?: Set<string>, // filled with the real path of every stylesheet the loader returned
  dropResets = false, // every theme namespace reset blanked (blankResets): Tailwind's default scale
) {
  const l = loaders(p, entry, keepInline, onInline, onUtility, dropResets);
  try {
    const file = await l.entryText();
    const stripped = stripInline(file.path, file.content, p.root, keepInline, onInline, onUtility);
    const text = dropResets ? blankResets(stripped) : stripped;
    return await compile(text, { base: path.dirname(file.path), from: file.path, loadStylesheet: l.loadStylesheet, loadModule: l.loadModule });
  } catch (err) {
    throw new TailwindCompileError(entry, firstLine(err));
  } finally {
    for (const f of l.resolved) resolved?.add(f);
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
export async function buildTailwind(
  p: WebProject,
  entry: string,
  candidates: readonly string[],
  runStylesheets: ReadonlySet<string>, // the run's stylesheets: the ones stylelint scans this run
  kitOutputs: ReadonlySet<string> = new Set(), // the kit's own CSS output, from the config's generators (webOutputPaths)
  registryNames: ReadonlySet<string> = new Set(), // registry tokens' own custom properties (and their generated aliases)
  themeVars?: readonly string[], // the kit's Tailwind theme variables (themes.json): given, the default scale is checked too
): Promise<TailwindBuild> {
  const { compile, version } = await loadTailwind(p, entry);
  const inlineSources: InlineSource[] = [];
  let utilities = false;
  const loaded = new Set<string>();
  const compiler = await compileOnce(compile, p, entry, null, (s) => inlineSources.push(s), () => (utilities = true), loaded);
  if (typeof compiler?.build !== 'function') throw new ToolMissingError('tailwindcss', `tailwindcss ${version} doesn't have the compile API izzy-ds uses (no build())`);
  if ((compiler.features & FEATURE_UTILITIES) === 0) throw new NoUtilitiesError(entry);
  const set = new Set(candidates);
  // re-review 1: the repo stylesheets the loader returned are the run's to scan; only their rules leave the build
  const repo = realOr(p.root) ?? p.root;
  const isRepoContent = repoContent(p.root);
  const resolved = [...loaded].filter(isRepoContent).map((f) => posix(repo, f)).sort();
  // round 3 row 3: only a rule written in a stylesheet the run scans leaves the build; round 4 row 5: in the kit's CSS
  // output (paths from the config's generators), only a registry token's own custom property does
  const classify = (file: string): Origin => {
    if (!isRepoContent(file)) return { kind: 'other' };
    const rel = posix(repo, file);
    if (runStylesheets.has(rel)) return { kind: 'covered' };
    return kitOutputs.has(rel) ? { kind: 'kit', file: rel } : { kind: 'unscanned', file: rel };
  };
  // a declaration with no origin (round 5 row 2, fail closed): judged at its rule's repo file, else at the entry
  const unmapped = (rule: { file: string; line: number } | null) =>
    rule !== null && isRepoContent(rule.file) ? { file: posix(repo, rule.file), line: rule.line } : { file: entry, line: 1 };
  const placer = (map: SourceMap | null) => placerOf(map, classify, registryNames, unmapped);
  const baselineCss = apiCall(entry, version, () => compiler.build([]));
  const baseline = baselineOf(baselineCss, placer(apiCall(entry, version, () => compiler.buildSourceMap())));
  const css = apiCall(entry, version, () => compiler.build([...set]));
  const batchMap = apiCall(entry, version, () => compiler.buildSourceMap());
  const parts = split(css, baseline, set, placer(batchMap));
  if (parts.orphans.length > 0) throw new TailwindCompileError(entry, `Tailwind generated "${parts.orphans[0]}" for no class izzy-ds found`);
  if (utilities) await markWritten(parts, batchMap, p.root, runStylesheets);
  const unscanned = [...baseline.unscannedDecls, ...parts.unscanned];

  // what every generated declaration feeds, closed later over the run's aliases (PR #14 row 7): the baseline, every
  // candidate's rules and what each @source inline(…) generates, Tailwind's --tw-* slots among them
  const facts = emptyFacts();
  addStyleFacts(postcss.parse(css, { map: false }), facts);

  // Tailwind's default scale (themeVars given): the same entry with every namespace reset blanked, built from the same
  // candidates, and each @source inline(…) at-rule alone below. Both builds are split as the batch is (each declaration
  // placed by its own build's source map), so a class differs only by the theme. What they place as unscanned is the
  // project build's already, and is left out.
  const compileDefault = async (keepInline: string | null) => {
    try {
      return await compileOnce(compile, p, entry, keepInline, () => {}, () => {}, undefined, true);
    } catch (err) {
      throw new TailwindCompileError(entry, `with Tailwind's default theme: ${err instanceof TailwindCompileError ? err.message.slice(err.message.indexOf(': ') + 2) : firstLine(err)}`);
    }
  };
  let defaults: { baseline: Baseline; parts: Split } | null = null;
  if (themeVars !== undefined) {
    const compiled = await compileDefault(null);
    const defaultCss = apiCall(entry, version, () => compiled.build([]));
    const defaultBaseline = baselineOf(defaultCss, placer(apiCall(entry, version, () => compiled.buildSourceMap())));
    const defaultBatch = apiCall(entry, version, () => compiled.build([...set]));
    defaults = { baseline: defaultBaseline, parts: split(defaultBatch, defaultBaseline, set, placer(apiCall(entry, version, () => compiled.buildSourceMap()))) };
  }

  // each @source inline(…) at-rule alone: what its own compile's baseline adds to the stylesheets' own CSS; with the
  // default scale checked, the classes it adds under Tailwind's default theme that it emits nothing for under the
  // project's (PR #15 Codex review: a safelisted `p-4`), reported on the at-rule as off-scale
  const inline: { site: ClassSite; decls: CompiledDecl[] }[] = [];
  const inlineDefaults = { byClass: new Map<string, readonly CompiledDecl[]>(), theme: new Map<string, string>() };
  const unique = [...new Map(inlineSources.map((s) => [s.key, s])).values()];
  for (const source of unique) {
    const at = (token: string): ClassSite => ({ file: source.file, line: source.line, column: source.column, symbol: '@source inline', token, group: `s:${source.key}` });
    const alone = await compileOnce(compile, p, entry, source.key, () => {}, () => {});
    const generated = apiCall(entry, version, () => alone.build([]));
    addStyleFacts(postcss.parse(generated, { map: false }), facts);
    const own = split(generated, baseline, selectorClasses(generated), placer(apiCall(entry, version, () => alone.buildSourceMap())));
    unscanned.push(...own.unscanned);
    for (const [token, decls] of own.byClass) inline.push({ site: at(token), decls });
    if (defaults === null) continue;
    const aloneDefault = await compileDefault(source.key);
    const generatedDefault = apiCall(entry, version, () => aloneDefault.build([]));
    const classes = selectorClasses(generatedDefault);
    const ownDefault = split(generatedDefault, defaults.baseline, classes, placer(apiCall(entry, version, () => aloneDefault.buildSourceMap())));
    const emittedHere = emittersOf(generated, classes);
    for (const [token, decls] of ownDefault.byClass) {
      if (emittedHere.has(token)) continue;
      if (!inlineDefaults.byClass.has(token)) inlineDefaults.byClass.set(token, decls);
      inline.push({ site: at(token), decls: [] }); // judged as off-scale only: it builds nothing here
    }
    for (const [name, value] of ownDefault.theme) inlineDefaults.theme.set(name, value);
  }

  // A class that emits no CSS at all in the project's build and builds under the default theme is off-scale; its
  // suggestions are built by the project's compiler.
  let offScale = new Map<string, OffScale>();
  if (defaults !== null) {
    const byClass = new Map([...inlineDefaults.byClass, ...defaults.parts.byClass]);
    const theme = new Map([...inlineDefaults.theme, ...defaults.parts.theme]);
    offScale = offScaleOf(new Set([...set, ...inlineDefaults.byClass.keys()]), emittersOf(css, set), { byClass, theme }, themeVars!, (classes) => {
      const built = apiCall(entry, version, () => compiler.build(classes));
      return split(built, baseline, new Set([...set, ...classes]), placer(apiCall(entry, version, () => compiler.buildSourceMap())));
    });
  }

  // one finding per written declaration, however many builds wrote it
  const once = [...new Map(unscanned.map((d) => [`${d.file}|${d.line}|${d.selector}|${d.property}|${d.value}`, d])).values()];
  // The custom properties the build registers, Tailwind's own slots among them whatever classes the build holds (PR #16
  // round 10, row 13: Tailwind writes `@property --tw-duration` only once a `duration-*` class is built, so a bare
  // `transition-all`'s reading would depend on other files). The probe classes are built on this compiler, last, since
  // its builds accumulate their candidates: the output is the batch's with them, its `@property` rules in Tailwind's order
  // after the build's own. Only its registrations are read.
  const probed = apiCall(entry, version, () => compiler.build(SLOT_PROBES));
  const properties = registeredProperties(postcss.parse(probed, { map: false }));
  return { entry, version, byClass: parts.byClass, inline, theme: parts.theme, facts, resolved, unscanned: once, offScale, properties };
}

// ---- across the compile child's IPC channel (PR #14 row 2): plain JSON, no Map or Set ----

export interface BuildWire {
  entry: string;
  version: string;
  byClass: [string, CompiledDecl[]][];
  inline: { site: ClassSite; decls: CompiledDecl[] }[];
  theme: [string, string][];
  facts: { feeds: [string, string[]][]; aliases: [string, Alias[]][]; variables: [string, string[]][]; functions: string[] };
  resolved: string[];
  unscanned: UnscannedDecl[];
  offScale: [string, OffScale][];
  properties: [string, RegisteredProperty][];
}
export function toWire(b: TailwindBuild): BuildWire {
  return {
    entry: b.entry,
    version: b.version,
    byClass: [...b.byClass].map(([k, v]) => [k, [...v]]),
    inline: b.inline.map((i) => ({ site: i.site, decls: [...i.decls] })),
    theme: [...b.theme],
    facts: {
      feeds: [...b.facts.feeds].map(([k, v]) => [k, [...v]]),
      aliases: [...b.facts.aliases],
      variables: [...b.facts.variables],
      functions: [...b.facts.functions],
    },
    resolved: [...b.resolved],
    unscanned: [...b.unscanned],
    offScale: [...b.offScale],
    properties: [...b.properties],
  };
}
export function fromWire(w: BuildWire): TailwindBuild {
  return {
    entry: w.entry,
    version: w.version,
    byClass: new Map(w.byClass),
    inline: w.inline,
    theme: new Map(w.theme),
    facts: {
      feeds: new Map(w.facts.feeds.map(([k, v]) => [k, new Set(v as FeedKey[])])),
      aliases: new Map(w.facts.aliases),
      variables: new Map(w.facts.variables),
      functions: new Set(w.facts.functions),
    },
    resolved: w.resolved,
    unscanned: w.unscanned,
    offScale: new Map(w.offScale),
    properties: new Map(w.properties),
  };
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

/**
 * Each class of each `@apply` in a parsed stylesheet or markup file, where it is written. The `@apply` rules of one block
 * are one static class list for the motion rules (PR #16 round 4), in the hover and keyframes context of the block; a
 * block that something else completes (hand-written transition, scale or transform declarations, a mixin call) gives
 * them none (mixedBlock).
 */
export function applySitesOf(file: string, parsed: Root | postcss.Document): ClassSite[] {
  const sites: ClassSite[] = [];
  const parts = new Map<unknown, number>(); // each block's @apply rules so far
  // whether a block is mixed (mixedBlock), read once per block (PR #16 round 8, row 3: once per @apply, each read all its
  // siblings again)
  const mixed = new Map<unknown, boolean>();
  const guards: GuardMemo = new WeakMap(); // each block's guard, read once in this file
  // Every at-rule, in source order, with the chain of rules enclosing it: a stack of its own, since postcss's walk recurses
  // over the nesting depth (round 7, row 15). A chain is linked to its parent's, one node per rule, shared by everything
  // under it (round 8, row 2: never a string per site).
  const atRules: { rule: AtRule; chain: SelectorChain | null }[] = [];
  type Item = { node: { type: string; nodes?: unknown[]; selector?: string }; chain: SelectorChain | null };
  const stack: Item[] = [{ node: parsed, chain: null }];
  while (stack.length > 0) {
    const { node, chain } = stack.pop()!;
    if (node.type === 'atrule') atRules.push({ rule: node as unknown as AtRule, chain });
    const inner = node.type === 'rule' ? { selector: node.selector ?? '', parent: chain } : chain;
    const children = node.nodes ?? [];
    for (let i = children.length - 1; i >= 0; i--) stack.push({ node: children[i] as Item['node'], chain: inner });
  }
  for (const { rule, chain } of atRules) {
    if (isLessNonAtRule(rule as unknown as { mixin?: boolean; variable?: boolean; function?: boolean }) || asciiLower(cssIdentName(rule.name)) !== 'apply') continue;
    const start = rule.source?.start;
    if (start === undefined) continue;
    const block = rule.parent as (Container & BlockNode) | undefined;
    const part = parts.get(block) ?? 0;
    parts.set(block, part + 1);
    const at = block?.source?.start ?? start;
    // the block's guard (PR #16 round 6, row 10): its classes' variants join it in tailwind-motion, through one guard
    const guard = guardOfNode(block as EnclosingNode | undefined, guards);
    let isMixed = mixed.get(block);
    if (isMixed === undefined) mixed.set(block, (isMixed = mixedBlock(block, guards)));
    const motion = isMixed ? {} : { motion: { list: `b:${at.line}:${at.column}`, part, guard } };
    for (const { token, line, column } of applyClassesOf(rule)) {
      if (!applyTokens(token).includes(token)) continue; // `!important`
      const site = { file, line, column, token, group: `a:${start.line}:${start.column}`, apply: true as const, ...motion };
      // its symbol, the chain of enclosing selectors, is made when something reads it (a finding), once per rule
      Object.defineProperty(site, 'symbol', { get: () => chainText(chain), enumerable: true });
      sites.push(site as ClassSite);
    }
  }
  return sites;
}

// The selectors enclosing an @apply, innermost last: each rule's node linked to its enclosing rule's (applySitesOf).
interface SelectorChain {
  readonly selector: string;
  readonly parent: SelectorChain | null;
  text?: string;
}
// A chain as a symbol (`.card > &:hover`), or `(root)`: each node's text made once, from its parent's, with no recursion.
function chainText(chain: SelectorChain | null): string {
  if (chain === null) return '(root)';
  const todo: SelectorChain[] = [];
  for (let c: SelectorChain | null = chain; c !== null && c.text === undefined; c = c.parent) todo.push(c);
  for (let i = todo.length - 1; i >= 0; i--) {
    const c = todo[i]!;
    c.text = c.parent === null ? c.selector : `${c.parent.text!} > ${c.selector}`;
  }
  return chain.text!;
}

/**
 * Each class an `@apply` names, where it is written: its line and 1-based column. The params start after `@`, the name
 * and what separates them, which may hold line breaks (`@apply⏎  scale-105`); a class's place is its offset in them,
 * read in one pass that counts the line breaks as it goes (PR #16 round 7, row 0: a prefix split for each class was
 * quadratic in a long `@apply`).
 */
export function applyClassesOf(rule: AtRule): { token: string; line: number; column: number }[] {
  const start = rule.source?.start;
  if (start === undefined) return [];
  const between = rule.raws.afterName ?? ' ';
  const raw = (rule.raws as { params?: { raw?: string } }).params?.raw ?? rule.params;
  const text = `${between}${raw}`;
  const head = 1 + rule.name.length; // `@` and the name
  const out: { token: string; line: number; column: number }[] = [];
  let line = start.line;
  let lineStart = -1; // where the class's line starts in `text`, after its last line break; -1 on the rule's first line
  let read = 0; // how much of `text` the line breaks are counted in
  for (const m of raw.matchAll(/\S+/g)) {
    const at = between.length + m.index;
    for (; read < at; read++) {
      if (text[read] === '\n') {
        line++;
        lineStart = read + 1;
      }
    }
    out.push({ token: m[0], line, column: lineStart === -1 ? start.column + head + at : at - lineStart + 1 });
  }
  return out;
}

/** The feeds and aliases of a build merged into the run's, the feeds closed over both (as collectScope closes a run's). */
export function mergedFacts(build: TailwindBuild, run: { feeds: Feeds; aliases?: Aliases }): { feeds: Feeds; aliases: Aliases } {
  const feeds = new Map<string, Set<FeedKey>>();
  for (const source of [run.feeds, build.facts.feeds]) {
    for (const [name, keys] of source) feeds.set(name, new Set([...(feeds.get(name) ?? []), ...keys]));
  }
  const aliases: Aliases = new Map();
  for (const source of [run.aliases ?? new Map(), build.facts.aliases]) {
    for (const [name, list] of source) aliases.set(name, [...(aliases.get(name) ?? []), ...list]);
  }
  propagateFeeds(feeds, aliases);
  return { feeds, aliases };
}

// ---- in the compile child (PR #14 row 2) ----

/** A Tailwind build sent to the compile child, and its answer. */
export interface TailwindRequest {
  id: number;
  mode?: 'resolve'; // only compile the entry and answer the repo stylesheets the loader returned (re-review 1)
  entry: string;
  candidates: string[];
  runStylesheets: string[];
  kitOutputs?: string[]; // the kit's own CSS output, repo-relative (webOutputPaths, aliases.css)
  registryNames?: string[]; // registry tokens' own custom properties: the only definitions exempt there
  themeVars?: string[]; // the kit's Tailwind theme variables: given, the default scale is checked too
}
export type TailwindReply =
  | { id: number; ok: true; build: BuildWire; heapUsed: number }
  | { id: number; ok: true; resolved: string[] }
  | { id: number; ok: false; error: string; noUtilities?: true; refused?: true; refusal?: ChildRefusal };

/**
 * The child's side: one build, every outcome a reply. `NoUtilitiesError` keeps its kind, so the run says not-run.
 */
export async function childTailwind(p: WebProject, req: TailwindRequest): Promise<TailwindReply> {
  try {
    if (req.mode === 'resolve') return { id: req.id, ok: true, resolved: await resolveTailwind(p, req.entry) };
    const build = await buildTailwind(p, req.entry, req.candidates, new Set(req.runStylesheets), new Set(req.kitOutputs ?? []), new Set(req.registryNames ?? []), req.themeVars);
    return { id: req.id, ok: true, build: toWire(build), heapUsed: process.memoryUsage().heapUsed };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    return err instanceof NoUtilitiesError ? { id: req.id, ok: false, error, noUtilities: true } : { id: req.id, ok: false, error };
  }
}

// The Tailwind child's heap cap (PR #14 row 2). Measured 2026-10-30 on about 2,000 candidates (Tailwind's own class
// list, 400 with variants): the child's heap after the build is 31 MB under the kit's theme and 44 MB under Tailwind's
// default theme. 512 MB leaves more than 10x that for larger projects, and stops a runaway expansion at half a gigabyte
// instead of the machine's memory.
export const TAILWIND_HEAP_MB = 512;

/** The repo stylesheets (repoContent, repo-relative) the confined loader returns compiling `entry`. */
export async function resolveTailwind(p: WebProject, entry: string): Promise<string[]> {
  const { compile } = await loadTailwind(p, entry);
  const loaded = new Set<string>();
  await compileOnce(compile, p, entry, null, () => {}, () => {}, loaded);
  const repo = realOr(p.root) ?? p.root;
  return [...loaded].filter(repoContent(p.root)).map((f) => posix(repo, f)).sort();
}

/**
 * One compile child for a run's Tailwind requests (re-review 1: resolve, then build, in the same child), under the
 * run's deadline (`preprocessor.timeoutSeconds`) and the heap cap: a request that doesn't finish, or a child that runs
 * out of heap, is an error naming the entry, never a hang. The child holds the module hook for its whole life. Close it.
 */
export function tailwindSession(p: WebProject, seconds: number) {
  const runner = childRunner<Omit<TailwindRequest, 'id'>, TailwindReply>(
    ['tailwind', p.root, p.dir],
    [`--max-old-space-size=${TAILWIND_HEAP_MB}`],
    seconds,
    {
      timeout: (label, n) => `${label}: Tailwind didn't finish in ${n} s`,
      stopped: (label, why) => `${label}: the Tailwind process stopped (${why}; its heap is capped at ${TAILWIND_HEAP_MB} MB)`,
      notBuilt: (label, script) => `${label}: izzy-ds's compile child ${script} isn't built`,
    },
    (id, error) => ({ id, ok: false, error }),
  );
  const failed = (entry: string, reply: Extract<TailwindReply, { ok: false }>): never => {
    if (reply.noUtilities === true) throw new NoUtilitiesError(entry);
    // the hook refused a load in the child: reported as in process, under the tool's compat unit (tailwindcss when
    // the envelope names none it can trust)
    if (reply.refused === true) throw routedRefusal(reply, 'tailwindcss');
    throw new TailwindChildError(reply.error);
  };
  return {
    async resolve(entry: string): Promise<string[]> {
      const reply = await runner.send({ mode: 'resolve', entry, candidates: [], runStylesheets: [] }, entry);
      if (!reply.ok) return failed(entry, reply);
      if (!('resolved' in reply)) throw new TailwindChildError(`${entry}: the compile child answered a resolve with a build`);
      return reply.resolved;
    },
    async build(
      entry: string,
      candidates: readonly string[],
      runStylesheets: ReadonlySet<string>,
      // the kit's CSS output and token names; with its Tailwind theme variables, the default scale is checked too
      kit: { outputs: ReadonlySet<string>; registryNames: ReadonlySet<string>; themeVars?: readonly string[] } = { outputs: new Set(), registryNames: new Set() },
    ): Promise<TailwindBuild> {
      const reply = await runner.send(
        {
          entry,
          candidates: [...candidates],
          runStylesheets: [...runStylesheets],
          kitOutputs: [...kit.outputs],
          registryNames: [...kit.registryNames],
          ...(kit.themeVars === undefined ? {} : { themeVars: [...kit.themeVars] }),
        },
        entry,
      );
      if (!reply.ok) return failed(entry, reply);
      if (!('build' in reply)) throw new TailwindChildError(`${entry}: the compile child answered a build without one`);
      return fromWire(reply.build);
    },
    close: () => runner.close(),
  };
}

/** One build in its own compile child (`tailwindSession`); no child outlives the call. */
export async function buildTailwindInChild(p: WebProject, entry: string, candidates: readonly string[], runStylesheets: ReadonlySet<string>, seconds: number): Promise<TailwindBuild> {
  const session = tailwindSession(p, seconds);
  try {
    return await session.build(entry, candidates, runStylesheets);
  } finally {
    await session.close();
  }
}

/** The compile child's answer when the build failed: its message as is (the entry, the reason). */
export class TailwindChildError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TailwindChildError';
  }
}
