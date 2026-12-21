// The per-machine trust store (spec §9.6, Plan 3 Task 17). The izzy-ds hook runs a project's native executables only in a
// repository the developer trusted on this machine, and only while everything it would run, and everything that steers
// it, still has the digest the developer confirmed in a terminal (`izzy-ds trust`). Nothing here is trusted because of
// where it is: the trust file, the repository's config and manifest, the installed package, its runtime dependencies and
// the executables the resolvers name are all things another process or a checked-out repository can have written, so
// each counts only by its digest, compared with the record.
//
// The record lives in the per-user folder user-dir.ts owns (`<userStateDir>/trust.json`, beside the plan and pending
// records), never in a checkout: it is written through writeUserStateFile (0600, staged in its lock folder and renamed
// into place), read from one descriptor checked by checkUserStateFile's rules (readUserStateFile), and refused when the
// per-user folder lies inside the checkout.
import { lstat, readdir, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { CONFIG_PATH, configNotFound, loadConfig, parseConfig, type Config } from '../../core/config.js';
import { NATIVE_DIR, parseNativeManifest } from '../../core/native.js';
import { packageRoot } from '../../core/package-root.js';
import { digestStable, readBytesStable, readTextCapped, sha256 } from '../../core/safe-fs.js';
import { trustExecutables } from '../../core/trust-executables.js';
import { assertPackageDir } from '../detect.js';
import { isMissing } from '../errno.js';
import { prettyJson } from '../json.js';
import { isStrictSemver } from '../package.js';
import { BlockError, blockDigest, findBlock } from '../plan/blocks.js';
import { MANIFEST_PATH, parseManifest } from '../plan/manifest.js';
import { PlanError } from '../plan/types.js';
import {
  assertStateDirOutside,
  ensureUserStateDir,
  readUserStateFile,
  userStateDir,
  userStateDirIfAny,
  withUserStateLock,
  writeUserStateFile,
} from '../user-dir.js';

export interface TrustSnapshot {
  repo: string; // the repository's real path
  kitVersion: string; // the installed package's version
  packageDigest: string; // sha256 over sorted (relpath, sha256) pairs of the installed package's own files (PACKAGE_PARTS)
  packagePath: string; // the installed package's real folder: where Node resolves its dependencies from
  configDigests: Record<string, string | null>; // .izzy-ds/config.json, .izzy-ds/manifest.json, every manifest file, every block (blockKey)
  native: Record<string, string>; // NativeManifest entries, each verified against the file on disk
  executables: Record<string, string | null>; // absolute path → sha256 (null = absent), for every path Plan 0's trustExecutables resolvers return
  executablePaths: Record<string, string | null>; // the same paths → the real path each resolves to (null = absent): a link moved to an identical file elsewhere differs
  dependencies: Record<string, string>; // each package folder of the runtime dependency closure (dependencyClosure): `<name> at <real folder>` → sha256
  resolutions: Record<string, string | null>; // each lookup of that closure: `<name> from <importer's real folder>` → the real folder, or null
}
export interface TrustRecord extends TrustSnapshot {
  trustedAt: string;
}
export interface TrustStatus {
  trusted: boolean;
  reasons: string[]; // one reason per changed item
  kitChanged?: true; // present when what changed includes the installed izzy-ds itself (kitChanged)
  starts?: string[]; // for display only: the paths a launch starts now (TrustedExecutable.starts), when there are any
}

// Said when what changed includes the installed izzy-ds (kitChanged), before anything asks to re-trust: by `trust` on its own
// line, by `doctor` in its trust item.
export const KIT_CHANGED =
  'The installed izzy-ds itself changed. Running trust again runs that changed copy, so first check where the change came from (the lockfile diff, or a reinstall).';

/** Why a snapshot can't be trusted as it is: each problem names the file, the package or the executable. */
export class TrustError extends Error {
  readonly problems: string[];
  constructor(problems: string[]) {
    super(problems.join('; '));
    this.name = 'TrustError';
    this.problems = problems;
  }
}

const TRUST_FILE = 'trust.json';
// A trust file past this is refused, never read whole: a record per repository is a few kilobytes.
const MAX_TRUST_FILE = 16 * 1024 * 1024;
// A repository file the snapshot digests (the config, the manifest, a kit file, a block's host) past this is a problem.
export const MAX_DIGESTED_FILE = 64 * 1024 * 1024;
// A package.json read to follow the dependencies or to name the kit's version.
const MAX_PACKAGE_JSON = 1024 * 1024;
// The repository's config and manifest, and the package's native manifest: metadata read once and parsed from those bytes.
const MAX_METADATA = 4 * 1024 * 1024;
// The installed package's own files (Task 17): what npm packs from izzy-ds (package.json `files`) plus its manifest.
const PACKAGE_PARTS = ['package.json', 'compat.json', 'dist', 'native-dist', 'skills', 'templates'];
// Files hashed at once.
const HASHING = 32;

/**
 * What one snapshot may walk (review 1 of PR #67, T08): folder entries looked at and bytes read for digests. A tree past
 * either is "too large to verify", a problem like any other, never a partial digest. The installs measured for Task 17
 * hold about 11.7k files and 155 MB, so both limits sit far above a real one.
 */
export const TRUST_BUDGET = { entries: 200_000, bytes: 1024 * 1024 * 1024 } as const;
export type TrustBudget = { entries: number; bytes: number };

// One snapshot's problems and what is left of its budget.
interface Walk {
  problems: string[];
  limits: TrustBudget;
  entries: number;
  bytes: number;
  over: boolean;
  unread: Unread;
}
const newWalk = (limits: TrustBudget): Walk => ({
  problems: [],
  limits,
  entries: 0,
  bytes: 0,
  over: false,
  unread: { executables: new Set(), executablePaths: new Set() },
});

/**
 * The executables a snapshot names but did not digest (`executables`) or resolve (`executablePaths`): past the budget, not a
 * regular file, unreadable, changed while it was read. Each is null in the snapshot, as an absent one is, and a problem
 * says why, so the snapshot is never trusted; this set keeps trustDifferences from also calling it gone (review 1 of PR
 * #134, J1). It lives beside the snapshot, never in it: the trust file records only snapshots with no problem.
 */
export interface Unread {
  executables: Set<string>;
  executablePaths: Set<string>;
}

// Counts `n` of `kind` against the walk's budget; false (and one problem, naming `where` it was crossed: a package folder,
// a repository file, an executable) once it is spent.
function spend(w: Walk, kind: 'entries' | 'bytes', n: number, where: string): boolean {
  if (w.over) return false;
  w[kind] += n;
  if (w[kind] <= w.limits[kind]) return true;
  w.over = true;
  const limit = kind === 'entries' ? `${w.limits.entries} folder entries` : `${w.limits.bytes} bytes read`;
  w.problems.push(
    `too large to verify: ${where} took the snapshot of the kit's files, the installed izzy-ds and its dependencies past the limit of ${limit}; this izzy-ds can't verify an install that large, so it doesn't trust the repository`,
  );
  return false;
}

/**
 * `<userStateDir(env, platform)>/trust.json`: `$XDG_CONFIG_HOME/izzy-ds/trust.json` when XDG_CONFIG_HOME is set (every OS),
 * else `%APPDATA%\izzy-ds\trust.json` on Windows and `~/.config/izzy-ds/trust.json` elsewhere. One folder, user-dir.ts's.
 */
export function trustFilePath(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  const dir = userStateDir(env, platform);
  return platform === 'win32' ? path.win32.join(dir, TRUST_FILE) : path.posix.join(dir, TRUST_FILE);
}

/**
 * The key of a repository's record: its real path, folded on Windows, whose volumes and names ignore letter case (`C:\Work`
 * and `c:\work` are one folder). The key only finds a record: its `repo` must then be exactly the real path (storedRecord),
 * so two folders that fold alike share a key and never an approval.
 */
export function trustKey(realRoot: string, platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32' ? path.win32.normalize(realRoot).normalize('NFC').toLowerCase() : realRoot;
}

// Whether a record's `repo` names the folder at `realRoot`: exactly its real path (review 1 of PR #67, T07). The key is
// folded only to find the record; two folders that fold alike (a case-sensitive folder on Windows, two names equal only
// after Unicode normalization) share a key, never an approval. Two spellings of one folder still match, because both
// are compared as the real path the file system gives (fs/promises realpath is libuv's, as realpathSync.native).
const sameRepo = (repo: string, realRoot: string): boolean => repo === realRoot;

const digest = z.string().regex(/^sha256:[0-9a-f]{64}$/);
const recordSchema = z.strictObject({
  repo: z.string().min(1),
  kitVersion: z.string().min(1),
  packageDigest: digest,
  packagePath: z.string().min(1),
  configDigests: z.record(z.string(), digest.nullable()),
  native: z.record(z.string(), digest),
  executables: z.record(z.string(), digest.nullable()),
  executablePaths: z.record(z.string(), z.string().min(1).nullable()),
  dependencies: z.record(z.string(), digest),
  resolutions: z.record(z.string(), z.string().min(1).nullable()),
  trustedAt: z.string().min(1),
});
const fileSchema = z.strictObject({ version: z.literal(1), repos: z.record(z.string(), recordSchema) });
type TrustFile = z.infer<typeof fileSchema>;

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

// Runs `fn` over `items`, HASHING at a time, keeping their order.
async function mapLimit<T, R>(items: readonly T[], fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(HASHING, items.length) }, worker));
  return out;
}

// One snapshot reads at most HASHING files at once, however its walks nest, so it never holds more descriptors than that.
let reading = 0;
const waiting: (() => void)[] = [];
async function readSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (reading >= HASHING) await new Promise<void>((resolve) => waiting.push(resolve));
  else reading++;
  try {
    return await fn();
  } finally {
    const wake = waiting.shift();
    if (wake !== undefined) wake();
    else reading--;
  }
}

const byName = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** sha256 over the sorted `<relpath>\0<sha256>\n` lines: one digest for a set of files. */
function digestOfPairs(pairs: [string, string][]): string {
  return sha256(
    pairs
      .sort(([a], [b]) => byName(a, b))
      .map(([rel, d]) => `${rel}\0${d}\n`)
      .join(''),
  );
}

/**
 * The regular files under `top/rel` (or `top/rel` itself), each with its digest, read without following a link. A symbolic
 * link is never followed and never digested: the file it points at would be in no digest, so it is a problem (a package
 * manager never puts one inside a package's files); so is anything that isn't a file or a folder. `skip` leaves a path out.
 * The bytes of each path `keep` names are kept as read, so metadata (a package.json, a manifest) is read once: digested
 * and parsed from the same bytes. Every entry and every byte is counted against the walk's budget.
 */
async function filesUnder(
  top: string,
  rel: string,
  w: Walk,
  skip: (rel: string) => boolean = () => false,
  keep: (rel: string) => boolean = () => false,
): Promise<{ pairs: [string, string][]; kept: Map<string, Uint8Array> }> {
  const files: string[] = [];
  const kept = new Map<string, Uint8Array>();
  const shown = (r: string) => path.join(top, ...r.split('/'));
  const visit = async (r: string): Promise<void> => {
    if (!spend(w, 'entries', 1, top)) return;
    const st = await lstat(shown(r)).catch((e: unknown) => {
      if (isMissing(e)) return null;
      throw e;
    });
    if (st === null) return;
    if (st.isSymbolicLink()) w.problems.push(`${shown(r)} is a symbolic link, which izzy-ds never follows: what it points at is in no digest`);
    else if (st.isFile()) files.push(r);
    else if (st.isDirectory()) {
      const names = (await readdir(shown(r))).sort(byName);
      for (const [k, n] of names.entries()) {
        const child = r === '' ? n : `${r}/${n}`;
        // a name that isn't UTF-8 decodes with U+FFFD, and two such names can decode alike: the digest couldn't tell
        // them apart, so neither is taken (review 1 of PR #67, T09)
        if (n.includes('\uFFFD')) w.problems.push(`${shown(child)} has a name that isn't valid UTF-8 (or holds U+FFFD), which izzy-ds can't digest faithfully`);
        else if (k > 0 && names[k - 1] === n) w.problems.push(`${shown(child)} is listed twice in its folder, which izzy-ds can't digest faithfully`);
        else if (!skip(child)) await visit(child);
      }
    } else w.problems.push(`${shown(r)} is not a regular file or folder`);
  };
  await visit(rel);
  const pairs = await mapLimit(files, async (r): Promise<[string, string]> => {
    if (w.over) return [r, 'unread'];
    try {
      const { bytes, tooLarge } = await readSlot(() => readBytesStable(top, r, MAX_DIGESTED_FILE));
      if (tooLarge) throw new Error(`larger than ${MAX_DIGESTED_FILE} bytes`);
      if (!spend(w, 'bytes', bytes.length, top)) return [r, 'unread'];
      if (keep(r)) kept.set(r, bytes);
      return [r, sha256(bytes)];
    } catch (e) {
      w.problems.push(`${shown(r)} can't be read: ${message(e)}`);
      return [r, 'unreadable'];
    }
  });
  return { pairs, kept };
}

// A repository file read once, contained in the root, for its digest and, when it is metadata, its text: 'absent' when
// it isn't there; null when it can't be taken (past `max`, a link out of the repository, a folder: a problem is named).
async function repoFile(root: string, rel: string, w: Walk, max: number = MAX_DIGESTED_FILE): Promise<{ digest: string; bytes: Uint8Array } | 'absent' | null> {
  try {
    const { bytes, tooLarge } = await readBytesStable(root, rel, max);
    if (tooLarge) {
      w.problems.push(`${rel} is larger than ${max} bytes`);
      return null;
    }
    if (!spend(w, 'bytes', bytes.length, `the repository's ${rel}`)) return null;
    return { digest: sha256(bytes), bytes };
  } catch (e) {
    if (isMissing(e)) return 'absent';
    w.problems.push(`${rel} can't be read: ${message(e)}`);
    return null;
  }
}
const digestOf = (r: { digest: string } | 'absent' | null): string | null => (r === null || r === 'absent' ? null : r.digest);
// Bytes as the kit's own loaders decode them (readFile's utf8: a BOM is kept, so they refuse it the same way).
const textOf = (bytes: Uint8Array): string => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf8');

// The repository's config, read once (repoFile) and parsed from those bytes as loadConfig parses it; with no config,
// loadConfig's own ConfigError. null when it can't be read (the problem is named).
async function readConfig(root: string, w: Walk): Promise<{ config: Config; digest: string } | null> {
  const read = await repoFile(root, CONFIG_PATH, w, MAX_METADATA);
  if (read === 'absent') throw await configNotFound(root); // loadConfig's error, with nothing read again
  if (read === null) return null;
  return { config: parseConfig(textOf(read.bytes)), digest: read.digest };
}

// `.izzy-ds/config.json` (already read, `configDigest`), `.izzy-ds/manifest.json` (read once, digested and parsed from
// the same bytes, as loadManifest validates it), every file the manifest lists, and every managed block it lists (by
// blockKey), each as it is on disk now.
async function configDigests(root: string, configDigest: string, w: Walk): Promise<Record<string, string | null>> {
  const out: Record<string, string | null> = {};
  out[CONFIG_PATH] = configDigest;
  const read = await repoFile(root, MANIFEST_PATH, w, MAX_METADATA);
  out[MANIFEST_PATH] = digestOf(read);
  if (read === null) return out;
  let manifest;
  try {
    manifest = parseManifest(read === 'absent' ? null : textOf(read.bytes)); // absent: the empty manifest, nothing read again
  } catch (e) {
    w.problems.push(message(e));
    return out;
  }
  for (const rel of Object.keys(manifest.files).sort(byName)) out[rel] = digestOf(await repoFile(root, rel, w));
  for (const key of Object.keys(manifest.blocks).sort(byName)) {
    const at = key.lastIndexOf('#');
    const host = key.slice(0, at);
    const marker = key.slice(at + 1);
    out[key] = null;
    const hostRead = await repoFile(root, host, w);
    if (hostRead === null || hostRead === 'absent') continue;
    try {
      const found = findBlock(textOf(hostRead.bytes), host, marker);
      if (found !== null) out[key] = blockDigest(found.content);
    } catch (e) {
      w.problems.push(e instanceof BlockError ? `${key}: ${e.message}` : `${host} can't be read: ${message(e)}`);
    }
  }
  return out;
}

const NATIVE_MANIFEST = `${NATIVE_DIR}/manifest.json`;

// The installed package's native manifest (its bytes as the package walk read them, parsed once), each entry checked
// against the digest the same walk took of that file: no second read. A package with no native manifest has no native
// files to vouch for; a manifest that is invalid, an entry with no file and a file that doesn't match are problems.
function nativeDigests(pkgReal: string, own: Map<string, string>, manifestBytes: Uint8Array | undefined, w: Walk): Record<string, string> {
  if (manifestBytes === undefined) return {};
  let files: Record<string, string>;
  try {
    files = parseNativeManifest(textOf(manifestBytes)).files;
  } catch (e) {
    w.problems.push(message(e));
    return {};
  }
  const out: Record<string, string> = {};
  for (const rel of Object.keys(files).sort(byName)) {
    out[rel] = files[rel]!;
    const got = own.get(rel);
    if (got === undefined) w.problems.push(`${path.join(pkgReal, ...rel.split('/'))} is listed in ${NATIVE_MANIFEST} but isn't in the package`);
    else if (got !== files[rel]) w.problems.push(`${path.join(pkgReal, ...rel.split('/'))} doesn't match the digest ${NATIVE_MANIFEST} lists`);
  }
  return out;
}

// The digest of the executable a resolver names as `abs`, read at `real`, the real path it resolves to; undefined when it
// isn't digested (a problem says why: not a regular file, past the budget, unreadable). `real` must be a regular file, read
// without following a link swapped in after the lookup where the OS has O_NOFOLLOW (not Windows: there a last-component
// link swapped in between is followed, and the containment and regular-file checks still hold). Unlike a repository file it has
// no 64 MiB cap (a detekt-cli JAR is 85 MB): only the snapshot's byte budget bounds it, and it is streamed (digestStable),
// so memory stays at one piece whatever its size. It may read at most what is left of the budget when its read starts: a
// larger file is not read, and spend(), which judges after the read as other reads spend too, names it too large to verify.
async function executableDigest(abs: string, real: string, w: Walk): Promise<string | undefined> {
  try {
    if (!(await stat(real)).isFile()) {
      w.problems.push(`${abs} is not a regular file`);
      return undefined;
    }
    if (w.over) return undefined; // the budget is spent: no read starts
    const left = Math.max(0, w.limits.bytes - w.bytes);
    const read = await readSlot(() => digestStable(path.dirname(real), path.basename(real), left));
    if (!spend(w, 'bytes', read.size, abs)) return undefined;
    if (read.tooLarge) throw new Error(`larger than the ${left} bytes left to read`); // spend() refuses it first: size > left
    return read.digest;
  } catch (e) {
    w.problems.push(`${abs} can't be read: ${message(e)}`);
    return undefined;
  }
}

// Every file the trustExecutables resolvers return, by its logical path (its digest) and by the real path it resolves to.
// A resolver's contract (src/core/trust-executables.ts): it returns every file its launch reads, so each one is here.
async function executableDigests(
  root: string,
  config: Config,
  pkgRoot: string,
  w: Walk,
): Promise<{ executables: Record<string, string | null>; executablePaths: Record<string, string | null>; starts: string[] }> {
  const executables: Record<string, string | null> = {};
  const executablePaths: Record<string, string | null> = {};
  const starts: string[] = [];
  for (const resolve of trustExecutables) {
    for (const exe of await resolve(root, config, pkgRoot)) {
      if (!path.isAbsolute(exe.path)) {
        w.problems.push(`${exe.path} is not an absolute path; a trust resolver must name an executable by its absolute path`);
        continue;
      }
      // null when absent; undefined when it can't be resolved (a problem says why): neither path nor digest is known then
      const real = await realpath(exe.path).catch((e: unknown) => {
        if (isMissing(e)) return null;
        w.problems.push(`${exe.path} can't be read: ${message(e)}`);
        return undefined;
      });
      if (real === undefined) w.unread.executablePaths.add(exe.path);
      executablePaths[exe.path] = real ?? null;
      const d = real === null ? null : real === undefined ? undefined : await executableDigest(exe.path, real, w);
      if (d === undefined) w.unread.executables.add(exe.path);
      executables[exe.path] = d ?? null;
      if (exe.expected !== undefined && d != null && d !== exe.expected) w.problems.push(`${exe.path} doesn't match its pinned digest`);
      if (exe.starts === true) starts.push(exe.path);
    }
  }
  return { executables, executablePaths, starts };
}

// ---- the runtime dependency closure -------------------------------------------------------------------------------------

// A package name npm accepts as a folder name: `name` or `@scope/name`, no path tricks.
const PACKAGE_NAME = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/i;
// What Node 22's CommonJS require tries as a file before the folder of the same name, in each node_modules folder
// (Module._findPath: the name itself, then Module._extensions; never `.cjs` or `.mjs`; review 2 of PR #67, X03).
const FILE_CANDIDATES = ['.js', '.json', '.node'];

// A package.json's object, from the bytes its folder's walk kept (one read: digested and parsed from the same bytes).
// null when there is none; one past MAX_PACKAGE_JSON or not a JSON object is a problem.
function packageJsonOf(dir: string, bytes: Uint8Array | undefined, problems: string[]): Record<string, unknown> | null {
  if (bytes === undefined) return null;
  try {
    if (bytes.length > MAX_PACKAGE_JSON) throw new Error(`larger than ${MAX_PACKAGE_JSON} bytes`);
    const json: unknown = JSON.parse(textOf(bytes));
    if (json === null || typeof json !== 'object' || Array.isArray(json)) throw new Error('not a JSON object');
    return json as Record<string, unknown>;
  } catch (e) {
    problems.push(`${path.join(dir, 'package.json')} can't be read: ${message(e)}`);
    return null;
  }
}

// The kit's version from its package.json object: the izzy-ds package, at an exact version.
function kitVersionOf(file: string, pkg: Record<string, unknown>): string {
  if (pkg['name'] !== 'izzy-ds') throw new Error(`${file} is not the izzy-ds package (name ${JSON.stringify(pkg['name'])})`);
  const v = pkg['version'];
  if (typeof v !== 'string' || !isStrictSemver(v)) throw new Error(`${file}: version ${JSON.stringify(v)} is not an exact semver version`);
  return v;
}

// kitVersion through a bounded regular-file read (a FIFO or a huge file in its place is an error, never a wait).
async function readKitVersion(pkgReal: string): Promise<string> {
  const file = path.join(pkgReal, 'package.json');
  const { text, tooLarge } = await readTextCapped(pkgReal, 'package.json', MAX_PACKAGE_JSON);
  if (tooLarge) throw new Error(`${file} is larger than ${MAX_PACKAGE_JSON} bytes`);
  const json: unknown = JSON.parse(text);
  if (json === null || typeof json !== 'object' || Array.isArray(json)) throw new Error(`${file} is not a JSON object`);
  return kitVersionOf(file, json as Record<string, unknown>);
}

const depNames = (pj: Record<string, unknown>): string[] => {
  const names = new Set<string>();
  for (const field of ['dependencies', 'optionalDependencies', 'peerDependencies']) {
    const deps = pj[field];
    if (deps !== null && typeof deps === 'object' && !Array.isArray(deps)) for (const n of Object.keys(deps)) names.add(n);
  }
  return [...names].sort(byName);
};

// The package a bare specifier names: `name` of `name/sub`, `@scope/name` of `@scope/name/sub`.
const packageOf = (specifier: string): string => specifier.split('/', specifier.startsWith('@') ? 2 : 1).join('/');

/**
 * The packages a package's `imports` map (`#name` → target, nested under conditions) reaches outside itself: a target
 * `./…` inside the package is covered by the package's own digest; a bare specifier is a lookup like a dependency's, so
 * it is followed; anything else (an absolute path, `../`, a URL) would load a file no digest covers, so it is a problem.
 */
function importsTargets(dir: string, pj: Record<string, unknown>, problems: string[]): string[] {
  const out = new Set<string>();
  const visit = (key: string, v: unknown): void => {
    if (typeof v === 'string') {
      if (v.startsWith('./') && !v.split('/').includes('..')) return;
      if (PACKAGE_NAME.test(packageOf(v)) && !v.startsWith('.')) out.add(packageOf(v));
      else problems.push(`${path.join(dir, 'package.json')} imports maps ${key} to ${JSON.stringify(v)}, outside the package and no package izzy-ds can follow`);
    } else if (Array.isArray(v)) for (const x of v) visit(key, x);
    else if (v !== null && typeof v === 'object') for (const x of Object.values(v)) visit(key, x);
  };
  const imports = pj['imports'];
  if (imports !== null && typeof imports === 'object' && !Array.isArray(imports)) for (const [k, v] of Object.entries(imports)) visit(k, v);
  return [...out].sort(byName);
}

const exists = (p: string) => lstat(p).then(
  () => true,
  (e: unknown) => {
    if (isMissing(e)) return false;
    throw e;
  },
);

// Whether the package folder at `dir` has a package.json with an `exports` field (read bounded; unreadable: no).
async function hasExports(dir: string): Promise<boolean> {
  try {
    const { text, tooLarge } = await readTextCapped(dir, 'package.json', MAX_PACKAGE_JSON);
    if (tooLarge) return false;
    const json: unknown = JSON.parse(text);
    return json !== null && typeof json === 'object' && !Array.isArray(json) && Object.hasOwn(json, 'exports');
  } catch {
    return false;
  }
}

/**
 * The folder Node's ESM resolver loads for the bare specifier `name` imported from the package folder `from` (its real
 * path, as Node resolves a module's own location): the first `<dir>/node_modules/<name>` that is a folder, walking up
 * from `from` to the file system's root (PACKAGE_RESOLVE), or null when there is none. Where CommonJS's require would pick
 * something else on the way (a file `<name>.js` and the like, which it tries before a folder; a folder with no
 * package.json, which it passes over; a node_modules folder's own node_modules, which it skips) the two loaders disagree
 * (a file candidate beside a folder whose package.json has `exports` doesn't count: require resolves the exports first)
 * and izzy-ds can't say which one runs, so that is a problem, never a guess.
 */
async function lookup(from: string, name: string, problems: string[]): Promise<string | null> {
  for (let dir = from; ; ) {
    const base = path.join(dir, 'node_modules', ...name.split('/'));
    const [folder, ...files] = await Promise.all([
      stat(base).then((st) => (st.isDirectory() ? 'folder' : 'file'), (e: unknown) => {
        if (isMissing(e)) return null;
        throw e;
      }),
      ...FILE_CANDIDATES.map((ext) => exists(base + ext)),
    ]);
    const fileAt = folder === 'file' ? base : FILE_CANDIDATES.find((_, i) => files[i]);
    // a folder whose package.json has `exports` is resolved through them before any file candidate (resolveExports
    // comes first in Module._findPath), so both loaders take the folder
    if (fileAt !== undefined && !(folder === 'folder' && (await hasExports(base)))) {
      const shown = folder === 'file' ? base : base + fileAt;
      problems.push(`${shown} is a file CommonJS would load for ${name} where ESM loads a folder; izzy-ds can't say which one runs, so remove it`);
      return null;
    }
    if (folder === 'folder') {
      if (path.basename(dir) === 'node_modules') {
        problems.push(`${base} is inside a node_modules folder's own node_modules, which CommonJS skips and ESM loads; izzy-ds can't say which one runs`);
        return null;
      }
      const real = await realpath(base);
      if (!(await exists(path.join(real, 'package.json')))) {
        problems.push(`${base} has no package.json: ESM loads it, CommonJS may load another ${name}; izzy-ds can't say which one runs`);
        return null;
      }
      return real;
    }
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/**
 * The installed package's runtime dependency closure, as Node resolves it from each importing package's real folder:
 * every name in `dependencies`, `optionalDependencies` and `peerDependencies`, and every package its `imports` map names,
 * looked up as `lookup` does, then the same for each package found. Each lookup is recorded in `resolutions` (`<name>
 * from <importer>` → the real folder it resolves to, or null when it resolves to nothing), so a lookup that moves to
 * another folder changes the snapshot even when both folders are covered; each folder is digested once, in
 * `dependencies` (`<name> at <real folder>` → the digest of all its files but its own top-level `node_modules`, whose
 * packages are looked up in turn; a `node_modules` folder deeper in a package is a problem, as Node would resolve from it
 * and izzy-ds doesn't). One wave of packages at a time; the same tree always gives the same keys.
 */
async function dependencyClosure(
  pkgReal: string,
  pkgJson: Record<string, unknown>,
  w: Walk,
): Promise<{ dependencies: Record<string, string>; resolutions: Record<string, string | null> }> {
  const problems = w.problems;
  const dependencies: Record<string, string> = {};
  const resolutions: Record<string, string | null> = {};
  const seen = new Set<string>([pkgReal]);
  for (let wave: { real: string; pj: Record<string, unknown> | null }[] = [{ real: pkgReal, pj: pkgJson }]; wave.length > 0; ) {
    const wanted: { from: string; name: string }[] = [];
    for (const { real: from, pj } of wave) {
      if (pj === null) continue;
      const names = new Set<string>();
      for (const name of depNames(pj)) {
        if (PACKAGE_NAME.test(name)) names.add(name);
        else problems.push(`${path.join(from, 'package.json')} names ${JSON.stringify(name)}, which isn't a package name`);
      }
      for (const name of importsTargets(from, pj, problems)) names.add(name);
      for (const name of [...names].sort(byName)) wanted.push({ from, name });
    }
    const looked = await mapLimit(wanted, ({ from, name }) => lookup(from, name, problems));
    const next: { key: string; real: string }[] = [];
    for (const [i, real] of looked.entries()) {
      const { from, name } = wanted[i]!;
      resolutions[`${name} from ${from}`] = real;
      if (real === null || seen.has(real)) continue;
      seen.add(real);
      next.push({ key: `${name} at ${real}`, real });
    }
    const nested = (rel: string): boolean => rel === 'node_modules';
    const digests = await mapLimit(next, async ({ real }) => {
      const { pairs: files, kept } = await filesUnder(real, '', w, nested, (rel) => rel === 'package.json');
      for (const [rel] of files) {
        if (rel.split('/').slice(0, -1).includes('node_modules')) {
          problems.push(`${path.join(real, ...rel.split('/'))} is in a node_modules folder inside the package, which Node resolves from and izzy-ds doesn't follow`);
          break;
        }
      }
      return { digest: digestOfPairs(files), pj: packageJsonOf(real, kept.get('package.json'), problems) };
    });
    for (const [i, { key }] of next.entries()) dependencies[key] = digests[i]!.digest;
    wave = next.map(({ real }, i) => ({ real, pj: digests[i]!.pj }));
  }
  return { dependencies, resolutions };
}

// ---- the snapshot ---------------------------------------------------------------------------------------------------------

// The snapshot of the repository at `realRoot`, with every problem that keeps it from being trusted as it is. `snapshot`
// is null when there is nothing to compare (izzy-ds not installed, its package unreadable). Each metadata file (the
// config, the manifests, each package.json) is read once, bounded, and digested and parsed from the same bytes; the walk
// stops at `budget` (TRUST_BUDGET) with "too large to verify".
async function snapshotOf(
  realRoot: string,
  pkgRoot?: string,
  budget: TrustBudget = TRUST_BUDGET,
): Promise<{ snapshot: TrustSnapshot | null; problems: string[]; unread?: Unread; starts?: string[] }> {
  const w = newWalk(budget);
  const problems = w.problems;
  const cfg = await readConfig(realRoot, w);
  if (cfg === null) return { snapshot: null, problems };
  const { config } = cfg;
  assertPackageDir(config.packageDir, CONFIG_PATH);
  const pkgDir = pkgRoot ?? path.join(realRoot, ...config.packageDir.split('/'), 'node_modules', 'izzy-ds');
  let pkgReal: string;
  try {
    pkgReal = await realpath(pkgDir);
    if (!(await stat(pkgReal)).isDirectory()) throw new Error('not a folder');
  } catch (e) {
    const why = isMissing(e) ? "izzy-ds isn't installed" : `izzy-ds's package can't be read (${message(e)})`;
    return { snapshot: null, problems: [`${why} at ${pkgDir}; install the project's dependencies, then trust it`] };
  }
  const own: [string, string][] = [];
  const kept = new Map<string, Uint8Array>();
  for (const part of PACKAGE_PARTS) {
    const r = await filesUnder(pkgReal, part, w, undefined, (rel) => rel === 'package.json' || rel === NATIVE_MANIFEST);
    own.push(...r.pairs);
    for (const [k, v] of r.kept) kept.set(k, v);
  }
  const pjBytes = kept.get('package.json');
  const pj = packageJsonOf(pkgReal, pjBytes, problems);
  let version: string;
  try {
    if (pj === null) throw new Error(pjBytes === undefined ? 'no package.json could be read' : 'its package.json is not usable');
    version = kitVersionOf(path.join(pkgReal, 'package.json'), pj);
  } catch (e) {
    return { snapshot: null, problems: [...problems, `${pkgDir} isn't an izzy-ds package: ${message(e)}`] };
  }
  const configs = await configDigests(realRoot, cfg.digest, w);
  const native = nativeDigests(pkgReal, new Map(own), kept.get(NATIVE_MANIFEST), w);
  const { executables, executablePaths, starts } = await executableDigests(realRoot, config, pkgReal, w);
  const snapshot: TrustSnapshot = {
    repo: realRoot,
    kitVersion: version,
    packageDigest: digestOfPairs(own),
    packagePath: pkgReal,
    configDigests: configs,
    native,
    executables,
    executablePaths,
    ...(await dependencyClosure(pkgReal, pj!, w)),
  };
  return { snapshot, problems, unread: w.unread, starts };
}

/**
 * What `izzy-ds trust` shows and records for the repository at `root`. `pkgRoot` defaults to the project's installed copy,
 * `<root>/<config.packageDir>/node_modules/izzy-ds` (its real path: npm, pnpm's link, Yarn's node-modules and pnpm linkers).
 * Throws TrustError naming every problem that keeps it from being trusted as it is: a link or a non-file in the package,
 * a native file that doesn't match the package's native manifest, an executable that doesn't match its pinned digest.
 */
export async function computeTrustSnapshot(root: string, pkgRoot?: string, budget: TrustBudget = TRUST_BUDGET): Promise<TrustSnapshot> {
  return (await trustSnapshotView(root, pkgRoot, budget)).snapshot;
}

/**
 * computeTrustSnapshot's snapshot, and beside it, for display only, the paths a launch starts (TrustedExecutable.starts):
 * `trust` keeps them on their own lines when it groups a folder. They are never part of the snapshot or the record.
 */
export async function trustSnapshotView(root: string, pkgRoot?: string, budget: TrustBudget = TRUST_BUDGET): Promise<{ snapshot: TrustSnapshot; starts: string[] }> {
  const { snapshot, problems, starts } = await snapshotOf(await realpath(root), pkgRoot, budget);
  if (snapshot === null || problems.length > 0) throw new TrustError(problems);
  return { snapshot, starts: starts ?? [] };
}

// ---- the trust file ---------------------------------------------------------------------------------------------------------

// The trust file in the per-user folder `dir`: empty when absent; otherwise opened once without following a link, its
// descriptor checked by checkUserStateFile's rules (a regular file, this user's, writable by nobody else) and read
// (readUserStateFile), then parsed as a trust file, or PlanError('user-dir') names it. On Windows there are no owner or
// mode checks: Node has no API for ACLs, and the folder is in the user's own profile.
async function readTrustFile(dir: string, env: NodeJS.ProcessEnv, platform: NodeJS.Platform): Promise<TrustFile> {
  const file = path.join(dir, TRUST_FILE);
  const read = await readUserStateFile(file, MAX_TRUST_FILE, platform, process.getuid?.(), env);
  if (read === 'absent') return { version: 1, repos: {} };
  const { text, tooLarge } = read;
  if (tooLarge) throw new PlanError('user-dir', `${file} is larger than ${MAX_TRUST_FILE} bytes; delete it and trust each repository again`);
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new PlanError('user-dir', `${file} isn't valid JSON; delete it and trust each repository again`);
  }
  const parsed = fileSchema.safeParse(json);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    throw new PlanError('user-dir', `${file} isn't a trust file (${issue.path.join('.') || '(root)'}: ${issue.message}); delete it and trust each repository again`);
  }
  return parsed.data;
}

// The record for `realRoot`, or null: no per-user folder, no trust file, no record under its key, or one whose `repo`
// isn't this folder. The per-user folder must lie outside the checkout (assertStateDirOutside).
async function recordFor(realRoot: string, env: NodeJS.ProcessEnv, platform: NodeJS.Platform): Promise<TrustRecord | null> {
  await assertStateDirOutside(realRoot, env);
  const dir = await userStateDirIfAny(env, platform);
  if (dir === null) return null;
  return storedRecord((await readTrustFile(dir, env, platform)).repos, realRoot, platform);
}

/** The record of the folder at `realRoot` among `repos` (a trust file's): the one under its key whose `repo` is exactly it. */
export function storedRecord(repos: Record<string, TrustRecord>, realRoot: string, platform: NodeJS.Platform = process.platform): TrustRecord | null {
  const key = trustKey(realRoot, platform);
  const record = Object.hasOwn(repos, key) ? repos[key]! : null;
  return record !== null && sameRepo(record.repo, realRoot) ? record : null;
}

/** The stored record for the repository at `root`, or null (what `izzy-ds trust` compares its snapshot with). */
export async function trustRecord(root: string, env: NodeJS.ProcessEnv = process.env): Promise<TrustRecord | null> {
  return recordFor(await realpath(root), env, process.platform);
}

function diffMap(label: string, then: Record<string, string | null>, now: Record<string, string | null>, out: string[]): void {
  for (const k of [...new Set([...Object.keys(then), ...Object.keys(now)])].sort(byName)) {
    const a = Object.hasOwn(then, k) ? then[k] : undefined;
    const b = Object.hasOwn(now, k) ? now[k] : undefined;
    if (a === b) continue;
    const item = `${label}${k}`;
    if (a === undefined) out.push(`${item} is new since it was trusted`);
    else if (b === undefined) out.push(`${item} is no longer there since it was trusted`);
    else if (a === null) out.push(`${item} appeared since it was trusted`);
    else if (b === null) out.push(`${item} is gone since it was trusted`);
    else out.push(`${item} changed since it was trusted`);
  }
}

/**
 * Whether what differs between `then` and `now` includes the installed izzy-ds itself: its version, its files, its
 * folder, or its runtime dependencies (review 1 of PR #67, T01). Running `trust` again then runs that changed copy.
 */
export function kitChanged(then: TrustSnapshot, now: TrustSnapshot): boolean {
  const same = (a: Record<string, unknown>, b: Record<string, unknown>) => {
    const ka = Object.keys(a);
    return ka.length === Object.keys(b).length && ka.every((k) => Object.hasOwn(b, k) && a[k] === b[k]);
  };
  return (
    then.kitVersion !== now.kitVersion ||
    then.packageDigest !== now.packageDigest ||
    then.packagePath !== now.packagePath ||
    !same(then.dependencies, now.dependencies) ||
    !same(then.resolutions, now.resolutions)
  );
}

/**
 * One line per item of `now` that differs from the trusted `then`. An executable `unread` names (taken with problems, so
 * never trusted) is compared as `then` holds it: its problem says what happened, never also "gone" or "changed" (J1).
 */
export function trustDifferences(then: TrustSnapshot, taken: TrustSnapshot, unread?: Unread): string[] {
  const asThen = (m: Record<string, string | null>, was: Record<string, string | null>, keys: ReadonlySet<string> | undefined) =>
    keys === undefined || keys.size === 0 ? m : Object.fromEntries(Object.entries(m).map(([k, v]) => [k, keys.has(k) && Object.hasOwn(was, k) ? was[k]! : v]));
  const now: TrustSnapshot = {
    ...taken,
    executables: asThen(taken.executables, then.executables, unread?.executables),
    executablePaths: asThen(taken.executablePaths, then.executablePaths, unread?.executablePaths),
  };
  const out: string[] = [];
  if (then.repo !== now.repo) out.push(`the repository is now ${now.repo}, not ${then.repo}`);
  if (then.kitVersion !== now.kitVersion) out.push(`the installed izzy-ds is ${now.kitVersion}, not the trusted ${then.kitVersion}`);
  if (then.packagePath !== now.packagePath) out.push(`the installed izzy-ds package is now ${now.packagePath}, not the trusted ${then.packagePath}`);
  else if (then.packageDigest !== now.packageDigest) out.push(`the installed izzy-ds package's files changed (${now.packagePath})`);
  diffMap('', then.configDigests, now.configDigests, out);
  diffMap('', then.native, now.native, out);
  diffMap('', then.executables, now.executables, out);
  // a path moved to another file says so once: by its digest when that changed, else by where it now resolves
  const unchanged = (m: Record<string, string | null>) =>
    Object.fromEntries(Object.entries(m).filter(([k]) => then.executables[k] === now.executables[k]));
  diffMap('the real path of ', unchanged(then.executablePaths), unchanged(now.executablePaths), out);
  diffMap('the dependency ', then.dependencies, now.dependencies, out);
  diffMap('the dependency lookup ', then.resolutions, now.resolutions, out);
  return out;
}

/**
 * Whether the repository at `root` is trusted on this machine: a record for its real path, and a snapshot taken now with
 * no problem and nothing that differs from it. Never throws: whatever keeps it from being trusted is a reason.
 */
export async function verifyTrust(root: string, env: NodeJS.ProcessEnv = process.env, budget: TrustBudget = TRUST_BUDGET): Promise<TrustStatus> {
  try {
    const realRoot = await realpath(root);
    const record = await recordFor(realRoot, env, process.platform);
    if (record === null) return { trusted: false, reasons: [`${realRoot} is not trusted on this machine`] };
    const { snapshot, problems, unread, starts } = await snapshotOf(realRoot, undefined, budget);
    const reasons = [...problems, ...(snapshot === null ? [] : trustDifferences(record, snapshot, unread))];
    return {
      trusted: reasons.length === 0,
      reasons,
      ...(snapshot !== null && kitChanged(record, snapshot) ? { kitChanged: true as const } : {}),
      ...(reasons.length > 0 && starts !== undefined && starts.length > 0 ? { starts } : {}),
    };
  } catch (e) {
    return { trusted: false, reasons: [message(e)] };
  }
}

/**
 * Records `snapshot` (computeTrustSnapshot's) as trusted on `date`, replacing this repository's record and keeping every
 * other one: under the trust file's lock, read again, then written 0600 through writeUserStateFile. A trust file that
 * can't be read as one is refused, never overwritten; nor is one this record would take past MAX_TRUST_FILE (the reader's
 * limit), so a new record never makes the others unreadable. Resolves to null, or to a warning when the record was renamed
 * into place and only the lock's release failed afterwards: the trust is recorded, the stale lock is the warning's subject.
 * `lock` is withUserStateLock (a parameter for the tests that make its release fail).
 */
export async function recordTrust(
  snapshot: TrustSnapshot,
  date: string,
  env: NodeJS.ProcessEnv = process.env,
  lock: typeof withUserStateLock = withUserStateLock,
): Promise<string | null> {
  const platform = process.platform;
  const record = recordSchema.parse({ ...snapshot, trustedAt: date });
  await assertStateDirOutside(record.repo, env);
  const dir = await ensureUserStateDir(env, platform);
  let written = false;
  try {
    await lock(dir, TRUST_FILE, async (lockDir) => {
      const file = await readTrustFile(dir, env, platform);
      file.repos[trustKey(record.repo, platform)] = record;
      await writeTrustFile(dir, file, env, platform, lockDir);
      written = true;
    });
  } catch (e) {
    if (!written) throw e;
    return `the trust record was written, but its lock in ${dir} couldn't be released (${message(e)}); if a later izzy-ds run says the trust file is locked, delete the lock folder it names`;
  }
  return null;
}

// Writes the trust file under its lock, refusing one past the reader's limit (the old file then stays as it was).
async function writeTrustFile(dir: string, file: TrustFile, env: NodeJS.ProcessEnv, platform: NodeJS.Platform, lockDir: string): Promise<void> {
  const text = prettyJson(file);
  const size = Buffer.byteLength(text, 'utf8');
  if (size > MAX_TRUST_FILE) {
    throw new PlanError(
      'user-dir',
      `the trust file would be ${size} bytes, larger than ${MAX_TRUST_FILE} bytes (the most izzy-ds reads), so nothing was recorded and ${path.join(dir, TRUST_FILE)} is as it was; revoke repositories you no longer use (trust --revoke --root <folder>), then trust this one again`,
    );
  }
  await writeUserStateFile(TRUST_FILE, text, env, platform, lockDir);
}

/**
 * Removes the record of the repository at `realRoot` (a real path), keeping every other one; with no record, changes
 * nothing. Resolves to whether a record was removed.
 */
async function revokeRecord(realRoot: string, env: NodeJS.ProcessEnv, platform: NodeJS.Platform): Promise<boolean> {
  await assertStateDirOutside(realRoot, env);
  const dir = await userStateDirIfAny(env, platform);
  if (dir === null) return false;
  return withUserStateLock(dir, TRUST_FILE, async (lockDir) => {
    const file = await readTrustFile(dir, env, platform);
    const key = trustKey(realRoot, platform);
    if (!Object.hasOwn(file.repos, key) || !sameRepo(file.repos[key]!.repo, realRoot)) return false;
    delete file.repos[key];
    await writeTrustFile(dir, file, env, platform, lockDir);
    return true;
  });
}

/** Removes the record of the repository at `root`, keeping every other one; with no record, changes nothing. */
export async function revokeTrust(root: string, env: NodeJS.ProcessEnv = process.env): Promise<boolean> {
  return revokeRecord(await realpath(root), env, process.platform);
}

/**
 * Which record `trust --revoke` removes, found without the repository's config (a checkout that lost it can still be
 * revoked). With `exact` (the folder was given with --root), only the record of `folder`'s real path. Otherwise `folder`
 * is the working folder: its own record, else the one record of a repository it lies inside; inside more than one, it
 * would have to guess, so `ambiguous` lists them and nothing is removed.
 */
export async function revokeTarget(
  folder: string,
  exact: boolean,
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ repo: string | null; ambiguous: string[] }> {
  const platform = process.platform;
  const real = await realpath(folder);
  const own = await recordFor(real, env, platform);
  if (own !== null || exact) return { repo: own === null ? null : real, ambiguous: [] };
  const dir = await userStateDirIfAny(env, platform);
  if (dir === null) return { repo: null, ambiguous: [] };
  const { repos } = await readTrustFile(dir, env, platform);
  const sep = platform === 'win32' ? '\\' : '/';
  const around = Object.values(repos)
    .map((r) => r.repo)
    .filter((repo) => real.startsWith(repo.endsWith(sep) ? repo : `${repo}${sep}`))
    .sort(byName);
  if (around.length === 1) return { repo: around[0]!, ambiguous: [] };
  return { repo: null, ambiguous: around };
}

/** Removes the record whose repository is exactly `realRoot` (revokeTarget's answer). */
export async function revokeTrustAt(realRoot: string, env: NodeJS.ProcessEnv = process.env): Promise<boolean> {
  return revokeRecord(realRoot, env, process.platform);
}

/**
 * Why the running izzy-ds (`pkgRoot`, default packageRoot()) isn't the project's pinned install, or null when it is: its
 * real path is the real path of `<root>/<config.packageDir>/node_modules/izzy-ds`, and `<config.packageDir>/package.json`
 * pins `devDependencies["izzy-ds"]` to an exact version, the installed one.
 */
export async function pinnedInstallProblem(root: string, pkgRoot: string = packageRoot()): Promise<string | null> {
  const realRoot = await realpath(root);
  const config = await loadConfig(realRoot);
  assertPackageDir(config.packageDir, CONFIG_PATH);
  const pd = config.packageDir;
  const manifestRel = pd === '.' ? 'package.json' : `${pd}/package.json`;
  let pinned: unknown;
  try {
    const { text, tooLarge } = await readTextCapped(realRoot, manifestRel, MAX_PACKAGE_JSON);
    if (tooLarge) return `${manifestRel} is larger than ${MAX_PACKAGE_JSON} bytes`;
    const json = JSON.parse(text) as { devDependencies?: Record<string, unknown> } | null;
    const dev = json?.devDependencies;
    pinned = dev !== null && typeof dev === 'object' && Object.hasOwn(dev, 'izzy-ds') ? dev['izzy-ds'] : undefined;
  } catch (e) {
    return `${manifestRel} can't be read: ${message(e)}`;
  }
  if (typeof pinned !== 'string' || !isStrictSemver(pinned)) {
    return `izzy-ds must be pinned to an exact version in ${manifestRel} devDependencies (it is ${pinned === undefined ? 'missing' : JSON.stringify(pinned)})`;
  }
  const installed = path.join(realRoot, ...pd.split('/'), 'node_modules', 'izzy-ds');
  const [running, inst] = await Promise.all([realpath(pkgRoot).catch(() => null), realpath(installed).catch(() => null)]);
  if (inst === null) return `izzy-ds isn't installed at ${installed}; install the project's dependencies`;
  if (running === null || trustKey(running) !== trustKey(inst)) return `the running izzy-ds (${pkgRoot}) is not the project's installed izzy-ds (${inst})`;
  let version: string;
  try {
    version = await readKitVersion(inst);
  } catch (e) {
    return `${inst} isn't an izzy-ds package: ${message(e)}`;
  }
  if (version !== pinned) return `the installed izzy-ds is ${version}, but ${manifestRel} pins ${pinned}`;
  return null;
}
