// The rule of a scoped run (issue #252): its answer is the whole run's, kept to the scope.
import type { CheckUnitResult } from '../../src/core/types.js';

/**
 * The units of `whole` that are about a file of the scope, or about a folder (or a link) such a file lies below: those whose id
 * ends in that path, in whichever Unicode form.
 */
export function keptToScope(whole: readonly CheckUnitResult[], files: readonly string[]): CheckUnitResult[] {
  const nfc = (s: string) => s.normalize('NFC');
  const ways = files.flatMap((f) => f.split('/').map((_, i, segs) => `:${nfc(segs.slice(0, i + 1).join('/'))}`));
  return whole.filter((u) => ways.some((way) => nfc(u.unit).endsWith(way)));
}
