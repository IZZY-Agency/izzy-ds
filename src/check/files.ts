// Config-glob helpers for the dependency graph (spec §7.1). Expansion is Plan 0's contained walk (src/core/glob.ts):
// config patterns never reach fs.glob, and nothing outside the root or behind a symlinked directory is traversed.
// Matching a single path (a changed or deleted file) uses the same matcher the walk uses, path.posix.matchesGlob, so a
// file classifies the same way whether or not it still exists.
import type { Dirent } from 'node:fs';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { expandRepoGlobs } from '../core/glob.js';
import { resolveInside, UnsafePathError } from '../core/safe-fs.js';

export const COMPONENT_PLACEHOLDER = '<component>';

/** The repo's regular files matching `globs` and no `exclude`, as sorted repo-relative POSIX paths (Plan 0 `expandRepoGlobs`). */
export function expandGlobs(root: string, globs: string[], exclude: string[] = []): Promise<string[]> {
  return expandRepoGlobs(root, globs, exclude);
}

/**
 * The regular files directly in the repo directory `dir` ('.' for the root) whose names match `names`, as sorted
 * repo-relative POSIX paths. One non-recursive listing: unlike a glob whose first segment has a wildcard (which
 * expandRepoGlobs walks from the root, through `.next/` and the rest of the tree), nothing below `dir` is read.
 * As in a walk, a symlink is never returned, and a `dir` that is missing, refused by resolveInside, or reached through
 * a symlinked directory gives [].
 */
export async function filesInDir(root: string, dir: string, names: string[]): Promise<string[]> {
  let realRoot: string;
  let abs: string;
  try {
    realRoot = await resolveInside(root, '.');
    abs = await resolveInside(root, dir);
  } catch (err) {
    if (err instanceof UnsafePathError) return [];
    throw err;
  }
  if (dir !== '.' && abs !== path.join(realRoot, ...dir.split('/'))) return []; // a symlinked directory isn't followed
  let entries: Dirent[];
  try {
    entries = await readdir(abs, { withFileTypes: true });
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return [];
    throw err;
  }
  return entries
    .filter((e) => e.isFile() && matchesAny(e.name, names))
    .map((e) => (dir === '.' ? e.name : `${dir}/${e.name}`))
    .sort();
}

export function matchesAny(file: string, globs: string[]): boolean {
  return globs.some((g) => path.posix.matchesGlob(file, g));
}

/**
 * `null`: the gallery globs without the placeholder (files shared by every component). A name (or `*`, to expand the
 * gallery files of every component in one walk): the globs with the placeholder, filled in.
 */
export function galleryGlobs(globs: string[], component: string | null): string[] {
  if (component === null) return globs.filter((g) => !g.includes(COMPONENT_PLACEHOLDER));
  return globs.filter((g) => g.includes(COMPONENT_PLACEHOLDER)).map((g) => g.split(COMPONENT_PLACEHOLDER).join(component));
}
