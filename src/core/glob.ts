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
import { lstatSync, readdirSync, type BigIntStats, type Dirent } from 'node:fs';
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

/** False when the end of `glob` shows that it matches no file whose name ends with `ext` (lowercase, with its dot): `*.ts` for `.scss`. */
export const couldEndWith = (glob: string, ext: string): boolean => suffixesOf(glob).some((s) => s.endsWith(ext) || ext.endsWith(s));

/**
 * What a walk, or a search for a project, could not look at (issue #121), below or on the way to where one of its globs
 * could match:
 * - `unreadable`: a folder that can't be listed (`code`: EACCES or EPERM), a glob's start folder included; with `listed`,
 *   a folder that can be listed and not entered (mode 644): its own mode keeps the walk out of those in it. Of kind
 *   `file`, a project file a search could not read (issue #307, project-files.ts); a walk reads no file, so it gives none;
 * - `name`: a file, or the topmost folder on its way, whose name `isRepoPath` rejects (a control character, a backslash,
 *   a Windows drive prefix), so no tool can be given the path and no result can store it.
 * `path` is repo-relative, '.' for the root. The walk only says it; what it means is each caller's decision.
 * `owner` and `link` are of an unreadable one, for what a person can do about it: another user owns it, so only they or an
 * administrator can change its mode, or a look at it did not show whose it is; the project file is a link, and what it leads
 * to is what can't be read. Without either, a look showed what `kind` says, and that this user owns it (not told on Windows).
 */
export interface RepoGap {
  path: string;
  kind: 'folder' | 'file';
  why: 'unreadable' | 'name';
  code?: string;
  listed?: true;
  owner?: 'other' | 'unknown';
  link?: true;
}

/**
 * RepoGap's `owner` and `link` of the entry `abs`, by one look at it, so its kind and its owner are of the same entry. A
 * folder is looked at through a link, as a chmod acts on it: only the root can be reached by one (`--root`), as neither the
 * walk nor a search follows any other.
 */
export async function entryFacts(abs: string, kind: RepoGap['kind']): Promise<Pick<RepoGap, 'owner' | 'link'>> {
  const entry = await (kind === 'folder' ? fsp.stat(abs) : fsp.lstat(abs)).catch(() => null);
  if (entry?.isSymbolicLink()) return { link: true };
  if (entry === null || !(kind === 'folder' ? entry.isDirectory() : entry.isFile())) return { owner: 'unknown' };
  const uid = process.geteuid?.();
  return uid === undefined || entry.uid === uid ? {} : { owner: 'other' };
}

export interface RepoWalk {
  files: string[]; // regular files, sorted
  links: string[]; // the symbolic links the globs match, sorted: never followed, never among `files`
  gaps: RepoGap[]; // sorted by path
}

/** The answer of a walk with `linkedFolders`. */
export interface LinkedRepoWalk extends RepoWalk {
  // The symbolic links the walk did not enter where one of its globs could match below, sorted: to a folder, or to what
  // can't be told (a target that is gone). A glob's start folder, or one on the way to it, is among them; one whose own
  // path the globs match too is in `links` as well.
  linkedFolders: string[];
}

export interface WalkOptions {
  // Folder names pruned at every depth during the walk, never listed: what is under one (dot entries included) is never
  // returned (PR #44 review 2, T18).
  skipNames?: readonly string[];
  // The caller's own filter of the matched files: it decides a `name` gap too, so a file the caller never asks for (a
  // note under `src/**`) is no gap of its walk.
  keep?: (file: string) => boolean;
  // With `keep`: true when it rejects every file right in this folder, so a folder no glob reaches deeper in is no gap.
  rejectsIn?: (dir: string) => boolean;
  // Answer `linkedFolders` too (LinkedRepoWalk). Asked for, as each link then costs a look at its target.
  linkedFolders?: boolean;
  // The check run the walk is part of (AdapterContext.run): what the file system said of an accented name is kept for it.
  run?: object;
}

// The file the macOS Finder puts in a folder with an icon of its own: the system's, never a project's, so no gap. It holds
// no data (the icon is in its resource fork, and git keeps it empty on every host); one with content is somebody's file.
const isFinderIcon = async (root: string, rel: string): Promise<boolean> =>
  path.posix.basename(rel) === 'Icon\r' && (await fsp.lstat(path.join(root, ...rel.split('/'))).then((s) => s.isFile() && s.size === 0, () => false));

// The folder on the way to `rel` that blocks: the first one, from the root ('') down, that can't be entered; null when each
// can be. One below it can't be judged, and its own mode may be fine. Each is asked for itself, whether it may be searched,
// never judged by a look at what it holds, which the access list of that can refuse too. Null also where that can't be told:
// a folder is gone, a link by now, its own data can't be read, or the platform has no such permission (Windows).
async function closedAbove(root: string, rel: string): Promise<{ path: string; code: string } | null> {
  if (rel === '') return null;
  const segs = rel.split('/');
  for (let n = 0; n < segs.length; n++) {
    const dir = path.join(root, ...segs.slice(0, n));
    if (!(await fsp.lstat(dir).then((s) => s.isDirectory(), () => false))) return null;
    const code = refusedCode(await fsp.access(dir, fsp.constants.X_OK).then(() => null, (e: unknown) => e));
    if (code !== null) return { path: segs.slice(0, n).join('/'), code };
  }
  return null;
}

// The topmost part of a path that is no repo path: itself, or the folder a person renames.
function oddPart(rel: string): string {
  const segs = rel.split('/');
  return segs.map((_, i) => segs.slice(0, i + 1).join('/')).find((p) => !isRepoPath(p))!;
}

// The gap of a folder that can't be entered. Whether it can be listed only words it.
async function closedGap(root: string, closed: { path: string; code: string }): Promise<RepoGap> {
  const abs = path.join(root, ...closed.path.split('/'));
  const listed = await fsp.readdir(abs).then(() => true, () => false);
  return { path: closed.path === '' ? '.' : closed.path, kind: 'folder', why: 'unreadable', code: closed.code, ...(listed ? { listed } : {}), ...(await entryFacts(abs, 'folder')) };
}

// The gap of the folder `rel` ('' for the root) whose listing was refused with `code`: the folder on the way that can't be
// entered, its name when no repo path can hold it (renamed first, then read), else the folder itself.
async function unlistedGap(root: string, rel: string, code: string): Promise<RepoGap> {
  const closed = await closedAbove(root, rel);
  if (closed !== null && (closed.path === '' || isRepoPath(closed.path))) return closedGap(root, closed);
  if (rel !== '' && !isRepoPath(rel)) return { path: oddPart(rel), kind: 'folder', why: 'name' };
  return { path: rel === '' ? '.' : rel, kind: 'folder', why: 'unreadable', code, ...(await entryFacts(path.join(root, ...rel.split('/')), 'folder')) };
}

const refusedCode = (err: unknown): string | null => {
  const code = codeOf(err);
  return code === 'EACCES' || code === 'EPERM' ? code : null;
};

/**
 * For a search that lists folders itself (project detection, issue #253: it looks two levels deep, or stops at the first
 * answer, where walkRepo reads the whole tree): what a failed listing of the folder `rel` ('.' for the root) means, as the
 * walk would say it. Null when a permission did not refuse it: the caller decides on any other error.
 */
export async function listingGap(root: string, rel: string, err: unknown): Promise<RepoGap | null> {
  const code = refusedCode(err);
  return code === null ? null : unlistedGap(root, rel === '.' ? '' : rel, code);
}

/**
 * The same for a failed read of `file`: the folder on its way that can't be entered, one gap for every read below it, or
 * null when each can be: then the file itself is refused, and what that means is the caller's to say.
 */
export async function readingGap(root: string, file: string, err: unknown): Promise<RepoGap | null> {
  if (refusedCode(err) === null) return null;
  const closed = await closedAbove(root, file);
  return closed === null ? null : closedGap(root, closed);
}

const byGapPath = (a: RepoGap, b: RepoGap) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);

/** Gaps met one by one or by several searches: each place once, sorted by path. */
export const gapsOnce = (gaps: readonly RepoGap[]): RepoGap[] => [...new Map(gaps.map((g) => [g.path, g])).values()].sort(byGapPath);

/** A path as a message quotes it: where it starts and ends is plain, and a control character in it is an escape. */
export const quoted = (p: string) => JSON.stringify(p).replaceAll('\u007f', '\\u007f');

/** A gap's place as a message names it. */
export const gapName = (gap: RepoGap): string => (gap.why === 'name' ? quoted(gap.path) : gap.path === '.' ? "the project's root folder" : gap.path);

/** What is wrong there, after its name: `can't be listed (EACCES)`. */
export function gapFault(gap: RepoGap): string {
  if (gap.why === 'unreadable' && gap.kind === 'file') return `${gap.link ? 'leads to a file that ' : ''}can't be read (${gap.code})`;
  if (gap.why === 'unreadable') return `can't be ${gap.listed ? 'entered' : 'listed'} (${gap.code})`;
  if (/[\u0000-\u001f\u007f]/.test(gap.path)) return 'has a control character in its name';
  if (gap.path.includes('\\')) return 'has a backslash in its name';
  return 'has a name that starts like a Windows drive';
}

/** What is wrong at a gap, without what follows from it or what to do: `src/a can't be listed (EACCES)`. */
export const gapProblem = (gap: RepoGap): string => `${gapName(gap)} ${gapFault(gap)}`;

/** walkRepoWhole's refusal: every gap, for the caller to word with what to do about it. */
export class WalkGapError extends Error {
  readonly gaps: readonly RepoGap[];
  constructor(gaps: readonly RepoGap[]) {
    super(gaps.map(gapProblem).join(', '));
    this.name = 'WalkGapError';
    this.gaps = gaps;
  }
}

// `{`, `(` and `[` each closed in `seg`: a group that spans a `/` leaves its segments unbalanced.
const balanced = (seg: string) => ['{}', '()', '[]'].every(([open, close]) => seg.split(open!).length === seg.split(close!).length);

// The segments of `glob` that could match right below the folder `dir`, by index; null when its segments can't be told
// apart (a `\`, a group across `/`, a brace holding `**`). `**` spans folders whose name has no leading dot, as
// matchesGlob reads it.
function segmentsBelow(dir: string, g: readonly string[]): number[] | null {
  const glob = g.join('/');
  if (glob.includes('\\') || g.some((s) => !balanced(s) || (s !== '**' && s.includes('**') && /[{(]/.test(s)))) return null;
  const d = dir === '' ? [] : dir.split('/');
  // the glob positions reachable after each folder: a set, so many `**` cost no more than segments times positions
  let at = new Set([0]);
  const skipStars = (set: Set<number>) => {
    for (const j of set) if (g[j] === '**') set.add(j + 1); // a Set visits what is added while it is walked
    return set;
  };
  skipStars(at);
  for (const name of d) {
    const next = new Set<number>();
    for (const j of at) {
      if (j >= g.length) continue;
      if (g[j] === '**') {
        if (!name.startsWith('.')) next.add(j);
      } else if (path.posix.matchesGlob(name, g[j]!)) next.add(j + 1);
    }
    at = skipStars(next);
  }
  return [...at].filter((j) => j < g.length);
}

/**
 * True when a file somewhere below the folder `dir` ('' for the root) could match `glob`. A glob whose segments can't be
 * told apart could match anywhere; one that ends in `/` names folders only, so no file.
 */
export function reachesBelow(dir: string, glob: string): boolean {
  if (glob.endsWith('/')) return false;
  const at = segmentsBelow(dir, glob.split('/'));
  return at === null || at.length > 0;
}

// True when `glob` could match a file in a folder below `dir`, not only one right in it.
function reachesDeeper(dir: string, glob: string): boolean {
  const g = glob.split('/');
  const at = segmentsBelow(dir, g);
  return at === null || at.some((j) => j < g.length - 1 || g[j] === '**');
}

const under = (rel: string, dir: string) => dir === '' || rel === dir || rel.startsWith(`${dir}/`);

// The folders the excludes of the form `<literal>/**` name: the walk never enters one.
const prunedBy = (exclude: readonly string[]) =>
  exclude.filter((g) => g.endsWith('/**') && g.slice(0, -3).split('/').every(isLiteral) && isRepoPath(g.slice(0, -3))).map((g) => g.slice(0, -3));

// A segment that matches no name with a leading dot: `**`, or one that starts with a plain character or a wildcard and
// holds no group (`*(.)a`).
const neverDotted = (seg: string) => seg === '**' || (/^[\w*?-]/.test(seg) && !seg.includes('('));

// True when an exclude `**/<name>/**` names the folder `dir` or one on its way. matchesGlob reads such an exclude as every path
// below a folder of that name but one with a dot name after it, or before it: so it takes out a plain file right in `dir`, and
// every file a glob could find below it when the glob finds no dotfile there (noDotBelow).
const namesFolder = (dir: string, exclude: string): boolean =>
  dir !== '' && exclude.startsWith('**/') && exclude.endsWith('/**') && !exclude.slice(3, -3).includes('/') && isLiteral(exclude.slice(3, -3)) && path.posix.matchesGlob(`${dir}/x`, exclude);

// True when the segments of `glob` still to match below `dir`, which it reaches, match no name with a leading dot.
function noDotBelow(dir: string, glob: string): boolean {
  const g = glob.split('/');
  const at = segmentsBelow(dir, g);
  return at !== null && g.slice(Math.min(...at)).every(neverDotted);
}

/**
 * True when a walk of `globs` less `exclude` could find a file below the folder `dir` ('' for the root), so that not
 * reading it is a gap. An exclude rules a folder out where the walk prunes it (`<literal>/**`), or where it names a folder at
 * any depth and the glob could find no dotfile there (noDotBelow); any other, such as one with a wildcard before its last `**`,
 * takes files out one by one and may keep one there (a dotfile).
 * A glob an exclude repeats word for word finds nothing; one glob inside another is not told, and counts.
 */
export function couldReach(dir: string, globs: readonly string[], exclude: readonly string[] = []): boolean {
  const named = exclude.some((x) => namesFolder(dir, x));
  return globs.some((g) => !exclude.includes(g) && reachesBelow(dir, g) && !(named && noDotBelow(dir, g))) && !prunedBy(exclude).some((d) => under(dir, d));
}

/**
 * True when a walk of `globs` less `exclude`, with the caller's filter `keep`, would answer `file` if it is there. As written,
 * like couldReach: for a path of a repository and globs a person typed, ask repoPaths.
 */
export function takesFile(file: string, globs: readonly string[], exclude: readonly string[] = [], keep: (file: string) => boolean = () => true): boolean {
  const matches = (g: string) => path.posix.matchesGlob(file, g);
  return globs.some(matches) && !exclude.some(matches) && !prunedBy(exclude).some((d) => under(file, d)) && keep(file);
}

// ---- one name in two Unicode forms (issues #277 and #296) ----
//
// `\u00e9` is one character (NFC) or `e` and an accent (NFD). macOS keeps the form a name was made with and finds it by either;
// most Linux volumes keep the two apart, as two entries; git usually gives NFC. So a path matches a glob as written, or when
// both match in one form and the file system finds the path's own entry by its other spelling. It is asked about the path, never
// the glob, so a wildcard may stand anywhere, and only where the answer hangs on it: an ASCII path costs no call.
const ASCII = /^[\u0000-\u007f]*$/;
const nfc = (s: string): string => s.normalize('NFC');
const nfd = (s: string): string => s.normalize('NFD');
// The ways a path is compared with a glob, both put in one form: as they are written, in NFC, in NFD. The last is for a
// wildcard that counts characters: `Caf??` is the folder `Cafe\u0301`, and so also `Caf\u00e9` where the two are one.
const FORMS = [(s: string) => s, nfc, nfd] as const;
type Form = 0 | 1 | 2;

/**
 * What the file system says of two spellings of one path: `one` entry, `two` (both there and different, or one there and
 * the other not), `gone` (neither is there), or `unknown` (a lookup failed, or the volume gives no inode), which shows nothing.
 * Equal numbers show one entry only where it can have no second name: a folder, or a file with one link. For a file with more,
 * the listing of its folder (`namesIn`, null when it is refused) tells whether both spellings are names of it.
 */
export function sameEntry(root: string, own: string, other: string, namesIn = (dir: string) => namesOf(root, dir)): 'one' | 'two' | 'gone' | 'unknown' {
  const at = (rel: string) => path.join(root, ...rel.split('/'));
  const look = (rel: string): BigIntStats | 'absent' | 'unknown' => {
    try {
      return lstatSync(at(rel), { bigint: true });
    } catch (err) {
      return ['ENOENT', 'ENOTDIR'].includes(String(codeOf(err))) ? 'absent' : 'unknown';
    }
  };
  const [a, b] = [look(own), look(other)];
  if (a === 'unknown' || b === 'unknown') return 'unknown';
  if (a === 'absent' || b === 'absent') return a === b ? 'gone' : 'two';
  if (a.ino === 0n || b.ino === 0n) return 'unknown';
  if (a.dev !== b.dev || a.ino !== b.ino) return 'two';
  if (a.isDirectory() || a.nlink === 1n) return 'one';
  const [dir, otherDir] = [path.posix.dirname(own), path.posix.dirname(other)];
  if (dir !== otherDir) {
    const dirs = sameEntry(root, dir, otherDir, namesIn);
    if (dirs !== 'one') return dirs;
  }
  const [name, otherName] = [path.posix.basename(own), path.posix.basename(other)];
  if (name === otherName) return 'one';
  const names = namesIn(dir);
  if (names === null) return 'unknown';
  return names.has(name) && names.has(otherName) ? 'two' : 'one';
}

// The names in the folder `dir`, or null when it can't be listed.
function namesOf(root: string, dir: string): ReadonlySet<string> | null {
  try {
    return new Set(readdirSync(path.join(root, ...dir.split('/'))));
  } catch {
    return null;
  }
}

/** How a repository's paths compare with globs and with each other, in either Unicode form of a name (repoPaths). */
export interface RepoPaths {
  /** Whether one of `globs` matches `file`. Counts where nothing tells whether the two forms are one entry. */
  matches(file: string, globs: readonly string[]): boolean;
  /**
   * The same of exclude globs. Does not count where nothing tells, nor for a wildcard that fits only the decomposed spelling
   * of a path given in the other (`Cafe*` for `Caf\u00e9`), which nobody may have meant: the file is then checked.
   */
  leavesOut(file: string, exclude: readonly string[]): boolean;
  /** takesFile, in either form. */
  takes(file: string, globs: readonly string[], exclude?: readonly string[], keep?: (file: string) => boolean): boolean;
  /** couldReach, in either form. */
  reaches(dir: string, globs: readonly string[], exclude?: readonly string[]): boolean;
  /** Those of `paths`, each as a walk lists it, that one of `files` names; counts where nothing tells. */
  named(paths: readonly string[], files: readonly string[]): string[];
  /** The other way round, for many questions of the same `paths`, which are read once: those of them that a name asked for names. */
  finder(paths: readonly string[]): (asked: string) => string[];
}

// What a walk asks too.
interface WalkPaths extends RepoPaths {
  /**
   * `test` of the path against one of `globs` (by its index) as written, or with both in one form (`test` is told which) where
   * the spellings count as one entry. Each is tried as written first: a path one of them fits so is asked nothing about. `sure`,
   * for an exclude: only where the file system shows it, and never in NFD (leavesOut).
   */
  fits(rel: string, globs: readonly string[], sure: boolean, test: (rel: string, form: Form, i: number) => boolean): boolean;
  /** Whether the entry `name` of the folder `dir` ('' for the root) counts as the one `asked` names. */
  isEntry(dir: string, name: string, asked: string): boolean;
}

// The names a glob starts with, up to its first segment with a wildcard: each is the spelling asked for of that part of a path.
function literalStart(glob: string): string[] {
  const segs = glob.split('/');
  const magic = segs.findIndex((s) => !isLiteral(s));
  return magic === -1 ? segs : segs.slice(0, magic);
}

function pathsOf(root: string): WalkPaths {
  const asked = new Map<string, ReturnType<typeof sameEntry>>();
  const listings = new Map<string, ReadonlySet<string> | null>(); // of the folders with a file that has a second name
  const namesIn = (dir: string) => {
    const names = listings.has(dir) ? listings.get(dir)! : namesOf(root, dir);
    listings.set(dir, names);
    return names;
  };
  // Whether the part of a path that ends in its segment `i` is the same entry with `other` for that name, in the folder as spelled.
  const ask = (segs: readonly string[], i: number, other: string) => {
    const above = segs.slice(0, i);
    const [own, as] = [[...above, segs[i]!].join('/'), [...above, other].join('/')];
    const key = `${own}\0${as}`;
    const said = asked.get(key) ?? sameEntry(root, own, as, namesIn);
    asked.set(key, said);
    return said;
  };
  // the other form of a name, or null when it has none
  const otherForm = (seg: string): string | null => {
    const other = nfc(seg) === seg ? nfd(seg) : nfc(seg);
    return other === seg ? null : other;
  };
  // Whether `rel` is the same entry in the spelling asked for. Each name is asked for itself, from the root down: two files that
  // are one by a hard link are not one path where their folders are two. Where the spelling of a name is known (`typed`), exactly
  // that pair is asked, and nothing where it is written the same: volumes with different rules may lie on one path. Below a
  // wildcard no spelling is known, so each name with another form is asked by that.
  const forms = (rel: string, typed: readonly string[]): 'one' | 'two' | 'unknown' => {
    const segs = rel.split('/');
    let answer: 'one' | 'two' = 'two'; // no name to ask about: the spellings are what they are
    for (const [i, seg] of segs.entries()) {
      const other = i < typed.length ? typed[i]! : otherForm(seg);
      if (other === null || other === seg) continue;
      const said = ask(segs, i, other);
      if (said === 'gone') {
        // nothing is there to ask: the nearest name above it that has two forms tells what the volume does with them
        for (let j = i - 1; j >= 0; j--) {
          const form = otherForm(segs[j]!);
          const above = form === null ? 'gone' : ask(segs, j, form);
          if (above !== 'gone') return above;
        }
        return 'unknown';
      }
      if (said !== 'one') return said;
      answer = 'one';
    }
    return answer;
  };
  // `sure`: only where the file system shows one entry; else also where nothing tells
  const counts = (said: ReturnType<typeof forms>, sure: boolean): boolean => (sure ? said === 'one' : said !== 'two');
  const fits: WalkPaths['fits'] = (rel, globs, sure, test) => {
    if (globs.some((_, i) => test(rel, 0, i))) return true;
    if (globs.length === 0 || ASCII.test(rel)) return false;
    const [composed, decomposed] = [nfc(rel), sure ? null : nfd(rel)];
    return globs.some((g, i) => (test(composed, 1, i) || (decomposed !== null && test(decomposed, 2, i))) && counts(forms(rel, literalStart(g)), sure));
  };
  const hits = (file: string, globs: readonly string[], sure: boolean) =>
    fits(file, globs, sure, (f, form, i) => path.posix.matchesGlob(f, FORMS[form](globs[i]!)));
  // an exclude `<literal>/**` takes out the folder it names, whatever is below: so that folder alone is asked for
  const pruned = (rel: string, exclude: readonly string[]) => {
    const dirs = prunedBy(exclude);
    return dirs.some((d) => under(rel, d)) || dirs.some((d) => fits(rel.split('/').slice(0, d.split('/').length).join('/'), [d], true, (f, form) => f === FORMS[form](d)));
  };
  const matches: RepoPaths['matches'] = (file, globs) => hits(file, globs, false);
  const leavesOut: RepoPaths['leavesOut'] = (file, exclude) => hits(file, exclude, true);
  // the names of a list with an accent, by their NFC
  const accented = (list: readonly string[]) => {
    const byName = new Map<string, string[]>();
    for (const f of new Set(list)) {
      if (ASCII.test(f)) continue;
      const alike = byName.get(nfc(f));
      if (alike) alike.push(f);
      else byName.set(nfc(f), [f]);
    }
    return (name: string): readonly string[] => (ASCII.test(name) ? [] : (byName.get(nfc(name)) ?? []));
  };
  const names = (listed: string, other: string) => listed === other || counts(forms(listed, other.split('/')), false);
  return {
    fits,
    isEntry: (dir, name, other) => name === other || (nfc(name) === nfc(other) && counts(forms(dir === '' ? name : `${dir}/${name}`, [...(dir === '' ? [] : dir.split('/')), other]), false)),
    matches,
    leavesOut,
    takes: (file, globs, exclude = [], keep = () => true) => matches(file, globs) && !leavesOut(file, exclude) && !pruned(file, exclude) && keep(file),
    reaches: (dir, globs, exclude = []) => {
      // whether an exclude names the folder: asked only where a glob reaches it
      const out = () => fits(dir, exclude, true, (d, form, i) => namesFolder(d, FORMS[form](exclude[i]!)));
      // what is still to match below is asked in each form that reaches the folder, and only in those
      const finds = (of: readonly string[]) =>
        fits(dir, of, false, (d, form, i) => {
          const g = FORMS[form](of[i]!);
          return reachesBelow(d, g) && !(noDotBelow(d, g) && out());
        });
      // a glob that is also an exclude finds nothing where the exclude reaches the folder too: not in NFD, nor where nothing tells
      const both = globs.filter((g) => exclude.includes(g));
      const repeated = (g: string) => fits(dir, [g], true, (d, form) => reachesBelow(d, FORMS[form](g)));
      return (finds(globs.filter((g) => !exclude.includes(g))) || both.some((g) => !repeated(g) && finds([g]))) && !pruned(dir, exclude);
    },
    named: (paths, files) => {
      const [written, alike] = [new Set(files), accented(files)];
      return paths.filter((p) => written.has(p) || alike(p).some((f) => names(p, f)));
    },
    finder: (paths) => {
      const [written, alike] = [new Set(paths), accented(paths)];
      return (f) => (ASCII.test(f) ? (written.has(f) ? [f] : []) : alike(f).filter((p) => names(p, f)));
    },
  };
}

const kept = new WeakMap<object, Map<string, WalkPaths>>();
const walkPaths = (root: string, run?: object): WalkPaths => {
  if (run === undefined) return pathsOf(root);
  const byRoot = kept.get(run) ?? new Map<string, WalkPaths>();
  kept.set(run, byRoot);
  const paths = byRoot.get(root) ?? pathsOf(root);
  byRoot.set(root, paths);
  return paths;
};

/**
 * The one place a repository's path is compared with a glob or with another path of it, in either Unicode form of a name.
 * What the file system says of a name is asked once, and kept for `run` (AdapterContext.run) or, without it, for this answer.
 */
export const repoPaths = (root: string, run?: object): RepoPaths => walkPaths(root, run);

/** Whether the link `rel` leads to a folder, or to what can't be told. Only the kind of its target is asked, never what it holds. */
const leadsToFolder = (root: string, rel: string): Promise<boolean> =>
  fsp.stat(path.join(root, ...rel.split('/'))).then((s) => s.isDirectory(), () => true);

/**
 * The repo's regular files that match one of `globs` and none of `exclude` (`path.posix.matchesGlob`), as sorted
 * repo-relative POSIX paths, each as the disk spells it, whichever Unicode form a glob holds (RepoPaths). Excludes win over includes. An exclude of the form `<literal>/**` removes that whole
 * directory, dot entries included (`dist/**` also removes `dist/.cache/x`, which matchesGlob alone would keep):
 * excluding a folder means the folder. `node_modules` and the root's `.git` are always left out. A directory that is
 * gone is skipped. One that can't be read (EACCES, EPERM), a glob's start directory too, is a gap when one of the globs
 * could match below it (couldReach); where the folder around it can't be entered, that one is the gap. So is a
 * matching name that is no repo path.
 */
export async function walkRepo(root: string, globs: readonly string[], exclude: readonly string[], options: WalkOptions & { linkedFolders: true }): Promise<LinkedRepoWalk>;
export async function walkRepo(root: string, globs: readonly string[], exclude?: readonly string[], options?: WalkOptions): Promise<RepoWalk>;
export async function walkRepo(root: string, globs: readonly string[], exclude: readonly string[] = [], options: WalkOptions = {}): Promise<RepoWalk | LinkedRepoWalk> {
  const skipNames = new Set(options.skipNames ?? []);
  // `<literal>/**` excludes prune their directory; the others are matched per file
  const prunedDirs = prunedBy(exclude);
  const matchedExcludes = exclude.filter((g) => !(g.endsWith('/**') && prunedDirs.includes(g.slice(0, -3))));
  const paths = walkPaths(root, options.run);
  const prunes = (rel: string) => paths.fits(rel, prunedDirs, true, (r, form, i) => r === FORMS[form](prunedDirs[i]!));
  const skipDir = (rel: string, name: string) => name === 'node_modules' || rel === '.git' || prunes(rel) || skipNames.has(name);

  // One listing per directory per call. A directory that is gone lists nothing; so does one that can't be read, which is
  // kept in `unlisted` for the gaps.
  const listed = new Map<string, Dirent[] | null>();
  const unlisted = new Map<string, string>();
  const list = async (rel: string): Promise<Dirent[] | null> => {
    if (listed.has(rel)) return listed.get(rel)!;
    let entries: Dirent[] | null = null;
    try {
      entries = await fsp.readdir(rel === '' ? root : path.join(root, ...rel.split('/')), { withFileTypes: true });
    } catch (err) {
      const code = codeOf(err);
      if (code === 'EACCES' || code === 'EPERM') unlisted.set(rel, code);
      else if (code !== 'ENOENT' && code !== 'ENOTDIR') throw err;
    }
    listed.set(rel, entries);
    return entries;
  };
  const linksOnWay: string[] = []; // the links that kept the walk from a glob's start
  // `start` as the disk spells it, when every segment is a real directory of that name (no symlink, nothing pruned): with
  // exactly that name, or with its other Unicode form where both are one entry. Else null.
  const realDir = async (start: string): Promise<string | null> => {
    let dir = '';
    for (const seg of start === '' ? [] : start.split('/')) {
      const below = (name: string) => (dir === '' ? name : `${dir}/${name}`);
      const entries = await list(dir);
      const entry = entries?.find((e) => e.name === seg) ?? (ASCII.test(seg) ? undefined : entries?.find((e) => paths.isEntry(dir, e.name, seg)));
      if (entry === undefined) return null;
      const rel = below(entry.name);
      if (entry.isSymbolicLink()) linksOnWay.push(rel);
      if (!entry.isDirectory() || skipDir(rel, entry.name)) return null;
      dir = rel;
    }
    return dir;
  };

  interface Plan { glob: string; start: string; suffixes: string[] }
  // each glob in each of the FORMS, for a path in the same one
  type Plans = readonly Plan[];
  const formsOf = (glob: string, start = ''): Plans => FORMS.map((to) => ({ glob: to(glob), start: to(start), suffixes: suffixesOf(to(glob)) }));
  const plans: Plans[] = [];
  const from = new Set<string>(); // where the walk starts, as the disk spells it
  const contained: string[] = []; // the globs whose start is a repo path: the ones a folder can be a gap of
  for (const glob of globs) {
    const start = startOf(glob);
    if (start === null) continue;
    contained.push(glob);
    const dir = await realDir(start);
    if (dir === null) continue;
    from.add(dir);
    plans.push(formsOf(glob, start));
  }
  const starts = [...from];
  const walkFrom = starts.filter((s) => !starts.some((o) => o !== s && under(s, o)));

  const found: string[] = [];
  const linkEntries: string[] = [];
  const visit = async (dir: string): Promise<void> => {
    for (const e of (await list(dir)) ?? []) {
      const rel = dir === '' ? e.name : `${dir}/${e.name}`;
      if (rel === '.git') continue; // the root's .git, a directory or (in a worktree) a file
      if (e.isDirectory()) {
        if (!skipDir(rel, e.name)) await visit(rel);
      } else if (e.isFile()) {
        found.push(rel); // a symlink is neither: never followed, never returned
      } else if (e.isSymbolicLink()) {
        linkEntries.push(rel);
      }
    }
  };
  for (const start of walkFrom) {
    if (!(await list(start))) continue; // a missing root, or a start that can't be read
    try {
      await resolveInside(root, start === '' ? '.' : start);
    } catch (err) {
      if (err instanceof UnsafePathError) continue;
      throw err;
    }
    await visit(start);
  }

  const passes = (rel: string, { glob, start, suffixes }: Plan) => {
    if (!under(rel, start)) return false;
    const name = rel.slice(rel.lastIndexOf('/') + 1).toLowerCase();
    return suffixes.some((s) => name.endsWith(s)) && path.posix.matchesGlob(rel, glob);
  };
  const excludePlans = matchedExcludes.map((g) => formsOf(g));
  const fitting = (of: readonly Plans[], sure: boolean) => {
    const typed = of.map((p) => p[0]!.glob);
    return (rel: string) => paths.fits(rel, typed, sure, (r, form, i) => passes(r, of[i]![form]!));
  };
  const [included, excluded] = [fitting(plans, false), fitting(excludePlans, true)];
  const matches = (rel: string) =>
    included(rel) &&
    !excluded(rel) &&
    (options.keep === undefined || options.keep(rel));
  const matched = (list: string[]): string[] => [...new Set(list.filter((rel) => isRepoPath(rel) && matches(rel)))].sort();

  // Whether a file the caller wants could be below a folder the walk did not read.
  const reached = (rel: string) => paths.reaches(rel, contained, exclude) && !(options.rejectsIn?.(rel) && !paths.fits(rel, contained, false, (r, form, i) => reachesDeeper(r, FORMS[form](contained[i]!))));
  const gaps: RepoGap[] = [];
  for (const rel of found) {
    if (isRepoPath(rel) || !matches(rel) || (await isFinderIcon(root, rel))) continue;
    const at = oddPart(rel);
    gaps.push({ path: at, kind: at === rel ? 'file' : 'folder', why: 'name' });
  }
  for (const [rel, code] of unlisted) {
    if (!reached(rel)) continue;
    gaps.push(await unlistedGap(root, rel, code));
  }
  const walk: RepoWalk = { files: matched(found), links: matched(linkEntries), gaps: gapsOnce(gaps) };
  if (!options.linkedFolders) return walk;
  const linkedFolders: string[] = [];
  for (const rel of [...new Set([...linkEntries, ...linksOnWay])].sort()) {
    if (!isRepoPath(rel) || skipDir(rel, path.posix.basename(rel)) || !reached(rel)) continue;
    if (await leadsToFolder(root, rel)) linkedFolders.push(rel);
  }
  return { ...walk, linkedFolders };
}

/** `walkRepo` for a caller that needs every file: any gap is a WalkGapError that names them all. */
export async function walkRepoWhole(root: string, globs: readonly string[], exclude: readonly string[] = [], options: WalkOptions = {}): Promise<Omit<RepoWalk, 'gaps'>> {
  const { files, links, gaps } = await walkRepo(root, globs, exclude, options);
  if (gaps.length > 0) throw new WalkGapError(gaps);
  return { files, links };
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
