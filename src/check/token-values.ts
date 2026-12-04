// The resolved values of tokens, as digests (spec §7.6): a review attestation covers the values of the tokens its spec
// references, in every brand and appearance, so a value edit makes the review stale.
import { sha256 } from '../core/safe-fs.js';
import type { ResolvedSet } from '../core/seams.js';
import { canonicalJson } from './digest.js';

// by UTF-16 code unit, never the locale: the digest must be the same on every machine
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * For each name, `sha256(canonicalJson([[brand, appearance, value ?? null], …]))` over every permutation of `set`,
 * sorted by brand then appearance. A token a permutation doesn't hold counts as `null` there.
 */
export function tokenValueDigests(set: ResolvedSet, names: string[]): Record<string, string> {
  const perms = [...set.permutations].sort((a, b) => compare(a.input.brand, b.input.brand) || compare(a.input.appearance, b.input.appearance));
  // own entries, whatever the name (Object.fromEntries never calls the inherited `__proto__` setter)
  return Object.fromEntries(
    [...new Set(names)].sort(compare).map((name) => [name, sha256(canonicalJson(perms.map((p) => [p.input.brand, p.input.appearance, p.tokens.get(name)?.value ?? null])))]),
  );
}
