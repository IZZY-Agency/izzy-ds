// Inline suppression markers (Plan 6 Task 6). Neither detekt nor Lint can ignore inline suppressions, so the
// adapter reports every marker itself.
import type { Finding } from '../../core/types.js';
import { lineAt, lineStartsOf, splitKotlin } from './kotlin-text.js';
import type { M3Mapping } from './m3-roles.js';
import type { AndroidOptions } from './options.js';

// The 43 RuleName values of compose-rules 0.6.8's ComposeRuleSetProvider (a superset of 0.4.28's 32 issue ids),
// read from detekt-0.6.8-sources.jar on 2026-10-27.
export const COMPOSE_RULES_IDS: readonly string[] = [
  'ComposableAnnotationNaming', 'ComposableNaming', 'ComposableNestingDepth', 'ComposableParamOrder',
  'CompositionLocalAllowlist', 'CompositionLocalNaming', 'ConditionHoist', 'ContentEmitterReturningValues',
  'ContentSlotReused', 'ContentTrailingLambda', 'DefaultsVisibility', 'InvalidReadOnlyComposable',
  'LambdaParameterEventTrailing', 'LambdaParameterInRestartableEffect', 'Material2', 'MissingNonRestartableComposable',
  'MissingReadOnlyComposable', 'ModifierClickableOrder', 'ModifierComposed', 'ModifierMissing', 'ModifierNaming',
  'ModifierNotUsedAtRoot', 'ModifierReused', 'ModifierShouldBeForwardedToEveryBranch', 'ModifierWithoutDefault',
  'MultipleEmitters', 'MutableParams', 'MutableStateAutoboxing', 'MutableStateParam', 'ParameterNaming',
  'PreviewAnnotationNaming', 'PreviewNaming', 'PreviewPublic', 'RememberContentMissing', 'RememberMissing',
  'StaleRememberUpdatedStateInRemember', 'StateParam', 'UnnecessaryComposable', 'UnnecessaryLaunchedEffect',
  'UnstableCollections', 'VarsWithoutStateBacking', 'ViewModelForwarding', 'ViewModelInjection',
];

// The 24 issue ids of compose-lint-checks 1.6.1's ComposeLintsIssueRegistry.
export const COMPOSE_LINTS_IDS: readonly string[] = [
  'ComposeCompositionLocalGetter', 'ComposeCompositionLocalUsage', 'ComposeContentEmitterReturningValues',
  'ComposeItemKeyHashCode', 'ComposeM2Api', 'ComposeModifierComposed', 'ComposeModifierMissing',
  'ComposeModifierReused', 'ComposeModifierWithoutDefault', 'ComposeMultipleContentEmitters',
  'ComposeMutableParameters', 'ComposeNamingLowercase', 'ComposeNamingUppercase', 'ComposeNonRestartableComposable',
  'ComposeParameterOrder', 'ComposePreviewNaming', 'ComposePreviewPublic', 'ComposeReadOnlyComposable',
  'ComposeRedundantComposable', 'ComposeUnstableCollections', 'ComposeUnstableReceiver', 'ComposeViewModelForwarding',
  'ComposeViewModelInjection', 'SlotReused',
];

/**
 * What both detekt engines accept in `@Suppress` for the kit's rule set (detekt-api 1.23.8 internal/Suppressions.kt and
 * detekt-core 2.0.0-alpha.6 suppressors/Suppressions.kt, proven by detekt.real.test.ts): the rule set id, each rule id,
 * and `all` in exactly these three cases.
 */
const KIT_SUPPRESSION_IDS = ['IzzyDs', 'DsTokenUse', 'DsRawValue', 'DsHardcodedText', 'DsUnparsableSource', 'all', 'ALL', 'All'] as const;

export interface SuppressionIds {
  kotlin: string[];
  lint: string[];
}

export function suppressionIds(options: AndroidOptions): SuppressionIds {
  const kotlin: string[] = [...KIT_SUPPRESSION_IDS];
  if (options.composeRules) kotlin.push('Compose', ...COMPOSE_RULES_IDS);
  const lint = ['HardcodedText', 'AndroidLintHardcodedText', 'all'];
  if (options.composeLints) lint.push(...COMPOSE_LINTS_IDS);
  return { kotlin, lint };
}

/**
 * Strips only the qualifiers we know: every `detekt:`/`detekt.` in any case and anywhere, as both engines remove them
 * before comparing (DETEKT_QUALIFIER), then an optional rule-set prefix (`IzzyDs`, `Compose`, `compose-rules`) with `:`
 * or `.`. What remains must be a known id as a whole, so `ktlint:standard:all`, `com.acme.DsRawValue`,
 * `sonar:Material2` and `lint:HardcodedText` are refused.
 */
const DETEKT_QUALIFIER = /detekt[.:]/gi;
const QUALIFIED = /^(?:(?:IzzyDs|Compose|compose-rules)[:.])?(.+)$/;
// Only the kit's own rule set: what decides the answer for a file its engine's list lacks (G02 of PR #123).
const KIT_QUALIFIED = /^(?:IzzyDs[:.])?(.+)$/;
const stripDetekt = (raw: string): string => raw.replace(DETEKT_QUALIFIER, '');
/**
 * A `@Suppress` argument as both engines compare it: `detekt[.:]` removed, then every `"` (detekt-api 1.23.8
 * internal/Suppressions.kt, detekt-core 2.0.0-alpha.6 suppressors/Suppressions.kt), so `"""Ds"RawValue"""` is
 * `DsRawValue` and `"""detekt"."DsRawValue"""` keeps its prefix (proven by detekt.real.test.ts, G03 of PR #123).
 */
const kotlinArg = (raw: string): string => stripDetekt(raw).replaceAll('"', '');

// XML and Kotlin markers share one id set (kotlin + lint): Lint honours @Suppress, and tools:ignore / @SuppressLint
// can carry detekt-style ids, so an id counts wherever it is written.
function matching(rawIds: string[], ids: SuppressionIds, normal: (raw: string) => string = stripDetekt, qualified: RegExp = QUALIFIED): string[] {
  const known = new Set([...ids.kotlin, ...ids.lint]);
  const hits: string[] = [];
  for (const raw of rawIds) {
    const id = qualified.exec(normal(raw.trim()))?.[1];
    if (id !== undefined && known.has(id) && !hits.includes(id)) hits.push(id);
  }
  return hits;
}

function finding(file: string, line: number, marker: string, hits: string[], reason: string | undefined): Finding {
  return {
    rule: 'android/inline-suppression',
    scope: 'android',
    stage: 'source',
    file,
    line,
    message: `${marker} suppresses ${hits.join(', ')}`,
    snippet: marker,
    suppression: reason === undefined ? { marker } : { marker, reason },
  };
}

const KT_REASON = /^\/\/\s*izzy-ds:[ \t]*(.*)$/;
const XML_REASON = /^<!--\s*izzy-ds:\s*([\s\S]*?)\s*-->$/;
const clean = (reason: string | undefined): string | undefined => {
  const r = reason?.trim();
  return r ? r : undefined;
};

// The suppression annotations, plain or fully qualified; any other annotation is not a marker.
const SUPPRESS_ANNOTATIONS = new Set([
  'Suppress', 'kotlin.Suppress', 'SuppressWarnings', 'java.lang.SuppressWarnings', 'SuppressLint', 'android.annotation.SuppressLint',
]);
// A use-site target may have Kotlin trivia (spaces, newlines, comments: blank in masked code) on either side of its
// colon; both engines honour `@file: /* why */ Suppress(…)` as `@file:Suppress(…)` (G04 of PR #123).
const USE_SITE = /@(?:(file|field|property|get|set|receiver|param|setparam|delegate|all)\s*:\s*)?/y;
const ANNOTATION_NAME = /[A-Za-z_][A-Za-z0-9_]*(?:\s*\.\s*[A-Za-z_][A-Za-z0-9_]*)*/y;

/** The offset just past the bracket that closes the one at `open`, in masked code. */
function closing(code: string, open: number, o: string, c: string): number {
  let depth = 0;
  for (let k = open; k < code.length; k++) {
    if (code[k] === o) depth++;
    else if (code[k] === c && --depth === 0) return k + 1;
  }
  return code.length;
}

/** String literal contents between `from` and `to`: delimiters are read from masked code, contents from `src`. */
function stringArgs(src: string, code: string, from: number, to: number): string[] {
  const out: string[] = [];
  const literal = /"""[^"]*"""|"[^"\n]*"/g;
  for (const m of code.slice(from, to).matchAll(literal)) {
    const q = m[0].startsWith('"""') ? 3 : 1;
    const at = from + m.index;
    out.push(src.slice(at + q, at + m[0].length - q));
  }
  return out;
}

/**
 * One annotation at `at` in masked code: its name, string arguments and end. Ids are read from string literals only,
 * so a quoted word in a comment inside the parentheses is not an argument.
 */
function annotationAt(src: string, code: string, at: number): { name: string; args: string[]; end: number } | undefined {
  ANNOTATION_NAME.lastIndex = at;
  const n = ANNOTATION_NAME.exec(code);
  if (!n) return undefined;
  let k = at + n[0].length;
  const name = n[0].replace(/\s+/g, '');
  let p = k;
  while (p < code.length && /\s/.test(code[p]!)) p++;
  if (code[p] !== '(') return { name, args: [], end: k };
  k = closing(code, p, '(', ')');
  return { name, args: stringArgs(src, code, p + 1, k - 1), end: k };
}

/** Every annotation (or `@use-site:[…]` group) in masked `code`: where it is, whether it targets the file, and the string arguments of its suppression annotations. */
function suppressAnnotations(src: string, code: string): { at: number; end: number; fileLevel: boolean; args: string[] }[] {
  const out: { at: number; end: number; fileLevel: boolean; args: string[] }[] = [];
  for (let at = code.indexOf('@'); at !== -1; at = code.indexOf('@', at + 1)) {
    USE_SITE.lastIndex = at;
    const head = USE_SITE.exec(code)!;
    let k = at + head[0].length;
    const parts: { name: string; args: string[] }[] = [];
    let end: number;
    if (code[k] === '[') {
      // grouped: @file:[Suppress("…") SuppressLint("…")]
      end = closing(code, k, '[', ']');
      k++;
      while (k < end - 1) {
        if (/\s/.test(code[k]!)) {
          k++;
          continue;
        }
        const a = annotationAt(src, code, k);
        if (!a) break;
        parts.push(a);
        k = a.end;
      }
    } else {
      const a = annotationAt(src, code, k);
      if (!a) continue;
      parts.push(a);
      end = a.end;
    }
    const args = parts.filter((p) => SUPPRESS_ANNOTATIONS.has(p.name)).flatMap((p) => p.args);
    out.push({ at, end, fileLevel: head[1] === 'file', args });
  }
  return out;
}

/**
 * The kit ids that file-level suppressions in this Kotlin source name (`@file:Suppress("all")`, `@file:Suppress("IzzyDs")`,
 * …): the engine then keeps those kit rules off the whole file, so the file is missing from its analysed-files list for a
 * reason the stage can show. Empty when no file-level suppression names the kit.
 * Only the kit's own qualifier counts here (`IzzyDs.` or `IzzyDs:`, after the `detekt` prefixes go): it decides the
 * answer for a file the list lacks, so `Compose.DsRawValue` is not the kit (G02 of PR #123); markers keep the wider match.
 */
export function kitFileSuppressions(src: string): string[] {
  const { code } = splitKotlin(src);
  const kit = { kotlin: [...KIT_SUPPRESSION_IDS], lint: [] };
  return [...new Set(suppressAnnotations(src, code).filter((m) => m.fileLevel).flatMap((m) => matching(m.args, kit, kotlinArg, KIT_QUALIFIED)))];
}

export function findKotlinSuppressions(file: string, src: string, ids: SuppressionIds): Finding[] {
  const { code, comments } = splitKotlin(src);
  const starts = lineStartsOf(src);
  const lineOf = (offset: number): number => lineAt(starts, offset);
  // izzy-ds reasons by line, from a line comment that is the reason itself
  const codeLines = code.split('\n');
  const reasonByLine = new Map<number, string>();
  for (const c of comments) {
    if (!c.text.startsWith('//')) continue;
    const m = KT_REASON.exec(c.text);
    if (m) reasonByLine.set(c.line, m[1]!);
  }
  // Ruling: a reason is a comment line alone directly above the marker's first line. A trailing comment, on the
  // marker's line or on the closing line of a multiline annotation, gives none.
  const reasonFor = (line: number): string | undefined =>
    (codeLines[line - 2] ?? '').trim() === '' ? clean(reasonByLine.get(line - 1)) : undefined;

  const found: { line: number; finding: Finding }[] = [];

  for (const m of suppressAnnotations(src, code)) {
    const hits = matching(m.args, ids, kotlinArg);
    if (hits.length === 0) continue;
    const line = lineOf(m.at);
    found.push({ line, finding: finding(file, line, src.slice(m.at, m.end), hits, reasonFor(line)) });
  }

  for (const c of comments) {
    // a trailing `// …` after the ids is not part of the marker
    const m = /^(\/\/\s*noinspection\s+([^\n]*?))\s*(?:\/\/.*)?$/.exec(c.text);
    if (!m) continue;
    const hits = matching(m[2]!.split(/[,\s]+/).filter(Boolean), ids);
    if (hits.length === 0) continue;
    const marker = m[1]!;
    found.push({ line: c.line, finding: finding(file, c.line, marker, hits, reasonFor(c.line)) });
  }

  return found.sort((a, b) => a.line - b.line).map((f) => f.finding);
}

const TOOLS_NS ='http://schemas.android.com/tools';

type XmlToken =
  | { kind: 'comment'; start: number; end: number; body: string }
  | { kind: 'open'; start: number; end: number; selfClosing: boolean; attrs: { name: string; start: number; end: number; value: string }[] }
  | { kind: 'close'; start: number; end: number };

/**
 * A small XML tokenizer: comments, start and end tags with their attributes and offsets. CDATA, processing
 * instructions, declarations and text are skipped, so nothing inside them is read as markup.
 */
function xmlTokens(src: string): XmlToken[] {
  const tokens: XmlToken[] = [];
  const n = src.length;
  let i = 0;
  const skipTo = (needle: string, from: number): number => {
    const k = src.indexOf(needle, from);
    return k === -1 ? n : k + needle.length;
  };
  while (i < n) {
    const lt = src.indexOf('<', i);
    if (lt === -1) break;
    if (src.startsWith('<!--', lt)) {
      const end = skipTo('-->', lt + 4);
      tokens.push({ kind: 'comment', start: lt, end, body: src.slice(lt + 4, Math.max(lt + 4, end - 3)) });
      i = end;
    } else if (src.startsWith('<![CDATA[', lt)) i = skipTo(']]>', lt + 9);
    else if (src.startsWith('<?', lt)) i = skipTo('?>', lt + 2);
    else if (src.startsWith('<!', lt)) {
      // <!DOCTYPE …>, with an optional [internal subset]
      let k = lt + 2;
      let depth = 0;
      for (; k < n; k++) {
        const c = src[k];
        if (c === '"' || c === "'") k = src.indexOf(c, k + 1) === -1 ? n : src.indexOf(c, k + 1);
        else if (c === '[') depth++;
        else if (c === ']') depth--;
        else if (c === '>' && depth <= 0) break;
      }
      i = k + 1;
    } else if (src[lt + 1] === '/') {
      const end = skipTo('>', lt + 2);
      tokens.push({ kind: 'close', start: lt, end });
      i = end;
    } else {
      const name = /[^\s/>]+/y;
      name.lastIndex = lt + 1;
      if (!name.exec(src)) {
        i = lt + 1;
        continue;
      }
      let k = name.lastIndex;
      const attrs: { name: string; start: number; end: number; value: string }[] = [];
      const attr = /\s*([^\s=/>"']+)\s*=\s*(?:"([^"]*)"|'([^']*)')/y;
      for (;;) {
        attr.lastIndex = k;
        const a = attr.exec(src);
        if (!a) break;
        const start = a.index + a[0].length - a[0].trimStart().length;
        attrs.push({ name: a[1]!, start, end: attr.lastIndex, value: a[2] ?? a[3]! });
        k = attr.lastIndex;
      }
      const close = /\s*(\/?)>/y;
      close.lastIndex = k;
      const c = close.exec(src);
      const end = c ? close.lastIndex : skipTo('>', k);
      tokens.push({ kind: 'open', start: lt, end, selfClosing: c?.[1] === '/', attrs });
      i = end;
    }
  }
  return tokens;
}

export function findXmlSuppressions(file: string, src: string, ids: SuppressionIds): Finding[] {
  const starts = lineStartsOf(src);
  const lineOf = (offset: number): number => lineAt(starts, offset);
  const tokens = xmlTokens(src);

  // Ruling: a reason is a comment node alone on the line directly above the marker (for an attribute: above its
  // element's start tag, since no comment can stand between attributes). A comment on the same line gives none.
  const reasonByLine = new Map<number, string>();
  for (const t of tokens) {
    if (t.kind !== 'comment') continue;
    const line = lineOf(t.start);
    if (lineOf(t.end - 1) !== line) continue;
    const text = src.slice(starts[line - 1]!, starts[line] ?? src.length).trim();
    const m = XML_REASON.exec(text);
    if (m && text === src.slice(t.start, t.end)) reasonByLine.set(line, m[1]!);
  }
  const reasonFor = (line: number): string | undefined => clean(reasonByLine.get(line - 1));

  const found: { index: number; finding: Finding }[] = [];
  // namespace scopes: a prefix bound to the tools URI; an unbound `tools` prefix is read as the tools namespace
  const scopes: Map<string, string>[] = [new Map()];
  const isTools = (prefix: string): boolean => {
    for (let s = scopes.length - 1; s >= 0; s--) {
      const uri = scopes[s]!.get(prefix);
      if (uri !== undefined) return uri === TOOLS_NS;
    }
    return prefix === 'tools';
  };
  for (const t of tokens) {
    if (t.kind === 'close') {
      if (scopes.length > 1) scopes.pop();
      continue;
    }
    if (t.kind === 'comment') {
      const m = /^\s*suppress\s+([\s\S]*)$/.exec(t.body);
      if (!m) continue;
      const hits = matching(m[1]!.split(/[,\s]+/).filter(Boolean), ids);
      if (hits.length === 0) continue;
      const line = lineOf(t.start);
      found.push({ index: t.start, finding: finding(file, line, src.slice(t.start, t.end), hits, reasonFor(line)) });
      continue;
    }
    const scope = new Map<string, string>();
    for (const a of t.attrs) {
      const ns = /^xmlns:(.+)$/.exec(a.name);
      if (ns) scope.set(ns[1]!, a.value);
    }
    scopes.push(scope);
    const elementLine = lineOf(t.start);
    for (const a of t.attrs) {
      const q = /^([^:]+):ignore$/.exec(a.name);
      if (!q || !isTools(q[1]!)) continue;
      const hits = matching(a.value.split(/[,\s]+/).filter(Boolean), ids);
      if (hits.length === 0) continue;
      found.push({ index: a.start, finding: finding(file, lineOf(a.start), src.slice(a.start, a.end), hits, reasonFor(elementLine)) });
    }
    if (t.selfClosing) scopes.pop();
  }
  return found.sort((a, b) => a.index - b.index).map((f) => f.finding);
}

/** 'MaterialTheme.colorScheme.primary' -> the registry token name the generated theme sets that role from; likewise typography/shapes. */
export function androidAliases(roles: M3Mapping): Record<string, string> {
  const aliases: Record<string, string> = {};
  for (const group of ['colorScheme', 'typography', 'shapes'] as const) {
    for (const [role, token] of Object.entries(roles[group])) aliases[`MaterialTheme.${group}.${role}`] = token;
  }
  return aliases;
}
