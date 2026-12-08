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

export function parseXcstrings(text: string, file: string): Xcstrings {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    throw new CatalogError(file, `not valid JSON: ${(err as Error).message}`);
  }
  if (!isRecord(raw)) throw new CatalogError(file, 'is not a JSON object');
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

/**
 * The translation gaps of every key that may be translated, in every locale but the source one. The source locale
 * counts as translated: an extracted key is its own source value, and xcstringstool gives the source unit of a key
 * extracted with a value the state "new" (verified on Xcode 27.0). In another locale a missing localization is a gap,
 * every stringUnit under it must be "translated", a plural source needs `other` and a device source needs its keys.
 * `manual` keys are not exempt.
 */
export function untranslated(c: Xcstrings, locales: string[], sourceLocale: string): { key: string; locale: string; path: string }[] {
  const out: { key: string; locale: string; path: string }[] = [];
  for (const key of Object.keys(c.strings).sort()) {
    const entry = c.strings[key]!;
    if (entry.shouldTranslate === false) continue;
    const source = entry.localizations?.[sourceLocale];
    for (const locale of locales) {
      if (locale === sourceLocale) continue;
      const at = `localizations.${locale}`;
      const loc = entry.localizations?.[locale];
      if (loc === undefined) {
        out.push({ key, locale, path: at });
        continue;
      }
      const gaps: string[] = [];
      if (variations(source, 'plural') !== undefined && variations(loc, 'plural')?.other === undefined) gaps.push(`${at}.variations.plural.other`);
      for (const device of Object.keys(variations(source, 'device') ?? {})) {
        if (variations(loc, 'device')?.[device] === undefined) gaps.push(`${at}.variations.device.${device}`);
      }
      if (!unitGaps(loc, at, gaps) && gaps.length === 0) gaps.push(at);
      for (const p of gaps.sort()) out.push({ key, locale, path: p });
    }
  }
  return out;
}
