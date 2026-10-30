// The stylelint runner (Plan 4 Task 4): the project's stylelint with the kit config, its own disables, ignore file and
// postcss-html markers off. Suppression markers are reported on the findings they cover, never honoured.
import { Parser } from 'htmlparser2';
import path from 'node:path';
import type { ChildNode, Document, Root } from 'postcss';
import type stylelint from 'stylelint';
import { packageRoot } from '../../../core/package-root.js';
import type { Registry } from '../../../core/registry.js';
import { readTextSafe } from '../../../core/safe-fs.js';
import type { Finding } from '../../../core/types.js';
import type { WebProject } from '../project.js';
import { importFromProject, resolveFromProject } from '../tools.js';
import { loadSyntax } from './feeds.js';
import { lineOf, lineStarts } from './lines.js';
import { callOf, definitionOf, hasParamsBody, parameterDefaultsOf, signatureOf, type PreprocessorNode } from './preprocessor.js';
import { kitStylelintConfig, projectSyntaxes, SYNTAX_PACKAGES, syntaxKindOf, type Syntaxes } from './stylelint-config.js';
import { pluginPath } from './stylelint-rules.js';
import { annotate, htmlComments, neutralisePostcssMarkers, suppressionsOf, type MarkerComment } from './suppressions.js';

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
}

/** The kit's empty ignore file: stylelint reads `.stylelintignore` from its cwd unless `ignorePath` names another. */
export const EMPTY_STYLELINTIGNORE = 'templates/web/empty.stylelintignore';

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

// postcss-html 2.0.0 (lib/html/extract-styles.js, lib/syntax/build-syntax-resolver.js): a <style>'s lang is the subtype
// of its `type`, else its `lang`, else css, and `postcss` means css. A block in any other lang is parsed only with that
// syntax installed, and one it has no syntax for is skipped without a word. An external block (`src`, no content) has
// nothing inline to check.
function styleLangs(text: string): string[] {
  const sub = (v: string | undefined, re: RegExp) => (v === undefined ? undefined : re.exec(v)?.[1]?.toLowerCase());
  const langs: string[] = [];
  let open: { lang: string; external: boolean; content: string } | null = null;
  const parser = new Parser({
    onopentag(name, attrs) {
      if (name !== 'style') return;
      const lang = sub(attrs.type, /^\w+\/(?:x-)?(\w+)$/i) ?? sub(attrs.lang, /^(\w+)(?:\?.+)?$/) ?? 'css';
      open = { lang, external: attrs.src !== undefined || attrs.href !== undefined, content: '' };
    },
    ontext(data) {
      if (open !== null) open.content += data;
    },
    onclosetag(name) {
      if (name !== 'style' || open === null) return;
      if (!(open.external && open.content.trim() === '')) langs.push(open.lang);
      open = null;
    },
  });
  parser.write(text);
  parser.end();
  return langs;
}

function unsupportedStyles(text: string, syntaxes: Syntaxes): string[] {
  const supported = (lang: string) =>
    lang === 'css' || lang === 'postcss' || (lang === 'scss' && syntaxes.scss !== null) || (lang === 'less' && syntaxes.less !== null);
  return [...new Set(styleLangs(text).filter((l) => !supported(l)))].map((l) => `unsupported <style lang="${l}">; izzy-ds can't check it`);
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

  const findings: Finding[] = [];
  const failed: ToolRun['failed'] = [];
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
      const unsupported = kind === 'html' ? unsupportedStyles(text, syntaxes) : [];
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
    if (body) {
      fail("Less each() bodies can't be checked; unroll it or use a mixin");
      continue;
    }
    const starts = lineStarts(text);
    const own: Finding[] = [...result.warnings]
      .sort((a, b) => a.line - b.line || a.column - b.column || (a.rule < b.rule ? -1 : a.rule > b.rule ? 1 : 0))
      .map((w) => ({ rule: ruleId(w.rule), scope: 'web', stage: 'source', message: message(w), file, line: w.line, ...locate(parsed, w, text, starts) }));
    const comments = [...styleComments(parsed, starts), ...(kind === 'html' ? htmlComments(text, starts, path.posix.extname(file) === '.astro') : [])];
    findings.push(...annotate(own, new Map([[file, suppressionsOf(comments, starts.length)]])));
  }
  return { findings, files: [...files], failed };
}
