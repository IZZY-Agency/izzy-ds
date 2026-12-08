// The ESLint runner (Plan 4 Task 6): the project's ESLint with the kit's packs and none of the project's own setup. Its
// config file, inline directives, bulk suppressions (eslint-suppressions.json) and ignores are all off. izzy-ds finds
// the inline markers itself and reports each finding they would have hidden, with the marker (Review Focus 2).
import { realpath } from 'node:fs/promises';
import path from 'node:path';
import { parseSync } from 'oxc-parser';
import { readTextSafe } from '../../../core/safe-fs.js';
import type { Finding } from '../../../core/types.js';
import type { WebProject } from '../project.js';
import { importFromProject } from '../tools.js';
import { choosePacks, kitEslintConfig } from './eslint-packs.js';
import type { ToolRun } from './stylelint-run.js';
import { annotate, findSuppressions, suppressionsOf, type MarkerComment, type Suppression } from './suppressions.js';
import { scriptRefusal } from './templates/nesting.js';

// The parts of ESLint's Node.js API the runner uses (flat config: ESLint 8.57 and later).
interface LintMessage {
  ruleId: string | null;
  message: string;
  line?: number;
  column?: number;
}
interface LintResult {
  filePath: string;
  messages: LintMessage[];
}
type ESLintClass = new (options: Record<string, unknown>) => { lintFiles(patterns: string[]): Promise<LintResult[]> };
interface ESLintModule {
  loadESLint?: (options: { useFlatConfig: boolean }) => Promise<ESLintClass>;
}
// An ESTree node as oxc-parser gives it, with UTF-16 offsets.
interface Node {
  type: string;
  start: number;
  end: number;
  [key: string]: unknown;
}

// The files the packs lint: JavaScript that may hold JSX, and TSX (kitEslintConfig's ESLINT_FILES).
const JS_EXTENSIONS = ['.js', '.jsx', '.mjs', '.cjs'];
const lintable = (file: string) => file.endsWith('.tsx') || JS_EXTENSIONS.some((ext) => file.endsWith(ext));

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));
const isNode = (v: unknown): v is Node => typeof v === 'object' && v !== null && typeof (v as { type?: unknown }).type === 'string';

// ESLint's line breaks (its SourceCode splits lines on these); '\n' is what editors, git and the markers count.
const ESLINT_BREAKS = /\r\n|[\r\n\u2028\u2029]/g;
const NEWLINE = /\n/g;

function lineStarts(text: string, breaks: RegExp): number[] {
  const starts = [0];
  for (const m of text.matchAll(breaks)) starts.push(m.index + m[0].length);
  return starts;
}

// 1-based line of a character offset.
function lineOf(starts: number[], offset: number): number {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid]! <= offset) lo = mid;
    else hi = mid - 1;
  }
  return lo + 1;
}

const nameOf = (id: unknown): string | null =>
  isNode(id) && id.type === 'Identifier' && typeof id['name'] === 'string' ? (id['name'] as string) : null;

/**
 * The name of the nearest function, class or `const` that encloses `offset`: a named function declaration or
 * expression, a class (as the Task 5 scanner names a class component), or the identifier a `const` declares. With
 * none, `(module)`. An anonymous function (`export default function () {}`) has no name, so the search goes outward.
 */
const NAMED = new Set(['FunctionDeclaration', 'FunctionExpression', 'ClassDeclaration', 'ClassExpression']);

function symbolAt(program: Node, offset: number): string {
  let found: string | null = null;
  // Outermost first, so each name found deeper replaces the one around it. `inConst`: a declarator of a `const`.
  const visit = (node: Node, inConst: boolean): void => {
    if (offset < node.start || offset >= node.end) return;
    if (NAMED.has(node.type) || (inConst && node.type === 'VariableDeclarator')) found = nameOf(node['id']) ?? found;
    const constChildren = node.type === 'VariableDeclaration' && node['kind'] === 'const';
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) {
        for (const v of value) if (isNode(v)) visit(v, constChildren);
      } else if (isNode(value)) visit(value, constChildren);
    }
  };
  visit(program, false);
  return found ?? '(module)';
}

// One file, parsed once with oxc-parser: ESLint's (line, column) to an offset, then the '\n' line, its text and the
// enclosing symbol; and its suppression markers, read from the comments the parser found.
function locator(file: string, text: string) {
  // ESLint drops a byte order mark before it counts lines and columns.
  const body = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const eslintStarts = lineStarts(body, ESLINT_BREAKS);
  const starts = lineStarts(body, NEWLINE);
  let parsed: { program: Node; comments: { type: 'Line' | 'Block'; value: string; start: number; end: number }[] } | null | undefined;
  const parsedOf = () => {
    if (parsed === undefined) {
      try {
        const lang = file.endsWith('.tsx') ? ('tsx' as const) : ('jsx' as const);
        const options = file.endsWith('.cjs') ? { lang, sourceType: 'commonjs' as const } : { lang };
        // a body nested deeper than oxc survives gives no symbols (PR #16 round 8: oxc aborts the process)
        if (scriptRefusal(body, true, lang === 'tsx') !== null) throw new Error('too deeply nested for oxc-parser');
        const result = parseSync(file, body, options);
        parsed = { program: result.program as unknown as Node, comments: result.comments };
      } catch {
        parsed = null;
      }
    }
    return parsed;
  };
  return {
    at(m: LintMessage): { line: number; symbol: string; snippet: string } {
      const start = eslintStarts[Math.max((m.line ?? 1) - 1, 0)] ?? body.length;
      const offset = Math.min(start + Math.max((m.column ?? 1) - 1, 0), body.length);
      const line = lineOf(starts, offset);
      const snippet = body.slice(starts[line - 1], starts[line] ?? body.length).trim();
      const tree = parsedOf();
      return { line, symbol: tree === null ? '(module)' : symbolAt(tree.program, offset), snippet };
    },
    /**
     * The file's markers, from the comments the parser found (JSX `{/* … *\/}` included): a marker-like text in a
     * string or a template literal is not a comment, so it annotates nothing, as in the stylelint runner. Only if oxc
     * can't parse a file ESLint could does this fall back to the text scan.
     */
    suppressions(): Suppression[] {
      const tree = parsedOf();
      if (tree === null) return findSuppressions(text);
      const comments: MarkerComment[] = tree.comments.map((c) => ({
        body: c.value.trim(),
        offset: c.start,
        startLine: lineOf(starts, c.start),
        endLine: lineOf(starts, Math.max(c.end - 1, c.start)),
        reads: 'tools',
        ...(c.type === 'Block' ? { block: true as const } : {}),
      }));
      return suppressionsOf(comments, starts.length);
    },
  };
}

/**
 * Runs `make` (constructing an ESLint) with `process.emitWarning` dropping only ESLint's `ESLintIgnoreWarning`, and
 * restores it afterwards. ESLint 9 and 10 warn on stderr when the cwd holds an `.eslintignore`, which izzy-ds never
 * reads (ignores are off), so the warning would only pollute the output. ESLint's WarningService takes
 * `process.emitWarning` when the constructor runs, and checks for the file right then; every other warning it emits
 * later still goes through to the original. Construction is synchronous, so nothing else sees the swap.
 */
function withoutIgnoreWarning<T>(make: () => T): T {
  const emit = process.emitWarning;
  const filtered = (warning: string | Error, ...rest: unknown[]): void => {
    const first = rest[0];
    const type = typeof first === 'string' ? first : typeof first === 'object' && first !== null ? (first as { type?: unknown }).type : undefined;
    if (type === 'ESLintIgnoreWarning' || (warning instanceof Error && warning.name === 'ESLintIgnoreWarning')) return;
    (emit as (warning: string | Error, ...rest: unknown[]) => void)(warning, ...rest);
  };
  process.emitWarning = filtered as typeof process.emitWarning;
  try {
    return make();
  } finally {
    process.emitWarning = emit;
  }
}

const byPosition = (a: LintMessage, b: LintMessage) =>
  (a.line ?? 0) - (b.line ?? 0) || (a.column ?? 0) - (b.column ?? 0) || ((a.ruleId ?? '') < (b.ruleId ?? '') ? -1 : (a.ruleId ?? '') > (b.ruleId ?? '') ? 1 : 0);

/**
 * Lints each `.js`, `.jsx`, `.mjs`, `.cjs` and `.tsx` file with the project's ESLint and the kit's packs. A file ESLint
 * can't check (another extension, TSX without a TSX parser installed, a parse error, an ignore warning) ends in
 * `failed`. Null when no pack applies to the project.
 */
export async function runEslint(p: WebProject, files: string[]): Promise<ToolRun | null> {
  const packs = choosePacks(p);
  if (packs.length === 0) return null;

  const findings: Finding[] = [];
  const failed: ToolRun['failed'] = [];
  const fail = (file: string, error: string) => failed.push({ file, error });
  const texts = new Map<string, string>();
  for (const file of files) {
    if (!lintable(file)) {
      fail(file, 'not a .js, .jsx, .mjs, .cjs or .tsx file: the ESLint packs apply to those only');
    } else if (file.endsWith('.tsx') && p.tsxParser === null) {
      fail(file, "typescript-eslint is not installed in the project, so ESLint can't parse this .tsx file");
    } else {
      try {
        texts.set(file, await readTextSafe(p.root, file));
      } catch (err) {
        fail(file, errorText(err));
      }
    }
  }

  if (texts.size > 0) {
    const eslint = await importFromProject<ESLintModule>(p.dir, 'eslint', p.root);
    if (typeof eslint.loadESLint !== 'function') {
      for (const file of texts.keys()) fail(file, "the project's ESLint has no flat-config API (loadESLint); the packs need ESLint 8.57 or later");
    } else {
      const ESLint = await eslint.loadESLint({ useFlatConfig: true });
      const options = {
        cwd: p.dir,
        overrideConfigFile: true, // never the project's eslint.config.*
        overrideConfig: await kitEslintConfig(p, packs),
        allowInlineConfig: false, // eslint-disable comments are not honoured
        ignore: false, // nor are the config's ignores
        // ESLint 10's Node.js API can apply eslint-suppressions.json. ESLint 8 and 9 never apply it there (only their
        // CLI does), and their option validation refuses the key ("Unknown options: applySuppressions").
        ...((p.eslintMajor ?? 0) >= 10 ? { applySuppressions: false } : {}),
      };
      const linter = withoutIgnoreWarning(() => new ESLint(options));
      // From the real root, as p.dir (ESLint's cwd) is: a file reached through a symlinked parent of the root would
      // otherwise sit outside ESLint's base path, which ignores it.
      const realRoot = await realpath(p.root);
      const abs = (file: string) => path.resolve(realRoot, file);
      const results = new Map<string, LintResult>();
      const keep = (rs: LintResult[]) => {
        for (const r of rs) results.set(path.resolve(r.filePath), r);
      };
      try {
        keep(await linter.lintFiles([...texts.keys()].map(abs)));
      } catch {
        // A rule or parser that throws aborts the whole call: lint file by file to tell which file it was.
        for (const file of texts.keys()) {
          try {
            keep(await linter.lintFiles([abs(file)]));
          } catch (err) {
            fail(file, errorText(err));
            texts.delete(file);
          }
        }
      }
      for (const [file, text] of texts) {
        const result = results.get(abs(file));
        if (result === undefined) {
          fail(file, 'ESLint gave no result for the file');
          continue;
        }
        // A message without a rule is ESLint's own: a parse error, or a warning that the file was ignored.
        const own = result.messages.filter((m) => m.ruleId === null);
        if (own.length > 0) {
          fail(file, own.map((m) => (m.line === undefined ? m.message : `${m.line}:${m.column ?? 0} ${m.message}`)).join('\n'));
          continue;
        }
        const located = locator(file, text);
        const fileFindings: Finding[] = [...result.messages].sort(byPosition).map((m) => ({
          rule: `web/eslint/${m.ruleId}`,
          scope: 'web',
          stage: 'source',
          message: m.message,
          file,
          ...located.at(m),
        }));
        findings.push(...annotate(fileFindings, new Map([[file, located.suppressions()]])));
      }
    }
  }

  const order = new Map(files.map((f, i) => [f, i]));
  failed.sort((a, b) => order.get(a.file)! - order.get(b.file)!);
  return { findings, files: [...files], failed };
}
