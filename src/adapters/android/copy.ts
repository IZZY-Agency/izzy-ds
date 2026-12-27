// The copy rules on Android string resources (unslop; docs/plans/2026-11-01-unslop.md Task 2, Plan 6 Task 8 step 9).
// Every `<string>`, and every `<item>` of a `<plurals>` or `<string-array>`, of each file matching
// `platforms.android.translations` goes through copyTells. Units, one per file read:
// - android:source:copy:<file>: `fail` with one android/copy-emoji or android/copy-exclamation finding per string and
//   kind, `pass`, or `error` when the file can't be read or isn't well-formed XML.
// The pseudo-locale folders (`values-en-rXA`, `values-ar-rXB`) are never read: the build makes them (debug
// `isPseudoLocalesEnabled`), not the team. A string marked `translatable="false"` is skipped. Nothing here runs a tool,
// so it runs in every tier, the edit tier included. What the walk of the globs could not look at goes back beside the
// units: the source stage, whose own walk may have met the same folder, says it (source.ts).
import { XMLValidator } from 'fast-xml-parser';
import path from 'node:path';
import { COPY_RULE, copyTellMessage, copyTells } from '../../check/copy-tells.js';
import { gapsInScope } from '../../check/gaps.js';
import { linksInScope, sourceLinks, throughLink, type SourceLink } from '../../check/links.js';
import type { AdapterContext } from '../../core/adapter.js';
import { couldReach, neverEntered, takesFile, walkRepo, type RepoGap } from '../../core/glob.js';
import { isRepoPath, readTextSafe } from '../../core/safe-fs.js';
import type { CheckUnitResult, Finding } from '../../core/types.js';
import { lineAt, lineStartsOf } from './kotlin-text.js';
import type { AndroidOptions } from './options.js';
import { attrsOf, childrenOf, decodedTextOf, decodeXmlText, RES_TEXT_PARSER, startOf, tagOf, type XmlNode } from './res-xml.js';
import { canonicalLocale } from './tokens/matrix.js';

const PSEUDO = new Set(['en-XA', 'ar-XB']);
const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * The locale a `values…` folder names, as a canonical BCP 47 tag (`fr`, `fr-CA`, `fil`, `zh-Hant-TW`), or null when it
 * names none (`values`, `values-night`, `values-car`). Read as aapt2 reads it (AOSP `libs/androidfw/Locale.cpp`,
 * `LocaleValue::InitFromParts`): after MCC and MNC, a part `b+…` is a BCP 47 tag with `+` for `-`; otherwise a part of
 * two or three letters is the language, except `car` (the car UI mode), and a next part of `r` and two more
 * characters is its region.
 */
export function folderLocale(folder: string): string | null {
  const parts = folder.split('-').slice(1);
  let i = 0;
  while (i < parts.length && /^(?:mcc|mnc)\d+$/i.test(parts[i]!)) i++;
  const lang = parts[i];
  if (lang === undefined) return null;
  if (lang.startsWith('b+')) return lang.length > 2 ? canonicalLocale(lang.slice(2).replaceAll('+', '-')) : null;
  if (!/^[A-Za-z]{2,3}$/.test(lang) || lang === 'car') return null;
  const region = parts[i + 1];
  return canonicalLocale(region !== undefined && region.length === 3 && region.startsWith('r') ? `${lang}-${region.slice(1)}` : lang);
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

// Throws when the file is not one `resources` document element, or when a reference in it is undefined.
function stringsOf(src: string): Str[] {
  const top = (RES_TEXT_PARSER.parse(src) as XmlNode[]).filter((n) => {
    const tag = tagOf(n);
    if (tag !== undefined) return !tag.startsWith('?'); // the XML declaration
    return typeof n['#text'] !== 'string' || n['#text'].trim() !== '';
  });
  const root = top[0];
  if (top.length !== 1 || root === undefined || tagOf(root) !== 'resources') {
    throw new Error(`a resource file is one <resources> element; this one has ${top.map((n) => (tagOf(n) === undefined ? 'text' : `<${tagOf(n)}>`)).join(', ') || 'none'} at its top level`);
  }
  const out: Str[] = [];
  const translatable = (n: XmlNode) => decodeXmlText(attrsOf(n)['translatable'] ?? '') !== 'false';
  for (const node of childrenOf(root, 'resources')) {
    const tag = tagOf(node);
    if (tag === undefined) continue;
    if (!translatable(node)) continue;
    const name = decodeXmlText(attrsOf(node)['name'] ?? '');
    if (tag === 'string') out.push({ name, text: decodedTextOf(childrenOf(node, tag)), offset: startOf(node) });
    else if (tag === 'plurals' || tag === 'string-array') {
      for (const item of childrenOf(node, tag)) {
        if (tagOf(item) === 'item') out.push({ name, text: decodedTextOf(childrenOf(item, 'item')), offset: startOf(item) });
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

// The locale of a resource folder, and whether it is a pseudo-locale's, whose files are never read (see the header).
const localeOf = (dir: string) => folderLocale(path.posix.basename(dir));
const isPseudo = (dir: string) => PSEUDO.has(localeOf(dir) ?? '');

/** The copy units of the files in scope, and the gaps and links of the walk that found them (see the header). */
export async function copyUnits(ctx: AdapterContext<AndroidOptions>): Promise<{ units: CheckUnitResult[]; gaps: RepoGap[]; links: SourceLink[] }> {
  const globs = ctx.config.platforms.android?.translations ?? [];
  if (globs.length === 0) return { units: [], gaps: [], links: [] };
  const keep = (f: string) => !isPseudo(path.posix.dirname(f));
  const takes = (f: string) => takesFile(f, globs, [], keep);
  // a scoped run walks only for a changed name no path can hold, and for a file of its scope the globs take, or could match
  // below: that one may be a link or lie below one. A file of its scope that can't be read is that file's own error below
  const odd = ctx.scope.all ? [] : (ctx.rejected ?? []).filter(takes);
  const walks = ctx.scope.all || odd.length > 0 || ctx.scope.files.some((f) => takes(f) || couldReach(f, globs));
  const { files: found, links: matched, linkedFolders, gaps: met } = walks ? await walkRepo(ctx.root, globs, [], { keep, rejectsIn: isPseudo, linkedFolders: true }) : { files: [], links: [], linkedFolders: [], gaps: [] };
  const links = linksInScope(ctx.root, sourceLinks(matched, linkedFolders), ctx.scope, takes, odd);
  // the read below follows a link inside the repository, so a scoped run reads only what a whole run's walk could come to:
  // nothing at or below a link, which the link's own unit says, or in a folder the walk never enters
  const files = ctx.scope.all ? found : ctx.scope.files.filter((f) => isRepoPath(f) && takes(f) && !neverEntered(f) && !throughLink(ctx.root, f));
  const gaps = ctx.scope.all ? met : gapsInScope(ctx.root, met, { all: false, files: odd, components: [] }, takes);
  const configured = [ctx.config.sourceLocale, ...ctx.config.locales];
  const units: CheckUnitResult[] = [];
  for (const file of files) {
    const named = localeOf(path.posix.dirname(file));
    const locale = named === null ? ctx.config.sourceLocale : (configured.find((l) => canonicalLocale(l) === named) ?? named);
    const unit = `android:source:copy:${file}`;
    const error = (detail: string): CheckUnitResult => ({ unit, scope: 'android', stage: 'source', outcome: 'error', findings: [], detail });
    let src: string;
    try {
      src = (await readTextSafe(ctx.root, file)).replace(/\r\n?/g, '\n'); // as XML parsers see it (XML 1.0 §2.11), once for the parse and the lines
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
    let findings: Finding[];
    try {
      findings = findingsOf(file, locale, src);
    } catch (err) {
      units.push(error(`${file} can't be read as string resources (${errorText(err)}); none of its strings were read`));
      continue;
    }
    units.push({ unit, scope: 'android', stage: 'source', outcome: findings.length > 0 ? 'fail' : 'pass', findings });
  }
  return { units, gaps, links };
}
