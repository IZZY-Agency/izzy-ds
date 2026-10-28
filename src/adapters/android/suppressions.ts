// Inline suppression markers (Plan 6 Task 6). Neither detekt nor Lint can ignore inline suppressions, so the
// adapter reports every marker itself.
import type { Finding } from '../../core/types.js';
import { splitKotlin } from './kotlin-text.js';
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

export interface SuppressionIds {
  kotlin: string[];
  lint: string[];
}

export function suppressionIds(options: AndroidOptions): SuppressionIds {
  const kotlin = ['IzzyDs', 'DsTokenUse', 'DsRawValue', 'DsHardcodedText', 'DsUnparsableSource', 'all'];
  if (options.composeRules) kotlin.push('Compose', ...COMPOSE_RULES_IDS);
  const lint = ['HardcodedText', 'AndroidLintHardcodedText', 'all'];
  if (options.composeLints) lint.push(...COMPOSE_LINTS_IDS);
  return { kotlin, lint };
}

/**
 * Strips only the qualifiers we know: an optional `detekt:`/`detekt.`, then an optional rule-set prefix
 * (`IzzyDs`, `Compose`, `compose-rules`) with `:` or `.`. What remains must be a known id as a whole, so
 * `ktlint:standard:all`, `com.acme.DsRawValue`, `sonar:Material2` and `lint:HardcodedText` are refused.
 */
const QUALIFIED = /^(?:detekt[:.])?(?:(?:IzzyDs|Compose|compose-rules)[:.])?(.+)$/;

// XML and Kotlin markers share one id set (kotlin + lint): Lint honours @Suppress, and tools:ignore / @SuppressLint
// can carry detekt-style ids, so an id counts wherever it is written.
function matching(rawIds: string[], ids: SuppressionIds): string[] {
  const known = new Set([...ids.kotlin, ...ids.lint]);
  const hits: string[] = [];
  for (const raw of rawIds) {
    const id = QUALIFIED.exec(raw.trim())?.[1];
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

const KT_REASON = /\/\/\s*izzy-ds:[ \t]*(.*)$/;
const XML_REASON = /<!--\s*izzy-ds:\s*([\s\S]*?)\s*-->/;
const clean = (reason: string | undefined): string | undefined => {
  const r = reason?.trim();
  return r ? r : undefined;
};

export function findKotlinSuppressions(file: string, src: string, ids: SuppressionIds): Finding[] {
  const { code, comments } = splitKotlin(src);
  const lineOf = (offset: number): number => {
    let line = 1;
    for (let k = 0; k < offset; k++) if (src[k] === '\n') line++;
    return line;
  };
  // izzy-ds reasons by line, from line comments only
  const codeLines = code.split('\n');
  const reasonByLine = new Map<number, string>();
  for (const c of comments) {
    if (!c.text.startsWith('//')) continue;
    const m = KT_REASON.exec(c.text);
    if (m) reasonByLine.set(c.line, m[1]!);
  }
  // the line above counts only when it is a comment alone, not a trailing comment on code
  const reasonFor = (line: number): string | undefined =>
    clean(reasonByLine.get(line) ?? ((codeLines[line - 2] ?? '').trim() === '' ? reasonByLine.get(line - 1) : undefined));

  const found: { line: number; finding: Finding }[] = [];

  const annotation = /@(?:\w+:)?(?:Suppress|SuppressWarnings|SuppressLint)\s*\(/g;
  for (let m = annotation.exec(code); m; m = annotation.exec(code)) {
    let depth = 1;
    let k = m.index + m[0].length;
    for (; k < code.length && depth > 0; k++) {
      if (code[k] === '(') depth++;
      else if (code[k] === ')') depth--;
    }
    const marker = src.slice(m.index, k);
    const args = [...src.slice(m.index + m[0].length, k - 1).matchAll(/"([^"]*)"/g)].map((a) => a[1]!);
    const hits = matching(args, ids);
    if (hits.length === 0) continue;
    const line = lineOf(m.index);
    found.push({ line, finding: finding(file, line, marker, hits, reasonFor(line)) });
  }

  for (const c of comments) {
    const m = /^\/\/\s*noinspection\s+([^\n]*?)\s*(?:\/\/\s*izzy-ds:.*)?$/.exec(c.text);
    if (!m) continue;
    const hits = matching(m[1]!.split(/[,\s]+/).filter(Boolean), ids);
    if (hits.length === 0) continue;
    const marker = c.text.replace(/\s*\/\/\s*izzy-ds:.*$/, '').trimEnd();
    found.push({ line: c.line, finding: finding(file, c.line, marker, hits, reasonFor(c.line)) });
  }

  return found.sort((a, b) => a.line - b.line).map((f) => f.finding);
}

export function findXmlSuppressions(file: string, src: string, ids: SuppressionIds): Finding[] {
  const lines = src.split('\n');
  // A reason on the marker's own line, or in a comment that stands alone on the line above (as for Kotlin).
  const reasonFor = (line: number): string | undefined => {
    const same = XML_REASON.exec(lines[line - 1] ?? '');
    if (same) return clean(same[1]);
    const above = lines[line - 2] ?? '';
    const m = XML_REASON.exec(above);
    return m && above.trim() === m[0] ? clean(m[1]) : undefined;
  };
  const lineOf = (offset: number): number => src.slice(0, offset).split('\n').length;
  const found: { index: number; finding: Finding }[] = [];

  // tools:ignore is read from outside comments only
  const masked = src.replace(/<!--[\s\S]*?-->/g, (c) => c.replace(/[^\n]/g, ' '));
  for (const m of masked.matchAll(/tools:ignore\s*=\s*(["'])([\s\S]*?)\1/g)) {
    const hits = matching(m[2]!.split(/[,\s]+/).filter(Boolean), ids);
    if (hits.length === 0) continue;
    const marker = src.slice(m.index, m.index + m[0].length);
    const line = lineOf(m.index);
    found.push({ index: m.index, finding: finding(file, line, marker, hits, reasonFor(line)) });
  }
  for (const m of src.matchAll(/<!--\s*suppress\s+([\s\S]*?)-->/g)) {
    const hits = matching(m[1]!.split(/[,\s]+/).filter(Boolean), ids);
    if (hits.length === 0) continue;
    const line = lineOf(m.index);
    found.push({ index: m.index, finding: finding(file, line, m[0], hits, reasonFor(line)) });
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
