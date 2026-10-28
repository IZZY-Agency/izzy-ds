// Contained glob expansion (spec §9.6). Config globs are matched against the repo's own files and never handed to
// fs.glob, which walks wherever a pattern points (`{/etc,src}/**`, `[.][.]/*`, a symlinked directory). The walk is
// fixed: it reads one directory at a time from the root, never enters a symlinked directory, `node_modules` (at any
// depth) or the root's `.git`, and sees dot entries on every supported Node. (fs.glob's `**/.*` matches nothing on
// Node 22.20, the engines floor, so a fixed fs.glob walk would miss every dot path there.)
import * as fsp from 'node:fs/promises';
import path from 'node:path';
import { isRepoPath, resolveInside, UnsafePathError } from './safe-fs.js';

const codeOf = (err: unknown): unknown => (err as NodeJS.ErrnoException | null)?.code;

// Every regular file under `root`/`dir`, as repo-relative POSIX paths, appended to `out`. A directory that is gone by
// the time it is read (or a missing root) is skipped; any other read error propagates.
async function walk(root: string, dir: string, out: string[]): Promise<void> {
  let entries;
  try {
    entries = await fsp.readdir(dir === '' ? root : path.join(root, ...dir.split('/')), { withFileTypes: true });
  } catch (err) {
    if (codeOf(err) === 'ENOENT' || codeOf(err) === 'ENOTDIR') return;
    throw err;
  }
  for (const e of entries) {
    const rel = dir === '' ? e.name : `${dir}/${e.name}`;
    if (rel === '.git') continue; // the root's .git, a directory or (in a worktree) a file
    if (e.isDirectory()) {
      if (e.name !== 'node_modules') await walk(root, rel, out);
    } else if (e.isFile()) {
      out.push(rel); // a symlink is neither: never followed, never returned
    }
  }
}

const matchesAny = (rel: string, globs: readonly string[]) => globs.some((g) => path.posix.matchesGlob(rel, g));

/**
 * The repo's regular files that match one of `globs` and none of `exclude` (`path.posix.matchesGlob`), as sorted
 * repo-relative POSIX paths. `node_modules` and the root's `.git` are always left out, and anything `resolveInside`
 * refuses is dropped.
 */
export async function expandRepoGlobs(root: string, globs: string[], exclude: string[] = []): Promise<string[]> {
  const files: string[] = [];
  await walk(root, '', files);
  const out: string[] = [];
  for (const rel of files) {
    if (!isRepoPath(rel) || !matchesAny(rel, globs) || matchesAny(rel, exclude)) continue;
    try {
      await resolveInside(root, rel);
    } catch (err) {
      if (err instanceof UnsafePathError) continue;
      throw err;
    }
    out.push(rel);
  }
  return out.sort();
}
