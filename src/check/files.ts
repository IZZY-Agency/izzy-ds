// Config-glob helpers for the dependency graph (spec §7.1). Expansion is Plan 0's contained walk (src/core/glob.ts):
// config patterns never reach fs.glob, and nothing outside the root or behind a symlinked directory is traversed.
// A single path (a changed or deleted file) is matched by the walk's own comparison, repoPaths there, so a file classifies
// the same way whether or not it still exists, in either Unicode form of its name.
import type { Dirent } from 'node:fs';
import { lstat, readdir } from 'node:fs/promises';
import path from 'node:path';
import { ConfigError } from '../core/config.js';
import { resolveInside, UnsafePathError } from '../core/safe-fs.js';

export const COMPONENT_PLACEHOLDER = '<component>';

/**
 * The regular files directly in the repo directory `dir` ('.' for the root) whose names match `names`, as sorted
 * repo-relative POSIX paths. One non-recursive listing: unlike a glob whose first segment has a wildcard (which
 * walkRepo walks from the root, through `.next/` and the rest of the tree), nothing below `dir` is read.
 * As in a walk, a symlink is never returned, and a `dir` that is missing, refused by resolveInside, or reached through
 * a symlinked directory gives []. (runCheck refuses a packageDir that is a symlink or a spelling alias before the graph
 * lists it: checkPackageDir.)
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

/** NFC, then full case folding (`ß` → `ss`, `ﬁ` → `fi`): the fold Plan 3 compares spelled and real paths with. */
export const fold = (s: string): string => s.normalize('NFC').toLowerCase().toUpperCase().toLowerCase();

/**
 * Throws ConfigError at `packageDir` when the directory's real path isn't its spelling. Every web build input is
 * spelled from it (the root and packageDir listings, `<packageDir>/public/**`) and git spells changed paths as stored,
 * so either way those inputs would silently drop out of selection and digests:
 * - a spelling alias, which a case- or normalisation-insensitive file system (APFS) resolves: `fold` of both is the
 *   same and no segment is a symlink;
 * - a path through a symlink (an `lstat` of each segment), naming where it leads;
 * - a path leading outside the repo, or through a symlink that can't be resolved.
 * A packageDir that doesn't exist yet is fine when what exists of it is spelled as on disk.
 */
export async function checkPackageDir(root: string, packageDir: string): Promise<void> {
  if (packageDir === '.') return;
  const refuse = (message: string) => new ConfigError('packageDir', message);
  let realRoot: string;
  let abs: string;
  try {
    realRoot = await resolveInside(root, '.');
    abs = await resolveInside(root, packageDir);
  } catch (err) {
    if (err instanceof UnsafePathError) throw refuse(err.message);
    throw err;
  }
  if (abs === path.join(realRoot, ...packageDir.split('/'))) return;
  const real = path.relative(realRoot, abs).split(path.sep).join('/');
  const segments = packageDir.split('/');
  for (let i = 1; i <= segments.length; i++) {
    const spelled = segments.slice(0, i).join('/');
    let isLink: boolean;
    try {
      isLink = (await lstat(path.join(realRoot, ...segments.slice(0, i)))).isSymbolicLink();
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | null)?.code;
      if (code === 'ENOENT' || code === 'ENOTDIR') break; // the rest doesn't exist yet
      throw err;
    }
    if (!isLink) continue;
    throw refuse(
      spelled === packageDir
        ? `${quote(packageDir)} is a symlink to ${quote(real)}; use that`
        : `${quote(packageDir)} goes through the symlink ${quote(spelled)} to ${quote(real)}; use that`,
    );
  }
  if (fold(real) === fold(packageDir)) {
    // spellings that differ only in Unicode normalisation look the same: show their code points
    const show = real.normalize('NFC') === packageDir.normalize('NFC') ? quoteAscii : quote;
    throw refuse(`${show(packageDir)} is spelled ${show(real)} on disk; use that`);
  }
  throw refuse(`${quote(packageDir)} resolves to ${quote(real)} on disk; use that`);
}

const quote = (s: string): string => JSON.stringify(s);
const quoteAscii = (s: string): string =>
  JSON.stringify(s).replace(/[^\x20-\x7e]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

/** Whether one of `globs` matches `file` as written: for names the kit itself lists. A path a person or git names: repoPaths. */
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

/** What the coverage of `platforms.<p>.components` leaves out: generated files, and the gallery files. */
export const componentExcludes = (p: { generated: string[]; galleries: string[] }): string[] =>
  [...p.generated, ...galleryGlobs(p.galleries, '*'), ...galleryGlobs(p.galleries, null)];
