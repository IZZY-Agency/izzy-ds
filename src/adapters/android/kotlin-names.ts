// Kotlin names for generated code (Plan 6 Task 2). Registry names (`platformNames(...).android`) are bare; generated
// Kotlin backticks a part only where it declares or references a hard keyword, through Plan 0's kotlinIdentifier.
import { kotlinIdentifier } from '../../core/escape.js';

/**
 * The 28 identifier-shaped hard keywords of kotlinlang.org's keyword reference. A reference list for tests only: the
 * production code relies on kotlinIdentifier, which holds the same list.
 */
export const KOTLIN_HARD_KEYWORDS: readonly string[] = Object.freeze([
  'as', 'break', 'class', 'continue', 'do', 'else', 'false', 'for', 'fun', 'if', 'in', 'interface', 'is', 'null',
  'object', 'package', 'return', 'super', 'this', 'throw', 'true', 'try', 'typealias', 'typeof', 'val', 'var',
  'when', 'while',
]);

/** One Kotlin name part: kotlinIdentifier's result (EscapeError on a non-identifier, a hard keyword backticked). */
export function kotlinName(part: string): string {
  return kotlinIdentifier(part);
}

/** A dotted registry name as Kotlin refers to it: 'DsColor.is' → 'DsColor.`is`'. */
export function kotlinRef(androidName: string): string {
  return androidName.split('.').map(kotlinName).join('.');
}
