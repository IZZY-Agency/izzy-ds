// Folder checks for the rendered stage's own paths below the repository root (review D03, D10): each existing segment
// must be a real folder, never a link, so nothing the stage deletes, writes or reads is redirected elsewhere.
import { lstat } from 'node:fs/promises';
import path from 'node:path';

/** The first segment of `rel` (repo-relative) that is a link or not a folder; null when every existing one is a real folder. */
export async function linkedSegment(root: string, rel: string): Promise<string | null> {
  let cur = '';
  for (const part of rel.split('/')) {
    cur = cur === '' ? part : `${cur}/${part}`;
    let st;
    try {
      st = await lstat(path.join(root, cur));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null; // the rest is made later, through safe-fs
      throw err;
    }
    if (st.isSymbolicLink()) return `${cur} is a link`;
    if (!st.isDirectory()) return `${cur} is not a folder`;
  }
  return null;
}

/** A file of a checked folder: a regular file, not a link (null when it is missing). */
export async function regularFile(root: string, rel: string): Promise<'file' | 'missing' | string> {
  try {
    const st = await lstat(path.join(root, rel));
    if (st.isSymbolicLink()) return `${rel} is a link`;
    return st.isFile() ? 'file' : `${rel} is not a regular file`;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return 'missing';
    throw err;
  }
}
