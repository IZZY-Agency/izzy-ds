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
import { loadSyntax } from './feeds.js';
import { compileEntries, markupStyleBlocks, type CompiledEntry } from './preprocessor-compile.js';
import { lineOf, lineStarts } from './lines.js';
import { callOf, definitionOf, hasParamsBody, parameterDefaultsOf, signatureOf, type PreprocessorNode } from './preprocessor.js';
import { compiledStylelintConfig, kitStylelintConfig, projectSyntaxes, SYNTAX_PACKAGES, syntaxKindOf, type Syntaxes } from './stylelint-config.js';
import { pluginPath } from './stylelint-rules.js';
import { annotate, htmlComments, neutralisePostcssMarkers, suppressionsOf, type MarkerComment, type Suppression } from './suppressions.js';

export interface ToolRun {
  findings: Finding[];
  files: string[]; // every file the tool was given; `failed` names those it could not check
  failed: { file: string; error: string }[];
}
export interface StylelintRunOptions {
  registry: Registry;
  tailwind: Record<string, string>;
  feeds: ReadonlySet<string>; // collected across the whole run (collectScope)
  generated: string[]; // config globs, repo-relative
  variables: ReadonlyMap<string, readonly string[]>; // preprocessor variable definitions across the run (collectScope)
  functions: ReadonlySet<string>; // SCSS functions the run defines (collectScope)
  compile?: boolean; // the compiled check of SCSS and Less entries; default true (izzy-ds check)
  // The compiled check's files (default `files`): it chooses its entries among them, resolves imports against them and
  // places findings on them, while the source-level pass stays on `files`. Under an edit scope (Task 9) they are the
  // entries whose import closure holds a scoped file, with those closures.
  compileFiles?: string[];
  preprocessor?: { loadPaths: string[]; prepend: string[] }; // web option `preprocessor`: load paths and prepended files, repo-relative
}

/** The kit's empty ignore file: stylelint reads `.stylelintignore` from its cwd unless `ignorePath` names another. */
export const EMPTY_STYLELINTIGNORE = 'templates/web/empty.stylelintignore';

// A finding's place for the compiled check's dedupe: rule, file, line and the property its snippet starts with.
const atKey = (f: Finding) => {
  const snippet = f.snippet ?? '';
  const property = (snippet.includes(':') ? snippet.slice(0, snippet.indexOf(':')) : snippet).trim().toLowerCase();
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

// Enclosing rules and at-rules, outermost first.
function chainOf(node: Ancestry | undefined): string[] {
  const chain: string[] = [];
  for (let n = node; n !== undefined; n = n.parent) {
    if (n.type === 'rule') chain.unshift(squash(n.selector ?? ''));
    else if (n.type === 'atrule') chain.unshift(squash(`@${n.name ?? ''} ${n.params ?? ''}`));
  }
  return chain;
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

function symbolOf(node: ChildNode, text: string, starts: readonly number[]): string {
  const chain = chainOf(node.parent);
  if (chain.length > 0) return chain.join(' > ');
  const root = rootOf(node);
  return (root && attributeSymbol(root, text, starts)) ?? '(root)';
}

const isDefinition = (n: ChildNode) => definitionOf(n as PreprocessorNode) !== null;

// A mixin or function definition with parameter defaults, when the warning is at its start (where the plugin reports).
const isDefaultsAt = (n: ChildNode, pos: Pos) =>
  n.source?.start?.line === pos.line && n.source.start.column === pos.column && parameterDefaultsOf(n as PreprocessorNode).length > 0;

// The declaration (or Less variable, mixin call, or mixin or function signature) a warning points into, the innermost if
// several span it, for its symbol and snippet.
function locate(parsed: Root | Document, w: stylelint.Warning, text: string, starts: readonly number[]): { symbol: string; snippet: string } {
  const pos = { line: w.line, column: w.column };
  let decl: ChildNode | undefined;
  parsed.walk((n) => {
    if (isDefaultsAt(n, pos) || ((n.type === 'decl' || isDefinition(n) || callOf(n as PreprocessorNode) !== null) && spans(n, pos))) decl = n;
  });
  if (decl !== undefined) {
    const node = decl as PreprocessorNode;
    const snippet = isDefaultsAt(decl, pos) ? signatureOf(node) : (callOf(node)?.snippet ?? decl.toString());
    return { symbol: symbolOf(decl, text, starts), snippet };
  }
  let container: ChildNode | undefined;
  parsed.walk((n) => {
    if ((n.type === 'rule' || n.type === 'atrule') && spans(n, pos)) container = n;
  });
  const line = text.slice(starts[w.line - 1] ?? 0, starts[w.line] ?? text.length).trim();
  return { symbol: container === undefined ? '(root)' : chainOf(container).join(' > '), snippet: line };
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
function styleComments(parsed: Root | Document, starts: readonly number[]): MarkerComment[] {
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

// postcss-html 2.0.0 (lib/syntax/build-syntax-resolver.js) parses a block in a lang other than css (or `postcss`) only
// with that syntax installed, and skips one it has no syntax for without a word. An external block has nothing inline.
function unsupportedStyles(text: string, syntaxes: Syntaxes, astro: boolean): string[] {
  const supported = (lang: string) =>
    lang === 'css' || lang === 'postcss' || (lang === 'scss' && syntaxes.scss !== null) || (lang === 'less' && syntaxes.less !== null);
  const langs = markupStyleBlocks(text, astro).filter((b) => !b.external).map((b) => b.lang);
  return [...new Set(langs.filter((l) => !supported(l)))].map((l) => `unsupported <style lang="${l}">; izzy-ds can't check it`);
}

/** Lints each file with the project's stylelint and the kit config; a file stylelint can't parse ends in `failed`. */
export async function runStylelint(p: WebProject, files: string[], opts: StylelintRunOptions): Promise<ToolRun> {
  const linter = (await importFromProject<{ default: typeof stylelint }>(p.dir, 'stylelint')).default;
  const syntaxes = projectSyntaxes(p.dir);
  const config = kitStylelintConfig({
    strictValuePlugin: resolveFromProject(p.dir, 'stylelint-declaration-strict-value'),
    izzyPlugin: pluginPath(),
    syntaxes,
    registry: opts.registry,
    tailwind: opts.tailwind,
    feeds: [...opts.feeds].sort(),
    generated: opts.generated,
    root: p.root,
    variables: Object.fromEntries([...opts.variables].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => [k, [...v]])),
    functions: [...opts.functions].sort(),
  });
  const ignorePath = path.join(packageRoot(), EMPTY_STYLELINTIGNORE);

  const compile = opts.compile !== false;
  const findings: Finding[] = [];
  const failed: ToolRun['failed'] = [];
  const suppressions = new Map<string, Suppression[]>();
  // Where each source-level finding sits, for the compiled check: (rule, file, line, property) → its columns.
  const sourceAt = new Map<string, Set<number>>();
  for (const file of files) {
    const fail = (error: string) => failed.push({ file, error });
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
      const unsupported = kind === 'html' ? unsupportedStyles(text, syntaxes, path.posix.extname(file) === '.astro') : [];
      if (unsupported.length > 0) {
        fail(unsupported.join('\n'));
        continue;
      }
      code = neutralisePostcssMarkers(text);
      const out = await linter.lint({
        code,
        codeFilename: abs,
        config,
        cwd: p.root,
        ignoreDisables: true,
        ignorePath,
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
    const own: Finding[] = [...result.warnings]
      .sort((a, b) => a.line - b.line || a.column - b.column || (a.rule < b.rule ? -1 : a.rule > b.rule ? 1 : 0))
      .map((w) => {
        const finding: Finding = { rule: ruleId(w.rule), scope: 'web', stage: 'source', message: message(w), file, line: w.line, ...locate(parsed, w, text, starts) };
        const key = atKey(finding);
        if (!sourceAt.has(key)) sourceAt.set(key, new Set());
        sourceAt.get(key)!.add(w.column);
        return finding;
      });
    const comments = [...styleComments(parsed, starts), ...(kind === 'html' ? htmlComments(text, starts, path.posix.extname(file) === '.astro') : [])];
    suppressions.set(file, suppressionsOf(comments, starts.length));
    findings.push(...annotate(own, new Map([[file, suppressions.get(file)!]])));
  }

  if (compile) {
    const compileFiles = opts.compileFiles ?? files;
    // A compiled finding can land on a compiled file the source pass didn't lint: read its markers too.
    for (const file of compileFiles) {
      if (!suppressions.has(file)) suppressions.set(file, await markersOf(p, file));
    }
    const outcome = await compileEntries(p, compileFiles, {
      loadPaths: opts.preprocessor?.loadPaths ?? [],
      prepend: opts.preprocessor?.prepend ?? [],
      generated: opts.generated,
    });
    failed.push(...outcome.failed);
    const lintConfig = compiledStylelintConfig({ izzyPlugin: pluginPath(), registry: opts.registry, tailwind: opts.tailwind, root: p.root, generated: opts.generated });
    // A compiled finding is new unless a source-level finding of its rule sits on the same property at that line (and
    // column, when the map gives one), and it counts once: a partial that several entries include gives the same
    // (rule, file, line, snippet) each time.
    const seen = new Set<string>();
    for (const entry of outcome.compiled) {
      let own: { finding: Finding; column: number | undefined }[] | string;
      try {
        own = await lintCompiled(linter, lintConfig, p.root, entry, ignorePath);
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
    findings: findings.filter((f) => f.file === undefined || !errors.has(f.file)),
    files: [...files],
    failed: [...errors].sort(([a], [b]) => byFile(a, b)).map(([file, list]) => ({ file, error: list.join('\n') })),
  };
}

// The markers of a file the source pass didn't lint, read as it reads them; none when it can't be read or parsed.
async function markersOf(p: WebProject, file: string): Promise<Suppression[]> {
  const kind = syntaxKindOf(file);
  if (kind === null) return [];
  try {
    const text = await readTextSafe(p.root, file);
    const parsed = (await loadSyntax(p, kind)).parse(neutralisePostcssMarkers(text), { from: path.join(p.root, file) });
    const starts = lineStarts(text);
    const astro = path.posix.extname(file) === '.astro';
    return suppressionsOf([...styleComments(parsed, starts), ...(kind === 'html' ? htmlComments(text, starts, astro) : [])], starts.length);
  } catch {
    return [];
  }
}

// Lints an entry's compiled CSS with the registry rule, each finding mapped to its source; a string is a failure.
async function lintCompiled(
  linter: typeof stylelint,
  config: stylelint.Config,
  root: string,
  entry: CompiledEntry,
  ignorePath: string,
): Promise<{ finding: Finding; column: number | undefined }[] | string> {
  const out = await linter.lint({
    code: entry.css,
    codeFilename: path.join(root, `${entry.entry}.compiled.css`),
    config,
    cwd: root,
    ignoreDisables: true,
    ignorePath,
    quietDeprecationWarnings: true,
  });
  const result = out.results[0];
  if (result === undefined || result.ignored === true) return `${entry.label}: stylelint ignored the compiled CSS`;
  const syntax = result.warnings.find((w) => w.rule === 'CssSyntaxError');
  if (syntax !== undefined) return `${entry.label}: the compiled CSS can't be parsed: ${syntax.line}:${syntax.column} ${message(syntax)}`;
  const problems = [...result.invalidOptionWarnings.map((w) => `invalid option: ${w.text}`), ...result.parseErrors.map((w) => w.text)];
  if (problems.length > 0) return `${entry.label}: ${problems.join('\n')}`;
  const parsed = postcssParse(entry.css);
  const cssStarts = lineStarts(entry.css);
  return result.warnings.flatMap((w) => {
    const at = entry.place(w.line, w.column);
    if (at === null) return []; // a generated file: exempt
    const { symbol, snippet } = locate(parsed, w, entry.css, cssStarts);
    const where = at.from === undefined ? `in the compiled CSS of ${entry.label}` : `in the compiled CSS of ${entry.label}, from ${at.from}`;
    const finding: Finding = { rule: ruleId(w.rule), scope: 'web', stage: 'source', message: `${message(w)} (${where})`, file: at.file, line: at.line, symbol, snippet };
    return [{ finding, column: at.column }];
  });
}
