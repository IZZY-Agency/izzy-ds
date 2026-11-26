// The kit's stylelint config (Plan 4 Task 4, spec §7.2): raw values, hex colours, units, flow-relative layout, and the
// izzy-ds registry and motion rules. Shared by the runner and the editor config; it names the plugins by path, hands
// stylelint the syntax objects the kit loaded, and never loads stylelint itself.
import path from 'node:path';
import postcss, { Input, type Document, type Root, type Syntax } from 'postcss';
import type stylelint from 'stylelint';
import type { Registry } from '../../../core/registry.js';
import { MARKUP_EXT } from '../project.js';
const PLAIN_CSS_EXT = new Set(['.css', '.pcss', '.postcss']);
import { importFromProject, resolveFromProject, ToolMissingError, toolPackage } from '../tools.js';
import { ALLOWED, groupPropertyPatterns, STRICT_VALUE_PROPERTIES } from './constrained.js';
import { RULES, UNSUPPORTED_BLOCK, unsupportedBlockMessage } from './stylelint-rules.js';

export type StylelintConfig = stylelint.Config;

// The project package that parses each style file kind; plain CSS uses postcss itself.
export const SYNTAX_PACKAGES = { html: 'postcss-html', scss: 'postcss-scss', less: 'postcss-less' } as const;
export type SyntaxKind = keyof typeof SYNTAX_PACKAGES;

/** Which syntax parses a source file: 'css', a project syntax package, or null when it holds no stylesheet. */
export function syntaxKindOf(file: string): 'css' | SyntaxKind | null {
  const ext = path.posix.extname(file).toLowerCase();
  if (PLAIN_CSS_EXT.has(ext)) return 'css';
  if (ext === '.scss') return 'scss';
  if (ext === '.less') return 'less';
  return MARKUP_EXT.has(ext) ? 'html' : null;
}

/** A syntax as the kit hands it to stylelint and parses with itself: a parser always. */
export type KitSyntax = Syntax & { parse: NonNullable<Syntax['parse']> };
/** The syntax each style file kind parses with, as the kit loaded it (loadSyntaxes); null: not installed. */
export type Syntaxes = Record<SyntaxKind, KitSyntax | null>;

export interface KitStylelintInput {
  strictValuePlugin: string | null; // absolute paths; null: not installed, so no strict-value rule (editor, no config)
  izzyPlugin: string;
  syntaxes: Syntaxes; // null: not installed, no override
  registry: Registry | null; // null: no registry, so no izzy-ds rules (editor, no config)
  tailwind: Record<string, string>;
  feeds: Record<string, string[]>; // what each custom property and preprocessor variable feeds (value-check's FeedKey)
  generated: string[]; // globs, relative to `root`
  root: string; // the repo root
  // Preprocessor variable definitions seen across the run; null in an editor, where only the open file's are known,
  // so a variable it doesn't define is unknown and not reported (only izzy-ds check reports undefined variables).
  variables: Record<string, string[]> | null;
  functions: string[]; // SCSS functions the run defines ([] in an editor: the open file's are added by the plugin)
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
const unique = (xs: readonly string[]) => [...new Set(xs)];
const DIMENSION = /^[-+]?(?:\d+|\d*\.\d+)[a-z%]+$/i;

// What declaration-strict-value lets through besides var() and functions: every group's allowed keywords and numbers
// in its allowed units (a size may be 50%), case-insensitively, and whole SCSS `#{…}` / Less `~"…"` interpolations. The
// registry rule judges each group exactly, and reads inside interpolations.
const KEYWORDS = unique(Object.values(ALLOWED).flatMap((g) => g.keywords));
const UNITS = unique(Object.values(ALLOWED).flatMap((g) => g.units));
const IGNORE_VALUES = [
  `/^(?:${KEYWORDS.map(escape).join('|')})$/i`,
  `/^[-+]?(?:\\d+|\\d*\\.\\d+)(?:${UNITS.map(escape).join('|')})$/i`,
  '/^#\\{[\\s\\S]*\\}$/', // SCSS `#{…}`
  '/^~(["\'])[\\s\\S]*\\1$/', // Less `~"…"`, as in `~"@{gap}"`
];

// Units each group's properties may use. A group whose allowed keywords carry a unit (motion's `0s`) is left to the
// registry rule, because this rule would reject the keyword.
function unitAllowedList(): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [group, pattern] of groupPropertyPatterns()) {
    if (ALLOWED[group].keywords.some((k) => DIMENSION.test(k))) continue;
    out[pattern] = [...ALLOWED[group].units];
  }
  return out;
}

// Each kind's files: the basename form matches a file outside stylelint's cwd, which `**/` (absolutised) would not.
const MARKUP_GLOB = [...MARKUP_EXT].map((e) => e.slice(1)).join(',');
const FILES: Record<SyntaxKind, string[]> = {
  html: [`*.{${MARKUP_GLOB}}`, `**/*.{${MARKUP_GLOB}}`],
  scss: ['*.scss', '**/*.scss'],
  less: ['*.less', '**/*.less'],
};

export function kitStylelintConfig(input: KitStylelintInput): StylelintConfig {
  const izzy = {
    registry: input.registry,
    tailwind: input.tailwind,
    feeds: input.feeds,
    generated: input.generated,
    root: input.root,
    variables: input.variables ?? {},
    functions: input.functions,
    unknownVariables: input.variables === null ? 'skip' : 'report',
  };
  // every file kind gets a kit syntax, plain CSS too: stylelint's own parses never read a source map (cssSyntax)
  const overrides: NonNullable<StylelintConfig['overrides']> = [];
  for (const kind of ['html', 'scss', 'less'] as const) {
    const syntax = input.syntaxes[kind];
    if (syntax !== null) overrides.push({ files: FILES[kind], customSyntax: syntax });
  }
  const plugins: string[] = [];
  const rules: NonNullable<StylelintConfig['rules']> = {};
  if (input.strictValuePlugin !== null) {
    plugins.push(input.strictValuePlugin);
    rules['scale-unlimited/declaration-strict-value'] = [STRICT_VALUE_PROPERTIES, { ignoreValues: IGNORE_VALUES, ignoreFunctions: true }];
  }
  rules['color-no-hex'] = true;
  rules['declaration-property-unit-allowed-list'] = unitAllowedList();
  for (const r of ['property-layout-mappings', 'unit-layout-mappings', 'value-keyword-layout-mappings']) rules[r] = 'flow-relative';
  if (input.registry !== null) {
    plugins.push(input.izzyPlugin);
    for (const r of Object.values(RULES)) rules[r] = [true, izzy];
  }
  return { customSyntax: cssSyntax, plugins, rules, overrides };
}

/**
 * The config for the compiled CSS of an SCSS or Less entry: the registry, custom-property declaration, redeclaration
 * and `@apply` rules, with the run's feeds, so a definition the compiler generates (`@each … { --x-#{$k}: $v }`) is
 * judged against every use in the run. The layout-mapping, strict-value, preprocessor-variable and motion rules ran on
 * the source: a variable's value, a mixin's body and an interpolated selector are second places, which the motion rules
 * never read through (PR #16 round 5).
 */
export function compiledStylelintConfig(
  input: Pick<KitStylelintInput, 'izzyPlugin' | 'tailwind' | 'root' | 'generated' | 'feeds'> & { registry: Registry },
): StylelintConfig {
  const options = { registry: input.registry, tailwind: input.tailwind, feeds: input.feeds, root: input.root, generated: input.generated };
  return {
    customSyntax: cssSyntax, // never reads the map a compiled `/*# sourceMappingURL=… */` (kept by Less) names
    plugins: [input.izzyPlugin],
    rules: Object.fromEntries([RULES.use, RULES.declaration, RULES.redeclare, RULES.apply].map((r) => [r, [true, options]])),
  };
}

/** The absolute path `spec` resolves to from `dir`, or null when it isn't installed there. */
export function resolveOptional(dir: string, spec: string): string | null {
  try {
    return resolveFromProject(dir, spec);
  } catch (err) {
    if (err instanceof ToolMissingError) return null;
    throw err;
  }
}

// ---- no source map is ever read (PR #13 round 2 row 8) ----
//
// postcss 8.5.31 (lib/previous-map.js) reads the file a `/*# sourceMappingURL=… */` comment names, with a blocking
// readFileSync, whenever a parse has `from` and no `map: false`, and postcss-html builds its document's Input with the
// caller's options. stylelint parses with `from` and no `map` (lib/getPostcssResult.mjs). So a FIFO named by the comment
// would stop the check: every syntax the kit parses with or hands stylelint passes `map: false`. A compiler's own map is
// passed explicitly (`map: { prev }`, preprocessor-compile.ts), never through these.

// postcss-less 6.0.0's `parse` is `new LessParser(input).parse()` (12 to 30 ms on 200 KB) followed by a walk that, for each
// node, looks its source up in the whole text: `input.css.lastIndexOf(node.source.input.css)`, O(text) per node, so
// 0.8 to 1.8 s on 200 KB and 14 s on 512 KB (hardening row 8, red/row8-less-cost.txt). The walk only corrects the positions
// of the nodes a `//` comment made a new tokenizer read, whose `input.css` is a terminal substring of the text; its result
// is `text.length - substring.length`, and a node read by the original tokenizer shares the one string (offset 0).
// linearLessSyntax does the same walk without the search, over the parser and input classes of the project's own
// postcss-less: the same tree to the byte (less-linear.test.ts). A postcss-less without those files falls back to its own
// `parse`, behind a size limit (MAX_LESS_CHARS: about 15 s a parse on CI, measured at 512 Ki on a loaded Mac 5.5 to 14 s).

/** The most characters of Less source izzy-ds hands postcss-less's own `parse`, where the linear walk is unavailable: 512 Ki. */
export const MAX_LESS_CHARS = 512 * 1024;

/** A Less source too large for postcss-less's quadratic source lookup: an error unit, never a hang. */
export class LessSizeError extends Error {
  constructor(from: string | undefined, bytes: number) {
    super(`${from === undefined ? 'a Less source' : `${from}`} is ${bytes.toLocaleString('en-US')} characters, over izzy-ds's limit of ${MAX_LESS_CHARS.toLocaleString('en-US')} for this postcss-less: its parse looks each node's source up in the whole text, which takes quadratic time (about 15 s at the limit), and its parser and input files that izzy-ds would walk linearly instead are not there; izzy-ds can't check this file`);
    this.name = 'LessSizeError';
  }
}

// postcss-less's PARSER has a quadratic of its own too (round 2, row 11): a `//` comment with an unclosed quote in it before the end of
// its line ("don't") makes the tokenizer read to the line's end as a string, and postcss-less retokenizes the whole rest of
// the text with a new Input, copying it: time and memory O(comments x text). Measured (red/r2-row11-quoted.txt): 150 KB with
// 5,769 such lines 0.65 s and 550 MB, 250 KB (14,000 lines) over 1 GB, 400 KB out of memory (process abort). Read as a count
// of lines with an unclosed quote after a `//`, times the text's length, refused past MAX_LESS_RETOKENIZATION (300 MB, 0.4 s).

/** The most (lines with an unclosed quote after a `//`) x (characters) a Less source may have: 5e8. */
export const MAX_LESS_RETOKENIZATION = 5e8;

/**
 * The lines of `text` where a `//` is followed by a quote that does not close on the same line: the string token the tokenizer
 * reads from it runs past the line's end, and postcss-less retokenizes the rest of the text there (nodes/inline-comment.js).
 * A quote that closes on its line (`// "x"`, `url("http://x")`) makes no such token. One pass over the text: each line is
 * walked once, a string skipped to its closing quote (a backslash escapes), so a long line of quotes costs its length.
 */
export function quotedCommentLines(text: string): number {
  let count = 0;
  for (let at = 0; at < text.length; ) {
    let end = text.indexOf('\n', at);
    if (end === -1) end = text.length;
    let comment = false;
    for (let i = at; i < end; i++) {
      const c = text.charCodeAt(i);
      if (c === 0x2f && text.charCodeAt(i + 1) === 0x2f) {
        comment = true;
        i++;
      } else if (c === 0x22 || c === 0x27) {
        let close = i + 1;
        while (close < end && text.charCodeAt(close) !== c) close += text.charCodeAt(close) === 0x5c ? 2 : 1;
        if (close >= end) {
          if (comment) count++; // unclosed on its line, after a `//`
          break;
        }
        i = close;
      }
    }
    at = end + 1;
  }
  return count;
}

/** A Less source whose quoted comments postcss-less would retokenize past MAX_LESS_RETOKENIZATION: an error unit, never an abort. */
export class LessRetokenizationError extends Error {
  constructor(from: string | undefined, lines: number, chars: number) {
    super(`${from === undefined ? 'a Less source' : from} has ${lines.toLocaleString('en-US')} lines with an unclosed quote after a //, in ${chars.toLocaleString('en-US')} characters: postcss-less retokenizes and copies the rest of the text at each, which takes time and memory in proportion to their product (past ${MAX_LESS_RETOKENIZATION.toLocaleString('en-US')}, over 300 MB and half a second); izzy-ds can't check this file`);
    this.name = 'LessRetokenizationError';
  }
}

/**
 * `syntax`, refusing a Less source with too many quoted comments for its length (LessRetokenizationError) and, when
 * `maxChars` is given, one over that many characters (LessSizeError: postcss-less's own parse, quadratic).
 */
export function withLessLimit(syntax: KitSyntax, maxChars: number | null = MAX_LESS_CHARS): KitSyntax {
  return {
    ...syntax,
    parse: (css, opts) => {
      const text = String(css);
      const from = typeof opts?.from === 'string' ? opts.from : undefined;
      if (maxChars !== null && text.length > maxChars) throw new LessSizeError(from, text.length);
      // the count is cheap (one pass), and only a source long enough to matter is read
      if (text.length > MAX_LESS_RETOKENIZATION / Math.max(1, text.length)) {
        const lines = quotedCommentLines(text);
        if (lines * text.length > MAX_LESS_RETOKENIZATION) throw new LessRetokenizationError(from, lines, text.length);
      }
      return syntax.parse(css, opts);
    },
  };
}

interface LessParserLike { new (input: unknown): { parse(): void; root: Root } }
interface InputLike { new (css: string, opts?: unknown): { css: string; fromOffset(offset: number): { line: number; col: number } | null } }
type Pos = { offset: number; line: number; column: number };

/** postcss-less's `parse` with its position walk made linear: the same tree. `syntax` keeps its stringify. */
export function linearLessSyntax(syntax: KitSyntax, LessParser: LessParserLike, Input: InputLike): KitSyntax {
  return {
    ...syntax,
    parse: (css, opts) => {
      const input = new Input(String(css), opts);
      const parser = new LessParser(input);
      parser.parse();
      const text = input.css;
      parser.root.walk((node) => {
        const source = node.source as { input: { css: string }; start: Pos; end?: Pos };
        if (source.input.css === text) return; // read by the original tokenizer: its positions are right
        const offset = text.length - source.input.css.length;
        // as postcss-less requires: the chunk is a terminal substring of the text (checked at both ends, not by search)
        const n = Math.min(64, source.input.css.length);
        if (offset < 0 || text.slice(offset, offset + n) !== source.input.css.slice(0, n) || text.slice(text.length - n) !== source.input.css.slice(source.input.css.length - n)) {
          throw new Error('Invalid state detected in postcss-less');
        }
        const moved = (at: Pos): Pos => {
          const position = input.fromOffset(offset + at.offset);
          return { offset: offset + at.offset, line: position!.line, column: position!.col };
        };
        source.start = moved(source.start);
        if (source.end) source.end = moved(source.end);
      });
      return parser.root;
    },
  };
}

async function linearLess(dir: string, syntax: KitSyntax): Promise<KitSyntax | null> {
  try {
    const less = await toolPackage(dir, 'postcss-less');
    if (less === null) return null;
    const load = async <T>(from: string, specifier: string) => {
      const mod = await importFromProject<{ default?: T }>(from, specifier);
      return (mod.default ?? mod) as T;
    };
    const LessParser = await load<LessParserLike>(dir, 'postcss-less/lib/LessParser');
    const Input = await load<InputLike>(less.dir, 'postcss/lib/input');
    return typeof LessParser === 'function' && typeof Input === 'function' ? withLessLimit(linearLessSyntax(syntax, LessParser, Input), null) : null;
  } catch (err) {
    if (err instanceof ToolMissingError) return null;
    throw err;
  }
}

/** `syntax`, parsing with `map: false` whatever the caller passes. */
function withoutMaps(syntax: KitSyntax): KitSyntax {
  return { ...syntax, parse: (css, opts) => syntax.parse(css, { ...opts, map: false }) };
}

/** postcss's own CSS parser, with `map: false`: how the kit, and stylelint with the kit's configs, parse plain CSS. */
export const cssSyntax: KitSyntax = withoutMaps({ parse: postcss.parse, stringify: postcss.stringify });

// ---- the syntaxes, loaded by the kit (PR #13 row 2) ----
//
// postcss-html 2.0.0 (lib/syntax/build-syntax-resolver.js) maps a <style> block's lang through its config's `rules`,
// then its default rules, and takes the syntax from its config by the resulting lang, else from its own table of
// module names (postcss-scss, postcss-less, postcss-sass, sugarss, postcss-styl), which it loads with createRequire
// from process.cwd() (lib/shared/load-module.js), then from its own location. A lang it knows no syntax for is skipped
// without a word. The kit hands it every syntax: its catch-all rule sends every lang other than css, scss and less to
// the kit's own syntax for unsupported blocks, and scss and less to the instances the kit loaded, so postcss-html never
// resolves a module name.

const UNSUPPORTED_LANG = 'izzy-ds-unsupported'; // a lang postcss-html's own rules never produce
const MARKUP_RULES = [
  { test: /^(?:css|postcss)$/i, lang: 'css' },
  { test: /^scss$/i, lang: 'scss' },
  { test: /^less$/i, lang: 'less' },
  { test: /^/, lang: UNSUPPORTED_LANG }, // every other lang; a rule's test also sees a placeholder path: this one matches it too
];

// A <style> block in a language izzy-ds can't check: an empty root that keeps the block's text (for stringify) and
// place, marked UNSUPPORTED_BLOCK. Its text never reaches a parser.
const unsupportedSyntax: KitSyntax = {
  parse(css, opts) {
    const text = String(css);
    const input = new Input(text, { ...(typeof opts?.from === 'string' ? { from: opts.from } : {}), map: false });
    const root = postcss.root();
    const lines = text.split('\n');
    root.source = {
      input,
      start: { line: 1, column: 1, offset: 0 },
      end: { line: lines.length, column: lines[lines.length - 1]!.length + 1, offset: text.length },
    };
    (root.raws as Record<string, unknown>)[UNSUPPORTED_BLOCK] = true;
    return root;
  },
  stringify(node, builder) {
    builder(node.source?.input.css ?? '', node);
  },
};

type HtmlSyntaxFactory = (config: Record<string, unknown>) => KitSyntax;

/** postcss-html with the kit's syntax map: only `scss` and `less` (when installed) parse; every other lang is unsupported. */
function markupSyntax(factory: HtmlSyntaxFactory, scss: KitSyntax | null, less: KitSyntax | null): KitSyntax {
  return factory({
    rules: MARKUP_RULES,
    scss: scss ?? unsupportedSyntax,
    less: less ?? unsupportedSyntax,
    [UNSUPPORTED_LANG]: unsupportedSyntax,
    // never reached past the catch-all rule; named so that no lang can ever resolve to postcss-html's module names
    sass: unsupportedSyntax,
    sugarss: unsupportedSyntax,
    stylus: unsupportedSyntax,
  });
}

async function syntaxModule<T>(dir: string, spec: string): Promise<T> {
  const mod = await importFromProject<{ default?: T } & Partial<T>>(dir, spec);
  return (mod.default ?? mod) as T;
}
async function optional<T>(load: Promise<T>): Promise<T | null> {
  try {
    return await load;
  } catch (err) {
    if (err instanceof ToolMissingError) return null;
    throw err;
  }
}

/**
 * The syntax stylelint parses `kind` with, loaded from the project under `dir` (ToolMissingError when absent), parsing
 * with `map: false` (withoutMaps).
 */
export async function loadSyntaxOf(dir: string, kind: SyntaxKind): Promise<KitSyntax> {
  if (kind !== 'html') {
    const syntax = await syntaxModule<KitSyntax>(dir, SYNTAX_PACKAGES[kind]);
    if (typeof syntax.parse !== 'function') throw new Error(`${SYNTAX_PACKAGES[kind]} has no parse function`);
    return withoutMaps(kind === 'less' ? ((await linearLess(dir, syntax)) ?? withLessLimit(syntax)) : syntax);
  }
  const factory = await syntaxModule<HtmlSyntaxFactory>(dir, SYNTAX_PACKAGES.html);
  if (typeof factory !== 'function') throw new Error(`${SYNTAX_PACKAGES.html} has no syntax factory as its default export`);
  return withoutMaps(markupSyntax(factory, await optional(loadSyntaxOf(dir, 'scss')), await optional(loadSyntaxOf(dir, 'less'))));
}

/** Each syntax the project has installed under `dir`, loaded by the kit; null for one that isn't installed. */
export async function loadSyntaxes(dir: string): Promise<Syntaxes> {
  return { html: await optional(loadSyntaxOf(dir, 'html')), scss: await optional(loadSyntaxOf(dir, 'scss')), less: await optional(loadSyntaxOf(dir, 'less')) };
}

/**
 * Why a markup file can't be checked: one line per lang of its non-empty `<style>` blocks in a language izzy-ds can't
 * check, as the kit's postcss-html syntax (the one stylelint lints with) parsed `parsed`.
 */
export function unsupportedBlocks(parsed: Root | Document): string[] {
  const roots = parsed.type === 'document' ? (parsed.nodes as Root[]) : [parsed];
  const langs = roots
    .filter((r) => (r.raws as Record<string, unknown>)[UNSUPPORTED_BLOCK] === true && (r.source?.input.css ?? '').trim() !== '')
    .map((r) => (r.source as { lang?: string } | undefined)?.lang ?? 'unknown');
  return [...new Set(langs)].map(unsupportedBlockMessage);
}
