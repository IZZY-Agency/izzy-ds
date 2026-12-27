// Read-only detection (Plan 3 Task 4): which agents and platforms a repo has, and which package manager installs in
// its package directory. Nothing here writes. It is also the one gate on `packageDir` (safePackageDir), which later lands
// in run steps, hook and CI command text and printed commands: init (planWire and planSetup, through detectPackageManager,
// and assertPackageDir on the config's value before its first use) and sync (assertPackageDir on the config's value) gate
// it before they use it, and so must every later lifecycle command. The CI workflow renderer and the config schema accept
// more than this gate does (any isRepoPath); the commands never hand them more (PR #21 review).
import { lstat, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { alikeGaps, gapNote, gapPlace } from '../check/gaps.js';
import { withHint } from '../check/hints.js';
import type { Adapter } from '../core/adapter.js';
import { gapsOnce, type RepoGap } from '../core/glob.js';
import { readBytesCapped, readBytesSafe, readTextCapped, sha256 } from '../core/safe-fs.js';
import type { InstallGap, PackageManager } from '../core/seams.js';
import type { Platform } from '../core/types.js';
import { escapeControls } from './plan/diff.js';
import { isKitAuthoredPath } from './plan/paths.js';
import { PlanError } from './plan/types.js';
import type { AgentId } from './plan/types.js';

const isDirectory = (p: string) => stat(p).then((s) => s.isDirectory(), () => false);
const isFile = (p: string) => stat(p).then((s) => s.isFile(), () => false);

/** The agents whose marker is in `root`, in a fixed order; [] when none is found. */
export async function detectAgents(root: string): Promise<AgentId[]> {
  const at = (rel: string) => path.join(root, rel);
  const [claude, claudeMd, codex, agentsMd, cursor] = await Promise.all([
    isDirectory(at('.claude')),
    isFile(at('CLAUDE.md')),
    isDirectory(at('.codex')),
    isFile(at('AGENTS.md')),
    isDirectory(at('.cursor')),
  ]);
  const found: AgentId[] = [];
  if (claude || claudeMd) found.push('claude-code');
  if (codex || agentsMd) found.push('codex');
  if (cursor) found.push('cursor');
  return found;
}

/**
 * A folder detection could not look in, or a project file it could not read, and the platforms whose search it left
 * incomplete, in the adapters' order.
 */
export interface DetectionGap extends RepoGap {
  platforms: Platform[];
}

export interface DetectedPlatforms {
  platforms: Platform[]; // whose adapter detects the repo, in the adapters' order
  gaps: DetectionGap[]; // the folders and project files any adapter would have looked in and could not, each once
}

export async function detectPlatforms(root: string, adapters: readonly Adapter[]): Promise<DetectedPlatforms> {
  const platforms: Platform[] = [];
  const met: { platform: Platform; gaps: RepoGap[] }[] = [];
  for (const adapter of adapters) {
    if (platforms.includes(adapter.platform)) continue;
    const { found, gaps } = await adapter.detect(root);
    if (found) platforms.push(adapter.platform);
    met.push({ platform: adapter.platform, gaps });
  }
  return { platforms, gaps: detectionGaps(met) };
}

/** What several detections could not look at: each folder or file once, with the platforms it was met by. */
export function detectionGaps(met: readonly { platform: Platform; gaps: readonly RepoGap[] }[]): DetectionGap[] {
  const by = (path: string) => [...new Set(met.filter((m) => m.gaps.some((g) => g.path === path)).map((m) => m.platform))];
  return gapsOnce(met.flatMap((m) => m.gaps)).map((g) => ({ ...g, platforms: by(g.path) }));
}

const PLATFORM_NAMES: Record<Platform, string> = { web: 'web', ios: 'iOS', android: 'Android' };

// Which projects detection could not look for in a folder or a project file: another platform's may have been found in
// the folder by name.
function detectionNote(gap: DetectionGap): InstallGap {
  const names = gap.platforms.map((p) => PLATFORM_NAMES[p]);
  const list = names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} or ${names.at(-1)}`;
  const so = (several: boolean) => `izzy-ds could not look for ${list.startsWith('web') ? 'a' : 'an'} ${list} project ${gapPlace(gap, several)}`;
  return { gap, so: so(false), soOfSeveral: so(true), again: 'run this again' };
}

/**
 * What detection says of the folders it could not look in (issue #253) and the project files it could not read (issue #307):
 * one line for all that are alike, with the remedy once. `most`: how many of them a line names (gapNote); the report, a file,
 * names each, as it is the one place that says them.
 */
export const detectionLines = (gaps: readonly DetectionGap[], most?: number): string[] =>
  alikeGaps(gaps, (g) => g, (g) => g.platforms).map((alike) => gapNote([detectionNote(alike[0]!)], alike, most));

/**
 * A plan's notes of what could not be looked at: one line per folder or file, sorted, or for all that are alike, with
 * everything that follows from it, and the installers' platforms it is about. What detection says of a platform gives way to what its installer says of the folder.
 */
export function planGapNotes(detected: readonly DetectionGap[], installs: ReadonlyMap<Platform, readonly InstallGap[]>): { platforms: Platform[]; line: string }[] {
  const own = [...installs].flatMap(([platform, list]) => list.map((note) => ({ platform, note })));
  const places = gapsOnce([...detected, ...own.map((o) => o.note.gap)]).map((gap) => {
    const here = own.filter((o) => o.note.gap.path === gap.path);
    const left = (detected.find((g) => g.path === gap.path)?.platforms ?? []).filter((p) => !here.some((o) => o.platform === p));
    return {
      gap,
      platforms: [...new Set(here.map((o) => o.platform))],
      notes: [...(left.length === 0 ? [] : [detectionNote({ ...gap, platforms: left })]), ...here.map((o) => o.note)],
    };
  });
  const said = ({ platforms, notes }: (typeof places)[number]) => [platforms, notes.map(({ gap: _gap, ...note }) => note)];
  return alikeGaps(places, (p) => p.gap, said).map((alike) => ({ platforms: alike[0]!.platforms, line: gapNote(alike[0]!.notes, alike.map((p) => p.gap)) }));
}

/**
 * Refuses a detection that found no platform where it could not look everywhere: that is not a repository without one
 * (issue #253, the rule of #121). One that found a platform goes on, and its caller says each gap. `otherwise`: another way
 * on, where the command has one.
 */
export function assertLooked({ platforms, gaps }: DetectedPlatforms, otherwise = ''): void {
  if (platforms.length > 0 || gaps.length === 0) return;
  throw new PlanError('invalid', withHint(`no supported platform was detected, and izzy-ds could not look everywhere: ${detectionLines(gaps).join('\n')}`, otherwise));
}

export class PackageManagerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PackageManagerError';
  }
}

export interface PackageManagerInfo {
  pm: PackageManager;
  // repo-relative: the lockfile the install in packageDir rewrites (installLockfile): packageDir's own, or the root's of
  // the workspace that lists it (Codex re-check round 2 ruling)
  lockfile: string;
  packageManagerField: string | null; // package.json's `packageManager`, when it is a string
  // why planning can't tell which lockfile the install rewrites, or would rewrite one outside the repository: a conflict
  conflict?: string;
}

const SEGMENT = /^[A-Za-z0-9._-]+$/;
// What a pnpm or Yarn package.json must say for Corepack: the tool and an exact version, with its optional hash.
// `<pnpm|yarn>@<x.y.z>` with Corepack's optional `+sha<n>.<hex>`; the version core strict SemVer (package.ts, c/7)
const PACKAGE_MANAGER_FIELD = /^(pnpm|yarn)@(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(\+sha\d+\.[0-9a-f]+)?$/;
const LOCKFILES = ['bun.lock', 'bun.lockb', 'package-lock.json', 'pnpm-lock.yaml', 'yarn.lock'] as const;
const SHRINKWRAP = 'npm-shrinkwrap.json';
const shrinkwrapRefusal = (rel: (name: string) => string) =>
  `${rel(SHRINKWRAP)} isn't supported in izzy-ds 0.1 (npm reads and rewrites it instead of ${rel('package-lock.json')}); replace it with ${rel('package-lock.json')}`;
const LOCKFILE_OF: Readonly<Record<PackageManager, string>> = { npm: 'package-lock.json', pnpm: 'pnpm-lock.yaml', 'yarn-classic': 'yarn.lock', 'yarn-berry': 'yarn.lock' };

// `.` or `/`-joined segments of letters, digits, `.`, `_` and `-`, none of them `.` or `..`. The first character is never
// `-` either: the package manager would read `--prefix -x` as a flag, and the allowlist passes the directory as one.
// No segment ends in `.` or is a Windows device name (isKitAuthoredPath, the rule kit paths follow): Windows drops a
// trailing dot (`web.` is `web`) and opens the device for `nul` or `con.txt`.
// It also holds neither word the CI workflow renderer refuses (ci/workflow.ts: the hygiene gate refuses any workflow
// whose text holds them), so a packageDir that passes here also renders in the workflow scaffold writes (PR #21 review).
const CI_REFUSED_WORDS = ['secrets.', 'id-token'] as const;
function safePackageDir(dir: string): boolean {
  if (dir === '.') return true;
  if (dir.startsWith('-')) return false;
  return dir.split('/').every((s) => SEGMENT.test(s) && s !== '.' && s !== '..') && isKitAuthoredPath(dir);
}
// Why `dir` fails the gate, or null when it passes.
function packageDirProblem(dir: string): string | null {
  if (!safePackageDir(dir)) {
    return `packageDir ${escapeControls(dir)} must be '.' or a relative path whose segments use only letters, digits, '.', '_' and '-'`;
  }
  const word = CI_REFUSED_WORDS.find((w) => dir.includes(w));
  return word === undefined
    ? null
    : `packageDir ${dir} can't hold \`${word}\`: the CI hygiene rules refuse any workflow whose text holds it; move the package to another folder`;
}

/**
 * The packageDir gate alone (see the header), for a command that uses a packageDir before, or without, detecting its
 * package manager: PlanError('invalid') naming the rule, with `where` the value came from (such as the config file).
 */
export function assertPackageDir(packageDir: string, where?: string): void {
  const problem = packageDirProblem(packageDir);
  if (problem !== null) throw new PlanError('invalid', `${problem}${where === undefined ? '' : ` (in ${where})`}`);
}

// `packageDir` as the file system resolves it, when that is not the way it is spelled (a symlinked folder, a symlink on
// the way, or another spelling a case- or normalization-insensitive volume reaches: `link` false): the repo-relative
// real path, or the absolute one when it leaves the repository. null when the folder is the one spelled, or absent.
async function linkedTo(root: string, dir: string): Promise<{ real: string; inside: boolean; link: boolean } | null> {
  if (dir === '.') return null;
  const base = await realpath(root);
  const real = await realpath(path.join(base, ...dir.split('/'))).catch(() => null);
  if (real === null || real === path.join(base, ...dir.split('/'))) return null;
  let link = false;
  const parts = dir.split('/');
  for (let i = 1; i <= parts.length && !link; i++) link = (await lstat(path.join(base, ...parts.slice(0, i))).catch(() => null))?.isSymbolicLink() ?? false;
  const rel = path.relative(base, real);
  if (rel === '') return { real: '.', inside: true, link };
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return { real, inside: false, link };
  return { real: rel.split(path.sep).join('/'), inside: true, link };
}

// What detection reads (package.json, .yarnrc.yml) is read never past this (PR #21 review); a file past it is refused
// naming its size, never taken for one that is missing or says something else. planWire reads package.json through it.
export const DETECT_MAX = 1024 * 1024;
/** `rel`'s text, read never past DETECT_MAX; PackageManagerError naming the size past it. Absence and other read errors pass through. */
export async function boundedText(root: string, rel: string): Promise<string> {
  const read = await readTextCapped(root, rel, DETECT_MAX);
  if (read.tooLarge) throw new PackageManagerError(`${rel} is larger than 1 MiB, the most izzy-ds reads of it; make it smaller`);
  return read.text;
}

// The `nodeLinker` a `.yarnrc.yml` sets: its value, undefined when the file doesn't set it, or null when the file isn't
// YAML (then the linker can't be shown to be one that makes node_modules/izzy-ds). A file that can't be read (too
// large, a link out of the repository) is refused naming it (PR #21 review), never taken for Plug'n'Play.
async function nodeLinkerIn(root: string, rel: string): Promise<unknown> {
  let text: string;
  try {
    text = await boundedText(root, rel);
  } catch (e) {
    if (e instanceof PackageManagerError) throw e;
    const why = (e as NodeJS.ErrnoException | null)?.code ?? (e instanceof Error ? e.message : String(e));
    throw new PackageManagerError(`${rel} can't be read (${escapeControls(why)}); make it a plain file inside the repository`);
  }
  try {
    const doc: unknown = parseYaml(text);
    return doc !== null && typeof doc === 'object' && Object.hasOwn(doc, 'nodeLinker') ? (doc as Record<string, unknown>).nodeLinker : undefined;
  } catch {
    return null;
  }
}

// Yarn reads `.yarnrc.yml` in the folder it runs in and in every parent folder, and the nearer file's setting wins
// (yarnpkg.com/configuration/yarnrc and the changelog, Context7 `/websites/yarnpkg`). True when the nearest file
// between packageDir and the repository root that sets `nodeLinker` sets `node-modules` or `pnpm`, the two linkers
// that create node_modules/izzy-ds; false for none (Plug'n'Play, Berry's default), `pnp`, or an unreadable file met first.
async function yarnLinkerOk(root: string, packageDir: string): Promise<boolean> {
  const segments = packageDir === '.' ? [] : packageDir.split('/');
  for (let depth = segments.length; depth >= 0; depth--) {
    const rel = [...segments.slice(0, depth), '.yarnrc.yml'].join('/');
    if (!(await isFile(path.join(root, rel)))) continue;
    const linker = await nodeLinkerIn(root, rel);
    if (linker === undefined) continue;
    return linker === 'node-modules' || linker === 'pnpm';
  }
  return false;
}

// The major version of a valid `yarn@<x.y.z>` packageManager field, or null for any other value.
function yarnMajor(field: string | null): number | null {
  if (field === null || !PACKAGE_MANAGER_FIELD.test(field) || !field.startsWith('yarn@')) return null;
  return Number(/^yarn@(\d+)\./.exec(field)![1]);
}

/**
 * The package manager of the package directory, by its lockfile (`package-lock.json` npm, `pnpm-lock.yaml` pnpm,
 * `yarn.lock` Yarn: classic for a `yarn@1.x.y` packageManager field, Berry for 2 or higher; with no valid field, Berry
 * when `.yarnrc.yml` is in packageDir, else classic). Reads under `<root>/<packageDir>`, and for Berry the
 * `.yarnrc.yml` of each folder from there up to the root. Throws
 * PackageManagerError, with a message that names the way out, for an unsafe or linked packageDir, no lockfile, Bun,
 * several lockfiles, Plug'n'Play and a pnpm or Yarn project without an exact `packageManager` field.
 */
export async function detectPackageManager(root: string, packageDir = '.'): Promise<PackageManagerInfo> {
  const problem = packageDirProblem(packageDir);
  if (problem !== null) throw new PackageManagerError(problem);
  const linked = await linkedTo(root, packageDir);
  if (linked !== null) {
    throw new PackageManagerError(
      !linked.link && linked.inside
        ? `packageDir ${packageDir} is spelled ${escapeControls(linked.real)} on disk; set packageDir to ${escapeControls(linked.real)}`
        : linked.inside
        ? `packageDir ${packageDir} is a symlink to ${escapeControls(linked.real)}; set packageDir to ${escapeControls(linked.real)}`
        : `packageDir ${packageDir} is a symlink to ${escapeControls(linked.real)}, outside the repository`,
    );
  }
  const rel = (name: string) => (packageDir === '.' ? name : `${packageDir}/${name}`);
  const dir = path.join(root, ...(packageDir === '.' ? [] : packageDir.split('/')));
  // A lockfile is taken as it is named: the install rewrites it in place, and through a symlink it would rewrite the
  // file the link leads to (another project's, perhaps outside the repository), so a linked one is refused (PR #21 review).
  const present: (typeof LOCKFILES)[number][] = [];
  for (const name of [...LOCKFILES, SHRINKWRAP] as const) {
    const st = await lstat(path.join(dir, name)).catch(() => null);
    if (st?.isSymbolicLink()) throw new PackageManagerError(`${rel(name)} is a symlink; the install rewrites it through the link, so make it a plain file`);
    if (name === SHRINKWRAP) {
      // npm reads and writes npm-shrinkwrap.json in preference to package-lock.json (docs.npmjs.com, npm-shrinkwrap-json)
      if (st !== null) throw new PackageManagerError(shrinkwrapRefusal(rel));
    } else if (st?.isFile()) present.push(name as (typeof LOCKFILES)[number]);
  }

  if (present.includes('bun.lock') || present.includes('bun.lockb')) throw new PackageManagerError("Bun isn't supported in izzy-ds 0.1");
  if (present.length === 0) {
    // a workspace member keeps no lockfile of its own: the workspace root's is the one its install rewrites
    const member = await memberOfWorkspace(root, packageDir);
    if (member !== null) return member;
    throw new PackageManagerError(
      'no lockfile found; izzy-ds installs as a pinned dev dependency, so create one first (npm install, pnpm install or yarn install)',
    );
  }
  if (present.length > 1) throw new PackageManagerError(`several lockfiles found (${present.join(', ')}); keep the one your team uses`);
  const lock = present[0]!;

  let field: string | null = null;
  try {
    const pkg: unknown = JSON.parse(await boundedText(root, rel('package.json')));
    const value = pkg !== null && typeof pkg === 'object' && Object.hasOwn(pkg, 'packageManager') ? (pkg as Record<string, unknown>).packageManager : undefined;
    if (typeof value === 'string') field = value;
  } catch (e) {
    if (e instanceof PackageManagerError) throw e; // past the cap: named, never read as a missing field
    // no package.json, or one that isn't JSON: no field; only pnpm and Yarn need one
  }

  let pm: PackageManager = lock === 'package-lock.json' ? 'npm' : 'pnpm';
  if (lock === 'yarn.lock') {
    // Corepack runs the version the field names, so its major decides: Yarn 1 ignores .yarnrc.yml, and Yarn 2+ is
    // Berry with or without one. Without a valid field the file decides, and the field check below refuses anyway.
    const major = yarnMajor(field);
    pm = major !== null ? (major >= 2 ? 'yarn-berry' : 'yarn-classic') : (await isFile(path.join(dir, '.yarnrc.yml'))) ? 'yarn-berry' : 'yarn-classic';
    if (pm === 'yarn-berry' && !(await yarnLinkerOk(root, packageDir))) {
      throw new PackageManagerError("Yarn Plug'n'Play isn't supported in 0.1; set nodeLinker: node-modules (or pnpm) in .yarnrc.yml");
    }
  }
  if (pm !== 'npm') {
    const tool = pm === 'pnpm' ? 'pnpm' : 'yarn';
    if (field === null || !PACKAGE_MANAGER_FIELD.test(field) || !field.startsWith(`${tool}@`)) {
      throw new PackageManagerError(
        `add "packageManager": "${tool}@<exact version>" to ${rel('package.json')} so CI installs that exact version through Corepack`,
      );
    }
  }
  const rewrites = await installLockfile(root, packageDir, pm);
  return 'lockfile' in rewrites ? { pm, lockfile: rewrites.lockfile, packageManagerField: field } : { pm, lockfile: rel(lock), packageManagerField: field, conflict: rewrites.conflict };
}

// Codex re-check round 2 ruling (workspaces): an install started in a workspace member rewrites the workspace root's
// lockfile, not the package's. What the tools do (ledger codex2/x/ws-probe*.txt: npm 10.9, pnpm 12.23, Yarn 1.22, each
// after a devDependency edit): pnpm and Yarn, started in a package the nearest workspace above lists, rewrite the
// workspace root's lockfile (pnpm: a folder its pnpm-workspace.yaml doesn't list writes its own); npm given
// `--prefix <packageDir>` (apply's form for every packageDir but '.') rewrites `<packageDir>/package-lock.json` whatever
// workspace lists it, and npm at '.' (no prefix) in a repo an outer workspace lists rewrites the outer lockfile.
const MARKER_CAP = 1024 * 1024;
// pattern syntax beyond literal segments, `*` and `**`: negations, braces, classes, `?` and escapes decide nothing here
const UNMATCHABLE = /[!?{}[\]\\]/;
type Marker = { file: string; patterns: string[] } | { file: string; unreadable: string };

// The workspace a folder declares for `kind` (pnpm: pnpm-workspace.yaml's `packages`; npm and Yarn: package.json's
// `workspaces`, a list or `{ packages: [...] }`), null when it declares none. Read with plain reads, capped: the folder
// may be above the repository.
async function markerAt(dir: string, kind: 'pnpm' | 'package'): Promise<Marker | null> {
  const name = kind === 'pnpm' ? 'pnpm-workspace.yaml' : 'package.json';
  const file = path.join(dir, name);
  const st = await lstat(file).catch(() => null);
  if (st === null) return null;
  const unreadable = { file, unreadable: `isn't a plain file of at most ${MARKER_CAP} bytes` };
  if (!st.isFile() || st.size > MARKER_CAP) return unreadable;
  // Codex re-check 3 S3-9: the cap holds on the descriptor read itself (readBytesCapped, contained in `dir`, no-follow),
  // so a marker swapped or grown after the lstat above costs at most MARKER_CAP + 1 bytes; the lstat only names the case
  let bytes: Uint8Array;
  try {
    const read = await readBytesCapped(dir, name, MARKER_CAP);
    if (read.tooLarge) return unreadable;
    bytes = read.bytes;
  } catch (e) {
    if ((e as NodeJS.ErrnoException | null)?.code === 'ENOENT') return null;
    return unreadable;
  }
  let data: unknown;
  try {
    const text = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf8');
    data = kind === 'pnpm' ? parseYaml(text, { maxAliasCount: 0 }) : JSON.parse(text);
  } catch {
    return kind === 'pnpm' ? { file, unreadable: "doesn't parse" } : null; // an unparsable package.json declares nothing npm would read
  }
  const record = data !== null && typeof data === 'object' && !Array.isArray(data) ? (data as Record<string, unknown>) : null;
  let list: unknown = kind === 'pnpm' ? (record?.packages ?? []) : record !== null && Object.hasOwn(record, 'workspaces') ? record.workspaces : undefined;
  if (list === undefined) return null;
  // Codex re-check 4 T3-2: `workspaces` as an object declares a workspace only through its `packages` (Yarn 1's
  // findWorkspaceRoot asks `workspaces.packages`, and walks on past an object without it, `{ nohoist: [] }` say; npm reads
  // nothing else either); an explicit `packages: []` still declares one, listing nothing
  if (kind === 'package' && list !== null && typeof list === 'object' && !Array.isArray(list)) {
    if (!Object.hasOwn(list, 'packages')) return null;
    list = (list as Record<string, unknown>).packages;
  }
  if (!Array.isArray(list) || !list.every((p) => typeof p === 'string')) return { file, unreadable: 'has a package list izzy-ds can\'t read' };
  return { file, patterns: list as string[] };
}

// Codex re-check 3 S1-9, S2-6, S3-8, S4-9 and re-check 4 T1-10, T2-7, T3-12, T4-9: the workspace matcher does bounded
// work and holds bounded state whatever the pattern. Invariant: the matcher's state never outgrows the path: a pattern
// whose segments other than `**` outnumber the path's is refused before any state exists (it can't match), so the
// patterns it does decide have at most 2 x path + 1 segments; it decides them one pattern row at a time, holding two rows
// of path + 1 cells, each (pattern position, path position) pair once. `steps` counts the character steps, `cells` the
// state cells allocated (tests read both).

// One path segment against one pattern segment whose only wildcard is `*` (never `/`): the classic two-pointer match,
// which retries only from the last `*`, so it is O(pattern x name) at worst, never exponential.
function segmentMatch(pattern: string, name: string, work: { steps: number }): boolean {
  let p = 0;
  let n = 0;
  let star = -1;
  let mark = 0;
  while (n < name.length) {
    work.steps++;
    if (p < pattern.length && pattern[p] !== '*' && pattern[p] === name[n]) {
      p++;
      n++;
    } else if (p < pattern.length && pattern[p] === '*') {
      star = p++;
      mark = n;
    } else if (star !== -1) {
      p = star + 1;
      n = ++mark;
    } else {
      return false;
    }
  }
  while (p < pattern.length && pattern[p] === '*') p++;
  return p === pattern.length;
}

// Issue #22 (U1-8, U2-5, U3-5, U4-5). Invariant: the matcher's work is bounded in states visited too (`visits`: each
// (pattern position, path position) pair looked at), not only in characters and cells. A pattern with no `**` is one
// aligned pass, refused at once when its length isn't the path's; the fixed segments before the first `**` and after the
// last are matched aligned against the path's ends before any state exists; only what lies between the outer globstars
// enters the two-row table. With a `budget`, the work (steps + visits) stops once it passes it, setting `exhausted`:
// one lookup shares one budget across its marker's patterns (MATCH_BUDGET), and an exhausted lookup decides nothing.
export const MATCH_BUDGET = 4_000_000;
export interface MatchWork {
  steps: number;
  cells?: number;
  visits?: number;
  budget?: number;
  exhausted?: boolean;
}
/** Whether the `/`-split `rel` matches the workspace pattern's segments (literal, `*` within a segment, `**` across). */
export function segmentsMatch(pattern: readonly string[], rel: readonly string[], work: MatchWork = { steps: 0 }): boolean {
  // review 1 L09: the passes over the pattern's segments are charged too, each segment it looks at
  let required = 0;
  for (const s of pattern) {
    work.steps++;
    if (s !== '**' && ++required > rel.length) return false; // more fixed segments than the path has
  }
  work.steps += pattern.length; // the filter below
  const pat = pattern.filter((s, i) => s !== '**' || pattern[i - 1] !== '**'); // adjacent globstars are one
  const over = () => work.budget !== undefined && work.steps + (work.visits ?? 0) > work.budget && (work.exhausted = true);
  const visit = (seg: string, name: string) => {
    work.visits = (work.visits ?? 0) + 1;
    return segmentMatch(seg, name, work);
  };
  if (required === pat.length && pat.length !== rel.length) return false; // no globstar: the lengths must agree
  // the fixed prefix, aligned with the path's start; with no globstar, the whole pattern
  let lo = 0;
  let a = 0;
  // review 1 L09: the budget is asked after every comparison, a mismatch included (a mismatch once skipped the charge)
  while (lo < pat.length && pat[lo] !== '**') {
    const same = visit(pat[lo]!, rel[a]!);
    if (over() || !same) return false;
    lo++;
    a++;
  }
  if (lo === pat.length) return a === rel.length;
  // the fixed suffix, aligned with the path's end (required <= rel.length leaves room for both ends)
  let hi = pat.length;
  let b = rel.length;
  while (pat[hi - 1] !== '**') {
    const same = visit(pat[hi - 1]!, rel[b - 1]!);
    if (over() || !same) return false;
    hi--;
    b--;
  }
  if (hi - lo === 1) return true; // one globstar between the two ends takes whatever is left
  // pat[lo] and pat[hi - 1] are globstars: the table for pat[lo..hi) against rel[a..b)
  const width = b - a + 1;
  let next = new Uint8Array(width); // row i + 1: whether pat[i + 1..hi) matches rel[a + j..b)
  let row = new Uint8Array(width);
  work.cells = (work.cells ?? 0) + 2 * width;
  next[width - 1] = 1;
  for (let i = hi - 1; i >= lo; i--) {
    const seg = pat[i]!;
    for (let j = width - 1; j >= 0; j--) {
      if (seg === '**') {
        work.visits = (work.visits ?? 0) + 1;
        row[j] = next[j] === 1 || (j < width - 1 && row[j + 1] === 1) ? 1 : 0;
      } else if (j < width - 1 && next[j + 1] === 1) row[j] = visit(seg, rel[a + j]!) ? 1 : 0;
      else {
        work.visits = (work.visits ?? 0) + 1; // review 1 L10: a cell short-circuited to false is inspected too, and charged
        row[j] = 0;
      }
    }
    if (over()) return false;
    [next, row] = [row, next];
  }
  return next[0] === 1;
}

type Listing = { dir: string; file: string } | { file: string; undecided: string } | null;
// How each tool finds the workspace it installs into, from the folder it starts in:
// - 'pnpm': the nearest pnpm-workspace.yaml, the start folder's own included (re-check 4 T3-1), decides, listed or not;
// - 'yarn-classic': the nearest package.json with `workspaces`, the start folder's own included, decides (Codex re-check
//   3 S3-2; Yarn 1's findWorkspaceRoot returns it when it lists the start folder, else none, and never looks further:
//   ledger codex3/a/red/S3-2-yarn-probe.txt, Yarn 1.22.22 rewrote apps/web/yarn.lock with an outer root listing apps/web
//   and apps/package.json declaring a workspace without it); the start folder's own declaration makes it its own root;
// - 'package' (npm, Yarn Berry): each package.json with `workspaces` on the way up to `/`.
type Lookup = 'pnpm' | 'yarn-classic' | 'package';
const lookupOf = (pm: PackageManager): Lookup => (pm === 'pnpm' ? 'pnpm' : pm === 'yarn-classic' ? 'yarn-classic' : 'package');
// The workspace above packageDir that the tool's lookup (above) picks and that lists it, or why izzy-ds can't tell.
async function listingWorkspace(root: string, packageDir: string, kind: Lookup): Promise<Listing> {
  const start = path.join(await realpath(root), ...(packageDir === '.' ? [] : packageDir.split('/')));
  // Codex re-check 4 T3-1, T3-2. Invariant: the lookup starts in the folder the install starts in, as the tool's does, so a
  // declaration there (pnpm: its own pnpm-workspace.yaml; Yarn 1: its own package.json's `workspaces`) makes it its own
  // workspace root and no folder above is asked
  if (kind !== 'package') {
    const own = await markerAt(start, kind === 'pnpm' ? 'pnpm' : 'package');
    if (own !== null) return 'unreadable' in own ? { file: own.file, undecided: own.unreadable } : null;
  }
  for (let dir = path.dirname(start); ; dir = path.dirname(dir)) {
    const marker = await markerAt(dir, kind === 'pnpm' ? 'pnpm' : 'package');
    if (marker !== null) {
      if ('unreadable' in marker) return { file: marker.file, undecided: marker.unreadable };
      const rel = path.relative(dir, start).split(path.sep);
      const bad = marker.patterns.find((p) => UNMATCHABLE.test(p) || p.trim() === '' || p.startsWith('/'));
      if (bad !== undefined) return { file: marker.file, undecided: `has a package pattern izzy-ds can't match (${escapeControls(bad)})` };
      const work: MatchWork = { steps: 0, budget: MATCH_BUDGET };
      // review 1 L09: an exhausted budget stops the scan at once; the lookup then decides nothing
      const listed = marker.patterns.some((p) => work.exhausted === true || segmentsMatch(p.replace(/^\.\//, '').replace(/\/+$/, '').split('/'), rel, work));
      if (work.exhausted === true) return { file: marker.file, undecided: 'has more package patterns than izzy-ds matches against one package' };
      if (listed) return { dir, file: marker.file };
      if (kind !== 'package') return null;
    }
    if (path.dirname(dir) === dir) return null;
  }
}

const toolOf = (pm: PackageManager) => (pm === 'npm' ? 'npm' : pm === 'pnpm' ? 'pnpm' : 'yarn');

/**
 * The repo-relative lockfile the install izzy-ds runs in packageDir rewrites (apply's form: npm with `--prefix
 * <packageDir>` unless it is '.', pnpm and Yarn started in packageDir), or a conflict when izzy-ds can't tell, or when it
 * is outside the repository.
 */
export async function installLockfile(root: string, packageDir: string, pm: PackageManager): Promise<{ lockfile: string } | { conflict: string }> {
  const own = packageDir === '.' ? LOCKFILE_OF[pm] : `${packageDir}/${LOCKFILE_OF[pm]}`;
  if (pm === 'npm' && packageDir !== '.') return { lockfile: own };
  const ws = await listingWorkspace(root, packageDir, lookupOf(pm));
  if (ws === null) return { lockfile: own };
  const real = await realpath(root);
  const shown = (abs: string) => {
    const rel = path.relative(real, abs);
    return escapeControls(rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel.split(path.sep).join('/') : abs);
  };
  const tool = toolOf(pm);
  const lock = path.join(path.dirname(ws.file), LOCKFILE_OF[pm]);
  if ('undecided' in ws) {
    return { conflict: `${shown(ws.file)} ${ws.undecided}, so it can't tell whether ${tool} install in ${packageDir} rewrites ${shown(lock)} or ${own}; list ${packageDir} by its path, or set packageDir to the workspace root` };
  }
  const rel = path.relative(real, lock);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    return {
      conflict: `the ${tool} workspace at ${escapeControls(ws.dir)} lists this package, so ${tool} install here rewrites ${escapeControls(lock)}, outside the repository; start the kit from that workspace's root, or remove this package from its workspaces`,
    };
  }
  const at = rel.split(path.sep).join('/');
  if (!(await lstat(lock).then((s) => s.isFile() && !s.isSymbolicLink(), () => false))) {
    return { conflict: `${shown(ws.file)} lists ${packageDir}, so ${tool} install there rewrites ${escapeControls(at)}, which isn't a plain file; run ${tool} install at the workspace root first` };
  }
  return { lockfile: at };
}

// packageDir has no lockfile: the workspace inside the repository that lists it, detected at its own root (its lockfile,
// its packageManager field). npm's install of a member names it with --prefix, which would make the member a lockfile
// of its own, so that is refused naming the way out. null: no workspace lists it.
async function memberOfWorkspace(root: string, packageDir: string): Promise<PackageManagerInfo | null> {
  if (packageDir === '.') return null;
  const real = await realpath(root);
  for (const kind of ['pnpm', 'package'] as const) {
    const ws = await listingWorkspace(root, packageDir, kind);
    if (ws === null || !('dir' in ws)) continue;
    const at = path.relative(real, ws.dir);
    if (at.startsWith('..') || path.isAbsolute(at)) continue;
    const wsDir = at === '' ? '.' : at.split(path.sep).join('/');
    const info = await detectPackageManager(root, wsDir);
    if ((kind === 'pnpm') !== (info.pm === 'pnpm')) continue;
    // the workspace this lookup found must be the one the tool itself picks (Yarn 1 stops at the nearest declaration):
    // else the install in packageDir makes a lockfile of its own there, which the plan would never name
    if (lookupOf(info.pm) !== kind) {
      const picked = await listingWorkspace(root, packageDir, lookupOf(info.pm));
      if (picked === null || !('dir' in picked) || picked.dir !== ws.dir) continue;
    }
    if (info.pm === 'npm') {
      const where = wsDir === '.' ? 'the repository root (package.json)' : `${wsDir} (${wsDir}/package.json)`;
      throw new PackageManagerError(
        `${packageDir} is a package of the npm workspace at ${where}, but npm --prefix ${packageDir} install would give ${packageDir} a lockfile of its own beside ${info.lockfile}; set packageDir to the workspace root (${wsDir}), or create ${packageDir}/package-lock.json first`,
      );
    }
    return info;
  }
  return null;
}

/**
 * The check an install runs right before it starts (apply, and a resumed apply: Codex A3-1, re-check R2-5, R3-3, R3-5), by
 * the rules detection planned it under, so the install rewrites only the lockfile the plan named, in the folder the plan
 * named: packageDir is still the folder its spelling names (no symlink on any component, not reached through another
 * spelling, inside the repository); the lockfile detection chose for `pm` is still a plain file there; and detection, run
 * again (detectPackageManager: no competing lockfile, such as a yarn.lock beside package-lock.json, no
 * npm-shrinkwrap.json, the same package manager), still chooses `pm`. PlanError('stale') naming what changed otherwise.
 * Returns the package dir's absolute path as checked (under the root's real path), the one folder the install starts in
 * or names.
 */
/**
 * The lockfile a plan approved for its install: the repo-relative path it named and backed up (the plan's `reads`, with
 * its digest in `base`), and every digest that file may hold right before this launch (the base digest; on a resume after
 * the install already ran, also the one its recorded result holds).
 */
export interface ApprovedLockfile {
  path: string;
  digests: readonly string[];
}

// Codex re-check 3 S1-1, S2-4, S3-1, S4-1. Invariant: an install starts only when the lockfile detection picks right now
// is the very path the plan approved and backed up, holding one of the digests it approved. Checked here, the one place
// every launch (first run and resume) passes right before it starts; any other state is refused, never handled.
function assertApprovedLockfile(now: string, approved: ApprovedLockfile, held: string | null, stale: (why: string) => PlanError): void {
  if (now !== approved.path) {
    throw stale(
      `the install in this package now rewrites ${escapeControls(now)}, but the plan named and backed up ${escapeControls(approved.path)} (a workspace that lists the package changed)`,
    );
  }
  if (held === null || !approved.digests.includes(held)) {
    throw stale(`${escapeControls(now)} changed since the plan was made, and the install would rewrite it without a backup of what it holds now`);
  }
}

export async function assertInstallTarget(root: string, packageDir: string, pm: PackageManager, approved: ApprovedLockfile): Promise<string> {
  const stale = (why: string) => new PlanError('stale', `${why}; plan the command again`);
  const problem = packageDirProblem(packageDir);
  if (problem !== null) throw stale(problem);
  const linked = await linkedTo(root, packageDir);
  if (linked !== null) {
    throw stale(
      linked.link
        ? `packageDir ${packageDir} is a symlink to ${escapeControls(linked.real)} now${linked.inside ? '' : ', outside the repository'}`
        : `packageDir ${packageDir} is spelled ${escapeControls(linked.real)} on disk now`,
    );
  }
  const rel = (name: string) => (packageDir === '.' ? name : `${packageDir}/${name}`);
  const dir = path.join(await realpath(root), ...(packageDir === '.' ? [] : packageDir.split('/')));
  const lock = LOCKFILE_OF[pm];
  const st = await lstat(path.join(dir, lock)).catch(() => null);
  if (st !== null && !st.isFile()) throw stale(`${rel(lock)} isn't a plain file any more`);
  if (pm === 'npm' && (await lstat(path.join(dir, SHRINKWRAP)).catch(() => null)) !== null) {
    throw stale(`${rel(SHRINKWRAP)} is there now and npm would rewrite it instead of ${rel(lock)}`);
  }
  let now: PackageManagerInfo;
  try {
    now = await detectPackageManager(root, packageDir);
  } catch (e) {
    if (e instanceof PackageManagerError) throw stale(st === null ? `${rel(lock)} isn't a plain file any more` : `${rel(lock)} was planned, but now ${e.message}`);
    throw e;
  }
  if (now.pm !== pm) throw stale(`${rel(lock)} was planned for ${pm}, but ${packageDir === '.' ? 'the project' : packageDir} is a ${now.pm} project now`);
  // the lockfile the install rewrites (round 2 ruling: a workspace member's is its workspace root's), a plain file still;
  // the plan's `base` holds its digest, which the apply checked before it began
  if (now.conflict !== undefined) throw stale(now.conflict);
  const rewritten = await lstat(path.join(await realpath(root), ...now.lockfile.split('/'))).catch(() => null);
  if (rewritten === null || !rewritten.isFile()) throw stale(`${escapeControls(now.lockfile)} isn't a plain file any more`);
  const held = await readBytesSafe(root, now.lockfile).then(sha256, () => null);
  assertApprovedLockfile(now.lockfile, approved, held, stale);
  return dir;
}
