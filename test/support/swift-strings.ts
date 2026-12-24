// The string literals of a Swift source, for the proof that the example shows only the site's texts (example-copy.ts).
// It walks the characters instead of parsing Swift, because the test runs on Linux and Windows too, without a Swift
// toolchain. What it does not read it refuses, with the file and line: a multi-line literal, a raw literal, and any
// literal with interpolation. The last is stricter than checking each part: a text put together at run time is not one
// text of the site, whatever its parts are. A block comment and a regex literal are refused too, because a comment sign
// in a regex (`#/a*/#`, or `/a\//`, whose end looks like a line comment) would hide the text after it. A bare regex opens
// with a slash that no space follows, so such a slash is refused and `a / b` is not. A bare carriage return is
// refused, because it ends a line comment and most editors do not show it. The example has none of these.

export interface SwiftLiteral {
  /** The text, its escapes decoded. */
  value: string;
  /** Where its opening quote is, in `code` and `masked`. */
  start: number;
  line: number;
}
export interface SwiftSource {
  /** The source with every line comment replaced by spaces, so positions and lines stay. Windows line ends are `\n`. */
  code: string;
  /** `code` with the content of every literal replaced by spaces too. */
  masked: string;
  literals: SwiftLiteral[];
}

const ESCAPES: Record<string, string> = { '0': '\0', '\\': '\\', t: '\t', n: '\n', r: '\r', '"': '"', "'": "'" };
const blank = (s: string) => s.replace(/[^\n]/g, ' ');

export function scanSwift(source: string, file: string): SwiftSource {
  const text = source.replaceAll('\r\n', '\n');
  let code = '';
  let masked = '';
  const literals: SwiftLiteral[] = [];
  let i = 0;
  const line = (at: number) => text.slice(0, at).split('\n').length;
  const refuse = (what: string, at: number): never => {
    throw new Error(`${file}:${line(at)}: ${what}, which the proof does not read`);
  };
  const keep = (end: number) => {
    code += text.slice(i, end);
    masked += text.slice(i, end);
    i = end;
  };
  const drop = (end: number) => {
    code += blank(text.slice(i, end));
    masked += blank(text.slice(i, end));
    i = end;
  };

  if (text.includes('\r')) refuse('a carriage return with no line feed', text.indexOf('\r'));
  while (i < text.length) {
    if (text.startsWith('//', i)) {
      const end = text.indexOf('\n', i);
      drop(end < 0 ? text.length : end);
    } else if (text.startsWith('/*', i)) {
      refuse('a block comment', i);
    } else if (text[i] === '/' && !/^[ \t\r\n]?$/.test(text[i + 1] ?? '')) {
      refuse('a slash that may open a regex literal', i);
    } else if (/^#+\//.test(text.slice(i, i + 8))) {
      refuse('an extended regex literal', i);
    } else if (/^#+"/.test(text.slice(i, i + 8))) {
      refuse('a raw string literal', i);
    } else if (text.startsWith('"""', i)) {
      refuse('a multi-line string literal', i);
    } else if (text[i] === '"') {
      const start = i;
      let value = '';
      let end = i + 1;
      while (text[end] !== '"') {
        if (end >= text.length || text[end] === '\n') refuse('a string that does not end on its line', start);
        if (text[end] !== '\\') {
          value += text[end++];
          continue;
        }
        const next = text[end + 1] ?? '';
        const unicode = /^\\u\{([0-9a-fA-F]{1,8})\}/.exec(text.slice(end, end + 13));
        if (next === '(') refuse('a string with interpolation', start);
        else if (unicode && parseInt(unicode[1]!, 16) <= 0x10ffff) {
          value += String.fromCodePoint(parseInt(unicode[1]!, 16));
          end += unicode[0].length;
        } else if (Object.hasOwn(ESCAPES, next)) {
          value += ESCAPES[next]!;
          end += 2;
        } else refuse('an unknown escape', start);
      }
      literals.push({ value, start, line: line(start) });
      code += text.slice(start, end + 1);
      masked += `"${' '.repeat(end - start - 1)}"`;
      i = end + 1;
    } else keep(i + 1);
  }
  return { code, masked, literals };
}
