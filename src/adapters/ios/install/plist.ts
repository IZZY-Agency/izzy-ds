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
// The parse budget (review H08), from measurement (evidence/codex-1/H08-measure-real-projects.txt): over the 147 real
// project files on the build Mac the densest held about 50,000 values per MiB, the largest 11,698 values (0.3 MiB),
// and the longest value was 2,971 characters (a build-phase script). The budget is checked before the next value is
// made: 2,000,000 values (the densest rate up to 40 MiB, 170 times the largest real file) and 1 MiB per value.
export const MAX_PLIST_NODES = 2_000_000;
export const MAX_PLIST_VALUE_CHARS = 1_048_576;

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
const OCTAL = /^[0-7]$/;
const HEX_DIGITS = /^[0-9A-Fa-f]*$/;
const isHex = (c: number) => (c >= 48 && c <= 57) || (c >= 65 && c <= 70) || (c >= 97 && c <= 102);

/** The 1-based line of a text offset. */
export function lineAt(text: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset && i < text.length; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}

export function readPlist(text: string, file: string): PlistDict {
  // A byte-order mark before the project is read as plutil and xcodebuild read it (review H09); offsets stay text indices.
  let pos = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  let nodes = 0;
  const fail = (at: number, message: string): never => {
    throw new IosInstallError(file, `line ${lineAt(text, at)}: ${message}`);
  };
  const count = (): void => {
    if (++nodes > MAX_PLIST_NODES) fail(pos, `the file holds more than ${MAX_PLIST_NODES} values, more than izzy-ds reads in a project file`);
  };
  const tooLong = (start: number): never => fail(start, `a value is longer than ${MAX_PLIST_VALUE_CHARS} characters, more than izzy-ds reads in a project file`);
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
      if (pos - start > MAX_PLIST_VALUE_CHARS + 1) tooLong(start);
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
      } else if (n === 'U') {
        // as plutil: one to four hex digits; none is an error
        let j = pos + 2;
        while (j < pos + 6 && isHex(text.charCodeAt(j))) j++;
        if (j === pos + 2) fail(pos, 'a \\U escape has no hex digits');
        out += String.fromCharCode(parseInt(text.slice(pos + 2, j), 16));
        pos = j;
      } else if (OCTAL.test(n!)) {
        let j = pos + 1;
        while (j < pos + 4 && OCTAL.test(text[j] ?? '')) j++;
        const digits = text.slice(pos + 1, j);
        const code = parseInt(digits, 8);
        if (code >= 0x80) fail(pos, `the octal escape \\${digits} names a NeXTSTEP-encoded character, which izzy-ds does not read`);
        out += String.fromCharCode(code);
        pos = j;
      } else {
        // as plutil (review H09): an unknown escape is the character itself
        const ch = String.fromCodePoint(text.codePointAt(pos + 1)!);
        out += ch;
        pos += 1 + ch.length;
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
    if (pos - start > MAX_PLIST_VALUE_CHARS) tooLong(start);
    if (pos === start) fail(pos, pos >= text.length ? 'the file ends where a value should be' : `unexpected ${JSON.stringify(text[pos])}`);
    return { kind: 'string', value: text.slice(start, pos), quoted: false, start, end: pos };
  };

  const data = (): PlistData => {
    const start = pos;
    const close = text.indexOf('>', start + 1);
    if (close === -1) atEnd(start, 'a data value');
    const hex = text.slice(start + 1, close).replace(/[ \t\n\r]+/g, '');
    if (hex.length > MAX_PLIST_VALUE_CHARS) tooLong(start);
    if (!HEX_DIGITS.test(hex)) {
      let bad = start + 1;
      while (bad < close && (isHex(text.charCodeAt(bad)) || ' \t\n\r'.includes(text[bad]!))) bad++;
      fail(bad, `unexpected ${JSON.stringify(text[bad])} in a data value`);
    }
    if (hex.length % 2 !== 0) fail(start, 'a data value has an odd number of hex digits');
    pos = close + 1;
    return { kind: 'data', hex: hex.toLowerCase(), start, end: pos };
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
      count();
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
    count();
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
