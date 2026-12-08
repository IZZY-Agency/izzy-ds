// The copy rules on Android string resources (unslop; docs/plans/2026-11-01-unslop.md Task 2, Plan 6 Task 8 step 9).
// Every `<string>`, and every `<item>` of a `<plurals>` or `<string-array>`, of each file matching
// `platforms.android.translations` goes through copyTells. Units, one per file read:
// - android:source:copy:<file>: `fail` with one android/copy-emoji or android/copy-exclamation finding per string and
//   kind, `pass`, or `error` when the file can't be read or isn't well-formed XML.
// The pseudo-locale folders (`values-en-rXA`, `values-ar-rXB`) are never read: the build makes them (debug
// `isPseudoLocalesEnabled`), not the team. A string marked `translatable="false"` is skipped. Nothing here runs a tool,
// so it runs in every tier, the edit tier included.
import { XMLValidator } from 'fast-xml-parser';
import path from 'node:path';
import { COPY_RULE, copyTellMessage, copyTells } from '../../check/copy-tells.js';
import type { AdapterContext } from '../../core/adapter.js';
import { expandRepoGlobs } from '../../core/glob.js';
import { isRepoPath, readTextSafe } from '../../core/safe-fs.js';
import type { CheckUnitResult, Finding } from '../../core/types.js';
import { lineAt, lineStartsOf } from './kotlin-text.js';
import type { AndroidOptions } from './options.js';
import { attrsOf, childrenOf, deepTextOf, RES_PARSER, startOf, tagOf, type XmlNode } from './res-xml.js';
import { androidQualifier } from './tokens/matrix.js';

const PSEUDO = new Set(['en-rXA', 'ar-rXB']);
const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * The language and region qualifiers of a `values…` folder, as Android writes them (`fr`, `fr-rCA`, `b+zh+Hant+TW`), or
 * null when it has none (`values`, `values-night`, `values-sw600dp`). Android orders qualifiers with MCC and MNC first,
 * then the language; the legacy form is a two-letter language with an optional `r` + two-letter region, which is the
 * form androidQualifier writes for such a tag.
 */
export function localeQualifier(folder: string): string | null {
  const parts = folder.split('-').slice(1);
  let i = 0;
  while (i < parts.length && /^(?:mcc|mnc)\d+$/.test(parts[i]!)) i++;
  const lang = parts[i];
  if (lang === undefined) return null;
  if (lang.startsWith('b+')) return lang;
  if (!/^[a-z]{2}$/.test(lang)) return null;
  const region = parts[i + 1];
  return region !== undefined && /^r[A-Z]{2}$/.test(region) ? `${lang}-${region}` : lang;
}

/** Android's string-resource escapes, decoded: `\'`, `\"`, `\\`, `\n`, `\t`, `\uXXXX`, `\@`, `\?`. */
export function decodeAndroidString(raw: string): string {
  return raw.replace(/\\(u[0-9a-fA-F]{4}|.)/gsu, (whole, e: string) => {
    if (e.length === 5) return String.fromCharCode(parseInt(e.slice(1), 16));
    if (e === 'n') return '\n';
    if (e === 't') return '\t';
    if (e === "'" || e === '"' || e === '\\' || e === '@' || e === '?') return e;
    return whole; // not an Android escape: kept as written
  });
}

interface Str { name: string; text: string; offset: number }

function stringsOf(src: string): Str[] {
  const root = (RES_PARSER.parse(src) as XmlNode[]).find((n) => tagOf(n) === 'resources');
  const out: Str[] = [];
  const translatable = (n: XmlNode) => attrsOf(n)['translatable'] !== 'false';
  for (const node of root === undefined ? [] : childrenOf(root, 'resources')) {
    const tag = tagOf(node);
    if (!translatable(node)) continue;
    const name = attrsOf(node)['name'] ?? '';
    if (tag === 'string') out.push({ name, text: deepTextOf(childrenOf(node, tag)), offset: startOf(node) });
    else if (tag === 'plurals' || tag === 'string-array') {
      for (const item of childrenOf(node, tag)) {
        if (tagOf(item) === 'item') out.push({ name, text: deepTextOf(childrenOf(item, 'item')), offset: startOf(item) });
      }
    }
  }
  return out;
}

function findingsOf(file: string, locale: string, src: string): Finding[] {
  const starts = lineStartsOf(src);
  const findings: Finding[] = [];
  for (const s of stringsOf(src)) {
    const value = decodeAndroidString(s.text);
    const tells = copyTells(value);
    for (const kind of ['emoji', 'exclamation'] as const) {
      const ofKind = tells.filter((t) => t.kind === kind);
      if (ofKind.length === 0) continue;
      findings.push({
        rule: `android/${COPY_RULE[kind]}`,
        scope: 'android',
        stage: 'source',
        message: copyTellMessage(ofKind, `"${s.name}" (${locale})`),
        file,
        line: lineAt(starts, s.offset),
        symbol: s.name,
        snippet: value,
      });
    }
  }
  return findings;
}

/** The copy units of the files in scope (see the header). */
export async function copyUnits(ctx: AdapterContext<AndroidOptions>): Promise<CheckUnitResult[]> {
  const globs = ctx.config.platforms.android?.translations ?? [];
  if (globs.length === 0) return [];
  const files = ctx.scope.all
    ? await expandRepoGlobs(ctx.root, globs)
    : ctx.scope.files.filter((f) => isRepoPath(f) && globs.some((g) => path.posix.matchesGlob(f, g)));
  const configured = [ctx.config.sourceLocale, ...ctx.config.locales];
  const units: CheckUnitResult[] = [];
  for (const file of files) {
    const qualifier = localeQualifier(path.posix.basename(path.posix.dirname(file)));
    if (qualifier !== null && PSEUDO.has(qualifier)) continue;
    const locale = qualifier === null ? ctx.config.sourceLocale : (configured.find((l) => androidQualifier(l) === qualifier) ?? qualifier);
    const unit = `android:source:copy:${file}`;
    const error = (detail: string): CheckUnitResult => ({ unit, scope: 'android', stage: 'source', outcome: 'error', findings: [], detail });
    let src: string;
    try {
      src = await readTextSafe(ctx.root, file);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue; // a scoped run may name a deleted file
      units.push(error(errorText(err)));
      continue;
    }
    const valid = XMLValidator.validate(src);
    if (valid !== true) {
      units.push(error(`${file}:${valid.err.line} is not well-formed XML (${valid.err.msg}); none of its strings were read`));
      continue;
    }
    const findings = findingsOf(file, locale, src);
    units.push({ unit, scope: 'android', stage: 'source', outcome: findings.length > 0 ? 'fail' : 'pass', findings });
  }
  return units;
}
