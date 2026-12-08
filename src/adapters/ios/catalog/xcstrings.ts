// String Catalog (.xcstrings) reading and comparison (Plan 5 Task 6). Pure: no IO. The format is the JSON Xcode and
// `xcstringstool` write (verified on Xcode 27.0): { sourceLanguage, strings: { <key>: entry }, version }.

export interface XcEntry {
  extractionState?: string;
  shouldTranslate?: boolean;
  localizations?: Record<string, unknown>;
}
export interface Xcstrings {
  sourceLanguage: string;
  version: string;
  strings: Record<string, XcEntry>;
}

export class CatalogError extends Error {
  override name = 'CatalogError';
  readonly file: string;
  constructor(file: string, message: string) {
    super(`${file}: ${message}`);
    this.file = file;
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

/** The deepest a catalog may nest. A real one is about a dozen levels deep (strings, key, localizations, locale,
 * substitutions, name, variations, plural, category, stringUnit, state); the bound keeps every recursive walk below
 * (comparison, translation check) far from the stack limit. */
export const MAX_CATALOG_DEPTH = 64;

function depthExceeds(root: unknown, max: number): boolean {
  const stack: [unknown, number][] = [[root, 1]];
  while (stack.length > 0) {
    const [v, d] = stack.pop()!;
    if (v === null || typeof v !== 'object') continue;
    if (d > max) return true;
    for (const child of Object.values(v)) stack.push([child, d + 1]);
  }
  return false;
}

/** BCP 47 tags are case-insensitive (RFC 5646 §2.1.1): `pt-br` and Xcode's `pt-BR` are the same locale. */
export const sameLocale = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** The catalog's sourceLanguage when it is not the configured source locale, else undefined. */
export function sourceLanguageMismatch(c: Xcstrings, sourceLocale: string): string | undefined {
  return sameLocale(c.sourceLanguage, sourceLocale) ? undefined : c.sourceLanguage;
}

export function parseXcstrings(text: string, file: string): Xcstrings {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    throw new CatalogError(file, `not valid JSON: ${(err as Error).message}`);
  }
  if (!isRecord(raw)) throw new CatalogError(file, 'is not a JSON object');
  if (depthExceeds(raw, MAX_CATALOG_DEPTH)) throw new CatalogError(file, `is nested deeper than ${MAX_CATALOG_DEPTH} levels`);
  if (typeof raw.sourceLanguage !== 'string') throw new CatalogError(file, 'has no sourceLanguage');
  if (!isRecord(raw.strings)) throw new CatalogError(file, 'has no strings object');
  const strings: Record<string, XcEntry> = {};
  for (const [key, entry] of Object.entries(raw.strings)) {
    if (!isRecord(entry)) throw new CatalogError(file, `string ${JSON.stringify(key)} is not an object`);
    if (entry.localizations !== undefined && !isRecord(entry.localizations)) {
      throw new CatalogError(file, `string ${JSON.stringify(key)} has localizations that are not an object`);
    }
    Object.defineProperty(strings, key, { value: entry as XcEntry, enumerable: true, writable: true, configurable: true });
  }
  return { sourceLanguage: raw.sourceLanguage, version: typeof raw.version === 'string' ? raw.version : '', strings };
}

function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (isRecord(v)) return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
  return JSON.stringify(v) ?? 'null';
}

/** The keys added, removed or changed between the committed catalog and its sync, sorted; key order and whitespace don't count. */
export function catalogDiff(committed: Xcstrings, synced: Xcstrings): string[] {
  const keys = new Set([...Object.keys(committed.strings), ...Object.keys(synced.strings)]);
  const has = (c: Xcstrings, k: string) => Object.hasOwn(c.strings, k);
  return [...keys]
    .filter((k) => !has(committed, k) || !has(synced, k) || canonical(committed.strings[k]) !== canonical(synced.strings[k]))
    .sort();
}

export function staleKeys(c: Xcstrings): string[] {
  return Object.keys(c.strings).filter((k) => c.strings[k]!.extractionState === 'stale').sort();
}

/** Every stringUnit under `node` whose state isn't "translated", by JSON path; and whether any stringUnit was found. */
function unitGaps(node: unknown, at: string, gaps: string[]): boolean {
  if (!isRecord(node)) return false;
  let found = false;
  for (const [k, v] of Object.entries(node)) {
    if (k === 'stringUnit') {
      found = true;
      if (!isRecord(v) || v.state !== 'translated') gaps.push(`${at}.stringUnit`);
    } else if (isRecord(v)) {
      found = unitGaps(v, `${at}.${k}`, gaps) || found;
    }
  }
  return found;
}

function variations(loc: unknown, kind: 'plural' | 'device'): Record<string, unknown> | undefined {
  if (!isRecord(loc) || !isRecord(loc.variations)) return undefined;
  const v = loc.variations[kind];
  return isRecord(v) ? v : undefined;
}

/** Whether `node` holds a string of its own: a stringUnit, or variations that hold one. */
function hasUnit(node: Record<string, unknown>): boolean {
  if (node.stringUnit !== undefined) return true;
  if (!isRecord(node.variations)) return false;
  return Object.values(node.variations).some((kind) => isRecord(kind) && Object.values(kind).some((b) => isRecord(b) && hasUnit(b)));
}

/**
 * Walks the source node and the target node at the same path and names every branch the target lacks: a plural source
 * needs the target's `other` (the one category every language has), a device source needs each of its devices, a
 * substitution needs its namesake, and a node that is a plain string in the source needs a string in the target.
 */
function requiredGaps(src: unknown, tgt: Record<string, unknown>, at: string, gaps: string[]): void {
  const s = isRecord(src) ? src : {};
  const plural = variations(s, 'plural');
  const device = variations(s, 'device');
  if (plural !== undefined) {
    const other = variations(tgt, 'plural')?.other;
    if (isRecord(other)) requiredGaps(plural.other, other, `${at}.variations.plural.other`, gaps);
    else gaps.push(`${at}.variations.plural.other`);
  }
  if (device !== undefined) {
    for (const d of Object.keys(device)) {
      const b = variations(tgt, 'device')?.[d];
      if (isRecord(b)) requiredGaps(device[d], b, `${at}.variations.device.${d}`, gaps);
      else gaps.push(`${at}.variations.device.${d}`);
    }
  }
  if (plural === undefined && device === undefined && !hasUnit(tgt)) gaps.push(at);
  if (isRecord(s.substitutions)) {
    for (const [name, sub] of Object.entries(s.substitutions)) {
      const t = isRecord(tgt.substitutions) ? tgt.substitutions[name] : undefined;
      if (isRecord(t)) requiredGaps(sub, t, `${at}.substitutions.${name}`, gaps);
      else gaps.push(`${at}.substitutions.${name}`);
    }
  }
}

const localization = (entry: XcEntry, locale: string): unknown => {
  const found = Object.keys(entry.localizations ?? {}).find((k) => sameLocale(k, locale));
  return found === undefined ? undefined : entry.localizations![found];
};

/**
 * The translation gaps of every key that may be translated, in every locale but the source one. The source locale
 * counts as translated: an extracted key is its own source value, and xcstringstool gives the source unit of a key
 * extracted with a value the state "new" (verified on Xcode 27.0). In another locale a missing localization is a gap,
 * every stringUnit under it must be "translated", and every branch the source has (plural, device, substitution, at
 * any depth) must be there; see requiredGaps. Locales match case-insensitively and are named as configured. `manual`
 * keys are not exempt. The caller checks sourceLanguageMismatch first.
 */
export function untranslated(c: Xcstrings, locales: string[], sourceLocale: string): { key: string; locale: string; path: string }[] {
  const out: { key: string; locale: string; path: string }[] = [];
  for (const key of Object.keys(c.strings).sort()) {
    const entry = c.strings[key]!;
    if (entry.shouldTranslate === false) continue;
    const source = localization(entry, sourceLocale);
    for (const locale of locales) {
      if (sameLocale(locale, sourceLocale)) continue;
      const at = `localizations.${locale}`;
      const loc = localization(entry, locale);
      if (!isRecord(loc)) {
        out.push({ key, locale, path: at });
        continue;
      }
      const gaps: string[] = [];
      requiredGaps(source, loc, at, gaps);
      unitGaps(loc, at, gaps);
      for (const p of [...new Set(gaps)].sort()) out.push({ key, locale, path: p });
    }
  }
  return out;
}
