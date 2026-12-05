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
import { CONFIG_PATH, loadConfig, type Config } from '../../core/config.js';
import { loadNativeManifest, verifiedNativePath } from '../../core/native.js';
import { packageRoot } from '../../core/package-root.js';
import { readBytesStable, readTextCapped, sha256 } from '../../core/safe-fs.js';
import { trustExecutables } from '../../core/trust-executables.js';
import { assertPackageDir } from '../detect.js';
import { isMissing } from '../errno.js';
import { prettyJson } from '../json.js';
import { isStrictSemver, kitVersion } from '../package.js';
import { BlockError, blockDigest, findBlock } from '../plan/blocks.js';
import { MANIFEST_PATH, loadManifest } from '../plan/manifest.js';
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
  dependencies: Record<string, string>; // each package folder of the runtime dependency closure (dependencyClosure): `<name> at <real folder>` → sha256
  resolutions: Record<string, string | null>; // each lookup of that closure: `<name> from <importer's real folder>` → the real folder, or null
}
export interface TrustRecord extends TrustSnapshot {
  trustedAt: string;
}
export interface TrustStatus {
  trusted: boolean;
  reasons: string[]; // one reason per changed item
}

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
const MAX_DIGESTED_FILE = 64 * 1024 * 1024;
// A package.json read to follow the dependencies.
const MAX_PACKAGE_JSON = 1024 * 1024;
// The installed package's own files (Task 17): what npm packs from izzy-ds (package.json `files`) plus its manifest.
const PACKAGE_PARTS = ['package.json', 'compat.json', 'dist', 'native-dist', 'skills', 'templates'];
// Files hashed at once.
const HASHING = 32;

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
 */
async function filesUnder(top: string, rel: string, problems: string[], skip: (rel: string) => boolean = () => false): Promise<[string, string][]> {
  const files: string[] = [];
  const shown = (r: string) => path.join(top, ...r.split('/'));
  const visit = async (r: string): Promise<void> => {
    const st = await lstat(shown(r)).catch((e: unknown) => {
      if (isMissing(e)) return null;
      throw e;
    });
    if (st === null) return;
    if (st.isSymbolicLink()) problems.push(`${shown(r)} is a symbolic link, which izzy-ds never follows: what it points at is in no digest`);
    else if (st.isFile()) files.push(r);
    else if (st.isDirectory()) {
      const names = (await readdir(shown(r))).sort(byName);
      for (const n of names) {
        const child = r === '' ? n : `${r}/${n}`;
        if (!skip(child)) await visit(child);
      }
    } else problems.push(`${shown(r)} is not a regular file or folder`);
  };
  await visit(rel);
  return mapLimit(files, async (r): Promise<[string, string]> => {
    try {
      const { bytes, tooLarge } = await readSlot(() => readBytesStable(top, r, MAX_DIGESTED_FILE));
      if (tooLarge) throw new Error(`larger than ${MAX_DIGESTED_FILE} bytes`);
      return [r, sha256(bytes)];
    } catch (e) {
      problems.push(`${shown(r)} can't be read: ${message(e)}`);
      return [r, 'unreadable'];
    }
  });
}

// The digest of a repository file (null when it is absent), read contained in the root: a file past MAX_DIGESTED_FILE,
// or one the contained read refuses (a link out of the repository, a folder), is a problem.
async function repoFileDigest(root: string, rel: string, problems: string[]): Promise<string | null> {
  try {
    const { bytes, tooLarge } = await readBytesStable(root, rel, MAX_DIGESTED_FILE);
    if (!tooLarge) return sha256(bytes);
    problems.push(`${rel} is larger than ${MAX_DIGESTED_FILE} bytes`);
  } catch (e) {
    if (isMissing(e)) return null;
    problems.push(`${rel} can't be read: ${message(e)}`);
  }
  return null;
}

// `.izzy-ds/config.json`, `.izzy-ds/manifest.json`, every file the manifest lists, and every managed block it lists (by
// blockKey), each as it is on disk now. The manifest is repo content, so it is read through loadManifest's validation.
async function configDigests(root: string, problems: string[]): Promise<Record<string, string | null>> {
  const out: Record<string, string | null> = {};
  out[CONFIG_PATH] = await repoFileDigest(root, CONFIG_PATH, problems);
  out[MANIFEST_PATH] = await repoFileDigest(root, MANIFEST_PATH, problems);
  const manifest = await loadManifest(root).catch((e: unknown) => {
    problems.push(message(e));
    return null;
  });
  if (manifest === null) return out;
  for (const rel of Object.keys(manifest.files).sort(byName)) out[rel] = await repoFileDigest(root, rel, problems);
  for (const key of Object.keys(manifest.blocks).sort(byName)) {
    const at = key.lastIndexOf('#');
    const host = key.slice(0, at);
    const marker = key.slice(at + 1);
    out[key] = null;
    try {
      const { bytes, tooLarge } = await readBytesStable(root, host, MAX_DIGESTED_FILE);
      if (tooLarge) {
        problems.push(`${host} is larger than ${MAX_DIGESTED_FILE} bytes`);
        continue;
      }
      const found = findBlock(new TextDecoder().decode(bytes), host, marker);
      if (found !== null) out[key] = blockDigest(found.content);
    } catch (e) {
      if (isMissing(e)) continue;
      problems.push(e instanceof BlockError ? `${key}: ${e.message}` : `${host} can't be read: ${message(e)}`);
    }
  }
  return out;
}

// The installed package's native manifest, each entry verified against its file (verifiedNativePath: a regular file in
// the package with the manifest's digest). A package with no native-dist/manifest.json has no native files to vouch for;
// a manifest that is there but a link, unreadable or invalid, and a file that doesn't match it, are problems.
async function nativeDigests(pkgReal: string, problems: string[]): Promise<Record<string, string>> {
  const at = path.join(pkgReal, 'native-dist', 'manifest.json');
  const there = await lstat(at).then(
    () => true,
    (e: unknown) => {
      if (isMissing(e)) return false;
      throw e;
    },
  );
  if (!there) return {};
  let files: Record<string, string>;
  try {
    files = (await loadNativeManifest(pkgReal)).files;
  } catch (e) {
    problems.push(message(e));
    return {};
  }
  const out: Record<string, string> = {};
  for (const rel of Object.keys(files).sort(byName)) {
    out[rel] = files[rel]!;
    await verifiedNativePath(rel, pkgReal).catch((e: unknown) => problems.push(message(e)));
  }
  return out;
}

// The digest of an executable a resolver names (null when absent): the file it resolves to, which must be a regular file,
// read without following a link swapped in after the lookup.
async function executableDigest(abs: string, problems: string[]): Promise<string | null> {
  let real: string;
  try {
    real = await realpath(abs);
  } catch (e) {
    if (isMissing(e)) return null;
    problems.push(`${abs} can't be read: ${message(e)}`);
    return null;
  }
  try {
    if (!(await stat(real)).isFile()) {
      problems.push(`${abs} is not a regular file`);
      return null;
    }
    const { bytes, tooLarge } = await readSlot(() => readBytesStable(path.dirname(real), path.basename(real), MAX_DIGESTED_FILE));
    if (tooLarge) throw new Error(`larger than ${MAX_DIGESTED_FILE} bytes`);
    return sha256(bytes);
  } catch (e) {
    problems.push(`${abs} can't be read: ${message(e)}`);
    return null;
  }
}

async function executableDigests(root: string, config: Config, problems: string[]): Promise<Record<string, string | null>> {
  const out: Record<string, string | null> = {};
  for (const resolve of trustExecutables) {
    for (const exe of await resolve(root, config)) {
      if (!path.isAbsolute(exe.path)) {
        problems.push(`${exe.path} is not an absolute path; a trust resolver must name an executable by its absolute path`);
        continue;
      }
      const d = await executableDigest(exe.path, problems);
      out[exe.path] = d;
      if (exe.expected !== undefined && d !== null && d !== exe.expected) problems.push(`${exe.path} doesn't match its pinned digest`);
    }
  }
  return out;
}

// ---- the runtime dependency closure -------------------------------------------------------------------------------------

// A package name npm accepts as a folder name: `name` or `@scope/name`, no path tricks.
const PACKAGE_NAME = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/i;
// What CommonJS's require tries as a file before the folder of the same name, in each node_modules folder (LOAD_AS_FILE).
const FILE_CANDIDATES = ['.js', '.json', '.node', '.cjs', '.mjs'];

async function readPackageJson(dir: string, problems: string[]): Promise<Record<string, unknown> | null> {
  try {
    const { text, tooLarge } = await readTextCapped(dir, 'package.json', MAX_PACKAGE_JSON);
    if (tooLarge) throw new Error(`larger than ${MAX_PACKAGE_JSON} bytes`);
    const json: unknown = JSON.parse(text);
    if (json === null || typeof json !== 'object' || Array.isArray(json)) throw new Error('not a JSON object');
    return json as Record<string, unknown>;
  } catch (e) {
    if (isMissing(e)) return null;
    problems.push(`${path.join(dir, 'package.json')} can't be read: ${message(e)}`);
    return null;
  }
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

/**
 * The folder Node's ESM resolver loads for the bare specifier `name` imported from the package folder `from` (its real
 * path, as Node resolves a module's own location): the first `<dir>/node_modules/<name>` that is a folder, walking up
 * from `from` to the file system's root (PACKAGE_RESOLVE), or null when there is none. Where CommonJS's require would pick
 * something else on the way (a file `<name>.js` and the like, which it tries before a folder; a folder with no
 * package.json, which it passes over; a node_modules folder's own node_modules, which it skips) the two loaders disagree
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
    if (fileAt !== undefined) {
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
  problems: string[],
): Promise<{ dependencies: Record<string, string>; resolutions: Record<string, string | null> }> {
  const dependencies: Record<string, string> = {};
  const resolutions: Record<string, string | null> = {};
  const seen = new Set<string>([pkgReal]);
  for (let wave = [pkgReal]; wave.length > 0; ) {
    const wanted: { from: string; name: string }[] = [];
    for (const [i, pj] of (await mapLimit(wave, (from) => readPackageJson(from, problems))).entries()) {
      if (pj === null) continue;
      const from = wave[i]!;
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
      const files = await filesUnder(real, '', problems, nested);
      for (const [rel] of files) {
        if (rel.split('/').slice(0, -1).includes('node_modules')) {
          problems.push(`${path.join(real, ...rel.split('/'))} is in a node_modules folder inside the package, which Node resolves from and izzy-ds doesn't follow`);
          break;
        }
      }
      return digestOfPairs(files);
    });
    for (const [i, { key }] of next.entries()) dependencies[key] = digests[i]!;
    wave = next.map(({ real }) => real);
  }
  return { dependencies, resolutions };
}

// ---- the snapshot ---------------------------------------------------------------------------------------------------------

// The snapshot of the repository at `realRoot`, with every problem that keeps it from being trusted as it is. `snapshot`
// is null when there is nothing to compare (izzy-ds not installed, its package unreadable).
async function snapshotOf(realRoot: string, pkgRoot?: string): Promise<{ snapshot: TrustSnapshot | null; problems: string[] }> {
  const problems: string[] = [];
  const config = await loadConfig(realRoot);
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
  let version: string;
  try {
    version = kitVersion(pkgReal);
  } catch (e) {
    return { snapshot: null, problems: [`${pkgDir} isn't an izzy-ds package: ${message(e)}`] };
  }
  const own: [string, string][] = [];
  for (const part of PACKAGE_PARTS) own.push(...(await filesUnder(pkgReal, part, problems)));
  const snapshot: TrustSnapshot = {
    repo: realRoot,
    kitVersion: version,
    packageDigest: digestOfPairs(own),
    packagePath: pkgReal,
    configDigests: await configDigests(realRoot, problems),
    native: await nativeDigests(pkgReal, problems),
    executables: await executableDigests(realRoot, config, problems),
    ...(await dependencyClosure(pkgReal, problems)),
  };
  return { snapshot, problems };
}

/**
 * What `izzy-ds trust` shows and records for the repository at `root`. `pkgRoot` defaults to the project's installed copy,
 * `<root>/<config.packageDir>/node_modules/izzy-ds` (its real path: npm, pnpm's link, Yarn's node-modules and pnpm linkers).
 * Throws TrustError naming every problem that keeps it from being trusted as it is: a link or a non-file in the package,
 * a native file that doesn't match the package's native manifest, an executable that doesn't match its pinned digest.
 */
export async function computeTrustSnapshot(root: string, pkgRoot?: string): Promise<TrustSnapshot> {
  const { snapshot, problems } = await snapshotOf(await realpath(root), pkgRoot);
  if (snapshot === null || problems.length > 0) throw new TrustError(problems);
  return snapshot;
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

/** One line per item of `now` that differs from the trusted `then`. */
export function trustDifferences(then: TrustSnapshot, now: TrustSnapshot): string[] {
  const out: string[] = [];
  if (then.repo !== now.repo) out.push(`the repository is now ${now.repo}, not ${then.repo}`);
  if (then.kitVersion !== now.kitVersion) out.push(`the installed izzy-ds is ${now.kitVersion}, not the trusted ${then.kitVersion}`);
  if (then.packagePath !== now.packagePath) out.push(`the installed izzy-ds package is now ${now.packagePath}, not the trusted ${then.packagePath}`);
  else if (then.packageDigest !== now.packageDigest) out.push(`the installed izzy-ds package's files changed (${now.packagePath})`);
  diffMap('', then.configDigests, now.configDigests, out);
  diffMap('', then.native, now.native, out);
  diffMap('', then.executables, now.executables, out);
  diffMap('the dependency ', then.dependencies, now.dependencies, out);
  diffMap('the dependency lookup ', then.resolutions, now.resolutions, out);
  return out;
}

/**
 * Whether the repository at `root` is trusted on this machine: a record for its real path, and a snapshot taken now with
 * no problem and nothing that differs from it. Never throws: whatever keeps it from being trusted is a reason.
 */
export async function verifyTrust(root: string, env: NodeJS.ProcessEnv = process.env): Promise<TrustStatus> {
  try {
    const realRoot = await realpath(root);
    const record = await recordFor(realRoot, env, process.platform);
    if (record === null) return { trusted: false, reasons: [`${realRoot} is not trusted on this machine`] };
    const { snapshot, problems } = await snapshotOf(realRoot);
    const reasons = [...problems, ...(snapshot === null ? [] : trustDifferences(record, snapshot))];
    return { trusted: reasons.length === 0, reasons };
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
  const version = kitVersion(inst);
  if (version !== pinned) return `the installed izzy-ds is ${version}, but ${manifestRel} pins ${pinned}`;
  return null;
}
