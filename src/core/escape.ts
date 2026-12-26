// Escaping for every output language (spec §9.6): generated code and docs never paste raw token or spec text.
// The string functions round-trip exactly; each one first refuses text no target file can hold as written.
import { Scalar, stringify } from 'yaml';

/** A value can't be written in the target language: a control character, a lone surrogate, or a non-identifier. */
export class EscapeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EscapeError';
  }
}

/**
 * Swift reserved words: The Swift Programming Language, Lexical Structure, "Keywords and Punctuation"
 * (swiftlang/swift-book, main) — keywords used in declarations, statements, expressions and types, and patterns.
 * Plus `Type` and `Protocol`, which the same section says must be backticked as member names: Swift 6.4 rejects
 * `static let Type` and accepts ``static let `Type` ``. Backticks are valid around any identifier, so a listed word
 * that is only contextual (`open`, `await`, `borrowing`, `consuming`, `nonisolated`) costs nothing.
 * Keywords that begin with `#` can never match the identifier pattern, so they are not listed.
 */
const SWIFT_RESERVED_WORDS: readonly string[] = [
  // declarations
  'associatedtype', 'borrowing', 'class', 'consuming', 'deinit', 'enum', 'extension', 'fileprivate', 'func',
  'import', 'init', 'inout', 'internal', 'let', 'nonisolated', 'open', 'operator', 'precedencegroup', 'private',
  'protocol', 'public', 'rethrows', 'static', 'struct', 'subscript', 'typealias', 'var',
  // statements
  'break', 'case', 'catch', 'continue', 'default', 'defer', 'do', 'else', 'fallthrough', 'for', 'guard', 'if',
  'in', 'repeat', 'return', 'switch', 'throw', 'where', 'while',
  // expressions and types
  'Any', 'as', 'await', 'false', 'is', 'nil', 'self', 'Self', 'super', 'throws', 'true', 'try',
  // patterns
  '_',
  // explicit member expressions
  'Type', 'Protocol',
];

/**
 * Kotlin hard keywords: kotlinlang.org/docs/keyword-reference.html, "Hard keywords" — the 28 that are
 * identifier-shaped (`as?`, `!in` and `!is` are not). Soft and modifier keywords are valid identifiers.
 */
const KOTLIN_HARD_KEYWORDS: readonly string[] = [
  'as', 'break', 'class', 'continue', 'do', 'else', 'false', 'for', 'fun', 'if', 'in', 'interface', 'is', 'null',
  'object', 'package', 'return', 'super', 'this', 'throw', 'true', 'try', 'typealias', 'typeof', 'val', 'var',
  'when', 'while',
];

const SWIFT_RESERVED = new Set(SWIFT_RESERVED_WORDS);
const KOTLIN_HARD = new Set(KOTLIN_HARD_KEYWORDS);
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;
// Kotlin reserves `_`, `__`, ... as names; backticked they are allowed
// (JetBrains/kotlin compiler/testData/diagnostics/tests/Underscore.kt).
const UNDERSCORES = /^_+$/;

function codePoint(cp: number): string {
  return `U+${cp.toString(16).toUpperCase().padStart(4, '0')}`;
}

/** Refuses a lone surrogate, which no UTF-8 file can hold. The message names the code point, never the raw text. */
function assertWellFormed(s: string, where: string): void {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdfff) {
      const next = s.charCodeAt(i + 1);
      if (c <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) {
        i++;
        continue;
      }
      throw new EscapeError(`${where}: lone surrogate ${codePoint(c)} at index ${i} is not allowed`);
    }
  }
}

/**
 * Every string function calls this first. It refuses a C0 control other than tab, LF and CR, and DEL
 * (U+0000–U+001F, U+007F), and a lone surrogate. The message names the code point, never the raw text.
 */
function assertText(s: string, where: string): void {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if ((c < 0x20 && c !== 0x09 && c !== 0x0a && c !== 0x0d) || c === 0x7f) {
      throw new EscapeError(`${where}: control character ${codePoint(c)} at index ${i} is not allowed`);
    }
  }
  assertWellFormed(s, where);
}

/**
 * The identifier error: the input's length and its first bad character as a code point, never the raw text,
 * which may hold controls or bidi characters.
 */
function identifierError(lang: string, s: string): EscapeError {
  if (s.length === 0) return new EscapeError(`not a ${lang} identifier: the name is empty`);
  let i = 0;
  while (i < s.length) {
    const c = s.charCodeAt(i);
    if (!(c === 0x5f || isAsciiLetter(c) || (i > 0 && isDigit(c)))) break;
    i++;
  }
  const bad = i < s.length ? `${codePoint(s.codePointAt(i)!)} at index ${i}` : 'none found';
  return new EscapeError(`not a ${lang} identifier: length ${s.length}, first bad character ${bad}`);
}

/** XML 1.0 `Char` also excludes U+FFFE and U+FFFF, even as character references. */
function assertXml(s: string, where: string): void {
  assertText(s, where);
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c === 0xfffe || c === 0xffff) {
      throw new EscapeError(`${where}: ${codePoint(c)} at index ${i} is not an XML character`);
    }
  }
}

/**
 * Characters a source literal never carries raw: NEL and the line and paragraph separators (editors may treat
 * them as line breaks and drop them), and the bidi embedding, override and isolate controls that can make code
 * display differently from what it compiles to (Trojan Source, CVE-2021-42574). Each is written as an escape,
 * so the value is unchanged.
 */
function isInvisible(cp: number): boolean {
  return (
    cp === 0x85 ||
    cp === 0x2028 ||
    cp === 0x2029 ||
    (cp >= 0x202a && cp <= 0x202e) ||
    (cp >= 0x2066 && cp <= 0x2069)
  );
}

function hex4(cp: number): string {
  return cp.toString(16).toUpperCase().padStart(4, '0');
}

function isDigit(cp: number): boolean {
  return cp >= 0x30 && cp <= 0x39;
}

function isAsciiLetter(cp: number): boolean {
  return (cp >= 0x41 && cp <= 0x5a) || (cp >= 0x61 && cp <= 0x7a);
}

/**
 * CSS.escape: CSSOM "serialize an identifier". Not a string function, so it follows CSSOM even for U+0000 and
 * the C0 controls; only a lone surrogate, which no UTF-8 file can hold, throws.
 */
export function cssIdent(s: string): string {
  assertWellFormed(s, 'cssIdent');
  const chars = Array.from(s);
  let out = '';
  chars.forEach((ch, i) => {
    const cp = ch.codePointAt(0)!;
    if (cp === 0) {
      out += String.fromCharCode(0xfffd);
    } else if (
      (cp >= 0x01 && cp <= 0x1f) ||
      cp === 0x7f ||
      (i === 0 && isDigit(cp)) ||
      (i === 1 && isDigit(cp) && chars[0] === '-')
    ) {
      out += `\\${cp.toString(16)} `;
    } else if (i === 0 && ch === '-' && chars.length === 1) {
      out += `\\${ch}`;
    } else if (cp >= 0x80 || ch === '-' || ch === '_' || isDigit(cp) || isAsciiLetter(cp)) {
      out += ch;
    } else {
      out += `\\${ch}`;
    }
  });
  return out;
}

/**
 * A double-quoted CSS string (CSSOM "serialize a string"): `"` and `\` get a backslash; tab, LF, CR, the
 * invisible characters and `<` become a hex escape followed by one space. Without a raw `<` the string can't
 * close an HTML `<style>` element.
 */
export function cssString(s: string): string {
  assertText(s, 'cssString');
  let out = '"';
  for (const ch of s) {
    const cp = ch.codePointAt(0)!;
    if (ch === '"' || ch === '\\') out += `\\${ch}`;
    else if (cp < 0x20 || ch === '<' || isInvisible(cp)) out += `\\${cp.toString(16)} `;
    else out += ch;
  }
  return `${out}"`;
}

/** Validates an ASCII identifier and backticks a Swift reserved word. */
export function swiftIdentifier(s: string): string {
  if (!IDENTIFIER.test(s)) throw identifierError('Swift', s);
  return SWIFT_RESERVED.has(s) ? `\`${s}\`` : s;
}

const SWIFT_ESCAPES = new Map([
  ['\\', '\\\\'],
  ['"', '\\"'],
  ['\n', '\\n'],
  ['\r', '\\r'],
  ['\t', '\\t'],
]);

/** A double-quoted single-line Swift literal. `\` is doubled, so `\(` can't start an interpolation. */
export function swiftString(s: string): string {
  assertText(s, 'swiftString');
  let out = '"';
  for (const ch of s) {
    const cp = ch.codePointAt(0)!;
    out += SWIFT_ESCAPES.get(ch) ?? (isInvisible(cp) ? `\\u{${hex4(cp)}}` : ch);
  }
  return `${out}"`;
}

/** Validates an ASCII identifier and backticks a Kotlin hard keyword or an underscore-only name. */
export function kotlinIdentifier(s: string): string {
  if (!IDENTIFIER.test(s)) throw identifierError('Kotlin', s);
  return KOTLIN_HARD.has(s) || UNDERSCORES.test(s) ? `\`${s}\`` : s;
}

const KOTLIN_ESCAPES = new Map([
  ['\\', '\\\\'],
  ['"', '\\"'],
  ['$', '\\$'],
  ['\n', '\\n'],
  ['\r', '\\r'],
  ['\t', '\\t'],
]);

/** A double-quoted Kotlin literal. Every `$` becomes `\$`, so nothing interpolates. */
export function kotlinString(s: string): string {
  assertText(s, 'kotlinString');
  let out = '"';
  for (const ch of s) {
    const cp = ch.codePointAt(0)!;
    out += KOTLIN_ESCAPES.get(ch) ?? (isInvisible(cp) ? `\\u${hex4(cp)}` : ch);
  }
  return `${out}"`;
}

const XML_TEXT_ESCAPES = new Map([
  ['&', '&amp;'],
  ['<', '&lt;'],
  ['>', '&gt;'],
  ['\r', '&#13;'],
]);

/** XML character data. `\r` is a reference, because a parser turns a raw CR into LF. */
export function xmlText(s: string): string {
  assertXml(s, 'xmlText');
  return s.replace(/[&<>\r]/g, (c) => XML_TEXT_ESCAPES.get(c)!);
}

const XML_ATTR_ESCAPES = new Map([
  ['&', '&amp;'],
  ['<', '&lt;'],
  ['>', '&gt;'],
  ['"', '&quot;'],
  ["'", '&apos;'],
  ['\n', '&#10;'],
  ['\r', '&#13;'],
  ['\t', '&#9;'],
]);

/** An XML attribute value, safe in either quote. Tab, LF and CR are references, so normalisation keeps them. */
export function xmlAttr(s: string): string {
  assertXml(s, 'xmlAttr');
  return s.replace(/[&<>"'\n\r\t]/g, (c) => XML_ATTR_ESCAPES.get(c)!);
}

/** A JSON string literal: JSON.stringify. */
export function jsonString(s: string): string {
  assertText(s, 'jsonString');
  return JSON.stringify(s);
}

/**
 * The yaml package writes these raw inside double quotes. YAML's c-printable excludes U+0080–U+009F (but NEL)
 * and U+FFFE/U+FFFF, so libyaml rejects them; YAML 1.1 parsers, libyaml among them, read NEL, LS and PS as line
 * breaks, which folds them to a space or drops the space before them. Each becomes a double-quoted escape:
 * `\N`, `\L`, `\P`, `\xNN` or `\uNNNN`. The escapes are ASCII, so a raw one can't follow a lone backslash.
 */
function yamlEscapeRaw(line: string): string {
  let out = '';
  for (const ch of line) {
    const cp = ch.codePointAt(0)!;
    if (cp === 0x85) out += '\\N';
    else if (cp === 0x2028) out += '\\L';
    else if (cp === 0x2029) out += '\\P';
    else if (cp >= 0x80 && cp <= 0x9f) out += `\\x${cp.toString(16).toUpperCase()}`;
    else if (cp === 0xfffe || cp === 0xffff) out += `\\u${hex4(cp)}`;
    else out += ch;
  }
  return out;
}

/**
 * One double-quoted YAML scalar on one line, via the yaml package. `lineWidth: 0` turns off folding, and an
 * infinite `doubleQuotedMinMultiLineLength` keeps newlines as `\n` escapes, so the result can sit after a key.
 */
export function yamlScalar(s: string): string {
  assertText(s, 'yamlScalar');
  const node = new Scalar(s);
  node.type = Scalar.QUOTE_DOUBLE;
  const out = stringify(node, { lineWidth: 0, doubleQuotedMinMultiLineLength: Number.POSITIVE_INFINITY });
  const line = yamlEscapeRaw(out.endsWith('\n') ? out.slice(0, -1) : out);
  if (!line.startsWith('"') || !line.endsWith('"') || /[\n\r]/.test(line)) {
    throw new EscapeError('yamlScalar: the yaml package did not return one double-quoted line');
  }
  return line;
}

const MARKDOWN_SPECIAL = /[\\`*_[\]()<>#|&!~]/g;

/** Drops leading and trailing spaces and tabs, in linear time (an unanchored `[ \t]+$` regex is quadratic). */
function trimSpaceTab(s: string): string {
  let start = 0;
  let end = s.length;
  while (start < end && (s[start] === ' ' || s[start] === '\t')) start++;
  while (end > start && (s[end - 1] === ' ' || s[end - 1] === '\t')) end--;
  return s.slice(start, end);
}

/**
 * One line of inline Markdown. Each line break (`\r\n`, `\n`, `\r`) becomes one space; leading and trailing
 * spaces and tabs go, so the text can't open an indented code block or end in a hard break; every
 * `` \ ` * _ [ ] ( ) < > # | & ! ~ `` gets a backslash; and a leading `-`, `+` or `=`, or the `.` or `)` after
 * leading digits, gets one too, so the text can't start a list, a heading underline or a thematic break. The bidi
 * embedding and override controls (U+202A–U+202E), which can make the rendered text read differently from its
 * source, become U+FFFD; the isolates (U+2066–U+2069) and the marks U+200E/U+200F stay, as right-to-left text
 * needs them.
 */
export function markdownInline(s: string): string {
  assertText(s, 'markdownInline');
  return trimSpaceTab(s.replace(/\r\n|\r|\n/g, ' ').replace(/[\u202A-\u202E]/g, '\uFFFD'))
    .replace(MARKDOWN_SPECIAL, '\\$&')
    .replace(/^([-+=])/, '\\$1')
    .replace(/^(\d+)([.)])/, '$1\\$2');
}

// C0 controls (but tab and line breaks), DEL and a lone surrogate: markdownInline refuses them.
const INVISIBLE_TEXT = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/**
 * Text a project or a repository wrote (a path, a dependency's version, a value), as one line of inline Markdown that
 * renders as that text and nothing else, wherever a report puts it: in a paragraph, a list item, a heading, a table cell
 * or at a line's start (PR #44 review 1, S04). Each C0 control, DEL and lone surrogate becomes a visible `\u{XXXX}` (text
 * from a repo can hold them, and the report is never lost to one); then markdownInline escapes it; then every `:` and
 * `@`, and the `.` after `www`, get a backslash, so GitHub-flavoured Markdown's autolink extension (`https://…`,
 * `www.…`, `mailto:`/`xmpp:`, `a@b.c`) never turns it into a link: an escaped character is literal text, never part of
 * an autolink's literal.
 */
export function markdownText(s: string): string {
  const visible = s.replace(INVISIBLE_TEXT, (c) => `\\u{${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}}`);
  return markdownInline(visible).replace(/[:@]/g, '\\$&').replace(/(www)\./gi, '$1\\.');
}

// Every control character (C0 and C1, newline, CR, tab and DEL included), every bidi control (embeddings, overrides,
// isolates, LRM, RLM and the Arabic letter mark), and the line and paragraph separators.
const TERMINAL_CONTROL = /[\p{Cc}\p{Bidi_Control}\u2028\u2029]/gu;

/**
 * Text from the repo or an adapter, made safe to print: every terminal control is written as `\u{XXXX}` (upper-case
 * hex), so a field can neither break its line, reorder the text around it, nor send the terminal an escape sequence.
 */
export function escapeControls(s: string): string {
  return s.replace(TERMINAL_CONTROL, (c) => `\\u{${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}}`);
}
