// The stylelint runner (Plan 4 Task 4): the project's stylelint with the kit config, its own disables, ignore file and
// postcss-html markers off. Suppression markers are reported on the findings they cover, never honoured.
import path from 'node:path';
import { parse as postcssParse } from 'postcss';
import type { ChildNode, Document, Root } from 'postcss';
import type stylelint from 'stylelint';
import { packageRoot } from '../../../core/package-root.js';
import type { Registry } from '../../../core/registry.js';
import { readTextSafe } from '../../../core/safe-fs.js';
import type { Finding } from '../../../core/types.js';
import type { WebProject } from '../project.js';
import { importFromProject, resolveFromProject } from '../tools.js';
import { tailwindVariableOf } from '../tokens/output.js';
import { cssIdentName, isLessNonAtRule } from './css-ident.js';
import { asciiLower } from './css-tokens.js';
import { loadSyntax } from './feeds.js';
import { compileEntries, type CompiledEntry } from './preprocessor-compile.js';
import { lineOf, lineStarts } from './lines.js';
import {
  addFeed, addStyleFacts, callOf, definitionOf, emptyFacts, hasParamsBody, parameterDefaultsOf, propagateFeeds, registeredName, signatureOf, type Alias,
  type PreprocessorNode,
} from './preprocessor.js';
import { compiledStylelintConfig, cssSyntax, kitStylelintConfig, loadSyntaxes, SYNTAX_PACKAGES, syntaxKindOf, unsupportedBlocks } from './stylelint-config.js';
import { labelledClass, MOTION_FAILURE, motionFailure, pluginPath } from './stylelint-rules.js';
import { applyTokens } from './tailwind.js';
import { annotate, htmlComments, neutralisePostcssMarkers, suppressionsOf, type MarkerComment, type Suppression } from './suppressions.js';
import type { Feeds } from './value-check.js';

export interface ToolRun {
  findings: Finding[];
  files: string[]; // every file the tool was given; `failed` names those it could not check
  failed: { file: string; error: string }[];
  // runStylelint with the compiled check: the run's feeds with the compiled entries' own facts merged in and closed
  // (compiledFeeds), for the checks that judge definitions after it (the template check)
  feeds?: Feeds;
  // what a file's unit says beside its findings: the motion rules' failure, by file (PR #16 round 7, row 15)
  notes?: Map<string, string>;
}
export interface StylelintRunOptions {
  registry: Registry;
  tailwind: Record<string, string>;
  feeds: Feeds; // collected across the whole run (collectScope)
  aliases?: ReadonlyMap<string, readonly Alias[]>; // the names each source definition refers to (collectScope); default none
  generated: string[]; // config globs, repo-relative
  run?: object; // the check run (AdapterContext.run): what it asks of the file system is asked once
  // The kit files checked with only their registry token definitions exempt (a consumer's mounted copy of the home's
  // CSS, files.ts generatedOf): a finding on such a definition there, in the source pass or the compiled check, is
  // dropped (PR #14 round 5 row 1). Default none.
  tokenDefinitions?: readonly string[];
  variables: ReadonlyMap<string, readonly string[]>; // preprocessor variable definitions across the run (collectScope)
  functions: ReadonlySet<string>; // SCSS functions the run defines (collectScope)
  compile?: boolean; // the compiled check of SCSS and Less entries; default true (izzy-ds check)
  // The compiled check's files (default `files`): it chooses its entries among them, resolves imports against them and
  // places findings on them, while the source-level pass stays on `files`. Under an edit scope (Task 9) they are the
  // entries whose import closure holds a scoped file, with those closures.
  compileFiles?: string[];
  // The files compiled for the run's facts (default: the compiled check's): under an edit scope, the whole source set,
  // so an alias only a compiled entry outside the scope spells out still feeds a scoped definition. Only the entries
  // among `compileFiles` are linted, and only their failures reported.
  factFiles?: string[];
  preprocessor?: { loadPaths: string[]; prepend: string[]; timeoutSeconds?: number }; // web option `preprocessor`: load paths and prepended files, repo-relative; one compile's deadline
}

/** The kit's empty ignore file: stylelint reads `.stylelintignore` from its cwd unless `ignorePath` names another. */
export const EMPTY_STYLELINTIGNORE = 'templates/web/empty.stylelintignore';

// A finding's place for the compiled check's dedupe: rule, file, line and the property its snippet starts with; for an
// `@apply`, the one class its snippet names (a variant's `:` is no property).
const atKey = (f: Finding) => {
  const snippet = f.snippet ?? '';
  const property = asciiLower((snippet.startsWith('@apply ') || !snippet.includes(':') ? snippet : snippet.slice(0, snippet.indexOf(':'))).trim());
  return `${f.rule}\0${f.file}\0${f.line}\0${property}`;
};
const ruleId = (rule: string) => (rule.startsWith('izzy-ds/') ? `web/${rule.slice('izzy-ds/'.length)}` : `web/stylelint/${rule}`);
const message = (w: stylelint.Warning) => (w.text.endsWith(` (${w.rule})`) ? w.text.slice(0, -` (${w.rule})`.length) : w.text);
const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));
const squash = (s: string) => s.replace(/\s+/g, ' ').trim();

interface Pos {
  line: number;
  column: number;
}
const atOrBefore = (a: Pos, b: Pos) => a.line < b.line || (a.line === b.line && a.column <= b.column);
const spans = (n: { source?: { start?: Pos; end?: Pos } }, pos: Pos) =>
  n.source?.start !== undefined && n.source.end !== undefined && atOrBefore(n.source.start, pos) && atOrBefore(pos, n.source.end);

// The postcss node fields the symbol reads.
interface Ancestry {
  type: string;
  parent?: Ancestry | undefined;
  selector?: string;
  name?: string;
  params?: string;
}

// Enclosing rules and at-rules, outermost first: collected innermost first with push and reversed once (an unshift per
// level is quadratic in the depth).
function chainOf(node: Ancestry | undefined): string[] {
  const chain: string[] = [];
  for (let n = node; n !== undefined; n = n.parent) {
    if (n.type === 'rule') chain.push(squash(n.selector ?? ''));
    else if (n.type === 'atrule') chain.push(squash(`@${n.name ?? ''} ${n.params ?? ''}`));
  }
  return chain.reverse();
}

function rootOf(node: Ancestry): Root | undefined {
  let n: Ancestry | undefined = node;
  while (n !== undefined && n.type !== 'root') n = n.parent;
  return n as Root | undefined;
}

// A style attribute (a postcss-html inline root) is `<tag>[style]`, the tag read back from where the attribute starts.
function attributeSymbol(root: Root, text: string, starts: readonly number[]): string | null {
  const start = root.source?.start;
  if (!(root.source as { inline?: boolean } | undefined)?.inline || start === undefined) return null;
  const offset = (starts[start.line - 1] ?? 0) + start.column - 1;
  const tags = [...text.slice(0, offset).matchAll(/<([A-Za-z][\w:.-]*)(?=[\s/>])/g)];
  return `${tags.at(-1)?.[1] ?? 'element'}[style]`;
}

// A node's enclosing chain as text, with whether it has any part (a part can be empty text), made once per node: a file's
// many warnings share their containers.
type Chains = Map<Ancestry | undefined, { text: string; parts: number }>;
function chainText(node: Ancestry | undefined, chains: Chains): { text: string; parts: number } {
  let chain = chains.get(node);
  if (chain === undefined) {
    const parts = chainOf(node);
    chains.set(node, (chain = { text: parts.join(' > '), parts: parts.length }));
  }
  return chain;
}

function symbolOf(node: ChildNode, text: string, starts: readonly number[], chains: Chains): string {
  const chain = chainText(node.parent, chains);
  if (chain.parts > 0) return chain.text;
  const root = rootOf(node);
  return (root && attributeSymbol(root, text, starts)) ?? '(root)';
}

const isDefinition = (n: ChildNode) => definitionOf(n as PreprocessorNode) !== null;

/**
 * The names a partly exempt kit file may define (round 5 row 1): each registry token's web name and generated aliases,
 * and the Tailwind theme variables tailwind.css defines for them. Only a custom property (`--…`) is ever a token
 * definition, whatever a registry alias says (round 6 row 1). A theme variable counts only when the generator itself
 * writes it for a registry token (`tailwindVariableOf`) and themes.json maps it to that token (round 6 row 2): a key
 * themes.json alone names exempts nothing.
 */
export function tokenDefinitionNames(registry: Registry, tailwind: Readonly<Record<string, string>>): Set<string> {
  const names = registry.tokens.flatMap((t) => [t.names.web, ...t.aliases]);
  for (const t of registry.tokens) {
    const variable = tailwindVariableOf(t);
    if (variable !== null && (tailwind[variable] ?? tailwind[variable.replace(/^--/, '')]) === t.name) names.push(variable);
  }
  return new Set(names.filter((n) => n.startsWith('--')));
}

// Whether a warning sits in a declaration of a registry token's own custom property (`names`): the only part of a
// partly exempt kit file the checks leave alone (round 5 row 1).
function inTokenDefinition(parsed: Root | Document, w: Pos, names: ReadonlySet<string>): boolean {
  let hit = false;
  parsed.walkDecls((d) => {
    hit ||= names.has(cssIdentName(d.prop)) && spans(d, w);
  });
  return hit;
}

// A mixin or function definition with parameter defaults, when the warning is at its start (where the plugin reports).
const isDefaultsAt = (n: ChildNode, pos: Pos) =>
  n.source?.start?.line === pos.line && n.source.start.column === pos.column && parameterDefaultsOf(n as PreprocessorNode).length > 0;

// An `@apply` or `@property` at-rule: the izzy-ds rules report on it, and its snippet is the rule's head, written the
// same in the source and in the compiled CSS, so the compiled check's dedupe matches them. For an `@apply`, a finding
// on one class (its message names it, classLabel) has `@apply <class>`: each raw class an `@apply` holds or expands
// to is its own finding, with its own compiled dedupe key and baseline identity.
function atRuleSite(n: ChildNode, text?: string): string | null {
  if (n.type !== 'atrule' || isLessNonAtRule(n as PreprocessorNode)) return null; // a Less call or variable is no @apply or @property
  const property = registeredName(n as PreprocessorNode) !== null; // an escaped name included (`@prop\65rty`)
  if (!property && asciiLower(n.name) !== 'apply') return null;
  const token = text === undefined || property ? null : labelledClass(text);
  // the head as written: a name postcss ended at a backslash runs on into its params
  const head = `@${n.name}${property && n.raws.afterName === '' ? '' : ' '}${squash(n.params)}`;
  return token !== null && applyTokens(n.params).includes(token) ? `@apply ${token}` : head;
}

// A position as one number, in the order of (line, column): lines and columns are far below 2^32.
const keyOf = (p: Pos) => p.line * 4294967296 + p.column;

// A max-heap of walk indexes with each one's end position: the sweep's active set (lazy deletion; see sweepLast).
class ActiveSet {
  private readonly items: { index: number; end: number }[] = [];
  push(index: number, end: number): void {
    const items = this.items;
    items.push({ index, end });
    for (let i = items.length - 1; i > 0; ) {
      const up = (i - 1) >> 1;
      if (items[up]!.index >= items[i]!.index) break;
      [items[up], items[i]] = [items[i]!, items[up]!];
      i = up;
    }
  }
  /** The greatest index whose end is at or after `at`; entries ending before it are dropped, for good (queries only grow). */
  top(at: number): number | null {
    const items = this.items;
    while (items.length > 0 && items[0]!.end < at) {
      const last = items.pop()!;
      if (items.length === 0) break;
      items[0] = last;
      for (let i = 0; ; ) {
        const l = 2 * i + 1;
        const r = l + 1;
        let big = i;
        if (l < items.length && items[l]!.index > items[big]!.index) big = l;
        if (r < items.length && items[r]!.index > items[big]!.index) big = r;
        if (big === i) break;
        [items[big], items[i]] = [items[i]!, items[big]!];
        i = big;
      }
    }
    return items.length === 0 ? null : items[0]!.index;
  }
}

// For each query position, the last node (greatest walk index) among the intervals that hold it, all positions as keys:
// one sweep over the queries in order, the intervals entering by their start, in O((intervals + queries) log intervals).
function sweepLast(intervals: { index: number; start: number; end: number }[], queries: number[]): (number | null)[] {
  const byStart = [...intervals].sort((a, b) => a.start - b.start);
  const order = queries.map((_, i) => i).sort((a, b) => queries[a]! - queries[b]!);
  const active = new ActiveSet();
  const out: (number | null)[] = queries.map(() => null);
  let next = 0;
  for (const q of order) {
    const at = queries[q]!;
    while (next < byStart.length && byStart[next]!.start <= at) {
      active.push(byStart[next]!.index, byStart[next]!.end);
      next++;
    }
    out[q] = active.top(at);
  }
  return out;
}

/**
 * The declaration (or Less variable, mixin call, mixin or function signature, `@apply` or `@property`) each warning
 * points into, the innermost if several span it, for its symbol and snippet; else the innermost enclosing rule's chain.
 * One walk of the file and one sweep over its warnings, never a walk per warning (hardening row 4): the node chosen for a
 * warning is the last in walk order of those that hold its position, as the walk-per-warning reading chose it.
 */
export function locateAll(parsed: Root | Document, warnings: readonly stylelint.Warning[], text: string, starts: readonly number[]): Map<stylelint.Warning, { symbol: string; snippet: string }> {
  const sites: ChildNode[] = [];
  const containers: ChildNode[] = [];
  const siteSpans: { index: number; start: number; end: number }[] = [];
  const containerSpans: { index: number; start: number; end: number }[] = [];
  parsed.walk((n) => {
    const start = n.source?.start;
    const end = n.source?.end;
    if (start === undefined) return;
    const site = n.type === 'decl' || isDefinition(n) || callOf(n as PreprocessorNode) !== null || atRuleSite(n) !== null;
    const defaults = parameterDefaultsOf(n as PreprocessorNode).length > 0;
    if (site || defaults) {
      const index = sites.push(n) - 1;
      // a definition with parameter defaults is also found by its start alone (where the plugin reports)
      if (defaults) siteSpans.push({ index, start: keyOf(start), end: keyOf(start) });
      if (site && end !== undefined) siteSpans.push({ index, start: keyOf(start), end: keyOf(end) });
    }
    if ((n.type === 'rule' || n.type === 'atrule') && end !== undefined) {
      const index = containers.push(n) - 1;
      containerSpans.push({ index, start: keyOf(start), end: keyOf(end) });
    }
  });
  const at = warnings.map((w) => keyOf({ line: w.line, column: w.column }));
  const found = sweepLast(siteSpans, at);
  const missed = warnings.flatMap((_, i) => (found[i] === null ? [i] : []));
  const enclosing = sweepLast(containerSpans, missed.map((i) => at[i]!));
  const container = new Map(missed.map((i, k) => [i, enclosing[k]!]));
  const chains: Chains = new Map();
  const out = new Map<stylelint.Warning, { symbol: string; snippet: string }>();
  warnings.forEach((w, i) => {
    const pos = { line: w.line, column: w.column };
    const hit = found[i];
    if (hit !== null && hit !== undefined) {
      const decl = sites[hit]!;
      const node = decl as PreprocessorNode;
      const snippet = isDefaultsAt(decl, pos) ? signatureOf(node) : (callOf(node)?.snippet ?? atRuleSite(decl, message(w)) ?? decl.toString());
      out.set(w, { symbol: symbolOf(decl, text, starts, chains), snippet });
      return;
    }
    const line = text.slice(starts[w.line - 1] ?? 0, starts[w.line] ?? text.length).trim();
    const inner = container.get(i);
    let symbol = '(root)';
    if (inner !== null && inner !== undefined) {
      const node = containers[inner]!;
      symbol = chainText(node, chains).text;
    }
    out.set(w, { symbol, snippet: line });
  });
  return out;
}

// Block comments in a raw source part, skipping quoted strings: the `index` of each and its text without delimiters.
function blockComments(part: string): { index: number; length: number; body: string }[] {
  const out: { index: number; length: number; body: string }[] = [];
  for (let i = 0; i < part.length; i++) {
    const c = part[i];
    if (c === '"' || c === "'") {
      for (i++; i < part.length && part[i] !== c; i++) if (part[i] === '\\') i++;
    } else if (c === '/' && part[i + 1] === '*') {
      const close = part.indexOf('*/', i + 2);
      const end = close === -1 ? part.length : close + 2;
      out.push({ index: i, length: end - i, body: part.slice(i + 2, close === -1 ? part.length : close) });
      i = end - 1;
    }
  }
  return out;
}

// The comments stylelint reads its markers from (lib/assignDisabledRanges.mjs): comment nodes, and comments inside a
// rule's selector, an at-rule's name, params and between, and a declaration's between and value. Strings and HTML
// comments are never among them.
export function styleComments(parsed: Root | Document, starts: readonly number[]): MarkerComment[] {
  const out: MarkerComment[] = [];
  parsed.walk((node) => {
    const start = node.source?.start;
    if (start?.offset === undefined) return;
    if (node.type === 'comment') {
      // postcss-scss and postcss-less mark a `//` comment `raws.inline`; any other comment node is a `/* */` one
      const block = (node.raws as { inline?: boolean }).inline !== true;
      out.push({ body: node.text, offset: start.offset, startLine: start.line, endLine: node.source?.end?.line ?? start.line, reads: 'tools', ...(block ? { block: true as const } : {}) });
      return;
    }
    const parts: [string | undefined, number][] = [];
    if (node.type === 'decl') {
      parts.push([node.raws.between, node.prop.length], [node.raws.value?.raw, node.prop.length + (node.raws.between?.length ?? 0)]);
    } else if (node.type === 'rule') {
      const selector = node.raws.selector?.raw ?? node.selector;
      parts.push([node.raws.selector?.raw, 0], [node.raws.between, selector.length]);
    } else if (node.type === 'atrule') {
      const afterName = node.name.length + 1;
      const params = afterName + (node.raws.afterName?.length ?? 0);
      parts.push([node.raws.afterName, afterName], [node.raws.params?.raw, params], [node.raws.between, params + (node.raws.params?.raw ?? node.params).length]);
    }
    for (const [part, at] of parts) {
      if (part === undefined || !part.includes('/*')) continue;
      for (const c of blockComments(part)) {
        const offset = start.offset + at + c.index;
        out.push({ body: c.body.trim(), offset, startLine: lineOf(starts, offset), endLine: lineOf(starts, offset + c.length - 1), reads: 'tools', block: true });
      }
    }
  });
  return out;
}

/**
 * The run's feeds with every compiled entry's own facts merged in, closed over one graph (PR #13 round 2): the uses and
 * the alias edges only the compiled CSS spells out (`@each … { --w-#{$k}: var(--raw) }` gives `--w-a: var(--raw)`) join
 * the source's, so a source definition one compiled alias away is judged by what reaches it. CSS that can't be parsed
 * adds nothing; the compiled lint reports it.
 */
function compiledFeeds(feeds: Feeds, aliases: ReadonlyMap<string, readonly Alias[]>, compiled: readonly CompiledEntry[]): Feeds {
  if (compiled.length === 0) return feeds;
  const facts = emptyFacts();
  for (const [name, keys] of feeds) addFeed(facts.feeds, name, [...keys]);
  for (const [name, list] of aliases) facts.aliases.set(name, [...list]);
  for (const entry of compiled) {
    try {
      addStyleFacts(cssSyntax.parse(entry.css), facts);
    } catch {
      // the compiled lint reports it
    }
  }
  propagateFeeds(facts.feeds, facts.aliases);
  return facts.feeds;
}

// The feeds as plugin options: name -> what it feeds, both sorted.
const feedOptions = (feeds: Feeds) =>
  Object.fromEntries([...feeds].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([name, keys]) => [name, [...keys].sort()]));

/** Lints each file with the project's stylelint and the kit config; a file stylelint can't parse ends in `failed`. */
export async function runStylelint(p: WebProject, files: string[], opts: StylelintRunOptions): Promise<ToolRun> {
  const linter = (await importFromProject<{ default: typeof stylelint }>(p.dir, 'stylelint', p.root)).default;
  // the kit's own syntax instances: stylelint never loads a syntax by name (PR #13 row 2)
  const syntaxes = await loadSyntaxes(p.dir, p.root);
  const compile = opts.compile !== false;
  // The compile runs first: its entries' facts join the run's feeds before anything is judged, the source pass included.
  const outcome = compile
    ? await compileEntries(p, opts.factFiles ?? opts.compileFiles ?? files, {
      loadPaths: opts.preprocessor?.loadPaths ?? [],
      prepend: opts.preprocessor?.prepend ?? [],
      ...(opts.preprocessor?.timeoutSeconds !== undefined ? { timeoutSeconds: opts.preprocessor.timeoutSeconds } : {}),
      generated: opts.generated,
      run: opts.run,
    })
    : null;
  const runFeeds = outcome === null ? opts.feeds : compiledFeeds(opts.feeds, opts.aliases ?? new Map(), outcome.compiled);
  const feeds = feedOptions(runFeeds);
  const config = kitStylelintConfig({
    strictValuePlugin: resolveFromProject(p.dir, 'stylelint-declaration-strict-value', p.root),
    izzyPlugin: pluginPath(),
    syntaxes,
    registry: opts.registry,
    tailwind: opts.tailwind,
    feeds,
    generated: opts.generated,
    root: p.root,
    run: opts.run,
    variables: Object.fromEntries([...opts.variables].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => [k, [...v]])),
    functions: [...opts.functions].sort(),
  });
  const ignorePath = path.join(packageRoot(), EMPTY_STYLELINTIGNORE);
  const tokenFiles = new Set(opts.tokenDefinitions ?? []);
  const tokenNames = tokenDefinitionNames(opts.registry, opts.tailwind);

  const findings: Finding[] = [];
  const failed: ToolRun['failed'] = [];
  const notes = new Map<string, string>();
  const suppressions = new Map<string, Suppression[]>();
  // Where each source-level finding sits, for the compiled check: (rule, file, line, property) → its columns.
  const sourceAt = new Map<string, Set<number>>();
  // A compiled file outside `files` (an edit scope's closure) goes through the source pass too, unreported, so its
  // compiled findings dedupe exactly as in a full run and keep their ids. One that fails there reports nothing.
  const reported = new Set(files);
  const hidden = compile ? (opts.compileFiles ?? []).filter((f) => !reported.has(f)) : [];
  const hiddenFailed = new Set<string>();
  for (const file of [...files, ...hidden]) {
    const fail = (error: string) => (reported.has(file) ? failed.push({ file, error }) : hiddenFailed.add(file));
    const kind = syntaxKindOf(file);
    if (kind === null) {
      fail('not a stylesheet or a markup file');
      continue;
    }
    if (kind !== 'css' && syntaxes[kind] === null) {
      fail(`${SYNTAX_PACKAGES[kind]} is not installed in the project, so stylelint can't parse this file`);
      continue;
    }
    const abs = path.join(p.root, file);
    let text: string;
    let code: string;
    let result: stylelint.LintResult | undefined;
    try {
      text = await readTextSafe(p.root, file);
      code = neutralisePostcssMarkers(text);
      // the <style> blocks the kit's postcss-html syntax (the one stylelint lints with) leaves unchecked; a block that
      // can't be parsed is stylelint's to report
      let unsupported: string[] = [];
      if (kind === 'html') {
        try {
          unsupported = unsupportedBlocks(syntaxes.html!.parse(code, { from: abs }));
        } catch {
          // reported by the lint below
        }
      }
      if (unsupported.length > 0) {
        fail(unsupported.join('\n'));
        continue;
      }
      const out = await linter.lint({
        code,
        codeFilename: abs,
        config,
        cwd: p.root,
        ignoreDisables: true,
        ignorePath,
        // the kit chooses every file it lints, and never an installed package's: a stylesheet under node_modules here is
        // one git tracks, which is repository content (PR #14 round 5 row 3), so stylelint's default ignore of
        // node_modules is off
        disableDefaultIgnores: true,
        quietDeprecationWarnings: true,
      });
      result = out.results[0];
    } catch (err) {
      fail(errorText(err));
      continue;
    }
    if (result === undefined || result.ignored === true) {
      fail('stylelint ignored the file');
      continue;
    }
    const problems = [
      ...result.invalidOptionWarnings.map((w) => `invalid option: ${w.text}`),
      ...result.parseErrors.map((w) => w.text),
      ...result.warnings.filter((w) => w.rule === 'CssSyntaxError').map((w) => `${w.line}:${w.column} ${w.text}`),
    ];
    if (problems.length > 0) {
      fail(problems.join('\n'));
      continue;
    }
    let parsed: Root | Document;
    try {
      parsed = (await loadSyntax(p, kind)).parse(code, { from: abs });
    } catch (err) {
      fail(errorText(err));
      continue;
    }
    let body = false;
    parsed.walk((n) => {
      body ||= hasParamsBody(n as PreprocessorNode);
    });
    if (body && !compile) {
      fail("Less each() bodies can't be checked; unroll it or use a mixin"); // the compiled check reads them
      continue;
    }
    const starts = lineStarts(text);
    const exempt = tokenFiles.has(file) ? (w: stylelint.Warning) => inTokenDefinition(parsed, w, tokenNames) : () => false;
    // the motion rules' failure (the plugin's one warning on a root) is the unit's detail, never a finding (PR #16 round
    // 7, row 15): named by the file as the run names it
    const failures = result.warnings.filter((w) => message(w).startsWith(MOTION_FAILURE));
    if (failures.length > 0 && reported.has(file)) {
      const named = `${MOTION_FAILURE}${abs}: `;
      const reasons = [...new Set(failures.map((w) => (message(w).startsWith(named) ? message(w).slice(named.length) : message(w).slice(MOTION_FAILURE.length))))];
      notes.set(file, motionFailure(file, reasons.join('; ')));
    }
    const judged = result.warnings
      .filter((w) => !exempt(w) && !failures.includes(w))
      .sort((a, b) => a.line - b.line || a.column - b.column || (a.rule < b.rule ? -1 : a.rule > b.rule ? 1 : 0));
    const places = locateAll(parsed, judged, text, starts);
    const own: Finding[] = judged
      .map((w) => {
        const finding: Finding = { rule: ruleId(w.rule), scope: 'web', stage: 'source', message: message(w), file, line: w.line, ...places.get(w)! };
        const key = atKey(finding);
        if (!sourceAt.has(key)) sourceAt.set(key, new Set());
        sourceAt.get(key)!.add(w.column);
        return finding;
      });
    const comments = [...styleComments(parsed, starts), ...(kind === 'html' ? htmlComments(text, starts, path.posix.extname(file) === '.astro') : [])];
    suppressions.set(file, suppressionsOf(comments, starts.length));
    if (reported.has(file)) findings.push(...annotate(own, new Map([[file, suppressions.get(file)!]])));
  }

  if (outcome !== null) {
    // the compiled check's own entries: under an edit scope, those among compileFiles (the rest compiled for facts only)
    const checked = opts.factFiles === undefined ? null : new Set(opts.compileFiles ?? files);
    const ours = (file: string) => checked === null || checked.has(file);
    failed.push(...outcome.failed.filter((f) => ours(f.file)));
    const lintConfig = compiledStylelintConfig({ izzyPlugin: pluginPath(), registry: opts.registry, tailwind: opts.tailwind, feeds, root: p.root, run: opts.run, generated: opts.generated });
    // A compiled finding is new unless a source-level finding of its rule sits on the same property at that line (and
    // column, when the map gives one), and it counts once: a partial that several entries include gives the same
    // (rule, file, line, snippet) each time.
    const seen = new Set<string>();
    for (const entry of outcome.compiled) {
      if (!ours(entry.entry)) continue;
      let own: { finding: Finding; column: number | undefined }[] | string;
      try {
        own = await lintCompiled(linter, lintConfig, p.root, entry, ignorePath, { files: tokenFiles, names: tokenNames });
      } catch (err) {
        own = `${entry.label}: ${errorText(err).split('\n')[0]}`;
      }
      if (typeof own === 'string') {
        failed.push({ file: entry.entry, error: own });
        continue;
      }
      const fresh = own.filter(({ finding: f, column }) => {
        const key = `${f.rule}\0${f.file}\0${f.line}\0${f.snippet}`;
        const columns = sourceAt.get(atKey(f));
        if ((columns !== undefined && (column === undefined || columns.has(column))) || seen.has(key)) return false;
        seen.add(key);
        return true;
      }).map((x) => x.finding);
      findings.push(...annotate(fresh, suppressions));
    }
  }

  // A file in `failed` is an error, never a pass: its findings come back once it can be checked.
  const errors = new Map<string, string[]>();
  for (const f of failed) errors.set(f.file, [...(errors.get(f.file) ?? []), f.error]);
  const byFile = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  return {
    findings: findings.filter((f) => f.file === undefined || (!errors.has(f.file) && !hiddenFailed.has(f.file))),
    files: [...files],
    failed: [...errors].sort(([a], [b]) => byFile(a, b)).map(([file, list]) => ({ file, error: list.join('\n') })),
    ...(outcome !== null ? { feeds: runFeeds } : {}),
    ...(notes.size > 0 ? { notes } : {}),
  };
}

// Lints an entry's compiled CSS with the registry rule, each finding mapped to its source; a string is a failure.
async function lintCompiled(
  linter: typeof stylelint,
  config: stylelint.Config,
  root: string,
  entry: CompiledEntry,
  ignorePath: string,
  tokens: { files: ReadonlySet<string>; names: ReadonlySet<string> }, // partly exempt kit files (round 5 row 1)
): Promise<{ finding: Finding; column: number | undefined }[] | string> {
  const out = await linter.lint({
    code: entry.css,
    codeFilename: path.join(root, `${entry.entry}.compiled.css`),
    config,
    cwd: root,
    ignoreDisables: true,
    ignorePath,
    disableDefaultIgnores: true, // as the source lint: an entry under node_modules is one git tracks (round 6 row 3)
    quietDeprecationWarnings: true,
  });
  const result = out.results[0];
  if (result === undefined || result.ignored === true) return `${entry.label}: stylelint ignored the compiled CSS`;
  const syntax = result.warnings.find((w) => w.rule === 'CssSyntaxError');
  if (syntax !== undefined) return `${entry.label}: the compiled CSS can't be parsed: ${syntax.line}:${syntax.column} ${message(syntax)}`;
  const problems = [...result.invalidOptionWarnings.map((w) => `invalid option: ${w.text}`), ...result.parseErrors.map((w) => w.text)];
  if (problems.length > 0) return `${entry.label}: ${problems.join('\n')}`;
  const parsed = postcssParse(entry.css, { map: false });
  const cssStarts = lineStarts(entry.css);
  const places = locateAll(parsed, result.warnings, entry.css, cssStarts);
  return result.warnings.flatMap((w) => {
    const at = entry.place(w.line, w.column);
    if (at === null) return []; // a generated file: exempt
    // a registry token's definition that comes from a partly exempt kit file, wherever the finding would be reported
    if (at.source !== undefined && tokens.files.has(at.source) && inTokenDefinition(parsed, w, tokens.names)) return [];
    const { symbol, snippet } = places.get(w)!;
    const where = at.from === undefined ? `in the compiled CSS of ${entry.label}` : `in the compiled CSS of ${entry.label}, from ${at.from}`;
    const finding: Finding = { rule: ruleId(w.rule), scope: 'web', stage: 'source', message: `${message(w)} (${where})`, file: at.file, line: at.line, symbol, snippet };
    return [{ finding, column: at.column }];
  });
}
