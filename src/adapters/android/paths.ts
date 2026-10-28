import { posix } from 'node:path';

const DRIVE = /^[A-Za-z]:\//;

/** Turns a tool-reported location into a forward-slash path (file:// URIs decoded, `\` replaced). */
function toSlashPath(reported: string): string {
  let p = reported.trim();
  if (/^file:/i.test(p)) {
    p = p.replace(/^file:(\/\/)?(localhost)?/i, '');
    try {
      p = decodeURIComponent(p);
    } catch {
      // keep the undecoded text: a malformed escape is part of the name
    }
    if (/^\/[A-Za-z]:[\\/]/.test(p)) p = p.slice(1);
  }
  return p.replaceAll('\\', '/');
}

const isAbsolute = (p: string): boolean => p.startsWith('/') || DRIVE.test(p);

function normalizeRoot(root: string): string {
  const n = posix.normalize(toSlashPath(root));
  return n.length > 1 && n.endsWith('/') ? n.slice(0, -1) : n;
}

/**
 * Maps a path a tool reported (file:// URI, absolute, relative, realpath or Windows form)
 * to a repo-relative POSIX path, or null when it is outside the repo. Not built on
 * `toRepoPath`, which takes none of those forms and no second (realpath) root.
 */
export function toolPathToRepo(root: string, realRoot: string, reported: string): string | null {
  const p = toSlashPath(reported);
  if (p === '') return null;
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
