// The kit's stylelint config (Plan 4 Task 4, spec §7.2): raw values, hex colours, units, flow-relative layout, and the
// izzy-ds registry and motion rules. Shared by the runner and the editor config; it names the plugins by path, hands
// stylelint the syntax objects the kit loaded, and never loads stylelint itself.
import { createHash } from 'node:crypto';
import path from 'node:path';
import postcss, { Input, type Document, type Root, type Syntax } from 'postcss';
import type stylelint from 'stylelint';
import type { Registry } from '../../../core/registry.js';
import { MARKUP_EXT } from '../project.js';
const PLAIN_CSS_EXT = new Set(['.css', '.pcss', '.postcss']);
import { repoOf } from '../packages.js';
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
  run?: object; // the check run (AdapterContext.run); none in an editor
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
    ...(input.run ? { run: input.run } : {}),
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
  input: Pick<KitStylelintInput, 'izzyPlugin' | 'tailwind' | 'root' | 'run' | 'generated' | 'feeds'> & { registry: Registry },
): StylelintConfig {
  const options = { registry: input.registry, tailwind: input.tailwind, feeds: input.feeds, root: input.root, generated: input.generated, ...(input.run ? { run: input.run } : {}) };
  return {
    customSyntax: cssSyntax, // never reads the map a compiled `/*# sourceMappingURL=… */` (kept by Less) names
    plugins: [input.izzyPlugin],
    rules: Object.fromEntries([RULES.use, RULES.declaration, RULES.redeclare, RULES.apply].map((r) => [r, [true, options]])),
  };
}

/** The absolute path `spec` resolves to from `dir`, or null when it isn't installed there. */
export function resolveOptional(dir: string, spec: string, root: string = repoOf(dir)): string | null {
  try {
    return resolveFromProject(dir, spec, root);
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
    super(`${from === undefined ? 'a Less source' : `${from}`} is ${bytes.toLocaleString('en-US')} characters, over izzy-ds's limit of ${MAX_LESS_CHARS.toLocaleString('en-US')} for this postcss-less: its parse looks each node's source up in the whole text, which takes quadratic time (about 15 s at the limit), and izzy-ds reads linearly only a postcss-less 6.x whose parser it has verified, and this one is not; izzy-ds can't check this file`);
    this.name = 'LessSizeError';
  }
}

// postcss-less's PARSER has a quadratic of its own too (round 2, row 11; round 3, finding 3): a `//` comment with a quote in it
// that closes on a later line ("don't") makes the tokenizer read one string token across the line break, and postcss-less
// (nodes/inline-comment.js) retokenizes the rest of the text with a new Input made of the token's rest and the untokenized
// rest, a concatenation that the tokenizer flattens: a copy of the rest of the text at each such comment, kept by every node
// after it. Measured on postcss-less's own parse (red/r2-row11-quoted.txt): 150 KB with 5,769 such lines 0.65 s and 550 MB,
// 400 KB out of memory. linearLessSyntax removes the cause: its parser runs the same comment code, with the rest taken as one
// slice of the text (the same characters, no copy) and a chunk's positions read from the text's own line index, so the tree
// is the same to the byte and the parse linear. Where it can't be used (a postcss-less it hasn't verified), postcss-less's own
// parse stays behind a limit of the characters it would copy (MAX_LESS_RETOKENIZATION).

/**
 * The most characters postcss-less's own parse may copy for quoted comments (lessRetokenizedChars): 4e8. Its memory binds
 * first (r3/probes/less-fallback-cost-mac.txt, postcss-less 6.0.0's own parse): 2.7e8 copied, 424 MB of heap and 0.5 s;
 * 4.8e8, 760 MB of heap, 1.3 GB resident and 1 s; 1.1e9, 1.7 GB of heap and 2.8 GB resident. At the limit about 1 GB.
 */
export const MAX_LESS_RETOKENIZATION = 4e8;

/**
 * How many characters postcss-less's own parse copies for the quoted comments of `text`: for each line where a `//` comment
 * holds a quote that closes on a later line, the length of the text after that line's break, as its retokenization copies
 * it (`lines`: how many). A quote that closes on its own line (`// "x"`, `url("http://x")`) makes no such token; a `//` in a
 * block comment or in an unquoted `url(…)` is no comment to postcss-less, and the quote of a `//` comment reaches its
 * close past any line. One pass over the text: a string or comment is skipped to its close, a quote's close found once.
 */
export function lessRetokenizedChars(text: string): { lines: number; chars: number } {
  let lines = 0;
  let chars = 0;
  let i = 0;
  let lineComment = false; // in a `//` comment, to its line's end
  while (i < text.length) {
    const c = text.charCodeAt(i);
    if (c === 0x0a) {
      lineComment = false;
      i++;
    } else if (!lineComment && c === 0x2f && text.charCodeAt(i + 1) === 0x2a) {
      const close = text.indexOf('*/', i + 2);
      i = close === -1 ? text.length : close + 2;
    } else if (!lineComment && c === 0x2f && text.charCodeAt(i + 1) === 0x2f) {
      lineComment = true;
      i += 2;
    } else if (!lineComment && (c === 0x75 || c === 0x55) && /^url\(/i.test(text.slice(i, i + 4)) && !/[\w-]/.test(text[i - 1] ?? '')) {
      // an unquoted url(…) is one token to its `)`: a `//` or quote in it is no comment, no string
      let at = i + 4;
      while (at < text.length && /\s/.test(text[at]!)) at++;
      if (text[at] === '"' || text[at] === "'") i = at;
      else {
        const close = text.indexOf(')', at);
        i = close === -1 ? text.length : close + 1;
      }
    } else if (c === 0x22 || c === 0x27) {
      let close = i + 1;
      while (close < text.length && text.charCodeAt(close) !== c) close += text.charCodeAt(close) === 0x5c ? 2 : 1;
      const lineEnd = text.indexOf('\n', i);
      if (lineComment && close < text.length && lineEnd !== -1 && lineEnd < close) {
        lines++;
        chars += text.length - lineEnd; // the rest, from the line break on, copied once more
        i = lineEnd; // the retokenization starts at the line break
      } else if (lineComment && close >= text.length) {
        i = lineEnd === -1 ? text.length : lineEnd; // unclosed: a one-character token, the comment goes on to its line's end
      } else i = Math.min(close + 1, text.length);
    } else i++;
  }
  return { lines, chars };
}

/** A Less source whose quoted comments postcss-less's own parse would copy past MAX_LESS_RETOKENIZATION: an error unit, never an abort. */
export class LessRetokenizationError extends Error {
  constructor(from: string | undefined, lines: number, chars: number) {
    super(`${from === undefined ? 'a Less source' : from} has ${lines.toLocaleString('en-US')} comments with a quote that closes on a later line, for which this postcss-less's own parse copies ${chars.toLocaleString('en-US')} characters of the rest of the text, kept in memory (past ${MAX_LESS_RETOKENIZATION.toLocaleString('en-US')}, about a gigabyte of memory); izzy-ds can't check this file`);
    this.name = 'LessRetokenizationError';
  }
}

/**
 * postcss-less's own `parse` of `syntax`, refusing a Less source whose quoted comments it would copy past
 * MAX_LESS_RETOKENIZATION (LessRetokenizationError) or one over `maxChars` characters (LessSizeError: its quadratic walk).
 */
export function withLessLimit(syntax: KitSyntax, maxChars = MAX_LESS_CHARS): KitSyntax {
  return {
    ...syntax,
    parse: (css, opts) => {
      const text = String(css);
      const from = typeof opts?.from === 'string' ? opts.from : undefined;
      if (text.length > maxChars) throw new LessSizeError(from, text.length);
      const { lines, chars } = lessRetokenizedChars(text);
      if (chars > MAX_LESS_RETOKENIZATION) throw new LessRetokenizationError(from, lines, chars);
      return syntax.parse(css, opts);
    },
  };
}

type Token = [string, string, number?, number?];
interface TokenizerLike { nextToken(opts?: { ignoreUnclosed?: boolean }): Token | undefined; back(token: Token): void; position(): number }
interface InputLike { new (css: string, opts?: unknown): { css: string; fromOffset(offset: number): { line: number; col: number } | null } }
type InputOf = InstanceType<InputLike>;
interface ParserLike { input: InputOf; tokenizer: TokenizerLike; root: Root; parse(): void; other(token: Token): void; inlineComment(token: Token): void; getPosition(offset: number): Pos }
interface LessParserLike { new (input: unknown): ParserLike; prototype: ParserLike }
type Pos = { offset: number; line: number; column: number };

// The source of the postcss-less 6.0.0 and postcss 8 functions linearLessSyntax stands in for, as verified the same tree
// (less-linear.test.ts): a different source is a parser it hasn't verified, which keeps its own parse (round 3, finding 7).
const VERIFIED_OTHER = 'other(token) {\n    if (!isInlineComment.bind(this)(token)) {\n      super.other(token);\n    }\n  }';
const VERIFIED_GET_POSITION = 'getPosition(offset) {\n    let pos = this.input.fromOffset(offset)\n    return {\n      column: pos.col,\n      line: pos.line,\n      offset\n    }\n  }';
const VERIFIED_INLINE_COMMENT = '9c7c3e9662f1c13b'; // sha256 of nodes/inline-comment.js's isInlineComment, 6.0.0, first 16 hex digits

/** Whether linearLessSyntax may stand in for this postcss-less's parse: 6.x, with the parser functions it was verified on. */
export function verifiedLess(version: string, LessParser: LessParserLike, isInlineComment: unknown): boolean {
  if (!/^6\./.test(version) || typeof isInlineComment !== 'function') return false;
  const grand = Object.getPrototypeOf(LessParser.prototype) as ParserLike;
  return LessParser.prototype.other.toString() === VERIFIED_OTHER
    && grand.getPosition.toString() === VERIFIED_GET_POSITION
    && createHash('sha256').update(isInlineComment.toString()).digest('hex').slice(0, 16) === VERIFIED_INLINE_COMMENT;
}

/**
 * postcss-less's `parse`, linear: the same tree to the byte (less-linear.test.ts). Its parser is the project's LessParser
 * with two methods of its own:
 * - `other` runs postcss-less 6.0.0's isInlineComment as written, except that the rest of the text after a quoted comment's
 *   line break is one slice of the text (the same characters as the concatenation it makes, which the tokenizer would
 *   flatten into a copy), and its Input is made without the source-map search the text already had;
 * - `getPosition` in such a chunk reads the position from the text's own line index, as the chunk's would give it, so no
 *   chunk builds a line index of its own.
 * Then the walk moves each chunk node's positions into the text by arithmetic (postcss-less's searches the text for each).
 */
export function linearLessSyntax(syntax: KitSyntax, LessParser: LessParserLike, Input: InputLike, tokenize: (input: InputOf) => TokenizerLike): KitSyntax {
  const grand = Object.getPrototypeOf(LessParser.prototype) as ParserLike;
  // an Input made as `new Input(css)` makes it, when that is all it holds: its text, no BOM (a chunk starts at a line break), the
  // same document, a random id; a text with a source map comment keeps the constructor, whose map search then matters
  const plain = Object.keys(new Input('\n')).join() === 'css,hasBOM,document,id';
  const chunkInput = (css: string, mapped: boolean): InputOf => {
    if (!plain || mapped) return new Input(css);
    const input = Object.create(Input.prototype) as InputOf & Record<string, unknown>;
    input.css = css;
    input.hasBOM = false;
    input.document = css;
    input.id = `<input css ${randomId()}>`;
    return input;
  };
  return {
    ...syntax,
    parse: (css, opts) => {
      const input = new Input(String(css), opts);
      const text = input.css;
      const mapped = text.includes('sourceMappingURL'); // once: a chunk holds one only if the text does
      const parser = new LessParser(input);
      parser.other = function other(this: ParserLike, token: Token) {
        if (!inlineComment(this, token, text, (chunk) => chunkInput(chunk, mapped), tokenize)) grand.other.call(this, token);
      };
      parser.getPosition = function getPosition(this: ParserLike, offset: number) {
        if (this.input === input) return grand.getPosition.call(this, offset);
        // the chunk is the text's terminal substring at `base`: its line is the text's lines since `base`, its column the
        // text's, or counted from `base` on the chunk's first line
        const base = text.length - this.input.css.length;
        const at = input.fromOffset(base + offset)!;
        const start = input.fromOffset(base)!;
        return { column: at.line === start.line ? at.col - start.col + 1 : at.col, line: at.line - start.line + 1, offset };
      };
      parser.parse();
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

const ID_ALPHABET = 'useandom-26T198340PX75pxJACKVERYMINDBUSHWOLF_GQZbfghjklqvwyzrict';
const randomId = () => Array.from({ length: 6 }, () => ID_ALPHABET[(Math.random() * 64) | 0]).join('');

// postcss-less 6.0.0's isInlineComment (lib/nodes/inline-comment.js), step for step, with `this` the parser: the rest of
// the text after a quoted comment's line break is `text`'s slice when the token and the untokenized rest are contiguous in
// the chunk (always, for a token just read), else their concatenation as postcss-less makes it.
function inlineComment(parser: ParserLike, start: Token, text: string, chunkInput: (css: string) => InputOf, tokenize: (input: InputOf) => TokenizerLike): boolean {
  let token: Token | undefined = start;
  if (token[0] === 'word' && token[1].slice(0, 2) === '//') {
    const first = token;
    const bits: string[] = [];
    let endOffset: number | undefined;
    let remainingInput: string | undefined;
    while (token) {
      if (/\r?\n/.test(token[1])) {
        if (/['"].*\r?\n/.test(token[1])) {
          const nl = token[1].indexOf('\n');
          bits.push(token[1].substring(0, nl));
          const chunk = parser.input.css.valueOf();
          const position = parser.tokenizer.position();
          const untokenized = chunk.length - position;
          const at = token[2];
          // the token just read is the chunk's slice [at, position): checked at both ends, never by a search
          const n = Math.min(64, token[1].length);
          if (typeof at === 'number' && at + token[1].length === position && chunk.startsWith(token[1].slice(0, n), at) && chunk.slice(position - n, position) === token[1].slice(token[1].length - n)) {
            remainingInput = text.slice(text.length - chunk.length + at + nl);
          } else {
            remainingInput = token[1].substring(nl) + chunk.substring(position);
          }
          endOffset = (token[3] as number) + untokenized - remainingInput.length;
        } else {
          parser.tokenizer.back(token);
        }
        break;
      }
      bits.push(token[1]);
      endOffset = token[2];
      token = parser.tokenizer.nextToken({ ignoreUnclosed: true });
    }
    const newToken: Token = ['comment', bits.join(''), first[2], endOffset];
    parser.inlineComment(newToken);
    if (remainingInput) {
      parser.input = chunkInput(remainingInput);
      parser.tokenizer = tokenize(parser.input);
    }
    return true;
  } else if (token[1] === '/') {
    const next = parser.tokenizer.nextToken({ ignoreUnclosed: true })!;
    if (next[0] === 'comment' && /^\/\*/.test(next[1])) {
      next[0] = 'word';
      next[1] = next[1].slice(1);
      token[1] = '//';
      parser.tokenizer.back(next);
      return inlineComment(parser, token, text, chunkInput, tokenize);
    }
  }
  return false;
}

async function linearLess(dir: string, syntax: KitSyntax, root: string): Promise<KitSyntax | null> {
  try {
    const less = await toolPackage(dir, 'postcss-less', root);
    if (less === null) return null;
    const load = async <T>(from: string, specifier: string) => {
      const mod = await importFromProject<{ default?: T }>(from, specifier, root);
      return (mod.default ?? mod) as T;
    };
    const LessParser = await load<LessParserLike>(dir, 'postcss-less/lib/LessParser');
    const comments = await load<{ isInlineComment?: unknown }>(dir, 'postcss-less/lib/nodes/inline-comment');
    const Input = await load<InputLike>(less.dir, 'postcss/lib/input');
    const tokenize = await load<(input: InputOf) => TokenizerLike>(less.dir, 'postcss/lib/tokenize');
    if (typeof LessParser !== 'function' || typeof Input !== 'function' || typeof tokenize !== 'function') return null;
    return verifiedLess(less.version ?? '', LessParser, comments.isInlineComment) ? linearLessSyntax(syntax, LessParser, Input, tokenize) : null;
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

async function syntaxModule<T>(dir: string, spec: string, root: string): Promise<T> {
  const mod = await importFromProject<{ default?: T } & Partial<T>>(dir, spec, root);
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
export async function loadSyntaxOf(dir: string, kind: SyntaxKind, root: string = repoOf(dir)): Promise<KitSyntax> {
  if (kind !== 'html') {
    const syntax = await syntaxModule<KitSyntax>(dir, SYNTAX_PACKAGES[kind], root);
    if (typeof syntax.parse !== 'function') throw new Error(`${SYNTAX_PACKAGES[kind]} has no parse function`);
    return withoutMaps(kind === 'less' ? ((await linearLess(dir, syntax, root)) ?? withLessLimit(syntax)) : syntax);
  }
  const factory = await syntaxModule<HtmlSyntaxFactory>(dir, SYNTAX_PACKAGES.html, root);
  if (typeof factory !== 'function') throw new Error(`${SYNTAX_PACKAGES.html} has no syntax factory as its default export`);
  return withoutMaps(markupSyntax(factory, await optional(loadSyntaxOf(dir, 'scss', root)), await optional(loadSyntaxOf(dir, 'less', root))));
}

/** Each syntax the project has installed under `dir`, loaded by the kit; null for one that isn't installed. */
export async function loadSyntaxes(dir: string, root: string = repoOf(dir)): Promise<Syntaxes> {
  return { html: await optional(loadSyntaxOf(dir, 'html', root)), scss: await optional(loadSyntaxOf(dir, 'scss', root)), less: await optional(loadSyntaxOf(dir, 'less', root)) };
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
