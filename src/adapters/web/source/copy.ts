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
import { isMap, isNode, isScalar, isSeq, parseDocument } from 'yaml';
import { COPY_RULE, copyTellMessage, copyTells, type CopyTell } from '../../../check/copy-tells.js';
import type { AdapterContext } from '../../../core/adapter.js';
import type { Config } from '../../../core/config.js';
import { isRepoPath, readTextSafe, resolveInside } from '../../../core/safe-fs.js';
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

/** Every string in a parsed catalog with its JSON Pointer, walked as pseudoCatalog walks it: a `keep` key is skipped. */
function strings(json: unknown, keep: readonly string[], pointer = '', out: [string, string][] = []): [string, string][] {
  if (typeof json === 'string') out.push([pointer, json]);
  else if (Array.isArray(json)) json.forEach((x, i) => strings(x, keep, `${pointer}/${i}`, out));
  else if (json !== null && typeof json === 'object') {
    for (const [k, v] of Object.entries(json)) if (!keep.includes(k)) strings(v, keep, `${pointer}/${token(k)}`, out);
  }
  return out;
}

/**
 * Where each value of a catalog starts in its text, by JSON Pointer. yaml reads the JSON as YAML 1.2 and keeps each
 * node's offset. A lone CR, a line break to JSON but not to YAML, is given to it as a LF: the same length, so no offset
 * moves. A key given twice keeps its last value's offset, as JSON.parse keeps the last value. uniqueKeys is off: the
 * default duplicate-key check is quadratic, about 1.1 s at 20,000 keys and 33 s at 100,000, against about 0.07 s and
 * 0.36 s without it.
 */
function valueOffsets(text: string): Map<string, number> {
  const doc = parseDocument(text.replace(/\r(?!\n)/g, '\n'), { uniqueKeys: false });
  const offsets = new Map<string, number>();
  const visit = (node: unknown, pointer: string): void => {
    if (isNode(node) && node.range) offsets.set(pointer, node.range[0]);
    if (isMap(node)) {
      for (const pair of node.items) if (isScalar(pair.key)) visit(pair.value, `${pointer}/${token(String(pair.key.value))}`);
    } else if (isSeq(node)) {
      node.items.forEach((item, i) => visit(item, `${pointer}/${i}`));
    }
  };
  visit(doc.contents, '');
  return offsets;
}

// The offset of the value at `pointer`, or, should yaml have read the catalog otherwise than JSON.parse, of its
// nearest container that yaml placed (at worst the document's start): a finding always has a line.
function offsetOf(offsets: ReadonlyMap<string, number>, pointer: string): number {
  for (let p = pointer; ; p = p.slice(0, p.lastIndexOf('/'))) {
    const offset = offsets.get(p);
    if (offset !== undefined) return offset;
    if (p === '') return 0;
  }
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
function findingsOf({ file, locale, keep }: Catalog, text: string, json: unknown): Finding[] {
  const groups: { pointer: string; value: string; tells: CopyTell[] }[] = [];
  for (const [pointer, value] of strings(json, keep)) {
    const tells = copyTells(value);
    for (const kind of ['emoji', 'exclamation'] as const) {
      const ofKind = tells.filter((t) => t.kind === kind);
      if (ofKind.length > 0) groups.push({ pointer, value, tells: ofKind });
    }
  }
  if (groups.length === 0) return [];
  const offsets = valueOffsets(text); // only for a catalog with something to report
  const at = positions(text);
  return groups
    .map((g) => ({ ...g, at: at(offsetOf(offsets, g.pointer)) }))
    .sort((a, b) => a.at.line - b.at.line || a.at.column - b.at.column || a.tells[0]!.index - b.tells[0]!.index)
    .map(({ pointer, value, tells, at: { line } }) => ({
      rule: `web/${COPY_RULE[tells[0]!.kind]}`,
      scope: 'web',
      stage: 'source',
      message: copyTellMessage(tells, `"${pointer}" (${locale})`),
      file,
      line,
      symbol: pointer,
      snippet: value,
    }));
}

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
      units.push(errorUnit(id, errorText(err))); // a catalog nested too deep to walk
    }
  }
  return units.sort((a, b) => byCodePoint(a.unit, b.unit));
}
