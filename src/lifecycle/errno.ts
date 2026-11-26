import { lstat } from 'node:fs/promises';
import { readTextSafe } from '../core/safe-fs.js';

// The errno helpers the lifecycle modules share (PR #21 review: one definition, null-safe, since anything may be thrown).

/** The string `code` of a thrown value (an fs error's errno name), or '' when it has none. */
export const codeOf = (e: unknown): string => {
  const code = (e as { code?: unknown } | null | undefined)?.code;
  return typeof code === 'string' ? code : '';
};

/** A read that found nothing there: ENOENT, or ENOTDIR (a file where a folder on the way should be). */
export const isMissing = (e: unknown): boolean => {
  const code = codeOf(e);
  return code === 'ENOENT' || code === 'ENOTDIR';
};

/** The text at `rel` (readTextSafe), or null when there is none (isMissing). */
export async function readTextOptional(root: string, rel: string): Promise<string | null> {
  try {
    return await readTextSafe(root, rel);
  } catch (e) {
    if (isMissing(e)) return null;
    throw e;
  }
}

/** Whether anything (a link counts as itself) is at `abs`: false only when a lookup finds nothing there (isMissing). */
export const pathExists = (abs: string): Promise<boolean> => lstat(abs).then(() => true, (e: unknown) => !isMissing(e));
