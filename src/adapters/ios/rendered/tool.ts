// The one predicate for "this tool call succeeded" (review D18), used for every spawn of the rendered stage: the tool
// ended by itself with exit 0, no signal ended it, it did not time out, and its output was not cut by the cap.
import type { ExecResult } from '../exec.js';

export const succeeded = (r: ExecResult): boolean => r.code === 0 && r.signal === null && !r.timedOut && !r.overflowed;

/** A thrown value as text (review 2 F09): never throws, whatever was thrown; a fixed text when it can't be converted. */
export function errorText(err: unknown): string {
  try {
    return err instanceof Error ? String(err.message) : String(err);
  } catch {
    return 'it failed with a value izzy-ds can\'t show as text';
  }
}
