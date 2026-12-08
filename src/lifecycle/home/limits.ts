// What a home artifact may hold, checked by the consumer's fetch (git.ts) and by the home's own build (artifact.ts, A4-11),
// so a release no consumer can install is refused when it is built.
/** The largest file a home artifact may hold (tokens-dist/artifact.json included). */
export const MAX_HOME_FILE_BYTES = 16 * 1024 * 1024;
/**
 * The most a home's mirrored files (tokens-dist/artifact.json included) may hold together, and the most its scratch folder may
 * hold after the fetch of the tag's commit and trees. Every mirrored byte becomes a plan step's text, written into
 * plan.json and plan.diff and hashed again, so this is what a plan can hold (fix round 1: 256 MiB could pass V8's
 * longest string once escaped).
 */
export const MAX_HOME_TOTAL_BYTES = 32 * 1024 * 1024;
/** The most files a home artifact may list: each is a plan step, and a mirror walk, of its own. */
export const MAX_HOME_FILES = 10_000;

/** `bytes` as UTF-8 text (a BOM kept), or null when they aren't UTF-8. */
export function utf8OrNull(bytes: Uint8Array): string | null {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return null;
  }
}

/**
 * The most file text one sync plan may hold, counted as plan.json holds it (JSON-escaped), over every step: a mirrored
 * file can be planned three times (the mounted copy, the root copy, the copy below packageDir), and an escape can take six
 * characters for one byte, so MAX_HOME_TOTAL_BYTES alone doesn't keep plan.json and plan.diff under V8's longest string
 * (2^29 - 24 characters). 192 Mi leaves room for each of them, built apart (A4-12).
 */
export const MAX_PLAN_TEXT_CHARS = 192 * 1024 * 1024;
