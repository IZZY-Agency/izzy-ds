// Config-glob helpers for the dependency graph (spec §7.1). Expansion is Plan 0's contained walk (src/core/glob.ts):
// config patterns never reach fs.glob, and nothing outside the root or behind a symlinked directory is traversed.
// Matching a single path (a changed or deleted file) uses the same matcher the walk uses, path.posix.matchesGlob, so a
// file classifies the same way whether or not it still exists.
import path from 'node:path';
import { expandRepoGlobs } from '../core/glob.js';

export const COMPONENT_PLACEHOLDER = '<component>';

/** The repo's regular files matching `globs` and no `exclude`, as sorted repo-relative POSIX paths (Plan 0 `expandRepoGlobs`). */
export function expandGlobs(root: string, globs: string[], exclude: string[] = []): Promise<string[]> {
  return expandRepoGlobs(root, globs, exclude);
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
