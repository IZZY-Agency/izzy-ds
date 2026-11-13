// The copy rules on the web catalogs (unslop; docs/plans/2026-11-01-unslop.md Task 2). UI strings belong in translation
// catalogs (W2's pseudo-locale pass fails a hard-coded one); these rules read the JSON catalogs only: every string of
// every real-locale catalog in `platforms.web.options.i18n.catalogs` goes through copyTells. Units, one per catalog that
// exists and is in scope:
// - web:source:copy:<catalog>: `fail` with one web/copy-emoji or web/copy-exclamation finding per string and kind,
//   `pass`, or `error` when the catalog can't be read or isn't valid JSON.
// The pseudo-locale catalog is never read: build generates it from the source catalog, and the pseudo-locale unit
// judges it. A locale whose catalog doesn't exist is skipped; the pseudo-locale unit reports a missing source catalog.
// Nothing here needs a build, so it runs in every tier, the edit tier included.
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { COPY_RULE, copyTellMessage, copyTells, type CopyTell } from '../../../check/copy-tells.js';
import type { AdapterContext } from '../../../core/adapter.js';
import type { Config } from '../../../core/config.js';
import { isRepoPath, readTextSafe, resolveInside, sha256 } from '../../../core/safe-fs.js';
import type { CheckUnitResult, Finding } from '../../../core/types.js';
import { pseudoLocaleOf, type WebOptions } from '../options.js';

// UTF-8 byte order is code point order.
const byCodePoint = (a: string, b: string) => Buffer.compare(Buffer.from(a), Buffer.from(b));
const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));
// normalised: the options allow `src/./i18n` and `src//i18n`, which scope.files and stored paths never spell
const inPackage = (config: Config, rel: string) => path.posix.normalize(config.packageDir === '.' ? rel : path.posix.join(config.packageDir, rel));
const FIELD = 'platforms.web.options.i18n.catalogs';

const result = (unit: string, findings: Finding[]): CheckUnitResult => ({
  unit, scope: 'web', stage: 'source', outcome: findings.length > 0 ? 'fail' : 'pass', findings,
});
const errorUnit = (unit: string, detail: string): CheckUnitResult => ({ unit, scope: 'web', stage: 'source', outcome: 'error', findings: [], detail });

// A JSON Pointer reference token (RFC 6901): `~` is written `~0` and `/` is written `~1`.
const token = (key: string) => key.replaceAll('~', '~0').replaceAll('/', '~1');

// `spellings`: every configured spelling that reaches the same file, the first one (`file`) naming the unit
interface Catalog { file: string; spellings: string[]; locale: string; keep: readonly string[] }

/**
 * The file a repo path reaches, as the disk opens it: its device and inode (symlinks followed, inside the repo), so two
 * spellings of one file compare equal whatever the disk folds (case, Unicode normalisation) and two files never do.
 * `missing` when no file is there; `unknown` when the path can't be looked at (a repo path that resolves outside the
 * repo, a folder that can't be read): its read gives the unit's error.
 */
async function fileIdentity(root: string, file: string): Promise<string | 'missing' | 'unknown'> {
  try {
    const st = await stat(await resolveInside(root, file));
    return `${st.dev}:${st.ino}`;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'unknown';
  }
}

/**
 * Each real-locale catalog file once, as pseudoFiles lists them, normalised: every catalog path with `{locale}` replaced
 * by the source locale and each configured locale, inside packageDir. Catalogs are told apart by the file each spelling
 * reaches (PR #16 row 1), never by the spelling: a spelling that reaches no file is skipped and never hides one that
 * does, two files are two catalogs, and one file reached by several spellings (a case-insensitive disk, a symlink) is
 * read once, under the first spelling that reaches it. A path that isn't a repo path is kept as written, for the error
 * unit. The pseudo-locale's file is left out, under any spelling that reaches it, also when the pseudo-locale is listed
 * among the locales (BCP 47 tags compare case-insensitively): that conflict is the pseudo-locale unit's to report.
 */
async function catalogFiles(ctx: AdapterContext<WebOptions>): Promise<Catalog[]> {
  const { catalogs } = ctx.options.i18n;
  const pseudo = pseudoLocaleOf(ctx.options, ctx.config);
  const identities = new Map<string, Promise<string | 'missing' | 'unknown'>>();
  const identity = (file: string) => {
    let id = identities.get(file);
    if (id === undefined) identities.set(file, (id = fileIdentity(ctx.root, file)));
    return id;
  };
  const pseudoPaths = new Set(catalogs.map((c) => inPackage(ctx.config, c.path.replaceAll('{locale}', pseudo))));
  const pseudoFiles = new Set<string>();
  for (const file of pseudoPaths) {
    const id = isRepoPath(file) ? await identity(file) : 'unknown';
    if (id !== 'missing' && id !== 'unknown') pseudoFiles.add(id);
  }
  const files = new Map<string, Catalog>(); // by the file reached (or, for a path not looked at, the spelling)
  for (const catalog of catalogs) {
    for (const locale of [ctx.config.sourceLocale, ...ctx.config.locales]) {
      if (locale.toLowerCase() === pseudo.toLowerCase()) continue;
      const file = inPackage(ctx.config, catalog.path.replaceAll('{locale}', locale));
      if (pseudoPaths.has(file)) continue;
      const id = isRepoPath(file) ? await identity(file) : 'unknown';
      if (id === 'missing' || pseudoFiles.has(id)) continue;
      const key = id === 'unknown' ? `path:${file}` : `file:${id}`;
      const seen = files.get(key);
      if (seen === undefined) files.set(key, { file, spellings: [file], locale, keep: catalog.keep });
      else if (!seen.spellings.includes(file)) seen.spellings.push(file);
    }
  }
  return [...files.values()];
}

/**
 * Where each value of a catalog starts in its text (PR #16 round 13, row 1): one pass of a JSON reader of our own, with
 * a stack of its own, no recursion. Each object keeps its members by key, a key given twice keeping its last value, as
 * JSON.parse does; each array its items in order. The text is one JSON.parse has accepted, so the reader only walks it;
 * anything it can't read is an error, never a guessed place. Linear in the text.
 */
type Located =
  | { kind: 'string' | 'other'; at: number }
  | { kind: 'array'; at: number; items: Located[] }
  | { kind: 'object'; at: number; members: Map<string, Located> };
function locate(text: string): Located {
  let i = 0;
  const fail = (what: string): never => {
    throw new Error(`couldn't read the catalog at offset ${i}: ${what}`);
  };
  const space = () => {
    for (let c = text.charCodeAt(i); c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d; c = text.charCodeAt(++i));
  };
  // one past a string's closing quote, from its opening one
  const stringEnd = (from: number) => {
    for (let j = from + 1; j < text.length; j++) {
      const c = text.charCodeAt(j);
      if (c === 0x22) return j + 1;
      if (c === 0x5c) j++;
    }
    return fail('an unclosed string');
  };
  const frames: { node: Extract<Located, { kind: 'array' | 'object' }>; key: string | null }[] = [];
  let root: Located | null = null;
  const place = (value: Located) => {
    const top = frames[frames.length - 1];
    if (top === undefined) root = value;
    else if (top.node.kind === 'array') top.node.items.push(value);
    else {
      top.node.members.set(top.key!, value); // a key given twice: its last value, as JSON.parse keeps
      top.key = null;
    }
  };
  let expect: 'value' | 'key' | 'after' = 'value';
  for (;;) {
    space();
    const c = text[i];
    if (expect === 'value') {
      if (c === '{' || c === '[') {
        const node: Extract<Located, { kind: 'array' | 'object' }> = c === '{' ? { kind: 'object', at: i, members: new Map() } : { kind: 'array', at: i, items: [] };
        place(node);
        frames.push({ node, key: null });
        i++;
        space();
        if (text[i] === (c === '{' ? '}' : ']')) {
          i++;
          frames.pop();
          expect = 'after';
        } else expect = c === '{' ? 'key' : 'value';
      } else if (c === '"') {
        place({ kind: 'string', at: i });
        i = stringEnd(i);
        expect = 'after';
      } else if (c !== undefined && /[-0-9tfn]/.test(c)) {
        // a number, true, false or null: it runs to whitespace, a comma or a closing bracket
        const at = i;
        for (let d = text.charCodeAt(i); i < text.length && d !== 0x20 && d !== 0x09 && d !== 0x0a && d !== 0x0d && d !== 0x2c && d !== 0x5d && d !== 0x7d; d = text.charCodeAt(++i));
        place({ kind: 'other', at });
        expect = 'after';
      } else fail('no value');
    } else if (expect === 'key') {
      if (c !== '"') fail('no key');
      const end = stringEnd(i);
      frames[frames.length - 1]!.key = JSON.parse(text.slice(i, end)) as string;
      i = end;
      space();
      if (text[i] !== ':') fail('no colon');
      i++;
      expect = 'value';
    } else {
      const top = frames[frames.length - 1];
      if (top === undefined) {
        if (i < text.length) fail('text after the value');
        return root!;
      }
      if (c === ',') {
        i++;
        expect = top.node.kind === 'object' ? 'key' : 'value';
      } else if (c === (top.node.kind === 'object' ? '}' : ']')) {
        i++;
        frames.pop();
      } else fail('no comma');
    }
  }
}

// A JSON Pointer up to POINTER_MAX characters is a finding's symbol as it is, so the identity a baseline holds for it never
// changes. A longer one is shown by its first segments, `/…`, and its last ones, within POINTER_HEAD and POINTER_TAIL
// characters, and told apart by a hash of the whole pointer (PR #16 round 14, row 6: a finding carried its whole path,
// so in a nested catalog the findings, and the fingerprints of them, grew with the square of the depth).
const POINTER_MAX = 200;
const POINTER_HEAD = 80;
const POINTER_TAIL = 80;

// A pointer as the walk carries it: whole while it is short; past POINTER_MAX, its head, its tail and a hash of the
// whole, each built from its parent's and one more token, so no long pointer is ever written out.
type Pointer = { whole: string } | { head: string; tail: string; hash: string };

// Whether a cut at `at` falls between a high and a low surrogate, the two halves of one character (PR #16 round 15, row
// 11): such a cut moves one code unit outward, so the shown text keeps the whole character.
const splitsPair = (text: string, at: number): boolean => {
  const before = text.charCodeAt(at - 1);
  const after = text.charCodeAt(at);
  return before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff;
};
// The leading whole segments of `prefix` (a pointer's start) within POINTER_HEAD characters; a first segment longer than
// that is cut, and the cut is marked.
function headOf(prefix: string): string {
  if (prefix.length <= POINTER_HEAD) return prefix;
  const cut = prefix.lastIndexOf('/', POINTER_HEAD);
  if (cut > 0) return prefix.slice(0, cut);
  const end = splitsPair(prefix, POINTER_HEAD - 1) ? POINTER_HEAD : POINTER_HEAD - 1;
  return `${prefix.slice(0, end)}…`;
}
// The trailing whole segments of `suffix` (a pointer's end, from a `/`) within POINTER_TAIL characters; a last segment
// longer than that keeps its end, and the cut is marked.
function tailOf(suffix: string): string {
  if (suffix.length <= POINTER_TAIL) return suffix;
  const cut = suffix.indexOf('/', suffix.length - POINTER_TAIL);
  if (cut !== -1) return suffix.slice(cut);
  const from = suffix.length - (POINTER_TAIL - 2);
  return `/…${suffix.slice(splitsPair(suffix, from) ? from - 1 : from)}`;
}
// A level's hash, of a lossless encoding of its text (PR #16 round 15, row 4): sha256 reads a string as UTF-8, which
// turns every lone surrogate into U+FFFD, so two keys that differ only in one (`\ud800`, `\ud801`) would share a hash;
// JSON.stringify escapes each lone surrogate, and keeps every other text apart as it is.
const levelHash = (text: string): string => sha256(JSON.stringify(text));
function childPointer(p: Pointer, token: string): Pointer {
  if ('whole' in p) {
    if (p.whole.length + 1 + token.length <= POINTER_MAX) return { whole: `${p.whole}/${token}` };
    // the first level past the bound, whose whole pointer is a short one and this token: hashed once, whole
    return { head: headOf(`${p.whole}/${token.slice(0, POINTER_HEAD)}`), tail: tailOf(`${p.whole}/${token}`), hash: levelHash(`${p.whole}/${token}`) };
  }
  return { head: p.head, tail: tailOf(`${p.tail}/${token}`), hash: levelHash(`${p.hash}/${token}`) };
}
// A pointer as a finding shows it (`shown`, its message's) and names it (`symbol`, its identity's).
function pointerNames(p: Pointer): { shown: string; symbol: string } {
  if ('whole' in p) return { shown: p.whole, symbol: p.whole };
  const shown = `${p.head}/…${p.tail}`;
  return { shown, symbol: `${shown} (${p.hash})` };
}

/**
 * Every string in a parsed catalog with its JSON Pointer and where it starts, walked as pseudoCatalog walks it (a `keep`
 * key is skipped), iteratively, beside its place in the text (locate): by key in an object, by index in an array. A
 * value the text doesn't hold where the parse does is an error that names it, never a wrong line. Each pointer is its
 * parent's plus one token, never rebuilt or looked up, so the walk is linear in the catalog (PR #16 round 13, row 1),
 * and each is bounded (childPointer), so the findings are too (round 14, row 6).
 */
function strings(json: unknown, text: string, keep: readonly string[]): { shown: string; symbol: string; value: string; at: number }[] {
  const out: { shown: string; symbol: string; value: string; at: number }[] = [];
  const stack: [unknown, Located | undefined, Pointer][] = [[json, locate(text), { whole: '' }]];
  const mismatch = (pointer: Pointer): never => {
    throw new Error(`the catalog's text and its parse disagree at "${pointerNames(pointer).shown}"`);
  };
  while (stack.length > 0) {
    const [value, place, pointer] = stack.pop()!;
    if (typeof value === 'string') {
      if (place?.kind !== 'string') mismatch(pointer);
      out.push({ ...pointerNames(pointer), value, at: place!.at });
    } else if (Array.isArray(value)) {
      if (place?.kind !== 'array') return mismatch(pointer); // an item the text lacks: its own check names it
      for (let k = value.length - 1; k >= 0; k--) stack.push([value[k], place.items[k], childPointer(pointer, String(k))]);
    } else if (value !== null && typeof value === 'object') {
      if (place?.kind !== 'object') return mismatch(pointer);
      const entries = Object.entries(value);
      for (let k = entries.length - 1; k >= 0; k--) {
        const [key, member] = entries[k]!;
        if (!keep.includes(key)) stack.push([member, place.members.get(key), childPointer(pointer, token(key))]);
      }
    }
  }
  return out;
}

/** The 1-based line and column (in UTF-16 code units) of each offset: CRLF, CR and LF are each one line break. */
function positions(text: string): (offset: number) => { line: number; column: number } {
  const starts = [0];
  for (const m of text.matchAll(/\r\n|\r|\n/g)) starts.push(m.index + m[0].length);
  return (offset) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid]! <= offset) lo = mid;
      else hi = mid - 1;
    }
    return { line: lo + 1, column: offset - starts[lo]! + 1 };
  };
}

/**
 * One finding per string and kind, worded with all of that string's tells of the kind, at the string's line (a JSON
 * string holds no line break, so each of its tells is on that line). In text order: by line, then column, then the
 * first tell; JSON.parse lists integer-like keys first, whatever their place in the text.
 */
function findingsOf({ file, locale, keep }: Pick<Catalog, 'file' | 'locale' | 'keep'>, text: string, json: unknown): Finding[] {
  const groups: { shown: string; symbol: string; value: string; tells: CopyTell[]; offset: number }[] = [];
  for (const { shown, symbol, value, at: offset } of strings(json, text, keep)) {
    const tells = copyTells(value);
    for (const kind of ['emoji', 'exclamation'] as const) {
      const ofKind = tells.filter((t) => t.kind === kind);
      if (ofKind.length > 0) groups.push({ shown, symbol, value, tells: ofKind, offset });
    }
  }
  if (groups.length === 0) return [];
  const at = positions(text);
  return groups
    .map((g) => ({ ...g, at: at(g.offset) }))
    .sort((a, b) => a.at.line - b.at.line || a.at.column - b.at.column || a.tells[0]!.index - b.tells[0]!.index)
    .map(({ shown, symbol, value, tells, at: { line } }) => ({
      rule: `web/${COPY_RULE[tells[0]!.kind]}`,
      scope: 'web',
      stage: 'source',
      message: copyTellMessage(tells, `"${shown}" (${locale})`),
      file,
      line,
      symbol,
      snippet: value,
    }));
}

/** A catalog's findings, for the scaling test and the location tests (round 13, row 1). */
export const catalogFindings = findingsOf;

/**
 * One unit per existing real-locale catalog in scope (see the header). A catalog path that isn't a repo path (the
 * options refuse `..` but not a control character) is never read: one `error` unit web:source:copy names them, those
 * in scope under a scoped run.
 */
export async function copyUnits(ctx: AdapterContext<WebOptions>): Promise<CheckUnitResult[]> {
  const scoped = ctx.scope.all ? null : new Set(ctx.scope.files);
  const inScope = (file: string) => scoped === null || scoped.has(file);
  const units: CheckUnitResult[] = [];
  const catalogs = await catalogFiles(ctx);
  const unsafe = catalogs.filter((c) => !isRepoPath(c.file) && inScope(c.file)).map((c) => JSON.stringify(c.file));
  if (unsafe.length > 0) {
    const detail = `these catalog paths (${FIELD}) aren't repo-relative POSIX paths, so izzy-ds doesn't read them: ${unsafe.join(', ')}`;
    units.push(errorUnit('web:source:copy', detail));
  }
  for (const catalog of catalogs) {
    // a scoped run names the file by any of its configured spellings; the unit keeps the first
    if (!isRepoPath(catalog.file) || !catalog.spellings.some(inScope)) continue;
    const id = `web:source:copy:${catalog.file}`;
    let text: string;
    try {
      text = await readTextSafe(ctx.root, catalog.file);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') units.push(errorUnit(id, errorText(err)));
      continue;
    }
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch (err) {
      units.push(errorUnit(id, `${catalog.file} is not valid JSON (${errorText(err)})`));
      continue;
    }
    try {
      units.push(result(id, findingsOf(catalog, text, json)));
    } catch (err) {
      units.push(errorUnit(id, errorText(err))); // a catalog whose text and parse disagree
    }
  }
  return units.sort((a, b) => byCodePoint(a.unit, b.unit));
}
