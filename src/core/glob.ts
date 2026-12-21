// Contained glob expansion (spec §9.6). Config globs are matched against the repo's own files and never handed to
// fs.glob, which walks wherever a pattern points (`{/etc,src}/**`, `[.][.]/*`, a symlinked directory). The walk is
// the containment: it reads one directory at a time, never enters a symlink, `node_modules` (at any depth) or the
// root's `.git`, and sees dot entries on every supported Node. (fs.glob's `**/.*` matches nothing on Node 22.20, the
// engines floor, so a fixed fs.glob walk would miss every dot path there.)
//
// Cost. Each glob is walked from its literal leading segments (`src/components/**/*.tsx` from `src/components`), each
// distinct start directory once per call. A directory an exclude names as `<literal>/**` is never entered, so the whole
// folder is excluded, dot entries included. A cheap suffix test runs before each `path.posix.matchesGlob` (only for
// a final brace group with two or more plain alternatives, or a literal ending), and resolveInside runs once per
// start directory, not per file: below a start the walk never follows a link.
import type { Dirent } from 'node:fs';
import * as fsp from 'node:fs/promises';
import path from 'node:path';
import { isRepoPath, resolveInside, UnsafePathError } from './safe-fs.js';

const codeOf = (err: unknown): unknown => (err as NodeJS.ErrnoException | null)?.code;
// Characters that make a glob segment more than a literal name. (`+`, `@` and `!` start an extglob only before `(`;
// a leading `!` is treated as magic too.)
const MAGIC = /[*?[\]{}()\\]/;
const isLiteral = (seg: string) => !MAGIC.test(seg) && !seg.startsWith('!');

// Where a glob's walk starts: its leading literal segments, never its last one ('' for the root, when the first
// segment has a wildcard). null when that prefix isn't a repo path (`/etc/*`, `../x/**`): it matches nothing here.
function startOf(glob: string): string | null {
  const segs = glob.split('/');
  const lit: string[] = [];
  for (let i = 0; i < segs.length - 1 && isLiteral(segs[i]!); i++) lit.push(segs[i]!);
  const start = lit.join('/');
  return start === '' || isRepoPath(start) ? start : null;
}

// The text after the last magic character of `s`: a literal tail every match of `s` ends with.
const literalTail = (s: string) => {
  let i = s.length;
  while (i > 0 && !MAGIC.test(s[i - 1]!)) i--;
  return s.slice(i);
};
// Lowercased endings, one of which a path's last segment must end with to match `glob`: a necessary condition, so it
// holds whether or not the platform matches case-insensitively. [''] means no condition.
// Only the segment's only brace group, at its end, with more than one alternative and no nested or escaped braces, gives one ending per
// alternative (`*.{ts,tsx}`). Any other brace (`x.{ts}`, `a{b}`: literal for matchesGlob), or a `\` anywhere in the
// last segment, gets no ending at all, and matchesGlob alone decides.
function suffixesOf(glob: string): string[] {
  const last = glob.slice(glob.lastIndexOf('/') + 1);
  if (last.includes('\\')) return [''];
  const brace = /^([^{}]*)\{([^{}]*)\}$/.exec(last);
  if (brace) {
    const alts = brace[2]!.split(',');
    if (alts.length < 2 || alts.some((a) => !isLiteral(a))) return [''];
    const tail = MAGIC.test(brace[1]!) || brace[1]!.startsWith('!') ? literalTail(brace[1]!) : brace[1]!;
    return alts.map((a) => (tail + a).toLowerCase());
  }
  if (/[{}]/.test(last)) return [''];
  return [(isLiteral(last) ? last : literalTail(last)).toLowerCase()];
}

export interface GlobOptions {
  // Folder names pruned at every depth during the walk, never listed: what is under one (dot entries included) is never
  // returned (PR #44 review 2, T18).
  skipNames?: readonly string[];
  // When given, the symbolic links the globs match (and no exclude removes) are pushed here, sorted: never followed,
  // never among the files returned, so a caller can say it did not check them.
  links?: string[];
}

/**
 * The repo's regular files that match one of `globs` and none of `exclude` (`path.posix.matchesGlob`), as sorted
 * repo-relative POSIX paths. Excludes win over includes. An exclude of the form `<literal>/**` removes that whole
 * directory, dot entries included (`dist/**` also removes `dist/.cache/x`, which matchesGlob alone would keep):
 * excluding a folder means the folder. `node_modules` and the root's `.git` are always left out. A start directory
 * that can't be read throws, however the walk reaches it (a start nested in another start too); any other directory
 * that can't be read (EACCES, EPERM), or is gone, is skipped.
 */
export async function expandRepoGlobs(root: string, globs: string[], exclude: string[] = [], options: GlobOptions = {}): Promise<string[]> {
  const skipNames = new Set(options.skipNames ?? []);
  // `<literal>/**` excludes prune their directory; the others are matched per file
  const prunedDirs = exclude.filter((g) => g.endsWith('/**') && g.slice(0, -3).split('/').every(isLiteral) && isRepoPath(g.slice(0, -3)))
    .map((g) => g.slice(0, -3));
  const matchedExcludes = exclude.filter((g) => !(g.endsWith('/**') && prunedDirs.includes(g.slice(0, -3))));
  const skipDir = (rel: string, name: string) => name === 'node_modules' || rel === '.git' || prunedDirs.includes(rel) || skipNames.has(name);

  // One listing per directory per call. A failure throws for a start directory and the ones on the way to it, and is
  // skipped below a start when the directory is unreadable or gone.
  const listed = new Map<string, Dirent[] | null>();
  const list = async (rel: string, mustRead: boolean): Promise<Dirent[] | null> => {
    if (listed.has(rel)) return listed.get(rel)!;
    let entries: Dirent[] | null;
    try {
      entries = await fsp.readdir(rel === '' ? root : path.join(root, ...rel.split('/')), { withFileTypes: true });
    } catch (err) {
      const code = codeOf(err);
      if (code === 'ENOENT' || code === 'ENOTDIR' || (!mustRead && (code === 'EACCES' || code === 'EPERM'))) entries = null;
      else throw err;
    }
    listed.set(rel, entries);
    return entries;
  };
  // True when every segment of `start` is a real directory with exactly that name (no symlink, nothing pruned).
  const isRealDir = async (start: string): Promise<boolean> => {
    let dir = '';
    for (const seg of start === '' ? [] : start.split('/')) {
      const rel = dir === '' ? seg : `${dir}/${seg}`;
      const entry = (await list(dir, true))?.find((e) => e.name === seg);
      if (!entry?.isDirectory() || skipDir(rel, seg)) return false;
      dir = rel;
    }
    return true;
  };

  const plans: { glob: string; start: string; suffixes: string[] }[] = [];
  for (const glob of globs) {
    const start = startOf(glob);
    if (start !== null && (await isRealDir(start))) plans.push({ glob, start, suffixes: suffixesOf(glob) });
  }
  const under = (rel: string, dir: string) => dir === '' || rel === dir || rel.startsWith(`${dir}/`);
  const starts = [...new Set(plans.map((p) => p.start))];
  const startSet = new Set(starts);
  const walkFrom = starts.filter((s) => !starts.some((o) => o !== s && under(s, o)));

  const files: string[] = [];
  const linkEntries: string[] = [];
  const walk = async (dir: string, isStart: boolean): Promise<void> => {
    for (const e of (await list(dir, isStart)) ?? []) {
      const rel = dir === '' ? e.name : `${dir}/${e.name}`;
      if (rel === '.git') continue; // the root's .git, a directory or (in a worktree) a file
      if (e.isDirectory()) {
        if (!skipDir(rel, e.name)) await walk(rel, startSet.has(rel)); // a nested start still throws when unreadable
      } else if (e.isFile()) {
        files.push(rel); // a symlink is neither: never followed, never returned
      } else if (e.isSymbolicLink()) {
        linkEntries.push(rel);
      }
    }
  };
  for (const start of walkFrom) {
    if (!(await list(start, true))) continue; // a missing root
    try {
      await resolveInside(root, start === '' ? '.' : start);
    } catch (err) {
      if (err instanceof UnsafePathError) continue;
      throw err;
    }
    await walk(start, true);
  }

  const passes = (rel: string, g: string, suffixes: string[]) => {
    const name = rel.slice(rel.lastIndexOf('/') + 1).toLowerCase();
    return suffixes.some((s) => name.endsWith(s)) && path.posix.matchesGlob(rel, g);
  };
  const excludePlans = matchedExcludes.map((g) => ({ g, suffixes: suffixesOf(g) }));
  const matched = (list: string[]): string[] => {
    const out = new Set<string>();
    for (const rel of list) {
      if (!isRepoPath(rel)) continue;
      if (!plans.some((p) => under(rel, p.start) && passes(rel, p.glob, p.suffixes))) continue;
      if (excludePlans.some((x) => passes(rel, x.g, x.suffixes))) continue;
      out.add(rel);
    }
    return [...out].sort();
  };
  options.links?.push(...matched(linkEntries));
  return matched(files);
}

/**
 * A repo-relative folder path as a glob prefix that matches only that folder (the iOS install's review H13, the Android
 * install's M14): each character Node's glob matcher reads as magic is put in a one-character class (`App[1]` →
 * `App[[]1[]]`, `client@2` → `client[@]2`). Null for a path a config glob can't hold literally: a brace (brace expansion
 * runs before classes), a backslash, a segment that starts with `!` or ends with `,` or `|`, `..`, or a control character.
 */
export function literalGlobPrefix(dir: string): string | null {
  if (dir === '.') return dir;
  if (dir.includes('..') || /[\u0000-\u001f\u007f]/.test(dir)) return null;
  for (const seg of dir.split('/')) if (seg === '' || /[{}\\]/.test(seg) || seg.startsWith('!') || /[,|]$/.test(seg)) return null;
  return dir.replace(/[*?[\]()+@]/g, '[$&]');
}
