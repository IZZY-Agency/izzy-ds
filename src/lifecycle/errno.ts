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
