// CSS identifiers as the browser reads them (PR #13 round 2 row 4). A property or custom property name may be written
// with escapes: `--izzy-font-weight-bod\79` and `\2d\2d izzy-font-weight-body` both name `--izzy-font-weight-body`, and
// `font-weigh\74` is `font-weight`. Every name izzy-ds reads from source goes through cssIdentName once, where it is read
// (a declaration's property, an `@property` name, a var() name, a Tailwind arbitrary property, a template style key),
// so every comparison after that (the registry, feeds, a file's own definitions, the constrained groups) sees the name
// the browser does. Decode once only: an escaped backslash (`\5c `) decodes to a backslash, which is no escape.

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
