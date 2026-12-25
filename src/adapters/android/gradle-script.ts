// A small lexer for Gradle build and settings scripts, in Kotlin (`.gradle.kts`) and Groovy (`.gradle`), for the install
// steps (Plan 6 Task 11). It knows exactly what decides where code is: comments (Kotlin's nest, Groovy's don't), every
// string form with its templates (`$name`, `${…}` holding code with strings of its own), Kotlin's char literals and
// backticked names, and brackets. What it can't read for certain it refuses (GradleScriptError, with the line), never
// guesses: an unterminated string or comment, unbalanced brackets, and in Groovy a `/` outside a comment or string,
// which may open a slashy string (`/…/`, `$/…/$`) that only a full Groovy parser tells from a division.
// The install edits a file only at the offsets of the tokens it found here, so a `plugins {` in a comment or a string,
// or an `includeBuild` that is commented out, is never mistaken for code.

export type Dialect = 'kotlin' | 'groovy';

export interface Token {
  kind: 'ident' | 'string' | 'number' | 'punct';
  text: string; // the source text of the token (a string token: its whole literal, quotes included)
  start: number; // offset of the first character
  end: number; // offset after the last character
  line: number; // 1-based line of `start`
  endLine: number; // 1-based line of the last character (a multi-line string ends below its start)
  value?: string | null; // string tokens: the decoded value, or null when the string holds a template
  depth: number; // bracket depth before the token (an opening bracket has the depth outside it)
}

export class GradleScriptError extends Error {
  readonly line: number;
  constructor(line: number, message: string) {
    super(`line ${line}: ${message}`);
    this.name = 'GradleScriptError';
    this.line = line;
  }
}

const IDENT_START = /[\p{L}_$]/u;
const IDENT_PART = /[\p{L}\p{Nd}_$]/u;
const OPEN: Record<string, string> = { '(': ')', '[': ']', '{': '}' };
const CLOSE = new Set([')', ']', '}']);

const SIMPLE_ESCAPES: Record<string, string> = { t: '\t', b: '\b', n: '\n', r: '\r', "'": "'", '"': '"', '\\': '\\', $: '$', f: '\f' };

class Lexer {
  readonly tokens: Token[] = [];
  private i = 0;
  private readonly lineStarts: number[] = [0];
  private readonly stack: { ch: string; line: number }[] = [];

  private readonly src: string;
  private readonly dialect: Dialect;

  constructor(src: string, dialect: Dialect) {
    this.src = src;
    this.dialect = dialect;
    for (let k = 0; k < src.length; k++) if (src[k] === '\n') this.lineStarts.push(k + 1);
  }

  lineOf(offset: number): number {
    let lo = 0;
    let hi = this.lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.lineStarts[mid]! <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  }

  private fail(offset: number, message: string): never {
    throw new GradleScriptError(this.lineOf(offset), message);
  }

  run(): Token[] {
    const s = this.src;
    const cr = /\r(?!\n)/.exec(s);
    if (cr !== null) this.fail(cr.index, 'a lone carriage return (CR) ends a line here: izzy-ds reads LF and CRLF line endings only, where it knows what a // comment covers. Convert the file to LF or CRLF line endings');
    if (s.charCodeAt(0) === 0xfeff) this.i = 1;
    if (s.startsWith('#!', this.i)) this.skipLine();
    this.code(null);
    if (this.stack.length > 0) {
      const open = this.stack[this.stack.length - 1]!;
      throw new GradleScriptError(open.line, `the ${JSON.stringify(open.ch)} opened here is never closed`);
    }
    return this.tokens;
  }

  private skipLine(): void {
    const end = this.src.indexOf('\n', this.i);
    this.i = end < 0 ? this.src.length : end;
  }

  // Code until the end of the file, or (inside a `${…}` template, `until` = the stack height it began at) the `}` that
  // closes the template.
  private code(until: number | null, opened = 0): void {
    const s = this.src;
    const n = s.length;
    while (this.i < n) {
      const c = s[this.i]!;
      const start = this.i;
      if (c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\f' || c === '\u00a0' || c === '\ufeff') {
        this.i++;
      } else if (c === '/' && s[this.i + 1] === '/') {
        this.skipLine();
      } else if (c === '/' && s[this.i + 1] === '*') {
        this.blockComment();
      } else if (c === '"' || (c === "'" && this.dialect === 'groovy')) {
        this.string(c);
      } else if (c === "'") {
        this.charLiteral();
      } else if (c === '`' && this.dialect === 'kotlin') {
        const close = s.indexOf('`', this.i + 1);
        const nl = s.indexOf('\n', this.i + 1);
        if (close < 0 || (nl >= 0 && nl < close) || close === this.i + 1) this.fail(start, 'a backticked name is never closed on its line');
        this.push('ident', start, close + 1, s.slice(this.i + 1, close));
        this.i = close + 1;
      } else if (this.dialect === 'groovy' && c === '$' && s[this.i + 1] === '/') {
        this.fail(start, 'a dollar-slashy string ($/…/$): izzy-ds reads no slashy strings');
      } else if (this.dialect === 'groovy' && c === '/') {
        this.fail(start, 'a "/" outside a comment or string: in Groovy it may open a slashy string, which izzy-ds does not read');
      } else if (this.dialect === 'kotlin' && c === '$' && /^\$+"/.test(s.slice(this.i, this.i + 64))) {
        this.fail(start, 'a multi-dollar string ($$"…"): izzy-ds does not read Kotlin\'s multi-dollar interpolation, where a "$" before "{" may be text or a template. Write the string without the dollar prefix');
      } else if (IDENT_START.test(c)) {
        let k = this.i + 1;
        while (k < n && IDENT_PART.test(s[k]!)) k++;
        this.push('ident', start, k);
        this.i = k;
      } else if (c >= '0' && c <= '9') {
        let k = this.i + 1;
        while (k < n && /[0-9A-Za-z_.]/.test(s[k]!) && !(s[k] === '.' && s[k + 1] === '.')) k++;
        this.push('number', start, k);
        this.i = k;
      } else if (c in OPEN) {
        this.push('punct', start, start + 1);
        this.stack.push({ ch: c, line: this.lineOf(start) });
        this.i++;
      } else if (CLOSE.has(c)) {
        if (until !== null && c === '}' && this.stack.length === until) {
          this.i++;
          return; // the template's closing brace
        }
        const open = this.stack.pop();
        if (open === undefined || OPEN[open.ch] !== c) this.fail(start, `${JSON.stringify(c)} closes ${open === undefined ? 'nothing' : `the ${JSON.stringify(open.ch)} of line ${open.line}`}`);
        this.push('punct', start, start + 1);
        this.i++;
      } else {
        this.push('punct', start, start + 1);
        this.i++;
      }
    }
    if (until !== null) this.fail(opened, 'a ${…} template is never closed');
  }

  private push(kind: Token['kind'], start: number, end: number, ident?: string, value?: string | null): void {
    const t: Token = { kind, text: ident ?? this.src.slice(start, end), start, end, line: this.lineOf(start), endLine: this.lineOf(Math.max(start, end - 1)), depth: this.stack.length };
    if (CLOSE.has(t.text) && kind === 'punct') t.depth = this.stack.length; // after the pop: the depth outside it
    if (kind === 'string') t.value = value ?? null;
    this.tokens.push(t);
  }

  private blockComment(): void {
    const s = this.src;
    const start = this.i;
    let depth = 0;
    let k = this.i;
    while (k < s.length) {
      if (s.startsWith('/*', k)) {
        if (this.dialect === 'groovy' && depth === 1) {
          k += 2; // Groovy comments don't nest
          continue;
        }
        depth++;
        k += 2;
      } else if (s.startsWith('*/', k)) {
        depth--;
        k += 2;
        if (depth === 0) {
          this.i = k;
          return;
        }
      } else k++;
    }
    this.fail(start, 'a /* comment is never closed');
  }

  private charLiteral(): void {
    const s = this.src;
    const start = this.i;
    let k = this.i + 1;
    if (s[k] === '\\') {
      if (s[k + 1] === 'u') {
        if (!/^[0-9a-fA-F]{4}$/.test(s.slice(k + 2, k + 6))) this.fail(start, 'a char literal with a broken \\u escape');
        k += 6;
      } else k += 2;
    } else {
      const cp = s.codePointAt(k);
      if (cp === undefined || s[k] === '\n' || s[k] === "'") this.fail(start, 'an empty or broken char literal');
      k += cp > 0xffff ? 2 : 1;
    }
    if (s[k] !== "'") this.fail(start, 'a char literal is never closed');
    this.push('string', start, k + 1, undefined, null);
    this.i = k + 1;
  }

  // A string from its opening quote. Kotlin: "…" and """…""" (raw: no escapes), both with templates. Groovy: '…' and
  // '''…''' (no templates), "…" and """…""" (templates); every Groovy form reads escapes.
  private string(q: string): void {
    const s = this.src;
    const start = this.i;
    const triple = s.startsWith(q.repeat(3), this.i);
    const templates = q === '"';
    const escapes = this.dialect === 'groovy' || !triple;
    let k = this.i + (triple ? 3 : 1);
    let value = '';
    let dynamic = false;
    for (;;) {
      if (k >= s.length) this.fail(start, 'a string is never closed');
      const c = s[k]!;
      if (!triple && c === '\n') this.fail(start, 'a string is never closed on its line');
      if (triple && s.startsWith(q.repeat(3), k)) {
        // Kotlin's raw string ends at the last """ of a run of quotes: extra quotes before it are content. Groovy's ends
        // at the first triple: a further quote opens a string of its own, which the lexer then reads (or refuses).
        let run = 3;
        if (this.dialect === 'kotlin') while (s[k + run] === q) run++;
        value += q.repeat(run - 3);
        k += run;
        break;
      }
      if (!triple && c === q) {
        k++;
        break;
      }
      if (escapes && c === '\\') {
        const e = s[k + 1];
        if (e === undefined) this.fail(start, 'a string is never closed');
        if (e === 'u') {
          const hex = s.slice(k + 2, k + 6);
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) this.fail(k, 'a broken \\u escape');
          value += String.fromCharCode(parseInt(hex, 16));
          k += 6;
        } else if (e === '\n' && this.dialect === 'groovy') {
          k += 2; // a line continuation
        } else if (Object.hasOwn(SIMPLE_ESCAPES, e)) {
          value += SIMPLE_ESCAPES[e];
          k += 2;
        } else {
          dynamic = true; // an escape izzy-ds doesn't decode: the value isn't known for certain
          k += 2;
        }
        continue;
      }
      if (templates && c === '$' && s[k + 1] === '{') {
        // a template's code is lexed (its strings and brackets) but yields no tokens: it is part of the string
        dynamic = true;
        const kept = this.tokens.length;
        this.i = k + 2;
        this.code(this.stack.length, k);
        this.tokens.length = kept;
        k = this.i;
        continue;
      }
      if (templates && c === '$' && s[k + 1] !== undefined && IDENT_START.test(s[k + 1]!) && s[k + 1] !== '$') {
        dynamic = true;
      }
      value += c;
      k++;
    }
    this.push('string', start, k, undefined, dynamic ? null : value);
    this.i = k;
  }
}

/** The tokens of a Gradle script, comments and whitespace left out. Throws GradleScriptError where it can't read it. */
export function lexGradle(src: string, dialect: Dialect): Token[] {
  return new Lexer(src, dialect).run();
}

export function dialectOf(file: string): Dialect {
  return file.endsWith('.kts') ? 'kotlin' : 'groovy';
}

/** The index of the token that closes the bracket at `open`. */
export function closeOf(tokens: readonly Token[], open: number): number {
  const want = OPEN[tokens[open]!.text]!;
  const depth = tokens[open]!.depth;
  for (let k = open + 1; k < tokens.length; k++) {
    const t = tokens[k]!;
    if (t.kind === 'punct' && t.text === want && t.depth === depth) return k;
  }
  throw new Error(`unbalanced ${tokens[open]!.text} at line ${tokens[open]!.line}`); // lexGradle already refused it
}

// A token that, at the end of a line, carries the expression on to the next: a receiver's `.`, an operator, an open
// bracket or a `,` (an argument position), an annotation's `@`.
const CONTINUES_AFTER = new Set(['.', ',', '(', '[', '=', '+', '-', '*', '/', '%', '!', '<', '>', '&', '|', '?', ':', '@']);
// A token that, at the start of a line, continues the expression before it: `.x`, `?.x`, `?: x`, `&& x`, `|| x`.
const CONTINUES_BEFORE = new Set(['.', '?', '&', '|']);

// The index of the bracket that opens each closing bracket, per token list (computed once, on the first question).
const openers = new WeakMap<readonly Token[], Int32Array>();
function openerOf(tokens: readonly Token[], close: number): number {
  let map = openers.get(tokens);
  if (map === undefined) {
    map = new Int32Array(tokens.length).fill(-1);
    const stack: number[] = [];
    tokens.forEach((t, k) => {
      if (t.kind !== 'punct') return;
      if (t.text in OPEN) stack.push(k);
      else if (CLOSE.has(t.text)) map![k] = stack.pop() ?? -1;
    });
    openers.set(tokens, map);
  }
  return map[close] ?? -1;
}

const isWord = (tokens: readonly Token[], k: number, words: ReadonlySet<string>): boolean => {
  const t = tokens[k];
  return t !== undefined && t.kind === 'ident' && words.has(t.text) && tokens[k - 1]?.text !== '.';
};
const HEADED = new Set(['if', 'for', 'while']);
const DO = new Set(['do']);
const ELSE = new Set(['else']);

/**
 * True when the token at `k` is the body of an unbraced construct: it follows `else`, or the `)` that closes the
 * condition of `if (…)`, `for (…)` or `while (…)` (not the `while` that ends a `do { } while (…)`). A `->` (a `when`
 * branch) and a Groovy `case …:` end with a token that already carries the line on.
 */
function bodyOfConstruct(tokens: readonly Token[], k: number): boolean {
  const prev = k - 1;
  if (isWord(tokens, prev, ELSE)) return !(tokens[k]!.text === '-' && tokens[k + 1]?.text === '>');
  if (tokens[prev]?.text !== ')' || tokens[prev]!.kind !== 'punct') return false;
  const open = openerOf(tokens, prev);
  if (open < 1 || !isWord(tokens, open - 1, HEADED)) return false;
  if (tokens[open - 1]!.text === 'while' && tokens[open - 2]?.text === '}') {
    const brace = openerOf(tokens, open - 2);
    if (brace >= 1 && isWord(tokens, brace - 1, DO)) return false; // do { … } while (…): the statement ends here
  }
  return true;
}

/**
 * True when the token at `k` begins a statement: nothing before it continues into it (a receiver `.` or `?.`, also across
 * a line break and comments, an operator, an argument position, the head of an unbraced `if (…)`, `else`, `for (…)` or
 * `while (…)` whose body it is), it does not itself continue the expression before it (nor is it the `else` of an `if`),
 * and it is the first token, or follows a `;` or a `{`, or a line break. The one rule every edit uses.
 */
export function startsStatement(tokens: readonly Token[], k: number): boolean {
  if (k === 0) return true;
  const t = tokens[k]!;
  const prev = tokens[k - 1]!;
  if (t.kind === 'punct' && (CONTINUES_BEFORE.has(t.text) || CLOSE.has(t.text))) return false; // a closing bracket ends what it closes
  if (prev.kind === 'punct' && CONTINUES_AFTER.has(prev.text)) return false;
  if (isWord(tokens, k, ELSE) && !(tokens[k + 1]?.text === '-' && tokens[k + 2]?.text === '>')) return false; // `else` of an if
  if (bodyOfConstruct(tokens, k)) return false;
  if (prev.kind === 'punct' && (prev.text === ';' || prev.text === '{')) return true;
  return prev.endLine < t.line;
}

const CONTROL = new Set(['if', 'else', 'for', 'while', 'when', 'switch', 'do', 'try']);

/**
 * The index of the keyword (`if`, `when`, `for`, …) of the innermost control construct the token at `k` runs under, braced
 * or not, or null when it runs whenever the statements around it do. Walks out statement by statement, block by block.
 */
export function conditionOf(tokens: readonly Token[], k: number): number | null {
  let j = k;
  while (j >= 0) {
    let s = j;
    while (s > 0 && tokens[s - 1]!.depth >= tokens[j]!.depth && !startsStatement(tokens, s)) s--;
    if (isWord(tokens, s, CONTROL)) return s;
    let o = s - 1;
    while (o >= 0 && !(tokens[o]!.kind === 'punct' && tokens[o]!.text in OPEN && tokens[o]!.depth < tokens[s]!.depth)) o--;
    if (o < 0) return null;
    j = o;
  }
  return null;
}

/** True when nothing after the token at `k` changes the statement it ends: the file ends, or a statement or block ends next. */
export function endsStatement(tokens: readonly Token[], k: number): boolean {
  const next = tokens[k + 1];
  if (next === undefined) return true;
  if (next.kind === 'punct' && (next.text === ';' || next.text === '}')) return true;
  return startsStatement(tokens, k + 1);
}

export interface Block {
  name: string;
  nameAt: number; // index of the name token
  open: number; // index of `{`
  close: number; // index of the matching `}`
  topLevel: boolean;
}

/**
 * Every call of `name` with a trailing block (`name {` as a statement, at any depth): the shape `plugins {`,
 * `pluginManagement {`, `dependencies {`. `x.name {` and `name(…) {` are not this shape and are reported by
 * `mentions` instead.
 */
export function blocksNamed(tokens: readonly Token[], name: string): Block[] {
  const out: Block[] = [];
  for (let k = 0; k + 1 < tokens.length; k++) {
    const t = tokens[k]!;
    const next = tokens[k + 1]!;
    if (t.kind !== 'ident' || t.text !== name || next.text !== '{' || next.kind !== 'punct') continue;
    if (!startsStatement(tokens, k)) continue;
    const close = closeOf(tokens, k + 1);
    if (!endsStatement(tokens, close)) continue; // `name { } .x` or `name { } + y`: the block is part of an expression
    out.push({ name, nameAt: k, open: k + 1, close, topLevel: t.depth === 0 });
  }
  return out;
}

/** Indexes of every identifier token spelled `name`. */
export function mentions(tokens: readonly Token[], name: string): number[] {
  const out: number[] = [];
  tokens.forEach((t, k) => {
    if (t.kind === 'ident' && t.text === name) out.push(k);
  });
  return out;
}

/** The statements directly inside a block: [first token index, last token index] of each, in order. */
export const statementsOf = (tokens: readonly Token[], block: Pick<Block, 'open' | 'close'>): [number, number][] => statementsAt(tokens, block, tokens[block.open]!.depth + 1);
function statementsAt(tokens: readonly Token[], block: Pick<Block, 'open' | 'close'>, inner: number): [number, number][] {
  const out: [number, number][] = [];
  let first = -1;
  let last = -1;
  for (let k = block.open + 1; k < block.close; k++) {
    const t = tokens[k]!;
    if (t.depth === inner && t.kind === 'punct' && t.text === ';') {
      if (first >= 0) out.push([first, last]);
      first = -1;
      continue;
    }
    if (first >= 0 && t.depth === inner && startsStatement(tokens, k)) {
      out.push([first, last]);
      first = -1;
    }
    if (first < 0) first = k;
    last = k;
  }
  if (first >= 0) out.push([first, last]);
  return out;
}

// The arguments of a call, split at its own commas.
function argumentsOf(tokens: Token[]): Token[][] {
  const out: Token[][] = [];
  let at: Token[] = [];
  for (const t of tokens) {
    if (t.text === ',' && t.kind === 'punct' && t.depth === tokens[0]!.depth) {
      out.push(at);
      at = [];
    } else at.push(t);
  }
  return [...out, at].filter((x) => x.length > 0);
}

/** One statement of a build file's top-level dependencies block: the configuration and its arguments, `add("x", …)` as `x(…)`. */
export interface Declaration {
  on: string;
  args: Token[][];
  line: number;
  tokens: Token[]; // the whole statement
}
export const declarationsIn = (tokens: Token[]): Declaration[] => callsIn(tokens, blocksNamed(tokens, 'dependencies').filter((b) => b.topLevel));
/**
 * Whether a declaration's own closure has a statement that calls `name` with a closure: `name { … }` or `name({ … })`,
 * each with or without Groovy's `it.`. A closure parameter that has a name of its own is not read.
 */
export function closureCalls({ tokens }: Pick<Declaration, 'tokens'>, name: string): boolean {
  const [first] = tokens;
  // the closure after the call or its last argument: `x(…) { … }`, `x 'a', { … }`, `x('a', { … })`
  const open = tokens.findIndex((t, i) => t.kind === 'punct' && t.text === '{' && (t.depth === first!.depth || (t.depth === first!.depth + 1 && tokens[1]?.text === '(' && tokens[i - 1]?.text === ',')));
  if (open < 0) return false;
  return statementsOf(tokens, { open, close: closeOf(tokens, open) }).some(([first]) => {
    const a = tokens[first]!.text === 'it' && tokens[first + 1]?.text === '.' ? first + 2 : first;
    return tokens[a]?.kind === 'ident' && tokens[a]!.text === name && (tokens[a + 1]?.text === '{' || (tokens[a + 1]?.text === '(' && tokens[a + 2]?.text === '{'));
  });
}
/** The same of the `constraints { }` blocks inside it, which declare no dependency but may raise or pin one's version. */
export function constraintsIn(tokens: Token[]): Declaration[] {
  const outer = blocksNamed(tokens, 'dependencies').filter((b) => b.topLevel);
  return callsIn(tokens, blocksNamed(tokens, 'constraints').filter((b) => outer.some((o) => b.open > o.open && b.close < o.close)));
}
function callsIn(tokens: Token[], blocks: Block[]): Declaration[] {
  const out: Declaration[] = [];
  for (const block of blocks) {
    for (const [a, b] of statementsOf(tokens, block)) {
      const head = tokens[a]!;
      const inParens = tokens[a + 1]?.text === '(';
      const end = inParens ? closeOf(tokens, a + 1) : b + 1;
      let args = argumentsOf(tokens.slice(inParens ? a + 2 : a + 1, end));
      let on = head.kind === 'string' ? head.value : head.text;
      if (on === 'add' && args[0]?.length === 1 && args[0][0]!.kind === 'string') {
        on = args[0][0]!.value;
        args = args.slice(1);
      }
      if (typeof on === 'string') out.push({ on, args, line: head.line, tokens: tokens.slice(a, b + 1) });
    }
  }
  return out;
}

/** The top-level statements of a script: [first token index, last token index] of each, in order. */
export const topStatements = (tokens: readonly Token[]): [number, number][] => statementsAt(tokens, { open: -1, close: tokens.length }, 0);

const configurationsBlocks = (tokens: readonly Token[]): Block[] => blocksNamed(tokens, 'configurations').filter((b) => b.topLevel);
const DECLARES = new Set(['val', 'var', 'def']);

/**
 * What the file binds the name `x` to: `same`, where its one binding is a top-level statement (or one directly in the
 * `configurations { }` block) that makes it the configuration of that very name (`val x by configurations.creating`,
 * `val x = configurations.create("x")`); `other` for any other binding, or more than one; null where nothing binds it.
 */
export function bindingOf(tokens: readonly Token[], x: string): 'same' | 'other' | null {
  const at = mentions(tokens, x).filter((k) => {
    if (tokens[k - 1]?.text === '.') return false;
    const next = tokens[k + 1]?.text;
    return isWord(tokens, k - 1, DECLARES) || next === 'by' || (next === '=' && tokens[k + 2]?.text !== '=');
  });
  if (at.length === 0) return null;
  const k = at[0]!;
  const block = configurationsBlocks(tokens).find((b) => k > b.open && k < b.close);
  if (at.length > 1 || !isWord(tokens, k - 1, DECLARES) || !startsStatement(tokens, k - 1) || tokens[k]!.depth !== (block === undefined ? 0 : 1)) return 'other';
  let j = k + 1;
  if (tokens[j]?.text === ':') while (j < tokens.length && !['by', '='].includes(tokens[j]!.text) && !startsStatement(tokens, j)) j++; // a type
  const how = tokens[j++]?.text;
  if (tokens[j]?.text === 'project' && tokens[j + 1]?.text === '.') j += 2;
  if (tokens[j]?.text === 'configurations' && tokens[j + 1]?.text === '.') j += 2;
  else if (block === undefined) return 'other';
  const call = tokens[j]?.text ?? '';
  let last = j;
  if (how === '=' && /^(create|register|maybeCreate|getByName|named)$/.test(call) && tokens[j + 1]?.text === '(' && tokens[j + 2]?.value === x && tokens[j + 3]?.text === ')') {
    last = j + 3;
    // a provider's `.get()` is the configuration it provides; any other call after it may make another one
    if (/^(register|named)$/.test(call) && tokens.slice(j + 4, j + 8).map((t) => t.text).join('') === '.get()') last = j + 7;
  } else if (how !== 'by' || !/^(creating|registering|getting)$/.test(call)) return 'other';
  if (tokens[last + 1]?.text === '{') last = closeOf(tokens, last + 1);
  return endsStatement(tokens, last) ? 'same' : 'other';
}

// The name of the configuration an expression names in one written-out step: `"ui"`, `configurations.ui`,
// `configurations["ui"]`, `getByName("ui")`, `named("ui")`, each with or without `.get()`, or a name standing alone where
// `alone` says it is the configuration's own; null for anything else.
function configurationNamed(x: readonly Token[], alone: (name: string) => boolean): string | null {
  const text = (from: number, ...want: (string | null)[]) => x.length === from + want.length && want.every((w, i) => w === null || x[from + i]!.text === w);
  const last = x.slice(-4).map((t) => t.text).join('');
  if (last === '.get()' && x.length > 4) return configurationNamed(x.slice(0, -4), alone);
  if (x[0]?.text === 'project' && x[1]?.text === '.' && x[2]?.text === 'configurations') return configurationNamed(x.slice(2), alone);
  const literal = (t: Token | undefined) => (t?.kind === 'string' ? (t.value ?? null) : null);
  let at = 0;
  if (x[0]?.text === 'configurations') {
    if (text(1, '[', null, ']')) return literal(x[2]);
    if (x[1]?.text !== '.') return null;
    at = 2;
  }
  if (x.length === at + 1) return x[at]!.kind !== 'ident' ? literal(x[at]) : at > 0 || alone(x[at]!.text) ? x[at]!.text : null;
  return text(at, 'getByName', '(', null, ')') || text(at, 'named', '(', null, ')') ? literal(x[at + 2]) : null;
}

/**
 * What the build file itself says one configuration extends: every `extendsFrom` that is a statement of the file, or of its
 * `configurations { }` block, on a configuration named there, or directly in that configuration's own block. One under a
 * condition, in another project's block or on a computed name is not one, and nothing is where the build file replaces
 * such a list (`setExtendsFrom`, `extendsFrom =`). A name standing alone is followed where the file binds it to the
 * configuration of that name, or where nothing binds it and the `configurations { }` block has it: declared there (`ui`,
 * as Groovy makes one), or as the configuration a statement of that block is about.
 */
export function extensionsIn(tokens: Token[]): { of: string; from: string }[] {
  if (mentions(tokens, 'setExtendsFrom').length > 0 || mentions(tokens, 'extendsFrom').some((k) => tokens[k + 1]?.text === '=')) return [];
  const out: { of: string; from: string }[] = [];
  const blocks = configurationsBlocks(tokens);
  const declared = new Set(blocks.flatMap((b) => statementsOf(tokens, b)).filter(([a, b]) => tokens[a]!.kind === 'ident' && (a === b || (tokens[a + 1]!.text === '{' && closeOf(tokens, a + 1) === b))).map(([a]) => tokens[a]!.text));
  const isParent = (name: string) => (bindingOf(tokens, name) ?? (declared.has(name) ? 'same' : 'other')) === 'same';
  // the arguments of the `extendsFrom` at `k`, whose statement ends at `b`
  const add = (of: string, k: number, b: number) => {
    const inParens = tokens[k + 1]?.text === '(';
    if (inParens && closeOf(tokens, k + 1) !== b) return;
    for (const x of argumentsOf(inParens ? tokens.slice(k + 2, b) : tokens.slice(k + 1, b + 1))) {
      const from = configurationNamed(x, isParent);
      if (from !== null) out.push({ of, from });
    }
  };
  const statements = [topStatements(tokens), ...blocks.map((b) => statementsOf(tokens, b))].flat();
  for (const [a, b] of statements) {
    const isReceiver = (name: string) => (bindingOf(tokens, name) ?? (tokens[a]!.depth > 0 ? 'same' : 'other')) === 'same';
    const outer = (want: (t: Token, k: number) => boolean) => {
      for (let k = a; k <= b; k++) if (tokens[k]!.depth === tokens[a]!.depth && want(tokens[k]!, k)) return k;
      return -1;
    };
    const call = outer((t, k) => t.kind === 'ident' && t.text === 'extendsFrom' && tokens[k - 1]?.text === '.');
    if (call > a) {
      const of = configurationNamed(tokens.slice(a, call - 1), isReceiver);
      if (of !== null) add(of, call, b);
      continue;
    }
    const open = outer((t) => t.kind === 'punct' && t.text === '{');
    if (open <= a || closeOf(tokens, open) !== b) continue;
    // `val implementation by configurations.getting { … }`, or the configuration's own name before its block
    const head = tokens.slice(a, open);
    const words = head.map((t) => t.text).join(' ');
    const of = /^val \S+ by configurations \. (getting|creating)$/.test(words) ? head[1]!.text : configurationNamed(words.endsWith(' . configure') ? head.slice(0, -2) : head, isReceiver);
    if (of === null) continue;
    for (const [c, d] of statementsOf(tokens, { open, close: b })) if (tokens[c]!.kind === 'ident' && tokens[c]!.text === 'extendsFrom') add(of, c, d);
  }
  return out;
}
