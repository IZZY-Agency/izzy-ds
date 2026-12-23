// The string literals of a Swift source, for the proof that the example shows only the site's texts (example-copy.ts).
// It walks the characters instead of parsing Swift, because the test runs on Linux and Windows too, without a Swift
// toolchain. What it does not read it refuses, with the file and line: a multi-line literal, a raw literal, and any
// literal with interpolation. The last is stricter than checking each part: a text put together at run time is not one
// text of the site, whatever its parts are. The example has none of the three.

export interface SwiftLiteral {
  /** The text, its escapes decoded. */
  value: string;
  /** Where its opening quote is, in `code` and `masked`. */
  start: number;
  line: number;
}
export interface SwiftSource {
  /** The source with every comment replaced by spaces, so positions and lines stay. */
  code: string;
  /** `code` with the content of every literal replaced by spaces too. */
  masked: string;
  literals: SwiftLiteral[];
}

const ESCAPES: Record<string, string> = { '0': '\0', '\\': '\\', t: '\t', n: '\n', r: '\r', '"': '"', "'": "'" };
const blank = (s: string) => s.replace(/[^\n]/g, ' ');

export function scanSwift(text: string, file: string): SwiftSource {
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

  while (i < text.length) {
    if (text.startsWith('//', i)) {
      const end = text.indexOf('\n', i);
      drop(end < 0 ? text.length : end);
    } else if (text.startsWith('/*', i)) {
      let depth = 1;
      let end = i + 2;
      while (depth > 0) {
        if (end >= text.length) refuse('a comment that does not end', i);
        if (text.startsWith('/*', end)) (depth++, (end += 2));
        else if (text.startsWith('*/', end)) (depth--, (end += 2));
        else end++;
      }
      drop(end);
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
