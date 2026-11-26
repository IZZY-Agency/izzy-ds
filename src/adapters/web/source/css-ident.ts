// CSS identifiers as the browser reads them (PR #13 round 2 row 4). A property or custom property name may be written
// with escapes: `--izzy-font-weight-bod\79` and `\2d\2d izzy-font-weight-body` both name `--izzy-font-weight-body`, and
// `font-weigh\74` is `font-weight`. Every name izzy-ds reads from source goes through cssIdentName once, where it is read
// (a declaration's property, an `@property` name, a var() name, a Tailwind arbitrary property, a template style key),
// so every comparison after that (the registry, feeds, a file's own definitions, the constrained groups) sees the name
// the browser does. Decode once only: an escaped backslash (`\5c `) decodes to a backslash, which is no escape.

import { asciiLower } from './css-tokens.js';

const HEX = /[0-9a-fA-F]/;
const WHITESPACE = new Set([' ', '\t', '\n', '\r', '\f']);
const NEWLINE = new Set(['\n', '\r', '\f']);

// CSS Syntax 3 §4.3.7, "consume an escaped code point", from the character after the backslash at `at - 1`: the code
// point and where the escape ends.
function escapeAt(text: string, at: number): { char: string; end: number } {
  if (at >= text.length) return { char: '�', end: at }; // a backslash at the end
  let end = at;
  while (end < text.length && end - at < 6 && HEX.test(text[end]!)) end++;
  if (end > at) {
    const cp = Number.parseInt(text.slice(at, end), 16);
    if (text.startsWith('\r\n', end)) end += 2;
    else if (WHITESPACE.has(text[end] ?? '')) end++;
    return { char: cp === 0 || (cp >= 0xd800 && cp <= 0xdfff) || cp > 0x10ffff ? '�' : String.fromCodePoint(cp), end };
  }
  const char = String.fromCodePoint(text.codePointAt(at)!);
  return { char, end: at + char.length };
}

/**
 * The name an identifier written in CSS stands for: each `\` and one to six hex digits (and the one whitespace that may
 * follow them) is that code point, U+FFFD for zero, a surrogate or past U+10FFFF; `\` and any other character is that
 * character; a `\` at the end is U+FFFD; a NUL is U+FFFD, as the tokenizer's input preprocessing makes it. A `\` before a
 * newline is no escape, and stays as written.
 */
export function cssIdentName(ident: string): string {
  if (!ident.includes('\\') && !ident.includes('\0')) return ident;
  let out = '';
  for (let i = 0; i < ident.length; ) {
    const c = ident[i]!;
    if (c === '\0') {
      out += '�';
      i++;
    } else if (c !== '\\' || NEWLINE.has(ident[i + 1] ?? '')) {
      out += c;
      i++;
    } else {
      const { char, end } = escapeAt(ident, i + 1);
      out += char;
      i = end;
    }
  }
  return out;
}

/**
 * Where the identifier starting at `from` ends in `text`: its name code points (letters, digits, `-`, `_`, anything
 * past ASCII) and escapes, a hex escape with its one following whitespace. `text.slice(from, end)` goes to cssIdentName.
 */
export function cssIdentEnd(text: string, from: number): number {
  let i = from;
  while (i < text.length) {
    const c = text[i]!;
    if (c === '\\') {
      if (NEWLINE.has(text[i + 1] ?? '')) break;
      i = escapeAt(text, i + 1).end;
    } else if (/[\w-]/.test(c) || c.charCodeAt(0) >= 0x80) i++;
    else break;
  }
  return i;
}

/**
 * Where the identifier starting at `from` ends in `text`, or `from` when none starts there (CSS Syntax 3 §4.3.9): it
 * starts with a name-start code point (a letter, `_`, anything past ASCII) or an escape, either one after a `-`, or with
 * `--`. So `a`, `-a`, `--` and `\31 a` start one; `1a`, `-1` and `-` don't.
 */
export function cssIdentAt(text: string, from: number): number {
  const nameStart = (at: number) => at < text.length && (/[A-Za-z_]/.test(text[at]!) || text.charCodeAt(at) >= 0x80);
  const escape = (at: number) => text[at] === '\\' && at + 1 < text.length && !NEWLINE.has(text[at + 1]!);
  const starts = text[from] === '-' ? nameStart(from + 1) || text[from + 1] === '-' || escape(from + 1) : nameStart(from) || escape(from);
  return starts ? cssIdentEnd(text, from) : from;
}

// A name code point (CSS Syntax 3 §4.2): a letter, a digit, `-`, `_`, or anything past ASCII.
const isNameChar = (c: string) => /[\w-]/.test(c) || c.charCodeAt(0) >= 0x80;
// A code point as a six-digit escape: no whitespace ends it, and cssIdentName reads it back.
const sixDigits = (char: string) => `\\${char.codePointAt(0)!.toString(16).padStart(6, '0')}`;
// Where the string opening at `from` ends (after its closing quote, or at the end of an unclosed one).
function stringEnd(text: string, from: number): number {
  let i = from + 1;
  while (i < text.length && text[i] !== text[from]) i += text[i] === '\\' ? 2 : 1;
  return Math.min(i + 1, text.length);
}
// Where the raw content of an unquoted `url(` ends: at a `)` no backslash escapes (as postcss-value-parser reads it).
function urlEnd(text: string, from: number): number {
  for (let i = from; i < text.length; i++) {
    if (text[i] === '\\') i++;
    else if (text[i] === ')') return i;
  }
  return text.length;
}

/** A CSS value as postcss-value-parser should read it (cssValueText), and the way back to the value as written. */
export interface CssValueText {
  text: string;
  /** The value as written for the span [start, end) of `text`. */
  written(start: number, end: number): string;
}

/**
 * A value prepared for postcss-value-parser, which reads a value's tokens but not its escapes: it ends a word at any
 * whitespace, so `r\65 d` would be the words `r\65` and `d`, and it knows `calc(` and `url(` only as written. Outside
 * strings and comments, every escape is written in its six-digit form, which no whitespace ends (`\65 ` → `\000065`),
 * and a function name's escapes that stand for name code points are decoded (`r\67 b(` → `rgb(`), so every word, unit
 * and function name is one parser token and every special function is the one the browser reads. The names are decoded
 * where they are classified (cssIdentName), each escape once: a decoded function name holds no backslash, and an escape
 * left in it is read there. A NUL is U+FFFD, as the tokenizer's input preprocessing makes it.
 */
export function cssValueText(value: string): CssValueText {
  let text = '';
  const from: number[] = []; // from[k]: where the code unit text[k] comes from in `value`
  const emit = (s: string, at: number) => {
    text += s;
    for (let k = 0; k < s.length; k++) from.push(at);
  };
  const copy = (start: number, end: number) => {
    for (let k = start; k < end; k++) emit(value[k]!, k);
  };
  let i = 0;
  while (i < value.length) {
    const c = value[i]!;
    if (c === '"' || c === "'") {
      const end = stringEnd(value, i);
      copy(i, end);
      i = end;
    } else if (c === '/' && value[i + 1] === '*') {
      const close = value.indexOf('*/', i + 2);
      const end = close === -1 ? value.length : close + 2;
      copy(i, end);
      i = end;
    } else if (c === '\0') {
      emit('�', i);
      i++;
    } else if (isNameChar(c) || (c === '\\' && !NEWLINE.has(value[i + 1] ?? ''))) {
      const end = cssIdentEnd(value, i);
      const fn = value[end] === '(';
      // what this identifier emits, kept apart: slicing it back out of `text` (a rope of every emit so far) would flatten
      // the whole of it at each function name, quadratic in their number
      let name = '';
      for (let k = i; k < end; ) {
        if (value[k] === '\\') {
          const escape = escapeAt(value, k + 1);
          const piece = fn && isNameChar(escape.char) ? escape.char : sixDigits(escape.char);
          name += piece;
          emit(piece, k);
          k = escape.end;
        } else {
          name += value[k]!;
          emit(value[k]!, k);
          k++;
        }
      }
      i = end;
      // an unquoted url()'s content is raw text to postcss-value-parser, up to its `)`: kept as written
      if (fn && name === 'url') {
        copy(i, i + 1);
        i++;
        let next = i;
        while (next < value.length && value.charCodeAt(next) <= 32) next++;
        if (value[next] !== '"' && value[next] !== "'") {
          const close = urlEnd(value, next);
          copy(i, close);
          i = close;
        }
      }
    } else {
      emit(c, i);
      i++;
    }
  }
  from.push(value.length);
  const at = (k: number) => from[Math.max(0, Math.min(k, text.length))]!;
  return { text, written: (start, end) => value.slice(at(start), at(end)) };
}

/**
 * Whether postcss-less read a node as something that is no CSS at-rule, whatever its name says: a mixin call (`.apply();`,
 * `mixin: true`), a variable or detached ruleset (`@apply: { … }`, `variable: true`) or an `each(…)` call (`function:
 * true`). lessc emits none of them as the at-rule of that name (PR #16 round 15, row 2: probed with lessc). Every read of
 * an at-rule's name checks this first, so only a real at-rule, SCSS's or CSS's, is read as a directive.
 */
export const isLessNonAtRule = (n: { mixin?: boolean | undefined; variable?: boolean | undefined; function?: boolean | undefined }): boolean =>
  n.mixin === true || n.variable === true || n.function === true;

/**
 * An at-rule's name and params as the CSS tokenizer reads them, the name decoded. postcss ends an at-rule's name at a
 * backslash, so `@prop\65rty --x` comes as the name `prop` and the params `\65rty --x`, with nothing after the name; the
 * browser reads one at-keyword, `@property`. Then the name runs on through the params' leading identifier.
 */
export function cssAtRule(name: string, params: string, afterName: string | undefined): { name: string; params: string } {
  if (afterName !== '' || !params.startsWith('\\')) return { name: cssIdentName(name), params };
  const end = cssIdentEnd(params, 0);
  return { name: cssIdentName(name + params.slice(0, end)), params: params.slice(end).trimStart() };
}

/** The function a value starts with (after whitespace), its name decoded and lower-cased; null when it starts with none. */
export function leadingFunction(value: string): string | null {
  const text = value.trimStart();
  const end = cssIdentEnd(text, 0);
  return end > 0 && text[end] === '(' ? asciiLower(cssIdentName(text.slice(0, end))) : null;
}

// The functional pseudo-classes whose argument is a selector list the element itself matches (`:is()`, `:where()` and
// their old names): a class there selects the element. `:not()`, `:has()` and every other one don't.
const MATCHING = new Set(['is', 'where', 'matches', '-webkit-any', '-moz-any']);
// The ones whose argument is An+B, then optionally `of` and a selector list the element itself matches (PR #15 fifth
// Codex review): that list counts as :is()'s does; the An+B part never does.
const NTH_OF = new Set(['nth-child', 'nth-last-child']);

/**
 * Every scanner in this file advances on each step or stops (audited in PR #15's third Codex review, where a backslash
 * before a newline stalled this one; css-ident.test.ts fuzzes them all under a time cap).
 *
 * The classes a selector list selects with (PR #15 second Codex review): each `.ident` token in a compound selector,
 * read as the tokenizer reads it (escapes decoded with cssIdentName), in every complex selector of the list and inside
 * `:is()` and `:where()`, and in the selector list after `of` in `:nth-child()` and `:nth-last-child()` (the `of`
 * keyword read as an identifier: any case, escapes decoded). Never one inside `:not()`, `:has()` or another functional
 * pseudo-class, in An+B, an attribute selector, a string or a comment: those only refer to a class.
 */
export function selectedClasses(selector: string): string[] {
  const out: string[] = [];
  // for each open parenthesis, whether a class in it selects the element, and, in An+B awaiting `of`, what it will
  const frames: { counting: boolean; of: boolean | null }[] = [{ counting: true, of: null }];
  const top = () => frames.at(-1)!;
  let i = 0;
  while (i < selector.length) {
    const c = selector[i]!;
    // in An+B, an identifier that starts a token (`n`, `odd`, `of`, `\6f f`); one `of` turns the selector list on
    if (top().of !== null && startsIdent(selector, i) && !isNameChar(selector[i - 1] ?? ' ')) {
      const end = Math.max(cssIdentEnd(selector, i), i + 1);
      if (asciiLower(cssIdentName(selector.slice(i, end))) === 'of') frames[frames.length - 1] = { counting: top().of!, of: null };
      i = end;
    } else if (c === '"' || c === "'") i = stringEnd(selector, i);
    else if (c === '/' && selector[i + 1] === '*') {
      const end = selector.indexOf('*/', i + 2);
      i = end === -1 ? selector.length : end + 2;
    } else if (c === '[') i = attributeEnd(selector, i);
    // an escape outside a name: one token; a backslash before a newline is no escape (CSS Syntax 3), a delimiter, and
    // cssIdentEnd stops at it, so the scan steps over it (PR #15 third Codex review: it stood still there)
    else if (c === '\\') i = Math.max(cssIdentEnd(selector, i), i + 1);
    else if (c === '.') {
      const end = cssIdentEnd(selector, i + 1);
      const raw = selector.slice(i + 1, end);
      if (raw !== '' && !/^-?\d/.test(raw) && raw !== '-' && top().counting) out.push(cssIdentName(raw));
      i = Math.max(end, i + 1);
    } else if (c === ':') {
      const from = selector[i + 1] === ':' ? i + 2 : i + 1;
      const end = cssIdentEnd(selector, from);
      if (selector[end] === '(') {
        const name = asciiLower(cssIdentName(selector.slice(from, end)));
        frames.push(NTH_OF.has(name) ? { counting: false, of: top().counting } : { counting: top().counting && MATCHING.has(name), of: null });
        i = end + 1;
      } else i = Math.max(end, from);
    } else if (c === '(') {
      frames.push({ counting: false, of: null });
      i++;
    } else if (c === ')') {
      if (frames.length > 1) frames.pop();
      i++;
    } else i++;
  }
  return out;
}

// Whether an identifier starts at `at`: a name-start code point (a letter, `_`, anything past ASCII), `-` then one or
// an escape, or an escape (a backslash not before a newline).
function startsIdent(text: string, at: number): boolean {
  const nameStart = (ch: string | undefined) => ch !== undefined && (/[A-Za-z_]/.test(ch) || ch.charCodeAt(0) >= 0x80);
  const escape = (k: number) => text[k] === '\\' && k + 1 < text.length && !NEWLINE.has(text[k + 1]!);
  if (nameStart(text[at]) || escape(at)) return true;
  return text[at] === '-' && (nameStart(text[at + 1]) || text[at + 1] === '-' || escape(at + 1));
}

// Where the attribute selector opening at `from` ends: after its `]`, its strings and escapes skipped.
function attributeEnd(text: string, from: number): number {
  let i = from + 1;
  while (i < text.length && text[i] !== ']') {
    if (text[i] === '"' || text[i] === "'") i = stringEnd(text, i);
    else i += text[i] === '\\' ? 2 : 1;
  }
  return Math.min(i + 1, text.length);
}
