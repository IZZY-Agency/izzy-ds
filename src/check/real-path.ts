// Whether a repo path is reached only through real folders spelled exactly as written, and ends in the expected kind of
// entry. For the files izzy-ds owns and writes without a plan or a rollback copy (review records, the adoption report,
// the proposal and its page). safe-fs alone follows a symlink that stays inside the repo (resolveInside realpaths the
// path), and a case-insensitive file system would take `Button.json` for `button.json` where a case-sensitive one finds
// nothing. Each segment is therefore looked up in its parent's listing (an exact name; a folded match is refused with
// the name on disk, so every file system gives the same answer) and checked by its own entry type, never through a link.
// What it can't close: a folder swapped for a link between this walk and the read or write (safe-fs then still keeps
// the access inside the repo).
import type { Dirent } from 'node:fs';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { resolveInside } from '../core/safe-fs.js';
import { fold } from './files.js';

/** `at` is the repo-relative path that was found; `wanted` the spelling asked for, `name` its last segment. */
export type RealPath =
  | { kind: 'ok' }
  | { kind: 'missing' }
  | { kind: 'refused'; problem: 'spelling'; at: string; wanted: string; name: string }
  | { kind: 'refused'; problem: 'symlink' | 'not-folder' | 'not-file'; at: string };

/**
 * Walks `rel` below `root`; `leaf` is what its last segment has to be. Throws only on an unexpected error.
 * `throughLinks` (review 1, R08: what a destructive step's target checks): a linked segment is followed to its real
 * folder (inside the repo, resolveInside; the link rules are the ownership walk's) and the walk goes on there, so every
 * existing segment, the leaf included, is checked for its spelling; a linked leaf is still refused.
 */
export async function walkRealPath(root: string, rel: string, leaf: 'file' | 'folder', opts: { throughLinks?: boolean } = {}): Promise<RealPath> {
  let dir = await resolveInside(root, '.');
  const segments = rel.split('/');
  for (const [i, segment] of segments.entries()) {
    const shown = segments.slice(0, i + 1).join('/');
    let entries: Dirent[];
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | null)?.code;
      if (code === 'ENOENT' || code === 'ENOTDIR') return { kind: 'missing' };
      throw err;
    }
    const entry = entries.find((e) => e.name === segment);
    if (entry === undefined) {
      const other = entries.find((e) => fold(e.name) === fold(segment));
      if (other === undefined) return { kind: 'missing' };
      const onDisk = [...segments.slice(0, i), other.name].join('/');
      return { kind: 'refused', problem: 'spelling', at: onDisk, wanted: shown, name: segment };
    }
    const folder = i < segments.length - 1 || leaf === 'folder';
    if (entry.isSymbolicLink() && opts.throughLinks === true && i < segments.length - 1) {
      dir = await resolveInside(root, shown);
      continue;
    }
    if (entry.isSymbolicLink()) return { kind: 'refused', problem: 'symlink', at: shown };
    if (folder && !entry.isDirectory()) return { kind: 'refused', problem: 'not-folder', at: shown };
    if (!folder && !entry.isFile()) return { kind: 'refused', problem: 'not-file', at: shown };
    dir = path.join(dir, segment);
  }
  return { kind: 'ok' };
}
