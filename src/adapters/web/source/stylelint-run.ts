// The stylelint runner (Plan 4 Task 4): the project's stylelint with the kit config, its own disables, ignore file and
// postcss-html markers off. Suppression markers are reported on the findings they cover, never honoured.
import path from 'node:path';
import type { ChildNode, Declaration, Document, Root } from 'postcss';
import type stylelint from 'stylelint';
import { packageRoot } from '../../../core/package-root.js';
import type { Registry } from '../../../core/registry.js';
import { readTextSafe } from '../../../core/safe-fs.js';
import type { Finding } from '../../../core/types.js';
import type { WebProject } from '../project.js';
import { importFromProject, resolveFromProject } from '../tools.js';
import { loadSyntax } from './feeds.js';
import { kitStylelintConfig, projectSyntaxes, SYNTAX_PACKAGES, syntaxKindOf } from './stylelint-config.js';
import { pluginPath } from './stylelint-rules.js';
import { annotate, findSuppressions, neutralisePostcssMarkers } from './suppressions.js';

export interface ToolRun {
  findings: Finding[];
  files: string[]; // every file the tool was given; `failed` names those it could not check
  failed: { file: string; error: string }[];
}
export interface StylelintRunOptions {
  registry: Registry;
  tailwind: Record<string, string>;
  feeds: ReadonlySet<string>; // collected across the whole run (collectFeeds)
  generated: string[]; // config globs, repo-relative
}

/** The kit's empty ignore file: stylelint reads `.stylelintignore` from its cwd unless `ignorePath` names another. */
export const EMPTY_STYLELINTIGNORE = 'templates/web/empty.stylelintignore';

// The izzy-ds plugin matches `generated` against paths relative to process.cwd(), and config globs are relative to the
// repo root. A root outside process.cwd() can't be expressed that way: then no file is exempt, and the source stage
// (which drops generated files before the run) keeps generated files out.
function generatedForPlugin(root: string, globs: string[]): string[] {
  const rel = path.relative(process.cwd(), root).split(path.sep).join('/');
  if (rel === '') return [...globs];
  if (rel === '..' || rel.startsWith('../') || path.isAbsolute(rel)) return [];
  return globs.map((g) => `${rel}/${g}`);
}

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
function attributeSymbol(root: Root, text: string, starts: number[]): string | null {
  const start = root.source?.start;
  if (!(root.source as { inline?: boolean } | undefined)?.inline || start === undefined) return null;
  const offset = (starts[start.line - 1] ?? 0) + start.column - 1;
  const tags = [...text.slice(0, offset).matchAll(/<([A-Za-z][\w:.-]*)(?=[\s/>])/g)];
  return `${tags.at(-1)?.[1] ?? 'element'}[style]`;
}

function symbolOf(node: Declaration, text: string, starts: number[]): string {
  const chain = chainOf(node.parent);
  if (chain.length > 0) return chain.join(' > ');
  const root = rootOf(node);
  return (root && attributeSymbol(root, text, starts)) ?? '(root)';
}

// The declaration a warning points into (the innermost, if several span it), for its symbol and snippet.
function locate(parsed: Root | Document, w: stylelint.Warning, text: string, starts: number[]): { symbol: string; snippet: string } {
  const pos = { line: w.line, column: w.column };
  let decl: Declaration | undefined;
  parsed.walkDecls((d) => {
    if (spans(d, pos)) decl = d;
  });
  if (decl !== undefined) return { symbol: symbolOf(decl, text, starts), snippet: decl.toString() };
  let container: ChildNode | undefined;
  parsed.walk((n) => {
    if ((n.type === 'rule' || n.type === 'atrule') && spans(n, pos)) container = n;
  });
  const line = text.slice(starts[w.line - 1] ?? 0, starts[w.line] ?? text.length).trim();
  return { symbol: container === undefined ? '(root)' : chainOf(container).join(' > '), snippet: line };
}

function lineStarts(text: string): number[] {
  const starts = [0];
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) starts.push(i + 1);
  return starts;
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
    generated: generatedForPlugin(p.root, opts.generated),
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
    const starts = lineStarts(text);
    const own: Finding[] = [...result.warnings]
      .sort((a, b) => a.line - b.line || a.column - b.column || (a.rule < b.rule ? -1 : a.rule > b.rule ? 1 : 0))
      .map((w) => ({ rule: ruleId(w.rule), scope: 'web', stage: 'source', message: message(w), file, line: w.line, ...locate(parsed, w, text, starts) }));
    findings.push(...annotate(own, new Map([[file, findSuppressions(text)]])));
  }
  return { findings, files: [...files], failed };
}
