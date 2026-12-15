// The kit's reader of Xcode's old-style property list, the format of project.pbxproj (Plan 5 Task 10; coordinator
// ruling of 2026-12-15). Every node keeps its offsets into the text ([start, end), string indices of the text decoded
// strictly from UTF-8), so the project-file splice inserts at exact places and changes nothing else; deriveIosConfig,
// the splice and its check all read through it. A project file is untrusted input: one pass, no backtracking (each
// character is looked at a bounded number of times), nesting at most MAX_PLIST_DEPTH, and every refusal is an
// IosInstallError naming the file and the line. The grammar is @bacons/xcode's (its `parse` is the oracle of the
// differential test), except that array items need their commas, as plutil requires (the last one optional):
// dictionaries, arrays, bare and quoted strings, `//` and `/* */` comments, `<hex>` data. One difference: an octal escape of 0x80 or more names a NeXTSTEP-encoded character, which Xcode does not
// write (it writes UTF-8); it is refused, never guessed.
import { IosInstallError } from './error.js';

export const MAX_PLIST_DEPTH = 64;

export interface Span { start: number; end: number }
export interface PlistString extends Span { kind: 'string'; value: string; quoted: boolean }
export interface PlistData extends Span { kind: 'data'; hex: string }
/** `trailingComma`: the last item is followed by a comma (plutil allows it either way). */
export interface PlistArray extends Span { kind: 'array'; items: PlistNode[]; trailingComma: boolean }
/** `end` is just after the entry's ';'. */
export interface PlistEntry { key: PlistString; value: PlistNode; end: number }
export interface PlistDict extends Span { kind: 'dict'; entries: PlistEntry[]; byKey: ReadonlyMap<string, PlistEntry> }
export type PlistNode = PlistString | PlistData | PlistArray | PlistDict;

// What a bare string may hold (@bacons/xcode's IS_STRING_CHAR): letters, digits, _ $ / : . -
const BARE = new Uint8Array(128);
for (const ch of 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_$/:.-') BARE[ch.charCodeAt(0)] = 1;
const isBare = (c: number) => c < 128 && BARE[c] === 1;
const ESCAPES: Readonly<Record<string, string>> = { a: '\x07', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v', '"': '"', "'": "'", '\\': '\\' };
const HEX4 = /^[0-9A-Fa-f]{4}$/;
const OCTAL = /^[0-7]$/;
const HEX = /^[0-9A-Fa-f]$/;

/** The 1-based line of a text offset. */
export function lineAt(text: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset && i < text.length; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}

export function readPlist(text: string, file: string): PlistDict {
  let pos = 0;
  const fail = (at: number, message: string): never => {
    throw new IosInstallError(file, `line ${lineAt(text, at)}: ${message}`);
  };
  const atEnd = (opened: number, what: string): never => fail(text.length, `the file ends inside ${what} opened on line ${lineAt(text, opened)}`);

  const skip = (): void => {
    for (;;) {
      const c = text.charCodeAt(pos);
      if (c === 32 || c === 9 || c === 10 || c === 13) {
        pos++;
      } else if (c === 47 && text.charCodeAt(pos + 1) === 47) {
        const nl = text.indexOf('\n', pos + 2);
        pos = nl === -1 ? text.length : nl;
      } else if (c === 47 && text.charCodeAt(pos + 1) === 42) {
        const close = text.indexOf('*/', pos + 2);
        if (close === -1) fail(pos, 'a comment is not closed');
        pos = close + 2;
      } else {
        return;
      }
    }
  };

  const quoted = (): PlistString => {
    const start = pos;
    const q = text.charCodeAt(pos++);
    let out = '';
    let run = pos;
    for (;;) {
      if (pos >= text.length) fail(start, 'a quoted string is not closed');
      const c = text.charCodeAt(pos);
      if (c === q) break;
      if (c !== 92) {
        pos++;
        continue;
      }
      out += text.slice(run, pos);
      const n = text[pos + 1];
      if (n === undefined) fail(start, 'a quoted string is not closed');
      if (Object.hasOwn(ESCAPES, n!)) {
        out += ESCAPES[n!];
        pos += 2;
      } else if (n === 'U' && HEX4.test(text.slice(pos + 2, pos + 6))) {
        out += String.fromCharCode(parseInt(text.slice(pos + 2, pos + 6), 16));
        pos += 6;
      } else if (OCTAL.test(n!)) {
        let j = pos + 1;
        while (j < pos + 4 && OCTAL.test(text[j] ?? '')) j++;
        const digits = text.slice(pos + 1, j);
        const code = parseInt(digits, 8);
        if (code >= 0x80) fail(pos, `the octal escape \\${digits} names a NeXTSTEP-encoded character, which izzy-ds does not read`);
        out += String.fromCharCode(code);
        pos = j;
      } else {
        out += text.slice(pos, pos + 2); // an unknown escape keeps both characters
        pos += 2;
      }
      run = pos;
    }
    out += text.slice(run, pos);
    pos++;
    return { kind: 'string', value: out, quoted: true, start, end: pos };
  };

  const bare = (): PlistString => {
    const start = pos;
    while (pos < text.length && isBare(text.charCodeAt(pos))) pos++;
    if (pos === start) fail(pos, pos >= text.length ? 'the file ends where a value should be' : `unexpected ${JSON.stringify(text[pos])}`);
    return { kind: 'string', value: text.slice(start, pos), quoted: false, start, end: pos };
  };

  const data = (): PlistData => {
    const start = pos++;
    let hex = '';
    for (;;) {
      if (pos >= text.length) atEnd(start, 'a data value');
      const ch = text[pos]!;
      if (ch === '>') break;
      if (HEX.test(ch)) hex += ch.toLowerCase();
      else if (ch !== ' ' && ch !== '\t' && ch !== '\n' && ch !== '\r') fail(pos, `unexpected ${JSON.stringify(ch)} in a data value`);
      pos++;
    }
    pos++;
    if (hex.length % 2 !== 0) fail(start, 'a data value has an odd number of hex digits');
    return { kind: 'data', hex, start, end: pos };
  };

  const array = (depth: number): PlistArray => {
    const start = pos++;
    const items: PlistNode[] = [];
    let trailingComma = false;
    for (;;) {
      skip();
      if (pos >= text.length) atEnd(start, 'an array');
      if (text.charCodeAt(pos) === 41) break;
      items.push(value(depth));
      skip();
      // As plutil reads it (review H01): items are separated by commas, the last comma optional.
      trailingComma = text.charCodeAt(pos) === 44;
      if (trailingComma) pos++;
      else if (pos < text.length && text.charCodeAt(pos) !== 41) fail(pos, `expected "," or ")" after an item of the array opened on line ${lineAt(text, start)}`);
    }
    pos++;
    return { kind: 'array', items, trailingComma, start, end: pos };
  };

  const dict = (depth: number): PlistDict => {
    const start = pos++;
    const entries: PlistEntry[] = [];
    const byKey = new Map<string, PlistEntry>();
    for (;;) {
      skip();
      if (pos >= text.length) atEnd(start, 'a dictionary');
      const c = text.charCodeAt(pos);
      if (c === 125) break;
      const key = c === 34 || c === 39 ? quoted() : bare();
      skip();
      if (text.charCodeAt(pos) !== 61) fail(pos, `expected "=" after ${JSON.stringify(key.value)}`);
      pos++;
      const v = value(depth);
      skip();
      if (text.charCodeAt(pos) !== 59) fail(pos, `expected ";" after the value of ${JSON.stringify(key.value)}`);
      pos++;
      if (byKey.has(key.value)) fail(key.start, `the key ${JSON.stringify(key.value)} is given twice`);
      const e: PlistEntry = { key, value: v, end: pos };
      entries.push(e);
      byKey.set(key.value, e);
    }
    pos++;
    return { kind: 'dict', entries, byKey, start, end: pos };
  };

  function value(depth: number): PlistNode {
    skip();
    const c = text.charCodeAt(pos);
    if (c === 123 || c === 40) {
      if (depth >= MAX_PLIST_DEPTH) fail(pos, `the structure is nested deeper than ${MAX_PLIST_DEPTH} levels`);
      return c === 123 ? dict(depth + 1) : array(depth + 1);
    }
    if (c === 60) return data();
    if (c === 34 || c === 39) return quoted();
    return bare();
  }

  skip();
  if (text.charCodeAt(pos) !== 123) fail(pos, 'a project file starts with "{"');
  const root = value(0) as PlistDict;
  skip();
  if (pos < text.length) fail(pos, 'there is text after the end of the project');
  return root;
}
