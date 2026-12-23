// The string literals of a Kotlin source, for the proof that the example shows only the site's texts (example-copy.ts).
// It walks the characters as swift-strings.ts does, because the test runs without a Kotlin toolchain. What it does not
// read it refuses, with the file and line: a raw string, any string with a template (a text put together at run time is
// not one text of the site, whatever its parts are), a string with its own template sign (`$$"`), a character literal
// (`'"'` would open a string that is none) and a name in backticks that is more than a word (it may hold a comment
// sign). A block comment is read, with the ones nested in it: Kotlin has no regex literal that could hide its sign. A bare
// carriage return is refused, because it ends a line comment and most editors do not show it.

import type { SwiftLiteral, SwiftSource } from './swift-strings.js';

/** The same shape as a Swift source, so that one check reads both. */
export type KotlinSource = SwiftSource;

const ESCAPES: Record<string, string> = { '\\': '\\', t: '\t', b: '\b', n: '\n', r: '\r', '"': '"', "'": "'", $: '$' };
/** What starts a template: a dollar sign before a name, a name in backticks or a brace. Any other one is text. */
const TEMPLATE = /^\$[\p{L}_`{]/u;
const blank = (s: string) => s.replace(/[^\n]/g, ' ');

export function scanKotlin(source: string, file: string): KotlinSource {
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
  /** Where a block comment ends, past the ones nested in it. */
  const commentEnd = (start: number): number => {
    let depth = 0;
    for (const sign of text.slice(start).matchAll(/\/\*|\*\//g)) {
      depth += sign[0] === '/*' ? 1 : -1;
      if (depth === 0) return start + sign.index + 2;
    }
    return refuse('a block comment that does not end', start);
  };

  if (text.includes('\r')) refuse('a carriage return with no line feed', text.indexOf('\r'));
  while (i < text.length) {
    if (text.startsWith('//', i)) {
      const end = text.indexOf('\n', i);
      drop(end < 0 ? text.length : end);
    } else if (text.startsWith('/*', i)) {
      drop(commentEnd(i));
    } else if (text[i] === "'") {
      refuse('a character literal', i);
    } else if (text[i] === '`') {
      const name = /^`\w+`/.exec(text.slice(i, i + 100));
      if (!name) refuse('a name in backticks that is more than a word', i);
      keep(i + name![0].length);
    } else if (/^\$+"/.test(text.slice(i, i + 8))) {
      refuse('a string with more dollar signs', i);
    } else if (text.startsWith('"""', i)) {
      refuse('a raw string literal', i);
    } else if (text[i] === '"') {
      const start = i;
      let value = '';
      let end = i + 1;
      while (text[end] !== '"') {
        if (end >= text.length || text[end] === '\n') refuse('a string that does not end on its line', start);
        if (TEMPLATE.test(text.slice(end, end + 3))) refuse('a string with a template', start);
        if (text[end] !== '\\') {
          value += text[end++];
          continue;
        }
        const next = text[end + 1] ?? '';
        const unicode = /^\\u([0-9a-fA-F]{4})/.exec(text.slice(end, end + 6));
        if (unicode) {
          value += String.fromCharCode(parseInt(unicode[1]!, 16));
          end += 6;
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
