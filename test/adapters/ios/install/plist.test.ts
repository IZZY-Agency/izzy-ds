// The kit's reader of Xcode's old-style property list (Plan 5 Task 10; coordinator ruling of 2026-12-15): every node keeps
// its offsets into the text, so the project-file splice inserts at exact places. Every input here is a test input.
// The differential cases compare it with @bacons/xcode's own `parse` (a devDependency, the oracle only) on every
// project file in the repository.
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { parse } from '@bacons/xcode/json';
import { describe, expect, it } from 'vitest';
import { IosInstallError } from '../../../../src/adapters/ios/install/error.js';
import { MAX_PLIST_DEPTH, MAX_PLIST_NODES, MAX_PLIST_VALUE_CHARS, readPlist, type PlistDict, type PlistNode } from '../../../../src/adapters/ios/install/plist.js';
import { expectSameVerdict, onMac } from './plutil.js';
import { limit } from '../../../helpers/limits.js';

const FILE = 'App.xcodeproj/project.pbxproj';
const read = (text: string): PlistDict => readPlist(text, FILE);
const entry = (d: PlistDict, key: string): PlistNode => d.byKey.get(key)!.value;

/** The failure as thrown: an IosInstallError naming the file, with its message. */
function failure(text: string): IosInstallError {
  try {
    read(text);
  } catch (err) {
    expect(err).toBeInstanceOf(IosInstallError);
    expect((err as IosInstallError).file).toBe(FILE);
    return err as IosInstallError;
  }
  throw new Error('expected the reader to refuse the text');
}

// @bacons/xcode types bare all-digit and decimal values as numbers (and leaves quoted ones strings); the comparison uses
// the oracle's own typing for a bare string, so the two readers are compared on what they read, not on that choice.
const oracleTyping = (bare: string): unknown => (parse(`{ v = ${bare}; }`) as Record<string, unknown>).v;
function plain(n: PlistNode): unknown {
  switch (n.kind) {
    case 'string':
      return n.quoted ? n.value : oracleTyping(n.value);
    case 'data':
      return Buffer.from(n.hex, 'hex');
    case 'array':
      return n.items.map(plain);
    case 'dict':
      return Object.fromEntries(n.entries.map((e) => [e.key.value, plain(e.value)]));
  }
}

describe('readPlist', () => {
  it('reads dictionaries, arrays, bare and quoted strings, and data, with each node\'s offsets', () => {
    const text = '// !$*UTF8*$!\n{\n\tarchiveVersion = 1;\n\tlist = (\n\t\tA1 /* one */,\n\t\t"two words",\n\t);\n\tblob = <0fA1 2b>;\n}\n';
    const root = read(text);
    expect(text.slice(root.start, root.end)).toBe(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
    const version = root.byKey.get('archiveVersion')!;
    expect(text.slice(version.key.start, version.end)).toBe('archiveVersion = 1;');
    expect(version.value).toMatchObject({ kind: 'string', value: '1', quoted: false });
    const list = entry(root, 'list');
    expect(list.kind).toBe('array');
    if (list.kind !== 'array') return;
    expect(text.slice(list.start, list.end)).toBe('(\n\t\tA1 /* one */,\n\t\t"two words",\n\t)');
    expect(list.items.map((i) => (i.kind === 'string' ? [i.value, i.quoted, text.slice(i.start, i.end)] : null))).toEqual([
      ['A1', false, 'A1'],
      ['two words', true, '"two words"'],
    ]);
    expect(entry(root, 'blob')).toMatchObject({ kind: 'data', hex: '0fa12b' });
  });

  it('decodes escapes as plutil does: Xcode\'s, \\U with one to four hex digits, octal below 0x80, an unknown one as its character (H09)', () => {
    const root = read('{ a = "q\\"b\\\\c\\n\\t"; b = "\\U00e9t\\U00E9"; c = "\\101\\102"; d = \'single\'; e = "q\\zr"; f = "\\U00e9A\\U00e"; g = "\\x41\\8"; }');
    expect(root.entries.map((e) => (e.value.kind === 'string' ? e.value.value : null))).toEqual([
      'q"b\\c\n\t',
      '\u00e9t\u00e9',
      'AB',
      'single',
      'qzr',
      '\u00e9A\u000e',
      'x418',
    ]);
    expect(failure('{ a = "\\Uzz"; }').message).toMatch(/line 1.*\\U/);
  });

  it('H09: a byte-order mark before the project is read as plutil and xcodebuild read it, the offsets unchanged', () => {
    const text = '\ufeff// !$*UTF8*$!\n{ a = b; }\n';
    const root = read(text);
    expect(text.slice(root.start, root.end)).toBe('{ a = b; }');
    expect(failure('{ a = b; }\ufeff').message).toMatch(/line 1/);
  });

  it(`H08: refuses more than ${MAX_PLIST_NODES} values quickly, before reading them all`, () => {
    const text = `{ a = (${'x,'.repeat(MAX_PLIST_NODES + 10)}); }`; // test input: inside the 64 MiB cap
    const t0 = performance.now();
    expect(failure(text).message).toMatch(new RegExp(`more than ${MAX_PLIST_NODES} values`));
    expect(performance.now() - t0).toBeLessThan(10_000); // loose, for loaded CI machines
  });

  it(`H08: refuses a value longer than ${MAX_PLIST_VALUE_CHARS} characters (quoted, bare or data)`, () => {
    const n = MAX_PLIST_VALUE_CHARS + 1;
    expect(failure(`{ a = "${'q'.repeat(n)}"; }`).message).toMatch(/line 1.*longer than/);
    expect(failure(`{ a = ${'q'.repeat(n)}; }`).message).toMatch(/line 1.*longer than/);
    expect(failure(`{ a = <${'0'.repeat(n + 1)}>; }`).message).toMatch(/line 1.*longer than/);
    expect(entry(read(`{ a = "${'q'.repeat(MAX_PLIST_VALUE_CHARS)}"; }`), 'a')).toMatchObject({ kind: 'string' });
  });

  it('keeps a bare value as written, "//" included, as Xcode\'s own reader does', () => {
    expect(entry(read('{ url = https://example.com/a-b; }'), 'url')).toMatchObject({ value: 'https://example.com/a-b', quoted: false });
  });

  it('refuses an octal escape of 0x80 or more (a NeXTSTEP character), naming the line', () => {
    expect(failure('{\n\ta = "ok";\n\tb = "\\351";\n}').message).toMatch(/line 3.*octal escape/);
  });

  it('refuses an unterminated comment, string or structure, naming the line', () => {
    expect(failure('{\n\ta = 1;\n/* open\n}').message).toMatch(/line 3/);
    expect(failure('{\n\ta = "open;\n}').message).toMatch(/line 2/);
    expect(failure('{\n\ta = (\n\t\tb,\n').message).toMatch(/line 4|end of the file/);
  });

  it('H01: an array\'s items are separated by commas, the last comma optional, as plutil reads it', () => {
    const items = (t: string) => {
      const a = entry(read(t), 'a');
      return a.kind === 'array' ? a.items.map((i) => (i.kind === 'string' ? i.value : null)) : null;
    };
    expect(items('{ a = ( x, y ); }')).toEqual(['x', 'y']);
    expect(items('{ a = ( x, y, ); }')).toEqual(['x', 'y']);
    expect(items('{ a = ( ); }')).toEqual([]);
    expect(failure('{\n\ta = (\n\t\tx\n\t\ty\n\t);\n}').message).toMatch(/line 4.*expected "," or "\)"/);
    expect(failure('{ a = ( , ); }').message).toMatch(/line 1/);
    expect(failure('{ a = ( x,, y ); }').message).toMatch(/line 1/);
  });

  it('refuses a key given twice in one dictionary', () => {
    expect(failure('{\n\ta = 1;\n\ta = 2;\n}').message).toMatch(/line 3.*"a".*twice/);
  });

  it('refuses text after the root dictionary', () => {
    expect(failure('{ a = 1; }\n}').message).toMatch(/line 2/);
  });

  it(`refuses nesting deeper than ${MAX_PLIST_DEPTH}`, () => {
    const deep = `{ a = ${'('.repeat(MAX_PLIST_DEPTH + 1)}${')'.repeat(MAX_PLIST_DEPTH + 1)}; }`;
    expect(failure(deep).message).toMatch(new RegExp(`deeper than ${MAX_PLIST_DEPTH}`));
    const ok = `{ a = ${'('.repeat(MAX_PLIST_DEPTH - 1)}${')'.repeat(MAX_PLIST_DEPTH - 1)}; }`;
    expect(read(ok).entries).toHaveLength(1);
  });

  it('reads a large file in one pass (100,000 objects)', { timeout: limit(30_000) }, () => {
    const lines = Array.from({ length: 100_000 }, (_, i) => `\t\t${i.toString(16).toUpperCase().padStart(24, '0')} /* f${i}.swift */ = {isa = PBXFileReference; path = "f${i}.swift"; sourceTree = "<group>"; };`);
    const root = read(`// !$*UTF8*$!\n{\n\tobjects = {\n${lines.join('\n')}\n\t};\n}\n`);
    const objects = entry(root, 'objects');
    expect(objects.kind === 'dict' && objects.entries.length).toBe(100_000);
    // a long run of backslashes in one string is read once, not rescanned
    expect(entry(read(`{ a = "${'\\\\'.repeat(200_000)}"; }`), 'a')).toMatchObject({ value: '\\'.repeat(200_000) });
  });
});

describe('readPlist against @bacons/xcode (oracle)', () => {
  const files = execFileSync('git', ['ls-files', '-z', '--', '*.pbxproj'], { encoding: 'utf8' }).split('\0').filter(Boolean);

  it('finds the repository\'s project files', () => {
    expect(files.length).toBeGreaterThanOrEqual(9);
  });

  it.each(files)('reads %s as the oracle does', (file) => {
    const text = readFileSync(file, 'utf8');
    expect(plain(readPlist(text, file))).toEqual(parse(text));
  });
});

// Apple's reader as the judge of the format (review H21): on every project file of the repository and on hand-edited
// inputs, plutil and the kit's reader both accept with the same graph, or both refuse.
describe.runIf(onMac)('readPlist against plutil (macOS)', () => {
  const files = execFileSync('git', ['ls-files', '-z', '--', '*.pbxproj'], { encoding: 'utf8' }).split('\0').filter(Boolean);
  it.each(files)('%s: same verdict and graph', (file) => {
    expect(expectSameVerdict(readFileSync(file, 'utf8'), file)).toBe(true);
  });

  // test inputs: hand-edited shapes
  const sync = readFileSync('test/fixtures/ios/install/sync/FixtureApp.xcodeproj/project.pbxproj', 'utf8');
  const lastItem = /(\t\t\t\t[0-9A-F]{24} \/\* [^*]+ \*\/),(\n\t\t\t\);)/;
  it.each([
    ['a comma-less last item', sync.replace(lastItem, '$1$2')],
    ['a missing separator', sync.replace(lastItem, '$1 $1$2')],
    ['a leading comma', '{ a = ( , x ); }'],
    ['two commas', '{ a = ( x,, y ); }'],
    ['a missing ";"', '{ a = b }'],
    ['comments in odd places', '// head\n{ /* a */ a /* b */ = /* c */ ( /* d */ x /* e */ , // f\n y /* g */ ) /* h */ ; /* i */ }\n// tail'],
    ['an empty inline array', '{ a = (); b = ( /* note */ ); }'],
    ['quoted keys and single quotes', '{ "a b" = \'c d\'; e = "f\\"g"; }'],
    ['the escapes Xcode writes and \\U', '{ a = "q\\"b\\\\c\\n\\t"; b = "\\U00e9t"; c = "\\101"; }'],
    ['data', '{ a = <0fA1 2b>; }'],
    ['a byte-order mark', `\ufeff${sync}`],
    ['an unknown escape', '{ a = "q\\zr\\x41\\8"; }'],
    ['a short \\U escape', '{ a = "\\U00e9A\\U00e"; }'],
    ['an empty \\U escape', '{ a = "\\Uzz"; }'],
    ['octal escapes', '{ a = "\\101\\0101"; }'], // not \\0: plutil reads it, but XML can't hold the NUL it writes
  ])('%s: same verdict and graph', (label, text) => {
    expectSameVerdict(text, label);
  });
});
