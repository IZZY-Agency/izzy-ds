import { posix } from 'node:path';

const DRIVE = /^[A-Za-z]:\//;

function decode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text; // a malformed escape is part of the name
  }
}

/**
 * Turns a tool-reported location into a forward-slash path, or null for a file: URI whose
 * authority is not empty or `localhost`. `asUri` (always true for file: URIs) strips any
 * `?query`/`#fragment` and percent-decodes; plain paths (Lint XML) are never decoded.
 */
function toSlashPath(reported: string, asUri: boolean): string | null {
  let p = reported.trim();
  let uri = asUri;
  if (/^file:/i.test(p)) {
    // `file:///p` and `file://localhost/p`, or `file:/p`; any other authority (`file://host/p`) is refused
    const m = /^file:(?:\/\/(?:localhost)?(?=\/)|(?=\/(?!\/)))/i.exec(p);
    if (!m) return null;
    p = p.slice(m[0].length);
    uri = true;
  }
  if (uri) {
    p = decode(p.replace(/[?#].*$/s, ''));
    if (/^\/[A-Za-z]:[\\/]/.test(p)) p = p.slice(1);
  }
  return p.replaceAll('\\', '/');
}

const isAbsolute = (p: string): boolean => p.startsWith('/') || DRIVE.test(p);

function normalizeRoot(root: string): string {
  const n = posix.normalize(toSlashPath(root, false) ?? root);
  return n.length > 1 && n.endsWith('/') ? n.slice(0, -1) : n;
}

/**
 * Maps a path a tool reported (file:// URI, absolute, relative, realpath or Windows form)
 * to a repo-relative POSIX path, or null when it is outside the repo. Not built on
 * `toRepoPath`, which takes none of those forms and no second (realpath) root.
 * Relative paths are resolved against `root` (Task 8 passes `--base-path <realRoot>` to the
 * tools, so SARIF `uriBaseId`/`originalUriBaseIds` are ignored). Pass `{ uri: true }` for
 * values that are URI references (SARIF), so relative ones are percent-decoded too.
 */
export function toolPathToRepo(
  root: string,
  realRoot: string,
  reported: string,
  options: { uri?: boolean } = {},
): string | null {
  const p = toSlashPath(reported, options.uri === true);
  if (p === null || p === '') return null;
  const normalized = posix.normalize(p);
  if (!isAbsolute(normalized)) {
    if (normalized === '..' || normalized.startsWith('../')) return null;
    const rel = normalized === '.' ? '' : normalized.replace(/\/$/, '');
    return rel === '' ? null : rel;
  }
  for (const base of new Set([normalizeRoot(root), normalizeRoot(realRoot)])) {
    const windows = DRIVE.test(base);
    const a = windows ? normalized.toLowerCase() : normalized;
    const b = windows ? base.toLowerCase() : base;
    const prefix = b.endsWith('/') ? b : `${b}/`;
    if (a.startsWith(prefix)) {
      const rel = normalized.slice(prefix.length).replace(/\/$/, '');
      return rel === '' ? null : rel;
    }
  }
  return null;
}
