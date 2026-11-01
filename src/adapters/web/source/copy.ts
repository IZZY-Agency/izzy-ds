// The copy rules on the web catalogs (unslop; docs/plans/2026-11-01-unslop.md Task 2). Every UI string lives in a
// translation catalog (the i18n checks fail hard-coded ones), so every string of every real-locale catalog in
// `platforms.web.options.i18n.catalogs` goes through copyTells. Units, one per catalog that exists and is in scope:
// - web:source:copy:<catalog>: `fail` with one web/copy-emoji or web/copy-exclamation finding per tell, `pass`, or
//   `error` when the catalog can't be read or isn't valid JSON.
// The pseudo-locale catalog is never read: build generates it from the source catalog, and the pseudo-locale unit
// judges it. A locale whose catalog doesn't exist is skipped; the pseudo-locale unit reports a missing source catalog.
// Nothing here needs a build, so it runs in every tier, the edit tier included.
import path from 'node:path';
import { isMap, isScalar, isSeq, LineCounter, parseDocument } from 'yaml';
import { COPY_RULE, copyTellMessage, copyTells } from '../../../check/copy-tells.js';
import type { AdapterContext } from '../../../core/adapter.js';
import type { Config } from '../../../core/config.js';
import { isRepoPath, readTextSafe } from '../../../core/safe-fs.js';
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

interface Catalog { file: string; locale: string; keep: readonly string[] }

/**
 * Each real-locale catalog file once, as pseudoFiles lists them, normalised: every catalog path with `{locale}` replaced
 * by the source locale and each configured locale, inside packageDir. The pseudo-locale's file is left out, also when the
 * pseudo-locale is listed among the locales (BCP 47 tags compare case-insensitively): that conflict is the
 * pseudo-locale unit's to report.
 */
function catalogFiles(ctx: AdapterContext<WebOptions>): Catalog[] {
  const { catalogs } = ctx.options.i18n;
  const pseudo = pseudoLocaleOf(ctx.options, ctx.config);
  const pseudoPaths = new Set(catalogs.map((c) => inPackage(ctx.config, c.path.replaceAll('{locale}', pseudo))));
  const files = new Map<string, Catalog>();
  for (const catalog of catalogs) {
    for (const locale of [ctx.config.sourceLocale, ...ctx.config.locales]) {
      if (locale.toLowerCase() === pseudo.toLowerCase()) continue;
      const file = inPackage(ctx.config, catalog.path.replaceAll('{locale}', locale));
      if (!pseudoPaths.has(file) && !files.has(file)) files.set(file, { file, locale, keep: catalog.keep });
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
 * The 1-based line of each string in a catalog's text, by its JSON Pointer. yaml reads JSON as YAML 1.2 and keeps each
 * node's offset; a key given twice takes its last value's line, as JSON.parse takes the last value.
 */
function stringLines(text: string): Map<string, number> {
  const lineCounter = new LineCounter();
  // uniqueKeys off: its check compares each key with every key before it (6 s on a 20,000-key catalog), and JSON.parse
  // has already decided which value counts
  const doc = parseDocument(text, { lineCounter, uniqueKeys: false });
  const lines = new Map<string, number>();
  const visit = (node: unknown, pointer: string): void => {
    if (isMap(node)) {
      for (const pair of node.items) if (isScalar(pair.key)) visit(pair.value, `${pointer}/${token(String(pair.key.value))}`);
    } else if (isSeq(node)) {
      node.items.forEach((item, i) => visit(item, `${pointer}/${i}`));
    } else if (isScalar(node) && typeof node.value === 'string' && node.range) {
      lines.set(pointer, lineCounter.linePos(node.range[0]).line);
    }
  };
  visit(doc.contents, '');
  return lines;
}

function findingsOf({ file, locale, keep }: Catalog, text: string, json: unknown): Finding[] {
  const found = strings(json, keep).flatMap(([pointer, value]) => copyTells(value).map((tell) => ({ pointer, value, tell })));
  if (found.length === 0) return [];
  const lines = stringLines(text); // only for a catalog with something to report
  return found.map(({ pointer, value, tell }) => {
    const line = lines.get(pointer);
    return {
      rule: `web/${COPY_RULE[tell.kind]}`,
      scope: 'web',
      stage: 'source',
      message: copyTellMessage(tell, `"${pointer}" (${locale})`),
      file,
      ...(line === undefined ? {} : { line }),
      symbol: pointer,
      snippet: value,
    };
  });
}

/**
 * One unit per existing real-locale catalog in scope (see the header). A catalog path that isn't a repo path (the
 * options refuse `..` but not a control character) is never read: one `error` unit web:source:copy names them all.
 */
export async function copyUnits(ctx: AdapterContext<WebOptions>): Promise<CheckUnitResult[]> {
  const scoped = ctx.scope.all ? null : new Set(ctx.scope.files);
  const units: CheckUnitResult[] = [];
  const catalogs = catalogFiles(ctx);
  const unsafe = catalogs.filter((c) => !isRepoPath(c.file)).map((c) => JSON.stringify(c.file));
  if (unsafe.length > 0) {
    units.push(errorUnit('web:source:copy', `these catalog paths (${FIELD}) aren't repo-relative POSIX paths, so izzy-ds doesn't read them: ${unsafe.join(', ')}`));
  }
  for (const catalog of catalogs) {
    if (!isRepoPath(catalog.file) || (scoped !== null && !scoped.has(catalog.file))) continue;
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
