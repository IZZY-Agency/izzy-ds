// String orders shared across the kit (PR #21 fix round 2d: one definition each).
import { Buffer } from 'node:buffer';

/** Code-point order (UTF-8 byte order): the same on every platform and locale, and the order git and Rust sort by. */
export const byCodePoint = (a: string, b: string): number => Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));

/**
 * UTF-16 code-unit order (`<`): JavaScript's default string order. It differs from code-point order only where a name
 * holds a character at U+E000 or above next to an astral one; kept where generated files already sort this way.
 */
export const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
