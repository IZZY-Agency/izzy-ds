// The copy rules on the String Catalogs (unslop, docs/plans/2026-11-01-unslop.md Task 2; Plan 5 Task 5). One unit per
// committed `.xcstrings` file that matches `platforms.ios.translations`, the files the catalog gate reads:
// `ios:source:copy:<catalog>`, `fail` with one ios/copy-emoji or ios/copy-exclamation finding per string and kind,
// `pass`, or `error` when the catalog can't be read or parseXcstrings refuses it. Every string is read: each
// `stringUnit.value` of every locale, plural, device and substitution variations included; in the source locale a key
// with no unit is its own value. A key with `shouldTranslate: false` is skipped. Lines come from the catalog's text
// through the same JSON locator the web copy rules use. Nothing here needs a build, so it runs in every tier.
import { gapsInScope } from '../../../check/gaps.js';
import { COPY_RULE, copyTellMessage, copyTells } from '../../../check/copy-tells.js';
import { locate, positions, type Located } from '../../../check/json-locate.js';
import type { WalkRules } from '../../../check/left-out.js';
import type { SourceLink } from '../../../check/links.js';
import type { AdapterContext } from '../../../core/adapter.js';
import { repoPaths, type RepoGap } from '../../../core/glob.js';
import { readBytesCapped } from '../../../core/safe-fs.js';
import type { CheckUnitResult, Finding } from '../../../core/types.js';
import { catalogFiles, isCatalog } from '../catalog/gate.js';
import { CatalogError, parseXcstrings, sameLocale } from '../catalog/xcstrings.js';
import type { IosOptions } from '../options.js';

const MAX_CATALOG_BYTES = 64 * 1024 * 1024;
const copyUnit = (catalog: string) => `ios:source:copy:${catalog}`;
const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const member = (place: Located | undefined, key: string): Located | undefined => (place?.kind === 'object' ? place.members.get(key) : undefined);

interface CatalogString { key: string; locale: string; value: string; at: number }

/** Every `stringUnit.value` under `node` (a locale's entry), with where it starts; iterative, in key order. */
function unitValues(node: unknown, place: Located | undefined, push: (value: string, at: number) => void, invalid: () => never): void {
  const stack: [unknown, Located | undefined][] = [[node, place]];
  while (stack.length > 0) {
    const [v, p] = stack.pop()!;
    if (!isRecord(v)) continue;
    const entries = Object.entries(v);
    for (let i = entries.length - 1; i >= 0; i--) {
      const [k, child] = entries[i]!;
      const childPlace = member(p, k);
      if (k === 'stringUnit') {
        // a unit always holds a string `value` (V15, W11: every unit Xcode 27.0 and `xcstringstool sync` wrote does);
        // one without is malformed, never skipped and never replaced by the key
        if (!isRecord(child) || typeof child.value !== 'string') invalid();
        const valuePlace = member(childPlace, 'value');
        if (valuePlace?.kind !== 'string') throw new Error('the catalog\'s text and its parse disagree at a stringUnit value');
        push(child.value, valuePlace.at);
      } else stack.push([child, childPlace]);
    }
  }
}

/** The strings of a parsed catalog (see the header), in key order. */
function catalogStrings(text: string, rel: string): CatalogString[] {
  const doc = parseXcstrings(text, rel);
  const tree = locate(text);
  const stringsPlace = member(tree, 'strings');
  const out: CatalogString[] = [];
  for (const [key, entry] of Object.entries(doc.strings)) {
    if (entry.shouldTranslate === false) continue;
    const entryPlace = member(stringsPlace, key);
    if (entryPlace === undefined) throw new CatalogError(rel, `the text has no entry for ${JSON.stringify(key)}`);
    const locs = entry.localizations ?? {};
    let sourceHasUnit = false;
    for (const [locale, node] of Object.entries(locs)) {
      const before = out.length;
      unitValues(node, member(member(entryPlace, 'localizations'), locale), (value, at) => out.push({ key, locale, value, at }), () => {
        throw new CatalogError(rel, `${JSON.stringify(key)} (${locale}) has a stringUnit without a string value, so its text can't be checked`);
      });
      if (sameLocale(locale, doc.sourceLanguage) && out.length > before) sourceHasUnit = true;
    }
    // an extracted key with no source unit is its own value, at the key itself (V16), not at its entry's brace
    if (!sourceHasUnit) out.push({ key, locale: doc.sourceLanguage, value: key, at: stringsPlace?.kind === 'object' ? stringsPlace.keys.get(key) ?? entryPlace.at : entryPlace.at });
  }
  return out;
}

/** A catalog's copy findings, in text order. */
export function catalogCopyFindings(text: string, rel: string): Finding[] {
  const at = positions(text);
  const out: { line: number; column: number; f: Finding }[] = [];
  for (const s of catalogStrings(text, rel)) {
    const tells = copyTells(s.value);
    for (const kind of ['emoji', 'exclamation'] as const) {
      const ofKind = tells.filter((t) => t.kind === kind);
      if (ofKind.length === 0) continue;
      const { line, column } = at(s.at);
      out.push({
        line, column,
        f: {
          rule: `ios/${COPY_RULE[kind]}`, scope: 'ios', stage: 'source', message: copyTellMessage(ofKind, `"${s.key}" (${s.locale})`),
          file: rel, line, symbol: s.key, snippet: s.value,
        },
      });
    }
  }
  return out.sort((a, b) => a.line - b.line || a.column - b.column).map((o) => o.f);
}

/** The links of one of the stage's two walks, whatever the scope, and whether that walk takes a file of this path. */
export interface LinkWalk {
  links: SourceLink[];
  takes: (file: string) => boolean;
}

/** How the walk below judges a path. */
export function catalogRules(ctx: AdapterContext<IosOptions>): WalkRules {
  const globs = ctx.config.platforms.ios?.translations ?? [];
  return {
    globs,
    takes: (f) => repoPaths(ctx.root, ctx.run).takes(f, globs, [], isCatalog),
    why: (f) =>
      !f.endsWith('.xcstrings') ? 'it is no String Catalog (.xcstrings)'
      : f.split('/').includes('.izzy-ds') ? 'it lies in a folder named .izzy-ds, which the catalog checks skip'
      : undefined,
  };
}

/** The walk of `platforms.ios.translations`, whatever the scope. */
export async function iosCatalogs(ctx: AdapterContext<IosOptions>): Promise<{ files: string[]; gaps: RepoGap[] } & LinkWalk> {
  const { globs, takes } = catalogRules(ctx);
  return { ...(await catalogFiles(ctx.root, [...globs], ctx.run)), takes };
}

/**
 * The copy units (see the header): every matching catalog in a full run, the matching ones in `scope.files` otherwise. And
 * of the walk, the gaps this run answers for and every link, which the stage gives their units.
 */
export async function iosCopyUnits(ctx: AdapterContext<IosOptions>): Promise<{ units: CheckUnitResult[]; gaps: RepoGap[] } & LinkWalk> {
  const { files: all, gaps, links, takes } = await iosCatalogs(ctx);
  const catalogs = ctx.scope.all ? all : repoPaths(ctx.root, ctx.run).named(all, ctx.scope.files); // V06: one file, either Unicode form
  const units: CheckUnitResult[] = [];
  for (const rel of catalogs) {
    try {
      const { bytes, tooLarge } = await readBytesCapped(ctx.root, rel, MAX_CATALOG_BYTES);
      if (tooLarge) throw new CatalogError(rel, `is larger than ${MAX_CATALOG_BYTES / 1024 / 1024} MiB`);
      const findings = catalogCopyFindings(new TextDecoder('utf-8', { fatal: true }).decode(bytes), rel);
      units.push({ unit: copyUnit(rel), scope: 'ios', stage: 'source', outcome: findings.length > 0 ? 'fail' : 'pass', findings });
    } catch (err) {
      const detail = err instanceof CatalogError ? err.message : `${rel}: ${(err as Error).message}`;
      units.push({ unit: copyUnit(rel), scope: 'ios', stage: 'source', outcome: 'error', findings: [], detail });
    }
  }
  return { units, gaps: gapsInScope(ctx.root, gaps, ctx.scope, takes, ctx.rejected), links, takes };
}
